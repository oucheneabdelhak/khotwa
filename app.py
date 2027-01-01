#!/usr/bin/env python3
"""خطوة (Khatwa) — start the local life-tracking app.

Usage:
    ./app.py
    ./app.py --port 9000 --no-browser
"""

from __future__ import annotations

import argparse
import errno
import os
import sys
import threading
import webbrowser
from pathlib import Path

from khatwa import __version__
from khatwa.server import KhatwaServer
from khatwa.service import Service
from khatwa.storage import Storage

BASE_DIR = Path(__file__).resolve().parent
DEFAULT_PORT = 8765
PORT_ATTEMPTS = 25


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="khatwa",
        description="خطوة (Khatwa) — local-only life tracking with nightly goal rolling.",
    )
    parser.add_argument("--host", default="127.0.0.1", help="Interface to bind (default: 127.0.0.1, local only).")
    parser.add_argument("--port", type=int, default=DEFAULT_PORT, help=f"Port to use (default: {DEFAULT_PORT}).")
    parser.add_argument(
        "--data-dir",
        default=os.environ.get("KHATWA_DATA_DIR") or str(BASE_DIR / "data"),
        help="Directory for local JSON data (default: ./data).",
    )
    parser.add_argument("--no-browser", action="store_true", help="Do not open the browser automatically.")
    parser.add_argument("--verbose", action="store_true", help="Print each HTTP request to stderr.")
    parser.add_argument("--version", action="version", version=f"Khatwa {__version__}")
    return parser


def _print_banner(url: str, data_dir: Path, *, local_only: bool, note: str | None = None) -> None:
    lines = [
        "",
        "  خطوة  Khatwa",
        "  Small steps, kept honestly.",
        "",
        f"  Local URL : {url}",
        f"  Data      : {data_dir}",
        "",
        "  Press Ctrl+C to stop. Everything stays on this computer.",
    ]
    if not local_only:
        lines.insert(6, "  Note      : Bound to a non-loopback address; anyone on your network can reach it.")
    if note:
        lines.append(f"  {note}")
    lines.append("")
    try:
        print("\n".join(lines), flush=True)
    except UnicodeEncodeError:
        safe = [line for line in lines if all(ord(ch) < 128 for ch in line)]
        print("\n".join(safe) if safe else f"Khatwa running at {url}", flush=True)


def _open_browser_later(url: str) -> None:
    try:
        webbrowser.open(url, new=2)
    except Exception:
        pass


def create_server(host: str, port: int, service: Service, static_dir: Path, verbose: bool = False) -> KhatwaServer:
    """Bind to the first available port (starting at port), unless port == 0."""
    if port == 0:
        return KhatwaServer((host, 0), service, static_dir, verbose=verbose)
    last_error: OSError | None = None
    for candidate in range(port, port + PORT_ATTEMPTS):
        if candidate > 65535:
            break
        try:
            return KhatwaServer((host, candidate), service, static_dir, verbose=verbose)
        except OSError as exc:
            last_error = exc
            retryable = exc.errno in (errno.EADDRINUSE, errno.EACCES, 10048, 10013)
            if not retryable:
                raise
    raise OSError(f"Could not bind to any port from {port} to {port + PORT_ATTEMPTS - 1}: {last_error}")


def main(argv: list[str] | None = None) -> int:
    try:
        if hasattr(sys.stdout, "reconfigure"):
            sys.stdout.reconfigure(encoding="utf-8", errors="replace")
        if hasattr(sys.stderr, "reconfigure"):
            sys.stderr.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass

    args = build_parser().parse_args(argv)

    static_dir = BASE_DIR / "static"
    if not (static_dir / "index.html").is_file():
        print(f"Khatwa: web interface files are missing at {static_dir}.", file=sys.stderr)
        return 1

    data_dir = Path(args.data_dir).expanduser().resolve()
    try:
        storage = Storage(data_dir)
        service = Service(storage)
        service.initialize()
        server = create_server(args.host, args.port, service, static_dir, verbose=args.verbose)
    except OSError as exc:
        print(f"Khatwa could not start: {exc}", file=sys.stderr)
        print("Try a different port, for example: ./app.py --port 9000", file=sys.stderr)
        return 1
    except Exception as exc:  # pragma: no cover - startup diagnostics
        print(f"Khatwa could not start: {exc}", file=sys.stderr)
        return 1

    actual_port = server.server_address[1]
    host_for_url = args.host
    local_only = args.host in ("127.0.0.1", "localhost", "::1")
    if not local_only:
        host_for_url = "127.0.0.1"
    elif args.host == "::1":
        host_for_url = "[::1]"
    url = f"http://{host_for_url}:{actual_port}/"

    note = None
    if args.port != 0 and actual_port != args.port:
        note = f"Port {args.port} was busy, so Khatwa is using {actual_port}."
    _print_banner(url, data_dir, local_only=local_only, note=note)

    for warning in service.drain_warnings():
        print(f"  Storage notice: {warning}", flush=True)

    if not args.no_browser:
        timer = threading.Timer(0.6, _open_browser_later, args=(url,))
        timer.daemon = True
        timer.start()

    try:
        server.serve_forever(poll_interval=0.25)
    except KeyboardInterrupt:
        print("\nStopping Khatwa. Your data is saved locally in:", data_dir, flush=True)
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
