"""Tiny standard-library HTTP server for Khatwa (API + static web UI)."""

from __future__ import annotations

import json
import mimetypes
import os
import re
import sys
import traceback
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, unquote, urlsplit

from .domain import ServiceError, ValidationError
from .storage import StorageError

MAX_BODY_BYTES = 2 * 1024 * 1024

CONTENT_TYPES = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".svg": "image/svg+xml; charset=utf-8",
    ".png": "image/png",
    ".ico": "image/x-icon",
    ".woff2": "font/woff2",
    ".txt": "text/plain; charset=utf-8",
    ".md": "text/markdown; charset=utf-8",
}

SECURITY_HEADERS = {
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "X-Frame-Options": "DENY",
}

CSP = (
    "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; "
    "script-src 'self'; connect-src 'self'; font-src 'self'; base-uri 'none'; "
    "form-action 'self'; frame-ancestors 'none'"
)


class HttpProblem(Exception):
    def __init__(self, status: int, message: str, code: str = "http_error") -> None:
        super().__init__(message)
        self.status = status
        self.message = message
        self.code = code


class KhatwaServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = os.name != "nt"

    def __init__(self, address, service, static_dir, verbose: bool = False):
        self.service = service
        self.static_dir = Path(static_dir).resolve()
        self.verbose = verbose
        super().__init__(address, KhatwaHandler)


class KhatwaHandler(BaseHTTPRequestHandler):
    server_version = "Khatwa/1.0"
    protocol_version = "HTTP/1.1"
    server: KhatwaServer

    # ------------------------------------------------------------------ logging
    def log_message(self, fmt: str, *args: Any) -> None:  # noqa: A003
        if getattr(self.server, "verbose", False):
            sys.stderr.write("[khatwa] %s - %s\n" % (self.address_string(), fmt % args))

    def _log_error(self, message: str) -> None:
        sys.stderr.write(f"[khatwa] {message}\n")

    # ------------------------------------------------------------------ responses
    def _send_bytes(
        self,
        status: int,
        body: bytes,
        content_type: str,
        extra_headers: dict[str, str] | None = None,
        cache_control: str = "no-store",
    ) -> None:
        try:
            self.send_response(status)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", cache_control)
            for key, value in SECURITY_HEADERS.items():
                self.send_header(key, value)
            if extra_headers:
                for key, value in extra_headers.items():
                    self.send_header(key, value)
            self.end_headers()
            if self.command != "HEAD" and body:
                self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            self.close_connection = True

    def _send_json(self, status: int, payload: dict[str, Any]) -> None:
        body = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        self._send_bytes(status, body, "application/json; charset=utf-8")

    def _ok(self, data: Any, status: int = 200) -> None:
        warnings = self.server.service.drain_warnings()
        self._send_json(status, {"ok": True, "data": data, "warnings": warnings})

    def _fail(
        self,
        status: int,
        message: str,
        *,
        code: str = "error",
        details: Any = None,
        warnings: list[str] | None = None,
    ) -> None:
        payload: dict[str, Any] = {
            "ok": False,
            "error": message,
            "code": code,
            "warnings": warnings or [],
        }
        if details is not None:
            payload["details"] = details
        self._send_json(status, payload)

    # ------------------------------------------------------------------ request body
    def _read_body_bytes(self) -> bytes:
        raw_length = self.headers.get("Content-Length")
        if raw_length is None:
            return b""
        try:
            length = int(raw_length)
        except ValueError as exc:
            raise HttpProblem(400, "Invalid Content-Length header.") from exc
        if length < 0:
            raise HttpProblem(400, "Invalid Content-Length header.")
        if length > MAX_BODY_BYTES:
            self.close_connection = True
            raise HttpProblem(413, "Request body is too large.")
        return self.rfile.read(length) if length else b""

    def _read_json(self, allow_empty: bool = True) -> Any:
        raw = self._read_body_bytes()
        if not raw:
            if allow_empty:
                return {}
            raise ValidationError("A JSON request body is required.")
        try:
            text = raw.decode("utf-8")
        except UnicodeDecodeError as exc:
            raise ValidationError("Request body must be UTF-8 encoded JSON.") from exc
        try:
            return json.loads(text)
        except json.JSONDecodeError as exc:
            raise ValidationError(f"Request body is not valid JSON (line {exc.lineno}, column {exc.colno}).") from exc

    # ------------------------------------------------------------------ entry points
    def do_GET(self) -> None:  # noqa: N802
        self._handle("GET")

    def do_HEAD(self) -> None:  # noqa: N802
        self._handle("GET")

    def do_POST(self) -> None:  # noqa: N802
        self._handle("POST")

    def do_PUT(self) -> None:  # noqa: N802
        self._handle("PUT")

    def do_PATCH(self) -> None:  # noqa: N802
        self._handle("PATCH")

    def do_DELETE(self) -> None:  # noqa: N802
        self._handle("DELETE")

    def _handle(self, method: str) -> None:
        split = urlsplit(self.path)
        if split.path == "/api" or split.path.startswith("/api/"):
            self._handle_api(method, split)
        elif method == "GET":
            self._serve_static(split.path)
        else:
            self._fail(405, "Method not allowed.", code="method_not_allowed")

    # ------------------------------------------------------------------ static files
    def _serve_static(self, raw_path: str) -> None:
        static_root = self.server.static_dir
        if raw_path in ("/", "/index.html"):
            relative = "index.html"
        elif raw_path.startswith("/static/"):
            relative = unquote(raw_path[len("/static/"):])
        elif raw_path == "/favicon.ico":
            relative = "favicon.svg"
        else:
            # Unknown non-API paths fall back to the SPA shell so deep links never 404.
            relative = "index.html"

        if "\x00" in relative:
            self._fail(404, "Not found.", code="not_found")
            return
        try:
            candidate = (static_root / relative).resolve()
            candidate.relative_to(static_root)
        except (ValueError, OSError):
            self._fail(404, "Not found.", code="not_found")
            return
        if not candidate.is_file():
            if relative == "index.html":
                self._fail(500, "The web interface files are missing from the static folder.", code="missing_ui")
            else:
                self._fail(404, "Not found.", code="not_found")
            return
        try:
            body = candidate.read_bytes()
        except OSError as exc:
            self._fail(500, f"Could not read {relative}: {exc}", code="read_error")
            return
        content_type = CONTENT_TYPES.get(candidate.suffix.lower())
        if content_type is None:
            guessed, _ = mimetypes.guess_type(str(candidate))
            content_type = guessed or "application/octet-stream"
        headers = {"Content-Security-Policy": CSP} if candidate.suffix.lower() == ".html" else None
        cache = "no-cache" if candidate.suffix.lower() in (".html", ".js", ".css", ".svg") else "public, max-age=3600"
        self._send_bytes(200, body, content_type, extra_headers=headers, cache_control=cache)

    # ------------------------------------------------------------------ API
    def _handle_api(self, method: str, split) -> None:
        service = self.server.service
        # Warnings are per-thread; clear anything left over from a previous keep-alive request.
        service.drain_warnings()
        try:
            self._route_api(method, split)
        except ServiceError as exc:
            self._fail(
                exc.status,
                exc.message,
                code=exc.code,
                details=exc.details,
                warnings=service.drain_warnings(),
            )
        except HttpProblem as exc:
            self._fail(exc.status, exc.message, code=exc.code, warnings=service.drain_warnings())
        except StorageError as exc:
            self._log_error(f"Storage error: {exc}")
            self._fail(
                500,
                f"Storage error: {exc}",
                code="storage_error",
                warnings=service.drain_warnings(),
            )
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            self.close_connection = True
        except Exception as exc:  # pragma: no cover - defensive last resort
            self._log_error("Unexpected error:\n" + traceback.format_exc())
            self._fail(
                500,
                f"Unexpected server error: {exc}",
                code="internal_error",
                warnings=service.drain_warnings(),
            )

    @staticmethod
    def _query(split, name: str, default: str | None = None) -> str | None:
        values = parse_qs(split.query, keep_blank_values=True).get(name)
        if not values:
            return default
        return values[-1]

    def _route_api(self, method: str, split) -> None:
        service = self.server.service
        segments = [unquote(part) for part in split.path.split("/") if part != ""]
        # segments[0] == "api"
        if not segments or segments[0] != "api":
            raise HttpProblem(404, "Not found.", "not_found")

        # ---- meta
        if segments == ["api", "meta"]:
            if method != "GET":
                raise HttpProblem(405, "Method not allowed.", "method_not_allowed")
            self._ok(service.meta())
            return

        # ---- yearly anchors
        if segments[:2] == ["api", "yearly"]:
            if len(segments) == 2:
                if method == "GET":
                    year = self._query(split, "year")
                    self._ok(service.list_yearly(year))
                    return
                if method == "POST":
                    result = service.create_yearly(self._read_json(allow_empty=False))
                    self._send_json(201, {"ok": True, "data": result, "warnings": service.drain_warnings()})
                    return
                raise HttpProblem(405, "Method not allowed.", "method_not_allowed")
            if len(segments) == 3:
                goal_id = segments[2]
                if method in ("PUT", "PATCH"):
                    result = service.update_yearly(goal_id, self._read_json(allow_empty=False))
                    self._ok(result)
                    return
                if method == "GET":
                    self._ok({"goal": service.get_yearly(goal_id)})
                    return
                raise HttpProblem(405, "Method not allowed.", "method_not_allowed")
            if len(segments) == 4 and segments[3] == "archive":
                if method == "POST":
                    self._ok(service.archive_yearly(segments[2]))
                    return
                raise HttpProblem(405, "Method not allowed.", "method_not_allowed")
            raise HttpProblem(404, "Not found.", "not_found")

        # ---- days
        if segments[:2] == ["api", "day"] and len(segments) >= 3:
            day_key = segments[2]
            rest = segments[3:]
            if not rest:
                if method == "GET":
                    self._ok(service.get_day(day_key))
                    return
                raise HttpProblem(405, "Method not allowed.", "method_not_allowed")
            if rest == ["goals"]:
                if method == "POST":
                    self._send_json(
                        201,
                        {
                            "ok": True,
                            "data": service.add_goal(day_key, self._read_json(allow_empty=False)),
                            "warnings": service.drain_warnings(),
                        },
                    )
                    return
                raise HttpProblem(405, "Method not allowed.", "method_not_allowed")
            if len(rest) == 2 and rest[0] == "goals":
                goal_id = rest[1]
                if method in ("PUT", "PATCH"):
                    self._ok(service.update_goal(day_key, goal_id, self._read_json(allow_empty=False)))
                    return
                if method == "DELETE":
                    self._ok(service.delete_goal(day_key, goal_id))
                    return
                raise HttpProblem(405, "Method not allowed.", "method_not_allowed")
            if rest == ["review"]:
                if method in ("PUT", "POST", "PATCH"):
                    self._ok(service.save_review(day_key, self._read_json(allow_empty=True)))
                    return
                raise HttpProblem(405, "Method not allowed.", "method_not_allowed")
            if rest == ["finalize"]:
                if method == "POST":
                    self._ok(service.finalize_review(day_key, self._read_json(allow_empty=True)))
                    return
                raise HttpProblem(405, "Method not allowed.", "method_not_allowed")
            if rest == ["rollover"]:
                if method == "POST":
                    self._ok(service.rollover_action(day_key, self._read_json(allow_empty=False)))
                    return
                raise HttpProblem(405, "Method not allowed.", "method_not_allowed")
            raise HttpProblem(404, "Not found.", "not_found")

        # ---- analytics
        if segments == ["api", "analytics"]:
            if method != "GET":
                raise HttpProblem(405, "Method not allowed.", "method_not_allowed")
            anchor = self._query(split, "date") or service.today()
            horizon = self._query(split, "horizon") or "year"
            self._ok(service.analytics(anchor, horizon))
            return

        # ---- export
        if segments == ["api", "export"]:
            if method != "GET":
                raise HttpProblem(405, "Method not allowed.", "method_not_allowed")
            scope = self._query(split, "scope") or "day"
            key = self._query(split, "key")
            if not key:
                if scope == "day":
                    key = self._query(split, "date") or service.today()
                elif scope == "month":
                    date_hint = self._query(split, "date") or service.today()
                    key = date_hint[:7]
                else:
                    date_hint = self._query(split, "date") or service.today()
                    key = date_hint[:4]
            digest = service.export_digest(scope, key)
            warnings = service.drain_warnings()
            headers = {
                "Content-Disposition": f'attachment; filename="{digest["filename"]}"',
            }
            if warnings:
                import base64

                headers["X-Khatwa-Warnings"] = base64.b64encode(
                    json.dumps(warnings, ensure_ascii=False).encode("utf-8")
                ).decode("ascii")
            self._send_bytes(
                200,
                digest["markdown"].encode("utf-8"),
                "text/markdown; charset=utf-8",
                extra_headers=headers,
                cache_control="no-store",
            )
            return

        raise HttpProblem(404, "Endpoint not found.", "not_found")
