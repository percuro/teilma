"""Pauses and absences against tests/fixtures/pause_cases.json (the web app runs the same file:
frontend/src/lib/pauses.test.ts), and what they must never do, on random households."""

import json
import random
import unittest
from datetime import date, timedelta
from pathlib import Path

from app.services import recurrence
from app.services.pauses import Absences, Away, Rest, Waits
from app.services.recurrence import Action, Rule, State

CASES = json.loads((Path(__file__).parent / "fixtures" / "pause_cases.json").read_text())


def day(value: str | None) -> date | None:
    return date.fromisoformat(value) if value else None


def iso(value: date | None) -> str | None:
    return value.isoformat() if value else None


def absences_of(case: dict) -> Absences:
    return Absences(Away(a["user_id"], day(a["from_on"]), day(a["to_on"])) for a in case["aways"])


def waits_of(case: dict) -> Waits:
    data = case.get("waits", {})
    return Waits(resume_on=day(data.get("resume_on")), people=tuple(data.get("people", ())))


def state_of(data: dict) -> State:
    return State(
        series_due=day(data.get("series_due")),
        due_on=day(data.get("due_on")),
        last_done_on=day(data.get("last_done_on")),
        rotation_pos=data.get("rotation_pos", 0),
        closed=data.get("closed", False),
    )


class FixtureTests(unittest.TestCase):
    def test_rest(self):
        for case in CASES["rest"]:
            with self.subTest(case["name"]):
                found = absences_of(case).rest(waits_of(case), day(case["day"]))
                expect = case["expect"]
                self.assertEqual(found, expect and Rest(day(expect["back_on"]), expect["why"]))

    def test_shift(self):
        for case in CASES["shift"]:
            with self.subTest(case["name"]):
                found = absences_of(case).shift(
                    waits_of(case),
                    Rule(**case["rule"]),
                    day(case["anchor"]),
                    day(case["day"]),
                    day(case.get("seen_on")),
                )
                self.assertEqual(found.isoformat(), case["expect"])

    def test_shown(self):
        for case in CASES["shown"]:
            with self.subTest(case["name"]):
                found = absences_of(case).shown(
                    waits_of(case), Rule(**case["rule"]), day(case["anchor"]), state_of(case["state"])
                )
                self.assertEqual({"series_due": iso(found.series_due), "due_on": iso(found.due_on)}, case["expect"])

    def test_status(self):
        for case in CASES["status"]:
            with self.subTest(case["name"]):
                absences, waits = absences_of(case), waits_of(case)
                stored = state_of(case["state"])
                shown = absences.shown(waits, Rule(**case["rule"]), day(case["anchor"]), stored)
                status, overdue, rest = absences.status(waits, stored, shown, day(case["today"]))
                self.assertEqual([status, overdue, iso(rest and rest.back_on)], case["expect"])

    def test_missed(self):
        for case in CASES["missed"]:
            with self.subTest(case["name"]):
                absences, waits = absences_of(case), waits_of(case)
                rule, anchor = Rule(**case["rule"]), day(case["anchor"])
                shown = absences.shown(waits, rule, anchor, state_of(case["state"]))
                self.assertEqual(absences.missed(waits, rule, anchor, shown, day(case["today"])), case["expect"])

    def test_turn(self):
        for case in CASES["turn"]:
            with self.subTest(case["name"]):
                found = absences_of(case).turn(case["order"], case["pos"], set(case["active"]), day(case["day"]))
                self.assertEqual(found and list(found), case["expect"])

    def test_tick(self):
        for case in CASES["tick"]:
            with self.subTest(case["name"]):
                absences, waits = absences_of(case), waits_of(case)
                rule, anchor = Rule(**case["rule"]), day(case["anchor"])
                action = Action(case["action"]["kind"], day(case["action"]["on"]))
                counted = absences.counted(waits, rule, anchor, state_of(case["state"]), action.on)
                after = recurrence.advance(counted, rule, anchor, action)
                self.assertEqual(
                    {
                        "series_due": iso(after.series_due),
                        "due_on": iso(after.due_on),
                        "last_done_on": iso(after.last_done_on),
                    },
                    case["expect"],
                )
                self.assertEqual(iso(absences.shown(waits, rule, anchor, after).due_on), case["shown_due"])


class PropertyTests(unittest.TestCase):
    """What must hold for any absences."""

    def setUp(self):
        self.random = random.Random(20261218)
        self.start = date(2026, 12, 1)

    def household(self) -> tuple[Absences, Waits]:
        aways = [
            Away(self.random.choice([None, 1, 2]), begin, begin + timedelta(days=self.random.randrange(0, 20)))
            for begin in (self.start + timedelta(days=self.random.randrange(0, 120)) for _ in range(6))
        ]
        resume_on = self.start + timedelta(days=self.random.randrange(0, 90)) if self.random.random() < 0.3 else None
        people = self.random.choice([(), (1,), (2,), (1, 2)])
        return Absences(aways), Waits(resume_on=resume_on, people=people)

    def rule(self) -> Rule:
        return self.random.choice(
            [
                Rule(),
                Rule(freq="day", interval=self.random.randrange(1, 9)),
                Rule(freq="week", interval=self.random.randrange(1, 4), weekdays=self.random.randrange(0, 128)),
                Rule(freq="month", month_day=self.random.choice([1, 15, 31, -1])),
                Rule(freq="week", interval=2, base="floating"),
            ]
        )

    def test_a_shifted_date_never_rests_never_moves_back_and_stays_a_date_of_the_series(self):
        for _ in range(400):
            absences, waits = self.household()
            rule = self.rule()
            anchor = self.start + timedelta(days=self.random.randrange(0, 30))
            due = recurrence.first_due(rule, anchor) + timedelta(days=0)
            shifted = absences.shift(waits, rule, anchor, due)
            self.assertGreaterEqual(shifted, due)
            self.assertIsNone(absences.rest(waits, shifted))
            # Shifting again changes nothing
            self.assertEqual(absences.shift(waits, rule, anchor, shifted), shifted)
            if rule.freq != "once" and rule.base == "fixed":
                self.assertTrue(recurrence.is_slot(rule, anchor, shifted), (rule, anchor, shifted))
            if absences.rest(waits, due) is None:
                self.assertEqual(shifted, due)

    def test_without_absences_and_pause_nothing_changes(self):
        nothing, waits = Absences(), Waits(people=(1, 2))
        for _ in range(100):
            rule = self.rule()
            anchor = self.start + timedelta(days=self.random.randrange(0, 30))
            state = State(series_due=recurrence.first_due(rule, anchor), due_on=recurrence.first_due(rule, anchor))
            today = anchor + timedelta(days=self.random.randrange(0, 60))
            self.assertEqual(nothing.shown(waits, rule, anchor, state), state)
            self.assertEqual(nothing.status(waits, state, state, today)[:2], recurrence.status(state, today))
            self.assertEqual(
                nothing.missed(waits, rule, anchor, state, today), recurrence.missed_count(rule, anchor, state, today)
            )

    def test_a_task_shown_after_its_rest_is_never_paused_on_its_date(self):
        for _ in range(300):
            absences, waits = self.household()
            rule = self.rule()
            anchor = self.start + timedelta(days=self.random.randrange(0, 30))
            first = recurrence.first_due(rule, anchor)
            stored = State(series_due=first, due_on=first)
            shown = absences.shown(waits, rule, anchor, stored)
            status, overdue, rest = absences.status(waits, stored, shown, shown.due_on)
            self.assertEqual((status, overdue, rest), ("today", 0, None))
