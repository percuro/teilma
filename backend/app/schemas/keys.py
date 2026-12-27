import datetime as dt

from pydantic import BaseModel

from app.schemas.balances import CurrencyTotalRead
from app.schemas.entries import Amount, Category, Currency, Note, Title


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
    """Paid by the key's owner, divided equally among everyone in the group."""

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
