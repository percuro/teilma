"""People without an account in a group: placeholders.

A placeholder is a row in ``users`` that cannot log in and belongs to exactly one group. A group
admin adds them; the others enter expenses and payments for them like for any member.

With a personal link (an Invite with placeholder_user_id), or by saying who they are after opening
any other link into the group, the person takes the place over:
a new account simply becomes the placeholder row; an existing account takes over its
entries, balance and history in that group and the placeholder row disappears.
"""

import json
import secrets

from sqlalchemy import delete, select, update
from sqlalchemy.orm import Session

from app.models.audit import AuditEntry
from app.models.entry import Entry, EntryPayer, EntryShare
from app.models.group import Group, GroupLink, Invite, Membership
from app.models.receipt import Receipt
from app.models.recurring import RecurringExpense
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
    """Move everything of one person in a group to another account (the caller commits).

    The other account must not be in the group yet. The versions of entries stay: what someone has
    open names a person who is gone, so saving it is refused by the check of the members.
    """
    for model, column, scope in (
        (Membership, Membership.user_id, Membership.group_id == group_id),
        (AuditEntry, AuditEntry.user_id, AuditEntry.group_id == group_id),
        (Invite, Invite.created_by, Invite.group_id == group_id),
        (GroupLink, GroupLink.created_by, GroupLink.group_id == group_id),
        (Entry, Entry.created_by, Entry.group_id == group_id),
        (Entry, Entry.deleted_by, Entry.group_id == group_id),
        (EntryPayer, EntryPayer.user_id, EntryPayer.group_id == group_id),
        (EntryShare, EntryShare.user_id, EntryShare.group_id == group_id),
        (Receipt, Receipt.created_by, Receipt.group_id == group_id),
        (RecurringExpense, RecurringExpense.created_by, RecurringExpense.group_id == group_id),
    ):
        db.execute(update(model).where(scope, column == old_user_id).values({column: new_user_id}))
    db.execute(
        update(AuditEntry)
        .where(AuditEntry.group_id == group_id, AuditEntry.entity == "member", AuditEntry.entity_id == old_user_id)
        .values(entity_id=new_user_id)
    )
    # Ids inside stored documents: the usual split, what recurring expenses enter next, the history
    for model, column, scope in (
        (Group, Group.default_split, Group.id == group_id),
        (RecurringExpense, RecurringExpense.template, RecurringExpense.group_id == group_id),
        (AuditEntry, AuditEntry.diff_json, AuditEntry.group_id == group_id),
    ):
        rows = db.execute(select(model.id, column).where(scope, column.is_not(None))).all()
        for row_id, text in rows:
            document = json.loads(text)
            changed = _renamed(document, old_user_id, new_user_id)
            if changed != document:
                changed_text = json.dumps(changed, ensure_ascii=False)
                db.execute(update(model).where(model.id == row_id).values({column: changed_text}))


# Where a user id can stand in a stored document (entry_service.snapshot, schemas.entries.ExpenseBody)
_PERSON_KEYS = ("user_id", "from", "to", "member")
_PEOPLE_KEYS = ("payers", "shares")


def _renamed(value, old: int, new: int):
    """The document with one person's id replaced by another."""
    if isinstance(value, list):
        return [_renamed(item, old, new) for item in value]
    if not isinstance(value, dict):
        return value
    result = {}
    for key, item in value.items():
        if key in _PERSON_KEYS and item == old:
            result[key] = new
        elif key in _PEOPLE_KEYS and isinstance(item, dict):
            result[key] = {str(new) if person == str(old) else person: cents for person, cents in item.items()}
        else:
            result[key] = _renamed(item, old, new)
    return result


def delete_orphans(db: Session, user_ids: list[int]) -> None:
    """Remove placeholders and deleted accounts that are no longer in any group."""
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
