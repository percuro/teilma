"""Taking over what a group kept in Splitwise: all of it or nothing, into an empty group only."""

import unittest
from unittest import mock

from app.models.entry import Entry
from app.models.user import User
from tests.support import GroupSetupMixin, code


class ImportTests(GroupSetupMixin, unittest.TestCase):
    def body(self, *entries, **fields) -> dict:
        return {
            "source": "Splitwise",
            "currency": "USD",
            "people": [{"user_id": self.alex_id}, {"user_id": self.sam_id}, {"name": "Emma"}],
            "entries": list(entries) or [self.dinner()],
            **fields,
        }

    @staticmethod
    def dinner(**fields) -> dict:
        return {
            "kind": "expense",
            "date": "2025-03-01",
            "title": "Dinner",
            "category": "eating_out",
            "payers": [[0, 3000]],
            "shares": [[0, 1000], [1, 1500], [2, 500]],
            **fields,
        }

    @staticmethod
    def paid(**fields) -> dict:
        return {"kind": "payment", "date": "2025-03-05", "payers": [[1, 700]], "shares": [[0, 700]], **fields}

    def send(self, body: dict, client=None):
        return (client or self.alex).post(f"{self.base}/import", json=body)

    def assertRefused(self, response, status: int, expected: str | None = None):
        self.assertEqual(response.status_code, status, response.text)
        if expected:
            self.assertEqual(code(response), expected)
        with self.env.SessionLocal() as db:
            self.assertEqual(db.query(Entry).count(), 0)
            self.assertEqual(db.query(User).filter(User.placeholder.is_(True)).count(), 0)
        self.assertEqual(self.alex.get(self.base).json()["currency"], "EUR")

    def test_takes_over_everything(self):
        response = self.send(self.body(self.dinner(), self.paid()))
        self.assertEqual((response.status_code, response.json()), (201, {"entries": 2, "people": 1}), response.text)
        group = self.alex.get(self.base).json()
        self.assertEqual(group["currency"], "USD")
        emma = next(m["user_id"] for m in group["members"] if m["placeholder"])
        self.assertEqual(self.balances(), {self.alex_id: 1300, self.sam_id: -800, emma: -500})
        entries = self.alex.get(f"{self.base}/entries").json()["items"]
        self.assertEqual(
            [(e["kind"], e["source"], e["method"]) for e in entries][1], ("expense", "Splitwise", "amounts")
        )
        self.assertEqual(entries[0]["kind"], "payment")
        # One line in the history for all of it
        newest = self.history()[0]
        self.assertEqual((newest["entity"], newest["action"]), ("group", "import"))
        self.assertEqual((newest["diff"]["entries"], newest["diff"]["people"]), (2, 1))

    def test_equal_shares_become_equally(self):
        shares = [[0, 1000], [1, 1000], [2, 1000]]
        self.assertEqual(self.send(self.body(self.dinner(shares=shares))).status_code, 201)
        self.assertEqual(self.alex.get(f"{self.base}/entries").json()["items"][0]["method"], "equal")

    def test_only_into_an_empty_group(self):
        self.assertEqual(self.send(self.body()).status_code, 201)
        response = self.send(self.body())
        self.assertEqual((response.status_code, code(response)), (409, "group_has_entries"))
        self.assertEqual(len(self.alex.get(f"{self.base}/entries").json()["items"]), 1)

    def test_only_admins(self):
        self.assertRefused(self.send(self.body(), self.sam), 403, "admin_only")

    def test_all_or_nothing(self):
        # The second entry is in the future
        self.assertRefused(self.send(self.body(self.dinner(), self.dinner(date="2027-01-01"))), 422)
        self.assertRefused(self.send(self.body(people=[{"user_id": 999}, {"name": "B"}, {"name": "C"}])), 422)
        with mock.patch.dict("os.environ", {"MAX_MEMBERS_PER_GROUP": "2"}):
            self.assertRefused(self.send(self.body()), 409, "limit_reached")

    def test_what_does_not_add_up(self):
        bad = {
            "sum": self.dinner(payers=[[0, 2999]]),
            "twice": self.dinner(shares=[[0, 1500], [0, 1500]]),
            "nobody": self.dinner(shares=[[0, 1000], [7, 2000]]),
            "no title": self.dinner(title=None),
            "to oneself": self.paid(shares=[[1, 700]]),
            "to two": self.paid(shares=[[0, 350], [2, 350]]),
            "nothing": self.dinner(payers=[[0, 0]], shares=[[0, 0]]),
        }
        for name, entry in bad.items():
            with self.subTest(name):
                self.assertRefused(self.send(self.body(entry)), 422)
        for name, people in {
            "both": [{"user_id": self.alex_id, "name": "Alex"}, {"name": "B"}, {"name": "C"}],
            "member twice": [{"user_id": self.alex_id}, {"user_id": self.alex_id}, {"name": "C"}],
        }.items():
            with self.subTest(name):
                self.assertRefused(self.send(self.body(people=people)), 422)

    def test_nobody_is_notified(self):
        with mock.patch("app.services.notification_service.webpush", create=True) as push:
            self.assertEqual(self.send(self.body()).status_code, 201)
        push.assert_not_called()

    def test_a_large_file(self):
        entries = [self.dinner(title=f"Dinner {number}") for number in range(2000)]
        response = self.send(self.body(*entries))
        self.assertEqual(response.status_code, 201, response.text[:300])
        self.assertEqual(response.json()["entries"], 2000)


if __name__ == "__main__":
    unittest.main()
