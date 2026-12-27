"""Recurring expenses: entered on their dates, once each, paused when they no longer fit."""

import unittest
from datetime import UTC, date, datetime
from unittest import mock

from sqlalchemy import select

from app.models.entry import Entry
from app.models.fx_rate import FxRate
from app.models.recurring import RecurringExpense
from app.services import recurring_service
from tests.support import GroupSetupMixin, code, without


class RecurringTests(GroupSetupMixin, unittest.TestCase):
    def body(self, starts_on: str = "2026-12-01", unit: str = "month", expense: dict | None = None, **fields) -> dict:
        expense = expense or without(self.expense_body({self.alex_id: 80000}, title="Rent", category="rent"), "date")
        return {"expense": expense, "unit": unit, "starts_on": starts_on, **fields}

    def create(self, *args, expect: int = 201, **fields) -> dict:
        response = self.alex.post(f"{self.base}/recurring", json=self.body(*args, **fields))
        self.assertEqual(response.status_code, expect, response.text)
        return response.json()

    def show(self, recurring: dict) -> dict:
        return self.alex.get(f"{self.base}/recurring/{recurring['id']}").json()

    def run_at(self, *when: int) -> list:
        with self.env.SessionLocal() as db:
            return recurring_service.run_due(db, datetime(*when, tzinfo=UTC))

    def dates(self) -> list[str]:
        return [entry["date"] for entry in self.alex.get(f"{self.base}/entries?limit=100").json()["items"]]

    def test_entered_on_its_date_and_only_once(self):
        self.alex.patch(self.base, json={"timezone": "Europe/Vienna"})
        recurring = self.create()
        self.assertEqual((recurring["next_on"], self.dates()), ("2026-12-01", []))
        # 23:30 in Vienna, the day before; then half past midnight
        self.run_at(2026, 11, 30, 22, 30)
        self.assertEqual(self.dates(), [])
        for _ in range(2):
            self.run_at(2026, 11, 30, 23, 30)
        self.assertEqual(self.dates(), ["2026-12-01"])
        entry = self.alex.get(f"{self.base}/entries").json()["items"][0]
        self.assertEqual(
            (entry["title"], entry["recurring_id"], entry["total_cents"]), ("Rent", recurring["id"], 80000)
        )
        self.assertEqual(self.show(recurring)["next_on"], "2027-01-01")
        self.assertTrue(self.history(entry=entry["id"])[0]["diff"]["recurring"])

    def test_a_crash_between_entry_and_next_date_repeats_nothing(self):
        recurring = self.create()
        self.run_at(2026, 12, 1, 12)
        with self.env.SessionLocal() as db:
            db.get(RecurringExpense, recurring["id"]).next_on = date(2026, 12, 1)
            db.commit()
        self.run_at(2026, 12, 1, 12)
        self.assertEqual(self.dates(), ["2026-12-01"])
        self.assertEqual(self.show(recurring)["next_on"], "2027-01-01")

    def test_dates_missed_while_the_app_was_off_are_entered(self):
        self.create("2026-11-30", unit="week")
        self.run_at(2026, 12, 15, 12)
        self.assertEqual(self.dates(), ["2026-12-14", "2026-12-07", "2026-11-30"])

    def test_starting_in_the_past_enters_right_away(self):
        self.create("2026-08-31", ends_on="2026-10-31")
        self.assertEqual(self.dates(), ["2026-10-31", "2026-09-30", "2026-08-31"])
        self.assertIsNone(self.alex.get(f"{self.base}/recurring").json()[0]["next_on"])
        self.assertEqual(self.balances()[self.alex_id], 3 * 40000)
        self.create("2025-01-01", expect=422)

    def test_what_cannot_be_entered_is_refused_right_away(self):
        expense = without(self.expense_body({self.alex_id: 100}, [self.alex_id, 999]), "date")
        response = self.alex.post(f"{self.base}/recurring", json=self.body(expense=expense))
        self.assertEqual((response.status_code, code(response)), (422, "not_a_member"))
        for fields in ({"unit": "day"}, {"every": 0}, {"ends_on": "2026-11-01"}):
            self.create(**fields, expect=422)
        self.assertEqual(self.alex.get(f"{self.base}/recurring").json(), [])

    def test_paused_when_someone_has_left(self):
        recurring = self.create()
        self.assertEqual(self.sam.post(f"{self.base}/leave").status_code, 204)
        self.run_at(2026, 12, 1, 12)
        self.assertEqual(self.dates(), [])
        paused = self.show(recurring)
        self.assertEqual(paused["pause_reason"], "person_left")
        resume = f"{self.base}/recurring/{recurring['id']}/resume"
        self.assertEqual(code(self.alex.post(resume, json={"catch_up": True})), "not_a_member")
        # Without Sam it goes on, with the date that was missed
        self.env.today = date(2026, 12, 3)
        self.assertEqual(self.show(recurring)["missed"], 1)
        expense = without(self.expense_body({self.alex_id: 80000}, [self.alex_id]), "date")
        body = {**self.body(expense=expense), "version": paused["version"]}
        changed = self.alex.put(f"{self.base}/recurring/{recurring['id']}", json=body)
        self.assertEqual(changed.status_code, 200, changed.text)
        self.assertEqual(self.dates(), [])
        resumed = self.alex.post(resume, json={"catch_up": True}).json()
        self.assertEqual((resumed["paused_at"], resumed["missed"], resumed["next_on"]), (None, 0, "2027-01-01"))
        self.assertEqual(self.dates(), ["2026-12-01"])

    def test_pause_by_hand_and_skip_what_passed(self):
        recurring = self.create()
        url = f"{self.base}/recurring/{recurring['id']}"
        self.assertEqual(self.alex.post(f"{url}/pause").json()["pause_reason"], "manual")
        self.run_at(2026, 12, 1, 12)
        self.env.today = date(2027, 1, 10)
        self.assertEqual(self.show(recurring)["missed"], 2)
        resumed = self.alex.post(f"{url}/resume", json={"catch_up": False}).json()
        self.assertEqual((resumed["next_on"], self.dates()), ("2027-02-01", []))
        actions = [row["action"] for row in self.history() if row["entity"] == "recurring"]
        self.assertEqual(actions, ["resume", "pause", "create"])

    def test_another_rhythm_does_not_enter_a_month_twice(self):
        recurring = self.create()
        self.run_at(2026, 12, 1, 12)
        self.env.today = date(2026, 12, 3)
        body = {**self.body("2026-12-02"), "version": self.show(recurring)["version"]}
        changed = self.alex.put(f"{self.base}/recurring/{recurring['id']}", json=body)
        self.assertEqual(changed.status_code, 200, changed.text)
        self.assertEqual((changed.json()["next_on"], self.dates()), ("2027-01-02", ["2026-12-01"]))
        stale = self.alex.put(f"{self.base}/recurring/{recurring['id']}", json=body)
        self.assertEqual((stale.status_code, code(stale)), (409, "changed_meanwhile"))

    def test_deleting_it_keeps_what_was_entered(self):
        recurring = self.create("2026-11-01")
        self.assertEqual(self.alex.delete(f"{self.base}/recurring/{recurring['id']}").status_code, 204)
        entry = self.alex.get(f"{self.base}/entries").json()["items"][0]
        self.assertEqual((entry["date"], entry["recurring_id"]), ("2026-11-01", None))
        self.run_at(2027, 1, 5, 12)
        self.assertEqual(self.dates(), ["2026-11-01"])

    def test_a_deleted_entry_is_not_entered_again(self):
        self.create("2026-11-24")
        entry = self.alex.get(f"{self.base}/entries").json()["items"][0]
        self.alex.delete(f"{self.base}/entries/{entry['id']}")
        self.run_at(2026, 11, 24, 12)
        self.assertEqual(self.dates(), [])

    def test_waits_for_a_rate_and_pauses_without_one(self):
        with self.env.SessionLocal() as db:
            db.add(FxRate(date=date(2026, 11, 24), currency="USD", per_euro="1.25"))
            db.commit()
        expense = without(self.expense_body({self.alex_id: 1000}, currency="USD"), "date")
        recurring = self.create(expense=expense)
        # The newest rate is too old by then, but one may still come
        with mock.patch.object(recurring_service.entry_service, "rate_for", return_value=None):
            self.run_at(2026, 12, 1, 12)
            self.assertEqual((self.dates(), self.show(recurring)["paused_at"]), ([], None))
            self.run_at(2026, 12, 20, 12)
        self.assertEqual(self.show(recurring)["pause_reason"], "no_rate")

    def test_one_broken_rule_does_not_stop_the_others(self):
        first = self.create()
        self.create()
        with self.env.SessionLocal() as db:
            db.get(RecurringExpense, first["id"]).template = "{}"
            db.commit()
        # Not even something nobody thought of
        original = recurring_service.enter_due

        def broken(ctx, recurring, today):
            if recurring.id == first["id"]:
                raise RuntimeError("boom")
            return original(ctx, recurring, today)

        with (
            mock.patch.object(recurring_service, "enter_due", broken),
            self.assertLogs("app.services.recurring_service", "ERROR"),
        ):
            self.run_at(2026, 12, 1, 12)
        self.assertEqual(self.dates(), ["2026-12-01"])

    def test_goes_on_after_whoever_set_it_up_has_left(self):
        response = self.sam.post(
            f"{self.base}/recurring",
            json=self.body(expense=without(self.expense_body({self.alex_id: 500}, [self.alex_id]), "date")),
        )
        self.assertEqual(response.status_code, 201, response.text)
        self.sam.post(f"{self.base}/leave")
        self.run_at(2026, 12, 1, 12)
        with self.env.SessionLocal() as db:
            self.assertEqual(db.scalars(select(Entry.created_by)).all(), [self.sam_id])


if __name__ == "__main__":
    unittest.main()
