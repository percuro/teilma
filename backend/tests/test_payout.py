"""Payment details: stored encrypted, shown only to whoever owes that person, as GiroCode and PayPal link."""

import unittest
from unittest import mock

from app.models.payout import PayoutDetails
from app.services import bank
from tests.support import PASSWORD, GroupSetupMixin, code

# The examples of the Austrian and the German central bank
AT, DE = "AT611904300234573201", "DE89370400440532013000"


class PayoutTests(GroupSetupMixin, unittest.TestCase):
    def store(self, client=None, expect: int = 200, **fields) -> dict:
        body = {"iban": "at61 1904 3002 3457 3201", "holder": " Alex  Example ", "password": PASSWORD, **fields}
        response = (client or self.alex).put("/v1/account/payout", json=body)
        self.assertEqual(response.status_code, expect, response.text)
        return response.json()

    def pay_to(self, client=None, person: int | None = None):
        return (client or self.sam).get(f"{self.base}/payout/{person or self.alex_id}")

    def test_store_show_delete(self):
        self.assertIsNone(self.alex.get("/v1/account/payout").json()["iban"])
        self.store(paypal="https://www.paypal.me/AlexExample/")
        shown = self.alex.get("/v1/account/payout")
        self.assertEqual(shown.headers["Cache-Control"], "no-store")
        shown = shown.json()
        self.assertEqual(
            (shown["iban"], shown["holder"], shown["paypal"], shown["unreadable"]),
            (AT, "Alex Example", "AlexExample", False),
        )
        self.assertEqual(self.alex.delete("/v1/account/payout").status_code, 204)
        self.assertIsNone(self.alex.get("/v1/account/payout").json()["iban"])
        events = [row["event"] for row in self.alex.get("/v1/account/security-log").json()["events"]]
        self.assertEqual(events[:2], ["account.payout_removed", "account.payout_changed"])

    def test_not_readable_in_the_database(self):
        self.store()
        with self.env.SessionLocal() as db:
            row = db.get(PayoutDetails, self.alex_id)
            stored = " ".join(str(getattr(row, column.name)) for column in PayoutDetails.__table__.columns)
        self.assertNotIn("1904", stored)
        self.assertNotIn("Example", stored)
        # Another key (e.g. a backup restored without it): said, not guessed
        with mock.patch.dict("os.environ", {"SECRETS_KEY": "YW5vdGhlci1rZXktb2YtMzItYnl0ZXMtLWZlcm5ldCE="}):
            shown = self.alex.get("/v1/account/payout").json()
            self.assertEqual((shown["iban"], shown["unreadable"]), (None, True))
            self.expense({self.alex_id: 1000})
            self.assertEqual(self.pay_to().status_code, 404)

    def test_needs_the_password(self):
        wrong = self.alex.put("/v1/account/payout", json={"iban": AT, "holder": "Alex", "password": "wrong"})
        self.assertEqual(wrong.status_code, 403, wrong.text)
        self.assertIn(self.alex.put("/v1/account/payout", json={"iban": AT, "holder": "Alex"}).status_code, (403, 422))
        self.assertIsNone(self.alex.get("/v1/account/payout").json()["iban"])

    def test_refused(self):
        for expected, fields in (
            ("iban_invalid", {"iban": "AT611904300234573202"}),
            ("iban_invalid", {"iban": "AT61190430023457320"}),
            ("holder_missing", {"holder": " "}),
            ("paypal_invalid", {"paypal": "alex@example.org"}),
            ("paypal_invalid", {"paypal": "https://evil.example/alex"}),
        ):
            with self.subTest(fields=fields):
                self.assertEqual(self.store(expect=422, **fields)["detail"]["code"], expected)

    def test_only_whoever_should_pay_sees_it(self):
        self.store(paypal="alex")
        nothing = self.pay_to()
        self.assertEqual((nothing.status_code, code(nothing)), (404, "payout_not_found"))
        self.expense({self.alex_id: 1001})
        shown = self.pay_to()
        self.assertEqual(shown.headers["Cache-Control"], "no-store")
        shown = shown.json()
        owed = -self.balances()[self.sam_id]
        self.assertEqual((shown["amount_cents"], shown["iban"], shown["holder"]), (owed, AT, "Alex Example"))
        self.assertEqual(shown["reference"], "Test group")
        self.assertEqual(shown["paypal_url"], f"https://paypal.me/alex/5.{owed % 100:02d}EUR")
        self.assertTrue(self.show_flag(self.sam))
        # Not Alex themselves, not someone else in the group, and not after it is settled
        self.assertEqual(self.pay_to(self.alex).status_code, 404)
        self.env.create_user("dora")
        invite = self.alex.post(f"{self.base}/invites").json()["url"]
        dora = self.env.client("dora")
        self.assertEqual(dora.post("/v1/invites/accept", json={"token": invite.split("#", 1)[1]}).status_code, 200)
        self.assertEqual(self.pay_to(dora).status_code, 404)
        self.payment(self.sam_id, self.alex_id, owed)
        self.assertEqual(self.pay_to().status_code, 404)

    def show_flag(self, client) -> bool:
        return client.get(f"{self.base}/balances").json()["transfers"][0]["payout"]

    def test_nobody_else_learns_that_there_are_details(self):
        self.expense({self.alex_id: 1000})
        self.assertFalse(self.show_flag(self.sam))
        self.store()
        self.assertTrue(self.show_flag(self.sam))
        self.assertFalse(self.show_flag(self.alex))

    def test_never_in_the_export_of_the_group_but_in_ones_own(self):
        self.store()
        self.expense({self.alex_id: 1000})
        for path in ("/export.json", "/export.csv?lang=en", "/audit", "/balances", ""):
            self.assertNotIn("1904", self.sam.get(f"{self.base}{path}").text, path)
        self.assertIn(AT, self.alex.get("/v1/account/export.json").text)

    def test_gone_with_the_account(self):
        self.store(client=self.sam, holder="Sam")
        self.sam.request("DELETE", "/v1/account", json={"password": PASSWORD})
        with self.env.SessionLocal() as db:
            self.assertIsNone(db.get(PayoutDetails, self.sam_id))

    def test_no_girocode_for_other_currencies(self):
        self.store()
        self.assertEqual(self.alex.patch(self.base, json={"currency": "CHF"}).status_code, 200)
        self.expense({self.alex_id: 1000}, currency="CHF")
        shown = self.pay_to().json()
        self.assertEqual((shown["currency"], shown["iban"], shown["girocode"]), ("CHF", AT, None))


class BankTests(unittest.TestCase):
    def test_iban(self):
        self.assertEqual(bank.normalize_iban("AT61 1904 3002 3457 3201"), AT)
        self.assertEqual(bank.normalize_iban(" de89370400440532013000 "), DE)
        for wrong in ("", "AT", "AT62 1904 3002 3457 3201", "XX611904300234573201", DE[:-1], DE + "0", "AT61-1904"):
            self.assertIsNone(bank.normalize_iban(wrong), wrong)

    def test_paypal(self):
        for entered in ("alex", "@alex", "paypal.me/alex", "https://paypal.me/alex", "https://www.paypal.me/alex/"):
            self.assertEqual(bank.normalize_paypal(entered), "alex", entered)
        for wrong in ("", "a b", "alex/5EUR", "https://example.org/alex", "javascript:alert(1)", "alex?x=1"):
            self.assertIsNone(bank.normalize_paypal(wrong), wrong)
        self.assertEqual(bank.paypal_url("alex", 1205, "EUR", 2), "https://paypal.me/alex/12.05EUR")
        self.assertEqual(bank.paypal_url("alex", 1200, "EUR", 2), "https://paypal.me/alex/12EUR")
        self.assertEqual(bank.paypal_url("alex", 1200, "JPY", 0), "https://paypal.me/alex/1200JPY")
        self.assertEqual(bank.paypal_url("alex", 1205, "HUF", 2), "https://paypal.me/alex")
        self.assertEqual(bank.paypal_url("alex", 1205, "RSD", 2), "https://paypal.me/alex")

    def test_girocode_text(self):
        text = bank.girocode_text(AT, "Alex\nExample", 1205, "Flat\r\nEUR9999.00")
        self.assertEqual(
            text.split("\n"),
            ["BCD", "002", "1", "SCT", "", "Alex Example", AT, "EUR12.05", "", "", "Flat EUR9999.00"],
        )

    def test_girocode_limits(self):
        self.assertIsNone(bank.girocode(AT, "Alex", 0, "x"))
        self.assertIsNone(bank.girocode(AT, "Alex", bank.MAX_GIROCODE_CENTS + 1, "x"))
        # The longest and widest content still fits into version 13 (69 modules)
        wide = bank.girocode_text(AT, "🍺" * 70, bank.MAX_GIROCODE_CENTS, "ß" * 140)
        self.assertLessEqual(len(wide.encode()), bank.MAX_GIROCODE_BYTES)
        self.assertEqual(wide.split("\n")[6:8], [AT, "EUR999999999.99"])
        largest = bank.girocode("MT84MALT011000012345MTLCAST001S", "Ä" * 70, bank.MAX_GIROCODE_CENTS, "ß" * 140)
        self.assertLessEqual(largest["size"], 69)


if __name__ == "__main__":
    unittest.main()
