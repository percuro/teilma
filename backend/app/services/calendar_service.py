"""One person's tasks as a calendar that other apps subscribe to (iCalendar, RFC 5545).

Every task that is the person's to do is an all-day event on the day it is due; what is overdue
stands on today. A task that repeats also shows its further dates for eight weeks, worked out as
if it were done on each of its days by whoever is on then: a preview, as the week in the app is.
Tasks in turns show only the days that are the person's. All-day because a task has a day, not a
time; marked as free time, so it does not block a calendar. Written by hand: the format needed
here is a dozen lines, and a library would be one more thing to keep up to date.

A calendar app cannot send a header, so this one route also takes its key in the address
(token_service.QUERY_KEY_ROUTES), and the key needs the scope "calendar", which opens nothing else.
"""

from dataclasses import replace
from datetime import UTC, date, datetime, timedelta
from urllib.parse import urlsplit

from sqlalchemy import select
from sqlalchemy.orm import selectinload

from app import config
from app.models.task import ASSIGN_PERSON, ASSIGN_ROTATION, Task, TaskList
from app.services import recurrence, task_service
from app.services.access import GroupContext
from app.services.pauses import turn_day
from app.services.recurrence import Action
from app.services.task_service import Presence

AHEAD_DAYS = 56
# Dates of one task never run away
MAX_PER_TASK = 60
# How often a calendar app is asked to look again
REFRESH = "PT1H"
MAX_OCTETS = 75

NAMES = {"de": "Aufgaben", "en": "Tasks"}
OVERDUE = {"de": "Überfällig seit {day}", "en": "Overdue since {day}"}


def _text(value: str) -> str:
    """A text value: backslash, semicolon, comma and line breaks are escaped."""
    value = value.replace("\\", "\\\\").replace(";", "\\;").replace(",", "\\,")
    return value.replace("\r\n", "\\n").replace("\n", "\\n").replace("\r", "\\n")


def _fold(line: str) -> list[str]:
    """Lines longer than 75 octets continue on the next line after a space; never inside a character."""
    lines, current, size = [], "", 0
    for char in line:
        octets = len(char.encode("utf-8"))
        if size + octets > MAX_OCTETS:
            lines.append(current)
            current, size = " ", 1
        current += char
        size += octets
    lines.append(current)
    return lines


def _day(value: date) -> str:
    return value.strftime("%Y%m%d")


def _long(value: date, language: str) -> str:
    return value.strftime("%d.%m.%Y") if language == "de" else value.isoformat()


def dates_of(task: Task, here: Presence, until: date) -> list[tuple[date, int | None]]:
    """The date that is due and the ones that follow up to ``until``, each with who it is for
    (None: anyone). The ones that follow are what ticking the task off on each of its days
    would give (completion_service.done), with the pauses and absences known today."""
    rule = task_service.rule_of(task)
    waits = task_service.waits_of(task, here.active)
    order = [row.user_id for row in task.rotation]
    # What comes every single day would fill the calendar and say nothing: only its next day.
    # In turns it does say something, namely whose day each one is
    once = rule.freq == "once" or (rule.freq == "day" and rule.interval == 1 and task.assign_mode != ASSIGN_ROTATION)
    state = task_service.state_of(task)
    found: list[tuple[date, int | None]] = []
    last: date | None = None
    for _round in range(MAX_PER_TASK):
        shown = here.absences.shown(waits, rule, task.anchor_on, state)
        if shown.due_on is None or shown.due_on > until or (last is not None and shown.due_on <= last):
            break
        # Overdue cannot be done in the past: it stands on today and is done today
        on = max(shown.due_on, here.today)
        turn = None
        if task.assign_mode == ASSIGN_ROTATION:
            turn = here.absences.turn(order, state.rotation_pos, here.active, turn_day(shown, here.today))
            who = turn[1] if turn else None
        elif task.assign_mode == ASSIGN_PERSON:
            who = task.assignee_id if task.assignee_id in here.active else None
        else:
            who = None
        found.append((shown.due_on, who))
        last = on
        if once:
            break
        counted = here.absences.counted(waits, rule, task.anchor_on, state, on)
        if turn is not None:
            counted = replace(counted, rotation_pos=turn[0])
        state = recurrence.advance(counted, rule, task.anchor_on, Action("done", on, turn is not None))
        if state.closed:
            break
    return found


def feed(ctx: GroupContext, today: date, language: str | None = None) -> str:
    """The feed of the person the request comes from, in ``language`` (else the one of their
    account, else English: a calendar app does not say which it reads)."""
    public = config.get_public_url()
    host = urlsplit(public).hostname or config.APP_SLUG
    language = next((found for found in (language, ctx.user.locale) if found in NAMES), "en")
    name = f"{NAMES[language]} ({ctx.group.name})"
    lines = [
        "BEGIN:VCALENDAR",
        "VERSION:2.0",
        f"PRODID:-//{_text(config.APP_NAME)}//Tasks//{language.upper()}",
        "CALSCALE:GREGORIAN",
        "METHOD:PUBLISH",
        f"NAME:{_text(name)}",
        f"X-WR-CALNAME:{_text(name)}",
        f"REFRESH-INTERVAL;VALUE=DURATION:{REFRESH}",
        f"X-PUBLISHED-TTL:{REFRESH}",
    ]
    here = task_service.presence(ctx, today)
    tasks = ctx.db.scalars(
        select(Task)
        .join(TaskList, TaskList.id == Task.list_id)
        .where(
            Task.group_id == ctx.group.id,
            Task.closed_at.is_(None),
            Task.due_on.is_not(None),
            TaskList.archived_at.is_(None),
        )
        .options(selectinload(Task.rotation))
        .order_by(Task.id)
    ).all()
    # With METHOD, DTSTAMP is when the feed was written (RFC 5545, 3.8.7.2)
    stamp = datetime.now(UTC).strftime("%Y%m%dT%H%M%SZ")
    events: list[tuple[date, str, list[str]]] = []
    lists = dict(ctx.db.execute(select(TaskList.id, TaskList.name).where(TaskList.group_id == ctx.group.id)).all())
    for task in tasks:
        for due_on, who in dates_of(task, here, today + timedelta(days=AHEAD_DAYS)):
            if who != ctx.user.id:
                continue
            day = max(due_on, today)
            description = [lists[task.list_id]]
            if due_on < today:
                description.append(OVERDUE[language].format(day=_long(due_on, language)))
            if task.note:
                description.append(task.note)
            events.append(
                (
                    day,
                    task.title,
                    [
                        "BEGIN:VEVENT",
                        # One event per date of a task: a date that moves is another event
                        f"UID:task-{task.id}-{_day(day)}@{host}",
                        f"DTSTAMP:{stamp}",
                        f"DTSTART;VALUE=DATE:{_day(day)}",
                        f"DTEND;VALUE=DATE:{_day(day + timedelta(days=1))}",
                        f"SUMMARY:{_text(task.title)}",
                        f"DESCRIPTION:{_text(chr(10).join(description))}",
                        f"URL:{public}/g/{ctx.group.id}/tasks/{task.id}",
                        "TRANSP:TRANSPARENT",
                        "END:VEVENT",
                    ],
                )
            )
    for _day_of, _title, event in sorted(events, key=lambda found: (found[0], found[1].casefold())):
        lines += event
    lines.append("END:VCALENDAR")
    return "".join(f"{folded}\r\n" for line in lines for folded in _fold(line))
