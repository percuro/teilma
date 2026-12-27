"""Everything a household keeps, as one JSON document."""

from sqlalchemy import select

from app import __version__
from app.models.absence import Absence
from app.models.task import Completion, Task, TaskList
from app.services.access import GroupContext
from app.services.auth_service import utcnow
from app.services.task_service import absence_read, completion_read, list_read

EXPORT_FORMAT = "household-export/1"


def _plain(value):
    """Dates and times as ISO text."""
    if isinstance(value, dict):
        return {key: _plain(item) for key, item in value.items()}
    if isinstance(value, list):
        return [_plain(item) for item in value]
    if hasattr(value, "isoformat"):
        return value.isoformat()
    return value


def household(ctx: GroupContext) -> dict:
    group = ctx.group
    return _plain(
        {
            "format": EXPORT_FORMAT,
            "app_version": __version__,
            "exported_at": utcnow(),
            "household": {"name": group.name, "timezone": group.timezone, "day_end_hour": group.day_end_hour},
            "members": [
                {
                    "id": membership.user_id,
                    "name": membership.user.display_name,
                    "role": membership.role,
                    "active": membership.active,
                    # A person without an account, e.g. a child
                    "placeholder": membership.user.placeholder,
                }
                for membership in sorted(group.memberships, key=lambda m: (m.created_at, m.id))
            ],
            "lists": [
                list_read(task_list)
                for task_list in ctx.db.scalars(
                    select(TaskList).where(TaskList.group_id == group.id).order_by(TaskList.position, TaskList.id)
                )
            ],
            "tasks": [
                _task(task) for task in ctx.db.scalars(select(Task).where(Task.group_id == group.id).order_by(Task.id))
            ],
            # Who is away when (user_id null: the whole household)
            "absences": [
                absence_read(absence)
                for absence in ctx.db.scalars(
                    select(Absence).where(Absence.group_id == group.id).order_by(Absence.from_on, Absence.id)
                )
            ],
            "completions": [
                completion_read(completion)
                for completion in ctx.db.scalars(
                    select(Completion).where(Completion.group_id == group.id).order_by(Completion.id)
                )
            ],
        }
    )


def _task(task: Task) -> dict:
    return {
        "id": task.id,
        "list_id": task.list_id,
        "title": task.title,
        "note": task.note,
        "rule": {
            "freq": task.freq,
            "interval": task.interval,
            "weekdays": task.weekdays,
            "month_day": task.month_day,
            "nth": task.nth,
            "nth_weekday": task.nth_weekday,
            "month": task.month,
            "base": task.base,
        },
        "anchor_on": task.anchor_on,
        "series_due": task.series_due,
        "due_on": task.due_on,
        "last_done_on": task.last_done_on,
        "closed_at": task.closed_at,
        # Paused until this day; the dates above are as kept, not moved by pauses or absences
        "resume_on": task.resume_on,
        "assign_mode": task.assign_mode,
        "assignee_id": task.assignee_id,
        "rotation": [row.user_id for row in task.rotation],
        "rotation_pos": task.rotation_pos,
        "created_by": task.created_by,
    }
