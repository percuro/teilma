"""What other apps reach with a key (token_service.TOKEN_ROUTES). Stable: see app/api/contract.py.
The routes under /groups only answer a key made by connecting the overview."""

from datetime import date

from fastapi import APIRouter, BackgroundTasks, Depends, Response, status
from sqlalchemy.orm import Session

from app.api.dependencies.auth import require_key
from app.api.dependencies.clock import Clock, get_clock
from app.db.database import get_db
from app.errors import AppError
from app.models.api_token import ApiToken
from app.schemas.entries import MAX_PEOPLE, ExpenseWrite
from app.schemas.keys import (
    KeyBalanceRead,
    KeyExpenseRead,
    KeyExpenseWrite,
    KeyGroupExpenseWrite,
    KeyGroupsRead,
    KeyRead,
)
from app.services import balance_service, entry_service, group_service, notification_service
from app.services.access import GroupContext, load_group_context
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


def _enter(
    ctx: GroupContext,
    data: KeyExpenseWrite,
    payer: int,
    people: list[int] | None,
    key: str | None,
    source: str,
    response: Response,
    background: BackgroundTasks,
    clock: Clock,
) -> dict:
    today: date = clock.group_today(ctx.group)
    if people is None:
        method, shares = group_service.usual_split(ctx.group, ctx.member_ids(active_only=True))
    else:
        method, shares = "equal", dict.fromkeys(sorted(people))
    if len(shares) > MAX_PEOPLE:
        raise AppError(
            status.HTTP_422_UNPROCESSABLE_CONTENT, "too_many_people", "Too many people to divide among", max=MAX_PEOPLE
        )
    expense = ExpenseWrite(
        **data.model_dump(include=set(KeyExpenseWrite.model_fields)),
        payers=[{"user_id": payer, "amount_cents": data.amount_cents}],
        method=method,
        shares=[{"user_id": person, "value": value} for person, value in shares.items()],
    )
    entry, replayed = entry_service.create_expense(ctx, expense, today, key, source=source)
    if replayed:
        response.status_code = status.HTTP_200_OK
        response.headers["Idempotent-Replayed"] = "true"
    else:
        items = notification_service.entry_items(
            ctx.db, ctx.group, entry, notification_service.CREATED, ctx.user, clock.now()
        )
        notification_service.deliver_later(background, ctx.db, items)
    return {
        "id": entry.id,
        "path": f"/g/{ctx.group.id}/entries/{entry.id}",
        "group_name": ctx.group.name,
        "currency": ctx.group.currency,
        "total_cents": entry.total_cents,
        "my_share_cents": sum(row.total_cents for row in entry.shares if row.user_id == ctx.user.id),
    }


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
    """Enter an expense the owner paid, divided as the group usually does (equally, if nothing else
    is set). Send an Idempotency-Key: the same request sent again then does not enter it twice."""
    ctx = load_group_context(db, token.user, token.group_id)
    return _enter(ctx, data, ctx.user.id, None, key, token.label, response, background, clock)


@router.get("/groups", response_model=KeyGroupsRead)
def show_groups(
    token: ApiToken = Depends(require_key), db: Session = Depends(get_db), clock: Clock = Depends(get_clock)
):
    """For the connected overview: the owner's groups with their people and balances; no entries."""
    groups = [
        {
            "id": item["group"].id,
            "name": item["group"].name,
            "currency": item["group"].currency,
            "today": clock.group_today(item["group"]),
            "usual_split": group_service.usual_split(item["group"], {p["user_id"] for p in item["people"]})[0]
            != "equal",
            "people": item["people"],
        }
        for item in balance_service.groups_with_people(db, token.user)
    ]
    return {"groups": groups, "people": balance_service.overview(db, token.user)["people"]}


@router.post("/groups/{group_id}/expenses", response_model=KeyExpenseRead, status_code=status.HTTP_201_CREATED)
def create_group_expense(
    group_id: int,
    data: KeyGroupExpenseWrite,
    response: Response,
    background: BackgroundTasks,
    token: ApiToken = Depends(require_key),
    db: Session = Depends(get_db),
    clock: Clock = Depends(get_clock),
    key: str | None = Depends(idempotency_key),
):
    """For the connected overview: an expense in one of the owner's groups, divided equally among
    the people named; without any, as the group usually does."""
    ctx = load_group_context(db, token.user, group_id)
    # Someone who is not in the group: 422 from entry_service, as in the app itself
    payer = data.payer_id if data.payer_id is not None else ctx.user.id
    return _enter(ctx, data, payer, data.people, key, token.label, response, background, clock)
