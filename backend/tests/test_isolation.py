"""No account can read or change another household's data.

Every API route with an ID in its path must appear in ROUTES below. The test reads the
routes from the app's OpenAPI schema and fails when one is missing, so a new route cannot
slip through untested. Foreign IDs give 404 (not 403), so IDs cannot be probed.

Deleting a household must leave nothing behind: every table with a ``group_id`` column needs
a row in the household of setUp, and none after the deletion.
"""

import unittest

from sqlalchemy import func, select

from app.db.database import Base
from app.main import app
from app.models.idempotency import IdempotencyKey
from tests.support import PASSWORD, ApiTestEnvironment, accept

# (method, path) -> (expected status for an outsider, request body)
ROUTES = {
    ("GET", "/v1/groups/{group_id}"): (404, None),
    ("PATCH", "/v1/groups/{group_id}"): (404, {"name": "taken over"}),
    ("DELETE", "/v1/groups/{group_id}"): (404, {"name": "Bert's household"}),
    ("PATCH", "/v1/groups/{group_id}/members/{user_id}"): (404, {"role": "admin"}),
    ("POST", "/v1/groups/{group_id}/members/{user_id}/invite"): (404, None),
    ("POST", "/v1/groups/{group_id}/invites"): (404, None),
    ("GET", "/v1/groups/{group_id}/audit"): (404, None),
    ("PATCH", "/v1/groups/{group_id}/lists/{list_id}"): (404, {"version": 1, "name": "taken over"}),
    ("DELETE", "/v1/groups/{group_id}/lists/{list_id}"): (404, None),
    ("PATCH", "/v1/groups/{group_id}/tasks/{task_id}"): (404, {"version": 2, "title": "taken over"}),
    ("DELETE", "/v1/groups/{group_id}/tasks/{task_id}"): (404, None),
    ("POST", "/v1/groups/{group_id}/tasks/{task_id}/done"): (404, {"version": 2}),
    ("POST", "/v1/groups/{group_id}/tasks/{task_id}/skip"): (404, {"version": 2}),
    ("PUT", "/v1/groups/{group_id}/tasks/{task_id}/ticks/{due_on}"): (404, {}),
    ("DELETE", "/v1/groups/{group_id}/tasks/{task_id}/ticks/{due_on}"): (404, None),
    ("POST", "/v1/groups/{group_id}/tasks/{task_id}/postpone"): (404, {"version": 2, "due_on": "2030-01-01"}),
    ("POST", "/v1/groups/{group_id}/tasks/{task_id}/pause"): (404, {"version": 2, "resume_on": "2030-01-01"}),
    ("POST", "/v1/groups/{group_id}/tasks/{task_id}/reopen"): (404, {"version": 2}),
    ("GET", "/v1/groups/{group_id}/tasks/{task_id}/history"): (404, None),
    ("POST", "/v1/groups/{group_id}/completions/{completion_id}/undo"): (404, None),
    ("PATCH", "/v1/groups/{group_id}/absences/{absence_id}"): (404, {"to_on": "2030-01-01"}),
    ("DELETE", "/v1/groups/{group_id}/absences/{absence_id}"): (404, None),
    ("DELETE", "/v1/account/sessions/{session_id}"): (404, None),
    ("DELETE", "/v1/account/tokens/{token_id}"): (404, None),
    # Admin routes act on other accounts by design: a normal account gets 403
    ("PATCH", "/v1/admin/users/{user_id}"): (403, {"is_active": False}),
    ("DELETE", "/v1/admin/users/{user_id}"): (403, None),
    ("POST", "/v1/admin/users/{user_id}/password-reset"): (403, None),
    ("DELETE", "/v1/admin/users/{user_id}/oidc"): (403, None),
    ("DELETE", "/v1/admin/invitations/{invitation_id}"): (403, None),
}

# Routes that take an ID but no object of a household (none yet)
NOT_OBJECTS: set[tuple[str, str]] = set()

# Routes inside a household that take the ID of an object of that household
OBJECT_ROUTES = {
    route
    for route in ROUTES
    if route[1].startswith("/v1/groups/{group_id}/") and route[1].count("{") > 1 and route not in NOT_OBJECTS
}

# Routes of a household without an object's ID: an outsider gets 404 for these as well
GROUP_ROUTES = [
    ("POST", "/members", {"display_name": "x"}),
    ("GET", "/export.json", None),
    ("GET", "/board", None),
    ("GET", "/today", None),
    ("GET", "/days", None),
    ("GET", "/tasks.ics", None),
    ("GET", "/distribution", None),
    ("POST", "/lists", {"name": "x"}),
    ("PUT", "/lists/order", {"list_ids": []}),
    ("POST", "/tasks", {"list_id": 1, "title": "x"}),
    ("POST", "/absences", {"from_on": "2030-01-01", "to_on": "2030-01-02"}),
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
        # Bert's household with a second member and one of everything
        group = self.bert.post("/v1/groups", json={"name": "Bert's household"}).json()
        gid, bert_id = group["id"], group["members"][0]["user_id"]
        self.base = f"/v1/groups/{gid}"
        invite = self.bert.post(f"{self.base}/invites").json()
        accept(self.env.client(None), invite["url"], username="carl", password=PASSWORD)
        carl_id = next(m["user_id"] for m in self.bert.get(self.base).json()["members"] if m["user_id"] != bert_id)
        with self.env.SessionLocal() as db:
            db.add(IdempotencyKey(group_id=gid, user_id=bert_id, key="draft-0001", kind="item", entity_id=1))
            db.commit()
        # A child without an account, with an open personal link
        group = self.bert.post(f"{self.base}/members", json={"display_name": "Emma"}).json()
        placeholder_id = next(m["user_id"] for m in group["members"] if m["placeholder"])
        self.bert.post(f"{self.base}/members/{placeholder_id}/invite")
        # A list with a task in turns, ticked off once
        list_id = self.bert.post(f"{self.base}/lists", json={"name": "Wohnung"}).json()["id"]
        task = self.bert.post(
            f"{self.base}/tasks",
            json={
                "list_id": list_id,
                "title": "Bad putzen",
                "rule": {"freq": "week"},
                "assign_mode": "rotation",
                "rotation": [bert_id, carl_id, placeholder_id],
            },
        ).json()
        done = self.bert.post(f"{self.base}/tasks/{task['id']}/done", json={"version": task["version"]})
        self.assertEqual(done.status_code, 200, done.text)
        # Carl is away for a week
        away = self.bert.post(
            f"{self.base}/absences", json={"user_id": carl_id, "from_on": "2026-11-24", "to_on": "2026-11-30"}
        )
        self.assertEqual(away.status_code, 201, away.text)
        self.bert_ids = {
            "group_id": gid,
            "list_id": list_id,
            "task_id": task["id"],
            "completion_id": done.json()["completion"]["id"],
            "absence_id": away.json()["id"],
            "user_id": carl_id,
            "due_on": "2026-11-24",
            "session_id": self.bert.get("/v1/account/sessions").json()[0]["id"],
            "invitation_id": self.anna.post("/v1/admin/invitations", json={}).json()["id"],
            "token_id": self.bert.post(
                "/v1/account/tokens", json={"label": "Start page", "group_id": gid, "scopes": ["read"]}
            ).json()["id"],
        }
        self.before = self.snapshot()
        # Anna's own household, to try Bert's object IDs inside a household she belongs to
        self.anna_gid = self.anna.post("/v1/groups", json={"name": "Anna's household"}).json()["id"]

    def tearDown(self):
        self.env.close()

    def snapshot(self) -> dict:
        paths = ("", "/audit", "/export.json", "/board", "/distribution", "/today")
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

    def test_outsider_gets_404_for_a_foreign_household(self):
        self.env.create_user("dora")
        outsider = self.env.client("dora")
        for (method, path), (expected, body) in ROUTES.items():
            with self.subTest(method=method, path=path):
                url = path.format(**self.bert_ids)
                response = outsider.request(method, url, json=body)
                self.assertEqual(response.status_code, expected, response.text)

    def test_outsider_gets_404_for_everything_else_of_a_household(self):
        self.env.create_user("dora")
        outsider = self.env.client("dora")
        for method, path, body in GROUP_ROUTES:
            with self.subTest(method=method, path=path):
                response = outsider.request(method, f"{self.base}{path}", json=body)
                self.assertEqual(response.status_code, 404, response.text)

    def test_foreign_object_ids_inside_own_household_give_404(self):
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
                # ... and with Bert's IDs inside the household Anna belongs to
                if (method, path) in OBJECT_ROUTES:
                    self.anna.request(method, path.format(**{**self.bert_ids, "group_id": self.anna_gid}), json=body)
        for method, path, body in GROUP_ROUTES:
            outsider.request(method, f"{self.base}{path}", json=body)
        self.assertEqual(self.snapshot(), self.before)

    def test_deleting_a_household_leaves_nothing_behind(self):
        for table in group_tables():
            with self.subTest(table=table.name):
                self.assertGreater(self.rows(table), 0, "setUp must create a row in every table of a household")
        deleted = self.bert.request("DELETE", self.base, json={"name": "Bert's household"})
        self.assertEqual(deleted.status_code, 204, deleted.text)
        for table in group_tables():
            with self.subTest(table=table.name):
                self.assertEqual(self.rows(table), 0, "add the table to group_service.delete_group_data")


if __name__ == "__main__":
    unittest.main()
