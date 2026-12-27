"""Reference rates: which one counts (cases worked out by hand), reading and fetching the bank's list."""

import json
import unittest
from datetime import date
from pathlib import Path

import httpx
from sqlalchemy import func, select

from app.models.fx_rate import FxRate
from app.services import rate_service
from tests.support import ApiTestEnvironment

CASES = json.loads((Path(__file__).parent / "fixtures" / "rate_cases.json").read_text(encoding="utf-8"))


def document(**days: dict[str, str]) -> bytes:
    cubes = "".join(
        f'<Cube time="{day.strip("d").replace("_", "-")}">'
        + "".join(f'<Cube currency="{code}" rate="{rate}"/>' for code, rate in rates.items())
        + "</Cube>"
        for day, rates in days.items()
    )
    return (
        '<?xml version="1.0" encoding="UTF-8"?><gesmes:Envelope '
        'xmlns:gesmes="http://www.gesmes.org/xml/2002-08-01" '
        f'xmlns="http://www.ecb.int/vocabulary/2002-08-01/eurofxref"><Cube>{cubes}</Cube></gesmes:Envelope>'
    ).encode()


class RateTests(unittest.TestCase):
    def setUp(self):
        self.env = ApiTestEnvironment()
        self.addCleanup(self.env.close)
        self.db = self.env.SessionLocal()
        self.addCleanup(self.db.close)

    def test_cases(self):
        for case in CASES:
            with self.subTest(case["name"]):
                self.db.query(FxRate).delete()
                self.db.add_all(
                    FxRate(date=date.fromisoformat(r["date"]), currency=r["currency"], per_euro=r["per_euro"])
                    for r in case["rates"]
                )
                self.db.flush()
                found = rate_service.rate_for(self.db, case["from"], case["to"], date.fromisoformat(case["day"]))
                expected = case["expected"] and (case["expected"]["rate"], date.fromisoformat(case["expected"]["date"]))
                self.assertEqual(found, expected)

    def test_reads_only_what_makes_sense(self):
        rows = rate_service.parse(document(d2026_11_24={"USD": "1.05", "XXX": "3", "CHF": "0", "GBP": "NaN"}))
        self.assertEqual(rows, [(date(2026, 11, 24), "USD", "1.05")])

    def test_fetches_the_day_or_what_is_missing_and_never_changes_a_rate(self):
        asked = []
        answers = [
            document(d2026_11_23={"USD": "1.05"}, d2026_11_20={"USD": "1.04"}),
            document(d2026_11_24={"USD": "1.06"}, d2026_11_23={"USD": "9"}),
        ]

        def answer(request: httpx.Request) -> httpx.Response:
            asked.append(str(request.url))
            return httpx.Response(200, content=answers[len(asked) - 1])

        transport = httpx.MockTransport(answer)
        self.assertEqual(rate_service.refresh(self.db, date(2026, 11, 23), transport), 2)
        # Today's are there: no question
        self.assertEqual(rate_service.refresh(self.db, date(2026, 11, 23), transport), 0)
        self.assertEqual(rate_service.refresh(self.db, date(2026, 11, 24), transport), 1)
        self.assertEqual(asked, [rate_service.RECENT_URL, rate_service.DAILY_URL])
        self.assertEqual(self.db.get(FxRate, (date(2026, 11, 23), "USD")).per_euro, "1.05")

    def test_a_bad_answer_changes_nothing(self):
        for response in (
            httpx.Response(503),
            httpx.Response(200, content=b"<html"),
            httpx.Response(200, content=b"x" * (rate_service.MAX_BYTES + 1)),
        ):
            with self.assertRaises((httpx.HTTPError, ValueError, SyntaxError)):
                rate_service.refresh(self.db, date(2026, 11, 24), httpx.MockTransport(lambda request, r=response: r))
        self.assertEqual(self.db.scalar(select(func.count()).select_from(FxRate)), 0)


if __name__ == "__main__":
    unittest.main()
