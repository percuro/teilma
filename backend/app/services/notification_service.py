"""Which push notifications go to whom, and when.

Reminders come from a loop in the app (see app/web.py) that calls ``run_due`` once a minute;
``sent_notifications`` remembers what went out, so a restart never repeats one.

The digest: once a day, at the hour each person sets on the clock of the household's time
zone, what is due that day or overdue for them (and, if they want, what is open to anyone).
The day is the calendar date of that hour; the household's day end plays no part. A run that
missed the hour (a restart) catches up within WINDOW_HOURS. The digest is taken as it stands
at its hour: the day is marked as done even when nothing was due, so a task added later that
morning does not send a late one. Nothing due, no message.

When someone gives a task to someone else (task_service.newly_given), that person hears about
it at once, if they want to.

Members without an account (placeholders) never receive anything. Their tasks are in the digest
of whoever asked for it ("also remind me for Emma", ``digest_for``), named with the person:
"Emma: Zimmer aufräumen". Once such a member has an account of their own, they are left out again.
"""

import json
import logging
from collections.abc import Callable
from datetime import UTC, date, datetime, timedelta

from fastapi import BackgroundTasks
from sqlalchemy import delete, select
from sqlalchemy.orm import Session, selectinload

from app.config import get_default_timezone_name, get_push_settings, get_zone
from app.db.database import SessionLocal
from app.models.group import Group, Membership
from app.models.push import PushSubscription, SentNotification
from app.models.task import Task, TaskList
from app.models.user import User, UserSession
from app.schemas.notifications import NotifySettings
from app.services import push, task_service
from app.services.mail_texts import pick_locale
from app.services.push import Message, Target
from app.services.task_service import GIVEN_PERSON, GIVEN_TURN, Presence

logger = logging.getLogger(__name__)

KEEP_SENT = timedelta(days=60)
# A reminder still goes out this many hours after its hour (after a restart), not later
WINDOW_HOURS = 3
# At most this many names in one message; the app shows the rest
MAX_NAMES = 6


def settings_of(user: User) -> NotifySettings:
    if not user.notify:
        return NotifySettings()
    try:
        return NotifySettings.model_validate_json(user.notify)
    except ValueError:
        return NotifySettings()


def dependants_of(db: Session, user: User) -> list[dict]:
    """The members without an account in the households the account is in."""
    mine = select(Membership.group_id).where(Membership.user_id == user.id, Membership.active.is_(True))
    rows = db.execute(
        select(User.id, User.display_name, Group.id, Group.name)
        .join(Membership, Membership.user_id == User.id)
        .join(Group, Group.id == Membership.group_id)
        .where(
            Membership.group_id.in_(mine),
            Membership.active.is_(True),
            User.placeholder.is_(True),
            User.deleted_at.is_(None),
        )
        .order_by(Group.name, Group.id, User.display_name, User.id)
    ).all()
    return [
        {"user_id": user_id, "display_name": name, "group_id": group_id, "group_name": group_name}
        for user_id, name, group_id, group_name in rows
    ]


def read_settings(db: Session, user: User) -> NotifySettings:
    """The settings without anyone the digest can no longer be for (they left, or have an account now)."""
    settings = settings_of(user)
    if settings.digest_for:
        known = {found["user_id"] for found in dependants_of(db, user)}
        settings.digest_for = [user_id for user_id in settings.digest_for if user_id in known]
    return settings


def store_settings(db: Session, user: User, settings: NotifySettings) -> None:
    known = {found["user_id"] for found in dependants_of(db, user)}
    settings.digest_for = sorted({user_id for user_id in settings.digest_for if user_id in known})
    user.notify = settings.model_dump_json()
    db.commit()


def naive_utc(now: datetime) -> datetime:
    return now.astimezone(UTC).replace(tzinfo=None) if now.tzinfo else now


# --- Texts --------------------------------------------------------------------


def _test_text(locale: str) -> tuple[str, str]:
    if locale == "de":
        return "Benachrichtigungen funktionieren", "So sehen Erinnerungen auf diesem Gerät aus."
    return "Notifications work", "This is how reminders look on this device."


def _names(names: list[str], locale: str) -> str:
    shown = names[:MAX_NAMES]
    rest = len(names) - len(shown)
    word = "und" if locale == "de" else "and"
    if rest:
        more = f"{rest} weitere" if locale == "de" else f"{rest} more"
        return f"{', '.join(shown)} {word} {more}"
    if len(shown) == 1:
        return shown[0]
    return f"{', '.join(shown[:-1])} {word} {shown[-1]}"


def _for(name: str, title: str) -> str:
    """A task of a member without an account, in the digest of someone else."""
    return f"{name}: {title}"


def _digest_text(locale: str, overdue: list[str], today: list[str]) -> tuple[str, str]:
    count = len(overdue) + len(today)
    body = _names(overdue + today, locale)
    if locale == "de":
        title = f"Heute: {count} Aufgabe" if count == 1 else f"Heute: {count} Aufgaben"
        return title, f"{body} · {len(overdue)} überfällig" if overdue else body
    title = f"Today: {count} task" if count == 1 else f"Today: {count} tasks"
    return title, f"{body} · {len(overdue)} overdue" if overdue else body


def _given_text(locale: str, why: str, actor: str, task: str) -> tuple[str, str]:
    if locale == "de":
        if why == GIVEN_PERSON:
            return "Neue Aufgabe für dich", f"{actor} hat dir „{task}“ gegeben."
        if why == GIVEN_TURN:
            return "Du bist dran", f"Bei „{task}“ bist du jetzt dran (von {actor})."
        return "Neue Aufgabe für dich", f"{actor} hat dich in die Reihe für „{task}“ aufgenommen."
    if why == GIVEN_PERSON:
        return "A task for you", f"{actor} gave you “{task}”."
    if why == GIVEN_TURN:
        return "Your turn", f"It is your turn for “{task}” now (set by {actor})."
    return "A task for you", f"{actor} added you to the turns for “{task}”."


def _titled(title: str, group: Group, households: int) -> str:
    """Someone in more than one household is told which one."""
    return f"{title} · {group.name}" if households > 1 else title


# --- Recipients ---------------------------------------------------------------


def _subscriptions(db: Session, user_ids: list[int], now: datetime) -> dict[int, list[PushSubscription]]:
    """Subscriptions of logins that are still valid."""
    if not user_ids:
        return {}
    rows = db.scalars(
        select(PushSubscription)
        .join(UserSession, UserSession.id == PushSubscription.session_id)
        .where(PushSubscription.user_id.in_(user_ids), UserSession.expires_at > naive_utc(now))
    )
    found: dict[int, list[PushSubscription]] = {}
    for row in rows:
        found.setdefault(row.user_id, []).append(row)
    return found


def _messages(
    subscriptions: dict[int, list[PushSubscription]], user: User, build: Callable[[str], Message]
) -> list[tuple[Target, Message]]:
    return [
        (push.target_of(subscription), build(pick_locale(user.locale, subscription.locale)))
        for subscription in subscriptions.get(user.id, [])
    ]


def deliver_later(background: BackgroundTasks, db: Session, items: list[tuple[Target, Message]]) -> None:
    if not items:
        return
    bind = db.get_bind()

    def run() -> None:
        with Session(bind=bind) as session:
            push.deliver(session, items)

    background.add_task(run)


# --- Events -------------------------------------------------------------------


def push_test_items(db: Session, user: User, session_id: int, now: datetime) -> list[tuple[Target, Message]]:
    """A test message to this device only."""
    subscriptions = [s for s in _subscriptions(db, [user.id], now).get(user.id, []) if s.session_id == session_id]
    items = []
    for subscription in subscriptions:
        title, body = _test_text(pick_locale(user.locale, subscription.locale))
        items.append((push.target_of(subscription), Message(title, body, "/profile", "test")))
    return items


def assigned_items(
    db: Session, group: Group, task: dict, actor: User, given: list[tuple[int, str]], now: datetime
) -> list[tuple[Target, Message]]:
    """Messages to whom a task was just given (``task`` as task_service.task_read gives it)."""
    if not given or get_push_settings() is None:
        return []
    why_of = dict(given)
    members = _members(db, list(why_of))
    recipients = [user for _membership, user in members.get(group.id, []) if settings_of(user).assigned]
    if not recipients:
        return []
    subscriptions = _subscriptions(db, [user.id for user in recipients], now)
    items: list[tuple[Target, Message]] = []
    for user in recipients:
        households = sum(1 for rows in members.values() for _m, member in rows if member.id == user.id)

        def build(locale: str, user=user, households=households) -> Message:
            title, body = _given_text(locale, why_of[user.id], actor.display_name, task["title"])
            return Message(
                _titled(title, group, households), body, f"/g/{group.id}/tasks/{task['id']}", f"assigned-{task['id']}"
            )

        items += _messages(subscriptions, user, build)
    return items


# --- Reminders ----------------------------------------------------------------


def _claim(db: Session, user_id: int, kind: str, ref_id: int, now: datetime) -> bool:
    """Mark a reminder as sent (at ``now``, the clock of the run); False if it was sent before."""
    exists = db.scalar(
        select(SentNotification.id).where(
            SentNotification.user_id == user_id, SentNotification.kind == kind, SentNotification.ref_id == ref_id
        )
    )
    if exists is not None:
        return False
    db.add(SentNotification(user_id=user_id, kind=kind, ref_id=ref_id, created_at=naive_utc(now)))
    return True


def _window_day(local: datetime, hour: int) -> date | None:
    """The day whose reminder at ``hour`` is due at ``local``, or None outside its window."""
    since = (local.hour - hour) % 24
    if since >= WINDOW_HOURS:
        return None
    return (local - timedelta(hours=since)).date()


def _members(db: Session, user_ids: list[int]) -> dict[int, list[tuple[Membership, User]]]:
    """Group id -> the active members among ``user_ids``."""
    rows = db.execute(
        select(Membership, User)
        .join(User, User.id == Membership.user_id)
        .where(
            Membership.user_id.in_(user_ids),
            Membership.active.is_(True),
            User.is_active.is_(True),
            User.deleted_at.is_(None),
            User.placeholder.is_(False),
        )
        .order_by(Membership.group_id, Membership.id)
    ).all()
    found: dict[int, list[tuple[Membership, User]]] = {}
    for membership, user in rows:
        found.setdefault(membership.group_id, []).append((membership, user))
    return found


def _due_for(
    tasks: list[Task], here: Presence, user_id: int, with_open: bool, others: dict[int, str]
) -> list[tuple[str, date]]:
    """What is due for one person on the day of ``here``: title and the date as shown, their
    own first, then what is due for the ``others`` they asked to be reminded for (id -> name).
    A task that rests that day (paused, or its people are away) is left out."""
    mine, theirs = [], []
    for task in tasks:
        due_on = task_service.shown_of(task, here).due_on
        if due_on is None or due_on > here.today or task_service.resting(task, here):
            continue
        assignee = task_service.assignee_now(task, here)
        if assignee == user_id or (assignee is None and with_open):
            mine.append((task.title, due_on))
        elif assignee in others:
            theirs.append((_for(others[assignee], task.title), due_on))
    return sorted(mine, key=lambda found: found[1]) + sorted(theirs, key=lambda found: found[1])


def _group_digests(
    db: Session,
    group: Group,
    members: list[tuple[Membership, User]],
    subscriptions: dict[int, list[PushSubscription]],
    groups_of: dict[int, int],
    now: datetime,
) -> list[tuple[Target, Message]]:
    """The digests that are due in one household."""
    local = now.replace(tzinfo=UTC).astimezone(get_zone(group.timezone or get_default_timezone_name()))
    wanted: list[tuple[User, NotifySettings, date]] = []
    for _membership, user in members:
        settings = settings_of(user)
        if settings.digest and subscriptions.get(user.id):
            day = _window_day(local, settings.digest_hour)
            if day is not None:
                wanted.append((user, settings, day))
    if not wanted:
        return []
    # Members without an account here: only they can be in the digest of someone else
    dependants = dict(
        db.execute(
            select(User.id, User.display_name)
            .join(Membership, Membership.user_id == User.id)
            .where(
                Membership.group_id == group.id,
                Membership.active.is_(True),
                User.placeholder.is_(True),
                User.deleted_at.is_(None),
            )
        ).all()
    )
    active = set(
        db.scalars(select(Membership.user_id).where(Membership.group_id == group.id, Membership.active.is_(True)))
    )
    tasks = db.scalars(
        select(Task)
        .join(TaskList, TaskList.id == Task.list_id)
        .where(
            Task.group_id == group.id,
            Task.closed_at.is_(None),
            Task.due_on.is_not(None),
            Task.due_on <= max(day for _user, _settings, day in wanted),
            TaskList.archived_at.is_(None),
        )
        .options(selectinload(Task.rotation))
        .order_by(Task.title, Task.id)
    ).all()
    # The household as it is on each day asked for: who is away, what rests
    days = {day: task_service.presence_of(db, group.id, active, day) for _user, _settings, day in wanted}
    items: list[tuple[Target, Message]] = []
    for user, settings, day in wanted:
        # Who is away that day is left in peace, also about what anyone could do
        if days[day].absences.is_away(user.id, day):
            continue
        # Marked first: the digest is what was due at its hour, also when that was nothing
        if not _claim(db, user.id, f"digest:{day.isoformat()}", group.id, now):
            continue
        others = {user_id: dependants[user_id] for user_id in settings.digest_for if user_id in dependants}
        mine = _due_for(tasks, days[day], user.id, settings.digest_open, others)
        if not mine:
            continue
        overdue = [title for title, due_on in mine if due_on < day]
        today = [title for title, due_on in mine if due_on == day]

        def build(locale: str, user=user, overdue=overdue, today=today) -> Message:
            title, body = _digest_text(locale, overdue, today)
            return Message(
                _titled(title, group, groups_of.get(user.id, 0)), body, f"/g/{group.id}/today", f"digest-{group.id}"
            )

        items += _messages(subscriptions, user, build)
    return items


def run_due(db: Session, now: datetime) -> list[tuple[Target, Message]]:
    """Digests that are due now; claims them (commits) and returns what to send. Also forgets
    what was sent long ago."""
    if get_push_settings() is None:
        return []
    now = naive_utc(now)
    items: list[tuple[Target, Message]] = []
    user_ids = list(
        db.scalars(
            select(PushSubscription.user_id)
            .join(UserSession, UserSession.id == PushSubscription.session_id)
            .where(UserSession.expires_at > now)
            .distinct()
        )
    )
    if user_ids:
        subscriptions = _subscriptions(db, user_ids, now)
        members = _members(db, user_ids)
        groups_of: dict[int, int] = {}
        for rows in members.values():
            for _membership, user in rows:
                groups_of[user.id] = groups_of.get(user.id, 0) + 1
        for group_id, rows in members.items():
            group = db.get(Group, group_id)
            if group is not None:
                items += _group_digests(db, group, rows, subscriptions, groups_of, now)
    db.execute(delete(SentNotification).where(SentNotification.created_at < now - KEEP_SENT))
    db.commit()
    return items


def run_scheduled() -> None:
    """One round of the reminder loop, with its own database session."""
    with SessionLocal() as db:
        items = run_due(db, datetime.now(UTC))
        if items:
            push.deliver(db, items)


def export_rows(db: Session, user: User) -> dict:
    """For "my data": the settings and which devices receive notifications."""
    rows = db.scalars(select(PushSubscription).where(PushSubscription.user_id == user.id))
    return {
        "settings": json.loads(settings_of(user).model_dump_json()),
        "devices": [
            {
                "created_at": row.created_at.isoformat(),
                "last_success_at": row.last_success_at.isoformat() if row.last_success_at else None,
                "push_service": row.endpoint.split("/")[2],
            }
            for row in rows
        ],
    }
