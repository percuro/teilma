"""Connecting the household's overview: confirmed here, collected there, narrow all the way."""

import unittest
from datetime import UTC, datetime, timedelta
from unittest import mock
from urllib.parse import parse_qs, urlsplit

from fastapi.testclient import TestClient

from app.main import app
from app.models.api_token import ApiToken
from app.models.group import Invite, Membership
from app.models.security_event import SecurityEvent
from app.models.user import User
from app.services import connect_service
from app.services.auth_service import utcnow
from app.services.connect_service import CODES_PER_ACCOUNT, INVITATIONS_PER_DAY, challenge_of
from app.services.token_service import TOKENS_PER_ACCOUNT, token_rate_limiter
from tests.support import PASSWORD, GroupSetupMixin

HOME = "https://home.example.org"
TODAY = "/v1/key/balance"
GROUPS = "/v1/key/groups"
STATE = "s" * 24
VERIFIER = "v" * 48


def code(response) -> str:
    return response.json()["detail"]["code"]


def parse(moment: str) -> datetime:
    """As utcnow() counts: UTC without saying so"""
    parsed = datetime.fromisoformat(moment)
    return parsed.astimezone(UTC).replace(tzinfo=None) if parsed.tzinfo else parsed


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

    def test_without_people_it_divides_as_the_group_usually_does(self):
        key = self.connected()["token"]
        by_hand = self.alex.post(
            "/v1/account/tokens", json={"label": "Script", "scopes": ["expenses"], "group_id": self.gid}
        ).json()["token"]
        body = {"title": "Pizza", "date": "2026-11-24", "amount_cents": 1000, "currency": "EUR"}
        path = f"{GROUPS}/{self.gid}/expenses"

        def usual() -> bool:
            return self.call(key, "GET", GROUPS).json()["groups"][0]["usual_split"]

        self.assertFalse(usual())
        shares = [{"user_id": self.alex_id, "value": 7000}, {"user_id": self.sam_id, "value": 3000}]
        self.assertEqual(
            self.alex.patch(self.base, json={"default_split": {"method": "percent", "shares": shares}}).status_code, 200
        )
        self.assertTrue(usual())
        for made in (
            self.call(key, "POST", path, json=body),
            self.call(by_hand, "POST", "/v1/key/expenses", json=body),
        ):
            self.assertEqual((made.status_code, made.json()["my_share_cents"]), (201, 700), made.text)
        # Whoever says for whom, means equally
        named = self.call(key, "POST", path, json={**body, "people": [self.alex_id, self.sam_id]}).json()
        self.assertEqual(named["my_share_cents"], 500)
        # Somebody who usually has no part in it is not in the expense at all
        shares = [{"user_id": self.alex_id, "value": 0}, {"user_id": self.sam_id, "value": 100}]
        self.alex.patch(self.base, json={"default_split": {"method": "shares", "shares": shares}})
        made = self.call(key, "POST", path, json=body).json()
        entry = self.alex.get(f"{self.base}/entries/{made['id']}").json()
        self.assertEqual([(row["user_id"], row["total_cents"]) for row in entry["shares"]], [(self.sam_id, 1000)])
        # With somebody new nobody said what holds: equally
        self.alex.post(f"{self.base}/members", json={"display_name": "Lea"})
        self.assertFalse(usual())
        self.assertEqual(self.call(key, "POST", path, json={**body, "amount_cents": 900}).json()["my_share_cents"], 300)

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

    # --- Inviting on behalf of the overview -----------------------------------

    def inviting(self, **fields) -> dict:
        return self.connected(**{"scopes": ["balance", "invite"], "group_id": self.gid, **fields})

    def invite(self, token: str, instead_of: str | None = None):
        body = {} if instead_of is None else {"json": {"instead_of": instead_of}}
        return self.call(token, "POST", "/v1/connect/invitations", **body)

    def test_it_lets_somebody_into_the_group_that_was_chosen(self):
        key = self.inviting()
        self.assertEqual((set(key), key["scopes"]), ({"token", "scopes", "account"}, ["balance", "invite"]))
        # Said in the profile, next to the key; the key itself is still for all groups
        [listed] = self.alex.get("/v1/account/tokens").json()
        self.assertEqual((listed["group_id"], listed["invite_group_name"]), (None, "Test group"))
        made = self.invite(key["token"])
        self.assertEqual(made.status_code, 201, made.text)
        self.assertEqual(set(made.json()), {"token", "expires_at"})
        left = parse(made.json()["expires_at"]) - utcnow()
        self.assertTrue(timedelta(minutes=29) < left <= timedelta(minutes=30), left)
        body = {"token": made.json()["token"], "username": "mia", "display_name": "Mia", "password": PASSWORD}
        mia = self.env.client(None)
        joined = mia.post("/v1/invites/accept", json=body)
        self.assertEqual((joined.status_code, joined.json()["group_id"]), (200, self.gid), joined.text)
        me = mia.get("/v1/auth/me").json()
        self.assertEqual((me["role"], [g["role"] for g in me["groups"]]), ("user", ["member"]))
        # For one person
        again = self.env.client(None).post("/v1/invites/accept", json={**body, "username": "ben"})
        self.assertEqual(again.status_code, 404)
        # …who connects with the ordinary confirmation, and does not get to invite in turn
        connected = self.ask(mia, scopes=["balance", "groups", "invite"], group_id=self.gid)
        one_time = parse_qs(urlsplit(connected.json()["redirect_to"]).fragment)["code"][0]
        self.assertEqual(self.collect(one_time).json()["scopes"], ["balance", "groups"])
        with self.env.SessionLocal() as db:
            events = [event for (event,) in db.query(SecurityEvent.event)]
        self.assertEqual(events.count("token.invited"), 1)

    def test_only_somebody_who_may_invite_can_allow_it(self):
        for group_id in (self.gid, None):
            self.assertEqual(self.ask(self.sam, scopes=["invite"], group_id=group_id).status_code, 422)
        # Not into somebody else's group either, and nobody learns whether there is one
        foreign = self.sam.post("/v1/groups", json={"name": "Sam's group"}).json()["id"]
        for group_id in (foreign, 9999):
            self.assertEqual(self.ask(scopes=["invite"], group_id=group_id).status_code, 422)
        # A group's admin may, without being one of the instance
        body = {"scopes": ["invite"], "group_id": foreign}
        self.assertEqual(self.ask(self.sam, **body).status_code, 200)

    def test_only_to_an_account_without_a_group(self):
        token = self.inviting(group_id=None)["token"]
        made = self.invite(token).json()
        body = {"token": made["token"], "username": "mia", "display_name": "Mia", "password": PASSWORD}
        mia = self.env.client(None)
        joined = mia.post("/v1/invites/accept", json=body)
        self.assertEqual((joined.status_code, joined.json()["group_id"]), (200, None), joined.text)
        me = mia.get("/v1/auth/me").json()
        self.assertEqual((me["role"], me["groups"]), ("user", []))
        with self.env.SessionLocal() as db:
            db.query(User).filter_by(username="alex").update({"role": "user"})
            db.commit()
        response = self.invite(token)
        self.assertEqual((response.status_code, code(response)), (403, "instance_admin_only"))

    def test_the_key_outlives_the_group_it_invites_into(self):
        token = self.inviting()["token"]
        deleted = self.alex.request("DELETE", self.base, json={"name": "Test group"})
        self.assertEqual(deleted.status_code, 204, deleted.text)
        self.assertEqual(self.call(token, "GET", TODAY).status_code, 200)
        [listed] = self.alex.get("/v1/account/tokens").json()
        self.assertIsNone(listed["invite_group_name"])
        # Alex may still make accounts here; there is no group left to get into
        body = {"token": self.invite(token).json()["token"], "username": "mia", "display_name": "Mia"}
        joined = self.env.client(None).post("/v1/invites/accept", json={**body, "password": PASSWORD})
        self.assertIsNone(joined.json()["group_id"])

    def test_the_link_is_gone_after_half_an_hour(self):
        made = self.invite(self.inviting()["token"]).json()
        with self.env.SessionLocal() as db:
            db.query(Invite).update({"expires_at": utcnow() - timedelta(seconds=1)})
            db.commit()
        self.assertEqual(self.sam.post("/v1/invites/accept", json={"token": made["token"]}).status_code, 404)

    def test_who_may_no_longer_invite_does_not_through_an_old_key(self):
        token = self.inviting()["token"]
        with self.env.SessionLocal() as db:
            db.query(Membership).filter_by(group_id=self.gid).update({"role": "member"})
            db.commit()
        response = self.invite(token)
        self.assertEqual((response.status_code, code(response)), (403, "admin_only"))
        # Nor once out of the household
        with self.env.SessionLocal() as db:
            db.query(Membership).filter_by(group_id=self.gid).update({"active": False})
            db.commit()
        response = self.invite(token)
        self.assertEqual((response.status_code, code(response)), (404, "group_not_found"))

    def test_other_keys_and_sessions_do_not_invite(self):
        response = self.invite(self.connected(group_id=self.gid)["token"])
        self.assertEqual((response.status_code, code(response)), (403, "token_missing_scope"))
        response = self.alex.post("/v1/connect/invitations")
        self.assertEqual((response.status_code, code(response)), (404, "token_not_found"))
        # Not to be had by hand either
        for group_id in (self.gid, None):
            body = {"label": "Mine", "group_id": group_id, "scopes": ["invite"]}
            self.assertEqual(self.alex.post("/v1/account/tokens", json=body).status_code, 422)

    def test_a_second_link_takes_the_place_of_the_first(self):
        key = self.inviting()["token"]
        first = self.invite(key).json()["token"]
        made = self.invite(key, instead_of=first)
        self.assertEqual(made.status_code, 201, made.text)
        body = {"username": "mia", "display_name": "Mia", "password": PASSWORD}
        for token, expected in ((first, 404), (made.json()["token"], 200)):
            joined = self.env.client(None).post("/v1/invites/accept", json={"token": token, **body})
            self.assertEqual(joined.status_code, expected, joined.text)
        # Whoever is in does not get another one to pass on
        response = self.invite(key, instead_of=made.json()["token"])
        self.assertEqual((response.status_code, code(response)), (409, "invite_used"))
        # The same for an account without a group
        key = self.inviting(group_id=None)["token"]
        first = self.invite(key).json()["token"]
        second = self.invite(key, instead_of=first).json()["token"]
        for token, expected in ((first, 404), (second, 200)):
            joined = self.env.client(None).post("/v1/invites/accept", json={**body, "token": token, "username": "ben"})
            self.assertEqual(joined.status_code, expected, joined.text)
        self.assertEqual(self.invite(key, instead_of=second).status_code, 409)
        # One that is long gone is no obstacle
        self.assertEqual(self.invite(key, instead_of="x" * 43).status_code, 201)
        self.assertEqual(self.invite(key, instead_of="no token").status_code, 422)

    def test_only_so_many_invitations_a_day(self):
        token = self.inviting()["token"]
        for _ in range(INVITATIONS_PER_DAY):
            self.assertEqual(self.invite(token).status_code, 201)
        response = self.invite(token)
        self.assertEqual((response.status_code, code(response)), (429, "too_many_attempts"))
        # Each key counts for itself
        self.assertEqual(self.invite(self.inviting()["token"]).status_code, 201)


if __name__ == "__main__":
    unittest.main()
