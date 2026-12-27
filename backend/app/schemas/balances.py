from pydantic import BaseModel


class BalanceRead(BaseModel):
    """One person in one group, in the group's currency."""

    user_id: int
    # Above 0 gets money, below 0 owes; all of a group add up to 0
    balance_cents: int
    # Expenses only: what they paid for everyone and what of it was theirs
    paid_cents: int
    share_cents: int
    # Payments between people
    sent_cents: int
    received_cents: int


class TransferRead(BaseModel):
    from_user_id: int
    to_user_id: int
    amount_cents: int
    # Only if this is mine to pay: whether the other one left an IBAN or a PayPal name
    payout: bool


class BalancesRead(BaseModel):
    currency: str
    simplify: bool
    people: list[BalanceRead]
    transfers: list[TransferRead]


class GroupBalanceRead(BaseModel):
    id: int
    name: str
    currency: str
    my_balance_cents: int


class CurrencyTotalRead(BaseModel):
    """What is open for me over all groups of one currency."""

    currency: str
    # Both 0 or more
    owed_to_me_cents: int
    i_owe_cents: int


class PersonBalanceRead(BaseModel):
    """What is open between me and one other person, over all groups of one currency."""

    user_id: int
    display_name: str
    currency: str
    # Above 0: this person owes me
    cents: int
    group_ids: list[int]


class OverviewRead(BaseModel):
    groups: list[GroupBalanceRead]
    totals: list[CurrencyTotalRead]
    people: list[PersonBalanceRead]
