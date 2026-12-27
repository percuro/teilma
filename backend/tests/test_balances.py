"""Balances, how to settle them, the overview over all groups, and what follows from an open balance."""

import unittest

from tests.support import PASSWORD, GroupSetupMixin, code


class BalanceTests(GroupSetupMixin, unittest.TestCase):
    def show(self, client=None) -> dict:
        return (client or self.alex).get(f"{self.base}/balances").json()

    def transfers(self, client=None) -> list[tuple[int, int, int]]:
        rows = self.show(client)["transfers"]
        return sorted((row["from_user_id"], row["to_user_id"], row["amount_cents"]) for row in rows)

    def test_what_a_balance_is_made_of(self):
        self.expense({self.alex_id: 1000})
        self.payment(self.sam_id, self.alex_id, 200)
        alex, sam = self.show()["people"]
        self.assertEqual(
            alex,
            {
                "user_id": self.alex_id,
                "balance_cents": 300,
                "paid_cents": 1000,
                "share_cents": 500,
                "sent_cents": 0,
                "received_cents": 200,
            },
        )
        self.assertEqual((sam["balance_cents"], sam["share_cents"], sam["sent_cents"]), (-300, 500, 200))
        self.assertEqual(self.transfers(), [(self.sam_id, self.alex_id, 300)])

    def test_as_few_payments_as_possible_or_each_debt_by_itself(self):
        # Emma owes Sam, Sam owes Alex the same: one payment is enough
        emma = self.add_person()
        self.expense({self.alex_id: 600}, [self.sam_id])
        self.expense({self.sam_id: 600}, [emma])
        self.assertEqual(self.transfers(), [(emma, self.alex_id, 600)])
        changed = self.alex.patch(self.base, json={"simplify": False})
        self.assertEqual((changed.status_code, changed.json()["simplify"]), (200, False), changed.text)
        self.assertEqual(self.transfers(), sorted([(self.sam_id, self.alex_id, 600), (emma, self.sam_id, 600)]))

    def test_paying_what_is_proposed_settles_the_group(self):
        people = [self.alex_id, self.sam_id, self.add_person("Emma"), self.add_person("Ben")]
        self.expense({people[0]: 1000}, people[:3])
        self.expense({people[1]: 777, people[3]: 23}, people)
        self.expense({people[2]: 5001}, {people[0]: 3333, people[1]: 6667}, method="percent")
        for simplify in (True, False):
            with self.subTest(simplify=simplify):
                self.alex.patch(self.base, json={"simplify": simplify})
                paid = [self.payment(*transfer)["id"] for transfer in self.transfers()]
                self.assertEqual(set(self.balances().values()), {0})
                self.assertEqual(self.transfers(), [])
                for entry_id in paid:
                    self.alex.delete(f"{self.base}/entries/{entry_id}")


class OverviewTests(GroupSetupMixin, unittest.TestCase):
    def test_over_all_groups(self):
        self.expense({self.alex_id: 1000})
        # A second group with Sam, in francs, and one of Alex alone
        second = self.alex.post("/v1/groups", json={"name": "Alps", "currency": "CHF"}).json()["id"]
        invite = self.alex.post(f"/v1/groups/{second}/invites").json()
        self.sam.post("/v1/invites/accept", json={"token": invite["url"].split("#", 1)[1]})
        body = self.expense_body({self.sam_id: 3000}, currency="CHF")
        self.assertEqual(self.alex.post(f"/v1/groups/{second}/expenses", json=body).status_code, 201)
        third = self.alex.post("/v1/groups", json={"name": "Alone"}).json()["id"]

        overview = self.alex.get("/v1/overview").json()
        self.assertEqual(
            [(g["id"], g["currency"], g["my_balance_cents"]) for g in overview["groups"]],
            [(third, "EUR", 0), (second, "CHF", -1500), (self.gid, "EUR", 500)],
        )
        self.assertEqual(
            sorted(overview["totals"], key=lambda row: row["currency"]),
            [
                {"currency": "CHF", "owed_to_me_cents": 0, "i_owe_cents": 1500},
                {"currency": "EUR", "owed_to_me_cents": 500, "i_owe_cents": 0},
            ],
        )
        people = {(p["display_name"], p["currency"]): p["cents"] for p in overview["people"]}
        self.assertEqual(people, {("Sam", "EUR"): 500, ("Sam", "CHF"): -1500})

    def test_groups_of_one_currency_are_added_per_person(self):
        self.expense({self.alex_id: 1000})
        second = self.alex.post("/v1/groups", json={"name": "Trip"}).json()["id"]
        invite = self.alex.post(f"/v1/groups/{second}/invites").json()
        self.sam.post("/v1/invites/accept", json={"token": invite["url"].split("#", 1)[1]})
        self.alex.post(f"/v1/groups/{second}/expenses", json=self.expense_body({self.sam_id: 300}))
        overview = self.sam.get("/v1/overview").json()
        self.assertEqual(overview["totals"], [{"currency": "EUR", "owed_to_me_cents": 150, "i_owe_cents": 500}])
        self.assertEqual([(p["display_name"], p["cents"]) for p in overview["people"]], [("Alex", -350)])
        self.assertEqual(len(overview["people"][0]["group_ids"]), 2)


class OpenBalanceTests(GroupSetupMixin, unittest.TestCase):
    """Nobody disappears from a group while money is open; only deleting an account always works."""

    def test_leaving_and_removing(self):
        self.expense({self.alex_id: 1000})
        refused = self.sam.post(f"{self.base}/leave")
        self.assertEqual((refused.status_code, code(refused)), (409, "member_has_balance"))
        self.assertEqual(refused.json()["detail"]["params"]["balance_cents"], -500)
        refused = self.alex.patch(f"{self.base}/members/{self.sam_id}", json={"active": False})
        self.assertEqual(code(refused), "member_has_balance")
        self.payment(self.sam_id, self.alex_id, 500)
        self.assertEqual(self.sam.post(f"{self.base}/leave").status_code, 204)
        self.assertEqual(self.sam.get(self.base).status_code, 404)
        self.assertEqual(self.sam.get("/v1/overview").json()["groups"], [])
        # Alex is the last one who can manage the group
        self.assertEqual(code(self.alex.post(f"{self.base}/leave")), "last_admin")

    def test_deleting_the_account_keeps_the_balance_without_the_name(self):
        self.expense({self.alex_id: 1000})
        gone = self.sam.request("DELETE", "/v1/account", json={"password": PASSWORD})
        self.assertEqual(gone.status_code, 204, gone.text)
        self.assertEqual(self.balances(), {self.alex_id: 500, self.sam_id: -500})
        self.assertNotIn("Sam", self.alex.get(self.base).text)
        # Alex can close it
        self.payment(self.sam_id, self.alex_id, 500)
        self.assertEqual(set(self.balances().values()), {0})

    def test_the_currency_is_fixed_once_there_are_entries(self):
        self.assertFalse(self.alex.get(self.base).json()["currency_locked"])
        self.assertEqual(self.alex.patch(self.base, json={"currency": "CHF"}).json()["currency"], "CHF")
        entry = self.expense({self.alex_id: 1000}, currency="CHF")
        self.alex.delete(f"{self.base}/entries/{entry['id']}")
        self.assertTrue(self.alex.get(self.base).json()["currency_locked"])
        refused = self.alex.patch(self.base, json={"currency": "EUR"})
        self.assertEqual((refused.status_code, code(refused)), (409, "currency_locked"))

    def test_someone_takes_over_the_place_of_a_person_without_an_account(self):
        emma = self.add_person()
        entry = self.expense({emma: 900}, [self.alex_id, self.sam_id, emma])
        recurring = self.alex.post(
            f"{self.base}/recurring",
            json={
                "expense": {k: v for k, v in self.expense_body({emma: 100}).items() if k != "date"},
                "unit": "month",
                "starts_on": "2026-12-01",
            },
        ).json()
        link = self.alex.post(f"{self.base}/members/{emma}/invite").json()["url"]
        client = self.env.client(None)
        joined = client.post(
            "/v1/invites/accept",
            json={"token": link.split("#", 1)[1], "username": "emma", "password": PASSWORD, "display_name": "Emma"},
        )
        self.assertEqual(joined.status_code, 200, joined.text)
        new = client.get("/v1/auth/me").json()["id"]
        self.assertEqual(self.balances()[new], 600)
        self.assertEqual(
            {row["user_id"] for row in client.get(f"{self.base}/entries/{entry['id']}").json()["payers"]}, {new}
        )
        template = client.get(f"{self.base}/recurring/{recurring['id']}").json()["expense"]
        self.assertEqual(template["payers"], [{"user_id": new, "amount_cents": 100}])
        creation = self.history(entry=entry["id"])[-1]
        self.assertEqual(creation["diff"]["after"]["payers"], {str(new): 900})


if __name__ == "__main__":
    unittest.main()
