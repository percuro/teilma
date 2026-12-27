"""Recurring expenses. Every member may see and change them, like the expenses they enter."""

from datetime import date

from fastapi import APIRouter, BackgroundTasks, Depends, status

from app.api.dependencies.clock import Clock, get_clock, get_group_today
from app.api.dependencies.group import require_member
from app.models.entry import Entry
from app.models.recurring import RecurringExpense
from app.schemas.recurring import RecurringRead, RecurringResume, RecurringUpdate, RecurringWrite
from app.services import notification_service, recurring_service
from app.services.access import GroupContext

router = APIRouter()


def _done(
    background: BackgroundTasks,
    ctx: GroupContext,
    result: tuple[RecurringExpense, list[Entry]],
    today: date,
    clock: Clock,
) -> dict:
    recurring, entered = result
    items = recurring_service.items_for(ctx, recurring, entered, clock.now())
    notification_service.deliver_later(background, ctx.db, items)
    return recurring_service.read(recurring, today)


@router.get("/{group_id}/recurring", response_model=list[RecurringRead])
def list_recurring(ctx: GroupContext = Depends(require_member), today: date = Depends(get_group_today)):
    return [recurring_service.read(recurring, today) for recurring in recurring_service.list_all(ctx)]


@router.post("/{group_id}/recurring", response_model=RecurringRead, status_code=status.HTTP_201_CREATED)
def create_recurring(
    data: RecurringWrite,
    background: BackgroundTasks,
    ctx: GroupContext = Depends(require_member),
    today: date = Depends(get_group_today),
    clock: Clock = Depends(get_clock),
):
    """Dates up to today are entered right away."""
    return _done(background, ctx, recurring_service.create(ctx, data, today), today, clock)


@router.get("/{group_id}/recurring/{recurring_id}", response_model=RecurringRead)
def show_recurring(
    recurring_id: int, ctx: GroupContext = Depends(require_member), today: date = Depends(get_group_today)
):
    return recurring_service.read(recurring_service.get(ctx, recurring_id), today)


@router.put("/{group_id}/recurring/{recurring_id}", response_model=RecurringRead)
def update_recurring(
    recurring_id: int,
    data: RecurringUpdate,
    background: BackgroundTasks,
    ctx: GroupContext = Depends(require_member),
    today: date = Depends(get_group_today),
    clock: Clock = Depends(get_clock),
):
    """Changes what is entered from now on, not what has been entered."""
    return _done(background, ctx, recurring_service.update(ctx, recurring_id, data, today), today, clock)


@router.post("/{group_id}/recurring/{recurring_id}/pause", response_model=RecurringRead)
def pause_recurring(
    recurring_id: int, ctx: GroupContext = Depends(require_member), today: date = Depends(get_group_today)
):
    return recurring_service.read(recurring_service.pause(ctx, recurring_id), today)


@router.post("/{group_id}/recurring/{recurring_id}/resume", response_model=RecurringRead)
def resume_recurring(
    recurring_id: int,
    data: RecurringResume,
    background: BackgroundTasks,
    ctx: GroupContext = Depends(require_member),
    today: date = Depends(get_group_today),
    clock: Clock = Depends(get_clock),
):
    result = recurring_service.resume(ctx, recurring_id, data.catch_up, today)
    return _done(background, ctx, result, today, clock)


@router.delete("/{group_id}/recurring/{recurring_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_recurring(recurring_id: int, ctx: GroupContext = Depends(require_member)):
    """The expenses it has entered stay."""
    recurring_service.delete(ctx, recurring_id)
