"""What other apps reach with a key (token_service.TOKEN_ROUTES). Stable: see app/api/contract.py."""

from datetime import date

from fastapi import APIRouter, BackgroundTasks, Depends, Response, status
from sqlalchemy.orm import Session

from app.api.dependencies.auth import require_key
from app.api.dependencies.clock import Clock, get_clock
from app.db.database import get_db
from app.errors import AppError
from app.models.api_token import ApiToken
from app.schemas.entries import MAX_PEOPLE, ExpenseWrite
from app.schemas.keys import KeyBalanceRead, KeyExpenseRead, KeyExpenseWrite, KeyRead
from app.services import balance_service, entry_service, notification_service
from app.services.access import load_group_context
from app.services.idempotency import idempotency_key

router = APIRouter()


@router.get("", response_model=KeyRead)
def show_key(token: ApiToken = Depends(require_key), db: Session = Depends(get_db)):
    """What this key is for."""
    # 404 once the owner has left the group
    group = load_group_context(db, token.user, token.group_id).group if token.group_id is not None else None
    return {
        "label": token.label,
        "scope": token.scopes,
        "display_name": token.user.display_name,
        "group_id": group.id if group else None,
        "group_name": group.name if group else None,
        "currency": group.currency if group else None,
        "expires_at": token.expires_at,
    }


@router.get("/balance", response_model=KeyBalanceRead)
def show_balance(token: ApiToken = Depends(require_key), db: Session = Depends(get_db)):
    """What the owner of the key gets and owes, over all their groups; no names, no entries."""
    return {"totals": balance_service.overview(db, token.user)["totals"]}


@router.post("/expenses", response_model=KeyExpenseRead, status_code=status.HTTP_201_CREATED)
def create_expense(
    data: KeyExpenseWrite,
    response: Response,
    background: BackgroundTasks,
    token: ApiToken = Depends(require_key),
    db: Session = Depends(get_db),
    clock: Clock = Depends(get_clock),
    key: str | None = Depends(idempotency_key),
):
    """Enter an expense the owner paid, divided equally. Send an Idempotency-Key: the same request
    sent again then does not enter it twice."""
    ctx = load_group_context(db, token.user, token.group_id)
    today: date = clock.group_today(ctx.group)
    people = sorted(ctx.member_ids(active_only=True))
    if len(people) > MAX_PEOPLE:
        raise AppError(
            status.HTTP_422_UNPROCESSABLE_CONTENT, "too_many_people", "Too many people to divide among", max=MAX_PEOPLE
        )
    expense = ExpenseWrite(
        **data.model_dump(),
        payers=[{"user_id": ctx.user.id, "amount_cents": data.amount_cents}],
        shares=[{"user_id": person} for person in people],
    )
    entry, replayed = entry_service.create_expense(ctx, expense, today, key, source=token.label)
    if replayed:
        response.status_code = status.HTTP_200_OK
        response.headers["Idempotent-Replayed"] = "true"
    else:
        items = notification_service.entry_items(
            db, ctx.group, entry, notification_service.CREATED, ctx.user, clock.now()
        )
        notification_service.deliver_later(background, db, items)
    return {
        "id": entry.id,
        "path": f"/g/{ctx.group.id}/entries/{entry.id}",
        "group_name": ctx.group.name,
        "currency": ctx.group.currency,
        "total_cents": entry.total_cents,
        "my_share_cents": sum(row.total_cents for row in entry.shares if row.user_id == ctx.user.id),
    }
