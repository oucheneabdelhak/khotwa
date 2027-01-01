"""Local JSON storage for Khatwa.

Everything lives in a single data directory:

    data/yearly_goals.json
    data/days/YYYY-MM-DD.json
    data/backups/YYYY-MM-DD/...        daily snapshots taken before mutations
    data/corrupt/...                   quarantined unreadable files

Writes are atomic (temp file + os.replace).  Before an existing file is
changed for the first time on a local calendar day, a copy of its
start-of-day contents is stored under data/backups/YYYY-MM-DD/.
"""

from __future__ import annotations

import copy
import json
import os
import re
import shutil
import tempfile
import threading
import uuid
from datetime import date, datetime, timezone
from pathlib import Path
from typing import Any, Callable

DATE_FILE_RE = re.compile(r"^(\d{4}-\d{2}-\d{2})\.json$")


class StorageError(Exception):
    """Raised for filesystem problems that should be shown to the user."""


def utc_now_iso() -> str:
    return (
        datetime.now(timezone.utc)
        .isoformat(timespec="seconds")
        .replace("+00:00", "Z")
    )


def local_today_iso() -> str:
    return date.today().isoformat()


def empty_day_template(day_key: str) -> dict[str, Any]:
    return {
        "date": day_key,
        "goals": [],
        "review": {"score": None, "wins": "", "blockers": "", "notes": ""},
        "rollover_completed": False,
        "finalized_at": None,
    }


class Storage:
    """Thread-safe JSON file store with backups and corruption recovery."""

    def __init__(
        self,
        data_dir: os.PathLike[str] | str,
        today_provider: Callable[[], str] | None = None,
    ) -> None:
        self.data_dir = Path(data_dir).expanduser().resolve()
        self.days_dir = self.data_dir / "days"
        self.backups_dir = self.data_dir / "backups"
        self.corrupt_dir = self.data_dir / "corrupt"
        self.lock = threading.RLock()
        self._today_provider = today_provider or local_today_iso
        self._local = threading.local()

    # ------------------------------------------------------------------ warnings
    def _warning_list(self) -> list[str]:
        warnings = getattr(self._local, "warnings", None)
        if warnings is None:
            warnings = []
            self._local.warnings = warnings
        return warnings

    def warn(self, message: str) -> None:
        warnings = self._warning_list()
        if message not in warnings:
            warnings.append(message)

    def drain_warnings(self) -> list[str]:
        warnings = list(self._warning_list())
        self._local.warnings = []
        return warnings

    # ------------------------------------------------------------------ paths
    def _abs(self, rel: str) -> Path:
        return self.data_dir / rel

    def rel_day(self, day_key: str) -> str:
        return f"days/{day_key}.json"

    def backup_date(self) -> str:
        try:
            return self._today_provider()
        except Exception:
            return local_today_iso()

    # ------------------------------------------------------------------ initialization
    def initialize(self) -> None:
        """Create the data directories and an empty yearly goals file if absent."""
        with self.lock:
            self.data_dir.mkdir(parents=True, exist_ok=True)
            self.days_dir.mkdir(parents=True, exist_ok=True)
            self.backups_dir.mkdir(parents=True, exist_ok=True)
            self.corrupt_dir.mkdir(parents=True, exist_ok=True)

            yearly_path = self.data_dir / "yearly_goals.json"
            if not yearly_path.exists():
                self.atomic_write_json(yearly_path, [])

    # ------------------------------------------------------------------ low-level io
    def atomic_write_json(self, path: Path, payload: Any) -> None:
        """Write JSON via a temp file in the same directory and os.replace."""
        try:
            path.parent.mkdir(parents=True, exist_ok=True)
            fd, tmp_name = tempfile.mkstemp(
                prefix=f".{path.name}.", suffix=".tmp", dir=str(path.parent)
            )
            try:
                with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as handle:
                    json.dump(payload, handle, ensure_ascii=False, indent=2)
                    handle.write("\n")
                    handle.flush()
                    os.fsync(handle.fileno())
                os.replace(tmp_name, path)
            except Exception:
                try:
                    os.unlink(tmp_name)
                except OSError:
                    pass
                raise
        except OSError as exc:
            raise StorageError(f"Could not write {path}: {exc}") from exc

    def _read_json(self, path: Path) -> Any:
        with path.open("r", encoding="utf-8") as handle:
            return json.load(handle)

    def backup_rel(self, rel: str) -> Path | None:
        """Snapshot the start-of-day version of rel once per local day."""
        source = self._abs(rel)
        if not source.is_file():
            return None
        dest = self.backups_dir / self.backup_date() / rel
        if dest.exists():
            return dest
        try:
            dest.parent.mkdir(parents=True, exist_ok=True)
            fd, tmp_name = tempfile.mkstemp(
                prefix=f".{dest.name}.", suffix=".tmp", dir=str(dest.parent)
            )
            os.close(fd)
            try:
                shutil.copyfile(source, tmp_name)
                os.replace(tmp_name, dest)
            except Exception:
                try:
                    os.unlink(tmp_name)
                except OSError:
                    pass
                raise
            return dest
        except OSError as exc:
            raise StorageError(f"Could not create backup for {rel}: {exc}") from exc

    def backup_many(self, rels: list[str]) -> None:
        with self.lock:
            for rel in rels:
                self.backup_rel(rel)

    def _find_valid_backup(self, rel: str, expected_type: type) -> tuple[dict[str, Any] | None, str | None]:
        if not self.backups_dir.is_dir():
            return None, None
        for folder in sorted(self.backups_dir.iterdir(), reverse=True):
            if not folder.is_dir():
                continue
            candidate = folder / rel
            if not candidate.is_file():
                continue
            try:
                data = self._read_json(candidate)
                if isinstance(data, expected_type):
                    return data, folder.name
            except (OSError, ValueError, json.JSONDecodeError):
                continue
        return None, None

    def _quarantine(self, rel: str, path: Path) -> str:
        stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
        safe = rel.replace("/", "__")
        dest = self.corrupt_dir / f"{stamp}__{uuid.uuid4().hex[:6]}__{safe}"
        try:
            dest.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(path, dest)
        except OSError:
            pass
        return f"data/corrupt/{dest.name}"

    def load_json(
        self,
        rel: str,
        default_factory: Callable[[], Any],
        expected_type: type,
    ) -> Any:
        """Read a JSON file, recovering from corruption when necessary."""
        with self.lock:
            path = self._abs(rel)
            if not path.exists():
                return default_factory()

            problem: str | None = None
            try:
                data = self._read_json(path)
                if not isinstance(data, expected_type):
                    problem = f"expected a JSON {expected_type.__name__}"
                else:
                    return data
            except json.JSONDecodeError as exc:
                problem = f"invalid JSON ({exc.msg} at line {exc.lineno})"
            except (OSError, UnicodeDecodeError, ValueError) as exc:
                problem = f"unreadable file ({exc})"

            # Corrupt or wrong-shaped file: preserve it, then recover.
            quarantine_ref = self._quarantine(rel, path)
            recovered, backup_date = self._find_valid_backup(rel, expected_type)
            if recovered is not None:
                self.atomic_write_json(path, recovered)
                self.warn(
                    f"Recovered {rel} from the {backup_date} backup. "
                    f"The damaged file was kept at {quarantine_ref}."
                )
                return copy.deepcopy(recovered)

            fresh = default_factory()
            self.atomic_write_json(path, fresh)
            self.warn(
                f"{rel} was corrupt ({problem}) and no valid backup was found. "
                f"The damaged file was kept at {quarantine_ref}; an empty record was started."
            )
            return fresh

    def save_json(self, rel: str, payload: Any, backup: bool = True) -> None:
        """Atomically save JSON, snapshotting the previous version first."""
        with self.lock:
            if backup:
                self.backup_rel(rel)
            self.atomic_write_json(self._abs(rel), payload)

    def delete_json(self, rel: str) -> None:
        with self.lock:
            path = self._abs(rel)
            try:
                path.unlink()
            except FileNotFoundError:
                pass
            except OSError as exc:
                raise StorageError(f"Could not remove {path}: {exc}") from exc

    # ------------------------------------------------------------------ domain helpers
    def load_yearly(self) -> list[dict[str, Any]]:
        data = self.load_json("yearly_goals.json", list, list)
        return data

    def save_yearly(self, goals: list[dict[str, Any]]) -> None:
        self.save_json("yearly_goals.json", goals)

    def load_day_raw(self, day_key: str) -> dict[str, Any]:
        data = self.load_json(
            self.rel_day(day_key), lambda: empty_day_template(day_key), dict
        )
        if not isinstance(data, dict):
            data = empty_day_template(day_key)
        return data

    def day_exists(self, day_key: str) -> bool:
        return self._abs(self.rel_day(day_key)).is_file()

    def save_day(self, day_key: str, day: dict[str, Any]) -> None:
        self.save_json(self.rel_day(day_key), day)

    def prune_day_if_empty(self, day_key: str) -> bool:
        """Remove a day file that holds no goals, review or completion flag."""
        day = self.load_day_raw(day_key)
        review = day.get("review") or {}
        has_review = bool(
            review.get("score") is not None
            or str(review.get("wins") or "").strip()
            or str(review.get("blockers") or "").strip()
            or str(review.get("notes") or "").strip()
        )
        if not day.get("goals") and not has_review and not day.get("rollover_completed"):
            self.delete_json(self.rel_day(day_key))
            return True
        return False

    def list_day_keys(self) -> list[str]:
        """Existing, valid YYYY-MM-DD day files, sorted ascending."""
        keys: list[str] = []
        if not self.days_dir.is_dir():
            return keys
        for entry in self.days_dir.iterdir():
            if not entry.is_file():
                continue
            match = DATE_FILE_RE.match(entry.name)
            if not match:
                continue
            key = match.group(1)
            try:
                date.fromisoformat(key)
            except ValueError:
                continue
            keys.append(key)
        return sorted(set(keys))
