"""Expenses and payments of a group. Every member may read, enter, change, delete and bring back."""

from datetime import date

from fastapi import APIRouter, BackgroundTasks, Depends, Query, Response, status

from app.api.dependencies.clock import Clock, get_clock, get_group_today
from app.api.dependencies.group import require_member
from app.errors import AppError
from app.models.entry import Entry
from app.schemas.entries import (
    Category,
    Currency,
    EntryPage,
    EntryRead,
    ExpenseUpdate,
    ExpenseWrite,
    PaymentUpdate,
    PaymentWrite,
    RateRead,
)
from app.services import entry_service, notification_service
from app.services.access import GroupContext
from app.services.idempotency import idempotency_key
from app.services.rate_service import rate_for

router = APIRouter()


def _tell(
    background: BackgroundTasks,
    ctx: GroupContext,
    entry: Entry,
    event: str,
    clock: Clock,
    before: set[int] = frozenset(),
) -> None:
    items = notification_service.entry_items(ctx.db, ctx.group, entry, event, ctx.user, clock.now(), before)
    notification_service.deliver_later(background, ctx.db, items)


@router.get("/{group_id}/entries", response_model=EntryPage)
def list_entries(
    ctx: GroupContext = Depends(require_member),
    before: str | None = Query(default=None, max_length=32),
    q: str | None = Query(default=None, max_length=80),
    category: Category | None = None,
    person: int | None = None,
    limit: int = Query(default=entry_service.PAGE_SIZE, ge=1, le=200),
):
    """The newest first, without deleted ones; ``before`` is the ``next`` of the page before."""
    return entry_service.list_page(ctx, before, q, category, person, limit)


@router.get("/{group_id}/entries/{entry_id}", response_model=EntryRead)
def show_entry(entry_id: int, ctx: GroupContext = Depends(require_member)):
    """Also a deleted one (``deleted_at``)."""
    return entry_service.read(entry_service.get(ctx, entry_id))


@router.get("/{group_id}/rate", response_model=RateRead)
def show_rate(currency: Currency, day: date = Query(alias="date"), ctx: GroupContext = Depends(require_member)):
    """The reference rate an expense of that day would get."""
    if currency == ctx.group.currency:
        raise AppError(status.HTTP_422_UNPROCESSABLE_CONTENT, "rate_not_needed", "This is the group's own currency")
    rate, rate_date = rate_for(ctx.db, currency, ctx.group.currency, day) or (None, None)
    return {"currency": currency, "rate": rate, "rate_date": rate_date}


def _created(
    background: BackgroundTasks, ctx: GroupContext, entry: Entry, replayed: bool, response: Response, clock: Clock
) -> dict:
    if replayed:
        response.status_code = status.HTTP_200_OK
        response.headers["Idempotent-Replayed"] = "true"
    else:
        _tell(background, ctx, entry, notification_service.CREATED, clock)
    return entry_service.read(entry)


@router.post("/{group_id}/expenses", response_model=EntryRead, status_code=status.HTTP_201_CREATED)
def create_expense(
    data: ExpenseWrite,
    response: Response,
    background: BackgroundTasks,
    ctx: GroupContext = Depends(require_member),
    today: date = Depends(get_group_today),
    clock: Clock = Depends(get_clock),
    key: str | None = Depends(idempotency_key),
):
    entry, replayed = entry_service.create_expense(ctx, data, today, key)
    return _created(background, ctx, entry, replayed, response, clock)


@router.post("/{group_id}/payments", response_model=EntryRead, status_code=status.HTTP_201_CREATED)
def create_payment(
    data: PaymentWrite,
    response: Response,
    background: BackgroundTasks,
    ctx: GroupContext = Depends(require_member),
    today: date = Depends(get_group_today),
    clock: Clock = Depends(get_clock),
    key: str | None = Depends(idempotency_key),
):
    entry, replayed = entry_service.create_payment(ctx, data, today, key)
    return _created(background, ctx, entry, replayed, response, clock)


def _update(
    ctx: GroupContext,
    entry_id: int,
    data: ExpenseUpdate | PaymentUpdate,
    today: date,
    background: BackgroundTasks,
    clock: Clock,
) -> dict:
    before = notification_service.people_of(entry_service.get(ctx, entry_id))
    entry, changes = entry_service.update(ctx, entry_id, data, today)
    if changes:
        _tell(background, ctx, entry, notification_service.CHANGED, clock, before)
    return entry_service.read(entry)


@router.put("/{group_id}/expenses/{entry_id}", response_model=EntryRead)
def update_expense(
    entry_id: int,
    data: ExpenseUpdate,
    background: BackgroundTasks,
    ctx: GroupContext = Depends(require_member),
    today: date = Depends(get_group_today),
    clock: Clock = Depends(get_clock),
):
    return _update(ctx, entry_id, data, today, background, clock)


@router.put("/{group_id}/payments/{entry_id}", response_model=EntryRead)
def update_payment(
    entry_id: int,
    data: PaymentUpdate,
    background: BackgroundTasks,
    ctx: GroupContext = Depends(require_member),
    today: date = Depends(get_group_today),
    clock: Clock = Depends(get_clock),
):
    return _update(ctx, entry_id, data, today, background, clock)


@router.delete("/{group_id}/entries/{entry_id}", response_model=EntryRead)
def delete_entry(
    entry_id: int,
    background: BackgroundTasks,
    ctx: GroupContext = Depends(require_member),
    clock: Clock = Depends(get_clock),
):
    """It counts for nothing from now on, but can be brought back."""
    entry, now_deleted = entry_service.delete(ctx, entry_id)
    if now_deleted:
        _tell(background, ctx, entry, notification_service.DELETED, clock)
    return entry_service.read(entry)


@router.post("/{group_id}/entries/{entry_id}/restore", response_model=EntryRead)
def restore_entry(
    entry_id: int,
    background: BackgroundTasks,
    ctx: GroupContext = Depends(require_member),
    clock: Clock = Depends(get_clock),
):
    entry, now_restored = entry_service.restore(ctx, entry_id)
    if now_restored:
        _tell(background, ctx, entry, notification_service.RESTORED, clock)
    return entry_service.read(entry)
