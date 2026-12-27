"""The dates of a recurring expense, always counted from its first date (docs/calculation.md)."""

from calendar import monthrange
from collections.abc import Iterator
from datetime import date, timedelta

UNITS = ("week", "month", "year")
MAX_EVERY = 12


def occurrence(starts_on: date, unit: str, every: int, index: int) -> date:
    if unit == "week":
        return starts_on + timedelta(weeks=every * index)
    months = every * index * (12 if unit == "year" else 1)
    year, month = divmod(starts_on.year * 12 + starts_on.month - 1 + months, 12)
    month += 1
    return date(year, month, min(starts_on.day, monthrange(year, month)[1]))


def occurrences(starts_on: date, unit: str, every: int, ends_on: date | None = None) -> Iterator[date]:
    index = 0
    while True:
        day = occurrence(starts_on, unit, every, index)
        if ends_on is not None and day > ends_on:
            return
        yield day
        index += 1


def next_after(starts_on: date, unit: str, every: int, ends_on: date | None, after: date | None) -> date | None:
    """The first date later than ``after`` (None: the very first), or None when it has ended."""
    for day in occurrences(starts_on, unit, every, ends_on):
        if after is None or day > after:
            return day
    return None
