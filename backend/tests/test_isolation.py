"""No account can read or change another group's data.

Every API route with an ID in its path must appear in ROUTES below. The test reads the
routes from the app's OpenAPI schema and fails when one is missing, so a new route cannot
slip through untested. Foreign IDs give 404 (not 403), so IDs cannot be probed.

Deleting a group must leave nothing behind: every table with a ``group_id`` column needs
a row in the group of setUp, and none after the deletion.
"""

import unittest

from sqlalchemy import func, select

from app.db.database import Base
from app.main import app
from app.models.idempotency import IdempotencyKey
from tests.support import PASSWORD, ApiTestEnvironment, accept, photo, without

EXPENSE = {
    "title": "taken over",
    "date": "2026-11-24",
    "amount_cents": 100,
    "currency": "EUR",
    "payers": [{"user_id": 1, "amount_cents": 100}],
    "shares": [{"user_id": 1}],
}
PAYMENT = {"date": "2026-11-24", "from_user_id": 1, "to_user_id": 2, "amount_cents": 100}
RECURRING = {
    "expense": {key: value for key, value in EXPENSE.items() if key != "date"},
    "unit": "month",
    "starts_on": "2026-12-01",
}

IMPORT = {
    "source": "Splitwise",
    "currency": "EUR",
    "people": [{"name": "Mallory"}],
    "entries": [
        {"kind": "expense", "date": "2026-11-24", "title": "taken over", "payers": [[0, 100]], "shares": [[0, 100]]}
    ],
}

# (method, path) -> (expected status for an outsider, request body)
ROUTES = {
    ("GET", "/v1/groups/{group_id}"): (404, None),
    ("PATCH", "/v1/groups/{group_id}"): (404, {"name": "taken over"}),
    ("DELETE", "/v1/groups/{group_id}"): (404, {"name": "Bert's group"}),
    ("PATCH", "/v1/groups/{group_id}/members/{user_id}"): (404, {"role": "admin"}),
    ("POST", "/v1/groups/{group_id}/members/{user_id}/invite"): (404, None),
    ("POST", "/v1/groups/{group_id}/invites"): (404, None),
    ("GET", "/v1/groups/{group_id}/audit"): (404, None),
    ("POST", "/v1/groups/{group_id}/leave"): (404, None),
    ("GET", "/v1/groups/{group_id}/entries/{entry_id}"): (404, None),
    ("PUT", "/v1/groups/{group_id}/expenses/{entry_id}"): (404, {**EXPENSE, "version": 1}),
    ("PUT", "/v1/groups/{group_id}/payments/{entry_id}"): (404, {**PAYMENT, "version": 1}),
    ("DELETE", "/v1/groups/{group_id}/entries/{entry_id}"): (404, None),
    ("POST", "/v1/groups/{group_id}/entries/{entry_id}/restore"): (404, None),
    ("GET", "/v1/groups/{group_id}/recurring/{recurring_id}"): (404, None),
    ("PUT", "/v1/groups/{group_id}/recurring/{recurring_id}"): (404, {**RECURRING, "version": 1}),
    ("POST", "/v1/groups/{group_id}/recurring/{recurring_id}/pause"): (404, None),
    ("POST", "/v1/groups/{group_id}/recurring/{recurring_id}/resume"): (404, {"catch_up": True}),
    ("DELETE", "/v1/groups/{group_id}/recurring/{recurring_id}"): (404, None),
    ("POST", "/v1/groups/{group_id}/entries/{entry_id}/receipts"): (404, None),
    ("GET", "/v1/groups/{group_id}/receipts/{receipt_id}"): (404, None),
    ("DELETE", "/v1/groups/{group_id}/receipts/{receipt_id}"): (404, None),
    ("GET", "/v1/groups/{group_id}/payout/{user_id}"): (404, None),
    # For a key only, whoever asks; another group with a key: tests/test_connect.py
    ("POST", "/v1/key/groups/{group_id}/expenses"): (403, EXPENSE),
    ("DELETE", "/v1/account/sessions/{session_id}"): (404, None),
    ("DELETE", "/v1/account/tokens/{token_id}"): (404, None),
    # Admin routes act on other accounts by design: a normal account gets 403
    ("PATCH", "/v1/admin/users/{user_id}"): (403, {"is_active": False}),
    ("DELETE", "/v1/admin/users/{user_id}"): (403, None),
    ("POST", "/v1/admin/users/{user_id}/password-reset"): (403, None),
    ("DELETE", "/v1/admin/users/{user_id}/oidc"): (403, None),
    ("DELETE", "/v1/admin/invitations/{invitation_id}"): (403, None),
}

# Routes that take an ID but no object of a group (none yet)
NOT_OBJECTS: set[tuple[str, str]] = set()

# Routes inside a group that take the ID of an object of that group
OBJECT_ROUTES = {
    route
    for route in ROUTES
    if route[1].startswith("/v1/groups/{group_id}/") and route[1].count("{") > 1 and route not in NOT_OBJECTS
}

# Routes of a group without an object's ID: an outsider gets 404 for these as well
GROUP_ROUTES = [
    ("POST", "/members", {"display_name": "x"}),
    ("GET", "/link", None),
    ("POST", "/link", None),
    ("DELETE", "/link", None),
    ("POST", "/import", IMPORT),
    ("GET", "/export.json", None),
    ("GET", "/export.csv?lang=de", None),
    ("GET", "/receipts.zip", None),
    ("GET", "/entries", None),
    ("GET", "/rate?currency=USD&date=2026-11-24", None),
    ("POST", "/expenses", EXPENSE),
    ("POST", "/payments", PAYMENT),
    ("GET", "/balances", None),
    ("GET", "/recurring", None),
    ("POST", "/recurring", RECURRING),
]


def routes_with_ids() -> set[tuple[str, str]]:
    # The OpenAPI schema lists every API route with its full path, however routers are nested
    paths = app.openapi()["paths"]
    return {(method.upper(), path) for path, operations in paths.items() if "{" in path for method in operations}


def group_tables():
    return [table for table in Base.metadata.sorted_tables if "group_id" in table.c]


class IsolationTest(unittest.TestCase):
    def setUp(self):
        self.env = ApiTestEnvironment()
        self.env.create_user("anna", role="admin")
        self.env.create_user("bert")
        self.anna = self.env.client("anna")
        self.bert = self.env.client("bert")
        # Bert's group with a second member and one of everything
        group = self.bert.post("/v1/groups", json={"name": "Bert's group"}).json()
        gid, bert_id = group["id"], group["members"][0]["user_id"]
        self.base = f"/v1/groups/{gid}"
        invite = self.bert.post(f"{self.base}/invites").json()
        accept(self.env.client(None), invite["url"], username="carl", password=PASSWORD)
        carl_id = next(m["user_id"] for m in self.bert.get(self.base).json()["members"] if m["user_id"] != bert_id)
        with self.env.SessionLocal() as db:
            db.add(IdempotencyKey(group_id=gid, user_id=bert_id, key="draft-0001", kind="entry", entity_id=1))
            db.commit()
        # A person without an account, with an open personal link
        group = self.bert.post(f"{self.base}/members", json={"display_name": "Emma"}).json()
        placeholder_id = next(m["user_id"] for m in group["members"] if m["placeholder"])
        self.bert.post(f"{self.base}/members/{placeholder_id}/invite")
        # The link for everybody
        self.assertEqual(self.bert.post(f"{self.base}/link").status_code, 201)
        # Bert paid for the three of them, with a photo; Carl owes him and will see his IBAN
        body = {
            "title": "Dinner",
            "date": "2026-11-24",
            "amount_cents": 3000,
            "currency": "EUR",
            "payers": [{"user_id": bert_id, "amount_cents": 3000}],
            "shares": [{"user_id": bert_id}, {"user_id": carl_id}, {"user_id": placeholder_id}],
        }
        entry = self.bert.post(f"{self.base}/expenses", json=body)
        self.assertEqual(entry.status_code, 201, entry.text)
        entry_id = entry.json()["id"]
        receipt = self.bert.post(
            f"{self.base}/entries/{entry_id}/receipts", content=photo(), headers={"Content-Type": "image/jpeg"}
        )
        self.assertEqual(receipt.status_code, 201, receipt.text)
        recurring = self.bert.post(
            f"{self.base}/recurring",
            json={"expense": without(body, "date"), "unit": "month", "starts_on": "2026-12-01"},
        )
        self.assertEqual(recurring.status_code, 201, recurring.text)
        payout = self.bert.put("/v1/account/payout", json={"paypal": "bert", "password": PASSWORD})
        self.assertEqual(payout.status_code, 200, payout.text)
        self.bert_ids = {
            "group_id": gid,
            "entry_id": entry_id,
            "receipt_id": receipt.json()["id"],
            "recurring_id": recurring.json()["id"],
            "user_id": carl_id,
            "session_id": self.bert.get("/v1/account/sessions").json()[0]["id"],
            "invitation_id": self.anna.post("/v1/admin/invitations", json={}).json()["id"],
            "token_id": self.bert.post(
                "/v1/account/tokens", json={"label": "Budget", "group_id": gid, "scopes": ["expenses"]}
            ).json()["id"],
        }
        self.before = self.snapshot()
        # Anna's own group, to try Bert's object IDs inside a group she belongs to
        self.anna_gid = self.anna.post("/v1/groups", json={"name": "Anna's group"}).json()["id"]

    def tearDown(self):
        self.env.close()

    def snapshot(self) -> dict:
        paths = ("", "/audit", "/export.json", "/entries", "/balances", "/recurring")
        state = {path: self.bert.get(f"{self.base}{path}").json() for path in paths}
        state["/export.json"].pop("exported_at")
        return state

    def rows(self, table) -> int:
        with self.env.SessionLocal() as db:
            query = select(func.count()).select_from(table).where(table.c.group_id == self.bert_ids["group_id"])
            return db.scalar(query)

    def test_every_route_with_an_id_is_covered(self):
        without_object = {(method, f"/v1/groups/{{group_id}}{path.split('?')[0]}") for method, path, _ in GROUP_ROUTES}
        missing = routes_with_ids() - set(ROUTES) - without_object
        self.assertEqual(missing, set(), "add the new route to ROUTES or GROUP_ROUTES")
        self.assertEqual(set(OBJECT_ROUTES) - set(ROUTES), set())

    def test_outsider_gets_404_for_a_foreign_group(self):
        self.env.create_user("dora")
        outsider = self.env.client("dora")
        for (method, path), (expected, body) in ROUTES.items():
            with self.subTest(method=method, path=path):
                url = path.format(**self.bert_ids)
                response = outsider.request(method, url, json=body)
                self.assertEqual(response.status_code, expected, response.text)

    def test_outsider_gets_404_for_everything_else_of_a_group(self):
        self.env.create_user("dora")
        outsider = self.env.client("dora")
        for method, path, body in GROUP_ROUTES:
            with self.subTest(method=method, path=path):
                response = outsider.request(method, f"{self.base}{path}", json=body)
                self.assertEqual(response.status_code, 404, response.text)

    def test_foreign_object_ids_inside_own_group_give_404(self):
        for method, path in sorted(OBJECT_ROUTES):
            _status, body = ROUTES[(method, path)]
            with self.subTest(method=method, path=path):
                url = path.format(**{**self.bert_ids, "group_id": self.anna_gid})
                response = self.anna.request(method, url, json=body)
                self.assertEqual(response.status_code, 404, response.text)

    def test_nothing_changed(self):
        self.env.create_user("dora")
        outsider = self.env.client("dora")
        for (method, path), (_expected, body) in ROUTES.items():
            if not path.startswith("/v1/admin"):
                outsider.request(method, path.format(**self.bert_ids), json=body)
                # ... and with Bert's IDs inside the group Anna belongs to
                if (method, path) in OBJECT_ROUTES:
                    self.anna.request(method, path.format(**{**self.bert_ids, "group_id": self.anna_gid}), json=body)
        for method, path, body in GROUP_ROUTES:
            outsider.request(method, f"{self.base}{path}", json=body)
        self.assertEqual(self.snapshot(), self.before)

    def test_deleting_a_group_leaves_nothing_behind(self):
        for table in group_tables():
            with self.subTest(table=table.name):
                self.assertGreater(self.rows(table), 0, "setUp must create a row in every table of a group")
        deleted = self.bert.request("DELETE", self.base, json={"name": "Bert's group"})
        self.assertEqual(deleted.status_code, 204, deleted.text)
        for table in group_tables():
            with self.subTest(table=table.name):
                self.assertEqual(self.rows(table), 0, "add the table to group_service.delete_group_data")


if __name__ == "__main__":
    unittest.main()
