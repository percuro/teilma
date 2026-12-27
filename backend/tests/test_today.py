"""The household's day for other apps (GET /groups/{id}/today).

The test day is Tuesday, 24 November 2026 (tests/support.py).
"""

import unittest

from tests.test_tasks import TaskTestCase


class TodayTest(TaskTestCase):
    def today(self, query: str = "", expect: int = 200) -> dict:
        response = self.alex.get(f"{self.base}/today{query}")
        self.assertEqual(response.status_code, expect, response.text)
        return response.json()

    def days(self, query: str = "", expect: int = 200) -> dict:
        response = self.alex.get(f"{self.base}/days{query}")
        self.assertEqual(response.status_code, expect, response.text)
        return response.json()

    def test_due_and_overdue_soonest_first_with_whose_turn(self):
        self.create(title="Fenster", due_on="2026-11-20", assign_mode="person", assignee_id=self.emma_id)
        self.create(title="Bad", due_on="2026-11-24", assign_mode="rotation", rotation=[self.sam_id, self.alex_id])
        self.create(title="Müll", due_on="2026-11-24")
        self.create(title="Morgen", due_on="2026-11-25")
        self.create(title="Irgendwann")
        day = self.today()
        self.assertEqual(day["date"], "2026-11-24")
        self.assertEqual(
            [(t["title"], t["list"], t["due_on"], t["overdue_days"], t["turn_name"]) for t in day["due"]],
            [
                ("Fenster", "Wohnung", "2026-11-20", 4, "Emma"),
                ("Bad", "Wohnung", "2026-11-24", 0, "Sam"),
                ("Müll", "Wohnung", "2026-11-24", 0, None),
            ],
        )
        self.assertEqual((day["more"], day["done"]), (0, 0))

    def test_tomorrow_is_only_what_falls_due_then(self):
        self.create(title="Fenster", due_on="2026-11-20")
        self.create(title="Morgen", due_on="2026-11-25")
        day = self.today("?date=2026-11-25")
        self.assertEqual((day["date"], [t["title"] for t in day["due"]]), ("2026-11-25", ["Morgen"]))
        self.assertEqual(day["due"][0]["overdue_days"], 0)

    def test_only_today_or_tomorrow(self):
        for value in ("2026-11-23", "2026-11-26"):
            response = self.alex.get(f"{self.base}/today?date={value}")
            self.assertEqual((response.status_code, response.json()["detail"]["code"]), (422, "date_out_of_range"))

    def test_done_closed_and_archived_are_left_out(self):
        done = self.create(title="Erledigt", due_on="2026-11-24")
        self.act(done, "done")
        other = self.alex.post(f"{self.base}/lists", json={"name": "Garten"}).json()
        self.create(title="Im Archiv", due_on="2026-11-24", list_id=other["id"])
        self.alex.patch(f"{self.base}/lists/{other['id']}", json={"version": other["version"], "archived": True})
        day = self.today()
        self.assertEqual((day["due"], day["done"]), ([], 1))

    def test_tasks_carry_the_number_of_their_page(self):
        task = self.create(title="Müll", due_on="2026-11-24")
        day = self.today()
        self.assertEqual([t["id"] for t in day["due"]], [task["id"]])

    def test_the_week_counts_what_is_done_and_what_is_still_due_by_sunday(self):
        # The week of the test day: Monday 23 to Sunday 29 November
        self.assertEqual(self.today()["week"], {"done": 0, "total": 0})
        self.create(title="Überfällig", due_on="2026-11-20")
        done = self.create(title="Erledigt", due_on="2026-11-24")
        self.create(title="Sonntag", due_on="2026-11-29")
        self.create(title="Nächste Woche", due_on="2026-11-30")
        self.create(title="Irgendwann")
        self.act(done, "done")
        day = self.today()
        self.assertEqual(day["week"], {"done": 1, "total": 3})
        self.assertEqual([t["title"] for t in day["due"]], ["Überfällig"])
        # Tomorrow lies in the same week
        self.assertEqual(self.today("?date=2026-11-25")["week"], {"done": 1, "total": 3})

    def test_what_is_skipped_or_rests_does_not_count_for_the_week(self):
        # Skipped: its next date is next week, and a skip is not a tick
        skipped = self.create(title="Ausgesetzt", due_on="2026-11-24", rule={"freq": "week"})
        self.act(skipped, "skip")
        self.assertEqual(self.today()["week"], {"done": 0, "total": 0})
        # Paused beyond the week: it is not due in it
        paused = self.create(title="Pausiert", due_on="2026-11-24")
        self.act(paused, "pause", resume_on="2026-12-10")
        self.assertEqual(self.today()["week"], {"done": 0, "total": 0})

    def test_long_days_are_cut_and_counted(self):
        for number in range(23):
            self.create(title=f"Aufgabe {number}", due_on="2026-11-24")
        day = self.today()
        self.assertEqual((len(day["due"]), day["more"]), (20, 3))

    def test_days_have_a_start_an_end_and_a_limit(self):
        # The week of the test day, Monday to Sunday
        week = self.days()
        self.assertEqual((week["today"], week["start"], week["end"]), ("2026-11-24", "2026-11-23", "2026-11-29"))
        self.assertEqual(self.days("?from=2026-12-01")["end"], "2026-12-07")
        self.days("?from=2026-10-01&to=2026-12-01")
        for query, expected in (
            ("?from=2026-10-01&to=2026-12-02", "range_too_long"),
            ("?from=2026-11-24&to=2026-11-23", "invalid_range"),
        ):
            self.assertEqual(self.days(query, expect=422)["detail"]["code"], expected)

    def test_days_show_what_was_done_and_what_falls_due(self):
        done = self.create(title="Erledigt", due_on="2026-11-24")
        self.act(done, "done")
        late = self.create(title="Fenster", due_on="2026-11-20", assign_mode="person", assignee_id=self.emma_id)
        self.create(title="Sonntag", due_on="2026-11-29")
        self.create(title="Nächste Woche", due_on="2026-11-30")
        self.create(title="Irgendwann")
        week = self.days()
        self.assertEqual(week["done"], [{"day": "2026-11-24", "id": done["id"], "title": "Erledigt", "name": "Alex"}])
        # An overdue task stands on today and says since when
        self.assertEqual(
            [
                (t["title"], t["day"], t["due_on"], t["overdue_days"], t["turn_name"], t["expected"])
                for t in week["due"]
            ],
            [
                ("Fenster", "2026-11-24", "2026-11-20", 4, "Emma", False),
                ("Sonntag", "2026-11-29", "2026-11-29", 0, None, False),
            ],
        )
        self.assertEqual(week["due"][0]["id"], late["id"])
        # Days that are over: only what was done; days to come: only what falls due
        past = self.days("?from=2026-11-16&to=2026-11-22")
        self.assertEqual((past["due"], past["done"]), ([], []))
        ahead = self.days("?from=2026-11-30&to=2026-12-06")
        self.assertEqual(([t["title"] for t in ahead["due"]], ahead["done"]), (["Nächste Woche"], []))

    def test_days_show_the_further_dates_of_what_repeats_with_whose_turn(self):
        self.create(
            title="Bad",
            due_on="2026-11-24",
            rule={"freq": "week"},
            assign_mode="rotation",
            rotation=[self.sam_id, self.alex_id],
        )
        # Every single day: only the next date, or it would fill the month
        self.create(title="Katze", due_on="2026-11-24", rule={"freq": "day"})
        month = self.days("?from=2026-11-23&to=2026-12-08")
        self.assertEqual(
            [(t["title"], t["day"], t["turn_name"], t["expected"]) for t in month["due"]],
            [
                ("Bad", "2026-11-24", "Sam", False),
                ("Katze", "2026-11-24", None, False),
                ("Bad", "2026-12-01", "Alex", True),
                ("Bad", "2026-12-08", "Sam", True),
            ],
        )

    def test_days_leave_out_the_archive_and_what_rests(self):
        paused = self.create(title="Pausiert", due_on="2026-11-24")
        self.act(paused, "pause", resume_on="2026-12-10")
        other = self.alex.post(f"{self.base}/lists", json={"name": "Garten"}).json()
        self.create(title="Im Archiv", due_on="2026-11-24", list_id=other["id"])
        self.alex.patch(f"{self.base}/lists/{other['id']}", json={"version": other["version"], "archived": True})
        self.assertEqual(self.days()["due"], [])
        self.assertEqual([t["day"] for t in self.days("?from=2026-12-07")["due"]], ["2026-12-10"])


if __name__ == "__main__":
    unittest.main()
