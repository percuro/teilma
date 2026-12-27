"""Lists, tasks, ticking off, taking turns, undo and the distribution, through the API.

The test day is Tuesday, 24 November 2026 (tests/support.py).
"""

import unittest

from app.models.user import User
from tests.support import GroupSetupMixin, accept

TODAY = "2026-11-24"


def code(response, status: int) -> str:
    assert response.status_code == status, response.text
    return response.json()["detail"]["code"]


class TaskTestCase(GroupSetupMixin, unittest.TestCase):
    def setUp(self):
        super().setUp()
        response = self.alex.post(f"{self.base}/lists", json={"name": "Wohnung"})
        self.assertEqual(response.status_code, 201, response.text)
        self.list_id = response.json()["id"]
        group = self.alex.post(f"{self.base}/members", json={"display_name": "Emma"}).json()
        self.emma_id = next(m["user_id"] for m in group["members"] if m["placeholder"])

    def create(self, client=None, **fields) -> dict:
        body = {"list_id": self.list_id, "title": "Bad putzen", **fields}
        response = (client or self.alex).post(f"{self.base}/tasks", json=body)
        self.assertEqual(response.status_code, 201, response.text)
        return response.json()

    def act(self, task: dict, action: str, client=None, expect: int = 200, headers=None, **fields):
        body = {"version": task["version"], **fields}
        response = (client or self.alex).post(f"{self.base}/tasks/{task['id']}/{action}", json=body, headers=headers)
        self.assertEqual(response.status_code, expect, response.text)
        return response.json()

    def board(self, client=None) -> dict:
        return (client or self.alex).get(f"{self.base}/board").json()


class ListTests(TaskTestCase):
    def test_names_are_unique_per_household(self):
        response = self.alex.post(f"{self.base}/lists", json={"name": "Wohnung"})
        self.assertEqual(code(response, 409), "list_name_taken")

    def test_order_rename_archive(self):
        kitchen = self.alex.post(f"{self.base}/lists", json={"name": "Küche"}).json()
        ordered = self.sam.put(f"{self.base}/lists/order", json={"list_ids": [kitchen["id"], self.list_id]})
        self.assertEqual([item["name"] for item in ordered.json()], ["Küche", "Wohnung"])
        response = self.sam.put(f"{self.base}/lists/order", json={"list_ids": [kitchen["id"]]})
        self.assertEqual(code(response, 422), "list_order_incomplete")
        kitchen = next(item for item in ordered.json() if item["id"] == kitchen["id"])
        stale = {"version": kitchen["version"] - 1, "name": "Kochen"}
        self.assertEqual(
            code(self.sam.patch(f"{self.base}/lists/{kitchen['id']}", json=stale), 409), "changed_elsewhere"
        )
        renamed = self.sam.patch(
            f"{self.base}/lists/{kitchen['id']}",
            json={"version": kitchen["version"], "name": "Kochen", "archived": True},
        ).json()
        self.assertEqual((renamed["name"], renamed["archived"]), ("Kochen", True))

    def test_archived_lists_keep_their_tasks_off_the_board(self):
        task = self.create()
        listed = self.board()["lists"][0]
        self.alex.patch(f"{self.base}/lists/{self.list_id}", json={"version": listed["version"], "archived": True})
        self.assertEqual(self.board()["tasks"], [])
        self.assertEqual(self.alex.patch(f"{self.base}/tasks/{task['id']}", json={"version": 1}).status_code, 200)

    def test_deleting_a_list_keeps_the_log(self):
        task = self.create()
        self.act(task, "done")
        self.assertEqual(self.alex.delete(f"{self.base}/lists/{self.list_id}").status_code, 204)
        recent = self.board()["recent"]
        self.assertEqual([(c["task_title"], c["task_id"], c["list_id"]) for c in recent], [("Bad putzen", None, None)])
        shares = self.alex.get(f"{self.base}/distribution").json()["shares"]
        self.assertEqual(shares[0], {"user_id": self.alex_id, "done": 1})


class CreateTests(TaskTestCase):
    def test_one_off_with_a_date_and_some_day(self):
        dated = self.create(due_on="2026-11-27")
        self.assertEqual((dated["due_on"], dated["status"], dated["rule"]["freq"]), ("2026-11-27", "soon", "once"))
        someday = self.create(title="Gewürzregal ausmisten")
        self.assertEqual((someday["due_on"], someday["status"]), (None, "someday"))

    def test_recurring_starts_at_its_first_date(self):
        # Thursdays, created on a Tuesday
        task = self.create(rule={"freq": "week", "weekdays": 8})
        self.assertEqual((task["series_due"], task["due_on"], task["status"]), ("2026-11-26", "2026-11-26", "soon"))
        monthly = self.create(rule={"freq": "month", "month_day": 1}, anchor_on="2026-11-01")
        self.assertEqual((monthly["due_on"], monthly["status"], monthly["overdue_days"]), ("2026-11-01", "overdue", 23))

    def test_impossible_rules_are_refused_with_their_code(self):
        response = self.alex.post(
            f"{self.base}/tasks", json={"list_id": self.list_id, "title": "x", "rule": {"freq": "week", "month_day": 3}}
        )
        self.assertEqual(code(response, 422), "rule_day_of_month")
        response = self.alex.post(
            f"{self.base}/tasks",
            json={"list_id": self.list_id, "title": "x", "rule": {"freq": "month", "base": "floating", "month_day": 3}},
        )
        self.assertEqual(code(response, 422), "rule_floating")

    def test_assignment_needs_members(self):
        response = self.alex.post(
            f"{self.base}/tasks", json={"list_id": self.list_id, "title": "x", "assign_mode": "person"}
        )
        self.assertEqual(code(response, 422), "assignee_required")
        response = self.alex.post(
            f"{self.base}/tasks",
            json={"list_id": self.list_id, "title": "x", "assign_mode": "rotation", "rotation": [self.alex_id, 9999]},
        )
        self.assertEqual(code(response, 422), "not_a_member")
        response = self.alex.post(
            f"{self.base}/tasks",
            json={"list_id": self.list_id, "title": "x", "assign_mode": "rotation", "rotation": []},
        )
        self.assertEqual(code(response, 422), "rotation_empty")

    def test_the_same_key_creates_one_task(self):
        headers = {"Idempotency-Key": "task-draft-0001"}
        body = {"list_id": self.list_id, "title": "Fenster putzen"}
        first = self.alex.post(f"{self.base}/tasks", json=body, headers=headers)
        again = self.alex.post(f"{self.base}/tasks", json=body, headers=headers)
        self.assertEqual((first.status_code, again.status_code), (201, 200))
        self.assertEqual(first.json()["id"], again.json()["id"])
        self.assertEqual(len(self.board()["tasks"]), 1)


class TickTests(TaskTestCase):
    def test_done_moves_a_fixed_series_on(self):
        task = self.create(rule={"freq": "week"}, anchor_on="2026-11-10")
        self.assertEqual((task["due_on"], task["status"], task["missed"]), ("2026-11-10", "overdue", 2))
        result = self.act(task, "done")
        # Missed twice, done once: the next Tuesday after today
        self.assertEqual((result["task"]["due_on"], result["task"]["last_done_on"]), ("2026-12-01", TODAY))
        completion = result["completion"]
        self.assertEqual(
            (completion["occurrence"], completion["done_on"], completion["done_by"], completion["recorded_by"]),
            ("2026-11-10", TODAY, self.alex_id, self.alex_id),
        )

    def test_done_twice_on_the_same_version_is_a_conflict_with_the_last_entry(self):
        task = self.create(due_on=TODAY)
        self.act(task, "done", client=self.sam)
        response = self.alex.post(
            f"{self.base}/tasks/{task['id']}/done", json={"version": task["version"], "occurrence": TODAY}
        )
        self.assertEqual(code(response, 409), "changed_elsewhere")
        last = response.json()["detail"]["params"]["last_completion"]
        self.assertEqual((last["occurrence"], last["done_by"]), (TODAY, self.sam_id))

    def test_the_same_key_counts_once(self):
        task = self.create(rule={"freq": "day"})
        headers = {"Idempotency-Key": "tick-0000-0001"}
        first = self.act(task, "done", headers=headers)
        again = self.act(task, "done", headers=headers)
        self.assertEqual(first["completion"]["id"], again["completion"]["id"])
        self.assertEqual(len(self.board()["recent"]), 1)

    def test_done_on_an_earlier_day(self):
        task = self.create(rule={"freq": "day", "interval": 10, "base": "floating"}, anchor_on="2026-11-01")
        result = self.act(task, "done", done_on="2026-11-21")
        self.assertEqual(result["task"]["due_on"], "2026-12-01")
        self.assertEqual(
            code(
                self.alex.post(
                    f"{self.base}/tasks/{task['id']}/done",
                    json={"version": result["task"]["version"], "done_on": "2026-11-09"},
                ),
                422,
            ),
            "done_on_out_of_range",
        )
        self.assertEqual(
            code(
                self.alex.post(
                    f"{self.base}/tasks/{task['id']}/done",
                    json={"version": result["task"]["version"], "done_on": "2026-11-25"},
                ),
                422,
            ),
            "done_on_out_of_range",
        )

    def test_a_one_off_task_closes_and_opens_again(self):
        task = self.create(due_on=TODAY)
        closed = self.act(task, "done")["task"]
        self.assertEqual((closed["closed"], closed["status"]), (True, "closed"))
        self.assertEqual(
            code(self.alex.post(f"{self.base}/tasks/{task['id']}/done", json={"version": closed["version"]}), 409),
            "task_closed",
        )
        self.assertEqual(
            code(self.alex.post(f"{self.base}/tasks/{task['id']}/skip", json={"version": closed["version"]}), 422),
            "skip_once",
        )
        opened = self.act(closed, "reopen")["task"]
        self.assertEqual((opened["closed"], opened["status"]), (False, "today"))

    def test_skip_moves_on_without_counting(self):
        task = self.create(rule={"freq": "week"}, assign_mode="rotation", rotation=[self.alex_id, self.sam_id])
        result = self.act(task, "skip", client=self.sam)
        self.assertEqual(
            (result["task"]["due_on"], result["task"]["last_done_on"], result["task"]["assignee_id"]),
            ("2026-12-01", None, self.alex_id),
        )
        self.assertEqual((result["completion"]["kind"], result["completion"]["done_by"]), ("skipped", None))
        shares = self.alex.get(f"{self.base}/distribution").json()["shares"]
        self.assertEqual([s["done"] for s in shares], [0, 0, 0])

    def test_postpone_keeps_the_series(self):
        task = self.create(rule={"freq": "week"})
        moved = self.act(task, "postpone", due_on="2026-11-27")["task"]
        self.assertEqual((moved["series_due"], moved["due_on"]), (TODAY, "2026-11-27"))
        done = self.act(moved, "done")["task"]
        self.assertEqual(done["due_on"], "2026-12-01")
        response = self.alex.post(
            f"{self.base}/tasks/{task['id']}/postpone", json={"version": done["version"], "due_on": "2026-11-20"}
        )
        self.assertEqual(code(response, 422), "postpone_in_past")


class UndoTests(TaskTestCase):
    def test_undo_restores_the_task_exactly(self):
        task = self.create(rule={"freq": "week"}, assign_mode="rotation", rotation=[self.alex_id, self.sam_id])
        before = self.board()["tasks"][0]
        result = self.act(task, "done")
        undone = self.alex.post(f"{self.base}/completions/{result['completion']['id']}/undo")
        self.assertEqual(undone.status_code, 200, undone.text)
        after = undone.json()["task"]
        for field in ("series_due", "due_on", "last_done_on", "rotation_pos", "assignee_id", "closed", "status"):
            self.assertEqual(after[field], before[field], field)
        self.assertEqual(self.board()["recent"], [])

    def test_undo_after_a_later_change_is_too_late(self):
        task = self.create(rule={"freq": "day"})
        first = self.act(task, "done")
        self.act(first["task"], "postpone", due_on="2026-11-28")
        response = self.alex.post(f"{self.base}/completions/{first['completion']['id']}/undo")
        self.assertEqual(code(response, 409), "undo_too_late")

    def test_only_the_latest_entry(self):
        task = self.create(rule={"freq": "day"})
        first = self.act(task, "done")
        second = self.act(first["task"], "skip")
        response = self.alex.post(f"{self.base}/completions/{first['completion']['id']}/undo")
        self.assertEqual(code(response, 409), "undo_too_late")
        self.assertEqual(self.alex.post(f"{self.base}/completions/{second['completion']['id']}/undo").status_code, 200)
        # Undo is for the last action only: undoing changed the task too
        response = self.alex.post(f"{self.base}/completions/{first['completion']['id']}/undo")
        self.assertEqual(code(response, 409), "undo_too_late")


class TurnTests(TaskTestCase):
    def setUp(self):
        super().setUp()
        self.task = self.create(
            rule={"freq": "week"}, assign_mode="rotation", rotation=[self.alex_id, self.sam_id, self.emma_id]
        )

    def test_the_turn_passes_on_when_whose_turn_it_was_does_it(self):
        self.assertEqual(self.task["assignee_id"], self.alex_id)
        task = self.act(self.task, "done")["task"]
        self.assertEqual(task["assignee_id"], self.sam_id)

    def test_someone_else_doing_it_for_themselves_leaves_the_turn(self):
        result = self.act(self.task, "done", client=self.sam, done_by=self.sam_id)
        self.assertEqual((result["task"]["assignee_id"], result["completion"]["done_by"]), (self.alex_id, self.sam_id))

    def test_done_for_the_one_whose_turn_it_is_by_default(self):
        # Sam taps while it is Alex's turn: it counts for Alex unless Sam says otherwise
        result = self.act(self.task, "done", client=self.sam)
        self.assertEqual(
            (result["completion"]["done_by"], result["completion"]["recorded_by"], result["task"]["assignee_id"]),
            (self.alex_id, self.sam_id, self.sam_id),
        )

    def test_a_parent_ticks_off_for_a_child(self):
        task = self.alex.patch(
            f"{self.base}/tasks/{self.task['id']}", json={"version": self.task["version"], "next_user_id": self.emma_id}
        ).json()
        self.assertEqual(task["assignee_id"], self.emma_id)
        result = self.act(task, "done")
        self.assertEqual(
            (result["completion"]["done_by"], result["completion"]["recorded_by"], result["task"]["assignee_id"]),
            (self.emma_id, self.alex_id, self.alex_id),
        )

    def test_members_who_left_are_skipped(self):
        self.alex.patch(f"{self.base}/members/{self.sam_id}", json={"active": False})
        task = self.act(self.board()["tasks"][0], "done")["task"]
        self.assertEqual(task["assignee_id"], self.emma_id)
        response = self.alex.post(
            f"{self.base}/tasks/{task['id']}/done", json={"version": task["version"], "done_by": self.sam_id}
        )
        self.assertEqual(code(response, 422), "not_a_member")

    def test_a_new_order_keeps_whose_turn_it_is(self):
        task = self.act(self.task, "done")["task"]
        reordered = self.alex.patch(
            f"{self.base}/tasks/{task['id']}",
            json={"version": task["version"], "rotation": [self.emma_id, self.sam_id]},
        ).json()
        self.assertEqual((reordered["rotation"], reordered["assignee_id"]), ([self.emma_id, self.sam_id], self.sam_id))


class PersonTests(TaskTestCase):
    def test_a_task_of_someone_who_left_is_open(self):
        task = self.create(assign_mode="person", assignee_id=self.sam_id, due_on=TODAY)
        self.assertEqual(task["assignee_id"], self.sam_id)
        self.alex.patch(f"{self.base}/members/{self.sam_id}", json={"active": False})
        self.assertIsNone(self.board()["tasks"][0]["assignee_id"])
        result = self.act(self.board()["tasks"][0], "done")
        self.assertEqual(result["completion"]["done_by"], self.alex_id)

    def test_a_childs_task_counts_for_the_child(self):
        task = self.create(assign_mode="person", assignee_id=self.emma_id, rule={"freq": "day"})
        result = self.act(task, "done", client=self.sam)
        self.assertEqual(
            (result["completion"]["done_by"], result["completion"]["recorded_by"]), (self.emma_id, self.sam_id)
        )

    def test_taking_over_a_place_takes_the_tasks_and_the_log(self):
        task = self.create(assign_mode="rotation", rotation=[self.emma_id, self.alex_id], rule={"freq": "day"})
        self.act(task, "done")
        link = self.alex.post(f"{self.base}/members/{self.emma_id}/invite").json()
        self.env.create_user("emmi", display_name="Emmi")
        emmi = self.env.client("emmi")
        emmi_id = emmi.get("/v1/auth/me").json()["id"]
        self.assertEqual(accept(emmi, link["url"]).status_code, 200)
        with self.env.SessionLocal() as db:
            self.assertIsNone(db.get(User, self.emma_id))
        task = self.board(emmi)["tasks"][0]
        self.assertEqual(task["rotation"], [emmi_id, self.alex_id])
        self.assertEqual(self.board(emmi)["recent"][0]["done_by"], emmi_id)
        shares = emmi.get(f"{self.base}/distribution").json()["shares"]
        self.assertIn({"user_id": emmi_id, "done": 1}, shares)


class DistributionTests(TaskTestCase):
    def test_in_the_order_of_the_household(self):
        task = self.create(rule={"freq": "day"})
        task = self.act(task, "done", client=self.sam)["task"]
        task = self.act(task, "done", done_on="2026-11-20", done_by=self.emma_id)["task"]
        other = self.alex.post(f"{self.base}/lists", json={"name": "Garten"}).json()
        leaves = self.create(list_id=other["id"], title="Laub rechen", due_on=TODAY)
        self.act(leaves, "done", client=self.sam)
        result = self.alex.get(f"{self.base}/distribution").json()
        self.assertEqual((result["start"], result["end"]), ("2026-10-28", TODAY))
        self.assertEqual(
            result["shares"],
            [
                {"user_id": self.alex_id, "done": 0},
                {"user_id": self.sam_id, "done": 2},
                {"user_id": self.emma_id, "done": 1},
            ],
        )
        garden = self.alex.get(f"{self.base}/distribution", params={"list_id": other["id"], "days": 7}).json()
        self.assertEqual([s["done"] for s in garden["shares"]], [0, 1, 0])
        self.assertEqual([c["task_title"] for c in garden["completions"]], ["Laub rechen"])
        # One person's entries; the bars still show everyone
        emma = self.alex.get(f"{self.base}/distribution", params={"user_id": self.emma_id}).json()
        self.assertEqual(emma["shares"], result["shares"])
        self.assertEqual([(c["task_title"], c["done_by"]) for c in emma["completions"]], [("Bad putzen", self.emma_id)])
        stranger = self.alex.get(f"{self.base}/distribution", params={"user_id": 9999}).json()
        self.assertEqual(stranger["completions"], [])

    def test_export_holds_the_tasks_and_the_log(self):
        task = self.create(rule={"freq": "week"}, assign_mode="rotation", rotation=[self.sam_id, self.emma_id])
        self.act(task, "done")
        export = self.alex.get(f"{self.base}/export.json").json()
        self.assertEqual([item["name"] for item in export["lists"]], ["Wohnung"])
        self.assertEqual(export["tasks"][0]["rotation"], [self.sam_id, self.emma_id])
        self.assertEqual(export["completions"][0]["done_by"], self.sam_id)


if __name__ == "__main__":
    unittest.main()
