from datetime import datetime

from sqlalchemy import DateTime, ForeignKey, Integer, String, func
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.db.database import Base
from app.models.group import Group
from app.models.user import User

# Reading the owner's own balance over all their groups (a tile on a start page)
SCOPE_BALANCE = "balance"
# Entering expenses in one group in the owner's name; reads nothing but that group's name
SCOPE_EXPENSES = "expenses"
# The owner's groups with their people and balances, and entering expenses in each of them. Not
# offered for keys made by hand: only the overview gets it, by connecting (connect_service)
SCOPE_GROUPS = "groups"
# Making a one-time link for somebody the overview invites (connect_service.invite). Also only for a
# connection, and only from somebody who may invite here themselves
SCOPE_INVITE = "invite"
SCOPES = (SCOPE_BALANCE, SCOPE_EXPENSES, SCOPE_GROUPS, SCOPE_INVITE)


class ApiToken(Base):
    """A key for another app; what it opens is listed in token_service. Only its hash is stored."""

    __tablename__ = "api_tokens"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    # The one group an "expenses" key reaches; leaving the group makes the key useless.
    # NULL for every other key
    group_id: Mapped[int | None] = mapped_column(ForeignKey("groups.id", ondelete="CASCADE"), nullable=True, index=True)
    # The group an "invite" key lets people into, NULL: only to an account of their own. Not in
    # group_id, which ends the key with the group: this one reads all groups of its owner and stays
    invite_group_id: Mapped[int | None] = mapped_column(ForeignKey("groups.id", ondelete="SET NULL"), nullable=True)
    label: Mapped[str] = mapped_column(String(80), nullable=False)
    token_hash: Mapped[str] = mapped_column(String(64), nullable=False, unique=True, index=True)
    # Comma-separated
    scopes: Mapped[str] = mapped_column(String(32), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime, nullable=False, server_default=func.now())
    last_used_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    # None: does not expire
    expires_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)

    user: Mapped[User] = relationship()
    group: Mapped[Group | None] = relationship(foreign_keys=[group_id])
    invite_group: Mapped[Group | None] = relationship(foreign_keys=[invite_group_id])

    @property
    def scope_set(self) -> frozenset[str]:
        return frozenset(scope for scope in self.scopes.split(",") if scope)
