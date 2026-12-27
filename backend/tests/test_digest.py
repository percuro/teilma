"""The morning digest and the push when someone gives you a task.

The household lives in Europe/Vienna (UTC+1 in winter, UTC+2 in summer). The reminder loop is
called directly with fixed times; the push services are stubbed as in test_push.
"""

import unittest
from datetime import UTC, date, datetime, timedelta
from unittest import mock

from sqlalchemy import update

from app.models.push import SentNotification
from app.models.user import UserSession
from app.services import notification_service
from app.services.task_service import (
    GIVEN_PERSON,
    GIVEN_ROTATION,
    GIVEN_TURN,
    Assignment,
    newly_given,
)
from tests.support import PASSWORD, accept
from tests.test_push import Device, PushMixin

TODAY = date(2026, 11, 24)


def utc(*args) -> datetime:
    return datetime(*args, tzinfo=UTC)


class DigestMixin(PushMixin):
    def setUp(self):
        super().setUp()
        self.alex.patch(self.base, json={"timezone": "Europe/Vienna"})
        self.list_id = self.alex.post(f"{self.base}/lists", json={"name": "Wohnung"}).json()["id"]
        group = self.alex.post(f"{self.base}/members", json={"display_name": "Emma"}).json()
        self.emma_id = next(m["user_id"] for m in group["members"] if m["placeholder"])
        # The logins outlast the dates below (2027)
        with self.db() as db:
            db.execute(update(UserSession).values(expires_at=datetime(2030, 1, 1)))
            db.commit()
        self.stub.sent.clear()

    def task(self, title: str, due_on: date | None = TODAY, client=None, **fields) -> dict:
        body = {"list_id": self.list_id, "title": title, "due_on": due_on and due_on.isoformat(), **fields}
        response = (client or self.alex).post(f"{self.base}/tasks", json=body)
        self.assertEqual(response.status_code, 201, response.text)
        return response.json()

    def settings(self, client, **changes):
        response = client.put("/v1/account/notifications", json=changes)
        self.assertEqual(response.status_code, 200, response.text)

    def remind(self, now: datetime) -> list:
        with self.db() as db:
            items = notification_service.run_due(db, now)
            notification_service.push.deliver(db, items)
            return items

    def digests(self, device: Device) -> list[dict]:
        return [m for m in self.stub.messages(device) if m["tag"].startswith("digest-")]


class DigestTest(DigestMixin, unittest.TestCase):
    def test_window_and_catching_up(self):
        self.task("Müll", assign_mode="person", assignee_id=self.alex_id)
        self.assertEqual(self.remind(utc(2026, 11, 24, 5, 59)), [])  # 06:59 in Vienna
        self.remind(utc(2026, 11, 24, 6, 0))
        [message] = self.digests(self.alex_device)
        self.assertEqual(message["title"], "Heute: 1 Aufgabe")
        self.assertEqual((message["body"], message["url"]), ("Müll", f"/g/{self.gid}/today"))
        # Again in the same window, as after a restart: nothing twice
        self.assertEqual(self.remind(utc(2026, 11, 24, 6, 1)), [])
        self.assertEqual(self.remind(utc(2026, 11, 24, 8, 59)), [])
        # A restart that missed 07:00 catches up until 09:59, not later
        self.settings(self.alex, digest_hour=6)
        with self.db() as db:
            db.query(SentNotification).delete()
            db.commit()
        self.assertEqual(self.remind(utc(2026, 11, 24, 8, 0)), [])  # 09:00: since 06:00 three hours
        self.settings(self.alex, digest_hour=7)
        self.assertEqual(len(self.remind(utc(2026, 11, 24, 8, 59))), 1)  # 09:59
        with self.db() as db:
            db.query(SentNotification).delete()
            db.commit()
        self.assertEqual(self.remind(utc(2026, 11, 24, 9, 0)), [])  # 10:00

    def test_mine_and_open_overdue_first(self):
        self.task("Bad putzen", assign_mode="person", assignee_id=self.alex_id)
        self.task("Fenster", due_on=date(2026, 11, 20), assign_mode="person", assignee_id=self.alex_id)
        self.task("Blumen", assign_mode="open")
        self.task("Rasen", assign_mode="person", assignee_id=self.sam_id)
        self.task("Später", due_on=date(2026, 11, 25), assign_mode="person", assignee_id=self.alex_id)
        self.task("Irgendwann", due_on=None, assign_mode="person", assignee_id=self.alex_id)
        self.task("Spielzeug", assign_mode="person", assignee_id=self.emma_id)
        self.subscribe(self.sam, self.sam_device, locale="en")
        self.settings(self.sam, digest_open=False)
        self.remind(utc(2026, 11, 24, 6, 0))
        [alex] = self.digests(self.alex_device)
        self.assertEqual(alex["title"], "Heute: 3 Aufgaben")
        self.assertEqual(alex["body"], "Fenster, Bad putzen und Blumen · 1 überfällig")
        [sam] = self.digests(self.sam_device)
        self.assertEqual((sam["title"], sam["body"]), ("Today: 1 task", "Rasen"))

    def test_nothing_due_no_message_and_no_late_one(self):
        self.task("Später", due_on=date(2026, 11, 26), assign_mode="person", assignee_id=self.alex_id)
        self.assertEqual(self.remind(utc(2026, 11, 24, 6, 0)), [])
        # Added after the digest's hour: it waits for tomorrow
        self.task("Neu", assign_mode="person", assignee_id=self.alex_id)
        self.assertEqual(self.remind(utc(2026, 11, 24, 7, 30)), [])
        self.remind(utc(2026, 11, 25, 6, 0))
        [message] = self.digests(self.alex_device)
        self.assertEqual(message["body"], "Neu · 1 überfällig")

    def test_switched_off(self):
        self.task("Müll", assign_mode="open")
        self.settings(self.alex, digest=False)
        self.settings(self.sam, digest=False)
        self.assertEqual(self.remind(utc(2026, 11, 24, 6, 0)), [])
        self.settings(self.alex, digest=True)
        with mock.patch.dict("os.environ", {"PUSH": "off"}):
            self.assertEqual(self.remind(utc(2026, 11, 24, 6, 0)), [])
        self.assertEqual(self.stub.sent, [])

    def test_task_of_someone_who_left_is_open(self):
        self.task("Rasen", assign_mode="person", assignee_id=self.sam_id)
        self.alex.patch(f"{self.base}/members/{self.sam_id}", json={"active": False})
        self.remind(utc(2026, 11, 24, 6, 0))
        [message] = self.digests(self.alex_device)
        self.assertEqual(message["body"], "Rasen")
        self.assertEqual(self.digests(self.sam_device), [])

    def test_paused_tasks_and_people_who_are_away(self):
        paused = self.task("Rasen", assign_mode="person", assignee_id=self.alex_id)
        self.alex.post(
            f"{self.base}/tasks/{paused['id']}/pause", json={"version": paused["version"], "resume_on": "2026-11-26"}
        )
        self.task("Bad putzen", assign_mode="person", assignee_id=self.sam_id)
        self.task("Müll", assign_mode="rotation", rotation=[self.sam_id, self.alex_id])
        self.task("Blumen", assign_mode="open")
        self.subscribe(self.sam, self.sam_device)
        # Sam is away today and tomorrow: nothing for Sam, and Sam's turn is Alex's for now
        away = self.alex.post(
            f"{self.base}/absences", json={"user_id": self.sam_id, "from_on": "2026-11-24", "to_on": "2026-11-25"}
        )
        self.assertEqual(away.status_code, 201, away.text)
        self.remind(utc(2026, 11, 24, 6, 0))
        [alex] = self.digests(self.alex_device)
        self.assertEqual(alex["body"], "Blumen und Müll")
        self.assertEqual(self.digests(self.sam_device), [])
        # Thursday: Sam is back and the pause is over; what rested is due, not overdue
        self.stub.sent.clear()
        self.remind(utc(2026, 11, 26, 6, 0))
        [alex] = self.digests(self.alex_device)
        self.assertEqual(alex["body"], "Blumen und Rasen · 1 überfällig")
        [sam] = self.digests(self.sam_device)
        self.assertEqual(sam["body"], "Blumen, Müll und Bad putzen · 2 überfällig")

    def test_the_household_away_nobody_is_reminded(self):
        self.task("Bad putzen", assign_mode="person", assignee_id=self.alex_id)
        self.task("Blumen", assign_mode="open")
        self.alex.post(f"{self.base}/absences", json={"from_on": "2026-11-24", "to_on": "2026-11-25"})
        self.assertEqual(self.remind(utc(2026, 11, 24, 6, 0)), [])
        self.assertEqual(self.remind(utc(2026, 11, 25, 6, 0)), [])
        self.remind(utc(2026, 11, 26, 6, 0))
        [alex] = self.digests(self.alex_device)
        self.assertEqual(alex["body"], "Bad putzen und Blumen")

    def test_archived_lists_and_closed_tasks_are_left_out(self):
        task = self.task("Erledigt", assign_mode="open")
        self.alex.post(f"{self.base}/tasks/{task['id']}/done", json={"version": task["version"]})
        self.assertEqual(self.remind(utc(2026, 11, 24, 6, 0)), [])

    def remind_every_quarter_hour(self, start: datetime, hours: int) -> None:
        for step in range(hours * 4):
            self.remind(start + timedelta(minutes=15 * step))

    def test_daylight_saving_time(self):
        self.settings(self.alex, digest_hour=2)
        self.settings(self.sam, digest_hour=7)
        spring = self.task("Frühling", due_on=date(2027, 3, 28), assign_mode="open")
        self.task("Herbst", due_on=date(2027, 10, 31), assign_mode="open")
        # 28 March 2027: 02:00 does not exist in Vienna, the clock jumps to 03:00; from midnight on
        self.remind_every_quarter_hour(utc(2027, 3, 27, 23, 0), 7)
        self.assertEqual([m["body"] for m in self.digests(self.alex_device)], ["Frühling"])
        self.assertEqual([m["body"] for m in self.digests(self.sam_device)], ["Frühling"])
        self.alex.post(f"{self.base}/tasks/{spring['id']}/done", json={"version": spring["version"]})
        # 31 October 2027: 02:00 to 03:00 comes twice; the digest still goes out once
        self.stub.sent.clear()
        self.remind_every_quarter_hour(utc(2027, 10, 30, 22, 0), 9)
        self.assertEqual([m["body"] for m in self.digests(self.alex_device)], ["Herbst"])
        self.assertEqual([m["body"] for m in self.digests(self.sam_device)], ["Herbst"])

    def test_the_hour_on_the_local_clock_across_daylight_saving(self):
        self.task("Sommer", due_on=date(2027, 3, 29), assign_mode="person", assignee_id=self.alex_id)
        # 07:00 summer time in Vienna is 05:00 UTC
        self.assertEqual(self.remind(utc(2027, 3, 29, 4, 59)), [])
        self.assertEqual(len(self.remind(utc(2027, 3, 29, 5, 0))), 1)

    def test_names_the_household_for_people_in_two(self):
        self.task("Müll", assign_mode="person", assignee_id=self.alex_id)
        self.alex.post("/v1/groups", json={"name": "Ferienhaus"})
        self.remind(utc(2026, 11, 24, 6, 0))
        [message] = self.digests(self.alex_device)
        self.assertEqual(message["title"], "Heute: 1 Aufgabe · Test household")

    def test_placeholders_never_receive_anything(self):
        self.task("Spielzeug", assign_mode="person", assignee_id=self.emma_id)
        with self.db() as db:
            members = notification_service._members(db, [self.alex_id, self.sam_id, self.emma_id])
        self.assertNotIn(self.emma_id, [user.id for rows in members.values() for _m, user in rows])
        self.assertEqual(self.remind(utc(2026, 11, 24, 6, 0)), [])


class AssignedTest(DigestMixin, unittest.TestCase):
    def given(self, device: Device) -> list[dict]:
        return [m for m in self.stub.messages(device) if m["tag"].startswith("assigned-")]

    def test_a_task_for_someone_else(self):
        task = self.task("Müll", assign_mode="person", assignee_id=self.sam_id)
        [message] = self.given(self.sam_device)
        self.assertEqual(message["title"], "Neue Aufgabe für dich")
        self.assertEqual(message["body"], "Alex hat dir „Müll“ gegeben.")
        self.assertEqual(message["url"], f"/g/{self.gid}/tasks/{task['id']}")
        # For oneself, for nobody in particular, for a child: no message
        self.task("Bad", assign_mode="person", assignee_id=self.alex_id)
        self.task("Blumen", assign_mode="open")
        self.task("Spielzeug", assign_mode="person", assignee_id=self.emma_id)
        self.assertEqual(len(self.given(self.sam_device)), 1)
        self.assertEqual(self.given(self.alex_device), [])

    def test_given_on_to_another_person(self):
        task = self.sam.post(
            f"{self.base}/tasks",
            json={"list_id": self.list_id, "title": "Rasen", "assign_mode": "person", "assignee_id": self.sam_id},
        ).json()
        self.assertEqual(self.stub.sent, [])
        changed = self.sam.patch(
            f"{self.base}/tasks/{task['id']}", json={"version": task["version"], "assignee_id": self.alex_id}
        ).json()
        [message] = self.given(self.alex_device)
        self.assertEqual(message["body"], "Sam hat dir „Rasen“ gegeben.")
        # A new title is no news
        self.sam.patch(f"{self.base}/tasks/{task['id']}", json={"version": changed["version"], "title": "Wiese"})
        self.assertEqual(len(self.given(self.alex_device)), 1)

    def test_not_wanted(self):
        self.settings(self.sam, assigned=False)
        self.task("Müll", assign_mode="person", assignee_id=self.sam_id)
        self.assertEqual(self.stub.sent, [])

    def test_taking_turns(self):
        self.subscribe(self.sam, self.sam_device, locale="en")
        task = self.task(
            "Müll", rule={"freq": "week"}, due_on=None, assign_mode="rotation", rotation=[self.alex_id, self.sam_id]
        )
        [joined] = self.given(self.sam_device)
        self.assertEqual(joined["body"], "Alex added you to the turns for “Müll”.")
        # Alex ticks off: the turn passes to Sam without a message
        task = self.alex.post(f"{self.base}/tasks/{task['id']}/done", json={"version": task["version"]}).json()["task"]
        self.assertEqual(task["assignee_id"], self.sam_id)
        self.assertEqual(len(self.given(self.sam_device)), 1)
        # Sam ticks off, then Alex puts Sam first by hand
        task = self.sam.post(f"{self.base}/tasks/{task['id']}/done", json={"version": task["version"]}).json()["task"]
        self.alex.patch(
            f"{self.base}/tasks/{task['id']}", json={"version": task["version"], "next_user_id": self.sam_id}
        )
        turn = self.given(self.sam_device)[-1]
        self.assertEqual((turn["title"], turn["body"]), ("Your turn", "It is your turn for “Müll” now (set by Alex)."))
        self.assertEqual(len(self.given(self.sam_device)), 2)

    def test_repeated_request_tells_once(self):
        body = {"list_id": self.list_id, "title": "Müll", "assign_mode": "person", "assignee_id": self.sam_id}
        headers = {"Idempotency-Key": "abcdefghijklmnop-1"}
        first = self.alex.post(f"{self.base}/tasks", json=body, headers=headers)
        again = self.alex.post(f"{self.base}/tasks", json=body, headers=headers)
        self.assertEqual((first.status_code, again.status_code), (201, 200))
        self.assertEqual(len(self.given(self.sam_device)), 1)

    def test_two_households_are_named(self):
        other = self.sam.post("/v1/groups", json={"name": "WG"}).json()
        invite = self.sam.post(f"/v1/groups/{other['id']}/invites").json()
        response = accept(self.alex, invite["url"])
        self.assertEqual(response.status_code, 200, response.text)
        self.task("Müll", assign_mode="person", assignee_id=self.sam_id)
        [message] = self.given(self.sam_device)
        self.assertEqual(message["title"], "Neue Aufgabe für dich · Test household")


class NewlyGivenTest(unittest.TestCase):
    def test_cases(self):
        nobody = Assignment()
        self.assertEqual(newly_given(nobody, Assignment("person", 2), 1), [(2, GIVEN_PERSON)])
        self.assertEqual(newly_given(nobody, Assignment("person", 1), 1), [])
        self.assertEqual(newly_given(Assignment("person", 2), Assignment("person", 2), 1), [])
        self.assertEqual(newly_given(nobody, Assignment("open"), 1), [])
        # A rotation: who joins hears it, the one whose turn it is in other words
        self.assertEqual(
            newly_given(nobody, Assignment("rotation", 2, (2, 3, 1)), 1), [(2, GIVEN_TURN), (3, GIVEN_ROTATION)]
        )
        before = Assignment("rotation", 2, (2, 3))
        self.assertEqual(newly_given(before, Assignment("rotation", 3, (2, 3)), 1), [(3, GIVEN_TURN)])
        self.assertEqual(newly_given(before, Assignment("rotation", 2, (3, 2)), 1), [])
        # Joining a rotation is news, even for whom the task was before
        self.assertEqual(newly_given(Assignment("person", 2), Assignment("rotation", 2, (2,)), 1), [(2, GIVEN_TURN)])


if __name__ == "__main__":
    unittest.main()


class DigestForOthersTest(DigestMixin, unittest.TestCase):
    """A parent is also reminded of what is due for a member without an account."""

    def dependants(self, client) -> list[dict]:
        return client.get("/v1/account/notifications").json()["dependants"]

    def test_tasks_of_a_child_are_named_with_the_child(self):
        self.task("Bad putzen", assign_mode="person", assignee_id=self.alex_id)
        self.task("Zimmer aufräumen", assign_mode="person", assignee_id=self.emma_id)
        self.task("Zähne", due_on=date(2026, 11, 23), assign_mode="person", assignee_id=self.emma_id)
        self.task("Tisch decken", rule={"freq": "day"}, assign_mode="rotation", rotation=[self.emma_id, self.sam_id])
        self.task("Später", due_on=date(2026, 11, 25), assign_mode="person", assignee_id=self.emma_id)
        self.assertEqual(
            self.dependants(self.alex),
            [{"user_id": self.emma_id, "display_name": "Emma", "group_id": self.gid, "group_name": "Test household"}],
        )
        self.settings(self.alex, digest_for=[self.emma_id], digest_open=False)
        self.remind(utc(2026, 11, 24, 6, 0))
        [message] = self.digests(self.alex_device)
        # What is overdue first, then today: my own, then hers
        self.assertEqual(message["title"], "Heute: 4 Aufgaben")
        self.assertEqual(
            message["body"], "Emma: Zähne, Bad putzen, Emma: Tisch decken und Emma: Zimmer aufräumen · 1 überfällig"
        )
        # Who did not ask hears nothing about her tasks
        self.assertEqual(self.digests(self.sam_device), [])

    def test_only_the_childs_tasks_are_due(self):
        self.task("Zimmer aufräumen", assign_mode="person", assignee_id=self.emma_id)
        self.settings(self.alex, digest_for=[self.emma_id])
        self.remind(utc(2026, 11, 24, 6, 0))
        [message] = self.digests(self.alex_device)
        self.assertEqual((message["title"], message["body"]), ("Heute: 1 Aufgabe", "Emma: Zimmer aufräumen"))

    def test_only_members_without_an_account_of_my_households_can_be_chosen(self):
        self.env.create_user("kim", display_name="Kim")
        kim = self.env.client("kim")
        theirs = kim.post("/v1/groups", json={"name": "Elsewhere"}).json()
        child = kim.post(f"/v1/groups/{theirs['id']}/members", json={"display_name": "Noa"}).json()
        noa_id = next(m["user_id"] for m in child["members"] if m["placeholder"])
        saved = self.alex.put(
            "/v1/account/notifications", json={"digest_for": [noa_id, self.sam_id, self.emma_id, self.emma_id, 9999]}
        ).json()
        self.assertEqual(saved["settings"]["digest_for"], [self.emma_id])
        self.assertEqual([found["display_name"] for found in self.dependants(kim)], ["Noa"])
        too_many = self.alex.put("/v1/account/notifications", json={"digest_for": list(range(1, 22))})
        self.assertEqual(too_many.status_code, 422)

    def test_a_child_with_an_account_of_its_own_is_left_out_again(self):
        self.task("Zimmer aufräumen", assign_mode="person", assignee_id=self.emma_id)
        self.settings(self.alex, digest_for=[self.emma_id])
        link = self.alex.post(f"{self.base}/members/{self.emma_id}/invite").json()
        emma = self.env.client(None)
        self.assertEqual(accept(emma, link["url"], username="emma", password=PASSWORD).status_code, 200)
        state = self.alex.get("/v1/account/notifications").json()
        self.assertEqual((state["settings"]["digest_for"], state["dependants"]), ([], []))
        self.assertEqual(self.remind(utc(2026, 11, 24, 6, 0)), [])
        self.assertEqual(self.digests(self.alex_device), [])

    def test_a_child_who_is_away_and_a_parent_who_is_away(self):
        self.task("Zimmer aufräumen", assign_mode="person", assignee_id=self.emma_id)
        self.task("Tisch decken", rule={"freq": "day"}, assign_mode="rotation", rotation=[self.emma_id, self.sam_id])
        self.settings(self.alex, digest_for=[self.emma_id])
        # Emma is away: her own task rests, and her turn is Sam's for now
        away = self.alex.post(
            f"{self.base}/absences", json={"user_id": self.emma_id, "from_on": "2026-11-24", "to_on": "2026-11-24"}
        ).json()
        self.remind(utc(2026, 11, 24, 6, 0))
        self.assertEqual(self.digests(self.alex_device), [])
        self.assertEqual([m["body"] for m in self.digests(self.sam_device)], ["Tisch decken"])
        self.alex.delete(f"{self.base}/absences/{away['id']}")
        # The parent is away: left in peace, also about the child
        self.alex.post(
            f"{self.base}/absences", json={"user_id": self.alex_id, "from_on": "2026-11-25", "to_on": "2026-11-25"}
        )
        self.remind(utc(2026, 11, 25, 6, 0))
        self.assertEqual(self.digests(self.alex_device), [])
        self.remind(utc(2026, 11, 26, 6, 0))
        [message] = self.digests(self.alex_device)
        self.assertEqual(message["body"], "Emma: Tisch decken und Emma: Zimmer aufräumen · 2 überfällig")
