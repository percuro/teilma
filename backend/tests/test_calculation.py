"""The pure calculations against worked examples (docs/calculation.md). The examples in
tests/fixtures were calculated separately, from the description alone; the web app checks its
preview against the same split cases (frontend/src/lib/split.test.ts)."""

import json
import random
import unittest
from collections import defaultdict
from datetime import date
from itertools import islice
from pathlib import Path

from app.services import money, schedule, settle
from app.services.settle import Flow

FIXTURES = Path(__file__).parent / "fixtures"


def cases(name: str) -> list[dict]:
    return json.loads((FIXTURES / name).read_text(encoding="utf-8"))


def apply(amount: dict[int, int], transfers: list[settle.Transfer]) -> dict[int, int]:
    left = dict(amount)
    for transfer in transfers:
        left[transfer.from_id] += transfer.cents
        left[transfer.to_id] -= transfer.cents
    return left


class ApportionTests(unittest.TestCase):
    def test_worked_examples(self):
        for case in cases("split_cases.json"):
            with self.subTest(case["name"]):
                day = date.fromisoformat(case["date"])
                if case["entered_total"] is not None:
                    total = case["entered_total"]
                elif case["rate"] is not None:
                    total = money.convert(case["amount"], case["currency"], case["rate"], case["group_currency"])
                else:
                    total = case["amount"]
                self.assertEqual(total, case["expected"]["total"])
                paid = {row["id"]: row["amount"] for row in case["payers"]}
                weights = {row["id"]: row["value"] or 1 for row in case["shares"]}
                for given, expected in ((paid, "payers"), (weights, "shares")):
                    parts = {str(person): cents for person, cents in money.divide(total, given, day).items()}
                    self.assertEqual(parts, case["expected"][expected])

    def test_adds_up_for_random_amounts(self):
        chance = random.Random(20)
        for _ in range(3000):
            count = chance.randint(1, 15)
            weights = [chance.randint(1, 10 ** chance.randint(1, 12)) for _ in range(count)]
            total = chance.randint(1, 10 ** chance.randint(1, 12))
            parts = money.apportion(total, weights, chance.randrange(count))
            self.assertEqual(sum(parts), total)
            for part, weight in zip(parts, weights, strict=True):
                self.assertLess(abs(part * sum(weights) - total * weight), sum(weights))

    def test_the_odd_cent_moves(self):
        first = [money.divide(1000, {1: 1, 2: 1, 3: 1}, date(2026, 11, day)) for day in range(1, 31)]
        extra = defaultdict(int)
        for parts in first:
            extra[max(parts, key=parts.get)] += 1
        self.assertEqual(dict(extra), {1: 10, 2: 10, 3: 10})

    def test_refuses_weights_that_are_not_positive(self):
        for weights in ([], [0], [1, 0], [3, -1]):
            with self.assertRaises(ValueError):
                money.apportion(100, weights)


class RateTextTests(unittest.TestCase):
    def test_parse(self):
        self.assertEqual(money.parse_rate(" 0.950 "), "0.95")
        self.assertEqual(money.parse_rate("100"), "100")
        self.assertEqual(money.parse_rate("0.00004"), "0.00004")
        self.assertEqual(money.parse_rate("1.23456789012345"), "1.23456789")
        for text in ("", "abc", "0", "-1", "NaN", "Infinity", "1e40", "1/3", "1,5"):
            self.assertIsNone(money.parse_rate(text), text)

    def test_implied_rate(self):
        self.assertEqual(money.implied_rate(1000, "USD", 951, "EUR"), "0.951")
        self.assertEqual(money.implied_rate(1000, "JPY", 605, "EUR"), "0.00605")

    def test_amount_text(self):
        self.assertEqual(money.amount_text(1234, "EUR"), "12.34")
        self.assertEqual(money.amount_text(5, "EUR"), "0.05")
        self.assertEqual(money.amount_text(500, "JPY"), "500")
        self.assertEqual(money.amount_text(1234, "KWD"), "1.234")


class SettleTests(unittest.TestCase):
    @staticmethod
    def flows(case: dict) -> list[Flow]:
        return [Flow(dict(map(tuple, e["payers"])), dict(map(tuple, e["shares"]))) for e in case["entries"]]

    def test_worked_examples(self):
        for case in cases("settle_cases.json"):
            with self.subTest(case["name"]):
                flows, expected = self.flows(case), case["expected"]
                amount = settle.balances(flows)
                self.assertEqual({str(person): cents for person, cents in amount.items()}, expected["balances"])
                fewest = settle.fewest(amount)
                self.assertEqual(len(fewest), expected["fewest_payments"])
                self.assertFalse(any(apply(amount, fewest).values()))
                direct = settle.direct(flows)
                self.assertEqual([[t.from_id, t.to_id, t.cents] for t in direct], expected["direct"])

    def test_random_groups(self):
        chance = random.Random(7)
        for _ in range(150):
            people = list(range(1, chance.randint(2, 18) + 1))
            flows = []
            for _ in range(chance.randint(1, 25)):
                total = chance.randint(1, 50_000)
                payers = chance.sample(people, chance.randint(1, min(3, len(people))))
                shares = chance.sample(people, chance.randint(1, len(people)))
                day = date.fromordinal(chance.randint(700_000, 740_000))
                flows.append(
                    Flow(
                        money.divide(total, {p: chance.randint(1, 9) for p in payers}, day),
                        money.divide(total, {p: chance.randint(1, 9) for p in shares}, day),
                    )
                )
            amount = settle.balances(flows)
            self.assertEqual(sum(amount.values()), 0)
            for transfers in (settle.fewest(amount), settle.direct(flows)):
                self.assertFalse(any(apply(amount, transfers).values()))
                self.assertTrue(all(t.cents > 0 and t.from_id != t.to_id for t in transfers))
            open_people = sum(1 for cents in amount.values() if cents)
            self.assertLessEqual(len(settle.fewest(amount)), max(0, open_people - 1))
            self.assertEqual(settle.fewest(amount), settle.fewest(dict(reversed(amount.items()))))

    def test_nobody_owes_anything(self):
        self.assertEqual(settle.fewest({}), [])
        self.assertEqual(settle.fewest({1: 0, 2: 0}), [])


class ScheduleTests(unittest.TestCase):
    def test_worked_examples(self):
        for case in cases("schedule_cases.json"):
            with self.subTest(case["name"]):
                starts_on = date.fromisoformat(case["starts_on"])
                ends_on = date.fromisoformat(case["ends_on"]) if case["ends_on"] else None
                days = schedule.occurrences(starts_on, case["unit"], case["every"], ends_on)
                self.assertEqual([day.isoformat() for day in islice(days, case["count"])], case["expected"])

    def test_next_after(self):
        start = date(2026, 1, 31)
        self.assertEqual(schedule.next_after(start, "month", 1, None, None), start)
        self.assertEqual(schedule.next_after(start, "month", 1, None, start), date(2026, 2, 28))
        self.assertEqual(schedule.next_after(start, "month", 1, None, date(2026, 2, 28)), date(2026, 3, 31))
        self.assertIsNone(schedule.next_after(start, "month", 1, date(2026, 2, 27), start))
