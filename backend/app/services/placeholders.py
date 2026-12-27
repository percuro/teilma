"""People without an account in a household: placeholders.

A placeholder is a row in ``users`` that cannot log in and belongs to exactly one household,
for example a child. A household admin adds them; others tick off tasks for them like for
any member, and the work counts for them.

With a personal link (an Invite with placeholder_user_id) the person takes the place over:
a new account simply becomes the placeholder row; an existing account takes over its
tasks and history in that household and the placeholder row disappears.
"""

import secrets

from sqlalchemy import delete, select, update
from sqlalchemy.orm import Session

from app.models.absence import Absence
from app.models.audit import AuditEntry
from app.models.group import Invite, Membership
from app.models.task import Completion, Task, TaskRotation
from app.models.user import User

# Matches no password hash, so nobody can log in with it
NO_PASSWORD = "!"


def new_placeholder(db: Session, display_name: str) -> User:
    # "~" is not allowed in chosen usernames, so internal names never collide with real ones
    user = User(
        username=f"~new-{secrets.token_hex(8)}",
        display_name=display_name.strip(),
        password_hash=NO_PASSWORD,
        is_active=False,
        placeholder=True,
    )
    db.add(user)
    db.flush()
    user.username = f"~placeholder-{user.id}"
    return user


def reassign(db: Session, group_id: int, old_user_id: int, new_user_id: int) -> None:
    """Move everything of one person in a household to another account (the caller commits).

    The other account must not be in the household yet.
    """
    for model, column, scope in (
        (Membership, Membership.user_id, Membership.group_id == group_id),
        (AuditEntry, AuditEntry.user_id, AuditEntry.group_id == group_id),
        (Invite, Invite.created_by, Invite.group_id == group_id),
        (Task, Task.assignee_id, Task.group_id == group_id),
        (Task, Task.created_by, Task.group_id == group_id),
        (TaskRotation, TaskRotation.user_id, TaskRotation.group_id == group_id),
        (Absence, Absence.user_id, Absence.group_id == group_id),
        (Absence, Absence.created_by, Absence.group_id == group_id),
        (Completion, Completion.done_by, Completion.group_id == group_id),
        (Completion, Completion.recorded_by, Completion.group_id == group_id),
    ):
        db.execute(update(model).where(scope, column == old_user_id).values({column: new_user_id}))
    db.execute(
        update(AuditEntry)
        .where(AuditEntry.group_id == group_id, AuditEntry.entity == "member", AuditEntry.entity_id == old_user_id)
        .values(entity_id=new_user_id)
    )


def delete_orphans(db: Session, user_ids: list[int]) -> None:
    """Remove placeholders and deleted accounts that are no longer in any household."""
    if not user_ids:
        return
    still_member = select(Membership.user_id).where(Membership.user_id.in_(user_ids))
    db.execute(
        delete(User).where(
            User.id.in_(user_ids),
            User.id.not_in(still_member),
            (User.placeholder.is_(True)) | (User.deleted_at.is_not(None)),
        )
    )
