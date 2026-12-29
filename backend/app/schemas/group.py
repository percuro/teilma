from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field

from app.schemas.auth import Email
from app.schemas.entries import MAX_PEOPLE
from app.services.money import GROUP_CURRENCIES

GroupCurrency = Literal[GROUP_CURRENCIES]


class DefaultShare(BaseModel):
    user_id: int
    # Hundredths of a percent or of a share; 0 = usually has no part in it
    value: int = Field(ge=0, le=1_000_000)


class DefaultSplit(BaseModel):
    """How the group usually divides: what the form for a new expense starts with."""

    method: Literal["percent", "shares"]
    shares: list[DefaultShare] = Field(min_length=1, max_length=MAX_PEOPLE)


class DefaultSplitRead(DefaultSplit):
    # Exactly these people are in the group now. Otherwise expenses start divided equally
    applies: bool


class GroupCreate(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    currency: GroupCurrency = "EUR"


class GroupUpdate(BaseModel):
    """Only the fields that are sent change; timezone null = the instance default, default_split
    null = equally."""

    name: str | None = Field(default=None, min_length=1, max_length=80)
    timezone: str | None = Field(default=None, max_length=64)
    # Only while the group has no entries
    currency: GroupCurrency | None = None
    # As few payments as possible, instead of each debt by itself
    simplify: bool | None = None
    # A value for everybody who is in the group
    default_split: DefaultSplit | None = None


class MemberRead(BaseModel):
    user_id: int
    username: str
    display_name: str
    role: str
    active: bool
    # The account was deleted; what it entered stays under an anonymous name
    deleted: bool = False
    # A person without an account (added by an admin)
    placeholder: bool = False
    # Admins only: until when the open personal link of a placeholder works
    link_expires_at: datetime | None = None


class MemberUpdate(BaseModel):
    role: str | None = Field(default=None, pattern=r"^(admin|member)$")
    active: bool | None = None
    # Only for people without an account
    display_name: str | None = Field(default=None, min_length=1, max_length=80)


class PlaceholderCreate(BaseModel):
    display_name: str = Field(min_length=1, max_length=80)


class InviteCreate(BaseModel):
    """Optional body of a new group link: send it by e-mail as well."""

    email: Email | None = None


class GroupLinkRead(BaseModel):
    """The link everybody can join with; all null when there is none."""

    # Also null when SECRETS_KEY changed since: the link still works, but only a new one can be shown
    url: str | None
    expires_at: datetime | None
    # How many people joined with it, and how many can
    uses: int | None
    max_uses: int


class GroupRead(BaseModel):
    id: int
    name: str
    timezone: str | None
    effective_timezone: str
    today: str
    currency: str
    # It has entries, so its currency stays
    currency_locked: bool
    simplify: bool
    # null = equally
    default_split: DefaultSplitRead | None
    my_role: str
    members: list[MemberRead]


class GroupDelete(BaseModel):
    # The group's name, typed again as confirmation
    name: str = Field(min_length=1, max_length=80)
