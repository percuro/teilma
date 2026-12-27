"""Expenses and payments: entering, changing, deleting and bringing back.

Every member may do all of it with every entry; the history keeps who did what, with the values
before and after. Amounts are calculated here once, stored, and never recalculated by themselves
(docs/calculation.md)."""

from datetime import date, timedelta

from fastapi import status
from sqlalchemy import Select, and_, func, or_, select

from app.errors import AppError
from app.models.entry import (
    KIND_EXPENSE,
    KIND_PAYMENT,
    RATE_ECB,
    RATE_MANUAL,
    RATE_NONE,
    RATE_TOTAL,
    SPLIT_AMOUNTS,
    SPLIT_EQUAL,
    SPLIT_PERCENT,
    Entry,
    EntryPayer,
    EntryShare,
)
from app.schemas.entries import ExpenseBody, ExpenseUpdate, ExpenseWrite, PaymentUpdate, PaymentWrite
from app.services import idempotency
from app.services.access import GroupContext
from app.services.audit_service import record
from app.services.auth_service import utcnow
from app.services.money import MAX_TOTAL, PERCENT_TOTAL, convert, divide, implied_rate, parse_rate
from app.services.rate_service import rate_for

PAGE_SIZE = 50
# An entry may be dated tomorrow (someone further east), not further ahead
MAX_DAYS_AHEAD = 1
EARLIEST = date(2000, 1, 1)


def invalid(code: str, message: str, **params) -> AppError:
    return AppError(status.HTTP_422_UNPROCESSABLE_CONTENT, code, message, **params)


# ---------- Reading ----------


def get(ctx: GroupContext, entry_id: int, kind: str | None = None) -> Entry:
    """The entry, deleted or not."""
    entry = ctx.db.scalar(select(Entry).where(Entry.id == entry_id, Entry.group_id == ctx.group.id))
    if entry is None or (kind is not None and entry.kind != kind):
        raise AppError(status.HTTP_404_NOT_FOUND, "entry_not_found", "Entry not found")
    return entry


def get_live(ctx: GroupContext, entry_id: int, kind: str | None = None) -> Entry:
    entry = get(ctx, entry_id, kind)
    if entry.deleted_at is not None:
        raise AppError(status.HTTP_409_CONFLICT, "entry_deleted", "This entry has been deleted")
    return entry


def read(entry: Entry) -> dict:
    return {
        "id": entry.id,
        "kind": entry.kind,
        "date": entry.date,
        "title": entry.title,
        "note": entry.note,
        "category": entry.category,
        "amount_cents": entry.amount_cents,
        "currency": entry.currency,
        "rate": entry.rate,
        "rate_source": entry.rate_source,
        "rate_date": entry.rate_date,
        "total_cents": entry.total_cents,
        "method": entry.split_method,
        "payers": [
            {"user_id": row.user_id, "amount_cents": row.amount_cents, "total_cents": row.total_cents}
            for row in sorted(entry.payers, key=lambda row: row.user_id)
        ],
        "shares": [
            {"user_id": row.user_id, "value": row.value, "total_cents": row.total_cents}
            for row in sorted(entry.shares, key=lambda row: row.user_id)
        ],
        "receipts": entry.receipts,
        "version": entry.version,
        "recurring_id": entry.recurring_id,
        "source": entry.source,
        "created_by": entry.created_by,
        "created_at": entry.created_at,
        "updated_at": entry.updated_at,
        "deleted_at": entry.deleted_at,
        "deleted_by": entry.deleted_by,
    }


def _cursor(entry: Entry) -> str:
    return f"{entry.date.isoformat()}_{entry.id}"


def _after_cursor(query: Select, cursor: str) -> Select:
    day_text, _, id_text = cursor.partition("_")
    try:
        day, entry_id = date.fromisoformat(day_text), int(id_text)
    except ValueError:
        raise invalid("cursor_invalid", "Unknown page") from None
    return query.where(or_(Entry.date < day, and_(Entry.date == day, Entry.id < entry_id)))


def list_page(
    ctx: GroupContext,
    before: str | None = None,
    text: str | None = None,
    category: str | None = None,
    person: int | None = None,
    limit: int = PAGE_SIZE,
) -> dict:
    """Newest first. ``person``: only what this person paid or has a share in."""
    query = select(Entry).where(Entry.group_id == ctx.group.id, Entry.deleted_at.is_(None))
    if text and (text := text.strip()):
        query = query.where(
            or_(Entry.title.icontains(text, autoescape=True), Entry.note.icontains(text, autoescape=True))
        )
    if category:
        query = query.where(Entry.kind == KIND_EXPENSE, Entry.category == category)
    if person is not None:
        query = query.where(
            or_(Entry.payers.any(EntryPayer.user_id == person), Entry.shares.any(EntryShare.user_id == person))
        )
    if before:
        query = _after_cursor(query, before)
    rows = list(ctx.db.scalars(query.order_by(Entry.date.desc(), Entry.id.desc()).limit(limit + 1)))
    page = rows[:limit]
    return {
        "items": [read(entry) for entry in page],
        "next": _cursor(page[-1]) if len(rows) > limit else None,
        "months": _months(ctx, {entry.date.strftime("%Y-%m") for entry in page}),
    }


def _months(ctx: GroupContext, months: set[str]) -> list[dict]:
    """What a month cost everyone and whoever asks: always the whole month, whatever is shown of it."""
    if not months:
        return []
    month = func.strftime("%Y-%m", Entry.date)
    counted = (Entry.group_id == ctx.group.id, Entry.deleted_at.is_(None), Entry.kind == KIND_EXPENSE)
    totals = dict(
        ctx.db.execute(
            select(month, func.sum(Entry.total_cents)).where(*counted, month.in_(months)).group_by(month)
        ).all()
    )
    mine = dict(
        ctx.db.execute(
            select(month, func.sum(EntryShare.total_cents))
            .join(EntryShare, EntryShare.entry_id == Entry.id)
            .where(*counted, month.in_(months), EntryShare.user_id == ctx.user.id)
            .group_by(month)
        ).all()
    )
    return [
        {"month": name, "total_cents": totals.get(name, 0), "my_share_cents": mine.get(name, 0)}
        for name in sorted(months, reverse=True)
    ]


# ---------- Checking and calculating ----------


def check_date(day: date, today: date) -> None:
    if not EARLIEST <= day <= today + timedelta(days=MAX_DAYS_AHEAD):
        raise invalid("date_out_of_range", "The date is too far away", earliest=EARLIEST.isoformat())


def check_people(ctx: GroupContext, user_ids: set[int], already: set[int] = frozenset()) -> None:
    """Members of the group; someone who left only where they already were."""
    if unknown := user_ids - ctx.member_ids(active_only=True) - already:
        raise invalid("not_a_member", "Only members of the group can take part", user_ids=sorted(unknown))


def _total(ctx: GroupContext, body: ExpenseBody, day: date, entry: Entry) -> None:
    """Fill in rate and total of ``entry`` for the group's currency."""
    group_currency = ctx.group.currency
    kept = (
        entry.rate if entry.rate_source == RATE_ECB and entry.currency == body.currency and entry.date == day else None
    )
    kept_date = entry.rate_date
    entry.rate = entry.rate_date = None
    if body.currency == group_currency:
        entry.rate_source, entry.total_cents = RATE_NONE, body.amount_cents
    elif body.total_cents is not None:
        entry.rate_source, entry.total_cents = RATE_TOTAL, body.total_cents
        entry.rate = implied_rate(body.amount_cents, body.currency, body.total_cents, group_currency)
    else:
        if body.rate is not None:
            entry.rate, entry.rate_source = parse_rate(body.rate), RATE_MANUAL
            if entry.rate is None:
                raise invalid("rate_invalid", "This is not a usable exchange rate")
        elif kept is not None:
            # The rate of an entry stays what it was when it was entered
            entry.rate, entry.rate_date, entry.rate_source = kept, kept_date, RATE_ECB
        else:
            found = rate_for(ctx.db, body.currency, group_currency, day)
            if found is None:
                raise invalid(
                    "rate_unknown", "There is no reference rate for this day; enter one", currency=body.currency
                )
            (entry.rate, entry.rate_date), entry.rate_source = found, RATE_ECB
        entry.total_cents = convert(body.amount_cents, body.currency, entry.rate, group_currency)
    if entry.total_cents < 1:
        raise invalid("amount_too_small", "In the group's currency this is less than the smallest unit")
    if entry.total_cents > MAX_TOTAL:
        raise invalid("amount_too_large", "This amount is too large")


def _weights(body: ExpenseBody) -> dict[int, int]:
    """User id -> weight of the share, checked against the amount."""
    if body.method == SPLIT_EQUAL:
        if any(share.value is not None for share in body.shares):
            raise invalid("split_value_unexpected", "Divided equally there is nothing to enter per person")
        return {share.user_id: 1 for share in body.shares}
    if any(share.value is None for share in body.shares):
        raise invalid("split_value_missing", "Enter a value for everyone who takes part")
    weights = {share.user_id: share.value for share in body.shares}
    entered = sum(weights.values())
    if body.method == SPLIT_AMOUNTS and entered != body.amount_cents:
        raise invalid("split_amounts_sum", "The amounts do not add up", expected=body.amount_cents, entered=entered)
    if body.method == SPLIT_PERCENT and entered != PERCENT_TOTAL:
        raise invalid("split_percent_sum", "The percentages do not add up to 100", entered=entered)
    return weights


def fill_expense(ctx: GroupContext, entry: Entry, body: ExpenseBody, day: date) -> None:
    """Calculate ``body`` into ``entry`` (new or existing). When it is refused, the entry may be half
    filled: whoever goes on using the session has to roll back."""
    already = {row.user_id for row in [*entry.payers, *entry.shares]}
    check_people(ctx, {row.user_id for row in [*body.payers, *body.shares]}, already)
    weights = _weights(body)
    paid = {payer.user_id: payer.amount_cents for payer in body.payers}
    if sum(paid.values()) != body.amount_cents:
        raise invalid(
            "payers_sum", "What was paid does not add up", expected=body.amount_cents, entered=sum(paid.values())
        )
    _total(ctx, body, day, entry)
    entry.kind, entry.date, entry.title, entry.category = KIND_EXPENSE, day, body.title, body.category
    entry.note = (body.note or "").strip() or None
    entry.amount_cents, entry.currency, entry.split_method = body.amount_cents, body.currency, body.method
    _set_people(
        ctx,
        entry,
        {person: (paid[person], cents) for person, cents in divide(entry.total_cents, paid, day).items()},
        {
            person: (None if body.method == SPLIT_EQUAL else weights[person], cents)
            for person, cents in divide(entry.total_cents, weights, day).items()
        },
    )


def _set_people(
    ctx: GroupContext, entry: Entry, payers: dict[int, tuple[int, int]], shares: dict[int, tuple[int | None, int]]
) -> None:
    """Rows are kept where the person stays: replacing one would break the unique constraint."""
    for rows, new, model, field in (
        (entry.payers, payers, EntryPayer, "amount_cents"),
        (entry.shares, shares, EntryShare, "value"),
    ):
        known = {row.user_id: row for row in rows}
        for person, row in known.items():
            if person not in new:
                rows.remove(row)
        for person, (entered, cents) in new.items():
            if (row := known.get(person)) is None:
                row = model(group_id=ctx.group.id, user_id=person)
                rows.append(row)
            setattr(row, field, entered)
            row.total_cents = cents
    if not (
        sum(row.total_cents for row in entry.payers)
        == sum(row.total_cents for row in entry.shares)
        == entry.total_cents
    ):
        raise RuntimeError("payers and shares do not add up to the total")


def _fill_payment(ctx: GroupContext, entry: Entry, body: PaymentWrite) -> None:
    # Someone who left can still settle what is open
    unknown = {body.from_user_id, body.to_user_id} - ctx.member_ids()
    if unknown:
        raise invalid("not_a_member", "Only members of the group can take part", user_ids=sorted(unknown))
    entry.kind, entry.date, entry.title, entry.category = KIND_PAYMENT, body.date, "", "other"
    entry.note = (body.note or "").strip() or None
    entry.amount_cents = entry.total_cents = body.amount_cents
    entry.currency, entry.rate_source, entry.split_method = ctx.group.currency, RATE_NONE, SPLIT_EQUAL
    entry.rate = entry.rate_date = None
    cents = body.amount_cents
    _set_people(ctx, entry, {body.from_user_id: (cents, cents)}, {body.to_user_id: (None, cents)})


# ---------- History ----------


def snapshot(entry: Entry) -> dict:
    """What the history keeps of an entry."""
    data = {
        "kind": entry.kind,
        "date": entry.date.isoformat(),
        "title": entry.title,
        "note": entry.note,
        "category": entry.category,
        "amount_cents": entry.amount_cents,
        "currency": entry.currency,
        "rate": entry.rate,
        "total_cents": entry.total_cents,
        "method": entry.split_method,
        "payers": {str(row.user_id): row.total_cents for row in sorted(entry.payers, key=lambda row: row.user_id)},
        "shares": {str(row.user_id): row.total_cents for row in sorted(entry.shares, key=lambda row: row.user_id)},
    }
    return data


def _headline(entry: Entry) -> dict:
    """Enough to recognise the entry in a list."""
    return {
        "kind": entry.kind,
        "title": entry.title,
        "total_cents": entry.total_cents,
        # The amounts of a change are in it, and it only stands there itself if it changed as well
        "currency": entry.currency,
        **({"from": entry.payers[0].user_id, "to": entry.shares[0].user_id} if entry.kind == KIND_PAYMENT else {}),
    }


def _changes(before: dict, after: dict) -> dict:
    changed = [key for key in after if before[key] != after[key]]
    return {"before": {key: before[key] for key in changed}, "after": {key: after[key] for key in changed}}


# ---------- Changing ----------


def add(ctx: GroupContext, entry: Entry, key: str | None = None, extra: dict | None = None) -> tuple[Entry, bool]:
    """Save a filled, new entry; returns it and whether an earlier request with ``key`` had won."""
    entry.group_id = ctx.group.id
    entry.created_by = ctx.user.id
    ctx.db.add(entry)
    ctx.db.flush()
    record(ctx, "entry", entry.id, "create", {**_headline(entry), **(extra or {}), "after": snapshot(entry)})
    new_id = entry.id
    entry_id = idempotency.commit(ctx, key, "entry", new_id)
    return get(ctx, entry_id), entry_id != new_id


def create_expense(
    ctx: GroupContext, body: ExpenseWrite, today: date, key: str | None = None, source: str | None = None
) -> tuple[Entry, bool]:
    if (earlier := idempotency.previous(ctx, key, "entry")) is not None:
        return get(ctx, earlier), True
    check_date(body.date, today)
    entry = Entry(source=source, payers=[], shares=[])
    fill_expense(ctx, entry, body, body.date)
    return add(ctx, entry, key, {"source": source} if source else None)


def create_payment(ctx: GroupContext, body: PaymentWrite, today: date, key: str | None = None) -> tuple[Entry, bool]:
    if (earlier := idempotency.previous(ctx, key, "entry")) is not None:
        return get(ctx, earlier), True
    check_date(body.date, today)
    entry = Entry(payers=[], shares=[])
    _fill_payment(ctx, entry, body)
    return add(ctx, entry, key)


def changed_meanwhile() -> AppError:
    return AppError(status.HTTP_409_CONFLICT, "changed_meanwhile", "Someone changed this in the meantime")


def update(
    ctx: GroupContext, entry_id: int, body: ExpenseUpdate | PaymentUpdate, today: date
) -> tuple[Entry, dict | None]:
    """Returns the entry and what changed (None: nothing)."""
    entry = get_live(ctx, entry_id, KIND_EXPENSE if isinstance(body, ExpenseUpdate) else KIND_PAYMENT)
    if entry.version != body.version:
        raise changed_meanwhile()
    if body.date != entry.date:
        check_date(body.date, today)
    before = snapshot(entry)
    if isinstance(body, ExpenseUpdate):
        fill_expense(ctx, entry, body, body.date)
    else:
        _fill_payment(ctx, entry, body)
    changes = _changes(before, snapshot(entry))
    if not changes["after"]:
        ctx.db.commit()  # e.g. only how the split was entered
        return entry, None
    _touch(entry)
    record(ctx, "entry", entry.id, "update", {**_headline(entry), **changes})
    ctx.db.commit()
    return entry, changes


def _touch(entry: Entry) -> None:
    """Also makes sure that the entry's own row changes, so that its version counts up."""
    entry.updated_at = utcnow()


def delete(ctx: GroupContext, entry_id: int) -> tuple[Entry, bool]:
    """Deleting twice is fine; returns whether it was deleted now."""
    entry = get(ctx, entry_id)
    if entry.deleted_at is not None:
        return entry, False
    _touch(entry)
    entry.deleted_at, entry.deleted_by = entry.updated_at, ctx.user.id
    record(ctx, "entry", entry.id, "delete", _headline(entry))
    ctx.db.commit()
    return entry, True


def restore(ctx: GroupContext, entry_id: int) -> tuple[Entry, bool]:
    entry = get(ctx, entry_id)
    if entry.deleted_at is None:
        return entry, False
    _touch(entry)
    entry.deleted_at = entry.deleted_by = None
    record(ctx, "entry", entry.id, "restore", _headline(entry))
    ctx.db.commit()
    return entry, True
