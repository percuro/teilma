from datetime import datetime

from pydantic import BaseModel, Field

from app.schemas.auth import Email


class GroupCreate(BaseModel):
    name: str = Field(min_length=1, max_length=80)


class GroupUpdate(BaseModel):
    """Only the fields that are sent change; timezone null = the instance default."""

    name: str | None = Field(default=None, min_length=1, max_length=80)
    timezone: str | None = Field(default=None, max_length=64)
    # Until this hour of the night it is still the day before (0 = midnight)
    day_end_hour: int | None = Field(default=None, ge=0, le=5)


class MemberRead(BaseModel):
    user_id: int
    username: str
    display_name: str
    role: str
    active: bool
    # The account was deleted; what it entered stays under an anonymous name
    deleted: bool = False
    # A person without an account (added by an admin), e.g. a child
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
    """Optional body of a new household link: send it by e-mail as well."""

    email: Email | None = None


class GroupRead(BaseModel):
    id: int
    name: str
    timezone: str | None
    effective_timezone: str
    day_end_hour: int
    today: str
    my_role: str
    members: list[MemberRead]


class GroupDelete(BaseModel):
    # The household's name, typed again as confirmation
    name: str = Field(min_length=1, max_length=80)
