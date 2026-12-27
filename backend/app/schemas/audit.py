import datetime as dt

from pydantic import BaseModel


class AuditRead(BaseModel):
    id: int
    user_id: int
    entity: str
    entity_id: int
    action: str
    diff: dict | None
    created_at: dt.datetime
    # This is the deletion of an entry that is still deleted: it can be brought back
    restorable: bool


class AuditPage(BaseModel):
    items: list[AuditRead]
    # For the next page (?before=), null at the end
    next: int | None
