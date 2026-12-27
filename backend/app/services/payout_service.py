"""Where people want to be paid. Stored sealed (secret_box), and shown to nobody but the person
themselves and whoever the current plan says owes them money."""

import json

from fastapi import status
from sqlalchemy.orm import Session

from app.errors import AppError
from app.models.payout import PayoutDetails
from app.models.user import User
from app.schemas.payout import PayoutWrite
from app.services import bank, security_log
from app.services.access import GroupContext
from app.services.auth_service import utcnow
from app.services.balance_service import balances_of, transfers_of
from app.services.money import decimals_of
from app.services.secret_box import seal, unseal

EMPTY = {"iban": None, "holder": None, "paypal": None}


def _open(row: PayoutDetails) -> dict | None:
    text = unseal(row.sealed)
    return None if text is None else {**EMPTY, **json.loads(text)}


def read_own(db: Session, user: User) -> dict:
    row = db.get(PayoutDetails, user.id)
    if row is None:
        return {**EMPTY, "updated_at": None, "unreadable": False}
    details = _open(row)
    return {**(details or EMPTY), "updated_at": row.updated_at, "unreadable": details is None}


def _invalid(code: str, message: str) -> AppError:
    return AppError(status.HTTP_422_UNPROCESSABLE_CONTENT, code, message)


def _checked(data: PayoutWrite) -> dict:
    iban = holder = paypal = None
    if (data.iban or "").strip():
        if (iban := bank.normalize_iban(data.iban)) is None:
            raise _invalid("iban_invalid", "This is not a valid IBAN of a SEPA country")
        if not (holder := bank.one_line(data.holder or "", bank.MAX_HOLDER)):
            raise _invalid("holder_missing", "Enter the name of the account holder")
    if (data.paypal or "").strip() and (paypal := bank.normalize_paypal(data.paypal)) is None:
        raise _invalid("paypal_invalid", "This is not the name of a PayPal.me link")
    return {"iban": iban, "holder": holder, "paypal": paypal}


def store(db: Session, user: User, data: PayoutWrite) -> None:
    """The caller has confirmed that it is really this person: whoever can change this redirects
    other people's money."""
    details = _checked(data)
    if not any(details.values()):
        return delete(db, user)
    row = db.get(PayoutDetails, user.id)
    if row is None:
        row = PayoutDetails(user_id=user.id)
        db.add(row)
    row.sealed, row.updated_at = seal(json.dumps(details, ensure_ascii=False)), utcnow()
    security_log.record(db, "account.payout_changed", actor=user, target=user, commit=False)
    db.commit()


def delete(db: Session, user: User) -> None:
    row = db.get(PayoutDetails, user.id)
    if row is None:
        return
    db.delete(row)
    security_log.record(db, "account.payout_removed", actor=user, target=user, commit=False)
    db.commit()


def pay_to(ctx: GroupContext, user_id: int) -> dict:
    """What I need to pay ``user_id`` what I owe them; the same 404 whether they left nothing or
    are not to be paid by me."""
    nothing = AppError(status.HTTP_404_NOT_FOUND, "payout_not_found", "There are no payment details for you here")
    balances = balances_of(ctx.db, [ctx.group.id])[ctx.group.id]
    transfer = next(
        (t for t in transfers_of(ctx.db, ctx.group, balances) if t.from_id == ctx.user.id and t.to_id == user_id), None
    )
    row = ctx.db.get(PayoutDetails, user_id) if transfer is not None else None
    details = _open(row) if row is not None else None
    if details is None:
        raise nothing
    currency = ctx.group.currency
    reference = bank.one_line(ctx.group.name, bank.MAX_REFERENCE)
    return {
        "amount_cents": transfer.cents,
        "currency": currency,
        "iban": details["iban"],
        "holder": details["holder"],
        "reference": reference,
        "girocode": (
            bank.girocode(details["iban"], details["holder"], transfer.cents, reference)
            if details["iban"] and currency == "EUR"
            else None
        ),
        "paypal_url": (
            bank.paypal_url(details["paypal"], transfer.cents, currency, decimals_of(currency))
            if details["paypal"]
            else None
        ),
        "updated_at": row.updated_at,
    }
