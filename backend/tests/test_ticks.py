"""Ticking off from another app (PUT and DELETE /groups/{id}/tasks/{task}/ticks/{date}).

The state of a date, not a step: sent twice it counts once. The test day is Tuesday,
24 November 2026 (tests/support.py).
"""

import unittest

from fastapi.testclient import TestClient

from app.main import app
from app.services.token_service import token_rate_limiter
from tests.test_tasks import TaskTestCase


class TickTest(TaskTestCase):
    def setUp(self):
        super().setUp()
        token_rate_limiter.reset()
        self.other_app = TestClient(app)
        self.key = self.make_key(["read", "tick"])

    def make_key(self, scopes: list[str]) -> str:
        body = {"label": "Start page", "group_id": self.gid, "scopes": scopes}
        return self.alex.post("/v1/account/tokens", json=body).json()["token"]

    def send(self, method: str, task: dict, day: str, body: dict | None = None, key: str | None = None):
        return self.other_app.request(
            method,
            f"{self.base}/tasks/{task['id']}/ticks/{day}",
            headers={"Authorization": f"Bearer {key or self.key}"},
            json=body if method == "PUT" else None,
        )

    def tick(self, task: dict, day: str = "2026-11-24", expect: int = 200, **body) -> dict:
        response = self.send("PUT", task, day, body)
        self.assertEqual(response.status_code, expect, response.text)
        return response.json() if expect == 200 else response.json()["detail"]["code"]

    def clear(self, task: dict, day: str = "2026-11-24", expect: int = 200):
        response = self.send("DELETE", task, day)
        self.assertEqual(response.status_code, expect, response.text)
        return response.json() if expect == 200 else response.json()["detail"]["code"]

    def history(self, task: dict) -> list[dict]:
        return self.alex.get(f"{self.base}/tasks/{task['id']}/history").json()

    def shown(self) -> dict:
        return self.alex.get(f"{self.base}/today").json()

    def test_it_counts_for_whose_turn_it_is_and_only_once(self):
        turns = {"assign_mode": "rotation", "rotation": [self.sam_id, self.alex_id]}
        task = self.create(title="Bad", due_on="2026-11-24", rule={"freq": "week", "interval": 1}, **turns)
        answer = self.tick(task)
        self.assertEqual(answer, {"id": task["id"], "due_on": "2026-11-24", "done": True, "name": "Sam"})
        # Sent again after a lost answer: the same state, not a second week
        self.assertEqual(self.tick(task), answer)
        self.assertEqual([row["done_by"] for row in self.history(task)], [self.sam_id])
        after = self.alex.get(f"{self.base}/board").json()["tasks"][0]
        self.assertEqual((after["due_on"], after["assignee_id"]), ("2026-12-01", self.alex_id))

    def test_what_the_app_ticked_off_already_is_done(self):
        task = self.create(title="Müll", due_on="2026-11-24")
        self.act(task, "done", done_by=self.emma_id)
        self.assertEqual(self.tick(task, done_by=self.sam_id)["name"], "Emma")
        self.assertEqual(len(self.history(task)), 1)

    def test_a_task_for_anyone_needs_a_person(self):
        task = self.create(title="Müll", due_on="2026-11-24")
        self.assertEqual(self.tick(task, expect=422), "person_missing")
        self.assertEqual(self.tick(task, expect=422, done_by=9999), "not_a_member")
        self.assertEqual(self.tick(task, done_by=self.emma_id)["name"], "Emma")

    def test_overdue_yes_later_no_another_date_no(self):
        late = self.create(title="Fenster", due_on="2026-11-20", assign_mode="person", assignee_id=self.sam_id)
        self.assertTrue(self.tick(late, "2026-11-20")["done"])
        later = self.create(title="Keller", due_on="2026-11-27", assign_mode="person", assignee_id=self.sam_id)
        self.assertEqual(self.tick(later, "2026-11-27", expect=409), "not_due_yet")
        self.assertEqual(self.tick(later, "2026-11-24", expect=409), "changed_elsewhere")

    def test_take_it_back(self):
        task = self.create(title="Bad", due_on="2026-11-24", assign_mode="person", assignee_id=self.sam_id)
        self.assertFalse(self.clear(task)["done"])  # nothing to take back
        self.tick(task)
        self.assertEqual(self.clear(task), {"id": task["id"], "due_on": "2026-11-24", "done": False, "name": None})
        self.assertFalse(self.clear(task)["done"])
        self.assertEqual((self.history(task), [t["id"] for t in self.shown()["due"]]), ([], [task["id"]]))

    def test_not_back_once_the_task_changed(self):
        rule = {"freq": "day", "interval": 1}
        task = self.create(title="Katze", due_on="2026-11-24", rule=rule, assign_mode="person", assignee_id=self.sam_id)
        self.tick(task)
        current = self.alex.get(f"{self.base}/board").json()["tasks"][0]
        self.alex.patch(f"{self.base}/tasks/{task['id']}", json={"version": current["version"], "title": "Kater"})
        self.assertEqual(self.clear(task, expect=409), "undo_too_late")

    def test_the_key_must_be_allowed_to(self):
        task = self.create(title="Müll", due_on="2026-11-24")
        response = self.send("PUT", task, "2026-11-24", {}, key=self.make_key(["read"]))
        self.assertEqual((response.status_code, response.json()["detail"]["code"]), (403, "token_missing_scope"))

    def test_the_day_names_the_people_a_tick_can_count_for(self):
        people = self.shown()["people"]
        self.assertEqual({p["id"] for p in people}, {self.alex_id, self.sam_id, self.emma_id})
        self.assertIn("Emma", [p["name"] for p in people])


if __name__ == "__main__":
    unittest.main()
