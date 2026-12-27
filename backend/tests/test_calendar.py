"""A person's tasks as a calendar feed, and the key that opens it and nothing else.

The test day is Tuesday, 24 November 2026 (tests/support.py); the feed reaches eight weeks ahead,
to Tuesday, 19 January 2027.
"""

import logging
import re
import unittest
from datetime import date, timedelta

from fastapi.testclient import TestClient

from app import config
from app.main import app
from app.models.task import Task
from app.services import calendar_service, task_service
from app.services.token_service import token_rate_limiter
from app.web import HideSecrets
from tests.test_tasks import TaskTestCase

TODAY = date(2026, 11, 24)

EXPECTED = r"""BEGIN:VCALENDAR
VERSION:2.0
PRODID:-//{app}//Tasks//DE
CALSCALE:GREGORIAN
METHOD:PUBLISH
NAME:Aufgaben (Test household)
X-WR-CALNAME:Aufgaben (Test household)
REFRESH-INTERVAL;VALUE=DURATION:PT1H
X-PUBLISHED-TTL:PT1H
BEGIN:VEVENT
UID:task-2-20261124@{host}
DTSTAMP:<stamp>
DTSTART;VALUE=DATE:20261124
DTEND;VALUE=DATE:20261125
SUMMARY:Steuer\, Belege\; alle
DESCRIPTION:Wohnung\nÜberfällig seit 20.11.2026\nOrdner im Regal\, oben\n
 Zweite Zeile
URL:{public}/g/1/tasks/2
TRANSP:TRANSPARENT
END:VEVENT
BEGIN:VEVENT
UID:task-1-20261221@{host}
DTSTAMP:<stamp>
DTSTART;VALUE=DATE:20261221
DTEND;VALUE=DATE:20261222
SUMMARY:Filter wechseln
DESCRIPTION:Wohnung
URL:{public}/g/1/tasks/1
TRANSP:TRANSPARENT
END:VEVENT
END:VCALENDAR
"""


def days(text: str, title: str) -> list[str]:
    """The days of the events with this title, in the order of the feed."""
    found = []
    for event in text.split("BEGIN:VEVENT")[1:]:
        if f"SUMMARY:{title}\r\n" in event:
            found.append(re.search(r"DTSTART;VALUE=DATE:(\d{8})", event).group(1))
    return found


class CalendarTest(TaskTestCase):
    def setUp(self):
        super().setUp()
        token_rate_limiter.reset()
        self.url = f"{self.base}/tasks.ics"
        # A calendar app: no cookies, no CSRF header, no Origin
        self.calendar_app = TestClient(app)

    def key(self, client=None, scopes=("calendar",)) -> str:
        response = (client or self.alex).post(
            "/v1/account/tokens", json={"label": "Kalender", "group_id": self.gid, "scopes": list(scopes)}
        )
        self.assertEqual(response.status_code, 201, response.text)
        return response.json()["token"]

    def feed(self, client=None, **params) -> str:
        response = (client or self.alex).get(self.url, params=params)
        self.assertEqual(response.status_code, 200, response.text)
        return response.text

    def test_every_task_of_mine_is_an_all_day_event(self):
        self.create(title="Filter wechseln", due_on="2026-12-21", assign_mode="person", assignee_id=self.alex_id)
        self.create(
            title="Steuer, Belege; alle",
            due_on="2026-11-20",
            note="Ordner im Regal, oben\nZweite Zeile",
            assign_mode="person",
            assignee_id=self.alex_id,
        )
        # Not mine: someone else's, anyone's, some day, done, and beyond eight weeks
        self.create(title="Rasen", due_on="2026-11-24", assign_mode="person", assignee_id=self.sam_id)
        self.create(title="Blumen", due_on="2026-11-24", assign_mode="open")
        self.create(title="Irgendwann", assign_mode="person", assignee_id=self.alex_id)
        done = self.create(title="Erledigt", due_on="2026-11-24", assign_mode="person", assignee_id=self.alex_id)
        self.act(done, "done")
        self.create(title="Später", due_on="2027-01-20", assign_mode="person", assignee_id=self.alex_id)

        response = self.alex.get(self.url, params={"lang": "de"})
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.headers["content-type"], "text/calendar; charset=utf-8")
        self.assertEqual(response.headers["cache-control"], "private, max-age=300")
        self.assertIn("tasks.ics", response.headers["content-disposition"])
        raw = response.content
        self.assertNotIn(b"\n", raw.replace(b"\r\n", b""))
        self.assertTrue(all(len(line) <= 75 for line in raw.split(b"\r\n")))
        text = re.sub(r"DTSTAMP:\d{8}T\d{6}Z", "DTSTAMP:<stamp>", response.text)
        public = config.get_public_url()
        host = public.split("//")[1].split(":")[0].split("/")[0]
        expected = EXPECTED.format(app=config.APP_NAME, host=host, public=public)
        self.assertEqual(text, expected.replace("\n", "\r\n"))

    def test_what_repeats_shows_its_dates_for_eight_weeks(self):
        self.create(title="Müll", rule={"freq": "week"}, assign_mode="person", assignee_id=self.alex_id)
        self.create(
            title="Miete", rule={"freq": "month", "month_day": 1}, assign_mode="person", assignee_id=self.alex_id
        )
        # Counted from when it was done: the dates as they come when it is done on its day
        self.create(
            title="Bett",
            rule={"freq": "week", "interval": 3, "base": "floating"},
            anchor_on="2026-11-10",
            assign_mode="person",
            assignee_id=self.alex_id,
        )
        # Every single day would fill the calendar: only its next day
        self.create(title="Spülen", rule={"freq": "day"}, assign_mode="person", assignee_id=self.alex_id)
        text = self.feed()
        self.assertEqual(
            days(text, "Müll"),
            [
                "20261124",
                "20261201",
                "20261208",
                "20261215",
                "20261222",
                "20261229",
                "20270105",
                "20270112",
                "20270119",
            ],
        )
        self.assertEqual(days(text, "Miete"), ["20261201", "20270101"])
        # Late since 10 November: it stands on today, and three weeks after that again
        self.assertEqual(days(text, "Bett"), ["20261124", "20261215", "20270105"])
        self.assertIn("Overdue since 2026-11-10", text)
        self.assertEqual(days(text, "Spülen"), ["20261124"])

    def test_in_turns_only_my_days_and_who_is_away_is_passed_over(self):
        self.create(title="Tisch", rule={"freq": "day"}, assign_mode="rotation", rotation=[self.alex_id, self.sam_id])
        mine = days(self.feed(), "Tisch")
        self.assertEqual(mine[:4], ["20261124", "20261126", "20261128", "20261130"])
        self.assertEqual(days(self.feed(self.sam), "Tisch")[:3], ["20261125", "20261127", "20261129"])
        # Sam is away on Wednesday and Thursday: both days are Alex's, on Friday Sam is on again
        self.alex.post(
            f"{self.base}/absences", json={"user_id": self.sam_id, "from_on": "2026-11-25", "to_on": "2026-11-26"}
        )
        self.assertEqual(days(self.feed(), "Tisch")[:5], ["20261124", "20261125", "20261126", "20261128", "20261130"])
        self.assertEqual(days(self.feed(self.sam), "Tisch")[:2], ["20261127", "20261129"])

    def test_pauses_and_holidays_move_the_events(self):
        lawn = self.create(title="Rasen", rule={"freq": "week"}, assign_mode="person", assignee_id=self.alex_id)
        self.act(lawn, "pause", resume_on="2026-12-10")
        self.assertEqual(days(self.feed(), "Rasen")[:2], ["20261215", "20261222"])
        self.create(title="Müll", rule={"freq": "week"}, assign_mode="person", assignee_id=self.alex_id)
        # The household is away over the second Tuesday
        self.alex.post(f"{self.base}/absences", json={"from_on": "2026-11-30", "to_on": "2026-12-02"})
        self.assertEqual(days(self.feed(), "Müll")[:3], ["20261124", "20261208", "20261215"])

    def test_the_preview_is_what_ticking_off_on_each_day_gives(self):
        """Three weeks lived through day by day give the dates and people the feed promised."""
        people = [self.alex_id, self.sam_id, self.emma_id]
        self.create(title="Müll", rule={"freq": "week", "weekdays": 0b0001001}, assign_mode="rotation", rotation=people)
        self.create(title="Tisch", rule={"freq": "day"}, assign_mode="rotation", rotation=[self.sam_id, self.alex_id])
        self.create(
            title="Bett",
            rule={"freq": "day", "interval": 4, "base": "floating"},
            assign_mode="rotation",
            rotation=people,
        )
        self.create(
            title="Bad", rule={"freq": "week"}, anchor_on="2026-11-17", assign_mode="person", assignee_id=self.sam_id
        )
        paused = self.create(
            title="Rasen", rule={"freq": "day", "interval": 3}, assign_mode="person", assignee_id=self.alex_id
        )
        self.act(paused, "pause", resume_on="2026-12-01")
        self.alex.post(
            f"{self.base}/absences", json={"user_id": self.sam_id, "from_on": "2026-11-27", "to_on": "2026-11-30"}
        )
        self.alex.post(f"{self.base}/absences", json={"from_on": "2026-12-05", "to_on": "2026-12-07"})
        self.alex.post(
            f"{self.base}/absences", json={"user_id": self.emma_id, "from_on": "2026-12-09", "to_on": "2026-12-09"}
        )
        until = TODAY + timedelta(days=21)

        promised: dict[str, list[tuple[str, int | None]]] = {}
        with self.env.SessionLocal() as db:
            active = {self.alex_id, self.sam_id, self.emma_id}
            here = task_service.presence_of(db, self.gid, active, TODAY)
            for task in db.query(Task).order_by(Task.id):
                promised[task.title] = [
                    (max(due_on, TODAY).isoformat(), who)
                    for due_on, who in calendar_service.dates_of(task, here, until)
                ]

        lived: dict[str, list[tuple[str, int | None]]] = {title: [] for title in promised}
        day = TODAY
        while day <= until:
            self.env.today = day
            for task in self.board()["tasks"]:
                if task["closed"] or task["status"] == "paused" or task["due_on"] > day.isoformat():
                    continue
                lived[task["title"]].append((day.isoformat(), task["assignee_id"]))
                self.act(task, "done")
            day += timedelta(days=1)
        self.assertEqual(lived, promised)
        self.assertGreaterEqual(sum(len(found) for found in lived.values()), 30)
        self.assertTrue(all(len(found) >= 3 for found in lived.values()), lived)

    def test_the_language_is_the_one_asked_for_or_the_accounts(self):
        self.create(due_on="2026-11-20", assign_mode="person", assignee_id=self.alex_id)
        self.assertIn("NAME:Tasks (Test household)", self.feed())
        self.assertIn("NAME:Aufgaben (Test household)", self.feed(lang="de"))
        self.assertEqual(self.alex.patch("/v1/auth/me", json={"locale": "de"}).status_code, 200)
        self.assertIn("Überfällig seit 20.11.2026", self.feed())
        self.assertIn("Overdue since 2026-11-20", self.feed(lang="en"))
        self.assertEqual(self.alex.get(self.url, params={"lang": "fr"}).status_code, 422)

    def test_a_calendar_key_in_the_address_opens_the_feed_and_nothing_else(self):
        self.create(title="Meins", due_on="2026-11-24", assign_mode="person", assignee_id=self.alex_id)
        self.create(title="Sams", due_on="2026-11-24", assign_mode="person", assignee_id=self.sam_id)
        key = self.key()
        response = self.calendar_app.get(self.url, params={"key": key})
        self.assertEqual(response.status_code, 200, response.text)
        # The feed of whoever made the key
        self.assertIn("SUMMARY:Meins", response.text)
        self.assertNotIn("SUMMARY:Sams", response.text)
        sams = self.calendar_app.get(self.url, params={"key": self.key(self.sam)})
        self.assertIn("SUMMARY:Sams", sams.text)
        # In the header it works as well
        by_header = self.calendar_app.get(self.url, headers={"Authorization": f"Bearer {key}"})
        self.assertEqual(by_header.status_code, 200)
        # Nothing else opens with it, and nowhere else is a key read from the address
        for path in (f"{self.base}/today", f"{self.base}/board", self.base, "/v1/auth/me"):
            self.assertIn(self.calendar_app.get(path, params={"key": key}).status_code, (401, 403), path)
            by_header = self.calendar_app.get(path, headers={"Authorization": f"Bearer {key}"})
            self.assertIn(by_header.status_code, (401, 403), path)
        other = self.alex.post("/v1/groups", json={"name": "Other"}).json()
        elsewhere = self.calendar_app.get(f"/v1/groups/{other['id']}/tasks.ics", params={"key": key})
        self.assertEqual(elsewhere.status_code, 403)

    def test_other_keys_and_wrong_keys_do_not_open_the_feed(self):
        read = self.key(scopes=("read",))
        response = self.calendar_app.get(self.url, params={"key": read})
        self.assertEqual((response.status_code, response.json()["detail"]["code"]), (403, "token_missing_scope"))
        self.assertEqual(self.calendar_app.get(f"{self.base}/today", params={"key": read}).status_code, 401)
        self.assertEqual(self.calendar_app.get(self.url, params={"key": "ak_wrong"}).status_code, 401)
        self.assertEqual(self.calendar_app.get(self.url).status_code, 401)
        both = self.alex.post(
            "/v1/account/tokens", json={"label": "Both", "group_id": self.gid, "scopes": ["read", "calendar"]}
        )
        self.assertEqual(both.status_code, 422)

    def test_a_revoked_key_closes_the_calendar(self):
        key = self.key()
        [listed] = self.alex.get("/v1/account/tokens").json()
        self.assertEqual(listed["scopes"], ["calendar"])
        self.assertEqual(self.alex.delete(f"/v1/account/tokens/{listed['id']}").status_code, 204)
        self.assertEqual(self.calendar_app.get(self.url, params={"key": key}).status_code, 401)

    def test_someone_who_left_no_longer_reads_the_feed(self):
        key = self.key(self.sam)
        self.assertEqual(self.calendar_app.get(self.url, params={"key": key}).status_code, 200)
        left = self.alex.patch(f"{self.base}/members/{self.sam_id}", json={"active": False})
        self.assertEqual(left.status_code, 200, left.text)
        self.assertIn(self.calendar_app.get(self.url, params={"key": key}).status_code, (401, 403, 404))


class AccessLogTest(unittest.TestCase):
    def record(self, path: str) -> logging.LogRecord:
        return logging.LogRecord(
            "uvicorn.access",
            logging.INFO,
            "",
            0,
            '%s - "%s %s HTTP/%s" %d',
            ("127.0.0.1:1", "GET", path, "1.1", 200),
            None,
        )

    def test_the_key_of_a_calendar_stays_out_of_the_access_log(self):
        record = self.record("/api/v1/groups/1/tasks.ics?key=ak_secret&lang=de")
        self.assertTrue(HideSecrets().filter(record))
        self.assertEqual(
            record.getMessage(), '127.0.0.1:1 - "GET /api/v1/groups/1/tasks.ics?key=…&lang=de HTTP/1.1" 200'
        )

    def test_the_one_time_code_of_a_login_stays_out_of_the_access_log(self):
        record = self.record("/api/v1/auth/oidc/callback?state=abc.def&code=one-time&iss=https%3A%2F%2Fid.example.org")
        self.assertTrue(HideSecrets().filter(record))
        path = "/api/v1/auth/oidc/callback?state=…&code=…&iss=https%3A%2F%2Fid.example.org"
        self.assertEqual(record.getMessage(), f'127.0.0.1:1 - "GET {path} HTTP/1.1" 200')

    def test_other_addresses_are_logged_as_they_are(self):
        record = self.record("/api/v1/groups/1/today?date=2026-11-25&keyword=x")
        HideSecrets().filter(record)
        self.assertIn("/api/v1/groups/1/today?date=2026-11-25&keyword=x ", record.getMessage())

    def test_the_filter_is_on_the_access_log(self):
        filters = logging.getLogger("uvicorn.access").filters
        self.assertTrue(any(isinstance(found, HideSecrets) for found in filters))


if __name__ == "__main__":
    unittest.main()
