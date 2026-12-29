"""Keys for other apps: a bearer key that reads its owner's own balance ("balance"), or enters
expenses in one group in its owner's name ("expenses"); nothing else. The key of the connected
overview (connect_service) has "groups" as well: the owner's groups with their people and
balances, and entering expenses in them; with "invite" it makes one-time links for new people.

Deny by default: a key only reaches the routes in TOKEN_ROUTES, with one of the scopes given
there. Entries, members, payment details, account, keys and administration are never reachable
with a key, and every route added later stays closed until it is listed here
(tests/test_tokens.py checks every route). The group of an "expenses" key is the one it was made
for, never one from the request; "groups" names one in the path. That the owner is a member of it
is checked every time (load_group_context).
"""

import hashlib
import secrets
from datetime import timedelta

from fastapi import Request, status
from sqlalchemy import func, select
from sqlalchemy.orm import Session
from starlette.routing import compile_path

from app.errors import AppError
from app.models.api_token import SCOPE_BALANCE, SCOPE_EXPENSES, SCOPE_GROUPS, SCOPE_INVITE, SCOPES, ApiToken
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

# Any valid key, whatever it may do
ANY_SCOPE = "any"
# The scopes that open a route; one of them is enough
TOKEN_ROUTES: dict[tuple[str, str], tuple[str, ...]] = {
    ("GET", "/v1/key"): (SCOPE_BALANCE, SCOPE_EXPENSES),
    ("GET", "/v1/key/balance"): (SCOPE_BALANCE,),
    ("POST", "/v1/key/expenses"): (SCOPE_EXPENSES,),
    ("GET", "/v1/key/groups"): (SCOPE_GROUPS,),
    ("POST", "/v1/key/groups/{group_id}/expenses"): (SCOPE_GROUPS,),
    # Only as long as the key's owner may invite here themselves (connect_service.invite)
    ("POST", "/v1/connect/invitations"): (SCOPE_INVITE,),
    # A key can end itself: the overview does it when the person disconnects there
    ("DELETE", "/v1/connect/token"): (ANY_SCOPE,),
}
_PATTERNS = [(method, compile_path(template)[0], scopes) for (method, template), scopes in TOKEN_ROUTES.items()]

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
        "invite_group_name": token.invite_group.name if token.invite_group else None,
        # What an older version does not know (after going back to it) is left out
        "scopes": [scope for scope in SCOPES if scope in token.scope_set],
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
    scopes = next(
        (scopes for method, pattern, scopes in _PATTERNS if method == request.method and pattern.match(path)), None
    )
    if scopes is None:
        raise AppError(status.HTTP_403_FORBIDDEN, "token_not_allowed", "A key cannot use this endpoint")
    if ANY_SCOPE not in scopes and not token.scope_set.intersection(scopes):
        raise AppError(
            status.HTTP_403_FORBIDDEN, "token_missing_scope", f"This key lacks '{scopes[0]}'", scope=scopes[0]
        )


def authenticate(db: Session, request: Request, raw: str) -> User:
    """The owner of a valid key that may use this route; refuses everything else."""
    address = client_ip(request) or "unknown"
    token = db.scalar(select(ApiToken).where(ApiToken.token_hash == hash_token(raw)))
    now = utcnow()
    if (
        token is None
        or token.revoked_at is not None
        or (token.expires_at is not None and token.expires_at <= now)
        or not token.user.is_active
    ):
        # Only what is wrong meets the limit. vorzimma asks for a whole household from one address:
        # a key somebody withdrew must not keep the others out, and still hears that it is refused
        try:
            token_rate_limiter.check(address, address)
        except AppError:
            if token is None:
                raise
        else:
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


def check_new(db: Session, user: User) -> None:
    """Refuses a key beyond the limit."""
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


def create(
    db: Session,
    user: User,
    label: str,
    group_id: int | None,
    scopes: list[str],
    expires_in_days: int | None,
    invite_group_id: int | None = None,
) -> dict:
    if group_id is not None:
        load_group_context(db, user, group_id)  # 404 unless they are a member
    check_new(db, user)
    raw = TOKEN_PREFIX + secrets.token_urlsafe(32)
    now = utcnow()
    token = ApiToken(
        user_id=user.id,
        group_id=group_id,
        invite_group_id=invite_group_id,
        label=label.strip(),
        token_hash=hash_token(raw),
        scopes=",".join(scopes),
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
