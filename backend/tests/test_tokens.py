"""Keys for other apps: read the owner's balance or enter an expense in one group, and nothing else."""

import re
import unittest
from datetime import timedelta

from fastapi.testclient import TestClient

from app.main import app
from app.models.api_token import ApiToken
from app.services.auth_service import utcnow
from app.services.token_service import TOKEN_ROUTES, token_rate_limiter
from tests.support import PASSWORD, GroupSetupMixin, code

EXPENSE = {"title": "Groceries", "date": "2026-11-24", "amount_cents": 1001, "currency": "EUR"}


def all_routes() -> set[tuple[str, str]]:
    paths = app.openapi()["paths"]
    return {(method.upper(), path) for path, operations in paths.items() for method in operations}


class TokenTest(GroupSetupMixin, unittest.TestCase):
    def setUp(self):
        super().setUp()
        token_rate_limiter.reset()
        # Another app: no cookies, no CSRF header, no Origin
        self.other_app = TestClient(app)

    def make(self, scope: str = "balance", client=None, **fields) -> dict:
        body = {"label": "Start page", "scopes": [scope], "group_id": self.gid if scope == "expenses" else None}
        response = (client or self.alex).post("/v1/account/tokens", json={**body, **fields})
        self.assertEqual(response.status_code, 201, response.text)
        return response.json()

    def call(self, token: dict | str, method: str, path: str, headers: dict | None = None, **kwargs):
        raw = token if isinstance(token, str) else token["token"]
        return self.other_app.request(
            method, path, headers={"Authorization": f"Bearer {raw}", **(headers or {})}, **kwargs
        )

    def test_the_key_is_shown_once_and_only_its_hash_is_kept(self):
        token = self.make("expenses")
        self.assertTrue(token["token"].startswith("ak_"))
        self.assertEqual((token["group_name"], token["scopes"]), ("Test group", ["expenses"]))
        listed = self.alex.get("/v1/account/tokens").json()
        self.assertEqual([item["id"] for item in listed], [token["id"]])
        self.assertNotIn("token", listed[0])
        with self.env.SessionLocal() as db:
            stored = db.get(ApiToken, token["id"])
            self.assertNotIn(token["token"], (stored.token_hash, stored.label, stored.scopes))

    def test_what_a_key_is_for(self):
        shown = self.call(self.make(), "GET", "/v1/key").json()
        self.assertEqual(
            shown,
            {
                "label": "Start page",
                "scope": "balance",
                "display_name": "Alex",
                "group_id": None,
                "group_name": None,
                "currency": None,
                "expires_at": None,
            },
        )
        shown = self.call(self.make("expenses"), "GET", "/v1/key").json()
        self.assertEqual(
            (shown["scope"], shown["group_id"], shown["group_name"], shown["currency"]),
            ("expenses", self.gid, "Test group", "EUR"),
        )

    def test_the_balance_over_all_groups(self):
        token = self.make()
        settled = [{"currency": "EUR", "owed_to_me_cents": 0, "i_owe_cents": 0}]
        response = self.call(token, "GET", "/v1/key/balance")
        self.assertEqual((response.status_code, response.json()), (200, {"totals": settled}))
        self.expense(payers={self.alex_id: 1000})
        response = self.call(token, "GET", "/v1/key/balance")
        self.assertEqual(response.json()["totals"], [{"currency": "EUR", "owed_to_me_cents": 500, "i_owe_cents": 0}])
        self.assertIsNotNone(self.alex.get("/v1/account/tokens").json()[0]["last_used_at"])

    def test_enter_an_expense_once(self):
        token = self.make("expenses", label="Budget")
        headers = {"Idempotency-Key": "budget-booking-1"}
        first = self.call(token, "POST", "/v1/key/expenses", headers, json=EXPENSE)
        self.assertEqual(first.status_code, 201, first.text)
        answer = first.json()
        entry = self.alex.get(f"{self.base}/entries/{answer['id']}").json()
        self.assertEqual(answer["path"], f"/g/{self.gid}/entries/{entry['id']}")
        self.assertEqual((answer["group_name"], answer["currency"], answer["total_cents"]), ("Test group", "EUR", 1001))
        shares = {row["user_id"]: row["total_cents"] for row in entry["shares"]}
        self.assertEqual(sum(shares.values()), 1001)
        self.assertEqual(answer["my_share_cents"], shares[self.alex_id])
        self.assertEqual([row["user_id"] for row in entry["payers"]], [self.alex_id])
        self.assertEqual((entry["source"], entry["created_by"]), ("Budget", self.alex_id))
        again = self.call(token, "POST", "/v1/key/expenses", headers, json=EXPENSE)
        self.assertEqual((again.status_code, again.json()), (200, answer))
        self.assertEqual(again.headers["Idempotent-Replayed"], "true")
        self.assertEqual(len(self.alex.get(f"{self.base}/entries").json()["items"]), 1)

    def test_an_expense_cannot_name_people_or_another_group(self):
        token = self.make("expenses")
        extra = {"payers": [{"user_id": self.sam_id, "amount_cents": 1001}], "group_id": 99, "source": "x"}
        response = self.call(token, "POST", "/v1/key/expenses", json={**EXPENSE, **extra})
        self.assertEqual(response.status_code, 201, response.text)
        entry = self.alex.get(f"{self.base}/entries/{response.json()['id']}").json()
        self.assertEqual([row["user_id"] for row in entry["payers"]], [self.alex_id])
        self.assertEqual(entry["source"], "Start page")

    def test_only_listed_routes_are_reachable_with_a_key(self):
        for scope in ("balance", "expenses"):
            token = self.make(scope)
            for method, path in sorted(all_routes()):
                if path == "/health" or (method, path) in TOKEN_ROUTES:
                    continue
                url = re.sub(r"\{[a-z_]+\}", str(self.gid), path)
                with self.subTest(scope=scope, method=method, path=path):
                    response = self.call(token, method, url, json={})
                    # Public ones (login, invitations, ...) do not look at the key at all
                    if response.status_code == 403:
                        self.assertIn(code(response), ("token_not_allowed", "csrf_rejected"))
                    else:
                        without_key = self.other_app.request(method, url, json={})
                        self.assertNotEqual(without_key.status_code, 401)

    def test_never_the_account_the_group_or_the_keys(self):
        token = self.make("expenses")
        for method, path in (
            ("GET", "/v1/auth/me"),
            ("DELETE", "/v1/account"),
            ("GET", "/v1/account/tokens"),
            ("POST", "/v1/account/tokens"),
            ("GET", "/v1/account/payout"),
            ("GET", "/v1/overview"),
            ("GET", self.base),
            ("GET", f"{self.base}/entries"),
            ("POST", f"{self.base}/expenses"),
            ("GET", f"{self.base}/balances"),
            ("GET", f"{self.base}/payout/{self.sam_id}"),
            ("GET", f"{self.base}/export.json"),
            ("GET", "/v1/admin/users"),
        ):
            response = self.call(token, method, path, json={})
            self.assertEqual((response.status_code, code(response)), (403, "token_not_allowed"), path)

    def test_each_key_does_only_what_it_is_for(self):
        response = self.call(self.make(), "POST", "/v1/key/expenses", json=EXPENSE)
        self.assertEqual((response.status_code, code(response)), (403, "token_missing_scope"))
        response = self.call(self.make("expenses"), "GET", "/v1/key/balance")
        self.assertEqual((response.status_code, code(response)), (403, "token_missing_scope"))

    def test_leaving_the_group_ends_the_key(self):
        token = self.make("expenses", client=self.sam)
        self.assertEqual(self.call(token, "GET", "/v1/key").status_code, 200)
        self.assertEqual(self.sam.post(f"{self.base}/leave").status_code, 204)
        self.assertEqual(self.call(token, "GET", "/v1/key").status_code, 404)
        self.assertEqual(self.call(token, "POST", "/v1/key/expenses", json=EXPENSE).status_code, 404)

    def test_revoked_expired_unknown_and_deleted_keys_are_refused(self):
        revoked = self.make()
        self.assertEqual(self.alex.delete(f"/v1/account/tokens/{revoked['id']}").status_code, 204)
        self.assertEqual(self.alex.delete(f"/v1/account/tokens/{revoked['id']}").status_code, 204)
        expired = self.make(expires_in_days=30)
        with self.env.SessionLocal() as db:
            db.get(ApiToken, expired["id"]).expires_at = utcnow() - timedelta(seconds=1)
            db.commit()
        for token in (revoked, expired, "ak_not-a-key"):
            response = self.call(token, "GET", "/v1/key/balance")
            self.assertEqual((response.status_code, code(response)), (401, "token_invalid"))
            self.assertEqual(response.headers["WWW-Authenticate"], "Bearer")
        sams = self.make(client=self.sam)
        self.sam.request("DELETE", "/v1/account", json={"password": PASSWORD})
        self.assertEqual(self.call(sams, "GET", "/v1/key/balance").status_code, 401)
        failed = [e["event"] for e in self.alex.get("/v1/admin/security-log?failures=true").json()["events"]]
        self.assertIn("auth.token_failed", failed)
        own = [e["event"] for e in self.alex.get("/v1/account/security-log").json()["events"]]
        self.assertIn("token.created", own)
        self.assertIn("token.revoked", own)

    def test_a_session_is_not_a_key(self):
        for method, template in sorted(TOKEN_ROUTES):
            # The addresses of a connection say so in their own words (tests/test_connect.py)
            if template.startswith("/v1/connect/"):
                continue
            path = template.replace("{group_id}", str(self.gid))
            response = self.alex.request(method, path, json=EXPENSE if method == "POST" else None)
            self.assertEqual((response.status_code, code(response)), (403, "key_only"), path)

    def test_the_session_wins_over_a_key_in_the_browser(self):
        token = self.make("expenses")
        # Sam is logged in; a key sent along does not turn Sam's browser into Alex's key
        response = self.sam.get("/v1/auth/me", headers={"Authorization": f"Bearer {token['token']}"})
        self.assertEqual(response.json()["username"], "sam")
        # And the browser rules for changes stay: without the CSRF header, a cookie request is refused
        browser = TestClient(app, cookies=self.sam.cookies)
        refused = browser.post("/v1/key/expenses", json=EXPENSE, headers={"Authorization": f"Bearer {token['token']}"})
        self.assertEqual(refused.status_code, 403)

    def test_too_many_wrong_keys_from_one_address(self):
        for _ in range(token_rate_limiter.ip_limit):
            self.call("ak_wrong", "GET", "/v1/key/balance")
        self.assertEqual(self.call("ak_wrong", "GET", "/v1/key/balance").status_code, 429)

    def test_limits_of_creating(self):
        for fields in (
            {"scopes": []},
            {"scopes": ["admin"]},
            # Only by connecting the overview
            {"scopes": ["groups"]},
            {"scopes": ["balance", "expenses"]},
            {"scopes": ["expenses"]},
            {"group_id": self.gid},
            {"expires_in_days": 7},
            {"label": ""},
        ):
            with self.subTest(fields=fields):
                body = {"label": "x", "group_id": None, "scopes": ["balance"], **fields}
                self.assertEqual(self.alex.post("/v1/account/tokens", json=body).status_code, 422)
        # Sam's group is not Alex's: no key for it
        foreign = self.sam.post("/v1/groups", json={"name": "Sam's group"}).json()
        body = {"label": "x", "group_id": foreign["id"], "scopes": ["expenses"]}
        self.assertEqual(self.alex.post("/v1/account/tokens", json=body).status_code, 404)
        self.assertEqual(self.alex.delete("/v1/account/tokens/9999").status_code, 404)
        # Someone else's key cannot be revoked
        sams = self.make(client=self.sam)
        self.assertEqual(self.alex.delete(f"/v1/account/tokens/{sams['id']}").status_code, 404)


if __name__ == "__main__":
    unittest.main()
