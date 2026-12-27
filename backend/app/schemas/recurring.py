import datetime as dt
from typing import Literal

from pydantic import BaseModel, Field, model_validator

from app.schemas.entries import ExpenseBody
from app.services.schedule import MAX_EVERY


class RecurringWrite(BaseModel):
    expense: ExpenseBody
    unit: Literal["week", "month", "year"]
    # Every n weeks, months or years
    every: int = Field(default=1, ge=1, le=MAX_EVERY)
    # The first date; the day of the month (or week, or year) follows from it
    starts_on: dt.date
    # The last date it may be entered on
    ends_on: dt.date | None = None

    @model_validator(mode="after")
    def in_order(self):
        if self.ends_on is not None and self.ends_on < self.starts_on:
            raise ValueError("ends before it starts")
        return self


class RecurringUpdate(RecurringWrite):
    version: int


class RecurringResume(BaseModel):
    # Enter the dates that passed while it was paused as well
    catch_up: bool


class TemplatePayer(BaseModel):
    user_id: int
    amount_cents: int


class TemplateShare(BaseModel):
    user_id: int
    value: int | None


class TemplateRead(BaseModel):
    """The stored expense as it was saved. Not checked again: one that no longer fits (a currency
    the app does not know any more) can still be seen, changed and deleted."""

    title: str
    note: str | None
    category: str
    amount_cents: int
    currency: str
    rate: str | None
    total_cents: int | None
    payers: list[TemplatePayer]
    method: str
    shares: list[TemplateShare]


class RecurringRead(BaseModel):
    id: int
    expense: TemplateRead
    unit: str
    every: int
    starts_on: dt.date
    ends_on: dt.date | None
    # The next date it is entered on, null when it has ended
    next_on: dt.date | None
    paused_at: dt.datetime | None
    # manual, person_left, no_rate, invalid
    pause_reason: str | None
    # How many dates have passed while it is paused
    missed: int
    version: int
    created_by: int
    created_at: dt.datetime
