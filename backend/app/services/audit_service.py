import json
from datetime import date, datetime

from sqlalchemy import and_, func, or_, select
from sqlalchemy.orm import Session

from app.models.audit import AuditEntry
from app.models.entry import Entry
from app.models.user import User
from app.services.access import GroupContext


def _default(value):
    if isinstance(value, (date, datetime)):
        return value.isoformat()
    raise TypeError(type(value))


def record(ctx: GroupContext, entity: str, entity_id: int, action: str, data: dict | None = None) -> None:
    """Audit entry in the current transaction (the caller commits)."""
    ctx.db.add(
        AuditEntry(
            group_id=ctx.group.id,
            user_id=ctx.user.id,
            entity=entity,
            entity_id=entity_id,
            action=action,
            diff_json=json.dumps(data, default=_default, ensure_ascii=False) if data is not None else None,
        )
    )


def record_join(db: Session, group_id: int, user: User) -> None:
    """Someone joined with a link: they are not in the group yet, so there is no context for it."""
    data = {"display_name": user.display_name, "placeholder": False}
    db.add(
        AuditEntry(
            group_id=group_id,
            user_id=user.id,
            entity="member",
            entity_id=user.id,
            action="create",
            diff_json=json.dumps(data, ensure_ascii=False),
        )
    )


def list_page(ctx: GroupContext, before: int | None = None, entry: int | None = None, limit: int = 50) -> dict:
    query = select(AuditEntry).where(AuditEntry.group_id == ctx.group.id)
    if before is not None:
        query = query.where(AuditEntry.id < before)
    if entry is not None:
        # Its photos are part of what happened to it
        photo = and_(AuditEntry.entity == "receipt", func.json_extract(AuditEntry.diff_json, "$.entry") == entry)
        query = query.where(or_(and_(AuditEntry.entity == "entry", AuditEntry.entity_id == entry), photo))
    rows = list(ctx.db.scalars(query.order_by(AuditEntry.id.desc()).limit(limit + 1)))
    page = rows[:limit]
    restorable = _restorable(ctx, page)
    return {
        "items": [
            {
                "id": row.id,
                "user_id": row.user_id,
                "entity": row.entity,
                "entity_id": row.entity_id,
                "action": row.action,
                "diff": json.loads(row.diff_json) if row.diff_json else None,
                "created_at": row.created_at,
                "restorable": row.id in restorable,
            }
            for row in page
        ],
        "next": page[-1].id if len(rows) > limit else None,
    }


def _restorable(ctx: GroupContext, page: list[AuditEntry]) -> set[int]:
    """The rows that deleted an entry which is deleted now; the last one, if it happened before."""
    deleted = {row.entity_id for row in page if row.entity == "entry" and row.action == "delete"}
    if not deleted:
        return set()
    query = (
        select(func.max(AuditEntry.id))
        .join(Entry, Entry.id == AuditEntry.entity_id)
        .where(
            AuditEntry.group_id == ctx.group.id,
            AuditEntry.entity == "entry",
            AuditEntry.action == "delete",
            AuditEntry.entity_id.in_(deleted),
            Entry.group_id == ctx.group.id,
            Entry.deleted_at.is_not(None),
        )
        .group_by(AuditEntry.entity_id)
    )
    return set(ctx.db.scalars(query))
