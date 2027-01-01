"""Multi-horizon analytics computed from the local JSON store."""

from __future__ import annotations

import calendar
import math
from datetime import date, timedelta
from typing import Any

from .domain import (
    ValidationError,
    day_has_activity,
    days_in_range,
    iter_days,
    month_bounds,
    normalize_review,
    review_is_empty,
    week_bounds,
    year_bounds,
)

MONTHS = [
    "January", "February", "March", "April", "May", "June",
    "July", "August", "September", "October", "November", "December",
]
MONTHS_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]
HORIZONS = ("day", "week", "month", "year")


def _r(value: float | None, digits: int = 4) -> float | None:
    if value is None:
        return None
    return round(float(value), digits)


def _pct(numerator: int, denominator: int) -> float | None:
    return _r(numerator / denominator, 4) if denominator else None


def _long_date(day_key: str) -> str:
    d = date.fromisoformat(day_key)
    return f"{WEEKDAYS[d.weekday()]}, {d.day} {MONTHS[d.month - 1]} {d.year}"


def _range_for(anchor: str, horizon: str) -> tuple[str, str, str]:
    day = date.fromisoformat(anchor)
    if horizon == "day":
        return anchor, anchor, _long_date(anchor)
    if horizon == "week":
        start, end = week_bounds(anchor)
        start_d, end_d = date.fromisoformat(start), date.fromisoformat(end)
        if start_d.year == end_d.year:
            label = f"{start_d.day} {MONTHS_SHORT[start_d.month - 1]} – {end_d.day} {MONTHS_SHORT[end_d.month - 1]} {end_d.year}"
        else:
            label = (
                f"{start_d.day} {MONTHS_SHORT[start_d.month - 1]} {start_d.year} – "
                f"{end_d.day} {MONTHS_SHORT[end_d.month - 1]} {end_d.year}"
            )
        return start, end, label
    if horizon == "month":
        start, end = month_bounds(day.year, day.month)
        return start, end, f"{MONTHS[day.month - 1]} {day.year}"
    start, end = year_bounds(day.year)
    return start, end, str(day.year)


def _period_bounds(anchor: str, horizon: str) -> tuple[str, str]:
    if horizon == "day":
        return anchor, anchor
    if horizon == "week":
        return week_bounds(anchor)
    if horizon == "month":
        d = date.fromisoformat(anchor)
        return month_bounds(d.year, d.month)
    d = date.fromisoformat(anchor)
    return year_bounds(d.year)


def _day_metrics(day_key: str, days: dict[str, dict[str, Any]]) -> dict[str, Any]:
    day = days.get(day_key)
    if day is None:
        return {
            "date": day_key,
            "goals_total": 0,
            "completed": 0,
            "active": 0,
            "carried": 0,
            "dropped": 0,
            "completion_rate": None,
            "score": None,
            "reviewed": False,
            "active_day": False,
            "carry_instances": 0,
            "total_carry_count": 0,
        }
    goals = day["goals"]
    counts = {"active": 0, "completed": 0, "carried": 0, "dropped": 0}
    carry_instances = 0
    total_carry_count = 0
    for goal in goals:
        status = goal["status"]
        counts[status] = counts.get(status, 0) + 1
        carry = int(goal.get("carry_count") or 0)
        if carry > 0:
            carry_instances += 1
            total_carry_count += carry
    total = len(goals)
    review = normalize_review(day.get("review"))
    return {
        "date": day_key,
        "goals_total": total,
        "completed": counts["completed"],
        "active": counts["active"],
        "carried": counts["carried"],
        "dropped": counts["dropped"],
        "completion_rate": _pct(counts["completed"], total),
        "score": review["score"],
        "reviewed": bool(day.get("rollover_completed")),
        "active_day": day_has_activity(day),
        "carry_instances": carry_instances,
        "total_carry_count": total_carry_count,
    }


def _aggregate(daily: list[dict[str, Any]]) -> dict[str, Any]:
    days_count = len(daily)
    total = sum(d["goals_total"] for d in daily)
    completed = sum(d["completed"] for d in daily)
    active = sum(d["active"] for d in daily)
    carried = sum(d["carried"] for d in daily)
    dropped = sum(d["dropped"] for d in daily)
    resolved = completed + carried + dropped
    active_days = sum(1 for d in daily if d["active_day"])
    reviewed_days = sum(1 for d in daily if d["reviewed"])
    days_with_goals = sum(1 for d in daily if d["goals_total"] > 0)
    carry_instances = sum(d["carry_instances"] for d in daily)
    total_carry_count = sum(d["total_carry_count"] for d in daily)
    scores = [d["score"] for d in daily if d["score"] is not None]
    avg_score = _r(sum(scores) / len(scores), 2) if scores else None
    return {
        "days_in_range": days_count,
        "total_goals": total,
        "completed_goals": completed,
        "active_goals": active,
        "carried_goals": carried,
        "dropped_goals": dropped,
        "resolved_goals": resolved,
        "completion_rate": _pct(completed, total),
        "rollover_rate": _pct(carried, resolved),
        "avg_goals_per_day": _r(total / days_count, 2) if days_count else None,
        "avg_goals_per_active_day": _r(total / active_days, 2) if active_days else None,
        "days_with_goals": days_with_goals,
        "active_days": active_days,
        "reviewed_days": reviewed_days,
        "reviewed_rate": _pct(reviewed_days, days_count),
        "carry_instances": carry_instances,
        "total_carry_count": total_carry_count,
        "avg_carry_count": _r(total_carry_count / carry_instances, 2) if carry_instances else None,
        "scored_days": len(scores),
        "avg_score": avg_score,
        "min_score": min(scores) if scores else None,
        "max_score": max(scores) if scores else None,
    }


def _pearson(pairs: list[tuple[float, float]]) -> float | None:
    n = len(pairs)
    if n < 3:
        return None
    mean_x = sum(x for x, _ in pairs) / n
    mean_y = sum(y for _, y in pairs) / n
    cov = sum((x - mean_x) * (y - mean_y) for x, y in pairs)
    var_x = sum((x - mean_x) ** 2 for x, _ in pairs)
    var_y = sum((y - mean_y) ** 2 for _, y in pairs)
    denom = math.sqrt(var_x * var_y)
    if denom == 0:
        return None
    return _r(cov / denom, 3)


def _streaks(reviewed: set[str], today: str) -> tuple[int, int]:
    if not reviewed:
        return 0, 0
    ordered = sorted(reviewed)
    longest = 0
    run = 0
    previous: date | None = None
    for key in ordered:
        current = date.fromisoformat(key)
        if previous is not None and current - previous == timedelta(days=1):
            run += 1
        else:
            run = 1
        longest = max(longest, run)
        previous = current

    today_d = date.fromisoformat(today)
    cursor: date | None = None
    if today in reviewed:
        cursor = today_d
    elif (today_d - timedelta(days=1)).isoformat() in reviewed:
        cursor = today_d - timedelta(days=1)
    current_streak = 0
    while cursor is not None and cursor.isoformat() in reviewed:
        current_streak += 1
        cursor -= timedelta(days=1)
    return current_streak, longest


def _most_carried(days: dict[str, dict[str, Any]]) -> list[dict[str, Any]]:
    groups: dict[str, dict[str, Any]] = {}
    for key in sorted(days):
        for goal in days[key]["goals"]:
            carry = int(goal.get("carry_count") or 0)
            if carry <= 0 and goal["status"] != "carried":
                continue
            norm = " ".join(goal["title"].casefold().split())
            entry = groups.setdefault(
                norm,
                {
                    "key": norm,
                    "title": goal["title"],
                    "max_carry_count": 0,
                    "total_carry_count": 0,
                    "carried_events": 0,
                    "instances": 0,
                    "completed": 0,
                    "dropped": 0,
                    "carried": 0,
                    "active": 0,
                    "last_date": key,
                    "last_status": goal["status"],
                },
            )
            entry["title"] = goal["title"]
            entry["instances"] += 1
            entry["max_carry_count"] = max(entry["max_carry_count"], carry)
            entry["total_carry_count"] += carry
            status = goal["status"]
            if status == "completed":
                entry["completed"] += 1
            elif status == "dropped":
                entry["dropped"] += 1
            elif status == "carried":
                entry["carried"] += 1
                entry["carried_events"] += 1
            else:
                entry["active"] += 1
            entry["last_date"] = key
            entry["last_status"] = status
    ranked = sorted(
        groups.values(),
        key=lambda e: (
            -e["max_carry_count"],
            -e["carried_events"],
            -e["total_carry_count"],
            e["title"].casefold(),
        ),
    )
    for entry in ranked:
        entry["stalled"] = entry["last_status"] in ("active", "carried") and entry["max_carry_count"] >= 2
    return ranked[:10]


def _alignment(
    period_days: list[str],
    days: dict[str, dict[str, Any]],
    yearly_goals: list[dict[str, Any]],
    year: int,
) -> dict[str, Any]:
    yearly_by_id = {g["id"]: g for g in yearly_goals}
    referenced: set[str] = set()
    for key in period_days:
        for goal in days.get(key, {}).get("goals", []):
            for anchor_id in goal["linked_yearly_ids"]:
                if anchor_id in yearly_by_id:
                    referenced.add(anchor_id)

    by_yearly: dict[str, dict[str, Any]] = {}
    for goal in yearly_goals:
        if goal["year"] == year or goal["id"] in referenced:
            by_yearly[goal["id"]] = {
                "id": goal["id"],
                "title": goal["title"],
                "category": goal["category"],
                "status": goal["status"],
                "year": goal["year"],
                "total_goals": 0,
                "completed_goals": 0,
                "carried_goals": 0,
                "dropped_goals": 0,
                "active_goals": 0,
                "completion_rate": None,
            }

    by_category: dict[str, dict[str, Any]] = {}

    def ensure_category(name: str) -> dict[str, Any]:
        return by_category.setdefault(
            name,
            {
                "category": name,
                "total_goals": 0,
                "completed_goals": 0,
                "carried_goals": 0,
                "dropped_goals": 0,
                "active_goals": 0,
                "completion_rate": None,
            },
        )

    for goal in yearly_goals:
        if goal["year"] == year:
            ensure_category(goal["category"] or "General")

    linked_instances = 0
    unlinked_instances = 0
    unlinked_completed = 0
    total_instances = 0

    for key in period_days:
        for goal in days.get(key, {}).get("goals", []):
            total_instances += 1
            valid_links = [i for i in goal["linked_yearly_ids"] if i in yearly_by_id]
            if not valid_links:
                unlinked_instances += 1
                if goal["status"] == "completed":
                    unlinked_completed += 1
                continue
            linked_instances += 1
            categories: set[str] = set()
            for anchor_id in valid_links:
                anchor = yearly_by_id[anchor_id]
                bucket = by_yearly.get(anchor_id)
                if bucket is None:
                    bucket = {
                        "id": anchor["id"],
                        "title": anchor["title"],
                        "category": anchor["category"],
                        "status": anchor["status"],
                        "year": anchor["year"],
                        "total_goals": 0,
                        "completed_goals": 0,
                        "carried_goals": 0,
                        "dropped_goals": 0,
                        "active_goals": 0,
                        "completion_rate": None,
                    }
                    by_yearly[anchor_id] = bucket
                bucket["total_goals"] += 1
                bucket[f"{goal['status']}_goals"] = bucket.get(f"{goal['status']}_goals", 0) + 1
                categories.add(anchor["category"] or "General")
            for category in categories:
                bucket = ensure_category(category)
                bucket["total_goals"] += 1
                bucket[f"{goal['status']}_goals"] = bucket.get(f"{goal['status']}_goals", 0) + 1

    for bucket in list(by_yearly.values()) + list(by_category.values()):
        bucket["completion_rate"] = _pct(bucket["completed_goals"], bucket["total_goals"])

    yearly_list = sorted(
        by_yearly.values(),
        key=lambda b: (-b["total_goals"], -b["completed_goals"], b["title"].casefold()),
    )
    category_list = sorted(
        by_category.values(),
        key=lambda b: (-b["total_goals"], b["category"].casefold()),
    )
    return {
        "total_instances": total_instances,
        "linked_instances": linked_instances,
        "unlinked_instances": unlinked_instances,
        "unlinked_completed": unlinked_completed,
        "linked_goal_rate": _pct(linked_instances, total_instances),
        "linked_completion_rate": _linked_completion(period_days, days, yearly_by_id),
        "by_yearly": yearly_list,
        "by_category": category_list,
    }


def _linked_completion(
    period_days: list[str],
    days: dict[str, dict[str, Any]],
    yearly_by_id: dict[str, dict[str, Any]],
) -> float | None:
    linked = 0
    completed = 0
    for key in period_days:
        for goal in days.get(key, {}).get("goals", []):
            if any(i in yearly_by_id for i in goal["linked_yearly_ids"]):
                linked += 1
                if goal["status"] == "completed":
                    completed += 1
    return _pct(completed, linked)


def _reflections(year: int, days: dict[str, dict[str, Any]]) -> list[dict[str, Any]]:
    entries: list[dict[str, Any]] = []
    prefix = f"{year:04d}-"
    for key in sorted(days):
        if not key.startswith(prefix):
            continue
        day = days[key]
        review = normalize_review(day["review"])
        if review_is_empty(review) and not day.get("rollover_completed"):
            continue
        metrics = _day_metrics(key, days)
        entries.append(
            {
                "date": key,
                "score": review["score"],
                "wins": review["wins"],
                "blockers": review["blockers"],
                "notes": review["notes"],
                "rollover_completed": bool(day.get("rollover_completed")),
                "finalized_at": day.get("finalized_at"),
                "goals_total": metrics["goals_total"],
                "completed": metrics["completed"],
                "completion_rate": metrics["completion_rate"],
            }
        )
    entries.sort(key=lambda e: e["date"], reverse=True)
    return entries


def build_analytics(
    *,
    anchor: str,
    horizon: str,
    today: str,
    days: dict[str, dict[str, Any]],
    yearly_goals: list[dict[str, Any]],
) -> dict[str, Any]:
    if horizon not in HORIZONS:
        raise ValidationError("horizon must be one of: day, week, month, year.")
    start, end, label = _range_for(anchor, horizon)
    year = date.fromisoformat(anchor).year
    period_days = list(iter_days(start, end))
    daily = [_day_metrics(key, days) for key in period_days]
    summary = _aggregate(daily)

    # Completion rate at every horizon, always anchored on the chosen date.
    rates_by_horizon: dict[str, Any] = {}
    for name, bounds in (
        ("day", (anchor, anchor)),
        ("week", week_bounds(anchor)),
        ("month", month_bounds(date.fromisoformat(anchor).year, date.fromisoformat(anchor).month)),
        ("year", year_bounds(year)),
    ):
        sub = [_day_metrics(key, days) for key in iter_days(*bounds)]
        agg = _aggregate(sub)
        rates_by_horizon[name] = {
            "start": bounds[0],
            "end": bounds[1],
            "total_goals": agg["total_goals"],
            "completed_goals": agg["completed_goals"],
            "completion_rate": agg["completion_rate"],
            "reviewed_days": agg["reviewed_days"],
        }

    reviewed_dates = {key for key, day in days.items() if day.get("rollover_completed")}
    current_streak, longest_streak = _streaks(reviewed_dates, today)

    # Monthly series for the selected calendar year.
    monthly: list[dict[str, Any]] = []
    for month in range(1, 13):
        start_m, end_m = month_bounds(year, month)
        month_daily = [_day_metrics(key, days) for key in iter_days(start_m, end_m)]
        agg = _aggregate(month_daily)
        monthly.append(
            {
                "month": f"{year:04d}-{month:02d}",
                "label": MONTHS_SHORT[month - 1],
                "days_in_month": calendar.monthrange(year, month)[1],
                "goals_total": agg["total_goals"],
                "completed": agg["completed_goals"],
                "completion_rate": agg["completion_rate"],
                "avg_score": agg["avg_score"],
                "reviewed_days": agg["reviewed_days"],
                "active_days": agg["active_days"],
            }
        )

    scored = [d for d in daily if d["score"] is not None]
    distribution = [0, 0, 0, 0, 0]
    for d in scored:
        if 1 <= d["score"] <= 5:
            distribution[d["score"] - 1] += 1
    pairs = [
        (float(d["score"]), float(d["completion_rate"]))
        for d in daily
        if d["score"] is not None and d["completion_rate"] is not None and d["goals_total"] > 0
    ]
    scores_block = {
        "avg": _r(sum(d["score"] for d in scored) / len(scored), 2) if scored else None,
        "min": min((d["score"] for d in scored), default=None),
        "max": max((d["score"] for d in scored), default=None),
        "scored_days": len(scored),
        "distribution": distribution,
        "correlation": _pearson(pairs),
        "correlation_n": len(pairs),
        "trend": [
            {
                "date": d["date"],
                "score": d["score"],
                "completion_rate": d["completion_rate"],
                "goals_total": d["goals_total"],
                "completed": d["completed"],
            }
            for d in scored
        ],
    }

    friction = {
        "rollover_rate": summary["rollover_rate"],
        "avg_carry_count": summary["avg_carry_count"],
        "carry_instances": summary["carry_instances"],
        "total_carry_count": summary["total_carry_count"],
        "breakdown": {
            "completed": summary["completed_goals"],
            "carried": summary["carried_goals"],
            "dropped": summary["dropped_goals"],
            "active": summary["active_goals"],
        },
        "most_carried": _most_carried(days),
    }

    alignment = _alignment(period_days, days, yearly_goals, year)

    heatmap = [_day_metrics(key, days) for key in iter_days(*year_bounds(year))]
    year_reflections = _reflections(year, days)

    return {
        "generated_at": utc_now_iso(),
        "today": today,
        "horizon": horizon,
        "anchor": anchor,
        "year": year,
        "range": {
            "start": start,
            "end": end,
            "label": label,
            "days": _days_count(start, end),
        },
        "summary": summary,
        "streaks": {
            "current_review_streak": current_streak,
            "longest_review_streak": longest_streak,
            "active_logging_days": summary["active_days"],
            "days_with_completed_reviews": summary["reviewed_days"],
            "active_logging_days_all_time": sum(1 for key in days if day_has_activity(days[key])),
            "reviewed_days_all_time": len(reviewed_dates),
        },
        "rates_by_horizon": rates_by_horizon,
        "series": {"daily": daily, "monthly": monthly},
        "scores": scores_block,
        "friction": friction,
        "alignment": alignment,
        "heatmap": heatmap,
        "reflections": year_reflections,
    }


def _days_count(start: str, end: str) -> int:
    return (date.fromisoformat(end) - date.fromisoformat(start)).days + 1


def utc_now_iso() -> str:
    from .storage import utc_now_iso as _now

    return _now()
