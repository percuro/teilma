"""Who owes whom, read from the stored entries. The rules are in docs/calculation.md, the
calculation in app.services.settle; nothing here is ever stored."""

from collections import defaultdict
from collections.abc import Iterable

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.models.entry import KIND_EXPENSE, Entry, EntryPayer, EntryShare
from app.models.group import Group, Membership
from app.models.payout import PayoutDetails
from app.models.user import User
from app.services.access import GroupContext
from app.services.settle import Flow, Transfer, direct, fewest


def _sums(db: Session, model: type[EntryPayer] | type[EntryShare], group_ids: Iterable[int]) -> list[tuple]:
    """(group, person, kind, cents) of everything that has not been deleted."""
    query = (
        select(model.group_id, model.user_id, Entry.kind, func.sum(model.total_cents))
        .join(Entry, Entry.id == model.entry_id)
        .where(model.group_id.in_(list(group_ids)), Entry.deleted_at.is_(None))
        .group_by(model.group_id, model.user_id, Entry.kind)
    )
    return [tuple(row) for row in db.execute(query)]


def balances_of(db: Session, group_ids: Iterable[int]) -> dict[int, dict[int, int]]:
    """Group id -> user id -> balance; someone who appears in no entry is missing."""
    group_ids = list(group_ids)
    result: dict[int, dict[int, int]] = {group_id: defaultdict(int) for group_id in group_ids}
    for model, sign in ((EntryPayer, 1), (EntryShare, -1)):
        for group_id, person, _, cents in _sums(db, model, group_ids):
            result[group_id][person] += sign * cents
    return {group_id: dict(people) for group_id, people in result.items()}


def balance_of(db: Session, group_id: int, user_id: int) -> int:
    return balances_of(db, [group_id])[group_id].get(user_id, 0)


def _flows(db: Session, group_id: int) -> list[Flow]:
    flows: dict[int, Flow] = {}
    for model, side in ((EntryPayer, "payers"), (EntryShare, "shares")):
        query = (
            select(model.entry_id, model.user_id, model.total_cents)
            .join(Entry, Entry.id == model.entry_id)
            .where(model.group_id == group_id, Entry.deleted_at.is_(None))
        )
        for entry_id, person, cents in db.execute(query):
            getattr(flows.setdefault(entry_id, Flow({}, {})), side)[person] = cents
    return list(flows.values())


def transfers_of(db: Session, group: Group, balances: dict[int, int]) -> list[Transfer]:
    """The payments that settle the group: as few as possible, or each debt by itself."""
    return fewest(balances) if group.simplify else direct(_flows(db, group.id))


def read(ctx: GroupContext) -> dict:
    db, group = ctx.db, ctx.group
    columns = {
        (EntryPayer, True): "paid_cents",
        (EntryShare, True): "share_cents",
        (EntryPayer, False): "sent_cents",
        (EntryShare, False): "received_cents",
    }
    people = {person: dict.fromkeys(columns.values(), 0) for person in ctx.member_ids()}
    for model in (EntryPayer, EntryShare):
        for _, person, kind, cents in _sums(db, model, [group.id]):
            # Everyone in an entry has a membership, even after leaving
            people.setdefault(person, dict.fromkeys(columns.values(), 0))[columns[model, kind == KIND_EXPENSE]] = cents
    for sums in people.values():
        sums["balance_cents"] = sums["paid_cents"] - sums["share_cents"] + sums["sent_cents"] - sums["received_cents"]
    transfers = transfers_of(db, group, {person: sums["balance_cents"] for person, sums in people.items()})
    mine = {transfer.to_id for transfer in transfers if transfer.from_id == ctx.user.id}
    with_details = set(db.scalars(select(PayoutDetails.user_id).where(PayoutDetails.user_id.in_(mine))))
    return {
        "currency": group.currency,
        "simplify": group.simplify,
        "people": [{"user_id": person, **sums} for person, sums in sorted(people.items())],
        "transfers": [
            {
                "from_user_id": transfer.from_id,
                "to_user_id": transfer.to_id,
                "amount_cents": transfer.cents,
                "payout": transfer.from_id == ctx.user.id and transfer.to_id in with_details,
            }
            for transfer in transfers
        ],
    }


def my_groups(db: Session, user: User) -> list[Group]:
    query = (
        select(Group)
        .join(Membership, Membership.group_id == Group.id)
        .where(Membership.user_id == user.id, Membership.active.is_(True))
        .order_by(Group.name, Group.id)
    )
    return list(db.scalars(query))


def groups_with_people(db: Session, user: User) -> list[dict]:
    """The groups of ``user`` with everyone who is in them now and their balances."""
    groups = my_groups(db, user)
    balances = balances_of(db, [group.id for group in groups])
    members: dict[int, list[tuple[int, str]]] = defaultdict(list)
    rows = db.execute(
        select(Membership.group_id, User.id, User.display_name)
        .join(User, User.id == Membership.user_id)
        .where(Membership.group_id.in_(list(balances)), Membership.active.is_(True))
        .order_by(User.display_name, User.id)
    )
    for group_id, person, name in rows:
        members[group_id].append((person, name))
    return [
        {
            "group": group,
            "people": [
                {
                    "user_id": person,
                    "display_name": name,
                    "me": person == user.id,
                    "balance_cents": balances[group.id].get(person, 0),
                }
                for person, name in members[group.id]
            ],
        }
        for group in groups
    ]


def overview(db: Session, user: User) -> dict:
    """What is open for ``user`` over all groups. Different currencies are never added up."""
    groups = my_groups(db, user)
    balances = balances_of(db, [group.id for group in groups])
    totals: dict[str, list[int]] = defaultdict(lambda: [0, 0])
    people: dict[tuple[int, str], int] = defaultdict(int)
    places: dict[tuple[int, str], list[int]] = defaultdict(list)
    for group in groups:
        mine = balances[group.id].get(user.id, 0)
        totals[group.currency][0 if mine > 0 else 1] += abs(mine)
        for transfer in transfers_of(db, group, balances[group.id]):
            if user.id not in (transfer.from_id, transfer.to_id):
                continue
            gets = transfer.to_id == user.id
            key = (transfer.from_id if gets else transfer.to_id, group.currency)
            people[key] += transfer.cents if gets else -transfer.cents
            places[key].append(group.id)
    wanted = {person for person, _ in people}
    names = dict(db.execute(select(User.id, User.display_name).where(User.id.in_(wanted))).tuples().all())
    return {
        "groups": [
            {
                "id": group.id,
                "name": group.name,
                "currency": group.currency,
                "my_balance_cents": balances[group.id].get(user.id, 0),
            }
            for group in groups
        ],
        "totals": [
            {"currency": currency, "owed_to_me_cents": plus, "i_owe_cents": minus}
            for currency, (plus, minus) in sorted(totals.items())
        ],
        "people": [
            {
                "user_id": person,
                "display_name": names[person],
                "currency": currency,
                "cents": cents,
                "group_ids": places[person, currency],
            }
            for (person, currency), cents in sorted(people.items(), key=lambda item: (-abs(item[1]), item[0]))
            if cents
        ],
    }
