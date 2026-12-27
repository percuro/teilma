import datetime as dt
from typing import Annotated, Literal

from pydantic import AfterValidator, BaseModel, Field, model_validator

from app.models.entry import CATEGORIES
from app.schemas.receipts import ReceiptRead
from app.services.money import MAX_AMOUNT, MAX_TOTAL, currencies

MAX_PEOPLE = 50


def _known_currency(value: str) -> str:
    if value not in currencies():
        raise ValueError("unknown currency")
    return value


def _stripped(value: str) -> str:
    value = value.strip()
    if not value:
        raise ValueError("must not be empty")
    return value


Currency = Annotated[str, Field(min_length=3, max_length=3), AfterValidator(_known_currency)]
Amount = Annotated[int, Field(gt=0, le=MAX_AMOUNT)]
Total = Annotated[int, Field(gt=0, le=MAX_TOTAL)]
Title = Annotated[str, Field(min_length=1, max_length=120), AfterValidator(_stripped)]
Note = Annotated[str, Field(max_length=1000)]
Category = Literal[CATEGORIES]
Method = Literal["equal", "amounts", "percent", "shares"]


class PayerWrite(BaseModel):
    user_id: int
    # In the expense's currency
    amount_cents: Amount


class ShareWrite(BaseModel):
    user_id: int
    # Cents of the expense's currency, hundredths of a percent or of a share; not for "equal"
    value: Amount | None = None


class ExpenseBody(BaseModel):
    """An expense without its date (a recurring one keeps exactly this)."""

    title: Title
    note: Note | None = None
    category: Category = "other"
    amount_cents: Amount
    currency: Currency
    # Another currency than the group's: the rate, or the total in the group's currency as it was
    # charged. Neither: the reference rate of the expense's date
    rate: str | None = Field(default=None, max_length=24)
    total_cents: Total | None = None
    payers: list[PayerWrite] = Field(min_length=1, max_length=MAX_PEOPLE)
    method: Method = "equal"
    shares: list[ShareWrite] = Field(min_length=1, max_length=MAX_PEOPLE)

    @model_validator(mode="after")
    def consistent(self):
        if self.rate is not None and self.total_cents is not None:
            raise ValueError("either rate or total_cents")
        for people in (self.payers, self.shares):
            if len({row.user_id for row in people}) != len(people):
                raise ValueError("everyone at most once")
        return self


class ExpenseWrite(ExpenseBody):
    date: dt.date


class ExpenseUpdate(ExpenseWrite):
    # As it was read: if someone changed it since, the answer is 409 changed_meanwhile
    version: int


class PaymentWrite(BaseModel):
    """Money from one person to another, in the group's currency."""

    date: dt.date
    from_user_id: int
    to_user_id: int
    amount_cents: Total
    note: Note | None = None

    @model_validator(mode="after")
    def two_people(self):
        if self.from_user_id == self.to_user_id:
            raise ValueError("two different people")
        return self


class PaymentUpdate(PaymentWrite):
    version: int


class PayerRead(BaseModel):
    user_id: int
    amount_cents: int
    total_cents: int


class ShareRead(BaseModel):
    user_id: int
    value: int | None
    total_cents: int


class EntryRead(BaseModel):
    id: int
    kind: Literal["expense", "payment"]
    date: dt.date
    title: str
    note: str | None
    category: str
    amount_cents: int
    currency: str
    rate: str | None
    # none, ecb, manual, total (the total was entered itself)
    rate_source: str
    rate_date: dt.date | None
    # In the group's currency
    total_cents: int
    method: str
    payers: list[PayerRead]
    shares: list[ShareRead]
    receipts: list[ReceiptRead]
    version: int
    recurring_id: int | None
    source: str | None
    created_by: int
    created_at: dt.datetime
    updated_at: dt.datetime | None
    deleted_at: dt.datetime | None
    deleted_by: int | None


class MonthRead(BaseModel):
    """Expenses of one month, without payments."""

    # 2026-11
    month: str
    total_cents: int
    # The share of whoever asks
    my_share_cents: int


class EntryPage(BaseModel):
    items: list[EntryRead]
    # For the next page (?before=), null at the end
    next: str | None
    # The months of the items on this page
    months: list[MonthRead]


class RateRead(BaseModel):
    currency: str
    # One unit of it in the group's currency; null when there is no reference rate for that day
    rate: str | None
    rate_date: dt.date | None
