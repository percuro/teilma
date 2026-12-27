"""Recurring expenses: entered by themselves on each of their dates.

A loop in the app (app/web.py) calls ``run_due`` once a minute; "today" is the day of the group's
time zone. Dates missed while the app was not running are entered afterwards with their own date.
The entry and the step to the next date are one transaction, so a crash in between neither loses
nor repeats one. What cannot be entered as it is (someone in it has left, there is no exchange
rate) is paused, and the group is told; nothing is guessed."""

import json
import logging
from datetime import UTC, date, datetime, timedelta

from fastapi import status
from pydantic import ValidationError
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session
from sqlalchemy.orm.exc import StaleDataError

from app.config import get_default_timezone_name, get_zone
from app.db.database import SessionLocal
from app.errors import AppError
from app.models.entry import Entry
from app.models.group import Group, Membership
from app.models.recurring import (
    PAUSED_BY_HAND,
    PAUSED_INVALID,
    PAUSED_NO_RATE,
    PAUSED_PERSON_LEFT,
    RecurringExpense,
)
from app.models.user import User
from app.schemas.entries import ExpenseBody
from app.schemas.recurring import RecurringUpdate, RecurringWrite
from app.services import entry_service, notification_service, push
from app.services.access import GroupContext
from app.services.audit_service import record
from app.services.auth_service import utcnow
from app.services.push import Message, Target
from app.services.rate_service import MAX_AGE_DAYS
from app.services.schedule import next_after, occurrences

logger = logging.getLogger(__name__)

# A year of weekly dates; whatever is left follows a minute later
MAX_PER_RUN = 60
MAX_PER_GROUP = 200
MAX_DAYS_BACK = 366
MAX_DAYS_AHEAD = 5 * 366


# ---------- Reading ----------


def get(ctx: GroupContext, recurring_id: int) -> RecurringExpense:
    found = ctx.db.scalar(
        select(RecurringExpense).where(RecurringExpense.id == recurring_id, RecurringExpense.group_id == ctx.group.id)
    )
    if found is None:
        raise AppError(status.HTTP_404_NOT_FOUND, "recurring_not_found", "Recurring expense not found")
    return found


def read(recurring: RecurringExpense, today: date) -> dict:
    missed = 0
    if recurring.paused_at is not None and recurring.next_on is not None:
        for day in occurrences(recurring.starts_on, recurring.unit, recurring.every, recurring.ends_on):
            if day > today:
                break
            missed += day >= recurring.next_on
    return {
        "id": recurring.id,
        "expense": json.loads(recurring.template),
        "unit": recurring.unit,
        "every": recurring.every,
        "starts_on": recurring.starts_on,
        "ends_on": recurring.ends_on,
        "next_on": recurring.next_on,
        "paused_at": recurring.paused_at,
        "pause_reason": recurring.pause_reason,
        "missed": missed,
        "version": recurring.version,
        "created_by": recurring.created_by,
        "created_at": recurring.created_at,
    }


def list_all(ctx: GroupContext) -> list[RecurringExpense]:
    query = select(RecurringExpense).where(RecurringExpense.group_id == ctx.group.id)
    # The next one first, what has ended last
    return list(ctx.db.scalars(query.order_by(RecurringExpense.next_on.asc().nulls_last(), RecurringExpense.id)))


def _title(recurring: RecurringExpense) -> str:
    return json.loads(recurring.template)["title"]


def _facts(recurring: RecurringExpense) -> dict:
    """What the history shows of it."""
    template = json.loads(recurring.template)
    return {
        "title": template["title"],
        "amount_cents": template["amount_cents"],
        "currency": template["currency"],
        "unit": recurring.unit,
        "every": recurring.every,
        "starts_on": recurring.starts_on.isoformat(),
        "ends_on": recurring.ends_on.isoformat() if recurring.ends_on else None,
    }


# ---------- Entering ----------


def _already_entered(db: Session, recurring: RecurringExpense, day: date) -> bool:
    query = select(Entry.id).where(Entry.recurring_id == recurring.id, Entry.recurring_on == day)
    return db.scalar(query) is not None


def _pause(ctx: GroupContext, recurring: RecurringExpense, reason: str) -> None:
    recurring.paused_at, recurring.pause_reason = utcnow(), reason
    record(ctx, "recurring", recurring.id, "pause", {"title": _title(recurring), "reason": reason})
    ctx.db.commit()


def enter_due(ctx: GroupContext, recurring: RecurringExpense, today: date) -> list[Entry]:
    """Enter every date up to ``today``. Commits each one; may end paused."""
    entered: list[Entry] = []
    while (
        recurring.paused_at is None
        and recurring.next_on is not None
        and recurring.next_on <= today
        and len(entered) < MAX_PER_RUN
    ):
        day = recurring.next_on
        following = next_after(recurring.starts_on, recurring.unit, recurring.every, recurring.ends_on, day)
        if _already_entered(ctx.db, recurring, day):
            recurring.next_on = following
            ctx.db.commit()
            continue
        entry = Entry(recurring_id=recurring.id, recurring_on=day, payers=[], shares=[])
        try:
            entry_service.fill_expense(ctx, entry, ExpenseBody.model_validate_json(recurring.template), day)
        except ValidationError:
            _pause(ctx, recurring, PAUSED_INVALID)
        except AppError as error:
            if error.code == "rate_unknown" and (today - day).days <= MAX_AGE_DAYS:
                # Not fetched yet; the next run tries again
                break
            reasons = {"rate_unknown": PAUSED_NO_RATE, "not_a_member": PAUSED_PERSON_LEFT}
            _pause(ctx, recurring, reasons.get(error.code, PAUSED_INVALID))
        else:
            recurring.next_on = following
            entered.append(entry_service.add(ctx, entry, extra={"recurring": True})[0])
    return entered


def _probe(ctx: GroupContext, body: ExpenseBody, day: date) -> None:
    """Refuse now what could not be entered later."""
    entry_service.fill_expense(ctx, Entry(payers=[], shares=[]), body, day)


# ---------- Changing ----------


def _check_dates(body: RecurringWrite, today: date) -> None:
    earliest, latest = today - timedelta(days=MAX_DAYS_BACK), today + timedelta(days=MAX_DAYS_AHEAD)
    if not earliest <= body.starts_on <= latest:
        raise entry_service.invalid("date_out_of_range", "The date is too far away", earliest=earliest.isoformat())


def create(ctx: GroupContext, body: RecurringWrite, today: date) -> tuple[RecurringExpense, list[Entry]]:
    """Returns it and what was entered right away."""
    _check_dates(body, today)
    count = ctx.db.scalar(select(func.count()).where(RecurringExpense.group_id == ctx.group.id))
    if count >= MAX_PER_GROUP:
        raise AppError(status.HTTP_409_CONFLICT, "too_many_recurring", "There are too many recurring expenses")
    _probe(ctx, body.expense, min(body.starts_on, today))
    recurring = RecurringExpense(
        group_id=ctx.group.id,
        template=body.expense.model_dump_json(),
        unit=body.unit,
        every=body.every,
        starts_on=body.starts_on,
        ends_on=body.ends_on,
        next_on=body.starts_on,
        created_by=ctx.user.id,
    )
    ctx.db.add(recurring)
    ctx.db.flush()
    record(ctx, "recurring", recurring.id, "create", _facts(recurring))
    ctx.db.commit()
    return recurring, enter_due(ctx, recurring, today)


def _next_on(ctx: GroupContext, recurring: RecurringExpense, body: RecurringWrite, today: date) -> date | None:
    """The next date after the rhythm has changed. Only what was already waiting is entered for the
    past: moving the rent from the 1st to the 15th does not enter this month's a second time."""
    last = ctx.db.scalar(select(func.max(Entry.recurring_on)).where(Entry.recurring_id == recurring.id))
    if last is None and recurring.next_on == recurring.starts_on:
        return body.starts_on
    after = min(recurring.next_on or today, today) - timedelta(days=1)
    return next_after(body.starts_on, body.unit, body.every, body.ends_on, max(after, last) if last else after)


def update(
    ctx: GroupContext, recurring_id: int, body: RecurringUpdate, today: date
) -> tuple[RecurringExpense, list[Entry]]:
    recurring = get(ctx, recurring_id)
    if recurring.version != body.version:
        raise entry_service.changed_meanwhile()
    if body.starts_on != recurring.starts_on:
        _check_dates(body, today)
    before = _facts(recurring)
    rhythm = (body.starts_on, body.unit, body.every, body.ends_on)
    if rhythm != (recurring.starts_on, recurring.unit, recurring.every, recurring.ends_on):
        recurring.next_on = _next_on(ctx, recurring, body, today)
        recurring.starts_on, recurring.unit, recurring.every, recurring.ends_on = rhythm
    if (template := body.expense.model_dump_json()) != recurring.template:
        _probe(ctx, body.expense, min(recurring.next_on or today, today))
        recurring.template = template
    if ctx.db.is_modified(recurring):
        after = _facts(recurring)
        changed = [key for key in after if before[key] != after[key]]
        diff = {"before": {key: before[key] for key in changed}, "after": {key: after[key] for key in changed}}
        record(
            ctx, "recurring", recurring.id, "update", {"title": after["title"], "currency": after["currency"], **diff}
        )
        ctx.db.commit()
    return recurring, enter_due(ctx, recurring, today)


def pause(ctx: GroupContext, recurring_id: int) -> RecurringExpense:
    recurring = get(ctx, recurring_id)
    if recurring.paused_at is None:
        _pause(ctx, recurring, PAUSED_BY_HAND)
    return recurring


def resume(ctx: GroupContext, recurring_id: int, catch_up: bool, today: date) -> tuple[RecurringExpense, list[Entry]]:
    recurring = get(ctx, recurring_id)
    if recurring.paused_at is None:
        return recurring, []
    if not catch_up and recurring.next_on is not None and recurring.next_on < today:
        recurring.next_on = next_after(
            recurring.starts_on, recurring.unit, recurring.every, recurring.ends_on, today - timedelta(days=1)
        )
    try:
        body = ExpenseBody.model_validate_json(recurring.template)
    except ValidationError:
        raise AppError(status.HTTP_409_CONFLICT, "recurring_invalid", "Change this expense first") from None
    _probe(ctx, body, min(recurring.next_on or today, today))
    recurring.paused_at = recurring.pause_reason = None
    record(ctx, "recurring", recurring.id, "resume", {"title": _title(recurring)})
    ctx.db.commit()
    return recurring, enter_due(ctx, recurring, today)


def delete(ctx: GroupContext, recurring_id: int) -> None:
    """What it has entered stays."""
    recurring = get(ctx, recurring_id)
    record(ctx, "recurring", recurring.id, "delete", _facts(recurring))
    ctx.db.delete(recurring)
    ctx.db.commit()


# ---------- The run ----------


def items_for(
    ctx: GroupContext, recurring: RecurringExpense, entered: list[Entry], now: datetime
) -> list[tuple[Target, Message]]:
    """Messages after entering. Several dates at once (after a pause) are one message, about the last."""
    items = []
    if entered:
        event = notification_service.RECURRING
        items += notification_service.entry_items(ctx.db, ctx.group, entered[-1], event, None, now)
    if recurring.pause_reason not in (None, PAUSED_BY_HAND):
        items += notification_service.paused_items(ctx.db, ctx.group, recurring, _title(recurring), now)
    return items


def _context(db: Session, recurring: RecurringExpense) -> GroupContext:
    """Acts as whoever set it up, also if they have left the group since."""
    group, user = db.get_one(Group, recurring.group_id), db.get_one(User, recurring.created_by)
    membership = db.scalar(select(Membership).where(Membership.group_id == group.id, Membership.user_id == user.id))
    return GroupContext(db=db, user=user, group=group, membership=membership)


def run_due(db: Session, now: datetime) -> list[tuple[Target, Message]]:
    """Enter what is due in all groups; returns the messages to send."""
    # Nowhere on earth is it later than tomorrow in UTC
    latest = now.astimezone(UTC).date() + timedelta(days=1)
    due = select(RecurringExpense.id).where(RecurringExpense.paused_at.is_(None), RecurringExpense.next_on <= latest)
    items: list[tuple[Target, Message]] = []
    for recurring_id in list(db.scalars(due.order_by(RecurringExpense.id))):
        try:
            recurring = db.get(RecurringExpense, recurring_id)
            if recurring is None:
                continue
            ctx = _context(db, recurring)
            zone = get_zone(ctx.group.timezone or get_default_timezone_name())
            entered = enter_due(ctx, recurring, now.astimezone(zone).date())
            items += items_for(ctx, recurring, entered, now)
        except (StaleDataError, IntegrityError):
            # Someone changed it at this moment; the next run sees the new state
            db.rollback()
            logger.info("Recurring expense %s was changed during the run", recurring_id)
        except Exception:
            # One broken rule must not keep the others from being entered
            db.rollback()
            logger.exception("Recurring expense %s failed", recurring_id)
    return items


def run_scheduled() -> None:
    """One round of the loop, with its own database session."""
    with SessionLocal() as db:
        items = run_due(db, datetime.now(UTC))
        if items:
            push.deliver(db, items)
