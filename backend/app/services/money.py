"""Amounts and how they are divided. The rules are in docs/calculation.md; the web app shows the
same results before anything is sent (frontend/src/lib/split.ts).

Amounts are whole numbers in the smallest unit of their currency. No floating point anywhere."""

import json
from collections.abc import Sequence
from datetime import date
from decimal import ROUND_HALF_UP, Context, Decimal, InvalidOperation
from fractions import Fraction
from functools import lru_cache
from pathlib import Path

# Currencies a group can keep its balances in
GROUP_CURRENCIES = ("EUR", "CHF", "USD", "GBP", "CZK", "HUF", "PLN", "SEK", "NOK", "DKK")

# In the smallest unit; far above any real expense and still exact in JavaScript
MAX_AMOUNT = 10**12
MAX_TOTAL = 10**11

RATE_DIGITS = 10
PERCENT_TOTAL = 10_000


@lru_cache
def currencies() -> dict[str, int]:
    """Code -> number of decimals, from currencies.json at the top of the repository (in the
    image: next to the app package); the web app reads the same file."""
    here = Path(__file__).resolve()
    for directory in (here.parents[2], here.parents[3]):
        file = directory / "currencies.json"
        if file.is_file():
            return json.loads(file.read_text(encoding="utf-8"))
    raise RuntimeError("currencies.json not found")


def decimals_of(currency: str) -> int:
    return currencies()[currency]


def amount_text(cents: int, currency: str) -> str:
    """1234 EUR -> "12.34", for exports."""
    decimals = decimals_of(currency)
    return f"{Decimal(cents).scaleb(-decimals):.{decimals}f}"


# ---------- Dividing ----------


def offset_of(day: date, total: int, count: int) -> int:
    """Where the odd cents start, so that it is not always the same person who pays them."""
    return (day.toordinal() + total) % count


def apportion(total: int, weights: Sequence[int], offset: int = 0) -> list[int]:
    """Divide ``total`` by whole, positive weights; the result adds up to exactly ``total``.

    Everyone gets the exact part rounded down; the cents that are left go to the largest
    cut-off parts, ties in turn from position ``offset``."""
    if not weights or any(weight <= 0 for weight in weights):
        raise ValueError("weights must be positive")
    count, whole = len(weights), sum(weights)
    parts, rests = [], []
    for weight in weights:
        part, rest = divmod(total * weight, whole)
        parts.append(part)
        rests.append(rest)
    order = sorted(range(count), key=lambda i: (-rests[i], (i - offset) % count))
    for i in order[: total - sum(parts)]:
        parts[i] += 1
    return parts


def divide(total: int, weights: dict[int, int], day: date) -> dict[int, int]:
    """User id -> cents, for user id -> weight."""
    people = sorted(weights)
    parts = apportion(total, [weights[person] for person in people], offset_of(day, total, len(people)))
    return dict(zip(people, parts, strict=True))


# ---------- Exchange rates ----------


def _digits(value: Decimal) -> str:
    """Without exponent and without trailing zeros."""
    text = f"{value:f}"
    return text.rstrip("0").rstrip(".") if "." in text else text


def rounded_rate(rate: Fraction) -> str:
    """Half up to RATE_DIGITS significant digits."""
    context = Context(prec=RATE_DIGITS, rounding=ROUND_HALF_UP)
    return _digits(context.divide(Decimal(rate.numerator), Decimal(rate.denominator)))


def parse_rate(text: str) -> str | None:
    """The rate as it is stored, or None if this is not a usable one."""
    try:
        value = Decimal(text.strip())
    except InvalidOperation:
        return None
    if not value.is_finite() or not Decimal("1e-9") <= value <= Decimal("1e9"):
        return None
    return rounded_rate(Fraction(value))


def convert(amount: int, currency: str, rate: str, group_currency: str) -> int:
    """An amount in the group's currency: one unit of ``currency`` is worth ``rate`` units of it."""
    exact = amount * Fraction(rate) * Fraction(10) ** (decimals_of(group_currency) - decimals_of(currency))
    return int((exact + Fraction(1, 2)) // 1)


def implied_rate(amount: int, currency: str, total: int, group_currency: str) -> str:
    """The rate behind a total that was entered itself; only shown, never calculated with."""
    return rounded_rate(Fraction(total, amount) * Fraction(10) ** (decimals_of(currency) - decimals_of(group_currency)))
