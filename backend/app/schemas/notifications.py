from pydantic import BaseModel, Field


class NotifySettings(BaseModel):
    """Which reminders an account wants, and when; every one can be switched off.

    The hour is in each household's time zone; it applies to every household of the account."""

    # Once a day: what is due today or overdue for me
    digest: bool = True
    digest_hour: int = Field(default=7, ge=0, le=23)
    # The digest includes tasks open to anyone, not only mine
    digest_open: bool = True
    # When someone else gives me a task
    assigned: bool = True
    # Members without an account (children) whose tasks my digest names as well
    digest_for: list[int] = Field(default_factory=list, max_length=20)


class Dependant(BaseModel):
    """A member without an account in one of the account's households."""

    user_id: int
    display_name: str
    group_id: int
    group_name: str


class NotificationsRead(BaseModel):
    settings: NotifySettings
    # This device (the current login) receives push notifications
    this_device: bool
    # Devices of the account that receive them
    devices: int
    # Whom the digest can also be for
    dependants: list[Dependant] = Field(default_factory=list)


class SubscriptionKeys(BaseModel):
    p256dh: str = Field(min_length=80, max_length=100)
    auth: str = Field(min_length=16, max_length=50)


class PushSubscriptionWrite(BaseModel):
    """What PushSubscription.toJSON() gives in the browser, plus the interface language."""

    endpoint: str = Field(min_length=10, max_length=1000)
    keys: SubscriptionKeys
    locale: str | None = Field(default=None, max_length=5)


class PushSubscriptionDelete(BaseModel):
    endpoint: str = Field(min_length=10, max_length=1000)
