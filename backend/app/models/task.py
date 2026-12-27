"""Lists, tasks, the order of a task in turns, and the log of what was done.

A task stores only where its series stands (series_due, due_on), never a row per date; the
rules are in app.services.recurrence. The log (completions) keeps a copy of the title and the
list, so who did what stays readable after a task or list is deleted.
"""

from datetime import date, datetime

from sqlalchemy import (
    CheckConstraint,
    Date,
    DateTime,
    ForeignKey,
    Integer,
    String,
    UniqueConstraint,
    func,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.db.database import Base

ASSIGN_PERSON = "person"
ASSIGN_ROTATION = "rotation"
ASSIGN_OPEN = "open"
ASSIGN_MODES = (ASSIGN_PERSON, ASSIGN_ROTATION, ASSIGN_OPEN)

KIND_DONE = "done"
KIND_SKIPPED = "skipped"


class TaskList(Base):
    __tablename__ = "task_lists"
    __table_args__ = (UniqueConstraint("group_id", "name", name="uq_task_list_name"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    group_id: Mapped[int] = mapped_column(ForeignKey("groups.id", ondelete="CASCADE"), nullable=False, index=True)
    name: Mapped[str] = mapped_column(String(60), nullable=False)
    position: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    archived_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    version: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    created_at: Mapped[datetime] = mapped_column(DateTime, nullable=False, server_default=func.now())


class Task(Base):
    __tablename__ = "tasks"
    __table_args__ = (
        CheckConstraint("freq IN ('once', 'day', 'week', 'month', 'year')", name="ck_task_freq"),
        CheckConstraint("base IN ('fixed', 'floating')", name="ck_task_base"),
        CheckConstraint("interval BETWEEN 1 AND 365", name="ck_task_interval"),
        CheckConstraint("weekdays BETWEEN 0 AND 127", name="ck_task_weekdays"),
        CheckConstraint("assign_mode IN ('person', 'rotation', 'open')", name="ck_task_assign_mode"),
        CheckConstraint("freq = 'once' OR series_due IS NOT NULL", name="ck_task_series_due"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    group_id: Mapped[int] = mapped_column(ForeignKey("groups.id", ondelete="CASCADE"), nullable=False, index=True)
    list_id: Mapped[int] = mapped_column(ForeignKey("task_lists.id", ondelete="CASCADE"), nullable=False, index=True)
    title: Mapped[str] = mapped_column(String(120), nullable=False)
    note: Mapped[str | None] = mapped_column(String(1000), nullable=True)

    # The rule (see app.services.recurrence.Rule)
    freq: Mapped[str] = mapped_column(String(8), nullable=False, default="once")
    interval: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    weekdays: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    month_day: Mapped[int | None] = mapped_column(Integer, nullable=True)
    nth: Mapped[int | None] = mapped_column(Integer, nullable=True)
    nth_weekday: Mapped[int | None] = mapped_column(Integer, nullable=True)
    month: Mapped[int | None] = mapped_column(Integer, nullable=True)
    base: Mapped[str] = mapped_column(String(8), nullable=False, default="fixed")
    # The day the series counts from
    anchor_on: Mapped[date] = mapped_column(Date, nullable=False)

    # Where the series stands
    series_due: Mapped[date | None] = mapped_column(Date, nullable=True, index=True)
    due_on: Mapped[date | None] = mapped_column(Date, nullable=True, index=True)
    last_done_on: Mapped[date | None] = mapped_column(Date, nullable=True)
    # A one-off task that is done
    closed_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    # Paused: the first day it goes on. The dates above stay as they are (app.services.pauses)
    resume_on: Mapped[date | None] = mapped_column(Date, nullable=True)

    # Who does it: one person, in turns (task_rotation, rotation_pos) or anyone
    assign_mode: Mapped[str] = mapped_column(String(8), nullable=False, default=ASSIGN_OPEN)
    assignee_id: Mapped[int | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    rotation_pos: Mapped[int] = mapped_column(Integer, nullable=False, default=0)

    created_by: Mapped[int | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, nullable=False, server_default=func.now())
    version: Mapped[int] = mapped_column(Integer, nullable=False, default=1)

    rotation: Mapped[list["TaskRotation"]] = relationship(
        order_by="TaskRotation.position", cascade="all, delete-orphan", passive_deletes=True
    )


class TaskRotation(Base):
    """The order of a task in turns: one row per person."""

    __tablename__ = "task_rotation"
    __table_args__ = (UniqueConstraint("task_id", "user_id", name="uq_task_rotation_user"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    group_id: Mapped[int] = mapped_column(ForeignKey("groups.id", ondelete="CASCADE"), nullable=False, index=True)
    task_id: Mapped[int] = mapped_column(ForeignKey("tasks.id", ondelete="CASCADE"), nullable=False, index=True)
    position: Mapped[int] = mapped_column(Integer, nullable=False)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False)


class Completion(Base):
    """A task done or skipped, with what is needed to undo it."""

    __tablename__ = "completions"
    __table_args__ = (CheckConstraint("kind IN ('done', 'skipped')", name="ck_completion_kind"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    group_id: Mapped[int] = mapped_column(ForeignKey("groups.id", ondelete="CASCADE"), nullable=False, index=True)
    task_id: Mapped[int | None] = mapped_column(ForeignKey("tasks.id", ondelete="SET NULL"), nullable=True, index=True)
    list_id: Mapped[int | None] = mapped_column(ForeignKey("task_lists.id", ondelete="SET NULL"), nullable=True)
    # Copied, so the log stays readable after the task is renamed or deleted
    task_title: Mapped[str] = mapped_column(String(120), nullable=False)
    kind: Mapped[str] = mapped_column(String(8), nullable=False)
    # The date that was due (due_on when it was ticked off); None for a task without a date
    occurrence: Mapped[date | None] = mapped_column(Date, nullable=True)
    # The household's day it was done on
    done_on: Mapped[date] = mapped_column(Date, nullable=False, index=True)
    done_at: Mapped[datetime] = mapped_column(DateTime, nullable=False, server_default=func.now())
    # Whom it counts for (a child, when a parent ticks it off for them); None when skipped
    done_by: Mapped[int | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), nullable=True, index=True)
    # Who tapped
    recorded_by: Mapped[int | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), nullable=True)

    # The task before, to undo exactly; undo is only allowed while the task is at version_after
    prev_series_due: Mapped[date | None] = mapped_column(Date, nullable=True)
    prev_due_on: Mapped[date | None] = mapped_column(Date, nullable=True)
    prev_last_done_on: Mapped[date | None] = mapped_column(Date, nullable=True)
    prev_rotation_pos: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    prev_closed_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    version_after: Mapped[int] = mapped_column(Integer, nullable=False)
