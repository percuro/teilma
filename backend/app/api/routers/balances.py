"""Who owes whom: in one group, and over all groups of the logged-in person."""

from fastapi import APIRouter, Depends, Response
from sqlalchemy.orm import Session

from app.api.dependencies.auth import require_user
from app.api.dependencies.group import require_member
from app.db.database import get_db
from app.models.user import User
from app.schemas.balances import BalancesRead, OverviewRead
from app.schemas.payout import PayToRead
from app.services import balance_service, payout_service
from app.services.access import GroupContext

router = APIRouter()
overview_router = APIRouter()


@router.get("/{group_id}/balances", response_model=BalancesRead)
def show_balances(ctx: GroupContext = Depends(require_member)):
    return balance_service.read(ctx)


@router.get("/{group_id}/payout/{user_id}", response_model=PayToRead)
def show_payout(user_id: int, response: Response, ctx: GroupContext = Depends(require_member)):
    """How to pay this person what the balances say I owe them; 404 if I owe them nothing."""
    response.headers["Cache-Control"] = "no-store"
    return payout_service.pay_to(ctx, user_id)


@overview_router.get("/overview", response_model=OverviewRead)
def show_overview(user: User = Depends(require_user), db: Session = Depends(get_db)):
    return balance_service.overview(db, user)
