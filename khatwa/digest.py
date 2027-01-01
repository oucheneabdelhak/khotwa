"""Markdown digest exports for a day, month or year."""

from __future__ import annotations

from datetime import date
from typing import Any

from .analytics import MONTHS, WEEKDAYS, _most_carried, _streaks
from .domain import iter_days, month_bounds, normalize_review, pending_goals, review_is_empty, year_bounds
from .storage import utc_now_iso

SCORE_WORDS = {1: "Rough", 2: "Shaky", 3: "Okay", 4: "Good", 5: "Great"}
STATUS_WORDS = {
    "completed": "Completed",
    "carried": "Carried to next day",
    "dropped": "Dropped",
    "active": "In progress",
}


def _pct(value: float | None) -> str:
    if value is None:
        return "—"
    return f"{value * 100:.0f}%"


def _num(value: float | None, digits: int = 2) -> str:
    if value is None:
        return "—"
    if float(value).is_integer():
        return str(int(value))
    return f"{value:.{digits}f}".rstrip("0").rstrip(".")


def _inline(text: Any, limit: int = 140) -> str:
    value = " ".join(str(text or "").split())
    if len(value) > limit:
        value = value[: limit - 1].rstrip() + "…"
    return value.replace("|", "\\|")


def _block(text: Any) -> str:
    value = str(text or "").strip()
    return value if value else "_Nothing recorded._"


def _anchor_titles(yearly_by_id: dict[str, dict[str, Any]]) -> dict[str, str]:
    return {gid: g["title"] for gid, g in yearly_by_id.items()}


def _long_date(day_key: str) -> str:
    d = date.fromisoformat(day_key)
    return f"{WEEKDAYS[d.weekday()]}, {d.day} {MONTHS[d.month - 1]} {d.year}"


def _status_summary(goals: list[dict[str, Any]]) -> dict[str, int]:
    counts = {"completed": 0, "carried": 0, "dropped": 0, "active": 0}
    for goal in goals:
        counts[goal["status"]] = counts.get(goal["status"], 0) + 1
    return counts


def _scores(days_list: list[dict[str, Any]]) -> list[int]:
    return [
        normalize_review(day.get("review"))["score"]
        for day in days_list
        if normalize_review(day.get("review"))["score"] is not None
    ]


def _review_block(review: dict[str, Any]) -> list[str]:
    score = review.get("score")
    score_text = f"{score}/5 — {SCORE_WORDS[score]}" if score in SCORE_WORDS else "Not scored"
    return [
        f"**End-of-day score:** {score_text}",
        "",
        "### Wins",
        _block(review.get("wins")),
        "",
        "### Blockers",
        _block(review.get("blockers")),
        "",
        "### Notes",
        _block(review.get("notes")),
    ]


def _goals_table(goals: list[dict[str, Any]], titles: dict[str, str]) -> list[str]:
    if not goals:
        return ["_No goals were recorded for this day._"]
    lines = [
        "| Status | Goal | Linked anchors | Carry history |",
        "| --- | --- | --- | --- |",
    ]
    for goal in goals:
        links = ", ".join(titles.get(i, i) for i in goal["linked_yearly_ids"]) or "—"
        carry = "—"
        if goal.get("carry_count"):
            carry = f"carried {goal['carry_count']}×"
        if goal["status"] == "carried" and goal.get("carried_to"):
            carry = f"{carry}; to {goal['carried_to']}" if carry != "—" else f"to {goal['carried_to']}"
        if goal["status"] == "dropped" and goal.get("dropped_reason"):
            carry = f"{carry} — {_inline(goal['dropped_reason'], 80)}" if carry != "—" else _inline(goal["dropped_reason"], 80)
        lines.append(
            f"| {STATUS_WORDS.get(goal['status'], goal['status'])} | {_inline(goal['title'], 120)} | "
            f"{_inline(links, 120)} | {carry} |"
        )
    return lines


def _day_digest(day_key: str, days: dict[str, dict[str, Any]], yearly_by_id: dict[str, dict[str, Any]]) -> str:
    day = days.get(day_key)
    lines: list[str] = [
        "# خطوة — Daily Digest",
        "",
        f"**{_long_date(day_key)}** · `{day_key}`",
        "",
    ]
    if day is None:
        lines += ["_No record was logged for this day._", ""]
        return "\n".join(lines).rstrip() + "\n"

    goals = day["goals"]
    review = normalize_review(day["review"])
    counts = _status_summary(goals)
    total = len(goals)
    rate = counts["completed"] / total if total else None
    score_text = (
        f"{review['score']}/5 ({SCORE_WORDS[review['score']]})"
        if review["score"] in SCORE_WORDS
        else "—"
    )
    lines += [
        "## Overview",
        "",
        f"- Goals completed: **{counts['completed']} / {total}** ({_pct(rate)})",
        f"- In progress: {counts['active']} · Carried: {counts['carried']} · Dropped: {counts['dropped']}",
        f"- Review completed: {'Yes' if day.get('rollover_completed') else 'No'}",
        f"- End-of-day score: {score_text}",
        "",
        "## Goals",
        "",
    ]
    lines += _goals_table(goals, _anchor_titles(yearly_by_id))
    lines += ["", "## Reflection", ""]
    lines += _review_block(review)
    lines += ["", "---", "", f"_Exported from Khatwa on {utc_now_iso()}._", ""]
    return "\n".join(lines).rstrip() + "\n"


def _month_digest(month_key: str, days: dict[str, dict[str, Any]], yearly_goals: list[dict[str, Any]]) -> str:
    year, month = int(month_key[:4]), int(month_key[5:7])
    start, end = month_bounds(year, month)
    all_dates = list(iter_days(start, end))
    present = [days[k] for k in all_dates if k in days]
    all_goals = [g for day in present for g in day["goals"]]
    counts = _status_summary(all_goals)
    total = len(all_goals)
    rate = counts["completed"] / total if total else None
    scores = _scores(present)
    reviewed_days = sum(1 for day in present if day.get("rollover_completed"))
    active_days = sum(
        1
        for day in present
        if day["goals"] or not review_is_empty(day["review"]) or day.get("rollover_completed")
    )
    carried_marked = [g for g in all_goals if g.get("carry_count", 0) > 0]
    avg_carry = (
        sum(g["carry_count"] for g in carried_marked) / len(carried_marked) if carried_marked else None
    )

    lines: list[str] = [
        "# خطوة — Monthly Digest",
        "",
        f"**{MONTHS[month - 1]} {year}** · `{month_key}`",
        "",
        "## Overview",
        "",
        f"- Goals completed: **{counts['completed']} / {total}** ({_pct(rate)})",
        f"- Carried forward: {counts['carried']} · Dropped: {counts['dropped']} · Still open: {counts['active']}",
        f"- Active logging days: {active_days} / {len(all_dates)} · Reviews completed: {reviewed_days}",
        f"- Average score: {_num(sum(scores) / len(scores) if scores else None)}"
        + (f" (min {min(scores)}, max {max(scores)})" if scores else ""),
        f"- Average carry count (carried goals): {_num(avg_carry)}",
        "",
        "## Yearly anchors this month",
        "",
    ]

    yearly_by_id = {g["id"]: g for g in yearly_goals}
    referenced = {i for g in all_goals for i in g["linked_yearly_ids"] if i in yearly_by_id}
    anchors = [g for g in yearly_goals if g["year"] == year or g["id"] in referenced]
    if anchors:
        lines += [
            "| Anchor | Theme | Linked goals | Completed | Rate |",
            "| --- | --- | --- | --- | --- |",
        ]
        for anchor in anchors:
            linked = [g for g in all_goals if anchor["id"] in g["linked_yearly_ids"]]
            done = sum(1 for g in linked if g["status"] == "completed")
            lines.append(
                f"| {_inline(anchor['title'], 80)} | {_inline(anchor['category'], 40)} | "
                f"{len(linked)} | {done} | {_pct(done / len(linked) if linked else None)} |"
            )
    else:
        lines.append("_No yearly anchors exist for this year._")

    lines += [
        "",
        "## Daily log",
        "",
    ]
    rows: list[str] = []
    for key in all_dates:
        day = days.get(key)
        if day is None:
            continue
        has_any = bool(day["goals"]) or not review_is_empty(day["review"]) or day.get("rollover_completed")
        if not has_any:
            continue
        review = normalize_review(day["review"])
        counts_day = _status_summary(day["goals"])
        score = f"{review['score']}/5" if review["score"] else "—"
        reflection = _inline(review.get("wins"), 90)
        if not reflection and review.get("notes"):
            reflection = _inline(review.get("notes"), 90)
        rows.append(
            f"| {key[8:10]} {MONTHS[month - 1][:3]} | {counts_day['completed']}/{len(day['goals'])} | "
            f"{score} | {'Yes' if day.get('rollover_completed') else 'No'} | {reflection or '—'} |"
        )
    if rows:
        lines += [
            "| Date | Done | Score | Review | Wins / note |",
            "| --- | --- | --- | --- | --- |",
        ] + rows
    else:
        lines.append("_No activity was recorded this month._")

    top_carried = [e for e in _most_carried({k: days[k] for k in all_dates if k in days}) if e["max_carry_count"] >= 1]
    if top_carried:
        lines += ["", "## Rollover watch", ""]
        for entry in top_carried[:5]:
            lines.append(
                f"- **{_inline(entry['title'], 90)}** — carried up to {entry['max_carry_count']}× "
                f"({entry['carried_events']} rollover decision{'s' if entry['carried_events'] != 1 else ''})"
            )
    lines += ["", "---", "", f"_Exported from Khatwa on {utc_now_iso()}._", ""]
    return "\n".join(lines).rstrip() + "\n"


def _year_digest(
    year_key: str,
    days: dict[str, dict[str, Any]],
    yearly_goals: list[dict[str, Any]],
    today: str,
) -> str:
    year = int(year_key)
    start, end = year_bounds(year)
    all_dates = list(iter_days(start, end))
    present = [days[k] for k in all_dates if k in days]
    year_days = {k: days[k] for k in all_dates if k in days}
    all_goals = [g for day in present for g in day["goals"]]
    counts = _status_summary(all_goals)
    total = len(all_goals)
    rate = counts["completed"] / total if total else None
    scores = _scores(present)
    reviewed = {k for k, day in year_days.items() if day.get("rollover_completed")}
    current_streak, longest_streak = _streaks(reviewed, today)
    active_days = sum(
        1
        for day in present
        if day["goals"] or not review_is_empty(day["review"]) or day.get("rollover_completed")
    )
    carried_marked = [g for g in all_goals if g.get("carry_count", 0) > 0]
    avg_carry = (
        sum(g["carry_count"] for g in carried_marked) / len(carried_marked) if carried_marked else None
    )

    lines: list[str] = [
        "# خطوة — Yearly Digest",
        "",
        f"**{year}** · `{year_key}`",
        "",
        "## Overview",
        "",
        f"- Goals completed: **{counts['completed']} / {total}** ({_pct(rate)})",
        f"- Carried forward: {counts['carried']} · Dropped: {counts['dropped']} · Still open: {counts['active']}",
        f"- Active logging days: {active_days} · Reviews completed: {len(reviewed)}",
        f"- Review streak: current {current_streak}, longest {longest_streak}",
        f"- Average score: {_num(sum(scores) / len(scores) if scores else None)}"
        + (f" (min {min(scores)}, max {max(scores)})" if scores else ""),
        f"- Average carry count (carried goals): {_num(avg_carry)}",
        "",
        "## Yearly anchors",
        "",
    ]

    year_anchors = [g for g in yearly_goals if g["year"] == year]
    if year_anchors:
        lines += [
            "| Anchor | Theme | Target | Status | Linked | Done | Rate |",
            "| --- | --- | --- | --- | --- | --- | --- |",
        ]
        for anchor in year_anchors:
            linked = [g for g in all_goals if anchor["id"] in g["linked_yearly_ids"]]
            done = sum(1 for g in linked if g["status"] == "completed")
            lines.append(
                f"| {_inline(anchor['title'], 70)} | {_inline(anchor['category'], 30)} | "
                f"{_inline(anchor.get('target_metric') or '—', 40)} | {anchor['status'].title()} | "
                f"{len(linked)} | {done} | {_pct(done / len(linked) if linked else None)} |"
            )
    else:
        lines.append("_No yearly anchors were defined for this year._")

    lines += [
        "",
        "## Month by month",
        "",
        "| Month | Done | Completion | Avg score | Reviewed days | Active days |",
        "| --- | --- | --- | --- | --- | --- |",
    ]
    for month in range(1, 13):
        m_start, m_end = month_bounds(year, month)
        m_days = [days[k] for k in iter_days(m_start, m_end) if k in days]
        m_goals = [g for day in m_days for g in day["goals"]]
        m_counts = _status_summary(m_goals)
        m_scores = _scores(m_days)
        m_total = len(m_goals)
        m_reviewed = sum(1 for day in m_days if day.get("rollover_completed"))
        m_active = sum(
            1
            for day in m_days
            if day["goals"] or not review_is_empty(day["review"]) or day.get("rollover_completed")
        )
        lines.append(
            f"| {MONTHS[month - 1]} {year} | {m_counts['completed']}/{m_total} | "
            f"{_pct(m_counts['completed'] / m_total if m_total else None)} | "
            f"{_num(sum(m_scores) / len(m_scores) if m_scores else None)} | {m_reviewed} | {m_active} |"
        )

    reflections = []
    for key in sorted(year_days, reverse=True):
        review = normalize_review(year_days[key].get("review"))
        if not review_is_empty(review):
            reflections.append((key, review))
    if reflections:
        lines += ["", "## Recent reflections", ""]
        for key, review in reflections[:6]:
            score = f"{review['score']}/5 ({SCORE_WORDS[review['score']]})" if review["score"] else "unscored"
            lines += [f"### {_long_date(key)} · score {score}", ""]
            if review["wins"]:
                lines += [f"**Wins:** {_inline(review['wins'], 300)}", ""]
            if review["blockers"]:
                lines += [f"**Blockers:** {_inline(review['blockers'], 300)}", ""]
            if review["notes"]:
                lines += [f"**Notes:** {_inline(review['notes'], 300)}", ""]

    carried = _most_carried(year_days)
    if carried:
        lines += ["## Rollover watch", ""]
        for entry in carried[:6]:
            lines.append(
                f"- **{_inline(entry['title'], 90)}** — carried up to {entry['max_carry_count']}× "
                f"({entry['carried_events']} rollover decision{'s' if entry['carried_events'] != 1 else ''}; "
                f"last seen {entry['last_date']} as {STATUS_WORDS.get(entry['last_status'], entry['last_status']).lower()})"
            )
        lines.append("")

    lines += ["---", "", f"_Exported from Khatwa on {utc_now_iso()}._", ""]
    return "\n".join(lines).rstrip() + "\n"


def build_digest(
    *,
    scope: str,
    key: str,
    today: str,
    days: dict[str, dict[str, Any]],
    yearly_goals: list[dict[str, Any]],
) -> str:
    yearly_by_id = {g["id"]: g for g in yearly_goals}
    if scope == "day":
        return _day_digest(key, days, yearly_by_id)
    if scope == "month":
        return _month_digest(key, days, yearly_goals)
    return _year_digest(key, days, yearly_goals, today)
