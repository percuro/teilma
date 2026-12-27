from pydantic import BaseModel, Field


class NotifySettings(BaseModel):
    """What an account wants to be told about entries it is part of; every one can be switched off."""

    expenses: bool = True
    # Someone changed, deleted or brought back an expense
    changes: bool = True
    payments: bool = True
    # A recurring expense was entered by itself, or is paused and needs someone
    recurring: bool = True


class NotificationsRead(BaseModel):
    settings: NotifySettings
    # This device (the current login) receives push notifications
    this_device: bool
    # Devices of the account that receive them
    devices: int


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
