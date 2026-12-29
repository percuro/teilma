"""Test environment: in-memory SQLite, fixed clock, TestClients with logged-in users."""

import tempfile
from datetime import date
from pathlib import Path
from unittest import mock

from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

import app.models  # noqa: F401
from app.api.dependencies.clock import FixedClock, get_clock
from app.api.routers.auth import register_rate_limiter
from app.api.routers.setup import setup_rate_limiter
from app.db.database import Base, configure_sqlite, get_db
from app.main import app
from app.repositories.auth_repository import AuthRepository
from app.services.auth_service import AuthService
from app.services.connect_service import grants, invitation_limiter
from app.services.invitation_service import invitation_rate_limiter, reset_account_limiter, reset_ip_limiter
from app.services.login_rate_limiter import login_rate_limiter
from app.services.mail import account_mail_limiter
from app.services.oidc_service import oidc_rate_limiter

PASSWORD = "sicheres-passwort-123"
TEST_ORIGIN = "http://localhost:5173"
# Independent of the surrounding environment (e.g. docker compose run with production
# values): CSRF on, allowed origin = the test clients' origin, default time zone.
TEST_ENV = {
    "PUBLIC_URL": TEST_ORIGIN,
    "CSRF_PROTECTION": "true",
    "COOKIE_SECURE": "false",
    "CORS_ORIGINS": "",
    "DEFAULT_TIMEZONE": "",
    # E-mail off unless a test turns it on (MailOutbox)
    "MAIL_FROM": "",
    "SMTP_HOST": "",
    "MAIL_DIR": "",
    # Web Push on (its default), sending replaced in tests that look at it (PushOutbox)
    "PUSH": "",
    "PUSH_DIR": "",
    "VAPID_SUBJECT": "",
    "VAPID_PRIVATE_KEY_FILE": "",
    "PUSH_ALLOWED_HOSTS": "",
    # Hosting: no limits unless a test sets them
    "MAX_GROUPS_PER_USER": "",
    "MAX_MEMBERS_PER_GROUP": "",
    "MAX_RECEIPT_MB_PER_GROUP": "",
    # A key for tests only; rates are never fetched, tests store their own
    "SECRETS_KEY": "dGVzdC1rZXktb2YtMzItYnl0ZXMtZm9yLWZlcm5ldCE=",
    "SECRETS_KEY_FILE": "",
    "EXCHANGE_RATES": "off",
    # Receipt photos on, in a directory of their own per environment
    "RECEIPTS": "",
    "MAX_RECEIPT_KB": "",
    # OIDC off, passwords on, unless a test sets them (tests/test_oidc_flows.py)
    "OIDC_ISSUER": "",
    "OIDC_CLIENT_ID": "",
    "OIDC_CLIENT_SECRET": "",
    "OIDC_CLIENT_SECRET_FILE": "",
    "OIDC_SCOPES": "",
    "OIDC_LABEL": "",
    "OIDC_AUTO_CREATE": "",
    "PASSWORD_LOGIN": "",
    "TERMS_URL": "",
    "REGISTRATION": "",
    "SECURITY_LOG_DAYS": "",
}
HEADERS = {"X-App-CSRF": "1", "Origin": TEST_ORIGIN}


class ApiTestEnvironment:
    def __init__(self, today: date = date(2026, 11, 24)):
        self.today = today
        self.directory = tempfile.TemporaryDirectory(prefix="receipts-")
        self.receipts_dir = Path(self.directory.name)
        self._env = mock.patch.dict("os.environ", {**TEST_ENV, "RECEIPTS_DIR": self.directory.name})
        self._env.start()
        self.engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
        configure_sqlite(self.engine)
        Base.metadata.create_all(self.engine)
        self.SessionLocal = sessionmaker(bind=self.engine, autoflush=False)
        for limiter in (
            login_rate_limiter,
            invitation_rate_limiter,
            register_rate_limiter,
            reset_ip_limiter,
            reset_account_limiter,
            account_mail_limiter,
            oidc_rate_limiter,
            setup_rate_limiter,
            invitation_limiter,
        ):
            limiter.reset()
        grants.reset()

        def _db():
            db = self.SessionLocal()
            try:
                yield db
            finally:
                db.close()

        app.dependency_overrides[get_db] = _db
        app.dependency_overrides[get_clock] = lambda: FixedClock(self.today)

    def create_user(
        self, username: str = "alex", password: str = PASSWORD, display_name: str | None = None, role: str = "user"
    ):
        db = self.SessionLocal()
        try:
            return AuthService(AuthRepository(db)).create_user(username, password, display_name, role=role)
        finally:
            db.close()

    def client(self, username: str | None = "alex", password: str = PASSWORD) -> TestClient:
        client = TestClient(app, headers=HEADERS)
        if username:
            response = client.post("/v1/auth/login", json={"username": username, "password": password})
            assert response.status_code == 200, response.text
        return client

    def close(self):
        app.dependency_overrides.clear()
        self.engine.dispose()
        self._env.stop()
        self.directory.cleanup()


def token_of(url: str) -> str:
    """The token of an invitation link (PUBLIC_URL/invite#<token>)."""
    assert "/invite#" in url, url
    return url.split("#", 1)[1]


def accept(client: TestClient, url: str, **fields):
    """Use an invitation link; without a session this creates the account given in fields."""
    return client.post("/v1/invites/accept", json={"token": token_of(url), **fields})


def code(response) -> str:
    """The error code of a refusal."""
    return response.json()["detail"]["code"]


def without(body: dict, *names: str) -> dict:
    return {key: value for key, value in body.items() if key not in names}


def photo(width: int = 60, height: int = 40, noise: bytes = b"") -> bytes:
    """The smallest JPEG the app takes: the frame header with its size, no picture data."""
    size = height.to_bytes(2) + width.to_bytes(2)
    app0 = b"\xff\xe0\x00\x10JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x00\x00"
    sof = b"\xff\xc0\x00\x0b\x08" + size + b"\x01\x01\x11\x00"
    scan = b"\xff\xda\x00\x08\x01\x01\x00\x00\x3f\x00"
    return b"\xff\xd8" + app0 + sof + scan + noise + b"\x00\xff\xd9"


class GroupSetupMixin:
    """A group with alex (its admin, also instance admin) and sam (joined by invitation)."""

    def setUp(self):
        self.env = ApiTestEnvironment()
        self.env.create_user("alex", display_name="Alex", role="admin")
        self.alex = self.env.client("alex")
        group = self.alex.post("/v1/groups", json={"name": "Test group"}).json()
        self.gid = group["id"]
        self.alex_id = group["members"][0]["user_id"]
        invite = self.alex.post(f"/v1/groups/{self.gid}/invites").json()
        self.sam = self.env.client(None)
        response = accept(self.sam, invite["url"], username="sam", display_name="Sam", password=PASSWORD)
        assert response.status_code == 200, response.text
        self.sam_id = self.sam.get("/v1/auth/me").json()["id"]
        self.base = f"/v1/groups/{self.gid}"

    def tearDown(self):
        self.env.close()

    def add_person(self, name: str = "Emma") -> int:
        """Someone without an account; their user id."""
        members = self.alex.post(f"{self.base}/members", json={"display_name": name}).json()["members"]
        return max(member["user_id"] for member in members if member["display_name"] == name)

    def expense_body(self, payers: dict[int, int], shares: list[int] | dict[int, int] | None = None, **fields) -> dict:
        """``payers``: person -> cents. ``shares``: people, or person -> value for the other methods."""
        shares = [self.alex_id, self.sam_id] if shares is None else shares
        values = shares if isinstance(shares, dict) else dict.fromkeys(shares)
        return {
            "title": "Groceries",
            "date": "2026-11-24",
            "amount_cents": sum(payers.values()),
            "currency": "EUR",
            "payers": [{"user_id": person, "amount_cents": cents} for person, cents in payers.items()],
            "shares": [{"user_id": person, "value": value} for person, value in values.items()],
            **fields,
        }

    def expense(self, payers: dict[int, int], shares=None, client=None, expect: int = 201, **fields) -> dict:
        body = self.expense_body(payers, shares, **fields)
        response = (client or self.alex).post(f"{self.base}/expenses", json=body)
        assert response.status_code == expect, response.text
        return response.json()

    def payment(self, sender: int, receiver: int, cents: int, client=None, expect: int = 201, **fields) -> dict:
        body = {"date": "2026-11-24", "from_user_id": sender, "to_user_id": receiver, "amount_cents": cents, **fields}
        response = (client or self.alex).post(f"{self.base}/payments", json=body)
        assert response.status_code == expect, response.text
        return response.json()

    def balances(self, client=None) -> dict[int, int]:
        people = (client or self.alex).get(f"{self.base}/balances").json()["people"]
        assert sum(person["balance_cents"] for person in people) == 0, people
        return {person["user_id"]: person["balance_cents"] for person in people}

    def history(self, client=None, **params) -> list[dict]:
        return (client or self.alex).get(f"{self.base}/audit", params=params).json()["items"]
