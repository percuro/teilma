"""Starting a group with what it kept somewhere else.

The browser reads the file (frontend/src/lib/splitwise.ts) and sends entries; here they are checked
and calculated like any other. All of it or nothing, and only as long as the group has no entries:
sent twice, the second time is refused, and nothing gets mixed up with what somebody entered here.
"""

from datetime import date

from fastapi import status
from sqlalchemy import update

from app.errors import AppError
from app.models.entry import SPLIT_AMOUNTS, SPLIT_EQUAL, Entry
from app.models.group import Group, Membership
from app.schemas.entries import ExpenseBody, PayerWrite, PaymentWrite, ShareWrite
from app.schemas.imports import ImportEntry, ImportWrite
from app.services import entry_service
from app.services.access import GroupContext
from app.services.audit_service import record
from app.services.group_service import has_entries
from app.services.limits import check_new_member
from app.services.placeholders import new_placeholder


def import_entries(ctx: GroupContext, data: ImportWrite, today: date) -> dict:
    ctx.require_admin()
    # Writing first: a second request waits here, and then sees the entries of the first one
    ctx.db.execute(update(Group).where(Group.id == ctx.group.id).values(currency=data.currency))
    if has_entries(ctx.db, ctx.group.id):
        ctx.db.rollback()
        raise AppError(status.HTTP_409_CONFLICT, "group_has_entries", "Only a group without entries can take over some")
    ctx.db.refresh(ctx.group)
    try:
        people, added = _people(ctx, data)
        for item in data.entries:
            entry_service.check_date(item.date, today)
            entry = Entry(source=data.source, payers=[], shares=[], group_id=ctx.group.id, created_by=ctx.user.id)
            _fill(ctx, entry, item, people)
            ctx.db.add(entry)
        ctx.db.flush()
    except AppError:
        ctx.db.rollback()
        raise
    record(
        ctx,
        "group",
        ctx.group.id,
        "import",
        {"source": data.source, "entries": len(data.entries), "people": added, "currency": data.currency},
    )
    ctx.db.commit()
    return {"entries": len(data.entries), "people": added}


def _people(ctx: GroupContext, data: ImportWrite) -> tuple[list[int], int]:
    """The user ids behind the people of the file, and how many of them are new."""
    entry_service.check_people(ctx, {person.user_id for person in data.people if person.user_id is not None})
    ids: list[int] = []
    added = 0
    for person in data.people:
        if person.user_id is not None:
            ids.append(person.user_id)
            continue
        check_new_member(ctx.db, ctx.group.id)
        placeholder = new_placeholder(ctx.db, person.name)
        ctx.db.add(Membership(group_id=ctx.group.id, user_id=placeholder.id))
        ctx.db.flush()
        record(ctx, "member", placeholder.id, "create", {"display_name": placeholder.display_name, "placeholder": True})
        ids.append(placeholder.id)
        added += 1
    return ids, added


def _fill(ctx: GroupContext, entry: Entry, item: ImportEntry, people: list[int]) -> None:
    payers = [(people[person], cents) for person, cents in item.payers]
    shares = [(people[person], cents) for person, cents in item.shares]
    if item.kind == "payment":
        body = PaymentWrite(
            date=item.date, from_user_id=payers[0][0], to_user_id=shares[0][0], amount_cents=payers[0][1]
        )
        entry_service.fill_payment(ctx, entry, body)
        return
    # The same for everybody reads better as "equally", and comes to the same cents
    equally = len({cents for _, cents in shares}) == 1
    body = ExpenseBody(
        title=item.title,
        category=item.category,
        amount_cents=sum(cents for _, cents in payers),
        currency=ctx.group.currency,
        payers=[PayerWrite(user_id=person, amount_cents=cents) for person, cents in payers],
        method=SPLIT_EQUAL if equally else SPLIT_AMOUNTS,
        shares=[ShareWrite(user_id=person, value=None if equally else cents) for person, cents in shares],
    )
    entry_service.fill_expense(ctx, entry, body, item.date)
