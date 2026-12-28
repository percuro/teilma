"""Connecting the household's overview: confirmed here, collected there, narrow all the way."""

import unittest
from unittest import mock
from urllib.parse import parse_qs, urlsplit

from fastapi.testclient import TestClient

from app.main import app
from app.models.api_token import ApiToken
from app.models.user import User
from app.services import connect_service
from app.services.connect_service import CODES_PER_ACCOUNT, challenge_of
from app.services.token_service import TOKENS_PER_ACCOUNT, token_rate_limiter
from tests.support import GroupSetupMixin

HOME = "https://home.example.org"
TODAY = "/v1/key/balance"
GROUPS = "/v1/key/groups"
STATE = "s" * 24
VERIFIER = "v" * 48


def code(response) -> str:
    return response.json()["detail"]["code"]


class ConnectTest(GroupSetupMixin, unittest.TestCase):
    def setUp(self):
        super().setUp()
        token_rate_limiter.reset()
        env = mock.patch.dict("os.environ", {"VORZIMMA_URL": HOME + "/"})
        env.start()
        self.addCleanup(env.stop)
        # The overview's server: no cookies, no CSRF header, no Origin
        self.server = TestClient(app)

    def ask(self, client=None, **fields):
        body = {
            "state": STATE,
            "code_challenge": challenge_of(VERIFIER),
            "scopes": ["balance", "groups"],
            **fields,
        }
        return (client or self.alex).post("/v1/connect", json=body)

    def code_of(self, **fields) -> str:
        response = self.ask(**fields)
        self.assertEqual(response.status_code, 200, response.text)
        return parse_qs(urlsplit(response.json()["redirect_to"]).fragment)["code"][0]

    def collect(self, one_time: str, verifier: str = VERIFIER):
        return self.server.post("/v1/connect/token", json={"code": one_time, "code_verifier": verifier})

    def connected(self, **fields) -> dict:
        response = self.collect(self.code_of(**fields))
        self.assertEqual(response.status_code, 201, response.text)
        return response.json()

    def call(self, token: str, method: str, path: str, **kwargs):
        return self.server.request(method, path, headers={"Authorization": f"Bearer {token}"}, **kwargs)

    def test_the_browser_goes_back_to_the_configured_address_only(self):
        response = self.ask(redirect_to="https://evil.example", redirect_uri="https://evil.example")
        address = urlsplit(response.json()["redirect_to"])
        self.assertEqual((address.scheme, address.netloc, address.path), ("https", "home.example.org", "/connected"))
        # In the fragment, which no server and no log sees
        self.assertEqual(address.query, "")
        self.assertEqual(parse_qs(address.fragment)["state"], [STATE])

    def test_the_code_becomes_a_key_that_works_and_is_listed(self):
        key = self.connected()
        self.assertEqual(set(key), {"token", "scopes", "account"})
        self.assertEqual((key["scopes"], key["account"]), (["balance", "groups"], "Alex"))
        self.assertEqual(self.call(key["token"], "GET", TODAY).status_code, 200)
        refused = self.call(key["token"], "GET", "/v1/overview")
        self.assertEqual((refused.status_code, code(refused)), (403, "token_not_allowed"))
        listed = self.alex.get("/v1/account/tokens").json()
        self.assertEqual([(item["label"], item["expires_at"]) for item in listed], [("home.example.org", None)])
        with self.env.SessionLocal() as db:
            self.assertEqual(db.query(ApiToken).one().scopes, "balance,groups")

    def test_it_sees_the_groups_with_their_people_and_balances(self):
        self.expense(payers={self.alex_id: 1000})
        key = self.connected()["token"]
        shown = self.call(key, "GET", GROUPS).json()
        [group] = shown["groups"]
        self.assertEqual((group["id"], group["name"], group["currency"]), (self.gid, "Test group", "EUR"))
        self.assertRegex(group["today"], r"^\d{4}-\d\d-\d\d$")
        self.assertEqual(
            group["people"],
            [
                {"user_id": self.alex_id, "display_name": "Alex", "me": True, "balance_cents": 500},
                {"user_id": self.sam_id, "display_name": "Sam", "me": False, "balance_cents": -500},
            ],
        )
        self.assertEqual([(row["display_name"], row["cents"]) for row in shown["people"]], [("Sam", 500)])

    def test_it_enters_an_expense_once_for_whom_it_says(self):
        key = self.connected()["token"]
        path = f"{GROUPS}/{self.gid}/expenses"
        today = self.call(key, "GET", GROUPS).json()["groups"][0]["today"]
        body = {"title": "Pizza", "date": today, "amount_cents": 2400, "currency": "EUR"}
        headers = {"Authorization": f"Bearer {key}", "Idempotency-Key": "from-the-overview-1"}
        first = self.server.post(path, json={**body, "payer_id": self.sam_id}, headers=headers)
        self.assertEqual(first.status_code, 201, first.text)
        again = self.server.post(path, json={**body, "payer_id": self.sam_id}, headers=headers)
        self.assertEqual((again.status_code, again.json()), (200, first.json()))
        entry = self.alex.get(f"{self.base}/entries/{first.json()['id']}").json()
        self.assertEqual([row["user_id"] for row in entry["payers"]], [self.sam_id])
        self.assertEqual(
            {row["user_id"]: row["total_cents"] for row in entry["shares"]}, {self.alex_id: 1200, self.sam_id: 1200}
        )
        self.assertEqual((entry["source"], entry["created_by"]), ("home.example.org", self.alex_id))
        # Only for one of them, paid by the owner of the key
        only = self.call(key, "POST", path, json={**body, "people": [self.sam_id]}).json()
        self.assertEqual((only["total_cents"], only["my_share_cents"]), (2400, 0))

    def test_only_own_groups_and_people_in_them(self):
        key = self.connected()["token"]
        foreign = self.sam.post("/v1/groups", json={"name": "Sam's group"}).json()
        body = {"title": "Pizza", "date": "2026-11-24", "amount_cents": 2400, "currency": "EUR"}
        for number in (foreign["id"], 0, 9999):
            response = self.call(key, "POST", f"{GROUPS}/{number}/expenses", json=body)
            self.assertEqual((response.status_code, code(response)), (404, "group_not_found"))
        path = f"{GROUPS}/{self.gid}/expenses"
        for wrong in ({"people": [9999]}, {"payer_id": 9999}, {"people": []}, {"people": [self.sam_id, self.sam_id]}):
            with self.subTest(wrong=wrong):
                self.assertEqual(self.call(key, "POST", path, json={**body, **wrong}).status_code, 422)
        self.assertNotIn(foreign["name"], self.call(key, "GET", GROUPS).text)
        self.assertEqual(self.alex.get(f"{self.base}/entries").json()["items"], [])

    def test_a_key_made_by_hand_does_not_see_the_groups(self):
        for body in ({"scopes": ["balance"], "group_id": None}, {"scopes": ["expenses"], "group_id": self.gid}):
            made = self.alex.post("/v1/account/tokens", json={"label": "Start page", **body}).json()
            response = self.call(made["token"], "GET", GROUPS)
            self.assertEqual((response.status_code, code(response)), (403, "token_missing_scope"))

    def test_a_code_works_once_and_only_with_its_secret(self):
        first = self.code_of()
        self.assertEqual(self.collect(first).status_code, 201)
        again = self.collect(first)
        self.assertEqual((again.status_code, code(again)), (400, "connect_code_invalid"))
        second = self.code_of()
        self.assertEqual(self.collect(second, "w" * 48).status_code, 400)
        # The wrong secret used it up
        self.assertEqual(self.collect(second).status_code, 400)

    def test_a_code_ends_after_two_minutes(self):
        one_time = self.code_of()
        with mock.patch.object(connect_service, "monotonic", return_value=connect_service.monotonic() + 121):
            self.assertEqual(self.collect(one_time).status_code, 400)

    def test_guessing_is_slowed_down(self):
        for _ in range(20):
            self.assertEqual(self.collect("x" * 43).status_code, 400)
        self.assertEqual(self.collect("x" * 43).status_code, 429)

    def test_only_so_many_codes_wait_for_a_person(self):
        codes = [self.code_of() for _ in range(CODES_PER_ACCOUNT + 1)]
        self.assertEqual(self.collect(codes[0]).status_code, 400)
        self.assertEqual(self.collect(codes[1]).status_code, 201)

    def test_confirming_needs_the_person_at_this_site(self):
        self.assertEqual(self.ask(self.env.client(None)).status_code, 401)
        foreign = self.alex.post("/v1/connect", json={}, headers={"Origin": "https://evil.example"})
        self.assertEqual((foreign.status_code, code(foreign)), (403, "csrf_rejected"))
        # A key cannot make itself another one
        token = self.connected()["token"]
        refused = self.call(token, "POST", "/v1/connect", json={})
        self.assertEqual((refused.status_code, code(refused)), (403, "token_not_allowed"))

    def test_what_is_unknown_here_is_left_out_and_nothing_else_can_be_asked_for(self):
        self.assertEqual(self.connected(scopes=["balance", "fly"])["scopes"], ["balance"])
        response = self.ask(scopes=["fly", "calendar", "any"])
        self.assertEqual((response.status_code, code(response)), (422, "connect_nothing_known"))

    def test_too_many_keys_are_said_before_the_way_back(self):
        for number in range(TOKENS_PER_ACCOUNT):
            body = {"label": f"Key {number}", "scopes": ["balance"]}
            self.assertEqual(self.alex.post("/v1/account/tokens", json=body).status_code, 201)
        response = self.ask()
        self.assertEqual((response.status_code, code(response)), (409, "token_limit_reached"))

    def test_an_account_that_was_deactivated_meanwhile_gets_no_key(self):
        one_time = self.code_of()
        with self.env.SessionLocal() as db:
            db.query(User).filter(User.username == "alex").update({"is_active": False})
            db.commit()
        self.assertEqual(self.collect(one_time).status_code, 400)

    def test_the_overview_can_end_the_connection(self):
        token = self.connected()["token"]
        self.assertEqual(self.call(token, "DELETE", "/v1/connect/token").status_code, 204)
        self.assertEqual(self.call(token, "GET", TODAY).status_code, 401)
        self.assertIsNotNone(self.alex.get("/v1/account/tokens").json()[0]["revoked_at"])
        # Not a way to end anything with a session
        self.assertEqual(self.alex.delete("/v1/connect/token").status_code, 404)

    def test_the_person_can_end_it_here(self):
        token = self.connected()["token"]
        key_id = self.alex.get("/v1/account/tokens").json()[0]["id"]
        self.assertEqual(self.alex.delete(f"/v1/account/tokens/{key_id}").status_code, 204)
        self.assertEqual(self.call(token, "GET", TODAY).status_code, 401)

    def test_a_withdrawn_key_keeps_nobody_out(self):
        # The overview goes on asking with it, from the one address the keys of all others come from too
        withdrawn, other = self.connected()["token"], self.connected()["token"]
        self.assertEqual(self.call(withdrawn, "DELETE", "/v1/connect/token").status_code, 204)
        for _ in range(token_rate_limiter.ip_limit + 5):
            self.assertEqual(self.call(withdrawn, "GET", TODAY).status_code, 401)
        self.assertEqual(self.call("ak_wrong", "GET", TODAY).status_code, 429)
        self.assertEqual(self.call(other, "GET", TODAY).status_code, 200)
        self.connected()

    def test_nothing_without_a_configured_overview(self):
        with mock.patch.dict("os.environ", {"VORZIMMA_URL": ""}):
            response = self.ask()
            self.assertEqual((response.status_code, code(response)), (404, "connect_off"))
            self.assertEqual(self.collect("x" * 43).status_code, 404)

    def test_a_scope_of_a_newer_version_does_not_break_the_list(self):
        self.connected()
        with self.env.SessionLocal() as db:
            db.query(ApiToken).update({"scopes": "balance,later"})
            db.commit()
        self.assertEqual(self.alex.get("/v1/account/tokens").json()[0]["scopes"], ["balance"])


if __name__ == "__main__":
    unittest.main()
