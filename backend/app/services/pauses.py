"""Days on which a task rests: its own pause, and the days people are away.

Pure date logic like app.services.recurrence, and like it never written into a task: a task
keeps where its series stands, and what is shown is worked out from it each time. Taking a
pause or an absence away therefore brings everything back as it was.

A task rests on a day when

- the task itself is paused and the day is before the day it goes on (``resume_on``), or
- the whole household is away on that day, or
- everyone it waits for is away on that day: the person it is for, or all who take turns.
  A task for anyone waits for nobody.

What that does:

- A date that falls on a day of rest moves to the first day after the rest: for a fixed series
  to its next regular date from then on (the dates in between are dropped, not missed), for
  everything else to that day itself.
- While a task rests today and the rest holds it back (the date it keeps is before the day it
  goes on), it is "paused": not overdue, no reminder. A task that is due after the rest anyway
  is not paused, it is simply due then.
- Taking turns: whoever is away on the day the task is due is passed over. If all are away the
  task rests (see above).

The web app runs the same rules (frontend/src/lib/pauses.ts); both are checked against
tests/fixtures/pause_cases.json.
"""

from collections.abc import Iterable
from dataclasses import dataclass, replace
from datetime import date, timedelta
from typing import Literal

from app.services import recurrence
from app.services.recurrence import Rule, State

Why = Literal["task", "household", "away"]
ONE_DAY = timedelta(days=1)
# A safety net; a chain of rests is as long as the household has absences
MAX_ROUNDS = 400


@dataclass(frozen=True)
class Away:
    """Days someone is away, both ends included. ``user_id`` None: the whole household."""

    user_id: int | None
    from_on: date
    to_on: date


@dataclass(frozen=True)
class Rest:
    """A task rests: the first day it goes on, and why it rested on the day asked about."""

    back_on: date
    why: Why


@dataclass(frozen=True)
class Waits:
    """What can make one task rest: its own pause and the people it waits for (those still in
    the household: the person it is for, or everyone who takes turns; nobody for "anyone")."""

    resume_on: date | None = None
    people: tuple[int, ...] = ()


class Absences:
    """The absences of one household."""

    def __init__(self, aways: Iterable[Away] = ()):
        self._spans: dict[int | None, list[tuple[date, date]]] = {}
        for away in aways:
            self._spans.setdefault(away.user_id, []).append((away.from_on, away.to_on))

    def last_day(self, user_id: int | None, day: date) -> date | None:
        """The last day of the absence of this person (None: of the household) that holds on
        ``day``; None when not away."""
        ends = [to_on for from_on, to_on in self._spans.get(user_id, ()) if from_on <= day <= to_on]
        return max(ends) if ends else None

    def is_away(self, user_id: int, day: date) -> bool:
        return self.last_day(user_id, day) is not None or self.last_day(None, day) is not None

    def _reason(self, waits: Waits, day: date) -> tuple[date, Why] | None:
        """Why the task rests on ``day`` and the last day of that reason."""
        if waits.resume_on is not None and day < waits.resume_on:
            return waits.resume_on - ONE_DAY, "task"
        if (end := self.last_day(None, day)) is not None:
            return end, "household"
        if waits.people:
            ends = [self.last_day(user_id, day) for user_id in waits.people]
            if all(end is not None for end in ends):
                # The first one back ends it
                return min(ends), "away"
        return None

    def rest(self, waits: Waits, day: date) -> Rest | None:
        """Whether the task rests on ``day``; rests that follow each other count as one."""
        first: Why | None = None
        back = day
        for _ in range(MAX_ROUNDS):
            found = self._reason(waits, back)
            if found is None:
                break
            first = first or found[1]
            back = found[0] + ONE_DAY
        return Rest(back, first) if first else None

    def shift(self, waits: Waits, rule: Rule, anchor: date, day: date, seen_on: date | None = None) -> date:
        """``day`` if the task does not rest then, else its first date after the rest. With
        ``seen_on`` only rests that are over on that day move the date."""
        fixed = rule.freq != "once" and rule.base == "fixed"
        for _ in range(MAX_ROUNDS):
            rest = self.rest(waits, day)
            if rest is None or (seen_on is not None and rest.back_on > seen_on):
                break
            day = recurrence.first_slot_on_or_after(rule, anchor, rest.back_on) if fixed else rest.back_on
        return day

    def shown(self, waits: Waits, rule: Rule, anchor: date, state: State, seen_on: date | None = None) -> State:
        """The task as it stands with its rests: both dates moved past them."""
        if state.closed:
            return state
        series = state.series_due and self.shift(waits, rule, anchor, state.series_due, seen_on)
        if state.due_on == state.series_due:
            return replace(state, series_due=series, due_on=series)
        due = state.due_on and self.shift(waits, rule, anchor, state.due_on, seen_on)
        return replace(state, series_due=series, due_on=due)

    def counted(self, waits: Waits, rule: Rule, anchor: date, state: State, on: date) -> State:
        """The task as a tick on day ``on`` finds it. A rest that is over by then has moved the
        date, so done a little early after a holiday counts for the first date after it. Done
        before or during a rest counts for the date as it was: the bins taken out the evening
        before leaving count for the date in the holiday, not for the one after coming back."""
        return self.shown(waits, rule, anchor, state, seen_on=on)

    def status(self, waits: Waits, stored: State, shown: State, today: date) -> tuple[str, int, Rest | None]:
        """Where a task stands today (``stored``: as kept, ``shown``: after ``shown()``): as
        recurrence.status, but "paused" while it rests today and the rest holds it back."""
        status, overdue = recurrence.status(shown, today)
        if status in ("closed", "someday"):
            return status, overdue, None
        rest = self.rest(waits, today)
        if rest is not None and stored.due_on is not None and stored.due_on < rest.back_on:
            return "paused", 0, rest
        return status, overdue, None

    def missed(self, waits: Waits, rule: Rule, anchor: date, shown: State, today: date) -> int:
        """As recurrence.missed_count, without the dates that fell on days of rest."""
        if rule.freq == "once" or rule.base == "floating" or shown.closed or shown.series_due is None:
            return 0
        count = 0
        day = shown.series_due
        for _ in range(MAX_ROUNDS):
            day = recurrence.next_slot_after(rule, anchor, day)
            if day > today or count >= 99:
                break
            if self.rest(waits, day) is None:
                count += 1
        return count

    def turn(self, order: list[int], pos: int, active: set[int], day: date) -> tuple[int, int] | None:
        """Whose turn it is on ``day``: from ``pos`` on, the first one still in the household
        and not away that day (position in the order, person). If all are away, the first one
        still in the household."""
        if not order:
            return None
        members = [
            ((pos + step) % len(order), order[(pos + step) % len(order)])
            for step in range(len(order))
            if order[(pos + step) % len(order)] in active
        ]
        for index, user_id in members:
            if not self.is_away(user_id, day):
                return index, user_id
        return members[0] if members else None


def turn_day(shown: State, today: date) -> date:
    """The day that decides whose turn it is: the day the task is due, today once it is late."""
    return max(shown.due_on, today) if shown.due_on else today
