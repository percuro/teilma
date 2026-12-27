"""Who is away when: one person or the whole household, from a day to a day.

Any member can enter, change and delete absences, their own and those of others (a parent for
a child), as any member can change tasks; the household's log says who did. What an absence
does to the tasks is worked out on reading (app.services.pauses) and never stored.
"""

from datetime import date

from fastapi import status
from sqlalchemy import func, select

from app.errors import AppError
from app.models.absence import Absence
from app.schemas.tasks import AbsenceUpdate, AbsenceWrite
from app.services import audit_service
from app.services.access import GroupContext
from app.services.task_service import absence_read

# The longest single absence, both days counted
MAX_DAYS = 366
# Absences of a household that are not over yet
MAX_OPEN = 100


def _get(ctx: GroupContext, absence_id: int) -> Absence:
    absence = ctx.db.scalar(select(Absence).where(Absence.group_id == ctx.group.id, Absence.id == absence_id))
    if absence is None:
        raise AppError(status.HTTP_404_NOT_FOUND, "absence_not_found", "This absence does not exist (any more)")
    return absence


def _check(from_on: date, to_on: date) -> None:
    if to_on < from_on:
        raise AppError(status.HTTP_422_UNPROCESSABLE_CONTENT, "absence_dates", "The last day is before the first")
    if (to_on - from_on).days >= MAX_DAYS:
        raise AppError(
            status.HTTP_422_UNPROCESSABLE_CONTENT, "absence_too_long", "An absence is at most a year", days=MAX_DAYS
        )


def _facts(absence: Absence) -> dict:
    return {"user_id": absence.user_id, "from_on": absence.from_on, "to_on": absence.to_on}


def create(ctx: GroupContext, data: AbsenceWrite, today: date) -> dict:
    if data.user_id is not None and data.user_id not in ctx.member_ids(active_only=True):
        raise AppError(status.HTTP_422_UNPROCESSABLE_CONTENT, "not_a_member", "Person is not a member of the group")
    _check(data.from_on, data.to_on)
    if data.to_on < today:
        raise AppError(status.HTTP_422_UNPROCESSABLE_CONTENT, "absence_past", "This absence would be over already")
    open_now = ctx.db.scalar(
        select(func.count()).select_from(Absence).where(Absence.group_id == ctx.group.id, Absence.to_on >= today)
    )
    if open_now >= MAX_OPEN:
        raise AppError(status.HTTP_409_CONFLICT, "absence_limit", "Too many absences", max=MAX_OPEN)
    absence = Absence(
        group_id=ctx.group.id, user_id=data.user_id, from_on=data.from_on, to_on=data.to_on, created_by=ctx.user.id
    )
    ctx.db.add(absence)
    ctx.db.flush()
    audit_service.record(ctx, "absence", absence.id, "create", _facts(absence))
    ctx.db.commit()
    return absence_read(absence)


def update(ctx: GroupContext, absence_id: int, data: AbsenceUpdate) -> dict:
    """Other days for an absence, e.g. back earlier. The last day may be in the past: that ends
    an absence that is running."""
    absence = _get(ctx, absence_id)
    from_on = data.from_on or absence.from_on
    to_on = data.to_on or absence.to_on
    if (from_on, to_on) != (absence.from_on, absence.to_on):
        _check(from_on, to_on)
        absence.from_on, absence.to_on = from_on, to_on
        audit_service.record(ctx, "absence", absence.id, "update", _facts(absence))
        ctx.db.commit()
    return absence_read(absence)


def delete(ctx: GroupContext, absence_id: int) -> None:
    absence = _get(ctx, absence_id)
    audit_service.record(ctx, "absence", absence.id, "delete", _facts(absence))
    ctx.db.delete(absence)
    ctx.db.commit()
