"""Which push notifications go to whom: everyone who takes part in an entry, except whoever just
entered, changed or deleted it. Members without an account never receive anything.

The messages are built while the request (or the run of the recurring expenses) still has the data
and are sent afterwards; if sending fails, nobody waits for it."""

import json
import logging
from collections.abc import Callable
from datetime import UTC, datetime

from fastapi import BackgroundTasks
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.config import get_push_settings
from app.models.entry import KIND_PAYMENT, Entry
from app.models.group import Group, Membership
from app.models.push import PushSubscription
from app.models.recurring import PAUSED_NO_RATE, PAUSED_PERSON_LEFT, RecurringExpense
from app.models.user import User, UserSession
from app.schemas.notifications import NotifySettings
from app.services import push
from app.services.mail_texts import pick_locale
from app.services.money import amount_text
from app.services.push import Message, Target

logger = logging.getLogger(__name__)

CREATED = "created"
CHANGED = "changed"
DELETED = "deleted"
RESTORED = "restored"
# Entered by itself
RECURRING = "recurring"

SYMBOLS = {"EUR": "€", "USD": "$", "GBP": "£"}


def settings_of(user: User) -> NotifySettings:
    if not user.notify:
        return NotifySettings()
    try:
        return NotifySettings.model_validate_json(user.notify)
    except ValueError:
        return NotifySettings()


def store_settings(db: Session, user: User, settings: NotifySettings) -> None:
    user.notify = settings.model_dump_json()
    db.commit()


def naive_utc(now: datetime) -> datetime:
    return now.astimezone(UTC).replace(tzinfo=None) if now.tzinfo else now


# --- Texts --------------------------------------------------------------------


def _test_text(locale: str) -> tuple[str, str]:
    if locale == "de":
        return "Mitteilungen funktionieren", "So sehen Mitteilungen auf diesem Gerät aus."
    return "Notifications work", "This is how they look on this device."


def money_text(cents: int, currency: str, locale: str) -> str:
    """1.234,50 € in German, €1,234.50 in English; without a symbol the currency's code."""
    whole, _, rest = amount_text(cents, currency).partition(".")
    symbol = SYMBOLS.get(currency)
    if locale == "de":
        number = f"{int(whole):,}".replace(",", ".") + (f",{rest}" if rest else "")
        return f"{number}\N{NO-BREAK SPACE}{symbol or currency}"
    number = f"{int(whole):,}" + (f".{rest}" if rest else "")
    return f"{symbol}{number}" if symbol else f"{currency}\N{NO-BREAK SPACE}{number}"


def _expense_text(
    locale: str, event: str, entry: Entry, currency: str, actor: str, share: int | None
) -> tuple[str, str]:
    amount = money_text(entry.amount_cents, entry.currency, locale)
    if locale == "de":
        mine = "du bist nicht beteiligt" if share is None else f"dein Anteil {money_text(share, currency, locale)}"
        title, what = {
            CREATED: ("Neue Ausgabe", f"{actor} hat „{entry.title}“ eingetragen"),
            CHANGED: ("Ausgabe geändert", f"{actor} hat „{entry.title}“ geändert"),
            DELETED: ("Ausgabe gelöscht", f"{actor} hat „{entry.title}“ gelöscht"),
            RESTORED: ("Ausgabe wieder da", f"{actor} hat „{entry.title}“ zurückgeholt"),
            RECURRING: ("Wiederkehrende Ausgabe", f"„{entry.title}“ ist eingetragen"),
        }[event]
    else:
        mine = "you are not part of it" if share is None else f"your share {money_text(share, currency, locale)}"
        title, what = {
            CREATED: ("New expense", f"{actor} added “{entry.title}”"),
            CHANGED: ("Expense changed", f"{actor} changed “{entry.title}”"),
            DELETED: ("Expense deleted", f"{actor} deleted “{entry.title}”"),
            RESTORED: ("Expense is back", f"{actor} brought back “{entry.title}”"),
            RECURRING: ("Recurring expense", f"“{entry.title}” has been entered"),
        }[event]
    return title, f"{what}: {amount}." if event == DELETED else f"{what}: {amount}, {mine}."


def _payment_text(
    locale: str, event: str, entry: Entry, actor: str, names: dict[int, str], user_id: int
) -> tuple[str, str]:
    giver, receiver = entry.payers[0].user_id, entry.shares[0].user_id
    amount = money_text(entry.total_cents, entry.currency, locale)
    if locale == "de":
        title, verb = {
            CREATED: ("Zahlung eingetragen", "eingetragen"),
            CHANGED: ("Zahlung geändert", "geändert"),
            DELETED: ("Zahlung gelöscht", "gelöscht"),
            RESTORED: ("Zahlung wieder da", "zurückgeholt"),
        }[event]
        to = "dich" if receiver == user_id else names[receiver]
        return title, f"{actor} hat {verb}: {amount} von {'dir' if giver == user_id else names[giver]} an {to}."
    title, verb = {
        CREATED: ("Payment recorded", "recorded"),
        CHANGED: ("Payment changed", "changed"),
        DELETED: ("Payment deleted", "deleted"),
        RESTORED: ("Payment is back", "brought back"),
    }[event]
    to = "you" if receiver == user_id else names[receiver]
    return title, f"{actor} {verb} {amount} from {'you' if giver == user_id else names[giver]} to {to}."


def _paused_text(locale: str, title: str, reason: str) -> tuple[str, str]:
    if locale == "de":
        why = {
            PAUSED_PERSON_LEFT: "Jemand davon ist nicht mehr in der Gruppe",
            PAUSED_NO_RATE: "Es gibt keinen Wechselkurs dafür",
        }.get(reason, "Sie lässt sich so nicht mehr eintragen")
        return "Wiederkehrende Ausgabe pausiert", f"„{title}“: {why}. Bitte ansehen."
    why = {
        PAUSED_PERSON_LEFT: "Someone in it is no longer in the group",
        PAUSED_NO_RATE: "There is no exchange rate for it",
    }.get(reason, "It can no longer be entered like this")
    return "Recurring expense paused", f"“{title}”: {why}. Please have a look."


def _titled(title: str, group: Group, groups: int) -> str:
    """Someone in more than one group is told which one."""
    return f"{title} · {group.name}" if groups > 1 else title


# --- Recipients ---------------------------------------------------------------


def _subscriptions(db: Session, user_ids: list[int], now: datetime) -> dict[int, list[PushSubscription]]:
    """Subscriptions of logins that are still valid."""
    if not user_ids:
        return {}
    rows = db.scalars(
        select(PushSubscription)
        .join(UserSession, UserSession.id == PushSubscription.session_id)
        .where(PushSubscription.user_id.in_(user_ids), UserSession.expires_at > naive_utc(now))
    )
    found: dict[int, list[PushSubscription]] = {}
    for row in rows:
        found.setdefault(row.user_id, []).append(row)
    return found


def _messages(
    subscriptions: dict[int, list[PushSubscription]], user: User, build: Callable[[str], Message]
) -> list[tuple[Target, Message]]:
    return [
        (push.target_of(subscription), build(pick_locale(user.locale, subscription.locale)))
        for subscription in subscriptions.get(user.id, [])
    ]


def deliver_later(background: BackgroundTasks, db: Session, items: list[tuple[Target, Message]]) -> None:
    if not items:
        return
    bind = db.get_bind()

    def run() -> None:
        with Session(bind=bind) as session:
            push.deliver(session, items)

    background.add_task(run)


def _members(db: Session, user_ids: list[int]) -> dict[int, list[User]]:
    """Group id -> the active members among ``user_ids``."""
    rows = db.execute(
        select(Membership.group_id, User)
        .join(User, User.id == Membership.user_id)
        .where(
            Membership.user_id.in_(user_ids),
            Membership.active.is_(True),
            User.is_active.is_(True),
            User.deleted_at.is_(None),
            User.placeholder.is_(False),
        )
        .order_by(Membership.group_id, Membership.id)
    ).all()
    found: dict[int, list[User]] = {}
    for group_id, user in rows:
        found.setdefault(group_id, []).append(user)
    return found


# --- Events -------------------------------------------------------------------


def push_test_items(db: Session, user: User, session_id: int, now: datetime) -> list[tuple[Target, Message]]:
    """A test message to this device only."""
    subscriptions = [s for s in _subscriptions(db, [user.id], now).get(user.id, []) if s.session_id == session_id]
    items = []
    for subscription in subscriptions:
        title, body = _test_text(pick_locale(user.locale, subscription.locale))
        items.append((push.target_of(subscription), Message(title, body, "/profile", "test")))
    return items


def _items_for(
    db: Session,
    group: Group,
    user_ids: set[int],
    switch: str,
    build: Callable[[str, int], tuple[str, str]],
    path: str,
    tag: str,
    now: datetime,
) -> list[tuple[Target, Message]]:
    """``build(locale, user id)`` for everyone who wants to hear about ``switch``."""
    if not user_ids or get_push_settings() is None:
        return []
    members = _members(db, sorted(user_ids))
    recipients = [user for user in members.get(group.id, []) if getattr(settings_of(user), switch)]
    subscriptions = _subscriptions(db, [user.id for user in recipients], now)
    items: list[tuple[Target, Message]] = []
    for user in recipients:
        groups = sum(1 for users in members.values() if user in users)

        def message(locale: str, user=user, groups=groups) -> Message:
            title, body = build(locale, user.id)
            return Message(_titled(title, group, groups), body, path, tag)

        items += _messages(subscriptions, user, message)
    return items


def people_of(entry: Entry) -> set[int]:
    return {row.user_id for row in [*entry.payers, *entry.shares]}


def entry_items(
    db: Session,
    group: Group,
    entry: Entry,
    event: str,
    actor: User | None,
    now: datetime,
    before: set[int] = frozenset(),
) -> list[tuple[Target, Message]]:
    """``before``: who was part of the entry until this change. ``actor`` is None for what the app
    entered by itself; then everyone in it is told."""
    if get_push_settings() is None:
        return []
    people = people_of(entry) | before
    name = actor.display_name if actor else ""
    if entry.kind == KIND_PAYMENT:
        names = dict(db.execute(select(User.id, User.display_name).where(User.id.in_(people))).tuples().all())

        def build(locale: str, user_id: int) -> tuple[str, str]:
            return _payment_text(locale, event, entry, name, names, user_id)

        switch = "payments" if event == CREATED else "changes"
    else:
        shares = {row.user_id: row.total_cents for row in entry.shares}
        payers = {row.user_id for row in entry.payers}

        def build(locale: str, user_id: int) -> tuple[str, str]:
            # Whoever only paid has a share of 0
            share = shares.get(user_id, 0 if user_id in payers else None)
            return _expense_text(locale, event, entry, group.currency, name, share)

        switch = {CREATED: "expenses", RECURRING: "recurring"}.get(event, "changes")
    if actor is not None:
        people = people - {actor.id}
    path = f"/g/{group.id}/history" if event == DELETED else f"/g/{group.id}/entries/{entry.id}"
    return _items_for(db, group, people, switch, build, path, f"entry-{entry.id}", now)


def paused_items(
    db: Session, group: Group, recurring: RecurringExpense, title: str, now: datetime
) -> list[tuple[Target, Message]]:
    """To everyone in the group: anyone can put it right."""
    everyone = set(
        db.scalars(select(Membership.user_id).where(Membership.group_id == group.id, Membership.active.is_(True)))
    )
    return _items_for(
        db,
        group,
        everyone,
        "recurring",
        lambda locale, _user_id: _paused_text(locale, title, recurring.pause_reason or ""),
        f"/g/{group.id}/recurring",
        f"recurring-{recurring.id}",
        now,
    )


def export_rows(db: Session, user: User) -> dict:
    """For "my data": the settings and which devices receive notifications."""
    rows = db.scalars(select(PushSubscription).where(PushSubscription.user_id == user.id))
    return {
        "settings": json.loads(settings_of(user).model_dump_json()),
        "devices": [
            {
                "created_at": row.created_at.isoformat(),
                "last_success_at": row.last_success_at.isoformat() if row.last_success_at else None,
                "push_service": row.endpoint.split("/")[2],
            }
            for row in rows
        ],
    }
