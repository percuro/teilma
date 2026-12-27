"""The day of a household for other apps (GET /groups/{id}/today, /days, and
/tasks/{task}/ticks/{date}): stable until 1.0 changes it, see app/api/contract.py."""

from datetime import date

from pydantic import BaseModel


class TodayTask(BaseModel):
    # Its page in the app: /g/{group}/tasks/{id}
    id: int
    title: str
    # The name of its list
    list: str
    due_on: date
    # Days past due_on on the asked day; 0 = due that day
    overdue_days: int
    # Whom it is for now: the person or whose turn it is; None = anyone
    turn_name: str | None


class Person(BaseModel):
    id: int
    name: str


class TodayWeek(BaseModel):
    """Monday to Sunday around the asked day."""

    # Ticked off in that week so far
    done: int
    # Those, and what is still due by its Sunday (overdue included; what repeats counts once, with its next date)
    total: int


class Today(BaseModel):
    date: date
    # Today: what is due today or overdue; tomorrow: what falls due tomorrow. Soonest first
    due: list[TodayTask]
    # Further tasks that did not fit into `due`
    more: int
    # Tasks ticked off on that day
    done: int
    week: TodayWeek
    # The members, in the order of the household: whom a tick can count for
    people: list[Person]


class DueTask(TodayTask):
    # The day it stands on: due_on, or the household's today when it is overdue
    day: date
    # False: the task's next date. True: a further date of a task that repeats, if everything before
    # is done on its day
    expected: bool


class DoneTask(BaseModel):
    day: date
    # None: the task was deleted since
    id: int | None
    title: str
    # Whom it counts for; None: someone who is gone
    name: str | None


class Days(BaseModel):
    """Several days of the household (GET /groups/{id}/days)."""

    # The household's today
    today: date
    # The asked days, both included
    start: date
    end: date
    # What falls due, from today on; a task that comes every single day only with its next date
    due: list[DueTask]
    # What was ticked off; skipped tasks are not in it
    done: list[DoneTask]


class TickWrite(BaseModel):
    # Whom it counts for; left out: whom the task is for, or whose turn it is
    done_by: int | None = None


class TickRead(BaseModel):
    """A task's date as it stands now (PUT and DELETE /groups/{id}/tasks/{task}/ticks/{date})."""

    id: int
    due_on: date
    done: bool
    # Whom it counts for; None: not done, or someone who is gone
    name: str | None
