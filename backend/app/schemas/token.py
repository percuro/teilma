from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field, field_validator


class TokenCreate(BaseModel):
    label: str = Field(min_length=1, max_length=80)
    group_id: int
    # A key reads the day and may tick off, or it opens the calendar feed and nothing else
    scopes: list[Literal["read", "tick", "calendar"]] = Field(min_length=1, max_length=2)
    # 30, 90 or 365 days; left out: until revoked
    expires_in_days: Literal[30, 90, 365] | None = None

    @field_validator("scopes")
    @classmethod
    def calendar_stands_alone(cls, scopes: list[str]) -> list[str]:
        # Its key stands in an address, so it must never open more than the feed
        if "calendar" in scopes and set(scopes) != {"calendar"}:
            raise ValueError("a calendar key opens nothing else")
        return scopes


class TokenRead(BaseModel):
    id: int
    label: str
    group_id: int
    group_name: str
    scopes: list[str]
    created_at: datetime
    last_used_at: datetime | None
    expires_at: datetime | None
    revoked_at: datetime | None


class TokenCreated(TokenRead):
    # Shown once; only its hash is stored
    token: str
