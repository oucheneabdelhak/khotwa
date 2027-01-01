"""Shared domain rules: dates, validation, normalisation, small helpers."""

from __future__ import annotations

import re
import uuid
from datetime import date, timedelta
from typing import Any, Iterable

from .storage import empty_day_template, local_today_iso, utc_now_iso

DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
MONTH_RE = re.compile(r"^\d{4}-\d{2}$")
YEAR_RE = re.compile(r"^\d{4}$")

GOAL_STATUSES = ("active", "completed", "carried", "dropped")
YEARLY_STATUSES = ("active", "completed", "archived")

SCORE_MIN = 1
SCORE_MAX = 5

MAX_TITLE = 300
MAX_TEXT = 5000
MAX_TAGS = 12


class ServiceError(Exception):
    status = 400
    code = "bad_request"

    def __init__(self, message: str, *, details: Any = None, status: int | None = None, code: str | None = None) -> None:
        super().__init__(message)
        self.message = message
        self.details = details
        if status is not None:
            self.status = status
        if code is not None:
            self.code = code


class ValidationError(ServiceError):
    status = 400
    code = "validation_error"


class NotFoundError(ServiceError):
    status = 404
    code = "not_found"


class ConflictError(ServiceError):
    status = 409
    code = "conflict"


# --------------------------------------------------------------------------- ids
def new_id(prefix: str) -> str:
    return f"{prefix}_{uuid.uuid4().hex[:10]}"


# --------------------------------------------------------------------------- dates
def require_day_key(value: Any, field: str = "date") -> str:
    if not isinstance(value, str) or not DATE_RE.match(value):
        raise ValidationError(f"{field} must use YYYY-MM-DD format.")
    try:
        date.fromisoformat(value)
    except ValueError as exc:
        raise ValidationError(f"{field} is not a valid calendar date.") from exc
    return value


def require_month_key(value: Any, field: str = "month") -> str:
    if not isinstance(value, str) or not MONTH_RE.match(value):
        raise ValidationError(f"{field} must use YYYY-MM format.")
    year, month = int(value[:4]), int(value[5:7])
    if not (1 <= month <= 12 and 1900 <= year <= 2200):
        raise ValidationError(f"{field} is not a valid month.")
    return value


def require_year_value(value: Any, field: str = "year") -> int:
    if isinstance(value, bool):
        raise ValidationError(f"{field} must be a whole number.")
    if isinstance(value, str) and value.strip().isdigit():
        value = int(value.strip())
    if not isinstance(value, int) or not (1900 <= value <= 2200):
        raise ValidationError(f"{field} must be a year between 1900 and 2200.")
    return value


def require_year_key(value: Any, field: str = "year") -> str:
    if not isinstance(value, str) or not YEAR_RE.match(value):
        raise ValidationError(f"{field} must use YYYY format.")
    require_year_value(int(value), field)
    return value


def parse_day(day_key: str) -> date:
    return date.fromisoformat(day_key)


def shift_day(day_key: str, delta: int) -> str:
    require_day_key(day_key)
    try:
        return (date.fromisoformat(day_key) + timedelta(days=delta)).isoformat()
    except OverflowError as exc:
        raise ValidationError("The date is outside the supported calendar range.") from exc


def iter_days(start: str, end: str) -> Iterable[str]:
    current = date.fromisoformat(start)
    last = date.fromisoformat(end)
    while current <= last:
        yield current.isoformat()
        current += timedelta(days=1)


def days_in_range(start: str, end: str) -> int:
    return (date.fromisoformat(end) - date.fromisoformat(start)).days + 1


def month_bounds(year: int, month: int) -> tuple[str, str]:
    first = date(year, month, 1)
    if month == 12:
        after = date(year + 1, 1, 1)
    else:
        after = date(year, month + 1, 1)
    return first.isoformat(), (after - timedelta(days=1)).isoformat()


def week_bounds(anchor: str) -> tuple[str, str]:
    day = date.fromisoformat(anchor)
    monday = day - timedelta(days=day.weekday())
    sunday = monday + timedelta(days=6)
    return monday.isoformat(), sunday.isoformat()


def year_bounds(year: int) -> tuple[str, str]:
    return f"{year:04d}-01-01", f"{year:04d}-12-31"


# --------------------------------------------------------------------------- text helpers
def clean_text(
    value: Any,
    field: str,
    *,
    max_len: int = MAX_TEXT,
    required: bool = False,
    multiline: bool = False,
) -> str:
    if value is None:
        value = ""
    if not isinstance(value, str):
        raise ValidationError(f"{field} must be text.")
    if multiline:
        cleaned = value.replace("\r\n", "\n").replace("\r", "\n").strip()
    else:
        cleaned = " ".join(value.split())
    if required and not cleaned:
        raise ValidationError(f"{field} is required.")
    if len(cleaned) > max_len:
        raise ValidationError(f"{field} must be {max_len} characters or fewer.")
    return cleaned


def clean_tags(value: Any) -> list[str]:
    if value is None:
        return []
    if isinstance(value, str):
        raw_items = value.split(",")
    elif isinstance(value, list):
        raw_items = value
    else:
        raise ValidationError("tags must be a list of words.")
    tags: list[str] = []
    seen: set[str] = set()
    for item in raw_items:
        if not isinstance(item, str):
            continue
        tag = " ".join(item.strip().lstrip("#").split())
        if not tag:
            continue
        if len(tag) > 32:
            raise ValidationError("Each tag must be 32 characters or fewer.")
        key = tag.casefold()
        if key not in seen:
            seen.add(key)
            tags.append(tag)
    if len(tags) > MAX_TAGS:
        raise ValidationError(f"Please use at most {MAX_TAGS} tags.")
    return tags


def clean_score(value: Any) -> int | None:
    if value is None or value == "":
        return None
    if isinstance(value, bool):
        raise ValidationError("score must be a whole number from 1 to 5.")
    if isinstance(value, str) and value.strip().isdigit():
        value = int(value.strip())
    if not isinstance(value, int) or not (SCORE_MIN <= value <= SCORE_MAX):
        raise ValidationError("score must be a whole number from 1 to 5.")
    return value


# --------------------------------------------------------------------------- normalisation
def _safe_int(value: Any, default: int = 0) -> int:
    if isinstance(value, bool):
        return default
    try:
        return int(value)
    except (TypeError, ValueError):
        return default


def normalize_yearly(raw: Any) -> dict[str, Any] | None:
    if not isinstance(raw, dict):
        return None
    year = _safe_int(raw.get("year"), 0)
    if year < 1900 or year > 2200:
        return None
    created = raw.get("created_at") if isinstance(raw.get("created_at"), str) else utc_now_iso()
    updated = raw.get("updated_at") if isinstance(raw.get("updated_at"), str) else created
    status = raw.get("status") if raw.get("status") in YEARLY_STATUSES else "active"
    tags_raw = raw.get("tags")
    tags = [str(t).strip() for t in tags_raw if str(t).strip()] if isinstance(tags_raw, list) else []

    def text(key: str, default: str = "") -> str:
        value = raw.get(key)
        return value if isinstance(value, str) else default

    goal: dict[str, Any] = {
        "id": raw.get("id") if isinstance(raw.get("id"), str) and raw.get("id") else new_id("yg"),
        "year": year,
        "title": text("title", "Untitled anchor").strip() or "Untitled anchor",
        "category": text("category", "General").strip() or "General",
        "target_metric": text("target_metric").strip(),
        "description": text("description").strip(),
        "tags": tags,
        "status": status,
        "created_at": created,
        "updated_at": updated,
    }
    if isinstance(raw.get("archived_at"), str) and raw["archived_at"]:
        goal["archived_at"] = raw["archived_at"]
    if isinstance(raw.get("completed_at"), str) and raw["completed_at"]:
        goal["completed_at"] = raw["completed_at"]
    return goal


def normalize_yearly_list(raw_list: Any) -> list[dict[str, Any]]:
    if not isinstance(raw_list, list):
        return []
    result: list[dict[str, Any]] = []
    seen: set[str] = set()
    for item in raw_list:
        goal = normalize_yearly(item)
        if goal is None or goal["id"] in seen:
            continue
        seen.add(goal["id"])
        result.append(goal)
    return result


def normalize_review(raw: Any) -> dict[str, Any]:
    source = raw if isinstance(raw, dict) else {}
    score = source.get("score")
    if isinstance(score, bool) or not isinstance(score, int) or not (SCORE_MIN <= score <= SCORE_MAX):
        score = None
    return {
        "score": score,
        "wins": source.get("wins") if isinstance(source.get("wins"), str) else "",
        "blockers": source.get("blockers") if isinstance(source.get("blockers"), str) else "",
        "notes": source.get("notes") if isinstance(source.get("notes"), str) else "",
    }


def _clean_existing_links(value: Any) -> list[str]:
    if not isinstance(value, list):
        return []
    links: list[str] = []
    seen: set[str] = set()
    for item in value:
        if isinstance(item, str) and item and item not in seen:
            seen.add(item)
            links.append(item)
    return links


def normalize_goal(raw: Any) -> dict[str, Any] | None:
    if not isinstance(raw, dict):
        return None
    status_raw = raw.get("status")
    completed_raw = bool(raw.get("completed", False))
    if status_raw not in GOAL_STATUSES:
        status = "completed" if completed_raw else "active"
    else:
        status = status_raw
    if status == "active" and completed_raw:
        status = "completed"
    completed = status == "completed"

    created = raw.get("created_at") if isinstance(raw.get("created_at"), str) else utc_now_iso()
    carried_from = raw.get("carried_from")
    if not (isinstance(carried_from, str) and DATE_RE.match(carried_from)):
        carried_from = None
    completed_at = raw.get("completed_at") if isinstance(raw.get("completed_at"), str) else None
    goal: dict[str, Any] = {
        "id": raw.get("id") if isinstance(raw.get("id"), str) and raw.get("id") else new_id("g"),
        "title": " ".join(str(raw.get("title") or "Untitled goal").split()) or "Untitled goal",
        "completed": completed,
        "linked_yearly_ids": _clean_existing_links(raw.get("linked_yearly_ids")),
        "carried_from": carried_from,
        "carry_count": max(0, _safe_int(raw.get("carry_count"), 0)),
        "status": status,
        "created_at": created,
        "completed_at": completed_at,
    }
    optional_strings = ("carried_at", "carried_to", "dropped_at", "dropped_reason", "source_goal_id", "root_carried_from")
    for key in optional_strings:
        value = raw.get(key)
        if isinstance(value, str) and value:
            goal[key] = value
    return goal


def normalize_day(raw: Any, day_key: str) -> dict[str, Any]:
    source = raw if isinstance(raw, dict) else {}
    goals_raw = source.get("goals")
    goals: list[dict[str, Any]] = []
    seen: set[str] = set()
    if isinstance(goals_raw, list):
        for item in goals_raw:
            goal = normalize_goal(item)
            if goal is None or goal["id"] in seen:
                continue
            seen.add(goal["id"])
            goals.append(goal)
    finalized_at = source.get("finalized_at") if isinstance(source.get("finalized_at"), str) else None
    return {
        "date": day_key,
        "goals": goals,
        "review": normalize_review(source.get("review")),
        "rollover_completed": bool(source.get("rollover_completed", False)),
        "finalized_at": finalized_at,
    }


def template_day(day_key: str) -> dict[str, Any]:
    return normalize_day(empty_day_template(day_key), day_key)


def review_is_empty(review: Any) -> bool:
    if not isinstance(review, dict):
        return True
    return not (
        review.get("score") is not None
        or str(review.get("wins") or "").strip()
        or str(review.get("blockers") or "").strip()
        or str(review.get("notes") or "").strip()
    )


def day_has_activity(day: dict[str, Any]) -> bool:
    return bool(day.get("goals")) or not review_is_empty(day.get("review")) or bool(day.get("rollover_completed"))


def pending_goals(day: dict[str, Any]) -> list[dict[str, Any]]:
    return [g for g in day.get("goals", []) if g.get("status") == "active" and not g.get("completed")]


def today_key() -> str:
    return local_today_iso()
