import datetime as dt

from sqlalchemy import (
    CheckConstraint,
    Date,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    String,
    UniqueConstraint,
    func,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.db.database import Base
from app.models.receipt import Receipt

KIND_EXPENSE = "expense"
KIND_PAYMENT = "payment"

CATEGORIES = (
    "groceries",
    "eating_out",
    "household",
    "rent",
    "utilities",
    "transport",
    "travel",
    "leisure",
    "children",
    "health",
    "gifts",
    "other",
)

SPLIT_EQUAL = "equal"
SPLIT_AMOUNTS = "amounts"
SPLIT_PERCENT = "percent"
SPLIT_SHARES = "shares"

# Where the rate of an amount in another currency comes from. "total": what the bank charged was
# entered itself, and the rate follows from it
RATE_NONE = "none"
RATE_ECB = "ecb"
RATE_MANUAL = "manual"
RATE_TOTAL = "total"


class Entry(Base):
    """An expense that is shared, or a payment from one person to another.

    ``total_cents`` and the ``total_cents`` of the payers and shares are in the group's currency
    and add up exactly; balances are calculated from these stored numbers and nothing else
    (docs/calculation.md). They change only when someone changes the entry."""

    __tablename__ = "entries"
    __table_args__ = (
        CheckConstraint("kind IN ('expense', 'payment')", name="ck_entry_kind"),
        CheckConstraint("amount_cents > 0 AND total_cents > 0", name="ck_entry_amounts"),
        # A recurring expense is entered once per date, also after a crash in between
        UniqueConstraint("recurring_id", "recurring_on", name="uq_entry_recurring"),
        Index("ix_entries_group_date", "group_id", "date", "id"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    group_id: Mapped[int] = mapped_column(ForeignKey("groups.id", ondelete="CASCADE"), nullable=False)
    kind: Mapped[str] = mapped_column(String(10), nullable=False)
    date: Mapped[dt.date] = mapped_column(Date, nullable=False)
    # Empty for a payment
    title: Mapped[str] = mapped_column(String(120), nullable=False)
    note: Mapped[str | None] = mapped_column(String(1000), nullable=True)
    category: Mapped[str] = mapped_column(String(16), nullable=False)
    # As entered, in its own currency
    amount_cents: Mapped[int] = mapped_column(Integer, nullable=False)
    currency: Mapped[str] = mapped_column(String(3), nullable=False)
    # One unit of ``currency`` in the group's currency; NULL when they are the same
    rate: Mapped[str | None] = mapped_column(String(32), nullable=True)
    rate_source: Mapped[str] = mapped_column(String(8), nullable=False, default=RATE_NONE)
    # The day the rate is from (ECB only)
    rate_date: Mapped[dt.date | None] = mapped_column(Date, nullable=True)
    # In the group's currency, fixed when the entry is saved
    total_cents: Mapped[int] = mapped_column(Integer, nullable=False)
    split_method: Mapped[str] = mapped_column(String(8), nullable=False, default=SPLIT_EQUAL)
    # Counts up with every change: a form opened before someone else's change does not overwrite it.
    # SQLAlchemy counts, and two changes at the same moment end in StaleDataError (app.main: 409)
    version: Mapped[int] = mapped_column(Integer, nullable=False)
    recurring_id: Mapped[int | None] = mapped_column(
        ForeignKey("recurring_expenses.id", ondelete="SET NULL"), nullable=True, index=True
    )
    recurring_on: Mapped[dt.date | None] = mapped_column(Date, nullable=True)
    # Another app entered it: the label of the key it used
    source: Mapped[str | None] = mapped_column(String(80), nullable=True)
    created_by: Mapped[int] = mapped_column(ForeignKey("users.id"), nullable=False)
    created_at: Mapped[dt.datetime] = mapped_column(DateTime, nullable=False, server_default=func.now())
    updated_at: Mapped[dt.datetime | None] = mapped_column(DateTime, nullable=True)
    # Deleted entries stay and can be brought back; they count for nothing
    deleted_at: Mapped[dt.datetime | None] = mapped_column(DateTime, nullable=True)
    deleted_by: Mapped[int | None] = mapped_column(ForeignKey("users.id"), nullable=True)

    payers: Mapped[list["EntryPayer"]] = relationship(
        cascade="all, delete-orphan", order_by="EntryPayer.user_id", lazy="selectin"
    )
    shares: Mapped[list["EntryShare"]] = relationship(
        cascade="all, delete-orphan", order_by="EntryShare.user_id", lazy="selectin"
    )
    receipts: Mapped[list[Receipt]] = relationship(
        cascade="all, delete-orphan", order_by=Receipt.id, lazy="selectin", passive_deletes=True
    )

    __mapper_args__ = {"version_id_col": version}


class EntryPayer(Base):
    __tablename__ = "entry_payers"
    __table_args__ = (UniqueConstraint("entry_id", "user_id", name="uq_entry_payer"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    group_id: Mapped[int] = mapped_column(ForeignKey("groups.id", ondelete="CASCADE"), nullable=False, index=True)
    entry_id: Mapped[int] = mapped_column(ForeignKey("entries.id", ondelete="CASCADE"), nullable=False)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), nullable=False, index=True)
    # In the entry's currency
    amount_cents: Mapped[int] = mapped_column(Integer, nullable=False)
    # In the group's currency
    total_cents: Mapped[int] = mapped_column(Integer, nullable=False)


class EntryShare(Base):
    __tablename__ = "entry_shares"
    __table_args__ = (UniqueConstraint("entry_id", "user_id", name="uq_entry_share"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    group_id: Mapped[int] = mapped_column(ForeignKey("groups.id", ondelete="CASCADE"), nullable=False, index=True)
    entry_id: Mapped[int] = mapped_column(ForeignKey("entries.id", ondelete="CASCADE"), nullable=False)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), nullable=False, index=True)
    # What was entered: cents of the entry's currency, hundredths of a percent or of a share;
    # NULL when it is divided equally
    value: Mapped[int | None] = mapped_column(Integer, nullable=True)
    # In the group's currency
    total_cents: Mapped[int] = mapped_column(Integer, nullable=False)
