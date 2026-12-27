"""Expenses and payments: entering, changing, deleting, bringing back, listing, and their history."""

import json
import unittest
from datetime import date
from unittest import mock

from fastapi.testclient import TestClient

from app.models.entry import Entry
from app.models.fx_rate import FxRate
from tests.support import GroupSetupMixin, code


class ExpenseTests(GroupSetupMixin, unittest.TestCase):
    def shares(self, entry: dict) -> dict[int, int]:
        return {row["user_id"]: row["total_cents"] for row in entry["shares"]}

    def refused(self, expected: str, payers=None, shares=None, **fields) -> dict:
        body = self.expense_body(payers or {self.alex_id: 1000}, shares, **fields)
        response = self.alex.post(f"{self.base}/expenses", json=body)
        self.assertEqual((response.status_code, code(response)), (422, expected), response.text)
        return response.json()["detail"]["params"]

    def test_divided_equally(self):
        entry = self.expense({self.alex_id: 1000}, title="  Groceries ", note=" ", category="groceries")
        self.assertEqual((entry["kind"], entry["title"], entry["note"]), ("expense", "Groceries", None))
        self.assertEqual((entry["category"], entry["total_cents"], entry["rate_source"]), ("groceries", 1000, "none"))
        self.assertEqual(self.shares(entry), {self.alex_id: 500, self.sam_id: 500})
        self.assertEqual((entry["version"], entry["created_by"], entry["source"]), (1, self.alex_id, None))
        self.assertEqual(self.balances(), {self.alex_id: 500, self.sam_id: -500})

    def test_the_other_ways_to_divide(self):
        people = {self.alex_id: 700, self.sam_id: 301}
        entry = self.expense({self.sam_id: 1001}, people, method="amounts")
        self.assertEqual(self.shares(entry), people)
        entry = self.expense({self.sam_id: 1000}, {self.alex_id: 2500, self.sam_id: 7500}, method="percent")
        self.assertEqual(self.shares(entry), {self.alex_id: 250, self.sam_id: 750})
        self.assertEqual([row["value"] for row in entry["shares"]], [2500, 7500])
        entry = self.expense({self.sam_id: 900}, {self.alex_id: 200, self.sam_id: 100}, method="shares")
        self.assertEqual(self.shares(entry), {self.alex_id: 600, self.sam_id: 300})

    def test_several_people_paid(self):
        emma = self.add_person()
        entry = self.expense({self.alex_id: 600, emma: 300}, [self.sam_id])
        self.assertEqual(
            {row["user_id"]: row["total_cents"] for row in entry["payers"]}, {self.alex_id: 600, emma: 300}
        )
        self.assertEqual(self.balances(), {self.alex_id: 600, self.sam_id: -900, emma: 300})

    def test_what_does_not_add_up_is_refused(self):
        amounts = {self.alex_id: 700, self.sam_id: 200}
        self.assertEqual(
            self.refused("split_amounts_sum", shares=amounts, method="amounts"), {"expected": 1000, "entered": 900}
        )
        self.refused("split_percent_sum", shares={self.alex_id: 5000, self.sam_id: 4999}, method="percent")
        self.refused("split_value_missing", method="shares")
        self.refused("split_value_unexpected", shares={self.alex_id: 1, self.sam_id: 1})
        self.refused("payers_sum", amount_cents=1001)
        self.assertEqual(self.alex.get(f"{self.base}/entries").json()["items"], [])

    def test_invalid_fields(self):
        for fields in (
            {"title": "  "},
            {"title": "x" * 121},
            {"amount_cents": 0},
            {"amount_cents": -5},
            {"amount_cents": 10.5},
            {"currency": "XXX"},
            {"category": "rockets"},
            {"payers": []},
            {"shares": []},
            {"shares": [{"user_id": self.alex_id}] * 2},
            {"rate": "1.1", "total_cents": 1100},
        ):
            with self.subTest(fields=fields):
                body = {**self.expense_body({self.alex_id: 1000}), **fields}
                self.assertEqual(self.alex.post(f"{self.base}/expenses", json=body).status_code, 422)

    def test_dates(self):
        self.expense({self.alex_id: 1000}, date="2026-11-25")
        self.refused("date_out_of_range", date="2026-11-26")
        self.refused("date_out_of_range", date="1999-12-31")

    def test_only_members_take_part(self):
        self.assertEqual(self.refused("not_a_member", shares=[self.alex_id, 999]), {"user_ids": [999]})
        self.refused("not_a_member", payers={999: 1000})
        # Emma left: not in anything new, but she stays in what she was in
        emma = self.add_person()
        entry = self.expense({self.alex_id: 300}, [self.alex_id, self.sam_id, emma])
        self.payment(emma, self.alex_id, 100)
        left = self.alex.patch(f"{self.base}/members/{emma}", json={"active": False})
        self.assertEqual(left.status_code, 200, left.text)
        self.refused("not_a_member", shares=[self.alex_id, emma])
        body = {**self.expense_body({self.alex_id: 600}, [self.alex_id, self.sam_id, emma]), "version": 1}
        changed = self.alex.put(f"{self.base}/expenses/{entry['id']}", json=body)
        self.assertEqual(changed.status_code, 200, changed.text)
        # ... and can settle what is open again since
        self.payment(emma, self.alex_id, 100)
        self.assertEqual(self.balances()[emma], 0)

    def test_change(self):
        entry = self.expense({self.alex_id: 1000})
        url = f"{self.base}/expenses/{entry['id']}"
        body = self.expense_body({self.sam_id: 2000}, [self.alex_id], title="Dinner", version=1)
        # Anyone in the group may change it
        changed = self.sam.put(url, json=body)
        self.assertEqual(changed.status_code, 200, changed.text)
        changed = changed.json()
        self.assertEqual((changed["title"], changed["version"], changed["created_by"]), ("Dinner", 2, self.alex_id))
        self.assertEqual(self.balances(), {self.alex_id: -2000, self.sam_id: 2000})
        # Whoever still has the old version is told, and changes nothing
        stale = self.alex.put(url, json={**body, "title": "Lunch"})
        self.assertEqual((stale.status_code, code(stale)), (409, "changed_meanwhile"))
        self.assertEqual(self.alex.get(f"{self.base}/entries/{entry['id']}").json()["title"], "Dinner")

    def test_a_change_without_a_difference_leaves_no_trace(self):
        entry = self.expense({self.alex_id: 1000})
        body = self.expense_body({self.alex_id: 1000}, version=1)
        same = self.alex.put(f"{self.base}/expenses/{entry['id']}", json=body)
        self.assertEqual((same.status_code, same.json()["version"]), (200, 1), same.text)
        self.assertEqual([row["action"] for row in self.history() if row["entity"] == "entry"], ["create"])

    def test_a_refused_change_changes_nothing(self):
        entry = self.expense({self.alex_id: 1000})
        body = self.expense_body({self.sam_id: 3000}, {self.alex_id: 1}, method="amounts", title="x", version=1)
        self.assertEqual(self.alex.put(f"{self.base}/expenses/{entry['id']}", json=body).status_code, 422)
        self.assertEqual(self.alex.get(f"{self.base}/entries/{entry['id']}").json(), entry)

    def test_an_expense_does_not_become_a_payment(self):
        entry = self.expense({self.alex_id: 1000})
        payment = self.payment(self.sam_id, self.alex_id, 500)
        body = {"date": "2026-11-24", "from_user_id": self.sam_id, "to_user_id": self.alex_id, "amount_cents": 1}
        wrong = self.alex.put(f"{self.base}/payments/{entry['id']}", json={**body, "version": 1})
        self.assertEqual((wrong.status_code, code(wrong)), (404, "entry_not_found"))
        body = self.expense_body({self.alex_id: 1000}, version=1)
        self.assertEqual(self.alex.put(f"{self.base}/expenses/{payment['id']}", json=body).status_code, 404)

    def test_delete_and_bring_back(self):
        entry = self.expense({self.alex_id: 1000})
        url = f"{self.base}/entries/{entry['id']}"
        gone = self.sam.delete(url)
        self.assertEqual(gone.status_code, 200, gone.text)
        self.assertEqual(gone.json()["deleted_by"], self.sam_id)
        self.assertEqual(self.balances(), {self.alex_id: 0, self.sam_id: 0})
        self.assertEqual(self.alex.get(f"{self.base}/entries").json()["items"], [])
        # It can still be looked at, not changed
        self.assertIsNotNone(self.alex.get(url).json()["deleted_at"])
        body = self.expense_body({self.alex_id: 1}, version=gone.json()["version"])
        refused = self.alex.put(f"{self.base}/expenses/{entry['id']}", json=body)
        self.assertEqual((refused.status_code, code(refused)), (409, "entry_deleted"))
        # Twice is as good as once
        self.assertEqual(self.sam.delete(url).status_code, 200)
        back = self.alex.post(f"{url}/restore")
        self.assertEqual((back.status_code, back.json()["deleted_at"]), (200, None))
        self.assertEqual(self.alex.post(f"{url}/restore").status_code, 200)
        self.assertEqual(self.balances(), {self.alex_id: 500, self.sam_id: -500})
        actions = [row["action"] for row in self.history() if row["entity"] == "entry"]
        self.assertEqual(actions, ["restore", "delete", "create"])

    def test_sent_twice_is_entered_once(self):
        body, headers = self.expense_body({self.alex_id: 1000}), {"Idempotency-Key": "draft-0001"}
        first = self.alex.post(f"{self.base}/expenses", json=body, headers=headers)
        again = self.alex.post(f"{self.base}/expenses", json=body, headers=headers)
        self.assertEqual((first.status_code, again.status_code), (201, 200))
        self.assertEqual(again.headers["Idempotent-Replayed"], "true")
        self.assertEqual(first.json(), again.json())
        payment = {"date": "2026-11-24", "from_user_id": self.sam_id, "to_user_id": self.alex_id, "amount_cents": 500}
        for expected in (201, 200):
            response = self.alex.post(f"{self.base}/payments", json=payment, headers={"Idempotency-Key": "draft-0002"})
            self.assertEqual(response.status_code, expected, response.text)
        self.assertEqual(len(self.alex.get(f"{self.base}/entries").json()["items"]), 2)

    def test_two_changes_at_the_same_moment(self):
        """The second one loses, also when both read the entry before either wrote it."""
        entry = self.expense({self.alex_id: 1000})
        url, body = f"{self.base}/expenses/{entry['id']}", self.expense_body({self.alex_id: 2000}, version=1)
        from app.services import entry_service

        original = entry_service.fill_expense

        def meanwhile(ctx, row, *args):
            original(ctx, row, *args)
            with self.env.engine.connect() as other:
                other.execute(Entry.__table__.update().where(Entry.id == row.id).values(version=7))
                other.commit()

        # The test database has a single connection: the other change is made on it just before ours
        # is written, which is what counts
        with mock.patch.object(entry_service, "fill_expense", meanwhile):
            response = self.alex.put(url, json=body)
        self.assertEqual((response.status_code, code(response)), (409, "changed_meanwhile"))


class PaymentTests(GroupSetupMixin, unittest.TestCase):
    def test_settle_up(self):
        self.expense({self.alex_id: 1000})
        payment = self.payment(self.sam_id, self.alex_id, 500, client=self.sam, note="cash")
        self.assertEqual((payment["kind"], payment["title"], payment["currency"]), ("payment", "", "EUR"))
        self.assertEqual(self.balances(), {self.alex_id: 0, self.sam_id: 0})
        body = {"date": "2026-11-24", "from_user_id": self.sam_id, "to_user_id": self.alex_id, "amount_cents": 400}
        changed = self.alex.put(f"{self.base}/payments/{payment['id']}", json={**body, "version": 1})
        self.assertEqual(changed.status_code, 200, changed.text)
        self.assertEqual(self.balances(), {self.alex_id: 100, self.sam_id: -100})
        # The direction can be turned round
        body = {**body, "from_user_id": self.alex_id, "to_user_id": self.sam_id, "version": 2}
        self.assertEqual(self.alex.put(f"{self.base}/payments/{payment['id']}", json=body).status_code, 200)
        self.assertEqual(self.balances(), {self.alex_id: 900, self.sam_id: -900})

    def test_refused(self):
        self.payment(self.alex_id, self.alex_id, 100, expect=422)
        self.payment(self.alex_id, 999, 100, expect=422)
        self.payment(self.alex_id, self.sam_id, 0, expect=422)
        self.payment(self.alex_id, self.sam_id, 100, date="2026-12-24", expect=422)


class ListTests(GroupSetupMixin, unittest.TestCase):
    def titles(self, client=None, **params) -> list[str]:
        return [e["title"] for e in (client or self.alex).get(f"{self.base}/entries", params=params).json()["items"]]

    def test_newest_first_in_pages(self):
        for title, day in (("a", "10-01"), ("b", "11-05"), ("c", "11-05"), ("d", "10-15"), ("e", "11-20")):
            self.expense({self.alex_id: 100}, title=title, date=f"2026-{day}")
        self.assertEqual(self.titles(), ["e", "c", "b", "d", "a"])
        seen, cursor = [], None
        while True:
            params = {"limit": 2, **({"before": cursor} if cursor else {})}
            page = self.alex.get(f"{self.base}/entries", params=params).json()
            seen.append([entry["title"] for entry in page["items"]])
            if (cursor := page["next"]) is None:
                break
        self.assertEqual(seen, [["e", "c"], ["b", "d"], ["a"]])
        self.assertEqual(self.alex.get(f"{self.base}/entries", params={"before": "nonsense"}).status_code, 422)

    def test_filters(self):
        self.expense({self.alex_id: 100}, title="Bäckerei", category="groceries", note="100 % rye")
        self.expense({self.alex_id: 100}, [self.alex_id], title="Cinema", category="leisure")
        self.payment(self.sam_id, self.alex_id, 50, note="rye")
        self.assertEqual(self.titles(q="cine"), ["Cinema"])
        self.assertEqual(self.titles(q="rye"), ["", "Bäckerei"])
        self.assertEqual(self.titles(q="100 %"), ["Bäckerei"])
        self.assertEqual(self.titles(q="_"), [])
        self.assertEqual(self.titles(category="leisure"), ["Cinema"])
        self.assertEqual(self.titles(person=self.sam_id), ["", "Bäckerei"])

    def test_months_count_the_whole_month_without_payments(self):
        self.expense({self.alex_id: 1000}, date="2026-11-01")
        self.expense({self.alex_id: 500}, [self.sam_id], date="2026-11-20")
        self.expense({self.sam_id: 300}, date="2026-10-20")
        self.payment(self.sam_id, self.alex_id, 500)
        page = self.alex.get(f"{self.base}/entries", params={"limit": 2}).json()
        self.assertEqual(page["months"], [{"month": "2026-11", "total_cents": 1500, "my_share_cents": 500}])
        months = self.sam.get(f"{self.base}/entries").json()["months"]
        self.assertEqual([m["my_share_cents"] for m in months], [1000, 150])


class CurrencyTests(GroupSetupMixin, unittest.TestCase):
    def setUp(self):
        super().setUp()
        self.store("2026-11-23", USD="1.25", JPY="160")

    def store(self, day: str, **rates: str):
        with self.env.SessionLocal() as db:
            for currency, per_euro in rates.items():
                db.merge(FxRate(date=date.fromisoformat(day), currency=currency, per_euro=per_euro))
            db.commit()

    def test_reference_rate_of_the_day(self):
        entry = self.expense({self.alex_id: 1000}, currency="USD")
        self.assertEqual((entry["amount_cents"], entry["total_cents"]), (1000, 800))
        self.assertEqual((entry["rate_source"], entry["rate"], entry["rate_date"]), ("ecb", "0.8", "2026-11-23"))
        self.assertEqual(self.balances(), {self.alex_id: 400, self.sam_id: -400})
        # Yen have no hundredths
        self.assertEqual(self.expense({self.alex_id: 1600}, currency="JPY")["total_cents"], 1000)

    def test_the_rate_stays_when_something_else_changes(self):
        entry = self.expense({self.alex_id: 1000}, currency="USD")
        self.store("2026-11-24", USD="1.6")
        body = self.expense_body({self.alex_id: 1000}, currency="USD", title="Other", version=1)
        changed = self.alex.put(f"{self.base}/expenses/{entry['id']}", json=body).json()
        self.assertEqual((changed["total_cents"], changed["rate_date"]), (800, "2026-11-23"))
        # Another day: the rate of that day
        self.store("2026-11-20", USD="2")
        changed = self.alex.put(
            f"{self.base}/expenses/{entry['id']}", json={**body, "date": "2026-11-20", "version": 2}
        ).json()
        self.assertEqual((changed["total_cents"], changed["rate"]), (500, "0.5"))

    def test_own_rate_or_total(self):
        entry = self.expense({self.alex_id: 1000}, currency="USD", rate="0.9")
        self.assertEqual((entry["total_cents"], entry["rate_source"], entry["rate_date"]), (900, "manual", None))
        entry = self.expense({self.alex_id: 1000}, currency="USD", total_cents=873)
        self.assertEqual((entry["total_cents"], entry["rate_source"], entry["rate"]), (873, "total", "0.873"))
        for rate in ("0", "-1", "abc", "1e400", "NaN"):
            self.assertEqual(
                self.alex.post(
                    f"{self.base}/expenses", json=self.expense_body({self.alex_id: 1000}, currency="USD", rate=rate)
                ).status_code,
                422,
                rate,
            )

    def test_no_reference_rate(self):
        body = self.expense_body({self.alex_id: 1000}, currency="RSD")
        response = self.alex.post(f"{self.base}/expenses", json=body)
        self.assertEqual((response.status_code, code(response)), (422, "rate_unknown"))
        self.expense({self.alex_id: 1000}, currency="RSD", rate="0.0085")
        response = self.alex.post(f"{self.base}/expenses", json={**body, "amount_cents": 1, "rate": "0.001"})
        self.assertEqual(response.status_code, 422)

    def test_show_the_rate_before_entering(self):
        def ask(currency, day="2026-11-24"):
            return self.alex.get(f"{self.base}/rate", params={"currency": currency, "date": day})

        self.assertEqual(ask("USD").json(), {"currency": "USD", "rate": "0.8", "rate_date": "2026-11-23"})
        self.assertEqual(ask("RSD").json(), {"currency": "RSD", "rate": None, "rate_date": None})
        self.assertEqual(code(ask("EUR")), "rate_not_needed")

    def test_percentages_and_payers_in_another_currency_add_up(self):
        emma = self.add_person()
        entry = self.expense(
            {self.alex_id: 333, self.sam_id: 334, emma: 334},
            {self.alex_id: 3333, self.sam_id: 3333, emma: 3334},
            method="percent",
            currency="USD",
        )
        self.assertEqual(sum(row["total_cents"] for row in entry["payers"]), entry["total_cents"])
        self.assertEqual(sum(row["total_cents"] for row in entry["shares"]), entry["total_cents"])
        self.balances()


class HistoryTests(GroupSetupMixin, unittest.TestCase):
    def test_what_changed_and_by_whom(self):
        entry = self.expense({self.alex_id: 1000})
        body = self.expense_body({self.alex_id: 1200}, title="Dinner", version=1)
        self.sam.put(f"{self.base}/expenses/{entry['id']}", json=body)
        change, creation = self.history(entry=entry["id"])
        self.assertEqual((change["action"], change["user_id"]), ("update", self.sam_id))
        self.assertEqual(change["diff"]["before"]["title"], "Groceries")
        self.assertEqual(change["diff"]["after"]["title"], "Dinner")
        self.assertEqual(change["diff"]["after"]["shares"], {str(self.alex_id): 600, str(self.sam_id): 600})
        self.assertNotIn("category", change["diff"]["after"])
        self.assertEqual((creation["action"], creation["user_id"]), ("create", self.alex_id))
        self.assertEqual(creation["diff"]["after"]["payers"], {str(self.alex_id): 1000})

    def test_what_can_be_brought_back(self):
        entry = self.expense({self.alex_id: 1000})
        url = f"{self.base}/entries/{entry['id']}"
        restorable = lambda: [(row["action"], row["restorable"]) for row in self.history(entry=entry["id"])]  # noqa: E731
        self.alex.delete(url)
        self.assertEqual(restorable(), [("delete", True), ("create", False)])
        self.alex.post(f"{url}/restore")
        self.assertEqual(restorable(), [("restore", False), ("delete", False), ("create", False)])
        self.alex.delete(url)
        self.assertEqual([flag for _, flag in restorable()], [True, False, False, False])

    def test_pages(self):
        for number in range(55):
            self.expense({self.alex_id: 100}, title=str(number))
        first = self.alex.get(f"{self.base}/audit").json()
        self.assertEqual(len(first["items"]), 50)
        rest = self.alex.get(f"{self.base}/audit", params={"before": first["next"]}).json()
        self.assertIsNone(rest["next"])
        ids = [row["id"] for row in first["items"] + rest["items"]]
        self.assertEqual(ids, sorted(set(ids), reverse=True))

    def test_an_entry_of_another_group_has_no_history_here(self):
        entry = self.expense({self.alex_id: 1000})
        other = self.alex.post("/v1/groups", json={"name": "Other"}).json()["id"]
        self.assertEqual(self.alex.get(f"/v1/groups/{other}/audit?entry={entry['id']}").json()["items"], [])


class ExportTests(GroupSetupMixin, unittest.TestCase):
    def setUp(self):
        super().setUp()
        self.expense({self.alex_id: 1001}, title="=1+1", category="eating_out", note="with; semicolon")
        self.payment(self.sam_id, self.alex_id, 200)
        gone = self.expense({self.alex_id: 9999}, title="gone")
        self.alex.delete(f"{self.base}/entries/{gone['id']}")

    def table(self, lang: str) -> list[list[str]]:
        import csv

        response = self.alex.get(f"{self.base}/export.csv", params={"lang": lang})
        self.assertEqual(response.status_code, 200, response.text)
        self.assertIn("attachment", response.headers["content-disposition"])
        text = response.content.decode("utf-8-sig")
        return list(csv.reader(text.splitlines(), delimiter=";" if lang == "de" else ","))

    def test_table_adds_up_to_the_balances(self):
        head, *rows = self.table("en")
        self.assertEqual(head[-2:], ["Alex", "Sam"])
        self.assertEqual([row[2] for row in rows], ["'=1+1", ""])
        self.assertEqual([row[1] for row in rows], ["Expense", "Payment"])
        for column, person in ((-2, self.alex_id), (-1, self.sam_id)):
            total = sum(round(float(row[column]) * 100) for row in rows)
            self.assertEqual(total, self.balances()[person])

    def test_german_table(self):
        head, first, second = self.table("de")
        self.assertEqual((head[0], first[3], first[4], first[9]), ("Datum", "Essen gehen", "10,01", "with; semicolon"))
        self.assertEqual(second[-2:], ["-2,00", "2,00"])
        self.assertEqual(self.alex.get(f"{self.base}/export.csv?lang=fr").status_code, 422)

    def test_everything_as_json(self):
        response = self.sam.get(f"{self.base}/export.json")
        data = json.loads(response.text)
        self.assertEqual((data["format"], data["group"]["currency"]), ("group-export/1", "EUR"))
        self.assertEqual([member["name"] for member in data["members"]], ["Alex", "Sam"])
        self.assertEqual([entry["title"] for entry in data["entries"]], ["=1+1", "", "gone"])
        self.assertIsNotNone(data["entries"][2]["deleted_at"])


class OutsideTests(GroupSetupMixin, unittest.TestCase):
    def test_nothing_without_a_login(self):
        from app.main import app

        stranger = TestClient(app)
        for path in ("/entries", "/balances", "/recurring", "/audit", "/export.csv?lang=de"):
            self.assertEqual(stranger.get(f"{self.base}{path}").status_code, 401, path)


if __name__ == "__main__":
    unittest.main()
