"""Balances and who pays whom, in the group's currency. The rules are in docs/calculation.md.

Pure functions on numbers; app.services.balance_service reads the entries."""

from collections import defaultdict
from collections.abc import Iterable
from dataclasses import dataclass

from app.services.money import apportion

# Up to this many people the smallest number of payments is found exactly (2^n steps)
EXACT_PEOPLE = 12


@dataclass(frozen=True)
class Flow:
    """One entry: who paid how much and whose share is how much (both add up to the same)."""

    payers: dict[int, int]
    shares: dict[int, int]


@dataclass(frozen=True)
class Transfer:
    from_id: int
    to_id: int
    cents: int


def balances(flows: Iterable[Flow]) -> dict[int, int]:
    """User id -> paid minus own share: above 0 gets money, below 0 owes. Adds up to 0."""
    result: dict[int, int] = defaultdict(int)
    for flow in flows:
        for person, cents in flow.payers.items():
            result[person] += cents
        for person, cents in flow.shares.items():
            result[person] -= cents
    return dict(result)


def _zero_groups(people: list[int], amount: dict[int, int]) -> list[list[int]]:
    """The people divided into as many groups as possible that each add up to 0."""
    count = len(people)
    if count > EXACT_PEOPLE:
        return [people]
    size = 1 << count
    sums, best, last = [0] * size, [0] * size, [0] * size
    for mask in range(1, size):
        low = (mask & -mask).bit_length() - 1
        sums[mask] = sums[mask & (mask - 1)] + amount[people[low]]
        # Adding people one by one: how often the running sum can be back at 0
        found = -1
        for i in range(count):
            if mask >> i & 1 and best[mask ^ (1 << i)] > found:
                found, last[mask] = best[mask ^ (1 << i)], i
        best[mask] = found + (sums[mask] == 0)
    groups: list[list[int]] = []
    mask = size - 1
    while mask:
        if sums[mask] == 0:
            groups.append([])
        groups[-1].append(people[last[mask]])
        mask ^= 1 << last[mask]
    return groups


def _settle_group(people: list[int], amount: dict[int, int]) -> list[Transfer]:
    """Whoever owes most pays whoever gets most, until everything is settled."""
    left = {person: amount[person] for person in people}
    transfers = []
    while any(left.values()):
        debtor = min(left, key=lambda person: (left[person], person))
        creditor = min(left, key=lambda person: (-left[person], person))
        cents = min(-left[debtor], left[creditor])
        left[debtor] += cents
        left[creditor] -= cents
        transfers.append(Transfer(debtor, creditor, cents))
    return transfers


def fewest(amount: dict[int, int]) -> list[Transfer]:
    """As few payments as possible that settle these balances."""
    people = sorted(person for person, cents in amount.items() if cents)
    transfers = [t for group in _zero_groups(people, amount) for t in _settle_group(group, amount)] if people else []
    return sorted(transfers, key=lambda t: (t.from_id, t.to_id))


def direct(flows: Iterable[Flow]) -> list[Transfer]:
    """What each person owes each other one, netted only between the two."""
    owed: dict[tuple[int, int], int] = defaultdict(int)
    for flow in flows:
        still_open = dict(flow.payers)
        for person in sorted(flow.shares):
            share = flow.shares[person]
            payers = sorted(payer for payer, cents in still_open.items() if cents > 0)
            if not share or not payers:
                continue
            parts = apportion(share, [still_open[payer] for payer in payers])
            for payer, cents in zip(payers, parts, strict=True):
                still_open[payer] -= cents
                if payer != person:
                    owed[(person, payer)] += cents
    transfers = []
    for low, high in sorted({(min(pair), max(pair)) for pair in owed}):
        net = owed.get((low, high), 0) - owed.get((high, low), 0)
        if net > 0:
            transfers.append(Transfer(low, high, net))
        elif net < 0:
            transfers.append(Transfer(high, low, -net))
    return sorted(transfers, key=lambda t: (t.from_id, t.to_id))
