"""Pure date logic of recurring tasks: when a task is due, and what ticking it off does.

No database and no clock here: everything works on calendar days, so a change of daylight
saving time cannot move a task. "Today" comes from the household's time zone and the hour its
day ends (`today_in`).

A task keeps only its next due date, not a row per occurrence:

- ``series_due`` is the next regular date of the rule;
- ``due_on`` is the date shown, the same unless the task was postponed (``None``: some day).

Two kinds of repetition:

- **fixed** ("fest"): the dates follow the calendar (bins out every Tuesday, rent on the 1st).
  Ticking off late does not shift the series. What was missed runs together into one overdue
  item: done on day D, the next date is the first one after D (and after the date that was due).
- **floating** ("ab Erledigung"): the next date counts from the day it was done (the filter
  three months after it was last changed).

The web app runs the same rules (frontend/src/lib/recurrence.ts) to show the next date at once
after ticking off without a connection; both are checked against
tests/fixtures/recurrence_cases.json.
"""

import calendar
from dataclasses import dataclass, replace
from datetime import date, datetime, timedelta
from typing import Literal
from zoneinfo import ZoneInfo

Freq = Literal["once", "day", "week", "month", "year"]
Base = Literal["fixed", "floating"]
Status = Literal["overdue", "today", "soon", "later", "someday", "closed"]

FREQS = ("once", "day", "week", "month", "year")
BASES = ("fixed", "floating")
ALL_WEEKDAYS = 0b1111111
LAST = -1
MAX_INTERVAL = 365
# "Soon": due within the next six days, so a week shows at a glance
SOON_DAYS = 6
# A safety net for loops that jump whole periods; real rules need two or three rounds
MAX_ROUNDS = 64


class RuleError(ValueError):
    """A rule that cannot be: the code names what is wrong (for the API's error)."""

    def __init__(self, code: str):
        super().__init__(code)
        self.code = code


@dataclass(frozen=True)
class Rule:
    freq: Freq = "once"
    # Every N days, weeks, months or years
    interval: int = 1
    # week: bit 0 = Monday … bit 6 = Sunday; 0 = the weekday of the anchor
    weekdays: int = 0
    # month, year: the day of the month, 1–31, or -1 for the last day; a day the month lacks
    # becomes its last day (the 31st is the 28th in February)
    month_day: int | None = None
    # month, year: the nth (1–4, or -1 for the last) weekday (0 = Monday) of the month
    nth: int | None = None
    nth_weekday: int | None = None
    # year: the month, 1–12; None = the anchor's month
    month: int | None = None
    base: Base = "fixed"


@dataclass(frozen=True)
class State:
    # The next regular date of the rule; None for a one-off task without a date
    series_due: date | None
    # The date shown: series_due unless postponed; None = some day
    due_on: date | None
    last_done_on: date | None = None
    # Taking turns: the position of whoever's turn it is
    rotation_pos: int = 0
    # A one-off task that is done
    closed: bool = False


Kind = Literal["done", "skip", "postpone"]


@dataclass(frozen=True)
class Action:
    kind: Kind
    # done, skip: the household's day it happened; postpone: the new date
    on: date
    # done: the person whose turn it was did it (or it was done for them), so the turn passes on
    rotate: bool = False


# --- Days ---------------------------------------------------------------------


def today_in(zone: ZoneInfo, now: datetime, day_end_hour: int = 0) -> date:
    """The day ``now`` belongs to in ``zone``. With a day end of e.g. 2, everything before 02:00
    on the local clock still counts for the day before. Only the clock hour is compared, so a
    change of daylight saving time just makes that night an hour shorter or longer."""
    if now.tzinfo is None:
        raise ValueError("now must be timezone-aware")
    local = now.astimezone(zone)
    return local.date() if local.hour >= day_end_hour else local.date() - timedelta(days=1)


def week_start(day: date) -> date:
    return day - timedelta(days=day.weekday())


def last_day(year: int, month: int) -> int:
    return calendar.monthrange(year, month)[1]


def _month_number(day: date) -> int:
    return day.year * 12 + day.month - 1


def _from_month_number(number: int) -> tuple[int, int]:
    return number // 12, number % 12 + 1


def add_months(day: date, months: int) -> date:
    """The same day ``months`` later; a day the month lacks becomes its last day."""
    year, month = _from_month_number(_month_number(day) + months)
    return date(year, month, min(day.day, last_day(year, month)))


# --- The rule -----------------------------------------------------------------


def validate(rule: Rule) -> None:
    """Raise RuleError for a rule that cannot be (the API checks before saving)."""
    if rule.freq not in FREQS:
        raise RuleError("rule_freq")
    if rule.base not in BASES:
        raise RuleError("rule_base")
    if not 1 <= rule.interval <= MAX_INTERVAL:
        raise RuleError("rule_interval")
    if not 0 <= rule.weekdays <= ALL_WEEKDAYS:
        raise RuleError("rule_weekdays")
    by_day = rule.month_day is not None
    by_nth = rule.nth is not None or rule.nth_weekday is not None
    if rule.freq == "once":
        if rule.interval != 1 or rule.weekdays or by_day or by_nth or rule.month is not None:
            raise RuleError("rule_once")
        if rule.base != "fixed":
            raise RuleError("rule_base")
        return
    if rule.weekdays and rule.freq != "week":
        raise RuleError("rule_weekdays")
    if (by_day or by_nth) and rule.freq not in ("month", "year"):
        raise RuleError("rule_day_of_month")
    if by_day and by_nth:
        raise RuleError("rule_day_of_month")
    if by_day and not (1 <= rule.month_day <= 31 or rule.month_day == LAST):
        raise RuleError("rule_month_day")
    if by_nth and (rule.nth not in (1, 2, 3, 4, LAST) or rule.nth_weekday is None or not 0 <= rule.nth_weekday <= 6):
        raise RuleError("rule_nth")
    if rule.month is not None and (rule.freq != "year" or not 1 <= rule.month <= 12):
        raise RuleError("rule_month")
    if rule.base == "floating" and (rule.weekdays or by_day or by_nth or rule.month is not None):
        # Counted from the day it was done: there is no calendar day to keep
        raise RuleError("rule_floating")


def _weekdays(rule: Rule, anchor: date) -> int:
    return rule.weekdays or (1 << anchor.weekday())


def day_of_month(rule: Rule, anchor: date, year: int, month: int) -> date:
    """The rule's day in one month (month and year rules)."""
    last = last_day(year, month)
    if rule.nth is not None and rule.nth_weekday is not None:
        if rule.nth == LAST:
            end = date(year, month, last)
            return end - timedelta(days=(end.weekday() - rule.nth_weekday) % 7)
        first = date(year, month, 1)
        return first + timedelta(days=(rule.nth_weekday - first.weekday()) % 7 + 7 * (rule.nth - 1))
    wanted = rule.month_day if rule.month_day is not None else anchor.day
    return date(year, month, last if wanted == LAST else min(wanted, last))


def is_slot(rule: Rule, anchor: date, day: date) -> bool:
    """Whether a fixed rule is due on ``day`` (the plain definition; the tests compare with it)."""
    if day < anchor or rule.freq == "once":
        return rule.freq == "once" and day == anchor
    n = rule.interval
    if rule.freq == "day":
        return (day - anchor).days % n == 0
    if rule.freq == "week":
        weeks = (week_start(day) - week_start(anchor)).days // 7
        return weeks % n == 0 and bool(_weekdays(rule, anchor) >> day.weekday() & 1)
    if rule.freq == "month":
        months = _month_number(day) - _month_number(anchor)
        return months % n == 0 and day == day_of_month(rule, anchor, day.year, day.month)
    month = rule.month or anchor.month
    years = day.year - anchor.year
    return years % n == 0 and day.month == month and day == day_of_month(rule, anchor, day.year, month)


def _round_up(value: int, step: int) -> int:
    """The smallest multiple of ``step`` that is at least ``value`` (and at least 0)."""
    value = max(value, 0)
    return -(-value // step) * step


def next_slot_after(rule: Rule, anchor: date, day: date) -> date:
    """The first date of a fixed rule strictly after ``day``. Jumps whole periods instead of
    walking day by day, so a rule every 300 days costs no more than a daily one."""
    n = rule.interval
    if rule.freq == "once":
        raise RuleError("rule_once")
    if rule.freq == "day":
        if day < anchor:
            return anchor
        return anchor + timedelta(days=((day - anchor).days // n + 1) * n)
    if rule.freq == "week":
        mask = _weekdays(rule, anchor)
        start = week_start(anchor)
        week = _round_up((week_start(day) - start).days // 7, n)
        for _ in range(MAX_ROUNDS):
            monday = start + timedelta(weeks=week)
            for weekday in range(7):
                candidate = monday + timedelta(days=weekday)
                if mask >> weekday & 1 and candidate > day and candidate >= anchor:
                    return candidate
            week += n
        raise RuntimeError("no date found")
    if rule.freq == "month":
        base = _month_number(anchor)
        months = _round_up(_month_number(day) - base, n)
        for _ in range(MAX_ROUNDS):
            year, month = _from_month_number(base + months)
            candidate = day_of_month(rule, anchor, year, month)
            if candidate > day and candidate >= anchor:
                return candidate
            months += n
        raise RuntimeError("no date found")
    month = rule.month or anchor.month
    years = _round_up(day.year - anchor.year, n)
    for _ in range(MAX_ROUNDS):
        candidate = day_of_month(rule, anchor, anchor.year + years, month)
        if candidate > day and candidate >= anchor:
            return candidate
        years += n
    raise RuntimeError("no date found")


def first_slot_on_or_after(rule: Rule, anchor: date, day: date) -> date:
    return next_slot_after(rule, anchor, day - timedelta(days=1))


def add_interval(rule: Rule, day: date) -> date:
    """A floating rule: the next date counted from the day it was done. Months keep the day
    where they can (31 January + 1 month is 28 February, then 28 March: the day drifts)."""
    n = rule.interval
    if rule.freq == "day":
        return day + timedelta(days=n)
    if rule.freq == "week":
        return day + timedelta(weeks=n)
    if rule.freq == "month":
        return add_months(day, n)
    if rule.freq == "year":
        return add_months(day, 12 * n)
    raise RuleError("rule_once")


def first_due(rule: Rule, anchor: date) -> date:
    """The first date of a new series that starts on ``anchor``."""
    if rule.freq == "once" or rule.base == "floating":
        return anchor
    return first_slot_on_or_after(rule, anchor, anchor)


def upcoming(rule: Rule, anchor: date, start: date, count: int) -> list[date]:
    """The next ``count`` dates from ``start`` on, for the editor's preview. A floating rule
    shows the dates it would have if every time were done on the day it is due."""
    if rule.freq == "once":
        return [start]
    found: list[date] = []
    day = start if rule.base == "floating" else first_slot_on_or_after(rule, anchor, start)
    while len(found) < count:
        found.append(day)
        day = add_interval(rule, day) if rule.base == "floating" else next_slot_after(rule, anchor, day)
    return found


# --- Ticking off --------------------------------------------------------------


def advance(state: State, rule: Rule, anchor: date, action: Action) -> State:
    """The task after it was done, skipped or postponed."""
    if action.kind == "postpone":
        return replace(state, due_on=action.on)
    if rule.freq == "once":
        if action.kind == "skip":
            raise RuleError("skip_once")
        return replace(
            state,
            closed=True,
            last_done_on=action.on,
            rotation_pos=state.rotation_pos + (1 if action.rotate else 0),
        )
    if rule.base == "floating":
        following = add_interval(rule, action.on)
    else:
        # Early counts for the date that is due; late collapses everything up to that day
        reference = max(action.on, state.series_due) if state.series_due else action.on
        following = next_slot_after(rule, anchor, reference)
    done = action.kind == "done"
    return State(
        series_due=following,
        due_on=following,
        last_done_on=action.on if done else state.last_done_on,
        rotation_pos=state.rotation_pos + (1 if done and action.rotate else 0),
        closed=False,
    )


def status(state: State, today: date) -> tuple[Status, int]:
    """Where a task stands today, and by how many days it is overdue (0 otherwise)."""
    if state.closed:
        return "closed", 0
    if state.due_on is None:
        return "someday", 0
    if state.due_on < today:
        return "overdue", (today - state.due_on).days
    if state.due_on == today:
        return "today", 0
    if state.due_on <= today + timedelta(days=SOON_DAYS):
        return "soon", 0
    return "later", 0


def missed_count(rule: Rule, anchor: date, state: State, today: date) -> int:
    """How many more dates of a fixed series passed since the one that is due (shown as a hint,
    never as a pile of items). Stops counting at 99."""
    if rule.freq == "once" or rule.base == "floating" or state.closed or state.series_due is None:
        return 0
    count = 0
    day = state.series_due
    while count < 99:
        day = next_slot_after(rule, anchor, day)
        if day > today:
            break
        count += 1
    return count
