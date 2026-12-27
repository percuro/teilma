from datetime import date, datetime

from sqlalchemy import CheckConstraint, Date, DateTime, ForeignKey, Integer, String, Text, func
from sqlalchemy.orm import Mapped, mapped_column

from app.db.database import Base

PAUSED_BY_HAND = "manual"
PAUSED_PERSON_LEFT = "person_left"
PAUSED_NO_RATE = "no_rate"
# Something else keeps it from being entered, e.g. a currency the app no longer knows
PAUSED_INVALID = "invalid"


class RecurringExpense(Base):
    """An expense that is entered by itself on each of its dates (recurring_service.run_due)."""

    __tablename__ = "recurring_expenses"
    __table_args__ = (
        CheckConstraint("unit IN ('week', 'month', 'year')", name="ck_recurring_unit"),
        CheckConstraint("every BETWEEN 1 AND 12", name="ck_recurring_every"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    group_id: Mapped[int] = mapped_column(ForeignKey("groups.id", ondelete="CASCADE"), nullable=False, index=True)
    # The expense without its date, as the API takes it (schemas.entries.ExpenseBody)
    template: Mapped[str] = mapped_column(Text, nullable=False)
    unit: Mapped[str] = mapped_column(String(8), nullable=False)
    every: Mapped[int] = mapped_column(Integer, nullable=False)
    # Every date is counted from here
    starts_on: Mapped[date] = mapped_column(Date, nullable=False)
    ends_on: Mapped[date | None] = mapped_column(Date, nullable=True)
    # The next date to enter; NULL when it has ended
    next_on: Mapped[date | None] = mapped_column(Date, nullable=True, index=True)
    paused_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    pause_reason: Mapped[str | None] = mapped_column(String(16), nullable=True)
    # As for entries: counted by SQLAlchemy, so the run and a change by hand cannot overwrite each other
    version: Mapped[int] = mapped_column(Integer, nullable=False)
    created_by: Mapped[int] = mapped_column(ForeignKey("users.id"), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime, nullable=False, server_default=func.now())

    __mapper_args__ = {"version_id_col": version}
