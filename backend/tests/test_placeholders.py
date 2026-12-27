"""People without an account (e.g. children): added by an admin, taken over by a personal link."""

import unittest
from unittest import mock

from app.models.user import User
from tests.support import PASSWORD, GroupSetupMixin, accept, token_of


def code(response, status: int) -> str:
    assert response.status_code == status, response.text
    return response.json()["detail"]["code"]


class PersonWithoutAccountTests(GroupSetupMixin, unittest.TestCase):
    def add(self, name="Emma") -> dict:
        response = self.alex.post(f"{self.base}/members", json={"display_name": name})
        self.assertEqual(response.status_code, 201, response.text)
        return next(m for m in response.json()["members"] if m["display_name"] == name)

    def test_add_and_rename(self):
        person = self.add()
        self.assertTrue(person["placeholder"])
        self.assertEqual(self.sam.post(f"{self.base}/members", json={"display_name": "X"}).status_code, 403)
        renamed = self.alex.patch(f"{self.base}/members/{person['user_id']}", json={"display_name": "Emmi"})
        self.assertIn("Emmi", [m["display_name"] for m in renamed.json()["members"]])
        response = self.alex.patch(f"{self.base}/members/{self.sam_id}", json={"display_name": "Samantha"})
        self.assertEqual(code(response, 409), "member_has_account")

    def test_members_keep_the_order_they_were_added_in(self):
        self.add("Emma")
        self.add("Anton")
        names = [m["display_name"] for m in self.alex.get(self.base).json()["members"]]
        self.assertEqual(names, ["Alex", "Sam", "Emma", "Anton"])

    def test_cannot_log_in(self):
        person = self.add()
        with self.env.SessionLocal() as db:
            username = db.get(User, person["user_id"]).username
        login = self.env.client(None).post("/v1/auth/login", json={"username": username, "password": "!"})
        self.assertEqual(login.status_code, 401)
        names = [u["username"] for u in self.alex.get("/v1/admin/users").json()]
        self.assertEqual(sorted(names), ["alex", "sam"])

    def test_cannot_be_admin(self):
        person = self.add()
        response = self.alex.patch(f"{self.base}/members/{person['user_id']}", json={"role": "admin"})
        self.assertEqual(code(response, 409), "member_has_no_account")

    def test_counts_against_the_member_limit(self):
        with mock.patch.dict("os.environ", {"MAX_MEMBERS_PER_GROUP": "2"}):
            response = self.alex.post(f"{self.base}/members", json={"display_name": "Emma"})
            self.assertEqual(code(response, 409), "limit_reached")

    def test_household_with_only_placeholders_goes_with_the_last_account(self):
        self.add()
        self.alex.patch(f"{self.base}/members/{self.sam_id}", json={"active": False})
        preview = self.alex.get("/v1/account/deletion-preview").json()
        self.assertEqual([g["id"] for g in preview["groups_deleted"]], [self.gid])

    def test_deleting_the_household_removes_its_placeholders(self):
        self.add()
        response = self.alex.request("DELETE", self.base, json={"name": "Test household"})
        self.assertEqual(response.status_code, 204, response.text)
        with self.env.SessionLocal() as db:
            self.assertEqual(db.query(User).filter(User.placeholder.is_(True)).count(), 0)

    def test_export_marks_placeholders(self):
        self.add()
        members = self.alex.get(f"{self.base}/export.json").json()["members"]
        self.assertEqual([m["placeholder"] for m in members], [False, False, True])


class PersonalLinkTests(GroupSetupMixin, unittest.TestCase):
    def setUp(self):
        super().setUp()
        group = self.alex.post(f"{self.base}/members", json={"display_name": "Emma"}).json()
        self.placeholder = next(m["user_id"] for m in group["members"] if m["placeholder"])

    def personal_link(self, user_id=None) -> dict:
        response = self.alex.post(f"{self.base}/members/{user_id or self.placeholder}/invite")
        self.assertEqual(response.status_code, 201, response.text)
        return response.json()

    def test_new_account_takes_over_the_place(self):
        link = self.personal_link()
        member = next(m for m in self.alex.get(self.base).json()["members"] if m["user_id"] == self.placeholder)
        self.assertEqual(member["link_expires_at"], link["expires_at"])
        # Only admins see the open link
        member = next(m for m in self.sam.get(self.base).json()["members"] if m["user_id"] == self.placeholder)
        self.assertIsNone(member["link_expires_at"])
        info = self.env.client(None).post("/v1/invites/inspect", json={"token": token_of(link["url"])}).json()
        self.assertEqual((info["kind"], info["group_name"], info["member_name"]), ("group", "Test household", "Emma"))
        newcomer = self.env.client(None)
        response = accept(newcomer, link["url"], username="emma", password=PASSWORD)
        self.assertEqual(response.json(), {"kind": "group", "group_id": self.gid})
        me = newcomer.get("/v1/auth/me").json()
        self.assertEqual((me["id"], me["username"], me["display_name"]), (self.placeholder, "emma", "Emma"))
        member = next(m for m in self.alex.get(self.base).json()["members"] if m["user_id"] == self.placeholder)
        self.assertFalse(member["placeholder"])
        again = accept(self.env.client(None), link["url"], username="other", password=PASSWORD)
        self.assertEqual(code(again, 404), "invite_invalid")

    def test_existing_account_takes_over_the_place(self):
        link = self.personal_link()
        self.env.create_user("emmi", display_name="Emmi")
        emmi = self.env.client("emmi")
        emmi_id = emmi.get("/v1/auth/me").json()["id"]
        self.assertEqual(accept(emmi, link["url"]).status_code, 200)
        ids = {m["user_id"] for m in emmi.get(self.base).json()["members"]}
        self.assertIn(emmi_id, ids)
        self.assertNotIn(self.placeholder, ids)
        with self.env.SessionLocal() as db:
            self.assertIsNone(db.get(User, self.placeholder))

    def test_member_of_the_household_cannot_use_it(self):
        link = self.personal_link()
        self.assertEqual(code(accept(self.alex, link["url"]), 409), "already_in_group")
        response = accept(self.env.client(None), link["url"], username="emma", password=PASSWORD)
        self.assertEqual(response.status_code, 200)

    def test_only_the_newest_link_works(self):
        first = self.personal_link()
        self.personal_link()
        response = accept(self.env.client(None), first["url"], username="emma", password=PASSWORD)
        self.assertEqual(code(response, 404), "invite_invalid")

    def test_only_for_active_placeholders(self):
        self.assertEqual(code(self.alex.post(f"{self.base}/members/{self.sam_id}/invite"), 404), "member_not_found")
        self.alex.patch(f"{self.base}/members/{self.placeholder}", json={"active": False})
        response = self.alex.post(f"{self.base}/members/{self.placeholder}/invite")
        self.assertEqual(code(response, 409), "member_inactive")

    def test_only_admins(self):
        self.assertEqual(self.sam.post(f"{self.base}/members/{self.placeholder}/invite").status_code, 403)


if __name__ == "__main__":
    unittest.main()
