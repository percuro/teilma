"""Reference rates of the European Central Bank: how they are fetched, and which one counts for a day.

The bank publishes them once on every working day, in euros; the rules are in
docs/calculation.md. EXCHANGE_RATES=off switches the download off; then every rate is entered by
hand. The request carries nothing about the people here."""

import logging
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal, InvalidOperation
from fractions import Fraction
from xml.etree import ElementTree

import httpx
from sqlalchemy import func, select
from sqlalchemy.dialects.sqlite import insert
from sqlalchemy.orm import Session

from app.db.database import SessionLocal
from app.models.fx_rate import FxRate
from app.services.money import currencies, rounded_rate

logger = logging.getLogger(__name__)

EURO = "EUR"
MAX_AGE_DAYS = 7
DAILY_URL = "https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml"
RECENT_URL = "https://www.ecb.europa.eu/stats/eurofxref/eurofxref-hist-90d.xml"
MAX_BYTES = 3_000_000
TIMEOUT_SECONDS = 20.0


def rate_for(db: Session, currency: str, group_currency: str, day: date) -> tuple[str, date] | None:
    """(rate, its day), or None when there is none that is recent enough."""
    wanted = {currency, group_currency} - {EURO}
    if not wanted:
        return None
    rows = db.execute(
        select(FxRate.date, FxRate.currency, FxRate.per_euro)
        .where(FxRate.currency.in_(wanted), FxRate.date <= day, FxRate.date >= day - timedelta(days=MAX_AGE_DAYS))
        .order_by(FxRate.date.desc())
    )
    by_day: dict[date, dict[str, str]] = {}
    for published_on, code, per_euro in rows:
        by_day.setdefault(published_on, {EURO: "1"})[code] = per_euro
    for published_on in sorted(by_day, reverse=True):
        found = by_day[published_on]
        if wanted <= found.keys():
            return rounded_rate(Fraction(found[group_currency]) / Fraction(found[currency])), published_on
    return None


# ---------- Download ----------


def parse(document: bytes) -> list[tuple[date, str, str]]:
    """(day, currency, how much of it one euro is worth) from the bank's XML."""
    rows = []
    for day_node in ElementTree.fromstring(document).iter():
        if (day_text := day_node.get("time")) is None:
            continue
        day = date.fromisoformat(day_text)
        for node in day_node:
            code, text = node.get("currency"), node.get("rate")
            if code not in currencies() or text is None:
                continue
            try:
                value = Decimal(text)
            except InvalidOperation:
                continue
            if value.is_finite() and value > 0 and len(text) <= 24:
                rows.append((day, code, text))
    return rows


def store(db: Session, rows: list[tuple[date, str, str]]) -> int:
    """Keep what is new; a rate that is already there does not change."""
    if not rows:
        return 0
    before = db.scalar(select(func.count()).select_from(FxRate))
    values = [{"date": day, "currency": code, "per_euro": text} for day, code, text in rows]
    for start in range(0, len(values), 300):
        db.execute(insert(FxRate).values(values[start : start + 300]).on_conflict_do_nothing())
    db.commit()
    return db.scalar(select(func.count()).select_from(FxRate)) - before


def fetch(url: str, transport: httpx.BaseTransport | None = None) -> bytes:
    with httpx.Client(timeout=TIMEOUT_SECONDS, transport=transport, headers={"User-Agent": "exchange-rates"}) as client:
        with client.stream("GET", url) as response:
            response.raise_for_status()
            data = b""
            for chunk in response.iter_bytes():
                data += chunk
                if len(data) > MAX_BYTES:
                    raise ValueError("answer too large")
            return data


def refresh(db: Session, today: date, transport: httpx.BaseTransport | None = None) -> int:
    """Fetch what is missing: today's rates, or the last 90 days after a gap (or at the start)."""
    newest = db.scalar(select(func.max(FxRate.date)))
    if newest is not None and newest >= today:
        return 0
    # Friday's rates are the newest until Monday afternoon; anything longer may be a gap
    url = DAILY_URL if newest is not None and today - newest <= timedelta(days=1) else RECENT_URL
    db.rollback()  # no open read transaction while waiting for the answer
    return store(db, parse(fetch(url, transport)))


def run_scheduled() -> None:
    with SessionLocal() as db:
        try:
            added = refresh(db, datetime.now(UTC).date())
        except (httpx.HTTPError, ValueError, ElementTree.ParseError) as exc:
            logger.warning("Exchange rates not updated: %s", exc)
            return
    if added:
        logger.info("Stored %d new exchange rates", added)
