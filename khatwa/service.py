"""Business rules for Khatwa: anchors, daily goals, rollover, reviews."""

from __future__ import annotations

import copy
import math
from typing import Any

from . import __version__
from .domain import (
    ConflictError,
    MAX_TEXT,
    MAX_TITLE,
    NotFoundError,
    ValidationError,
    clean_score,
    clean_tags,
    clean_text,
    normalize_day,
    normalize_review,
    normalize_yearly,
    normalize_yearly_list,
    pending_goals,
    require_day_key,
    require_month_key,
    require_year_key,
    require_year_value,
    shift_day,
    template_day,
    today_key as local_today,
)
from .storage import Storage, StorageError, utc_now_iso

REVIEW_FIELDS = ("score", "wins", "blockers", "notes")
YEARLY_PATCHABLE = ("year", "title", "category", "target_metric", "description", "tags", "status")
YEARLY_STATUSES = ("active", "completed", "archived")


class Service:
    """All application operations. Every mutation runs under the storage lock."""

    def __init__(self, storage: Storage, today_provider=None) -> None:
        self.storage = storage
        self._today_provider = today_provider or local_today

    # ------------------------------------------------------------------ setup / meta
    def initialize(self) -> None:
        self.storage.initialize()

    def today(self) -> str:
        try:
            value = self._today_provider()
            return require_day_key(value, "today")
        except ValidationError:
            return local_today()

    def drain_warnings(self) -> list[str]:
        return self.storage.drain_warnings()

    def meta(self) -> dict[str, Any]:
        return {
            "app": "خطوة",
            "name": "Khatwa",
            "version": __version__,
            "today": self.today(),
            "data_dir": str(self.storage.data_dir),
            "score_min": 1,
            "score_max": 5,
        }

    # ------------------------------------------------------------------ readers
    def _load_goals(self) -> list[dict[str, Any]]:
        return normalize_yearly_list(self.storage.load_yearly())

    def _save_goals(self, goals: list[dict[str, Any]]) -> None:
        self.storage.save_yearly(goals)

    def _yearly_by_id(self, goals: list[dict[str, Any]] | None = None) -> dict[str, dict[str, Any]]:
        items = goals if goals is not None else self._load_goals()
        return {goal["id"]: goal for goal in items}

    def _validate_links(self, value: Any, yearly_by_id: dict[str, dict[str, Any]]) -> list[str]:
        if value is None:
            return []
        if not isinstance(value, list):
            raise ValidationError("linked_yearly_ids must be a list of anchor ids.")
        result: list[str] = []
        seen: set[str] = set()
        for item in value:
            if not isinstance(item, str) or not item:
                raise ValidationError("Each linked yearly goal must be an id.")
            if item not in yearly_by_id:
                raise ValidationError(
                    "One or more linked yearly anchors no longer exist. Refresh and try again."
                )
            if item not in seen:
                seen.add(item)
                result.append(item)
        if len(result) > 20:
            raise ValidationError("A daily goal can be linked to at most 20 yearly anchors.")
        return result

    def _all_days(self) -> dict[str, dict[str, Any]]:
        days: dict[str, dict[str, Any]] = {}
        for key in self.storage.list_day_keys():
            days[key] = normalize_day(self.storage.load_day_raw(key), key)
        return days

    # ------------------------------------------------------------------ yearly anchors
    def list_yearly(self, year: int | str | None = None, include_stats: bool = True) -> dict[str, Any]:
        if year is not None and year != "":
            selected_year = require_year_value(year)
        else:
            selected_year = None
        goals = self._load_goals()
        if selected_year is not None:
            goals = [g for g in goals if g["year"] == selected_year]
        goals.sort(key=lambda g: (g["year"], g["created_at"], g["title"].casefold()))

        if include_stats:
            stats: dict[str, dict[str, Any]] = {
                g["id"]: {
                    "total_goals": 0,
                    "completed_goals": 0,
                    "carried_goals": 0,
                    "dropped_goals": 0,
                    "active_goals": 0,
                    "completion_rate": None,
                    "linked_days": 0,
                    "last_linked_date": None,
                }
                for g in goals
            }
            days = self._all_days()
            linked_dates: dict[str, set[str]] = {g["id"]: set() for g in goals}
            for key in sorted(days):
                for goal in days[key]["goals"]:
                    status = goal["status"]
                    for anchor_id in goal["linked_yearly_ids"]:
                        entry = stats.get(anchor_id)
                        if entry is None:
                            continue
                        entry["total_goals"] += 1
                        if status == "completed":
                            entry["completed_goals"] += 1
                        elif status == "carried":
                            entry["carried_goals"] += 1
                        elif status == "dropped":
                            entry["dropped_goals"] += 1
                        else:
                            entry["active_goals"] += 1
                        linked_dates[anchor_id].add(key)
                        entry["last_linked_date"] = key
            for g in goals:
                entry = stats[g["id"]]
                entry["linked_days"] = len(linked_dates[g["id"]])
                if entry["total_goals"]:
                    entry["completion_rate"] = round(entry["completed_goals"] / entry["total_goals"], 4)
                g["stats"] = entry

        return {"year": selected_year, "goals": goals}

    def get_yearly(self, goal_id: str) -> dict[str, Any]:
        with self.storage.lock:
            for goal in self._load_goals():
                if goal["id"] == goal_id:
                    return goal
        raise NotFoundError("Yearly anchor not found.")

    def create_yearly(self, payload: Any) -> dict[str, Any]:
        if not isinstance(payload, dict):
            raise ValidationError("Request body must be a JSON object.")
        with self.storage.lock:
            goals = self._load_goals()
            goal = self._build_yearly(payload, goals, existing=None)
            goals.append(goal)
            self._save_goals(goals)
            return {"goal": goal}

    def _build_yearly(
        self,
        payload: dict[str, Any],
        existing_goals: list[dict[str, Any]],
        existing: dict[str, Any] | None,
    ) -> dict[str, Any]:
        now = utc_now_iso()
        year = existing["year"] if existing else require_year_value(payload.get("year"), "year")
        if "year" in payload and existing:
            year = require_year_value(payload.get("year"), "year")

        if existing and "title" not in payload:
            title = existing["title"]
        else:
            title = clean_text(payload.get("title"), "Title", max_len=MAX_TITLE, required=True)
        duplicate_of = next(
            (
                g
                for g in existing_goals
                if g["title"].casefold() == title.casefold()
                and g["year"] == year
                and (not existing or g["id"] != existing["id"])
            ),
            None,
        )
        if duplicate_of is not None:
            raise ConflictError("A yearly anchor with this title already exists for that year.")

        if existing and "category" not in payload:
            category = existing["category"]
        else:
            category = clean_text(payload.get("category") or "", "Category", max_len=60) or "General"

        def field(name: str, max_len: int) -> str:
            if existing and name not in payload:
                return existing.get(name, "")
            return clean_text(payload.get(name) or "", name.replace("_", " ").title(), max_len=max_len, multiline=(name == "description"))

        target_metric = field("target_metric", 160)
        description = field("description", 2000)
        if existing and "tags" not in payload:
            tags = existing["tags"]
        else:
            tags = clean_tags(payload.get("tags"))

        if existing and "status" not in payload:
            status = existing["status"]
        else:
            status = payload.get("status") or "active"
            if status not in YEARLY_STATUSES:
                raise ValidationError("status must be active, completed or archived.")

        goal: dict[str, Any] = {
            "id": existing["id"] if existing else self._new_yearly_id(existing_goals),
            "year": year,
            "title": title,
            "category": category,
            "target_metric": target_metric,
            "description": description,
            "tags": tags,
            "status": status,
            "created_at": existing["created_at"] if existing else now,
            "updated_at": now,
        }

        previous_status = existing["status"] if existing else None
        if status == "archived":
            goal["archived_at"] = existing.get("archived_at") if previous_status == "archived" and existing.get("archived_at") else now
        if status == "completed":
            goal["completed_at"] = existing.get("completed_at") if previous_status == "completed" and existing.get("completed_at") else now
        return goal

    @staticmethod
    def _new_yearly_id(goals: list[dict[str, Any]]) -> str:
        from .domain import new_id

        existing_ids = {g["id"] for g in goals}
        while True:
            candidate = new_id("yg")
            if candidate not in existing_ids:
                return candidate

    def update_yearly(self, goal_id: str, payload: Any) -> dict[str, Any]:
        if not isinstance(payload, dict):
            raise ValidationError("Request body must be a JSON object.")
        with self.storage.lock:
            goals = self._load_goals()
            index = next((i for i, g in enumerate(goals) if g["id"] == goal_id), None)
            if index is None:
                raise NotFoundError("Yearly anchor not found.")
            existing = goals[index]
            updated = self._build_yearly(payload, goals, existing=existing)
            goals[index] = updated
            self._save_goals(goals)
            return {"goal": updated}

    def archive_yearly(self, goal_id: str) -> dict[str, Any]:
        return self.update_yearly(goal_id, {"status": "archived"})

    # ------------------------------------------------------------------ days
    def _load_day(self, day_key: str) -> dict[str, Any]:
        return normalize_day(self.storage.load_day_raw(day_key), day_key)

    def _save_day(self, day_key: str, day: dict[str, Any]) -> None:
        self.storage.save_day(day_key, normalize_day(day, day_key))

    def _reopen_review_if_needed(self, day: dict[str, Any]) -> bool:
        """A day with an open goal cannot stay marked as reviewed."""
        if day.get("rollover_completed") and pending_goals(day):
            day["rollover_completed"] = False
            day["finalized_at"] = None
            return True
        return False

    def get_day(self, day_key: str) -> dict[str, Any]:
        day_key = require_day_key(day_key)
        with self.storage.lock:
            exists = self.storage.day_exists(day_key)
            day = self._load_day(day_key)
            result = copy.deepcopy(day)
            result["exists"] = exists
            result["tomorrow"] = shift_day(day_key, 1)
            return result

    def add_goal(self, day_key: str, payload: Any) -> dict[str, Any]:
        day_key = require_day_key(day_key)
        if not isinstance(payload, dict):
            raise ValidationError("Request body must be a JSON object.")
        title = clean_text(payload.get("title"), "Goal title", max_len=MAX_TITLE, required=True)
        with self.storage.lock:
            yearly_by_id = self._yearly_by_id()
            links = self._validate_links(payload.get("linked_yearly_ids", []), yearly_by_id)
            day = self._load_day(day_key)
            now = utc_now_iso()
            goal: dict[str, Any] = {
                "id": self._new_goal_id(day),
                "title": title,
                "completed": False,
                "linked_yearly_ids": links,
                "carried_from": None,
                "carry_count": 0,
                "status": "active",
                "created_at": now,
                "completed_at": None,
            }
            day["goals"].append(goal)
            reopened = self._reopen_review_if_needed(day)
            self._save_day(day_key, day)
            return {"day": day, "goal": goal, "reopened_review": reopened}

    @staticmethod
    def _new_goal_id(day: dict[str, Any]) -> str:
        from .domain import new_id

        existing = {g["id"] for g in day.get("goals", [])}
        while True:
            candidate = new_id("g")
            if candidate not in existing:
                return candidate

    def update_goal(self, day_key: str, goal_id: str, payload: Any) -> dict[str, Any]:
        day_key = require_day_key(day_key)
        if not isinstance(payload, dict):
            raise ValidationError("Request body must be a JSON object.")
        with self.storage.lock:
            day = self._load_day(day_key)
            goal = next((g for g in day["goals"] if g["id"] == goal_id), None)
            if goal is None:
                raise NotFoundError("Daily goal not found on that date.")
            yearly_by_id = self._yearly_by_id() if "linked_yearly_ids" in payload else None

            if "title" in payload:
                goal["title"] = clean_text(payload.get("title"), "Goal title", max_len=MAX_TITLE, required=True)
            if "linked_yearly_ids" in payload:
                goal["linked_yearly_ids"] = self._validate_links(payload.get("linked_yearly_ids"), yearly_by_id or {})

            now = utc_now_iso()
            reopened = False
            if "completed" in payload:
                if not isinstance(payload["completed"], bool):
                    raise ValidationError("completed must be true or false.")
                want_completed = payload["completed"]
                if goal["status"] in ("carried", "dropped"):
                    if want_completed:
                        raise ConflictError(
                            "This goal was already carried or dropped and cannot be completed here."
                        )
                elif want_completed and goal["status"] == "active":
                    goal["completed"] = True
                    goal["status"] = "completed"
                    goal["completed_at"] = now
                elif not want_completed and goal["status"] == "completed":
                    goal["completed"] = False
                    goal["status"] = "active"
                    goal["completed_at"] = None

            reopened = self._reopen_review_if_needed(day)
            self._save_day(day_key, day)
            return {"day": day, "goal": goal, "reopened_review": reopened}

    def delete_goal(self, day_key: str, goal_id: str) -> dict[str, Any]:
        day_key = require_day_key(day_key)
        with self.storage.lock:
            day = self._load_day(day_key)
            index = next((i for i, g in enumerate(day["goals"]) if g["id"] == goal_id), None)
            if index is None:
                raise NotFoundError("Daily goal not found on that date.")
            day["goals"].pop(index)
            self._save_day(day_key, day)
            self.storage.prune_day_if_empty(day_key)
            exists = self.storage.day_exists(day_key)
            if not exists:
                day = template_day(day_key)
            return {"day": day, "exists": exists}

    # ------------------------------------------------------------------ review
    @staticmethod
    def _review_patch(payload: Any) -> dict[str, Any] | None:
        """Accept either a bare review object or {"review": {...}}."""
        if payload is None:
            return None
        if not isinstance(payload, dict):
            raise ValidationError("Review must be a JSON object.")
        if "review" in payload:
            review = payload["review"]
            if review is None:
                return {}
            if not isinstance(review, dict):
                raise ValidationError("review must be a JSON object.")
            return {k: review[k] for k in REVIEW_FIELDS if k in review}
        return {k: payload[k] for k in REVIEW_FIELDS if k in payload}

    @staticmethod
    def _apply_review_patch(current: dict[str, Any], patch: dict[str, Any] | None) -> dict[str, Any]:
        review = normalize_review(current)
        if not patch:
            return review
        if "score" in patch:
            review["score"] = clean_score(patch.get("score"))
        for name in ("wins", "blockers", "notes"):
            if name in patch:
                review[name] = clean_text(
                    patch.get(name), name.capitalize(), max_len=MAX_TEXT, multiline=True
                )
        return review

    def save_review(self, day_key: str, payload: Any) -> dict[str, Any]:
        day_key = require_day_key(day_key)
        patch = self._review_patch(payload)
        with self.storage.lock:
            day = self._load_day(day_key)
            review = self._apply_review_patch(day["review"], patch)
            if day.get("rollover_completed") and review["score"] is None:
                raise ValidationError("A completed review needs a score from 1 to 5.")
            day["review"] = review
            self._save_day(day_key, day)
            self.storage.prune_day_if_empty(day_key)
            exists = self.storage.day_exists(day_key)
            if not exists:
                day = template_day(day_key)
            return {"day": day, "exists": exists}

    def finalize_review(self, day_key: str, payload: Any = None) -> dict[str, Any]:
        day_key = require_day_key(day_key)
        if payload is None:
            payload = {}
        if not isinstance(payload, dict):
            raise ValidationError("Request body must be a JSON object.")
        patch = self._review_patch(payload)
        with self.storage.lock:
            day = self._load_day(day_key)
            day["review"] = self._apply_review_patch(day["review"], patch)
            if day["review"]["score"] is None:
                raise ValidationError("Choose an end-of-day score from 1 to 5 before finishing the review.")
            pending = pending_goals(day)
            if pending:
                raise ConflictError(
                    f"{len(pending)} unfinished goal{'s' if len(pending) != 1 else ''} still need a decision "
                    "before the review can be completed.",
                    details={"pending_goal_ids": [g["id"] for g in pending]},
                )
            day["rollover_completed"] = True
            day["finalized_at"] = utc_now_iso()
            self._save_day(day_key, day)
            return {"day": day}

    # ------------------------------------------------------------------ rollover
    def rollover_action(self, day_key: str, payload: Any) -> dict[str, Any]:
        """Resolve one unfinished goal: complete, carry to tomorrow, or drop."""
        day_key = require_day_key(day_key)
        if not isinstance(payload, dict):
            raise ValidationError("Request body must be a JSON object.")
        goal_id = payload.get("goal_id")
        action = payload.get("action")
        if not isinstance(goal_id, str) or not goal_id:
            raise ValidationError("goal_id is required.")
        if action not in ("complete", "carry", "drop"):
            raise ValidationError("action must be complete, carry or drop.")
        reason = ""
        if action == "drop":
            reason = clean_text(payload.get("reason") or "", "Reason", max_len=500)

        with self.storage.lock:
            source = self._load_day(day_key)
            goal = next((g for g in source["goals"] if g["id"] == goal_id), None)
            if goal is None:
                raise NotFoundError("Daily goal not found on that date.")
            if goal["status"] != "active" or goal["completed"]:
                raise ConflictError("This goal has already been resolved.")

            now = utc_now_iso()
            next_day_key = shift_day(day_key, 1)

            if action == "complete":
                self.storage.backup_many([self.storage.rel_day(day_key)])
                goal["completed"] = True
                goal["status"] = "completed"
                goal["completed_at"] = now
                self._reopen_review_if_needed(source)
                self._save_day(day_key, source)
                return {
                    "action": "complete",
                    "day": source,
                    "goal": goal,
                    "next_day": None,
                    "created_goal": None,
                    "reopened_target": False,
                }

            if action == "drop":
                self.storage.backup_many([self.storage.rel_day(day_key)])
                goal["completed"] = False
                goal["status"] = "dropped"
                goal["dropped_at"] = now
                if reason:
                    goal["dropped_reason"] = reason
                else:
                    goal.pop("dropped_reason", None)
                self._reopen_review_if_needed(source)
                self._save_day(day_key, source)
                return {
                    "action": "drop",
                    "day": source,
                    "goal": goal,
                    "next_day": None,
                    "created_goal": None,
                    "reopened_target": False,
                }

            # carry: snapshot both records before touching either one.
            target = self._load_day(next_day_key)
            self.storage.backup_many(
                [self.storage.rel_day(day_key), self.storage.rel_day(next_day_key)]
            )
            existing_target = next(
                (
                    g
                    for g in target["goals"]
                    if g.get("source_goal_id") == goal["id"] and g.get("carried_from") == day_key
                ),
                None,
            )
            if existing_target is None:
                created_goal: dict[str, Any] = {
                    "id": self._new_goal_id(target),
                    "title": goal["title"],
                    "completed": False,
                    "linked_yearly_ids": list(goal["linked_yearly_ids"]),
                    "carried_from": day_key,
                    "carry_count": int(goal["carry_count"]) + 1,
                    "status": "active",
                    "created_at": now,
                    "completed_at": None,
                    "source_goal_id": goal["id"],
                    "root_carried_from": goal.get("root_carried_from") or day_key,
                }
                target["goals"].append(created_goal)
            else:
                created_goal = existing_target

            reopened_target = False
            if target.get("rollover_completed") and pending_goals(target):
                target["rollover_completed"] = False
                target["finalized_at"] = None
                reopened_target = True

            # Write the copy first: a crash in between can at worst leave a reusable copy,
            # never lose the goal.
            self._save_day(next_day_key, target)
            goal["completed"] = False
            goal["status"] = "carried"
            goal["carried_at"] = now
            goal["carried_to"] = next_day_key
            self._save_day(day_key, source)
            return {
                "action": "carry",
                "day": source,
                "goal": goal,
                "next_day": target,
                "next_day_key": next_day_key,
                "created_goal": created_goal,
                "already_existed": existing_target is not None,
                "reopened_target": reopened_target,
            }

    # ------------------------------------------------------------------ analytics / export
    def analytics(self, anchor: str, horizon: str = "year") -> dict[str, Any]:
        from .analytics import build_analytics

        anchor = require_day_key(anchor, "date")
        return build_analytics(
            anchor=anchor,
            horizon=horizon,
            today=self.today(),
            days=self._all_days(),
            yearly_goals=self._load_goals(),
        )

    def export_digest(self, scope: str, key: str) -> dict[str, str]:
        from .digest import build_digest

        if scope not in ("day", "month", "year"):
            raise ValidationError("scope must be day, month or year.")
        if scope == "day":
            key = require_day_key(key, "key")
        elif scope == "month":
            key = require_month_key(key, "key")
        else:
            key = require_year_key(key, "key")
        markdown = build_digest(
            scope=scope,
            key=key,
            today=self.today(),
            days=self._all_days(),
            yearly_goals=self._load_goals(),
        )
        filename = f"khatwa-digest-{scope}-{key}.md"
        return {"markdown": markdown, "filename": filename, "scope": scope, "key": key}
