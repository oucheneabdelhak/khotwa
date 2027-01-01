from __future__ import annotations

import http.client
import json
import tempfile
import threading
import unittest
from pathlib import Path

from app import create_server
from khatwa.domain import ConflictError, NotFoundError, ValidationError
from khatwa.service import Service
from khatwa.storage import Storage

STATIC_DIR = Path(__file__).resolve().parent.parent / "static"
DAY = "2027-01-05"


class ServiceTestCase(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.data_dir = Path(self._tmp.name) / "data"
        self.today = DAY
        self.storage = Storage(self.data_dir, today_provider=lambda: self.today)
        self.service = Service(self.storage, today_provider=lambda: self.today)
        self.service.initialize()

    def add_anchor(self, title: str = "Move my body", year: int = 2027, **extra):
        payload = {
            "year": year,
            "title": title,
            "category": extra.pop("category", "Health"),
            "target_metric": extra.pop("target_metric", "200 active days"),
            "description": extra.pop("description", "A steady habit."),
            "tags": extra.pop("tags", "health, energy"),
            **extra,
        }
        return self.service.create_yearly(payload)["goal"]

    def add_goal(self, day: str, title: str, linked: list[str] | None = None):
        return self.service.add_goal(
            day, {"title": title, "linked_yearly_ids": linked or []}
        )["goal"]


class StorageTests(ServiceTestCase):
    def test_initialize_creates_an_empty_store(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            storage = Storage(tmp, today_provider=lambda: DAY)
            service = Service(storage, today_provider=lambda: DAY)
            service.initialize()

            root = Path(tmp)
            self.assertTrue((root / "yearly_goals.json").is_file())
            self.assertEqual(json.loads((root / "yearly_goals.json").read_text(encoding="utf-8")), [])
            self.assertFalse(list((root / "days").glob("*.json")))

            day = service.get_day(DAY)
            self.assertFalse(day["exists"])
            self.assertEqual(day["goals"], [])
            self.assertEqual(service.list_yearly(2027)["goals"], [])

    def test_initialize_again_preserves_existing_data(self) -> None:
        anchor = self.add_anchor("Keep me")
        goal = self.add_goal(DAY, "Still here", [anchor["id"]])

        self.today = "2027-01-06"
        self.service.initialize()

        anchors = self.service.list_yearly(2027)["goals"]
        self.assertEqual([item["id"] for item in anchors], [anchor["id"]])
        day = self.service.get_day(DAY)
        self.assertEqual([item["id"] for item in day["goals"]], [goal["id"]])
        self.assertFalse((self.data_dir / "days" / "2027-01-06.json").exists())

    def test_backup_is_snapshotted_once_per_local_day(self) -> None:
        goal = self.add_anchor("First title")
        first_backup = self.data_dir / "backups" / DAY / "yearly_goals.json"
        self.assertTrue(first_backup.is_file())
        self.assertEqual(json.loads(first_backup.read_text(encoding="utf-8")), [])

        self.service.update_yearly(goal["id"], {"title": "Second title"})
        self.assertEqual(json.loads(first_backup.read_text(encoding="utf-8")), [])

        self.today = "2027-01-06"
        self.service.update_yearly(goal["id"], {"title": "Third title"})
        second_backup = self.data_dir / "backups" / self.today / "yearly_goals.json"
        self.assertTrue(second_backup.is_file())
        self.assertEqual(
            json.loads(second_backup.read_text(encoding="utf-8"))[0]["title"],
            "Second title",
        )
        self.assertFalse(list(self.data_dir.rglob("*.tmp")))

    def test_corrupt_file_recovers_from_latest_valid_backup(self) -> None:
        goal = self.add_anchor("Kept safe")
        self.today = "2027-01-06"
        self.service.update_yearly(goal["id"], {"title": "Updated safely"})
        self.today = "2027-01-07"
        self.service.update_yearly(goal["id"], {"title": "Final title"})
        target = self.data_dir / "yearly_goals.json"
        target.write_text("{ not valid json", encoding="utf-8")

        recovered = self.service.list_yearly(2027)["goals"]
        self.assertEqual([item["title"] for item in recovered], ["Updated safely"])
        warnings = self.service.drain_warnings()
        self.assertEqual(len(warnings), 1)
        self.assertIn("Recovered yearly_goals.json", warnings[0])
        quarantined = list((self.data_dir / "corrupt").glob("*yearly_goals.json"))
        self.assertEqual(len(quarantined), 1)
        self.assertEqual(quarantined[0].read_text(encoding="utf-8"), "{ not valid json")
        self.assertEqual(len(self.service.list_yearly(2027)["goals"]), 1)

    def test_corrupt_file_without_backup_starts_fresh_with_warning(self) -> None:
        bad_day = self.data_dir / "days" / f"{DAY}.json"
        bad_day.write_text("[]", encoding="utf-8")

        day = self.service.get_day(DAY)
        self.assertEqual(day["goals"], [])
        warnings = self.service.drain_warnings()
        self.assertEqual(len(warnings), 1)
        self.assertIn("no valid backup", warnings[0])
        self.assertTrue(list((self.data_dir / "corrupt").glob("*")))
        self.assertEqual(json.loads(bad_day.read_text(encoding="utf-8"))["date"], DAY)


class YearlyAnchorTests(ServiceTestCase):
    def test_create_list_get_and_normalisation(self) -> None:
        goal = self.add_anchor("  Read   more books  ", tags="reading, #learning, Reading")
        self.assertTrue(goal["id"].startswith("yg_"))
        self.assertEqual(goal["title"], "Read more books")
        self.assertEqual(goal["category"], "Health")
        self.assertEqual(goal["tags"], ["reading", "learning"])
        self.assertEqual(goal["status"], "active")
        self.assertIsNone(goal.get("archived_at"))
        self.assertEqual(self.service.get_yearly(goal["id"])["id"], goal["id"])

        listing = self.service.list_yearly(2027)
        self.assertEqual(listing["year"], 2027)
        stats = listing["goals"][0]["stats"]
        self.assertEqual(stats["total_goals"], 0)
        self.assertIsNone(stats["completion_rate"])
        self.assertEqual(self.service.list_yearly(2026)["goals"], [])

    def test_duplicate_title_only_blocked_within_same_year(self) -> None:
        self.add_anchor("Same name", 2027)
        with self.assertRaises(ConflictError):
            self.add_anchor("same NAME", 2027)
        other = self.add_anchor("Same name", 2028)
        self.assertEqual(other["year"], 2028)

    def test_partial_update_preserves_other_fields(self) -> None:
        goal = self.add_anchor("Original", description="Line one\nLine two")
        updated = self.service.update_yearly(goal["id"], {"title": "Renamed"})["goal"]
        self.assertEqual(updated["title"], "Renamed")
        self.assertEqual(updated["category"], "Health")
        self.assertEqual(updated["target_metric"], "200 active days")
        self.assertEqual(updated["description"], "Line one\nLine two")
        self.assertEqual(updated["tags"], ["health", "energy"])
        self.assertEqual(updated["created_at"], goal["created_at"])

        moved = self.service.update_yearly(goal["id"], {"year": 2028})["goal"]
        self.assertEqual(moved["year"], 2028)
        self.assertEqual(self.service.list_yearly(2027)["goals"], [])
        self.assertEqual(len(self.service.list_yearly(2028)["goals"]), 1)

    def test_status_transitions_set_and_clear_timestamps(self) -> None:
        goal = self.add_anchor("Finish things")
        archived = self.service.archive_yearly(goal["id"])["goal"]
        self.assertEqual(archived["status"], "archived")
        self.assertTrue(archived["archived_at"])

        restored = self.service.update_yearly(goal["id"], {"status": "active"})["goal"]
        self.assertEqual(restored["status"], "active")
        self.assertNotIn("archived_at", restored)

        completed = self.service.update_yearly(goal["id"], {"status": "completed"})["goal"]
        self.assertEqual(completed["status"], "completed")
        self.assertTrue(completed["completed_at"])

        reopened = self.service.update_yearly(goal["id"], {"status": "active"})["goal"]
        self.assertEqual(reopened["status"], "active")
        self.assertNotIn("completed_at", reopened)

    def test_validation_errors(self) -> None:
        with self.assertRaises(ValidationError):
            self.add_anchor("   ")
        with self.assertRaises(ValidationError):
            self.add_anchor("Bad year", 1899)
        with self.assertRaises(ValidationError):
            self.add_anchor("Bad status", status="paused")
        with self.assertRaises(ValidationError):
            self.add_anchor("Too many tags", tags=",".join(f"t{i}" for i in range(13)))
        with self.assertRaises(ValidationError):
            self.service.create_yearly(["not", "an", "object"])
        with self.assertRaises(NotFoundError):
            self.service.get_yearly("missing")
        with self.assertRaises(NotFoundError):
            self.service.update_yearly("missing", {"title": "Nope"})


class DailyGoalTests(ServiceTestCase):
    def test_add_update_link_and_delete_goal(self) -> None:
        anchor = self.add_anchor("Ship a project", category="Craft")
        other = self.add_anchor("Read books", category="Learning")
        added = self.service.add_goal(
            DAY, {"title": "  Draft the launch note  ", "linked_yearly_ids": [anchor["id"]]}
        )
        goal = added["goal"]
        self.assertEqual(goal["title"], "Draft the launch note")
        self.assertEqual(goal["linked_yearly_ids"], [anchor["id"]])
        self.assertEqual(goal["status"], "active")
        self.assertFalse(goal["completed"])
        self.assertEqual(goal["carry_count"], 0)

        completed = self.service.update_goal(DAY, goal["id"], {"completed": True})["goal"]
        self.assertTrue(completed["completed"])
        self.assertEqual(completed["status"], "completed")
        self.assertTrue(completed["completed_at"])

        reopened = self.service.update_goal(DAY, goal["id"], {"completed": False})["goal"]
        self.assertFalse(reopened["completed"])
        self.assertEqual(reopened["status"], "active")
        self.assertIsNone(reopened["completed_at"])

        edited = self.service.update_goal(
            DAY, goal["id"], {"title": "Write the launch note", "linked_yearly_ids": [anchor["id"], other["id"]]}
        )["goal"]
        self.assertEqual(edited["title"], "Write the launch note")
        self.assertEqual(edited["linked_yearly_ids"], [anchor["id"], other["id"]])

        stats = {item["id"]: item["stats"] for item in self.service.list_yearly(2027)["goals"]}
        self.assertEqual(stats[anchor["id"]]["total_goals"], 1)
        self.assertEqual(stats[anchor["id"]]["linked_days"], 1)
        self.assertEqual(stats[anchor["id"]]["last_linked_date"], DAY)
        self.assertEqual(stats[anchor["id"]]["active_goals"], 1)

        removed = self.service.delete_goal(DAY, goal["id"])
        self.assertFalse(removed["exists"])
        self.assertEqual(removed["day"]["goals"], [])
        self.assertFalse((self.data_dir / "days" / f"{DAY}.json").exists())

    def test_invalid_links_and_ids_are_rejected(self) -> None:
        with self.assertRaises(ValidationError):
            self.add_goal(DAY, "Orphan", ["yg_missing"])
        goal = self.add_goal(DAY, "Valid")
        with self.assertRaises(ValidationError):
            self.service.update_goal(DAY, goal["id"], {"linked_yearly_ids": "not-a-list"})
        with self.assertRaises(ValidationError):
            self.service.update_goal(DAY, goal["id"], {"title": "  "})
        with self.assertRaises(ValidationError):
            self.service.update_goal(DAY, goal["id"], {"completed": "yes"})
        with self.assertRaises(ValidationError):
            self.service.add_goal("2027-02-30", {"title": "Impossible day"})
        with self.assertRaises(NotFoundError):
            self.service.update_goal(DAY, "missing-goal", {"title": "Nope"})
        with self.assertRaises(NotFoundError):
            self.service.delete_goal(DAY, "missing-goal")

    def test_goal_can_link_to_archived_anchor(self) -> None:
        anchor = self.add_anchor("Old direction")
        self.service.archive_yearly(anchor["id"])
        goal = self.add_goal(DAY, "Still connected", [anchor["id"]])
        self.assertEqual(goal["linked_yearly_ids"], [anchor["id"]])


class ReviewAndRolloverTests(ServiceTestCase):
    def _three_goals(self):
        return [self.add_goal(DAY, title) for title in ("Walk", "Read", "Write")]

    def test_finalize_requires_score_and_resolved_goals(self) -> None:
        goals = self._three_goals()
        with self.assertRaises(ValidationError):
            self.service.finalize_review(DAY)
        with self.assertRaises(ValidationError):
            self.service.save_review(DAY, {"score": 6})

        self.service.save_review(DAY, {"score": 4, "wins": "Showed up", "blockers": "Rain", "notes": "Small start"})
        with self.assertRaises(ConflictError) as ctx:
            self.service.finalize_review(DAY)
        self.assertEqual(ctx.exception.status, 409)
        self.assertEqual(set(ctx.exception.details["pending_goal_ids"]), {goal["id"] for goal in goals})

        self.service.rollover_action(DAY, {"goal_id": goals[0]["id"], "action": "complete"})
        self.service.rollover_action(DAY, {"goal_id": goals[1]["id"], "action": "drop", "reason": "Not today"})
        self.service.rollover_action(DAY, {"goal_id": goals[2]["id"], "action": "carry"})

        result = self.service.finalize_review(DAY)
        day = result["day"]
        self.assertTrue(day["rollover_completed"])
        self.assertTrue(day["finalized_at"])
        self.assertEqual(day["review"]["score"], 4)
        self.assertEqual(day["review"]["wins"], "Showed up")
        self.assertEqual([goal["status"] for goal in day["goals"]], ["completed", "dropped", "carried"])

        edited = self.service.save_review(DAY, {"review": {"notes": "Edited after finishing"}})["day"]
        self.assertTrue(edited["rollover_completed"])
        self.assertEqual(edited["review"]["score"], 4)
        self.assertEqual(edited["review"]["notes"], "Edited after finishing")
        with self.assertRaises(ValidationError):
            self.service.save_review(DAY, {"score": None})
        self.assertTrue(self.service.finalize_review(DAY)["day"]["rollover_completed"])

    def test_carry_preserves_details_and_increments_count(self) -> None:
        anchor = self.add_anchor("Move")
        first = self.add_goal(DAY, "Walk twenty minutes", [anchor["id"]])
        result = self.service.rollover_action(DAY, {"goal_id": first["id"], "action": "carry"})
        self.assertEqual(result["action"], "carry")
        next_key = "2027-01-06"
        self.assertEqual(result["next_day_key"], next_key)
        self.assertFalse(result["reopened_target"])

        source = result["goal"]
        self.assertEqual(source["status"], "carried")
        self.assertFalse(source["completed"])
        self.assertEqual(source["carried_to"], next_key)
        self.assertEqual(source["carry_count"], 0)

        copy = result["created_goal"]
        self.assertEqual(copy["title"], "Walk twenty minutes")
        self.assertEqual(copy["linked_yearly_ids"], [anchor["id"]])
        self.assertEqual(copy["status"], "active")
        self.assertFalse(copy["completed"])
        self.assertEqual(copy["carry_count"], 1)
        self.assertEqual(copy["carried_from"], DAY)
        self.assertEqual(copy["source_goal_id"], first["id"])
        self.assertEqual(copy["root_carried_from"], DAY)

        next_day = self.service.get_day(next_key)
        self.assertEqual([goal["id"] for goal in next_day["goals"]], [copy["id"]])
        self.assertTrue(next_day["exists"])

        second = self.service.rollover_action(next_key, {"goal_id": copy["id"], "action": "carry"})
        copy2 = second["created_goal"]
        self.assertEqual(copy2["carry_count"], 2)
        self.assertEqual(copy2["carried_from"], next_key)
        self.assertEqual(copy2["source_goal_id"], copy["id"])
        self.assertEqual(copy2["root_carried_from"], DAY)
        self.assertEqual(second["next_day_key"], "2027-01-07")
        self.assertEqual(second["goal"]["status"], "carried")

    def test_duplicate_carry_does_not_create_a_second_copy(self) -> None:
        goal = self.add_goal(DAY, "Only once")
        target_key = "2027-01-06"
        target = self.storage.load_day_raw(target_key)
        target["goals"].append(
            {
                "id": "g_existing_copy",
                "title": "Only once",
                "completed": False,
                "linked_yearly_ids": [],
                "carried_from": DAY,
                "carry_count": 1,
                "status": "active",
                "created_at": "2027-01-05T20:00:00Z",
                "completed_at": None,
                "source_goal_id": goal["id"],
                "root_carried_from": DAY,
            }
        )
        self.storage.save_day(target_key, target)

        result = self.service.rollover_action(DAY, {"goal_id": goal["id"], "action": "carry"})
        self.assertTrue(result["already_existed"])
        self.assertEqual(result["created_goal"]["id"], "g_existing_copy")
        self.assertEqual(len(self.service.get_day(target_key)["goals"]), 1)

    def test_resolved_goals_cannot_be_resolved_again(self) -> None:
        goal = self.add_goal(DAY, "Once")
        self.service.update_goal(DAY, goal["id"], {"completed": True})
        with self.assertRaises(ConflictError):
            self.service.rollover_action(DAY, {"goal_id": goal["id"], "action": "complete"})

        reopened = self.service.update_goal(DAY, goal["id"], {"completed": False})["goal"]
        self.assertEqual(reopened["status"], "active")
        self.service.rollover_action(DAY, {"goal_id": goal["id"], "action": "drop"})

        with self.assertRaises(ConflictError):
            self.service.rollover_action(DAY, {"goal_id": goal["id"], "action": "carry"})
        with self.assertRaises(ConflictError):
            self.service.rollover_action(DAY, {"goal_id": goal["id"], "action": "complete"})
        with self.assertRaises(ConflictError):
            self.service.update_goal(DAY, goal["id"], {"completed": True})
        with self.assertRaises(NotFoundError):
            self.service.rollover_action(DAY, {"goal_id": "missing", "action": "complete"})
        with self.assertRaises(ValidationError):
            self.service.rollover_action(DAY, {"goal_id": goal["id"], "action": "skip"})

    def test_completing_or_dropping_reopens_a_finished_review(self) -> None:
        goal = self.add_goal(DAY, "First pass")
        self.service.rollover_action(DAY, {"goal_id": goal["id"], "action": "complete"})
        self.service.save_review(DAY, {"score": 3})
        self.assertTrue(self.service.finalize_review(DAY)["day"]["rollover_completed"])

        added = self.service.add_goal(DAY, {"title": "A late addition"})
        self.assertTrue(added["reopened_review"])
        reopened = added["day"]
        self.assertFalse(reopened["rollover_completed"])
        self.assertIsNone(reopened["finalized_at"])

        self.service.rollover_action(DAY, {"goal_id": added["goal"]["id"], "action": "drop"})
        self.assertTrue(self.service.finalize_review(DAY)["day"]["rollover_completed"])

        extra = self.add_goal("2027-01-06", "Carry into finished day")
        self.service.rollover_action("2027-01-06", {"goal_id": extra["id"], "action": "complete"})
        self.service.save_review("2027-01-06", {"score": 5})
        self.assertTrue(self.service.finalize_review("2027-01-06")["day"]["rollover_completed"])

        another = self.add_goal(DAY, "Late carry")
        self.assertFalse(self.service.get_day(DAY)["rollover_completed"])
        carried = self.service.rollover_action(DAY, {"goal_id": another["id"], "action": "carry"})
        self.assertTrue(carried["reopened_target"])
        target = carried["next_day"]
        self.assertFalse(target["rollover_completed"])
        self.assertIsNone(target["finalized_at"])
        self.assertEqual([item["title"] for item in target["goals"]], ["Carry into finished day", "Late carry"])

    def test_drop_reason_is_optional(self) -> None:
        goal = self.add_goal(DAY, "Drop me")
        dropped = self.service.rollover_action(DAY, {"goal_id": goal["id"], "action": "drop", "reason": "  Not   needed  "})["goal"]
        self.assertEqual(dropped["dropped_reason"], "Not needed")
        other = self.add_goal(DAY, "Drop quietly")
        quiet = self.service.rollover_action(DAY, {"goal_id": other["id"], "action": "drop"})["goal"]
        self.assertNotIn("dropped_reason", quiet)


class AnalyticsTests(ServiceTestCase):
    def setUp(self) -> None:
        super().setUp()
        self.anchor = self.add_anchor("Move my body", category="Health")

        jan2 = self.add_goal("2027-01-02", "Walk", [self.anchor["id"]])
        unlinked = self.add_goal("2027-01-02", "Inbox zero")
        self.service.update_goal("2027-01-02", jan2["id"], {"completed": True})
        self.service.rollover_action("2027-01-02", {"goal_id": unlinked["id"], "action": "drop"})
        self.service.save_review("2027-01-02", {"score": 5, "wins": "A walk outside"})
        self.service.finalize_review("2027-01-02")

        jan3 = self.add_goal("2027-01-03", "Stretch", [self.anchor["id"]])
        self.service.update_goal("2027-01-03", jan3["id"], {"completed": True})
        self.service.save_review("2027-01-03", {"score": 4})
        self.service.finalize_review("2027-01-03")

        jan4 = self.add_goal("2027-01-04", "Long run", [self.anchor["id"]])
        self.service.rollover_action("2027-01-04", {"goal_id": jan4["id"], "action": "carry"})
        self.service.save_review("2027-01-04", {"score": 3, "blockers": "Late start"})
        self.service.finalize_review("2027-01-04")

        jan5_extra = self.add_goal("2027-01-05", "Lift", [self.anchor["id"]])
        self.service.update_goal("2027-01-05", jan5_extra["id"], {"completed": True})
        self.service.save_review(
            "2027-01-05",
            {"score": 2, "wins": "Walked anyway", "blockers": "Low energy", "notes": "Tomorrow is new"},
        )

    def test_summary_rates_carry_and_streaks(self) -> None:
        data = self.service.analytics(DAY, "year")
        summary = data["summary"]
        self.assertEqual(summary["days_in_range"], 365)
        self.assertEqual(summary["total_goals"], 6)
        self.assertEqual(summary["completed_goals"], 3)
        self.assertEqual(summary["carried_goals"], 1)
        self.assertEqual(summary["dropped_goals"], 1)
        self.assertEqual(summary["active_goals"], 1)
        self.assertEqual(summary["completion_rate"], 0.5)
        self.assertEqual(summary["rollover_rate"], 0.2)
        self.assertEqual(summary["carry_instances"], 1)
        self.assertEqual(summary["total_carry_count"], 1)
        self.assertEqual(summary["avg_carry_count"], 1.0)
        self.assertEqual(summary["active_days"], 4)
        self.assertEqual(summary["reviewed_days"], 3)
        self.assertEqual(summary["scored_days"], 4)
        self.assertEqual(summary["avg_score"], 3.5)
        self.assertEqual(data["streaks"]["current_review_streak"], 3)
        self.assertEqual(data["streaks"]["longest_review_streak"], 3)
        self.assertEqual(data["streaks"]["reviewed_days_all_time"], 3)

        scores = data["scores"]
        self.assertEqual(scores["distribution"], [0, 1, 1, 1, 1])
        self.assertEqual(scores["min"], 2)
        self.assertEqual(scores["max"], 5)
        self.assertEqual(scores["correlation_n"], 4)
        self.assertIsNotNone(scores["correlation"])
        self.assertGreaterEqual(scores["correlation"], -1)
        self.assertLessEqual(scores["correlation"], 1)

        friction = data["friction"]
        self.assertEqual(friction["rollover_rate"], 0.2)
        self.assertEqual(friction["avg_carry_count"], 1.0)
        self.assertEqual(
            friction["breakdown"], {"completed": 3, "carried": 1, "dropped": 1, "active": 1}
        )
        self.assertTrue(any(item["title"] == "Long run" for item in friction["most_carried"]))

        alignment = data["alignment"]
        self.assertEqual(alignment["total_instances"], 6)
        self.assertEqual(alignment["linked_instances"], 5)
        self.assertEqual(alignment["unlinked_instances"], 1)
        self.assertEqual(alignment["unlinked_completed"], 0)
        self.assertEqual(alignment["linked_goal_rate"], round(5 / 6, 4))
        self.assertEqual(alignment["linked_completion_rate"], 0.6)
        anchor_row = next(item for item in alignment["by_yearly"] if item["id"] == self.anchor["id"])
        self.assertEqual(anchor_row["total_goals"], 5)
        self.assertEqual(anchor_row["completed_goals"], 3)
        self.assertEqual(anchor_row["carried_goals"], 1)
        self.assertEqual(anchor_row["active_goals"], 1)
        self.assertEqual(anchor_row["completion_rate"], 0.6)

        self.assertEqual(data["range"]["start"], "2027-01-01")
        self.assertEqual(data["range"]["end"], "2027-12-31")
        self.assertEqual(len(data["heatmap"]), 365)
        jan5 = next(item for item in data["heatmap"] if item["date"] == "2027-01-05")
        self.assertEqual(jan5["goals_total"], 2)
        self.assertEqual(jan5["completed"], 1)
        self.assertEqual(jan5["score"], 2)
        self.assertFalse(jan5["reviewed"])

        reflections = data["reflections"]
        self.assertEqual([item["date"] for item in reflections], ["2027-01-05", "2027-01-04", "2027-01-03", "2027-01-02"])
        self.assertEqual(reflections[0]["notes"], "Tomorrow is new")
        self.assertFalse(reflections[0]["rollover_completed"])
        self.assertTrue(reflections[3]["rollover_completed"])

    def test_rates_by_horizon_are_anchored_on_the_selected_date(self) -> None:
        data = self.service.analytics(DAY, "day")
        rates = data["rates_by_horizon"]
        self.assertEqual((rates["day"]["start"], rates["day"]["end"]), ("2027-01-05", "2027-01-05"))
        self.assertEqual((rates["week"]["start"], rates["week"]["end"]), ("2027-01-04", "2027-01-10"))
        self.assertEqual((rates["month"]["start"], rates["month"]["end"]), ("2027-01-01", "2027-01-31"))
        self.assertEqual((rates["year"]["start"], rates["year"]["end"]), ("2027-01-01", "2027-12-31"))
        self.assertEqual(rates["day"]["total_goals"], 2)
        self.assertEqual(rates["day"]["completed_goals"], 1)
        self.assertEqual(rates["day"]["completion_rate"], 0.5)
        self.assertEqual(rates["week"]["total_goals"], 3)
        self.assertEqual(rates["week"]["completed_goals"], 1)
        self.assertEqual(rates["week"]["reviewed_days"], 1)
        self.assertEqual(rates["year"]["total_goals"], 6)
        self.assertEqual(rates["year"]["reviewed_days"], 3)

        month = self.service.analytics(DAY, "month")
        self.assertEqual(month["range"]["label"], "January 2027")
        self.assertEqual(month["summary"]["total_goals"], 6)
        weekly = self.service.analytics(DAY, "week")
        self.assertEqual(weekly["range"]["start"], "2027-01-04")
        self.assertEqual(weekly["range"]["end"], "2027-01-10")
        self.assertEqual(weekly["summary"]["total_goals"], 3)

        self.assertEqual(len(data["series"]["monthly"]), 12)
        self.assertEqual(data["series"]["monthly"][0]["goals_total"], 6)
        self.assertEqual(data["series"]["monthly"][0]["completion_rate"], 0.5)
        self.assertEqual(data["series"]["monthly"][0]["avg_score"], 3.5)
        self.assertEqual(data["series"]["monthly"][1]["goals_total"], 0)

    def test_finalizing_today_extends_current_streak(self) -> None:
        carried_copy = self.service.get_day(DAY)["goals"][0]
        self.service.update_goal(DAY, carried_copy["id"], {"completed": True})
        self.service.finalize_review(DAY, {"score": 2})
        data = self.service.analytics(DAY, "year")
        self.assertEqual(data["streaks"]["current_review_streak"], 4)
        self.assertEqual(data["streaks"]["longest_review_streak"], 4)
        self.assertEqual(data["summary"]["reviewed_days"], 4)
        self.assertEqual(data["summary"]["completed_goals"], 4)
        self.assertEqual(data["summary"]["completion_rate"], round(4 / 6, 4))
        self.assertEqual(data["summary"]["rollover_rate"], round(1 / 6, 4))
        self.assertEqual(data["friction"]["breakdown"]["active"], 0)
        latest = data["reflections"][0]
        self.assertTrue(latest["rollover_completed"])
        self.assertEqual(latest["completed"], 2)

    def test_empty_and_invalid_analytics(self) -> None:
        empty = self.service.analytics("2030-06-15", "month")
        self.assertEqual(empty["summary"]["total_goals"], 0)
        self.assertEqual(empty["summary"]["completion_rate"], None)
        self.assertEqual(empty["summary"]["rollover_rate"], None)
        self.assertIsNone(empty["scores"]["avg"])
        self.assertEqual(empty["streaks"]["current_review_streak"], 3)
        self.assertEqual(empty["reflections"], [])
        self.assertEqual(len(empty["heatmap"]), 365)
        with self.assertRaises(ValidationError):
            self.service.analytics(DAY, "quarter")
        with self.assertRaises(ValidationError):
            self.service.analytics("not-a-date", "year")


class ExportTests(ServiceTestCase):
    def test_day_month_and_year_digests(self) -> None:
        anchor = self.add_anchor("Read deeply", category="Learning")
        goal = self.add_goal(DAY, "Read thirty pages", [anchor["id"]])
        self.service.update_goal(DAY, goal["id"], {"completed": True})
        self.service.save_review(DAY, {"score": 5, "wins": "Quiet morning", "notes": "Keep the streak"})
        self.service.finalize_review(DAY)

        day = self.service.export_digest("day", DAY)
        self.assertEqual(day["filename"], f"khatwa-digest-day-{DAY}.md")
        self.assertIn("Daily Digest", day["markdown"])
        self.assertIn("Read thirty pages", day["markdown"])
        self.assertIn("5/5", day["markdown"])
        self.assertIn("Quiet morning", day["markdown"])
        self.assertIn("Read deeply", day["markdown"])

        month = self.service.export_digest("month", "2027-01")
        self.assertEqual(month["filename"], "khatwa-digest-month-2027-01.md")
        self.assertIn("Monthly Digest", month["markdown"])
        self.assertIn("January 2027", month["markdown"])
        self.assertIn("Read deeply", month["markdown"])
        self.assertIn("Quiet morning", month["markdown"])
        self.assertIn("5/5", month["markdown"])
        self.assertIn("## Daily log", month["markdown"])

        year = self.service.export_digest("year", "2027")
        self.assertEqual(year["filename"], "khatwa-digest-year-2027.md")
        self.assertIn("Yearly Digest", year["markdown"])
        self.assertIn("Read deeply", year["markdown"])
        self.assertIn("January 2027", year["markdown"])
        self.assertIn("Quiet morning", year["markdown"])

    def test_empty_digests_and_invalid_scope(self) -> None:
        empty = self.service.export_digest("day", "2030-01-01")
        self.assertIn("No record was logged for this day", empty["markdown"])
        empty_month = self.service.export_digest("month", "2030-01")
        self.assertIn("No activity was recorded this month", empty_month["markdown"])
        with self.assertRaises(ValidationError):
            self.service.export_digest("week", "2027-01-01")
        with self.assertRaises(ValidationError):
            self.service.export_digest("day", "2027-13-40")
        with self.assertRaises(ValidationError):
            self.service.export_digest("month", "2027-13")
        with self.assertRaises(ValidationError):
            self.service.export_digest("year", "27")


class HttpApiTests(ServiceTestCase):
    def setUp(self) -> None:
        super().setUp()
        self.server = create_server("127.0.0.1", 0, self.service, STATIC_DIR)
        self.port = self.server.server_address[1]
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.addCleanup(self._stop_server)

    def _stop_server(self) -> None:
        self.server.shutdown()
        self.thread.join(timeout=5)
        self.server.server_close()

    def request(self, method: str, path: str, body=None, headers=None):
        connection = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        payload = None
        request_headers = dict(headers or {})
        if body is not None:
            if isinstance(body, (dict, list)):
                payload = json.dumps(body).encode("utf-8")
                request_headers.setdefault("Content-Type", "application/json")
            elif isinstance(body, str):
                payload = body.encode("utf-8")
            else:
                payload = body
        try:
            connection.request(method, path, body=payload, headers=request_headers)
            response = connection.getresponse()
            data = response.read()
            return response.status, dict(response.getheaders()), data
        finally:
            connection.close()

    def json_request(self, method: str, path: str, body=None, headers=None):
        status, response_headers, data = self.request(method, path, body, headers)
        return status, response_headers, json.loads(data.decode("utf-8"))

    def test_meta_static_and_spa_fallback(self) -> None:
        status, headers, payload = self.json_request("GET", "/api/meta")
        self.assertEqual(status, 200)
        self.assertTrue(payload["ok"])
        self.assertEqual(payload["data"]["today"], DAY)
        self.assertEqual(payload["warnings"], [])

        status, headers, body = self.request("GET", "/")
        self.assertEqual(status, 200)
        self.assertIn("text/html", headers["Content-Type"])
        self.assertIn("default-src 'self'", headers["Content-Security-Policy"])
        self.assertIn(b"Khatwa", body)

        status, headers, body = self.request("GET", "/static/js/app.js")
        self.assertEqual(status, 200)
        self.assertIn("javascript", headers["Content-Type"])
        self.assertIn(b"renderToday", body)

        status, headers, body = self.request("GET", "/some/deep/spa/link")
        self.assertEqual(status, 200)
        self.assertIn("text/html", headers["Content-Type"])

    def test_path_traversal_and_missing_assets_are_rejected(self) -> None:
        status, _, payload = self.json_request("GET", "/static/..%2Fapp.py")
        self.assertEqual(status, 404)
        self.assertEqual(payload["code"], "not_found")
        status, _, payload = self.json_request("GET", "/static/missing.js")
        self.assertEqual(status, 404)
        self.assertFalse(payload["ok"])

    def test_api_error_envelopes_and_method_checks(self) -> None:
        status, _, payload = self.json_request("GET", "/api/unknown")
        self.assertEqual(status, 404)
        self.assertEqual(payload["code"], "not_found")
        self.assertFalse(payload["ok"])

        status, _, payload = self.json_request("DELETE", "/api/meta")
        self.assertEqual(status, 405)
        self.assertEqual(payload["code"], "method_not_allowed")

        status, _, payload = self.json_request(
            "POST", f"/api/day/{DAY}/goals", body="not json", headers={"Content-Type": "application/json"}
        )
        self.assertEqual(status, 400)
        self.assertEqual(payload["code"], "validation_error")

        status, _, payload = self.json_request("POST", f"/api/day/{DAY}/goals", body={"title": " "})
        self.assertEqual(status, 400)
        self.assertEqual(payload["code"], "validation_error")

        status, _, payload = self.json_request("GET", f"/api/day/{DAY}")
        self.assertEqual(status, 200)
        self.assertTrue(payload["data"]["exists"] is False)

    def test_full_http_workflow_and_export(self) -> None:
        status, _, payload = self.json_request(
            "POST", "/api/yearly", {"year": "2027", "title": "Ship a project", "category": "Craft", "tags": "focus, craft"}
        )
        self.assertEqual(status, 201)
        anchor = payload["data"]["goal"]
        self.assertEqual(anchor["title"], "Ship a project")

        status, _, payload = self.json_request("GET", "/api/yearly?year=2027")
        self.assertEqual(status, 200)
        self.assertEqual(len(payload["data"]["goals"]), 1)
        self.assertEqual(payload["data"]["goals"][0]["stats"]["total_goals"], 0)

        status, _, payload = self.json_request(
            "POST", f"/api/day/{DAY}/goals", {"title": "Draft the outline", "linked_yearly_ids": [anchor["id"]]}
        )
        self.assertEqual(status, 201)
        goal = payload["data"]["goal"]
        self.assertEqual(payload["data"]["reopened_review"], False)

        status, _, payload = self.json_request(
            "POST", f"/api/day/{DAY}/goals", {"title": "Second step", "linked_yearly_ids": [anchor["id"]]}
        )
        second = payload["data"]["goal"]

        status, _, payload = self.json_request("PATCH", f"/api/day/{DAY}/goals/{goal['id']}", {"completed": True})
        self.assertEqual(status, 200)
        self.assertEqual(payload["data"]["goal"]["status"], "completed")

        status, _, payload = self.json_request("GET", f"/api/day/{DAY}")
        self.assertEqual([item["status"] for item in payload["data"]["goals"]], ["completed", "active"])
        self.assertEqual(payload["data"]["tomorrow"], "2027-01-06")

        status, _, payload = self.json_request("PUT", f"/api/day/{DAY}/review", {"score": 4, "wins": "Focused"})
        self.assertEqual(status, 200)
        self.assertEqual(payload["data"]["day"]["review"]["score"], 4)

        status, _, payload = self.json_request("POST", f"/api/day/{DAY}/finalize")
        self.assertEqual(status, 409)
        self.assertEqual(payload["code"], "conflict")
        self.assertEqual(payload["details"]["pending_goal_ids"], [second["id"]])

        status, _, payload = self.json_request(
            "POST", f"/api/day/{DAY}/rollover", {"goal_id": second["id"], "action": "carry"}
        )
        self.assertEqual(status, 200)
        self.assertEqual(payload["data"]["goal"]["status"], "carried")
        self.assertEqual(payload["data"]["next_day_key"], "2027-01-06")
        self.assertEqual(payload["data"]["created_goal"]["carry_count"], 1)

        status, _, payload = self.json_request("POST", f"/api/day/{DAY}/finalize", {"score": 4})
        self.assertEqual(status, 200)
        self.assertTrue(payload["data"]["day"]["rollover_completed"])
        self.assertIn("finalized_at", payload["data"]["day"])

        status, _, payload = self.json_request("GET", f"/api/analytics?date={DAY}&horizon=year")
        self.assertEqual(status, 200)
        self.assertEqual(payload["data"]["summary"]["total_goals"], 3)
        self.assertEqual(payload["data"]["summary"]["completed_goals"], 1)
        self.assertEqual(payload["data"]["summary"]["carried_goals"], 1)
        self.assertEqual(payload["data"]["summary"]["active_goals"], 1)
        self.assertEqual(payload["data"]["summary"]["rollover_rate"], 0.5)
        self.assertEqual(payload["data"]["friction"]["breakdown"]["carried"], 1)
        self.assertEqual(payload["data"]["friction"]["breakdown"]["active"], 1)
        self.assertEqual(payload["data"]["streaks"]["current_review_streak"], 1)

        status, _, payload = self.json_request("GET", f"/api/analytics?date={DAY}&horizon=quarter")
        self.assertEqual(status, 400)
        self.assertEqual(payload["code"], "validation_error")

        status, headers, body = self.request("GET", f"/api/export?scope=day&key={DAY}")
        self.assertEqual(status, 200)
        self.assertIn("text/markdown", headers["Content-Type"])
        self.assertIn("attachment", headers["Content-Disposition"])
        self.assertIn(f"khatwa-digest-day-{DAY}.md", headers["Content-Disposition"])
        text = body.decode("utf-8")
        self.assertIn("Draft the outline", text)
        self.assertIn("4/5", text)
        self.assertIn("Focused", text)

        status, _, payload = self.json_request("GET", "/api/export?scope=week&key=2027-01")
        self.assertEqual(status, 400)
        self.assertEqual(payload["code"], "validation_error")

        status, _, payload = self.json_request("PATCH", f"/api/yearly/{anchor['id']}", {"status": "archived"})
        self.assertEqual(status, 200)
        self.assertEqual(payload["data"]["goal"]["status"], "archived")
        status, _, payload = self.json_request("POST", f"/api/yearly/{anchor['id']}/archive")
        self.assertEqual(status, 200)
        self.assertEqual(payload["data"]["goal"]["status"], "archived")

    def test_corruption_warnings_are_surfaced_and_then_cleared(self) -> None:
        bad = self.data_dir / "days" / f"{DAY}.json"
        bad.write_text("definitely not json", encoding="utf-8")

        status, _, payload = self.json_request("GET", f"/api/day/{DAY}")
        self.assertEqual(status, 200)
        self.assertTrue(payload["ok"])
        self.assertEqual(len(payload["warnings"]), 1)
        self.assertIn("no valid backup", payload["warnings"][0])
        self.assertEqual(payload["data"]["goals"], [])

        status, _, payload = self.json_request("GET", f"/api/day/{DAY}")
        self.assertEqual(status, 200)
        self.assertEqual(payload["warnings"], [])

    def test_concurrent_goal_adds_get_unique_ids(self) -> None:
        results: list[str] = []
        errors: list[BaseException] = []
        lock = threading.Lock()

        def worker(index: int) -> None:
            try:
                status, _, payload = self.json_request(
                    "POST", f"/api/day/{DAY}/goals", {"title": f"Parallel goal {index}"}
                )
                if status != 201:
                    raise AssertionError(f"unexpected status {status}")
                with lock:
                    results.append(payload["data"]["goal"]["id"])
            except BaseException as exc:
                with lock:
                    errors.append(exc)

        threads = [threading.Thread(target=worker, args=(index,)) for index in range(8)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join(timeout=10)

        self.assertEqual(errors, [])
        self.assertEqual(len(results), 8)
        self.assertEqual(len(set(results)), 8)
        day = self.service.get_day(DAY)
        self.assertEqual(len(day["goals"]), 8)


if __name__ == "__main__":
    unittest.main()
