"""Keys for other apps: a bearer key that reads its owner's own balance ("balance"), or enters
expenses in one group in its owner's name ("expenses"); nothing else.

Deny by default: a key only reaches the routes in TOKEN_ROUTES, with one of the scopes given
there. Entries, members, payment details, account, keys and administration are never reachable
with a key, and every route added later stays closed until it is listed here
(tests/test_tokens.py checks every route). None of these routes takes a group from the request:
the group of an "expenses" key is the one it was made for, and that its owner is still a member
is checked every time.
"""

import hashlib
import secrets
from datetime import timedelta

from fastapi import Request, status
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.errors import AppError
from app.models.api_token import SCOPE_BALANCE, SCOPE_EXPENSES, SCOPES, ApiToken
from app.models.user import User
from app.services import security_log
from app.services.access import load_group_context
from app.services.auth_service import utcnow
from app.services.client_address import client_ip
from app.services.login_rate_limiter import LoginRateLimiter

# Without the product's name: that is not settled yet, and a key outlives a rename
TOKEN_PREFIX = "ak_"
TOKENS_PER_ACCOUNT = 20
# last_used_at is written at most this often, like a session's last_seen_at
LAST_USED_INTERVAL = timedelta(minutes=5)

# The scopes that open a route; one of them is enough
TOKEN_ROUTES: dict[tuple[str, str], tuple[str, ...]] = {
    ("GET", "/v1/key"): SCOPES,
    ("GET", "/v1/key/balance"): (SCOPE_BALANCE,),
    ("POST", "/v1/key/expenses"): (SCOPE_EXPENSES,),
}

# Wrong keys per address; a key has 256 random bits, so this mainly keeps the log quiet
token_rate_limiter = LoginRateLimiter(name="token", account_limit=20, ip_limit=20)


def hash_token(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def bearer_token(request: Request) -> str | None:
    value = request.headers.get("Authorization", "")
    scheme, _, token = value.partition(" ")
    if scheme.lower() != "bearer" or not token.strip():
        return None
    return token.strip()


def _invalid() -> AppError:
    return AppError(
        status.HTTP_401_UNAUTHORIZED,
        "token_invalid",
        "The key is invalid, expired or revoked",
        headers={"WWW-Authenticate": "Bearer"},
    )


def token_read(token: ApiToken) -> dict:
    return {
        "id": token.id,
        "label": token.label,
        "group_id": token.group_id,
        "group_name": token.group.name if token.group else None,
        "scopes": sorted(token.scope_set, key=SCOPES.index),
        "created_at": token.created_at,
        "last_used_at": token.last_used_at,
        "expires_at": token.expires_at,
        "revoked_at": token.revoked_at,
    }


def _authorize(request: Request, token: ApiToken) -> None:
    path = request.scope["path"]
    root = request.scope.get("root_path", "")
    if root and path.startswith(root):
        path = path[len(root) :]
    scopes = TOKEN_ROUTES.get((request.method, path))
    if scopes is None:
        raise AppError(status.HTTP_403_FORBIDDEN, "token_not_allowed", "A key cannot use this endpoint")
    if not token.scope_set.intersection(scopes):
        raise AppError(
            status.HTTP_403_FORBIDDEN, "token_missing_scope", f"This key lacks '{scopes[0]}'", scope=scopes[0]
        )


def authenticate(db: Session, request: Request, raw: str) -> User:
    """The owner of a valid key that may use this route; refuses everything else."""
    address = client_ip(request) or "unknown"
    token_rate_limiter.check(address, address)
    token = db.scalar(select(ApiToken).where(ApiToken.token_hash == hash_token(raw)))
    now = utcnow()
    if (
        token is None
        or token.revoked_at is not None
        or (token.expires_at is not None and token.expires_at <= now)
        or not token.user.is_active
    ):
        security_log.record(db, "auth.token_failed", request=request, commit=False)
        security_log.count_failure(db, token_rate_limiter, address, request, ip_key=address)
        db.commit()
        raise _invalid()
    _authorize(request, token)
    if token.last_used_at is None or now - token.last_used_at >= LAST_USED_INTERVAL:
        token.last_used_at = now
        db.commit()
    request.state.api_token = token
    return token.user


# ---------- Management (with a session only) ----------


def list_tokens(db: Session, user: User) -> list[dict]:
    query = select(ApiToken).where(ApiToken.user_id == user.id).order_by(ApiToken.created_at.desc(), ApiToken.id.desc())
    return [token_read(token) for token in db.scalars(query)]


def _own(db: Session, user: User, token_id: int) -> ApiToken:
    token = db.scalar(select(ApiToken).where(ApiToken.id == token_id, ApiToken.user_id == user.id))
    if token is None:
        raise AppError(status.HTTP_404_NOT_FOUND, "token_not_found", "Key not found")
    return token


def create(db: Session, user: User, label: str, group_id: int | None, scope: str, expires_in_days: int | None) -> dict:
    if group_id is not None:
        load_group_context(db, user, group_id)  # 404 unless they are a member
    active = db.scalar(
        select(func.count()).select_from(ApiToken).where(ApiToken.user_id == user.id, ApiToken.revoked_at.is_(None))
    )
    if active >= TOKENS_PER_ACCOUNT:
        raise AppError(
            status.HTTP_409_CONFLICT,
            "token_limit_reached",
            f"At most {TOKENS_PER_ACCOUNT} keys per account",
            max=TOKENS_PER_ACCOUNT,
        )
    raw = TOKEN_PREFIX + secrets.token_urlsafe(32)
    now = utcnow()
    token = ApiToken(
        user_id=user.id,
        group_id=group_id,
        label=label.strip(),
        token_hash=hash_token(raw),
        scopes=scope,
        created_at=now,
        expires_at=now + timedelta(days=expires_in_days) if expires_in_days else None,
    )
    db.add(token)
    db.flush()
    security_log.record(
        db, "token.created", actor=user, target=user, commit=False, label=token.label, scopes=token.scopes
    )
    db.commit()
    db.refresh(token)
    return {**token_read(token), "token": raw}


def revoke(db: Session, user: User, token_id: int) -> None:
    """Revoking twice is fine."""
    token = _own(db, user, token_id)
    if token.revoked_at is not None:
        return
    token.revoked_at = utcnow()
    security_log.record(db, "token.revoked", actor=user, target=user, commit=False, label=token.label)
    db.commit()
