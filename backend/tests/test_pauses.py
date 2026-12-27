"""Pausing a task, and people or the household being away, through the API. The date rules
themselves are in tests/test_pause_cases.py.

The test day is Tuesday, 24 November 2026 (tests/support.py); the Thursdays after it are
26 November and 3, 10 and 17 December.
"""

import unittest
from datetime import date

from tests.support import accept
from tests.test_tasks import TaskTestCase, code


class PauseTestCase(TaskTestCase):
    def task(self, task_id: int, client=None) -> dict:
        return next(task for task in self.board(client)["tasks"] if task["id"] == task_id)

    def away(self, user_id: int | None, from_on: str, to_on: str, client=None, expect: int = 201):
        response = (client or self.alex).post(
            f"{self.base}/absences", json={"user_id": user_id, "from_on": from_on, "to_on": to_on}
        )
        self.assertEqual(response.status_code, expect, response.text)
        return response


class TaskPauseTests(PauseTestCase):
    def test_pause_moves_nothing_in_the_task_and_ending_it_brings_it_back(self):
        task = self.create(rule={"freq": "week"}, assign_mode="person", assignee_id=self.alex_id)
        before = self.task(task["id"])
        paused = self.act(task, "pause", client=self.sam, resume_on="2026-12-10")["task"]
        self.assertEqual(paused["status"], "paused")
        self.assertEqual(paused["rest"], {"back_on": "2026-12-10", "why": "task"})
        # The first Tuesday from the day it goes on; what is kept did not move
        self.assertEqual((paused["due_on"], paused["series_due"]), ("2026-12-15", "2026-12-15"))
        self.assertEqual((paused["stored_due_on"], paused["stored_series_due"]), ("2026-11-24", "2026-11-24"))
        self.assertEqual((paused["resume_on"], paused["overdue_days"], paused["missed"]), ("2026-12-10", 0, 0))
        self.assertEqual(paused["version"], task["version"] + 1)
        self.assertEqual(self.task(task["id"]), paused)
        entry = self.alex.get(f"{self.base}/audit").json()[0]
        self.assertEqual((entry["entity"], entry["action"], entry["user_id"]), ("task", "update", self.sam_id))

        resumed = self.act(paused, "pause", resume_on=None)["task"]
        self.assertEqual({**resumed, "version": before["version"]}, before)

    def test_a_paused_task_comes_back_by_itself_and_is_not_overdue(self):
        task = self.create(rule={"freq": "week"}, anchor_on="2026-11-10")
        self.assertEqual(self.task(task["id"])["status"], "overdue")
        self.act(self.task(task["id"]), "pause", resume_on="2026-12-01")
        self.assertEqual(self.task(task["id"])["status"], "paused")
        self.env.today = date(2026, 12, 1)
        back = self.task(task["id"])
        # A Tuesday: due on the day it goes on, with nothing missed in between
        self.assertEqual(
            (back["status"], back["due_on"], back["missed"], back["rest"]), ("today", "2026-12-01", 0, None)
        )
        self.env.today = date(2026, 12, 3)
        self.assertEqual((self.task(task["id"])["status"], self.task(task["id"])["overdue_days"]), ("overdue", 2))

    def test_done_while_paused_still_waits_for_the_end_of_the_pause(self):
        task = self.create(rule={"freq": "week"})
        paused = self.act(task, "pause", resume_on="2026-12-10")["task"]
        done = self.act(paused, "done")
        self.assertEqual(done["completion"]["occurrence"], "2026-12-15")
        self.assertEqual((done["task"]["stored_due_on"], done["task"]["due_on"]), ("2026-12-01", "2026-12-15"))
        self.assertEqual(done["task"]["status"], "paused")
        # Undo restores what was kept, the pause stays
        undone = self.alex.post(f"{self.base}/completions/{done['completion']['id']}/undo").json()["task"]
        self.assertEqual((undone["stored_due_on"], undone["resume_on"]), ("2026-11-24", "2026-12-10"))

    def test_checks(self):
        task = self.create(rule={"freq": "week"})
        for resume_on in ("2026-11-24", "2026-11-01", "2028-11-26"):
            self.assertEqual(code_of(self, task, resume_on), "pause_out_of_range")
        response = self.alex.post(
            f"{self.base}/tasks/{task['id']}/pause", json={"version": task["version"] + 1, "resume_on": "2026-12-10"}
        )
        self.assertEqual(code(response, 409), "changed_elsewhere")
        some_day = self.create(title="Schuppen streichen")
        self.assertEqual(code_of(self, some_day, "2026-12-10"), "pause_no_date")
        once = self.create(title="Anrufen", due_on="2026-11-24")
        closed = self.act(once, "done")["task"]
        response = self.alex.post(
            f"{self.base}/tasks/{once['id']}/pause", json={"version": closed["version"], "resume_on": "2026-12-10"}
        )
        self.assertEqual(code(response, 409), "task_closed")
        self.assertEqual(self.task(task["id"])["resume_on"], None)


def code_of(test: PauseTestCase, task: dict, resume_on: str) -> str:
    response = test.alex.post(
        f"{test.base}/tasks/{task['id']}/pause", json={"version": task["version"], "resume_on": resume_on}
    )
    return code(response, 422)


class AbsenceTests(PauseTestCase):
    def test_the_household_away_pauses_everything_and_deleting_brings_it_back(self):
        weekly = self.create(rule={"freq": "week"}, assign_mode="person", assignee_id=self.sam_id)
        once = self.create(title="Anrufen", due_on="2026-11-24")
        late = self.create(title="Fenster", due_on="2026-11-20")
        some_day = self.create(title="Schuppen streichen")
        before = self.board()
        key = self.alex.post(
            "/v1/account/tokens", json={"label": "Start page", "group_id": self.gid, "scopes": ["read"]}
        ).json()["token"]
        today_by_key = lambda: self.env.client(None).get(  # noqa: E731
            f"{self.base}/today", headers={"Authorization": f"Bearer {key}"}
        )
        self.assertEqual(len(today_by_key().json()["due"]), 3)

        absence = self.away(None, "2026-11-24", "2026-11-30", client=self.sam).json()
        self.assertEqual(
            absence, {"id": absence["id"], "user_id": None, "from_on": "2026-11-24", "to_on": "2026-11-30"}
        )
        board = self.board()
        self.assertEqual(board["absences"], [absence])
        rest = {"back_on": "2026-12-01", "why": "household"}
        found = {task["id"]: task for task in board["tasks"]}
        # A date in the holiday moves to the first one after it; what was late before stays late
        self.assertEqual(
            [
                (found[t["id"]]["status"], found[t["id"]]["due_on"], found[t["id"]]["rest"])
                for t in (weekly, once, late)
            ],
            [("paused", "2026-12-01", rest), ("paused", "2026-12-01", rest), ("paused", "2026-11-20", rest)],
        )
        self.assertEqual((found[some_day["id"]]["status"], found[some_day["id"]]["rest"]), ("someday", None))
        self.assertEqual(found[weekly["id"]]["stored_due_on"], "2026-11-24")
        # Another app sees a free day, and tomorrow as well
        self.assertEqual(today_by_key().json()["due"], [])
        self.assertEqual(self.alex.get(f"{self.base}/today?date=2026-11-25").json()["due"], [])

        deleted = self.alex.delete(f"{self.base}/absences/{absence['id']}")
        self.assertEqual(deleted.status_code, 204, deleted.text)
        self.assertEqual(self.board(), before)
        self.assertEqual(len(today_by_key().json()["due"]), 3)
        actions = [(e["entity"], e["action"]) for e in self.alex.get(f"{self.base}/audit").json()[:2]]
        self.assertEqual(actions, [("absence", "delete"), ("absence", "create")])

    def test_back_from_the_holiday(self):
        thursdays = self.create(rule={"freq": "week"}, anchor_on="2026-11-26")
        late = self.create(title="Fenster", due_on="2026-11-20")
        self.away(None, "2026-11-25", "2026-11-29")
        self.env.today = date(2026, 11, 30)
        found = self.task(thursdays["id"])
        self.assertEqual((found["status"], found["due_on"], found["missed"]), ("soon", "2026-12-03", 0))
        self.assertEqual((self.task(late["id"])["status"], self.task(late["id"])["overdue_days"]), ("overdue", 10))
        # Done a little early, it counts for the moved date
        done = self.act(found, "done")
        self.assertEqual(done["completion"]["occurrence"], "2026-12-03")
        self.assertEqual(done["task"]["due_on"], "2026-12-10")

    def test_done_before_leaving_counts_for_the_date_in_the_holiday(self):
        thursdays = self.create(rule={"freq": "week"}, anchor_on="2026-11-26")
        self.away(None, "2026-11-25", "2026-11-29")
        done = self.act(self.task(thursdays["id"]), "done")
        self.assertEqual(done["task"]["due_on"], "2026-12-03")

    def test_someone_away_their_tasks_rest_and_in_turns_they_are_passed_over(self):
        mine = self.create(title="Alex", rule={"freq": "week"}, assign_mode="person", assignee_id=self.alex_id)
        theirs = self.create(title="Sam", rule={"freq": "week"}, assign_mode="person", assignee_id=self.sam_id)
        anyone = self.create(title="Alle", rule={"freq": "week"})
        turns = self.create(
            title="Reihum", rule={"freq": "week"}, assign_mode="rotation", rotation=[self.alex_id, self.sam_id]
        )
        self.assertEqual(self.task(turns["id"])["assignee_id"], self.alex_id)
        self.away(self.alex_id, "2026-11-24", "2026-11-26")

        found = {task["title"]: task for task in self.board()["tasks"]}
        self.assertEqual(found["Alex"]["rest"], {"back_on": "2026-11-27", "why": "away"})
        self.assertEqual((found["Alex"]["status"], found["Alex"]["due_on"]), ("paused", "2026-12-01"))
        self.assertEqual([found[title]["status"] for title in ("Sam", "Alle", "Reihum")], ["today"] * 3)
        self.assertEqual((found["Reihum"]["assignee_id"], found["Reihum"]["rotation_pos"]), (self.sam_id, 0))
        day = self.alex.get(f"{self.base}/today").json()
        self.assertEqual(
            [(t["title"], t["turn_name"]) for t in day["due"]], [("Sam", "Sam"), ("Alle", None), ("Reihum", "Sam")]
        )

        # Sam does it: Sam's credit, Alex lost this turn and is next
        done = self.act(found["Reihum"], "done", client=self.sam)
        self.assertEqual(done["completion"]["done_by"], self.sam_id)
        self.assertEqual((done["task"]["due_on"], done["task"]["assignee_id"]), ("2026-12-01", self.alex_id))
        self.assertEqual(mine["id"], found["Alex"]["id"])
        self.assertEqual(theirs["id"], found["Sam"]["id"])
        self.assertEqual(anyone["id"], found["Alle"]["id"])

    def test_passed_over_only_on_the_day_the_task_is_due(self):
        turns = self.create(
            rule={"freq": "week"}, anchor_on="2026-11-26", assign_mode="rotation", rotation=[self.alex_id, self.sam_id]
        )
        # Away today, back on Thursday when it is due
        self.away(self.alex_id, "2026-11-24", "2026-11-25")
        self.assertEqual(self.task(turns["id"])["assignee_id"], self.alex_id)
        self.away(self.alex_id, "2026-11-26", "2026-11-26")
        self.assertEqual(self.task(turns["id"])["assignee_id"], self.sam_id)

    def test_everyone_who_takes_turns_away_the_task_rests(self):
        turns = self.create(rule={"freq": "week"}, assign_mode="rotation", rotation=[self.alex_id, self.sam_id])
        self.away(self.alex_id, "2026-11-24", "2026-11-28")
        self.away(self.sam_id, "2026-11-23", "2026-11-25")
        found = self.task(turns["id"])
        self.assertEqual((found["status"], found["rest"]), ("paused", {"back_on": "2026-11-26", "why": "away"}))
        # The first Tuesday after; Alex is back by then
        self.assertEqual((found["due_on"], found["assignee_id"]), ("2026-12-01", self.alex_id))

    def test_a_child_can_be_away_and_who_left_no_longer_counts(self):
        task = self.create(rule={"freq": "day"}, assign_mode="person", assignee_id=self.emma_id)
        absence = self.away(self.emma_id, "2026-11-24", "2026-11-25", client=self.sam).json()
        self.assertEqual(self.task(task["id"])["status"], "paused")
        # Emma's place goes to an account that exists already: the absence goes with her
        self.env.create_user("emma", display_name="Emma B.")
        link = self.alex.post(f"{self.base}/members/{self.emma_id}/invite").json()
        response = accept(self.env.client("emma"), link["url"])
        self.assertEqual(response.status_code, 200, response.text)
        emma = next(
            m["user_id"]
            for m in self.alex.get(self.base).json()["members"]
            if m["user_id"] not in (self.alex_id, self.sam_id)
        )
        self.assertNotEqual(emma, self.emma_id)
        self.assertEqual(self.board()["absences"], [{**absence, "user_id": emma}])
        self.assertEqual(self.task(task["id"])["status"], "paused")
        # She leaves the household: her task is for anyone and due
        self.alex.patch(f"{self.base}/members/{emma}", json={"active": False})
        self.assertEqual((self.task(task["id"])["status"], self.task(task["id"])["assignee_id"]), ("today", None))

    def test_change_and_checks(self):
        self.assertEqual(code(self.away(None, "2026-11-28", "2026-11-27", expect=422), 422), "absence_dates")
        self.assertEqual(code(self.away(None, "2026-11-24", "2027-11-25", expect=422), 422), "absence_too_long")
        self.assertEqual(code(self.away(None, "2026-11-20", "2026-11-23", expect=422), 422), "absence_past")
        self.assertEqual(code(self.away(9999, "2026-11-24", "2026-11-27", expect=422), 422), "not_a_member")
        # Started before today is fine while it is not over
        absence = self.away(self.sam_id, "2026-11-20", "2026-11-30").json()
        url = f"{self.base}/absences/{absence['id']}"
        self.assertEqual(code(self.alex.patch(url, json={"to_on": "2026-11-19"}), 422), "absence_dates")
        # Back earlier: the last day was yesterday
        changed = self.alex.patch(url, json={"to_on": "2026-11-23"})
        self.assertEqual(changed.json(), {**absence, "to_on": "2026-11-23"})
        self.assertEqual(self.alex.patch(url, json={}).json(), changed.json())
        self.assertEqual(
            code(self.alex.patch(f"{self.base}/absences/9999", json={"to_on": "2026-11-30"}), 404), "absence_not_found"
        )
        self.assertEqual(code(self.alex.delete(f"{self.base}/absences/9999"), 404), "absence_not_found")

    def test_export_has_the_pause_the_absences_and_the_dates_as_kept(self):
        task = self.create(rule={"freq": "week"})
        self.act(task, "pause", resume_on="2026-12-10")
        absence = self.away(self.sam_id, "2026-11-24", "2026-11-30").json()
        export = self.alex.get(f"{self.base}/export.json").json()
        self.assertEqual(export["absences"], [absence])
        [exported] = export["tasks"]
        self.assertEqual((exported["resume_on"], exported["due_on"]), ("2026-12-10", "2026-11-24"))


if __name__ == "__main__":
    unittest.main()
