"""Everything a group keeps as one JSON document, and its entries as a table."""

import csv
import io
import json

from sqlalchemy import select

from app import __version__
from app.models.entry import KIND_PAYMENT, Entry
from app.models.recurring import RecurringExpense
from app.services.access import GroupContext
from app.services.auth_service import utcnow
from app.services.entry_service import read
from app.services.money import amount_text

EXPORT_FORMAT = "group-export/1"


def _plain(value):
    """Dates and times as ISO text."""
    if isinstance(value, dict):
        return {key: _plain(item) for key, item in value.items()}
    if isinstance(value, list):
        return [_plain(item) for item in value]
    if hasattr(value, "isoformat"):
        return value.isoformat()
    return value


def _members(ctx: GroupContext) -> list:
    return sorted(ctx.group.memberships, key=lambda m: (m.created_at, m.id))


def _entries(ctx: GroupContext):
    return ctx.db.scalars(select(Entry).where(Entry.group_id == ctx.group.id).order_by(Entry.date, Entry.id))


def group_json(ctx: GroupContext) -> dict:
    group = ctx.group
    return _plain(
        {
            "format": EXPORT_FORMAT,
            "app_version": __version__,
            "exported_at": utcnow(),
            "group": {
                "name": group.name,
                "timezone": group.timezone,
                "currency": group.currency,
                "simplify": group.simplify,
                # How it usually divides (percent or shares, in hundredths); null = equally
                "default_split": json.loads(group.default_split) if group.default_split else None,
            },
            "members": [
                {
                    "id": membership.user_id,
                    "name": membership.user.display_name,
                    "role": membership.role,
                    "active": membership.active,
                    # A person without an account
                    "placeholder": membership.user.placeholder,
                }
                for membership in _members(ctx)
            ],
            # Deleted ones included (deleted_at); amounts in hundredths, or whatever the smallest
            # unit of the currency is
            "entries": [
                {
                    **read(entry),
                    "receipts": [
                        {"id": receipt.id, "content_type": receipt.content_type, "bytes": receipt.bytes}
                        for receipt in entry.receipts
                    ],
                }
                for entry in _entries(ctx)
            ],
            "recurring": [
                {
                    "id": recurring.id,
                    "expense": json.loads(recurring.template),
                    "unit": recurring.unit,
                    "every": recurring.every,
                    "starts_on": recurring.starts_on,
                    "ends_on": recurring.ends_on,
                    "next_on": recurring.next_on,
                    "paused_at": recurring.paused_at,
                    "created_by": recurring.created_by,
                }
                for recurring in ctx.db.scalars(
                    select(RecurringExpense).where(RecurringExpense.group_id == group.id).order_by(RecurringExpense.id)
                )
            ],
        }
    )


CSV_TEXTS = {
    "de": {
        "head": [
            "Datum",
            "Art",
            "Titel",
            "Kategorie",
            "Betrag",
            "Währung",
            "Kurs",
            "Betrag in {}",
            "Bezahlt von",
            "Notiz",
        ],
        "expense": "Ausgabe",
        "payment": "Zahlung",
        "categories": {
            "groceries": "Lebensmittel",
            "eating_out": "Essen gehen",
            "household": "Haushalt",
            "rent": "Miete",
            "utilities": "Strom, Heizung, Internet",
            "transport": "Unterwegs",
            "travel": "Reisen",
            "leisure": "Freizeit",
            "children": "Kinder",
            "health": "Gesundheit",
            "gifts": "Geschenke",
            "other": "Sonstiges",
        },
    },
    "en": {
        "head": ["Date", "Type", "Title", "Category", "Amount", "Currency", "Rate", "In {}", "Paid by", "Note"],
        "expense": "Expense",
        "payment": "Payment",
        "categories": {
            "groceries": "Groceries",
            "eating_out": "Eating out",
            "household": "Household",
            "rent": "Rent",
            "utilities": "Utilities",
            "transport": "Transport",
            "travel": "Travel",
            "leisure": "Leisure",
            "children": "Children",
            "health": "Health",
            "gifts": "Gifts",
            "other": "Other",
        },
    },
}


def _text(value: str | None) -> str:
    """Text people entered must not become a formula in a spreadsheet program."""
    value = value or ""
    return "'" + value if value[:1] in ("=", "+", "-", "@", "\t", "\r") else value


def group_csv(ctx: GroupContext, lang: str) -> str:
    """One line per entry that counts. The columns of the people hold what an entry changes for
    them (paid minus their share), so each column adds up to the balance."""
    texts, currency = CSV_TEXTS[lang], ctx.group.currency
    names = {membership.user_id: membership.user.display_name for membership in _members(ctx)}

    def number(text: str) -> str:
        return text.replace(".", ",") if lang == "de" else text

    out = io.StringIO()
    out.write("\ufeff")  # without it, Excel reads the umlauts wrong
    writer = csv.writer(out, delimiter=";" if lang == "de" else ",")
    writer.writerow([title.format(currency) for title in texts["head"]] + [_text(name) for name in names.values()])
    for entry in _entries(ctx):
        if entry.deleted_at is not None:
            continue
        payment = entry.kind == KIND_PAYMENT
        change = dict.fromkeys(names, 0)
        for row in entry.payers:
            change[row.user_id] += row.total_cents
        for row in entry.shares:
            change[row.user_id] -= row.total_cents
        writer.writerow(
            [
                entry.date.isoformat(),
                texts[entry.kind],
                _text(entry.title),
                "" if payment else texts["categories"][entry.category],
                number(amount_text(entry.amount_cents, entry.currency)),
                entry.currency,
                number(entry.rate or ""),
                number(amount_text(entry.total_cents, currency)),
                _text(", ".join(names[row.user_id] for row in entry.payers)),
                _text(entry.note),
                *(number(amount_text(cents, currency)) for cents in change.values()),
            ]
        )
    return out.getvalue()
