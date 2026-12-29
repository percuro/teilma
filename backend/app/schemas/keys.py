import datetime as dt

from pydantic import BaseModel, Field, field_validator

from app.schemas.balances import CurrencyTotalRead, PersonBalanceRead
from app.schemas.entries import MAX_PEOPLE, Amount, Category, Currency, Note, Title


class KeyRead(BaseModel):
    """What a key is for, so the other app can show it."""

    label: str
    scope: str
    display_name: str
    # Only for a key that enters expenses
    group_id: int | None
    group_name: str | None
    currency: str | None
    expires_at: dt.datetime | None


class KeyBalanceRead(BaseModel):
    """One line per currency, also when everything is settled; empty without any group."""

    totals: list[CurrencyTotalRead]


class KeyExpenseWrite(BaseModel):
    """Paid by the key's owner, divided among everyone in the group as they usually do: equally,
    if nothing else is set."""

    title: Title
    date: dt.date
    amount_cents: Amount
    currency: Currency
    category: Category = "other"
    note: Note | None = None


class KeyExpenseRead(BaseModel):
    id: int
    # The page of the expense, below the app's address
    path: str
    group_name: str
    currency: str
    total_cents: int
    my_share_cents: int


class KeyGroupExpenseWrite(KeyExpenseWrite):
    """Divided equally among the people named; left out: as the group usually does. Paid by the
    key's owner, if nobody is named."""

    payer_id: int | None = None
    people: list[int] | None = Field(default=None, min_length=1, max_length=MAX_PEOPLE)

    @field_validator("people")
    @classmethod
    def everyone_once(cls, people: list[int] | None) -> list[int] | None:
        if people is not None and len(set(people)) != len(people):
            raise ValueError("everyone at most once")
        return people


class KeyGroupPersonRead(BaseModel):
    user_id: int
    display_name: str
    me: bool
    # Above 0 gets money, below 0 owes, in the group's currency
    balance_cents: int


class KeyGroupRead(BaseModel):
    id: int
    name: str
    currency: str
    # In the group's time zone: the date of a new expense
    today: dt.date
    # An expense without people named is not divided equally, but by the group's own percentages or shares
    usual_split: bool
    # Everyone who is in the group now
    people: list[KeyGroupPersonRead]


class KeyGroupsRead(BaseModel):
    groups: list[KeyGroupRead]
    # What is open between the owner and each other person, over all groups
    people: list[PersonBalanceRead]
