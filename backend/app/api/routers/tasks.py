from datetime import date
from typing import Literal

from fastapi import APIRouter, BackgroundTasks, Depends, Query, Response, status

from app.api.dependencies.clock import Clock, get_clock, get_group_today
from app.api.dependencies.group import require_member
from app.schemas.tasks import (
    AbsenceRead,
    AbsenceUpdate,
    AbsenceWrite,
    BoardRead,
    CompletionRead,
    DistributionRead,
    DoneWrite,
    ListCreate,
    ListOrder,
    ListRead,
    ListUpdate,
    PauseWrite,
    PostponeWrite,
    SkipWrite,
    TaskActionRead,
    TaskCreate,
    TaskRead,
    TaskUpdate,
    VersionWrite,
)
from app.schemas.today import Days, TickRead, TickWrite, Today
from app.services import (
    absence_service,
    calendar_service,
    completion_service,
    notification_service,
    task_service,
    today_service,
)
from app.services.access import GroupContext
from app.services.idempotency import idempotency_key

router = APIRouter()


def _replayed(response: Response) -> None:
    response.status_code = status.HTTP_200_OK
    response.headers["Idempotent-Replayed"] = "true"


def _tell(
    background: BackgroundTasks, ctx: GroupContext, clock: Clock, task: dict, given: list[tuple[int, str]]
) -> None:
    """Push to whom the task was just given; sent after the answer, so after the commit."""
    items = notification_service.assigned_items(ctx.db, ctx.group, task, ctx.user, given, clock.now())
    notification_service.deliver_later(background, ctx.db, items)


@router.get("/{group_id}/board", response_model=BoardRead)
def read_board(ctx: GroupContext = Depends(require_member), today: date = Depends(get_group_today)):
    """Everything the app shows on Today and in the lists, in one answer it can keep offline."""
    return task_service.board(ctx, today)


@router.get("/{group_id}/today", response_model=Today)
def read_today(
    day: date | None = Query(default=None, alias="date", description="Today (default) or tomorrow"),
    ctx: GroupContext = Depends(require_member),
    today: date = Depends(get_group_today),
):
    """The household's day for other apps: what is due (today also what is overdue), whose turn
    it is, and how much was done. Stable; a key with the scope "read" reaches it."""
    return today_service.day_of(ctx, today_service.check_day(day, today), today)


@router.get("/{group_id}/days", response_model=Days)
def read_days(
    start: date | None = Query(default=None, alias="from", description="Monday of this week by default"),
    end: date | None = Query(default=None, alias="to", description="Included; six days after `from` by default"),
    ctx: GroupContext = Depends(require_member),
    today: date = Depends(get_group_today),
):
    """Several days of the household (at most 62) for other apps: what was ticked off and what falls
    due, with the further dates of what repeats. Stable; a key with the scope "read" reaches it."""
    start, end = today_service.check_range(start, end, today)
    return today_service.days_of(ctx, start, end, today)


@router.get(
    "/{group_id}/tasks.ics",
    response_class=Response,
    responses={200: {"content": {"text/calendar": {}}, "description": "The tasks as an iCalendar feed"}},
)
def read_calendar(
    lang: Literal["de", "en"] | None = Query(default=None, description="Language of the feed"),
    ctx: GroupContext = Depends(require_member),
    today: date = Depends(get_group_today),
):
    """The tasks of whoever asks as a calendar to subscribe to: every task that is theirs an
    all-day event on the day it is due, with the further dates of what repeats for eight weeks.
    With a key of the scope "calendar", which a calendar app may also send as ?key=."""
    return Response(
        calendar_service.feed(ctx, today, lang),
        media_type="text/calendar; charset=utf-8",
        headers={"Content-Disposition": 'inline; filename="tasks.ics"', "Cache-Control": "private, max-age=300"},
    )


# --- Lists --------------------------------------------------------------------


@router.post("/{group_id}/lists", response_model=ListRead, status_code=status.HTTP_201_CREATED)
def create_list(data: ListCreate, ctx: GroupContext = Depends(require_member)):
    return task_service.create_list(ctx, data)


@router.put("/{group_id}/lists/order", response_model=list[ListRead])
def order_lists(data: ListOrder, ctx: GroupContext = Depends(require_member)):
    return task_service.order_lists(ctx, data.list_ids)


@router.patch("/{group_id}/lists/{list_id}", response_model=ListRead)
def update_list(list_id: int, data: ListUpdate, ctx: GroupContext = Depends(require_member)):
    return task_service.update_list(ctx, list_id, data)


@router.delete("/{group_id}/lists/{list_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_list(list_id: int, ctx: GroupContext = Depends(require_member)):
    """Deletes the list with its tasks; who did what stays in the log."""
    task_service.delete_list(ctx, list_id)


# --- Tasks --------------------------------------------------------------------


@router.post("/{group_id}/tasks", response_model=TaskRead, status_code=status.HTTP_201_CREATED)
def create_task(
    data: TaskCreate,
    response: Response,
    background: BackgroundTasks,
    ctx: GroupContext = Depends(require_member),
    today: date = Depends(get_group_today),
    key: str | None = Depends(idempotency_key),
    clock: Clock = Depends(get_clock),
):
    task, replayed, given = task_service.create_task(ctx, data, today, key)
    if replayed:
        _replayed(response)
    _tell(background, ctx, clock, task, given)
    return task


@router.patch("/{group_id}/tasks/{task_id}", response_model=TaskRead)
def update_task(
    task_id: int,
    data: TaskUpdate,
    background: BackgroundTasks,
    ctx: GroupContext = Depends(require_member),
    today: date = Depends(get_group_today),
    clock: Clock = Depends(get_clock),
):
    task, given = task_service.update_task(ctx, task_id, data, today)
    _tell(background, ctx, clock, task, given)
    return task


@router.delete("/{group_id}/tasks/{task_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_task(task_id: int, ctx: GroupContext = Depends(require_member)):
    task_service.delete_task(ctx, task_id)


@router.post("/{group_id}/tasks/{task_id}/done", response_model=TaskActionRead)
def done(
    task_id: int,
    data: DoneWrite,
    ctx: GroupContext = Depends(require_member),
    today: date = Depends(get_group_today),
    key: str | None = Depends(idempotency_key),
):
    """Ticks the task off for the person it counts for (default: whom it is for, or whoever taps)."""
    return completion_service.done(ctx, task_id, data, today, key)


@router.put("/{group_id}/tasks/{task_id}/ticks/{due_on}", response_model=TickRead)
def set_tick(
    task_id: int,
    due_on: date,
    data: TickWrite,
    ctx: GroupContext = Depends(require_member),
    today: date = Depends(get_group_today),
):
    """For other apps: the task that is due (or overdue since) this day is done. Sent twice it stays
    done once. Stable; a key with the scope "tick" reaches it."""
    return completion_service.set_ticked(ctx, task_id, due_on, data.done_by, today)


@router.delete("/{group_id}/tasks/{task_id}/ticks/{due_on}", response_model=TickRead)
def clear_tick(
    task_id: int,
    due_on: date,
    ctx: GroupContext = Depends(require_member),
    today: date = Depends(get_group_today),
):
    """For other apps: takes a tick of today back, as long as nothing changed the task since.
    Stable; a key with the scope "tick" reaches it."""
    return completion_service.clear_ticked(ctx, task_id, due_on, today)


@router.post("/{group_id}/tasks/{task_id}/skip", response_model=TaskActionRead)
def skip(
    task_id: int,
    data: SkipWrite,
    ctx: GroupContext = Depends(require_member),
    today: date = Depends(get_group_today),
    key: str | None = Depends(idempotency_key),
):
    return completion_service.skip(ctx, task_id, data, today, key)


@router.post("/{group_id}/tasks/{task_id}/postpone", response_model=TaskActionRead)
def postpone(
    task_id: int,
    data: PostponeWrite,
    ctx: GroupContext = Depends(require_member),
    today: date = Depends(get_group_today),
):
    return completion_service.postpone(ctx, task_id, data, today)


@router.post("/{group_id}/tasks/{task_id}/pause", response_model=TaskActionRead)
def pause(
    task_id: int,
    data: PauseWrite,
    ctx: GroupContext = Depends(require_member),
    today: date = Depends(get_group_today),
):
    """Pauses the task until a day (not overdue, no reminder), or ends the pause with null."""
    return completion_service.pause(ctx, task_id, data, today)


@router.post("/{group_id}/tasks/{task_id}/reopen", response_model=TaskActionRead)
def reopen(
    task_id: int,
    data: VersionWrite,
    ctx: GroupContext = Depends(require_member),
    today: date = Depends(get_group_today),
):
    return completion_service.reopen(ctx, task_id, data.version, today)


@router.get("/{group_id}/tasks/{task_id}/history", response_model=list[CompletionRead])
def history(task_id: int, ctx: GroupContext = Depends(require_member)):
    return completion_service.history(ctx, task_id)


@router.post("/{group_id}/completions/{completion_id}/undo", response_model=TaskActionRead)
def undo(completion_id: int, ctx: GroupContext = Depends(require_member), today: date = Depends(get_group_today)):
    """Undoes the latest entry of a task, as long as nothing changed the task since."""
    return completion_service.undo(ctx, completion_id, today)


@router.get("/{group_id}/distribution", response_model=DistributionRead)
def distribution(
    ctx: GroupContext = Depends(require_member),
    today: date = Depends(get_group_today),
    days: int = Query(default=28, ge=7, le=366),
    list_id: int | None = None,
    user_id: int | None = None,
):
    """Who did what: an overview in the order of the household, not a ranking. ``user_id``
    narrows the entries (not the shares) to what counted for one person."""
    return completion_service.distribution(ctx, today, days, list_id, user_id)


# --- Absences -----------------------------------------------------------------


@router.post("/{group_id}/absences", response_model=AbsenceRead, status_code=status.HTTP_201_CREATED)
def create_absence(
    data: AbsenceWrite, ctx: GroupContext = Depends(require_member), today: date = Depends(get_group_today)
):
    """Someone (user_id) or the whole household (null) is away from a day to a day: their tasks
    rest, and in turns they are passed over. The board lists the absences."""
    return absence_service.create(ctx, data, today)


@router.patch("/{group_id}/absences/{absence_id}", response_model=AbsenceRead)
def update_absence(absence_id: int, data: AbsenceUpdate, ctx: GroupContext = Depends(require_member)):
    return absence_service.update(ctx, absence_id, data)


@router.delete("/{group_id}/absences/{absence_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_absence(absence_id: int, ctx: GroupContext = Depends(require_member)):
    """Deleting brings every task back as it would stand without the absence."""
    absence_service.delete(ctx, absence_id)
