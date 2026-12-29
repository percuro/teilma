import json
import secrets
from datetime import date, timedelta

from fastapi import status
from sqlalchemy import delete, func, select, update
from sqlalchemy.orm import Session, aliased

from app.config import get_default_timezone_name, get_invite_expiry_days, get_public_url, is_valid_timezone
from app.errors import AppError
from app.models.api_token import ApiToken
from app.models.audit import AuditEntry
from app.models.entry import Entry, EntryPayer, EntryShare
from app.models.group import GROUP_LINK_USES, ROLE_ADMIN, Group, GroupLink, Invite, Membership
from app.models.idempotency import IdempotencyKey
from app.models.receipt import Receipt
from app.models.recurring import RecurringExpense
from app.models.user import User
from app.schemas.group import DefaultSplit, GroupUpdate
from app.services import receipt_store
from app.services.access import GroupContext
from app.services.audit_service import record
from app.services.auth_service import AuthService, utcnow
from app.services.balance_service import balance_of
from app.services.limits import check_new_group, check_new_member
from app.services.money import PERCENT_TOTAL
from app.services.placeholders import delete_orphans, new_placeholder
from app.services.secret_box import seal, unseal


def groups_of(db: Session, user: User) -> list[dict]:
    everyone = aliased(Membership)
    members = (
        select(func.count())
        .select_from(everyone)
        .where(everyone.group_id == Membership.group_id, everyone.active.is_(True))
        .correlate(Membership)
        .scalar_subquery()
    )
    rows = (
        db.query(Membership, Group, members)
        .join(Group, Group.id == Membership.group_id)
        .filter(Membership.user_id == user.id, Membership.active.is_(True))
        .order_by(Group.name)
        .all()
    )
    return [{"id": group.id, "name": group.name, "role": mine.role, "members": count} for mine, group, count in rows]


def create_group(db: Session, user: User, name: str, currency: str) -> Group:
    check_new_group(db, user.id)
    group = Group(name=name.strip(), currency=currency)
    db.add(group)
    db.flush()
    db.add(Membership(group_id=group.id, user_id=user.id, role=ROLE_ADMIN))
    db.commit()
    db.refresh(group)
    return group


def has_entries(db: Session, group_id: int) -> bool:
    """Deleted ones count: bringing one back must not put it into another currency."""
    return db.scalar(select(Entry.id).where(Entry.group_id == group_id).limit(1)) is not None


def group_read(ctx: GroupContext, today: date) -> dict:
    now = utcnow()
    open_links = {
        row[0]: row[1]
        for row in ctx.db.query(Invite.placeholder_user_id, Invite.expires_at).filter(
            Invite.group_id == ctx.group.id,
            Invite.placeholder_user_id.is_not(None),
            Invite.used_at.is_(None),
            Invite.expires_at > now,
        )
    }
    rows = (
        ctx.db.query(Membership, User)
        .join(User, User.id == Membership.user_id)
        .filter(Membership.group_id == ctx.group.id)
        # The order people were added in: stable, so lists do not jump
        .order_by(Membership.active.desc(), Membership.created_at, Membership.id)
        .all()
    )
    return {
        "id": ctx.group.id,
        "name": ctx.group.name,
        "timezone": ctx.group.timezone,
        "effective_timezone": ctx.group.timezone or get_default_timezone_name(),
        "today": today.isoformat(),
        "currency": ctx.group.currency,
        "currency_locked": has_entries(ctx.db, ctx.group.id),
        "simplify": ctx.group.simplify,
        "default_split": _default_split(ctx.group, {user.id for membership, user in rows if membership.active}),
        "my_role": ctx.membership.role,
        "members": [
            {
                "user_id": user.id,
                "username": user.username,
                "display_name": user.display_name,
                "role": membership.role,
                "active": membership.active,
                "deleted": user.is_deleted,
                "placeholder": user.placeholder,
                "link_expires_at": open_links.get(user.id) if ctx.is_admin else None,
            }
            for membership, user in rows
        ],
    }


def _default_split(group: Group, active: set[int]) -> dict | None:
    if group.default_split is None:
        return None
    split = json.loads(group.default_split)
    # Somebody came or left since: nobody said what holds for the people who are here now
    return {**split, "applies": {share["user_id"] for share in split["shares"]} == active}


def usual_split(group: Group, active: set[int]) -> tuple[str, dict[int, int | None]]:
    """How an expense is divided if nobody says otherwise: the method and a value per person."""
    split = _default_split(group, active)
    if split is None or not split["applies"]:
        return "equal", dict.fromkeys(sorted(active))
    return split["method"], {share["user_id"]: share["value"] for share in split["shares"] if share["value"]}


def _checked_split(ctx: GroupContext, split: DefaultSplit | None) -> str | None:
    """The usual split as it is stored; None when it is the same for everybody."""
    if split is None:
        return None
    values = {share.user_id: share.value for share in split.shares}
    if len(values) != len(split.shares) or set(values) != ctx.member_ids(active_only=True):
        raise AppError(
            status.HTTP_422_UNPROCESSABLE_CONTENT, "split_people", "Give a value for everybody who is in the group"
        )
    if split.method == "percent" and sum(values.values()) != PERCENT_TOTAL:
        raise AppError(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            "split_percent_sum",
            "The percentages do not add up to 100",
            entered=sum(values.values()),
        )
    if not any(values.values()):
        raise AppError(
            status.HTTP_422_UNPROCESSABLE_CONTENT, "split_value_missing", "Somebody has to have a part in it"
        )
    return None if len(set(values.values())) == 1 else split.model_dump_json()


def update_group(ctx: GroupContext, data: GroupUpdate) -> None:
    ctx.require_admin()
    changes: dict = {}
    if data.name is not None:
        ctx.group.name = changes["name"] = data.name.strip()
    if "timezone" in data.model_fields_set:
        if data.timezone is not None and not is_valid_timezone(data.timezone):
            raise AppError(
                status.HTTP_422_UNPROCESSABLE_CONTENT, "timezone_invalid", "Unknown time zone", timezone=data.timezone
            )
        ctx.group.timezone = changes["timezone"] = data.timezone
    if data.currency is not None and data.currency != ctx.group.currency:
        if has_entries(ctx.db, ctx.group.id):
            raise AppError(
                status.HTTP_409_CONFLICT, "currency_locked", "The currency is fixed once the group has entries"
            )
        ctx.group.currency = changes["currency"] = data.currency
    if data.simplify is not None and data.simplify != ctx.group.simplify:
        ctx.group.simplify = changes["simplify"] = data.simplify
    if "default_split" in data.model_fields_set:
        split = _checked_split(ctx, data.default_split)
        if split != ctx.group.default_split:
            ctx.group.default_split = split
            changes["default_split"] = json.loads(split) if split else None
    if changes:
        record(ctx, "group", ctx.group.id, "update", changes)
    ctx.db.commit()


def add_placeholder(ctx: GroupContext, display_name: str) -> int:
    """A person without an account; the admins can send them a personal link later."""
    ctx.require_admin()
    check_new_member(ctx.db, ctx.group.id)
    person = new_placeholder(ctx.db, display_name)
    ctx.db.add(Membership(group_id=ctx.group.id, user_id=person.id))
    record(ctx, "member", person.id, "create", {"display_name": person.display_name, "placeholder": True})
    ctx.db.commit()
    return person.id


def count_admins(db: Session, group_id: int) -> int:
    """Active admins who can act; placeholders cannot."""
    return (
        db.query(Membership)
        .join(User, User.id == Membership.user_id)
        .filter(
            Membership.group_id == group_id,
            Membership.role == ROLE_ADMIN,
            Membership.active.is_(True),
            User.placeholder.is_(False),
        )
        .count()
    )


def update_member(
    ctx: GroupContext, user_id: int, role: str | None, active: bool | None, display_name: str | None = None
) -> None:
    ctx.require_admin()
    membership = (
        ctx.db.query(Membership).filter(Membership.group_id == ctx.group.id, Membership.user_id == user_id).first()
    )
    if membership is None:
        raise AppError(status.HTTP_404_NOT_FOUND, "member_not_found", "Member not found")
    if membership.user.is_deleted and (active or role == ROLE_ADMIN):
        raise AppError(status.HTTP_409_CONFLICT, "member_deleted", "This account has been deleted")
    if display_name is not None and not membership.user.placeholder:
        # People with an account choose their own name
        raise AppError(status.HTTP_409_CONFLICT, "member_has_account", "Only names of people without an account")
    if membership.user.placeholder and role == ROLE_ADMIN:
        raise AppError(status.HTTP_409_CONFLICT, "member_has_no_account", "People without an account cannot be admins")
    if active is False and membership.active:
        _check_settled(ctx, user_id)
        if not membership.user.placeholder:
            # Whoever is taken out does not come back in with the link everybody has
            _remove_link(ctx)
    if active and not membership.active:
        check_new_member(ctx.db, ctx.group.id)
        check_new_group(ctx.db, user_id)
    if display_name is not None:
        membership.user.display_name = display_name.strip()
    if role is not None:
        membership.role = role
    if active is not None:
        membership.active = active
    ctx.db.flush()
    if count_admins(ctx.db, ctx.group.id) == 0:
        ctx.db.rollback()
        raise AppError(status.HTTP_409_CONFLICT, "last_admin", "The group needs at least one admin")
    changes = {"role": role, "active": active}
    if display_name is not None:
        changes["display_name"] = display_name.strip()
    record(ctx, "member", user_id, "update", changes)
    ctx.db.commit()


def _check_settled(ctx: GroupContext, user_id: int) -> None:
    """Nobody disappears with money open: neither what they owe nor what they get."""
    if balance := balance_of(ctx.db, ctx.group.id, user_id):
        raise AppError(
            status.HTTP_409_CONFLICT, "member_has_balance", "Settle this balance first", balance_cents=balance
        )


def leave(ctx: GroupContext) -> None:
    """The logged-in person leaves the group by themselves."""
    _check_settled(ctx, ctx.user.id)
    ctx.membership.active = False
    ctx.db.flush()
    if count_admins(ctx.db, ctx.group.id) == 0:
        ctx.db.rollback()
        raise AppError(status.HTTP_409_CONFLICT, "last_admin", "The group needs at least one admin")
    record(ctx, "member", ctx.user.id, "update", {"role": None, "active": False})
    ctx.db.commit()


def placeholder_of(ctx: GroupContext, user_id: int) -> User:
    """An active member without an account (for a personal link)."""
    membership = (
        ctx.db.query(Membership).filter(Membership.group_id == ctx.group.id, Membership.user_id == user_id).first()
    )
    if membership is None or not membership.user.placeholder:
        raise AppError(status.HTTP_404_NOT_FOUND, "member_not_found", "Member not found")
    if not membership.active:
        raise AppError(status.HTTP_409_CONFLICT, "member_inactive", "Add the person to the group again first")
    return membership.user


def _withdraw_invite(ctx: GroupContext, token: str) -> None:
    """Before another link takes its place. Who came in with it already does not get a second one to pass on."""
    earlier = (Invite.token_hash == AuthService.hash_token(token), Invite.group_id == ctx.group.id)
    if ctx.db.execute(delete(Invite).where(*earlier, Invite.used_at.is_(None))).rowcount:
        return
    if ctx.db.scalar(select(Invite.id).where(*earlier)) is not None:
        raise AppError(status.HTTP_409_CONFLICT, "invite_used", "Somebody already came in with this link")


def create_invite(
    ctx: GroupContext,
    placeholder_user_id: int | None = None,
    email: str | None = None,
    valid_for: timedelta | None = None,
    instead_of: str | None = None,
) -> dict:
    """One-time link into the group: PUBLIC_URL/invite#<token> (the token never reaches server logs).

    With placeholder_user_id it is a personal link: whoever uses it becomes that member. With
    instead_of (the token of an earlier link) that one stops working.
    """
    ctx.require_admin()
    if instead_of is not None:
        _withdraw_invite(ctx, instead_of)
    if placeholder_user_id is not None:
        placeholder_of(ctx, placeholder_user_id)
        # Only the newest personal link of a person works
        ctx.db.execute(
            delete(Invite).where(Invite.placeholder_user_id == placeholder_user_id, Invite.used_at.is_(None))
        )
    token = secrets.token_urlsafe(32)
    expires_at = utcnow() + (valid_for or timedelta(days=get_invite_expiry_days()))
    invite = Invite(
        group_id=ctx.group.id,
        token_hash=AuthService.hash_token(token),
        created_by=ctx.user.id,
        expires_at=expires_at,
        placeholder_user_id=placeholder_user_id,
        email=email,
    )
    ctx.db.add(invite)
    ctx.db.flush()
    record(ctx, "invite", invite.id, "create", {"member": placeholder_user_id} if placeholder_user_id else None)
    ctx.db.commit()
    return {"url": f"{get_public_url()}/invite#{token}", "token": token, "expires_at": expires_at}


def read_link(ctx: GroupContext) -> dict:
    """The link everybody can join with (admins only)."""
    ctx.require_admin()
    link = ctx.db.scalar(select(GroupLink).where(GroupLink.group_id == ctx.group.id))
    if link is None or link.expires_at <= utcnow() or link.uses >= GROUP_LINK_USES:
        return {"url": None, "expires_at": None, "uses": None, "max_uses": GROUP_LINK_USES}
    token = unseal(link.token_sealed)
    return {
        "url": f"{get_public_url()}/invite#{token}" if token else None,
        "expires_at": link.expires_at,
        "uses": link.uses,
        "max_uses": GROUP_LINK_USES,
    }


def create_link(ctx: GroupContext) -> dict:
    """A new link for everybody; the one before stops working."""
    ctx.require_admin()
    ctx.db.execute(delete(GroupLink).where(GroupLink.group_id == ctx.group.id))
    token = secrets.token_urlsafe(32)
    link = GroupLink(
        group_id=ctx.group.id,
        token_hash=AuthService.hash_token(token),
        token_sealed=seal(token),
        created_by=ctx.user.id,
        expires_at=utcnow() + timedelta(days=get_invite_expiry_days()),
    )
    ctx.db.add(link)
    ctx.db.flush()
    record(ctx, "link", link.id, "create")
    ctx.db.commit()
    return read_link(ctx)


def _remove_link(ctx: GroupContext) -> None:
    link = ctx.db.scalar(select(GroupLink).where(GroupLink.group_id == ctx.group.id))
    if link is not None:
        record(ctx, "link", link.id, "delete")
        ctx.db.delete(link)


def withdraw_link(ctx: GroupContext) -> None:
    """Withdrawing twice is fine."""
    ctx.require_admin()
    _remove_link(ctx)
    ctx.db.commit()


def delete_group_data(db: Session, group_id: int) -> None:
    """Delete a group with everything in it, children first (the caller commits).

    Explicit order instead of relying on ON DELETE CASCADE: every table that belongs to a
    group is listed here, so a new one cannot be forgotten silently
    (tests/test_isolation.py checks the list against the models).
    """
    member_ids = list(db.scalars(select(Membership.user_id).where(Membership.group_id == group_id)))
    # Keys that enter expenses reach only this group
    db.execute(delete(ApiToken).where(ApiToken.group_id == group_id))
    # …the overview's key reaches all of its owner's, and only stops letting people into this one
    db.execute(update(ApiToken).where(ApiToken.invite_group_id == group_id).values(invite_group_id=None))
    db.execute(delete(Receipt).where(Receipt.group_id == group_id))
    receipt_store.remove_after_commit(db, group_id=group_id)
    db.execute(delete(EntryPayer).where(EntryPayer.group_id == group_id))
    db.execute(delete(EntryShare).where(EntryShare.group_id == group_id))
    db.execute(delete(Entry).where(Entry.group_id == group_id))
    db.execute(delete(RecurringExpense).where(RecurringExpense.group_id == group_id))
    db.execute(delete(AuditEntry).where(AuditEntry.group_id == group_id))
    db.execute(delete(IdempotencyKey).where(IdempotencyKey.group_id == group_id))
    db.execute(delete(Invite).where(Invite.group_id == group_id))
    db.execute(delete(GroupLink).where(GroupLink.group_id == group_id))
    db.execute(delete(Membership).where(Membership.group_id == group_id))
    db.execute(delete(Group).where(Group.id == group_id))
    delete_orphans(db, member_ids)


def delete_group(ctx: GroupContext, confirm_name: str) -> None:
    ctx.require_admin()
    if confirm_name.strip() != ctx.group.name.strip():
        raise AppError(
            status.HTTP_422_UNPROCESSABLE_CONTENT, "group_name_mismatch", "The name does not match the group"
        )
    delete_group_data(ctx.db, ctx.group.id)
    ctx.db.commit()
