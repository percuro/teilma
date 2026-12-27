"""Lists and tasks of a household, who does them, and the board the app shows.

When a task is due is worked out by app.services.recurrence; this module stores it. Changing
a task needs the version it was read with: a change made on another device in between is
reported (409 changed_elsewhere), never overwritten silently.

Who a task is for:

- person: one member. If they left the household, the task is open to anyone until it gets
  someone new.
- rotation: the members of task_rotation in their order, rotation_pos counts whose turn it is.
  Members who left are skipped. The turn passes on only when the person whose turn it was gets
  the credit (app.services.completion_service).
- open: anyone.

``tasks.assignee_id`` keeps who it is for by the order alone; it is set again after every
change and decides whom a change "gave" a task to. What is shown and who is reminded also
looks at who is away (``Presence``, app.services.pauses): that is worked out on reading and
never stored, so deleting an absence brings everything back.

Creating or changing a task reports whom it was just given to (``newly_given``), for the push
"someone gave you a task". Only a change someone makes counts: the turn passing on after a
tick is no news, the morning digest shows it.
"""

from dataclasses import dataclass
from datetime import date, timedelta

from fastapi import status
from sqlalchemy import delete, func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import selectinload

from app.errors import AppError
from app.models.absence import Absence
from app.models.task import (
    ASSIGN_PERSON,
    ASSIGN_ROTATION,
    Completion,
    Task,
    TaskList,
    TaskRotation,
)
from app.schemas.tasks import ListCreate, ListUpdate, RuleWrite, TaskCreate, TaskUpdate
from app.services import audit_service, idempotency, recurrence
from app.services.access import GroupContext
from app.services.auth_service import utcnow
from app.services.pauses import Absences, Away, Rest, Waits, turn_day
from app.services.recurrence import Rule, RuleError, State

# Closed one-off tasks stay on the board this long, so they can be seen and opened again
CLOSED_VISIBLE = timedelta(days=3)
RECENT = 30
RECENT_WEEK = 300
# An absence that ended longer ago than this no longer moves anything
ABSENCES_KEPT = timedelta(days=400)


def changed_elsewhere(version: int, **params) -> AppError:
    return AppError(
        status.HTTP_409_CONFLICT,
        "changed_elsewhere",
        "This was changed on another device in the meantime",
        version=version,
        **params,
    )


# --- Reading ------------------------------------------------------------------


def rule_of(task: Task) -> Rule:
    return Rule(
        freq=task.freq,
        interval=task.interval,
        weekdays=task.weekdays,
        month_day=task.month_day,
        nth=task.nth,
        nth_weekday=task.nth_weekday,
        month=task.month,
        base=task.base,
    )


def state_of(task: Task) -> State:
    return State(
        series_due=task.series_due,
        due_on=task.due_on,
        last_done_on=task.last_done_on,
        rotation_pos=task.rotation_pos,
        closed=task.closed_at is not None,
    )


def check_rule(data: RuleWrite) -> Rule:
    rule = Rule(**data.model_dump())
    try:
        recurrence.validate(rule)
    except RuleError as error:
        raise AppError(status.HTTP_422_UNPROCESSABLE_CONTENT, error.code, "This repetition is not possible") from None
    return rule


@dataclass(frozen=True)
class Turn:
    index: int
    user_id: int


def current_turn(task: Task, active: set[int]) -> Turn | None:
    """Whose turn it is: from rotation_pos on, the first member still in the household."""
    order = [row.user_id for row in task.rotation]
    if task.assign_mode != ASSIGN_ROTATION or not order:
        return None
    for step in range(len(order)):
        index = (task.rotation_pos + step) % len(order)
        if order[index] in active:
            return Turn(index, order[index])
    return None


def effective_assignee(task: Task, active: set[int]) -> int | None:
    if task.assign_mode == ASSIGN_PERSON:
        return task.assignee_id if task.assignee_id in active else None
    turn = current_turn(task, active)
    return turn.user_id if turn else None


# --- With pauses and absences ---------------------------------------------------


@dataclass(frozen=True)
class Presence:
    """A household on one day: who is in it and who is away when. Where a task stands and
    whose turn it is are worked out from this."""

    today: date
    active: set[int]
    absences: Absences
    rows: list[Absence]


def presence_of(db, group_id: int, active: set[int], today: date) -> Presence:
    rows = db.scalars(
        select(Absence)
        .where(Absence.group_id == group_id, Absence.to_on >= today - ABSENCES_KEPT)
        .order_by(Absence.from_on, Absence.id)
    ).all()
    absences = Absences(Away(row.user_id, row.from_on, row.to_on) for row in rows)
    return Presence(today, active, absences, list(rows))


def presence(ctx: GroupContext, today: date) -> Presence:
    return presence_of(ctx.db, ctx.group.id, ctx.member_ids(active_only=True), today)


def waits_of(task: Task, active: set[int]) -> Waits:
    """What can make the task rest: its own pause and the people it waits for."""
    if task.assign_mode == ASSIGN_PERSON:
        people = (task.assignee_id,) if task.assignee_id in active else ()
    elif task.assign_mode == ASSIGN_ROTATION:
        people = tuple(row.user_id for row in task.rotation if row.user_id in active)
    else:
        people = ()
    return Waits(resume_on=task.resume_on, people=people)


def shown_of(task: Task, presence: Presence) -> State:
    """The task with its dates moved past the days it rests on."""
    return presence.absences.shown(waits_of(task, presence.active), rule_of(task), task.anchor_on, state_of(task))


def resting(task: Task, presence: Presence) -> Rest | None:
    return presence.absences.rest(waits_of(task, presence.active), presence.today)


def turn_now(task: Task, presence: Presence) -> Turn | None:
    """Whose turn it is: as current_turn, and whoever is away on the day it is due is passed over."""
    if task.assign_mode != ASSIGN_ROTATION:
        return None
    day = turn_day(shown_of(task, presence), presence.today)
    order = [row.user_id for row in task.rotation]
    found = presence.absences.turn(order, task.rotation_pos, presence.active, day)
    return Turn(*found) if found else None


def assignee_now(task: Task, presence: Presence) -> int | None:
    """Who the task is for now: the person, whose turn it is, or None (anyone)."""
    if task.assign_mode == ASSIGN_PERSON:
        return task.assignee_id if task.assignee_id in presence.active else None
    turn = turn_now(task, presence)
    return turn.user_id if turn else None


@dataclass(frozen=True)
class Assignment:
    """Who a task is for, to compare before and after a change."""

    mode: str | None = None
    assignee_id: int | None = None
    rotation: tuple[int, ...] = ()


def assignment_of(task: Task, active: set[int]) -> Assignment:
    return Assignment(task.assign_mode, effective_assignee(task, active), tuple(row.user_id for row in task.rotation))


# Why someone hears about a task: it is theirs now, they take turns now, or it is their turn now
GIVEN_PERSON = "person"
GIVEN_ROTATION = "rotation"
GIVEN_TURN = "turn"


def newly_given(before: Assignment, after: Assignment, actor_id: int) -> list[tuple[int, str]]:
    """Whom a change gave the task to, and how; never the person who made the change."""
    given: list[tuple[int, str]] = []
    if after.mode == ASSIGN_PERSON:
        if after.assignee_id is not None and after.assignee_id != before.assignee_id:
            given.append((after.assignee_id, GIVEN_PERSON))
    elif after.mode == ASSIGN_ROTATION:
        joined = [user_id for user_id in after.rotation if user_id not in before.rotation]
        for user_id in joined:
            given.append((user_id, GIVEN_TURN if user_id == after.assignee_id else GIVEN_ROTATION))
        turn = after.assignee_id
        if turn is not None and turn not in joined and turn != before.assignee_id:
            given.append((turn, GIVEN_TURN))
    return [(user_id, why) for user_id, why in given if user_id != actor_id]


def task_read(task: Task, presence: Presence) -> dict:
    rule = rule_of(task)
    waits = waits_of(task, presence.active)
    stored = state_of(task)
    state = presence.absences.shown(waits, rule, task.anchor_on, stored)
    status_, overdue, rest = presence.absences.status(waits, stored, state, presence.today)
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
        "series_due": state.series_due,
        "due_on": state.due_on,
        "stored_series_due": task.series_due,
        "stored_due_on": task.due_on,
        "resume_on": task.resume_on,
        "rest": {"back_on": rest.back_on, "why": rest.why} if rest else None,
        "last_done_on": task.last_done_on,
        "closed": state.closed,
        "assign_mode": task.assign_mode,
        "assignee_id": assignee_now(task, presence),
        "rotation": [row.user_id for row in task.rotation],
        "rotation_pos": task.rotation_pos,
        "status": status_,
        "overdue_days": overdue,
        "missed": presence.absences.missed(waits, rule, task.anchor_on, state, presence.today),
        "version": task.version,
    }


def absence_read(absence: Absence) -> dict:
    return {"id": absence.id, "user_id": absence.user_id, "from_on": absence.from_on, "to_on": absence.to_on}


def completion_read(completion: Completion) -> dict:
    return {
        "id": completion.id,
        "task_id": completion.task_id,
        "list_id": completion.list_id,
        "task_title": completion.task_title,
        "kind": completion.kind,
        "occurrence": completion.occurrence,
        "done_on": completion.done_on,
        "done_at": completion.done_at,
        "done_by": completion.done_by,
        "recorded_by": completion.recorded_by,
    }


def list_read(task_list: TaskList) -> dict:
    return {
        "id": task_list.id,
        "name": task_list.name,
        "position": task_list.position,
        "archived": task_list.archived_at is not None,
        "version": task_list.version,
    }


def _tasks(ctx: GroupContext):
    return select(Task).where(Task.group_id == ctx.group.id).options(selectinload(Task.rotation))


def get_task(ctx: GroupContext, task_id: int) -> Task:
    task = ctx.db.scalar(_tasks(ctx).where(Task.id == task_id))
    if task is None:
        raise AppError(status.HTTP_404_NOT_FOUND, "task_not_found", "This task does not exist (any more)")
    return task


def get_list(ctx: GroupContext, list_id: int) -> TaskList:
    task_list = ctx.db.scalar(select(TaskList).where(TaskList.group_id == ctx.group.id, TaskList.id == list_id))
    if task_list is None:
        raise AppError(status.HTTP_404_NOT_FOUND, "list_not_found", "This list does not exist (any more)")
    return task_list


def board(ctx: GroupContext, today: date) -> dict:
    here = presence(ctx, today)
    lists = ctx.db.scalars(
        select(TaskList).where(TaskList.group_id == ctx.group.id).order_by(TaskList.position, TaskList.id)
    ).all()
    shown = {task_list.id for task_list in lists if task_list.archived_at is None}
    since = utcnow() - CLOSED_VISIBLE
    tasks = ctx.db.scalars(
        _tasks(ctx)
        .where(Task.list_id.in_(shown), (Task.closed_at.is_(None)) | (Task.closed_at >= since))
        .order_by(Task.due_on.is_(None), Task.due_on, Task.id)
    ).all()
    recent = ctx.db.scalars(
        select(Completion)
        .where(Completion.group_id == ctx.group.id)
        .order_by(Completion.done_at.desc(), Completion.id.desc())
        .limit(RECENT_WEEK)
    ).all()
    # The latest ones, and all of this week: Today counts them
    monday = recurrence.week_start(today)
    recent = [row for index, row in enumerate(recent) if index < RECENT or row.done_on >= monday]
    return {
        "today": today,
        "lists": [list_read(task_list) for task_list in lists],
        "tasks": [task_read(task, here) for task in tasks],
        "recent": [completion_read(completion) for completion in recent],
        "absences": [absence_read(absence) for absence in here.rows],
    }


# --- Lists --------------------------------------------------------------------


def _commit_list(ctx: GroupContext) -> None:
    try:
        ctx.db.flush()
        ctx.db.commit()
    except IntegrityError:
        ctx.db.rollback()
        raise AppError(
            status.HTTP_409_CONFLICT, "list_name_taken", "The household has a list of this name already"
        ) from None


def create_list(ctx: GroupContext, data: ListCreate) -> dict:
    position = ctx.db.scalar(select(func.max(TaskList.position)).where(TaskList.group_id == ctx.group.id))
    task_list = TaskList(group_id=ctx.group.id, name=data.name.strip(), position=(position or 0) + 1)
    ctx.db.add(task_list)
    _commit_list(ctx)
    audit_service.record(ctx, "list", task_list.id, "create", {"name": task_list.name})
    ctx.db.commit()
    return list_read(task_list)


def update_list(ctx: GroupContext, list_id: int, data: ListUpdate) -> dict:
    task_list = get_list(ctx, list_id)
    if data.version != task_list.version:
        raise changed_elsewhere(task_list.version)
    changes: dict = {}
    if data.name is not None and data.name.strip() != task_list.name:
        changes["name"] = [task_list.name, data.name.strip()]
        task_list.name = data.name.strip()
    if data.archived is not None and data.archived != (task_list.archived_at is not None):
        changes["archived"] = data.archived
        task_list.archived_at = utcnow() if data.archived else None
    if changes:
        task_list.version += 1
        audit_service.record(ctx, "list", task_list.id, "update", changes)
    _commit_list(ctx)
    return list_read(task_list)


def order_lists(ctx: GroupContext, list_ids: list[int]) -> list[dict]:
    lists = {
        task_list.id: task_list
        for task_list in ctx.db.scalars(select(TaskList).where(TaskList.group_id == ctx.group.id))
    }
    if sorted(list_ids) != sorted(lists):
        raise AppError(
            status.HTTP_422_UNPROCESSABLE_CONTENT, "list_order_incomplete", "Name every list of the household once"
        )
    for position, list_id in enumerate(list_ids, start=1):
        if lists[list_id].position != position:
            lists[list_id].position = position
            lists[list_id].version += 1
    ctx.db.commit()
    return [list_read(lists[list_id]) for list_id in list_ids]


def delete_list(ctx: GroupContext, list_id: int) -> None:
    """Deletes the list with its tasks; the log keeps what was done, under the list's old name."""
    task_list = get_list(ctx, list_id)
    task_ids = select(Task.id).where(Task.list_id == task_list.id)
    ctx.db.execute(delete(TaskRotation).where(TaskRotation.task_id.in_(task_ids)))
    ctx.db.execute(delete(Task).where(Task.list_id == task_list.id))
    audit_service.record(ctx, "list", task_list.id, "delete", {"name": task_list.name})
    ctx.db.delete(task_list)
    ctx.db.commit()


# --- Tasks --------------------------------------------------------------------


def _require_active(ctx: GroupContext, active: set[int], *user_ids: int | None) -> None:
    for user_id in user_ids:
        if user_id is not None and user_id not in active:
            raise AppError(status.HTTP_422_UNPROCESSABLE_CONTENT, "not_a_member", "Person is not a member of the group")


def _assign(
    ctx: GroupContext,
    task: Task,
    active: set[int],
    mode: str,
    assignee_id: int | None,
    rotation: list[int] | None,
    next_user_id: int | None,
) -> None:
    if mode == ASSIGN_PERSON:
        assignee_id = assignee_id if assignee_id is not None else task.assignee_id
        if assignee_id is None:
            raise AppError(status.HTTP_422_UNPROCESSABLE_CONTENT, "assignee_required", "Say who does this task")
        _require_active(ctx, active, assignee_id)
        task.rotation = []
        task.assignee_id = assignee_id
        task.rotation_pos = 0
    elif mode == ASSIGN_ROTATION:
        order = rotation if rotation is not None else [row.user_id for row in task.rotation]
        if not order or len(set(order)) != len(order):
            raise AppError(
                status.HTTP_422_UNPROCESSABLE_CONTENT, "rotation_empty", "Name everyone who takes turns, each once"
            )
        _require_active(ctx, active, *order, next_user_id)
        if rotation is not None:
            current = [row.user_id for row in task.rotation]
            if order != current:
                # The one whose turn it was stays on, if they are still in the order
                turn = current_turn(task, active)
                task.rotation = []
                ctx.db.flush()
                task.rotation = [
                    TaskRotation(group_id=ctx.group.id, position=position, user_id=user_id)
                    for position, user_id in enumerate(order)
                ]
                task.rotation_pos = order.index(turn.user_id) if turn and turn.user_id in order else 0
        if next_user_id is not None:
            if next_user_id not in order:
                raise AppError(
                    status.HTTP_422_UNPROCESSABLE_CONTENT, "not_in_rotation", "This person does not take turns here"
                )
            task.rotation_pos = order.index(next_user_id)
        task.assignee_id = None
    else:
        task.rotation = []
        task.assignee_id = None
        task.rotation_pos = 0
    task.assign_mode = mode
    task.assignee_id = effective_assignee(task, active) if mode != ASSIGN_PERSON else task.assignee_id


def _start(task: Task, rule: Rule, anchor: date, due_on: date | None) -> None:
    """Set the rule and start the series on anchor (a one-off task: on due_on)."""
    task.freq, task.interval, task.weekdays = rule.freq, rule.interval, rule.weekdays
    task.month_day, task.nth, task.nth_weekday, task.month, task.base = (
        rule.month_day,
        rule.nth,
        rule.nth_weekday,
        rule.month,
        rule.base,
    )
    if rule.freq == "once":
        task.anchor_on = due_on or anchor
        task.series_due = task.due_on = due_on
    else:
        task.anchor_on = anchor
        task.series_due = task.due_on = recurrence.first_due(rule, anchor)
    task.closed_at = None


def create_task(
    ctx: GroupContext, data: TaskCreate, today: date, key: str | None = None
) -> tuple[dict, bool, list[tuple[int, str]]]:
    """A new task; returns it, whether an earlier request with ``key`` had created it already,
    and whom it was given to (nobody, for a repeated request)."""
    active = ctx.member_ids(active_only=True)
    if (earlier := idempotency.previous(ctx, key, "task")) is not None:
        return task_read(idempotency.load(ctx, earlier, get_task), presence(ctx, today)), True, []
    task_list = get_list(ctx, data.list_id)
    rule = check_rule(data.rule)
    task = Task(
        group_id=ctx.group.id,
        list_id=task_list.id,
        title=data.title.strip(),
        note=(data.note or "").strip() or None,
        created_by=ctx.user.id,
    )
    _start(task, rule, data.anchor_on or today, data.due_on)
    ctx.db.add(task)
    _assign(ctx, task, active, data.assign_mode, data.assignee_id, data.rotation, data.next_user_id)
    ctx.db.flush()
    audit_service.record(ctx, "task", task.id, "create", {"title": task.title})
    given = newly_given(Assignment(), assignment_of(task, active), ctx.user.id)
    task_id = idempotency.commit(ctx, key, "task", task.id)
    replayed = task_id != task.id
    return task_read(get_task(ctx, task_id), presence(ctx, today)), replayed, [] if replayed else given


def update_task(ctx: GroupContext, task_id: int, data: TaskUpdate, today: date) -> tuple[dict, list[tuple[int, str]]]:
    """The changed task, and whom the change gave it to."""
    task = get_task(ctx, task_id)
    if data.version != task.version:
        raise changed_elsewhere(task.version)
    active = ctx.member_ids(active_only=True)
    before = assignment_of(task, active)
    changes: dict = {}
    if data.list_id is not None and data.list_id != task.list_id:
        task.list_id = get_list(ctx, data.list_id).id
        changes["list_id"] = task.list_id
    if data.title is not None and data.title.strip() != task.title:
        changes["title"] = [task.title, data.title.strip()]
        task.title = data.title.strip()
    if "note" in data.model_fields_set:
        task.note = (data.note or "").strip() or None
    if data.rule is not None or data.anchor_on is not None:
        rule = check_rule(data.rule) if data.rule is not None else rule_of(task)
        due_on = data.due_on if (data.due_on is not None or data.clear_due_on) else task.due_on
        _start(task, rule, data.anchor_on or today, due_on)
        changes["rule"] = data.rule.model_dump() if data.rule is not None else None
    elif data.due_on is not None or data.clear_due_on:
        if task.freq == "once":
            task.series_due = task.due_on = data.due_on
        elif data.due_on is not None:
            # A recurring task keeps its series; only the date shown moves (as postponing)
            task.due_on = data.due_on
        changes["due_on"] = data.due_on
    if any(v is not None for v in (data.assign_mode, data.assignee_id, data.rotation, data.next_user_id)):
        _assign(
            ctx, task, active, data.assign_mode or task.assign_mode, data.assignee_id, data.rotation, data.next_user_id
        )
        changes["assign_mode"] = task.assign_mode
    given = newly_given(before, assignment_of(task, active), ctx.user.id)
    task.version += 1
    audit_service.record(ctx, "task", task.id, "update", changes or None)
    ctx.db.commit()
    return task_read(get_task(ctx, task.id), presence(ctx, today)), given


def delete_task(ctx: GroupContext, task_id: int) -> None:
    task = get_task(ctx, task_id)
    audit_service.record(ctx, "task", task.id, "delete", {"title": task.title})
    ctx.db.delete(task)
    ctx.db.commit()


def refresh_assignees(ctx: GroupContext) -> None:
    """After a member left or came back: who each task is for now (the caller commits)."""
    active = ctx.member_ids(active_only=True)
    for task in ctx.db.scalars(_tasks(ctx).where(Task.assign_mode == ASSIGN_ROTATION)):
        task.assignee_id = effective_assignee(task, active)
