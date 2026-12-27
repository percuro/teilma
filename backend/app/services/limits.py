"""Limits for instances that host groups for others: MAX_GROUPS_PER_USER per account,
MAX_MEMBERS_PER_GROUP and MAX_RECEIPT_MB_PER_GROUP per group. Unset or 0 = unlimited, the default
for self-hosting.

Limits are only checked when something is added: a group above a limit keeps everything
and can work as before."""

from fastapi import status
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.config import get_limit
from app.errors import AppError
from app.models.group import Membership
from app.models.receipt import Receipt

MEGABYTE = 1024 * 1024


def limits() -> dict[str, int | None]:
    """The instance's limits for /meta."""
    return {
        "groups_per_user": get_limit("MAX_GROUPS_PER_USER"),
        "members_per_group": get_limit("MAX_MEMBERS_PER_GROUP"),
        "receipt_mb_per_group": get_limit("MAX_RECEIPT_MB_PER_GROUP"),
    }


def _raise(name: str, maximum: int) -> None:
    raise AppError(
        status.HTTP_409_CONFLICT, "limit_reached", f"Limit reached: at most {maximum}", limit=name, max=maximum
    )


def check_new_group(db: Session, user_id: int) -> None:
    """Before someone creates or joins a group (counts active memberships)."""
    maximum = get_limit("MAX_GROUPS_PER_USER")
    if maximum is None:
        return
    count = db.scalar(
        select(func.count()).select_from(Membership).where(Membership.user_id == user_id, Membership.active.is_(True))
    )
    if (count or 0) >= maximum:
        _raise("groups_per_user", maximum)


def check_new_member(db: Session, group_id: int) -> None:
    maximum = get_limit("MAX_MEMBERS_PER_GROUP")
    if maximum is None:
        return
    count = db.scalar(
        select(func.count()).select_from(Membership).where(Membership.group_id == group_id, Membership.active.is_(True))
    )
    if (count or 0) >= maximum:
        _raise("members_per_group", maximum)


def check_receipt_space(db: Session, group_id: int, new_bytes: int) -> None:
    maximum = get_limit("MAX_RECEIPT_MB_PER_GROUP")
    if maximum is None:
        return
    used = db.scalar(select(func.coalesce(func.sum(Receipt.bytes), 0)).where(Receipt.group_id == group_id))
    if used + new_bytes > maximum * MEGABYTE:
        _raise("receipt_mb_per_group", maximum)
