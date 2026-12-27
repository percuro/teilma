"""The rules of recurring tasks against tests/fixtures/recurrence_cases.json (the web app runs the
same file: frontend/src/lib/recurrence.test.ts), and the fast search against a day-by-day scan."""

import json
import random
import unittest
from dataclasses import asdict
from datetime import date, datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

from app.services import recurrence
from app.services.recurrence import Action, Rule, RuleError, State

CASES = json.loads((Path(__file__).parent / "fixtures" / "recurrence_cases.json").read_text())


def rule_of(data: dict) -> Rule:
    return Rule(**data)


def day(value: str | None) -> date | None:
    return date.fromisoformat(value) if value else None


def state_of(data: dict) -> State:
    return State(
        series_due=day(data.get("series_due")),
        due_on=day(data.get("due_on")),
        last_done_on=day(data.get("last_done_on")),
        rotation_pos=data.get("rotation_pos", 0),
        closed=data.get("closed", False),
    )


class FixtureTests(unittest.TestCase):
    def test_slots(self):
        for case in CASES["slots"]:
            with self.subTest(case["name"]):
                found = recurrence.upcoming(
                    rule_of(case["rule"]), day(case["anchor"]), day(case["from"]), case["count"]
                )
                self.assertEqual([d.isoformat() for d in found], case["expect"])

    def test_first_due(self):
        for case in CASES["first_due"]:
            with self.subTest(case["name"]):
                found = recurrence.first_due(rule_of(case["rule"]), day(case["anchor"]))
                self.assertEqual(found.isoformat(), case["expect"])

    def test_advance(self):
        for case in CASES["advance"]:
            with self.subTest(case["name"]):
                action = Action(case["action"]["kind"], day(case["action"]["on"]), case["action"].get("rotate", False))
                args = (state_of(case["state"]), rule_of(case["rule"]), day(case["anchor"]), action)
                if "error" in case:
                    with self.assertRaises(RuleError) as raised:
                        recurrence.advance(*args)
                    self.assertEqual(raised.exception.code, case["error"])
                    continue
                self.assertEqual(asdict(recurrence.advance(*args)), asdict(state_of(case["expect"])))

    def test_missed(self):
        for case in CASES["missed"]:
            with self.subTest(case["name"]):
                count = recurrence.missed_count(
                    rule_of(case["rule"]), day(case["anchor"]), state_of(case["state"]), day(case["today"])
                )
                self.assertEqual(count, case["expect"])

    def test_status(self):
        for case in CASES["status"]:
            with self.subTest(case["name"]):
                found = recurrence.status(state_of(case["state"]), day(case["today"]))
                self.assertEqual(list(found), case["expect"])

    def test_today(self):
        for case in CASES["today"]:
            with self.subTest(case["name"]):
                now = datetime.fromisoformat(case["now"].replace("Z", "+00:00"))
                found = recurrence.today_in(ZoneInfo(case["zone"]), now, case["day_end_hour"])
                self.assertEqual(found.isoformat(), case["expect"])

    def test_invalid(self):
        for case in CASES["invalid"]:
            with self.subTest(case["rule"]):
                with self.assertRaises(RuleError) as raised:
                    recurrence.validate(rule_of(case["rule"]))
                self.assertEqual(raised.exception.code, case["expect"])

    def test_valid_rules_of_the_fixture(self):
        for kind in ("slots", "first_due", "advance", "missed"):
            for case in CASES[kind]:
                with self.subTest(case["name"]):
                    recurrence.validate(rule_of(case["rule"]))


def random_rule(rng: random.Random) -> Rule:
    freq = rng.choice(["day", "week", "month", "year"])
    interval = rng.choice([1, 1, 2, 3, rng.randint(1, 12)])
    if freq == "day":
        return Rule(freq, rng.choice([1, 2, 3, 7, rng.randint(1, 60)]))
    if freq == "week":
        return Rule(freq, interval, weekdays=rng.choice([0, rng.randint(1, 127)]))
    kind = rng.choice(["anchor", "day", "last", "nth"])
    month = rng.choice([None, rng.randint(1, 12)]) if freq == "year" else None
    if kind == "anchor":
        return Rule(freq, interval, month=month)
    if kind == "day":
        return Rule(freq, interval, month_day=rng.choice([1, 15, 28, 29, 30, 31, rng.randint(1, 31)]), month=month)
    if kind == "last":
        return Rule(freq, interval, month_day=-1, month=month)
    return Rule(freq, interval, nth=rng.choice([1, 2, 3, 4, -1]), nth_weekday=rng.randint(0, 6), month=month)


class BruteForceTests(unittest.TestCase):
    """The search jumps whole periods; walking day by day with the plain definition must find
    the same dates."""

    def test_random_rules_over_four_years(self):
        rng = random.Random(20261203)
        start = date(2026, 1, 1)
        for _ in range(2000):
            rule = random_rule(rng)
            recurrence.validate(rule)
            anchor = start + timedelta(days=rng.randint(0, 3 * 366))
            # Four years, or long enough for three dates of a rule every few years
            years = max(4, 3 * rule.interval + 1) if rule.freq == "year" else 4
            end = anchor + timedelta(days=years * 366)
            scan = [
                d
                for d in (anchor + timedelta(days=i) for i in range((end - anchor).days))
                if recurrence.is_slot(rule, anchor, d)
            ]
            with self.subTest(rule=rule, anchor=anchor):
                self.assertTrue(scan, "a rule without any date in four years")
                self.assertEqual(recurrence.first_due(rule, anchor), scan[0])
                chained = [scan[0]]
                while (following := recurrence.next_slot_after(rule, anchor, chained[-1])) < end:
                    chained.append(following)
                self.assertEqual(chained, scan)
                # From any day, the next date is the first of the scan after it
                probe = anchor + timedelta(days=rng.randint(-40, (scan[-1] - anchor).days - 1))
                expected = next(d for d in scan if d > probe)
                self.assertEqual(recurrence.next_slot_after(rule, anchor, probe), expected)

    def test_late_completion_never_leaves_a_date_behind(self):
        """Done on any day, the next date of a fixed series lies after that day and after the date
        that was due, and no date of the series lies between them."""
        rng = random.Random(7)
        for _ in range(500):
            rule = random_rule(rng)
            anchor = date(2026, 1, 1) + timedelta(days=rng.randint(0, 700))
            due = recurrence.first_due(rule, anchor)
            done = due + timedelta(days=rng.randint(-3, 400))
            state = State(series_due=due, due_on=due)
            after = recurrence.advance(state, rule, anchor, Action("done", done))
            with self.subTest(rule=rule, anchor=anchor, done=done):
                self.assertGreater(after.series_due, max(done, due))
                self.assertTrue(recurrence.is_slot(rule, anchor, after.series_due))
                between = max(done, due) + timedelta(days=1)
                while between < after.series_due:
                    self.assertFalse(recurrence.is_slot(rule, anchor, between))
                    between += timedelta(days=1)


if __name__ == "__main__":
    unittest.main()
