from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field, model_validator


class TokenCreate(BaseModel):
    label: str = Field(min_length=1, max_length=80)
    # balance: the owner's balance over all groups. expenses: enter expenses in one group
    scopes: list[Literal["balance", "expenses"]] = Field(min_length=1, max_length=1)
    # The group of an "expenses" key
    group_id: int | None = None
    # 30, 90 or 365 days; left out: until revoked
    expires_in_days: Literal[30, 90, 365] | None = None

    @model_validator(mode="after")
    def group_for_expenses_only(self):
        if (self.scopes == ["expenses"]) != (self.group_id is not None):
            raise ValueError("a key for expenses needs a group, a key for the balance has none")
        return self


class TokenRead(BaseModel):
    id: int
    label: str
    group_id: int | None
    group_name: str | None
    # The group a key with the scope "invite" lets people into
    invite_group_name: str | None
    scopes: list[str]
    created_at: datetime
    last_used_at: datetime | None
    expires_at: datetime | None
    revoked_at: datetime | None


class TokenCreated(TokenRead):
    # Shown once; only its hash is stored
    token: str
