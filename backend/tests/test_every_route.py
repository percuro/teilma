"""Rules that hold for every route, also for those that are added later."""

import re
import unittest

from app.main import app
from tests.support import ApiTestEnvironment

# Before anybody can be logged in
OPEN = {
    ("GET", "/health"),
    ("GET", "/v1/meta"),
    ("GET", "/v1/setup"),
    ("POST", "/v1/setup"),
    ("POST", "/v1/setup/oidc"),
    ("POST", "/v1/auth/login"),
    ("POST", "/v1/auth/logout"),
    ("POST", "/v1/auth/register"),
    ("POST", "/v1/auth/forgot-password"),
    ("POST", "/v1/auth/oidc/start"),
    ("GET", "/v1/auth/oidc/callback"),
    ("POST", "/v1/invites/inspect"),
    ("POST", "/v1/invites/accept"),
    ("POST", "/v1/invites/oidc"),
    # The overview's server, with a one-time code (tests/test_connect.py)
    ("POST", "/v1/connect/token"),
}
ROUTES = [(method.upper(), path) for path, methods in app.openapi()["paths"].items() for method in methods]


def _call(client, method: str, path: str, number: int):
    body = {} if method != "GET" else None
    return client.request(method, re.sub(r"\{\w+\}", str(number), path), json=body, follow_redirects=False)


class EveryRouteTest(unittest.TestCase):
    def setUp(self):
        self.env = ApiTestEnvironment()
        self.addCleanup(self.env.close)
        self.env.create_user("alex", role="admin")

    def test_nothing_else_answers_without_a_login(self):
        stranger = self.env.client(None)
        for method, path in ROUTES:
            if (method, path) not in OPEN:
                with self.subTest(f"{method} {path}"):
                    self.assertEqual(_call(stranger, method, path, 1).status_code, 401)

    def test_any_number_in_the_address_gets_a_proper_answer(self):
        # The test client raises what would be an error of the server
        alex = self.env.client()
        for method, path in ROUTES:
            # Those are for a key only (tests/test_connect.py)
            if "{" in path and not path.startswith("/v1/key/"):
                for number in (0, -1, 10**20):
                    with self.subTest(f"{method} {path} {number}"):
                        self.assertIn(_call(alex, method, path, number).status_code, (404, 409, 422))

    def test_a_number_too_large_to_look_up(self):
        response = self.env.client().get(f"/v1/groups/{10**20}")
        self.assertEqual(response.status_code, 422)
        self.assertEqual(response.json()["detail"]["code"], "number_out_of_range")


if __name__ == "__main__":
    unittest.main()
