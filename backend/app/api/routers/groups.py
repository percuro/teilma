from datetime import date

from fastapi import APIRouter, BackgroundTasks, Depends, Request, status
from fastapi.responses import JSONResponse
from sqlalchemy.orm import Session

from app.api.dependencies.auth import require_user
from app.api.dependencies.clock import Clock, get_clock, get_group_today
from app.api.dependencies.group import require_member
from app.config import APP_SLUG
from app.db.database import get_db
from app.models.user import User
from app.schemas.audit import AuditRead
from app.schemas.group import (
    GroupCreate,
    GroupDelete,
    GroupRead,
    GroupUpdate,
    InviteCreate,
    MemberUpdate,
    PlaceholderCreate,
)
from app.schemas.invitation import GroupInviteCreated
from app.services import audit_service, export_service, group_service
from app.services.access import GroupContext, load_group_context
from app.services.client_address import client_ip
from app.services.invitation_service import InvitationService
from app.services.mail import check_account_quota, require_mail

router = APIRouter()


@router.post("", response_model=GroupRead, status_code=status.HTTP_201_CREATED)
def create_group(
    data: GroupCreate, user=Depends(require_user), db: Session = Depends(get_db), clock: Clock = Depends(get_clock)
):
    group = group_service.create_group(db, user, data.name)
    return group_service.group_read(load_group_context(db, user, group.id), clock.group_today(group))


@router.get("/{group_id}", response_model=GroupRead)
def read_group(ctx: GroupContext = Depends(require_member), today: date = Depends(get_group_today)):
    return group_service.group_read(ctx, today)


@router.patch("/{group_id}", response_model=GroupRead)
def update_group(data: GroupUpdate, ctx: GroupContext = Depends(require_member), clock: Clock = Depends(get_clock)):
    group_service.update_group(ctx, data)
    return group_service.group_read(ctx, clock.group_today(ctx.group))


@router.patch("/{group_id}/members/{user_id}", response_model=GroupRead)
def update_member(
    user_id: int,
    data: MemberUpdate,
    ctx: GroupContext = Depends(require_member),
    today: date = Depends(get_group_today),
):
    group_service.update_member(ctx, user_id, data.role, data.active, data.display_name)
    return group_service.group_read(ctx, today)


@router.delete("/{group_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_group(data: GroupDelete, ctx: GroupContext = Depends(require_member)):
    """Deletes the household with everything in it (household admins only)."""
    group_service.delete_group(ctx, data.name)


@router.post("/{group_id}/members", response_model=GroupRead, status_code=status.HTTP_201_CREATED)
def add_person_without_account(
    data: PlaceholderCreate, ctx: GroupContext = Depends(require_member), today: date = Depends(get_group_today)
):
    """Adds someone who has no account (e.g. a child); others tick off their tasks. A personal
    link can follow later."""
    group_service.add_placeholder(ctx, data.display_name)
    return group_service.group_read(ctx, today)


def _invite(
    ctx: GroupContext,
    data: InviteCreate | None,
    request: Request,
    background: BackgroundTasks,
    placeholder: User | None = None,
) -> dict:
    email = data.email if data else None
    if email:
        require_mail()
        ctx.require_admin()
        check_account_quota(ctx.user.id, client_ip(request))
    created = group_service.create_invite(ctx, placeholder.id if placeholder else None, email)
    if email:
        InvitationService(ctx.db, background).send_group_invite(
            ctx.user, ctx.group, created, email, request, placeholder.display_name if placeholder else None
        )
    return {**created, "email_sent": bool(email)}


@router.post("/{group_id}/invites", response_model=GroupInviteCreated, status_code=status.HTTP_201_CREATED)
def create_invite(
    request: Request,
    background: BackgroundTasks,
    data: InviteCreate | None = None,
    ctx: GroupContext = Depends(require_member),
):
    """A link anyone can use once to join; optionally sent by e-mail."""
    return _invite(ctx, data, request, background)


@router.post(
    "/{group_id}/members/{user_id}/invite", response_model=GroupInviteCreated, status_code=status.HTTP_201_CREATED
)
def create_personal_invite(
    user_id: int,
    request: Request,
    background: BackgroundTasks,
    data: InviteCreate | None = None,
    ctx: GroupContext = Depends(require_member),
):
    """A personal link for a member without an account: whoever uses it takes over that place."""
    ctx.require_admin()
    placeholder = group_service.placeholder_of(ctx, user_id)
    return _invite(ctx, data, request, background, placeholder)


@router.get("/{group_id}/export.json")
def export_household(ctx: GroupContext = Depends(require_member)):
    """Everything the household keeps as one JSON document."""
    return JSONResponse(
        export_service.household(ctx),
        headers={
            "Content-Disposition": f'attachment; filename="{APP_SLUG}-household-{ctx.group.id}.json"',
            "Cache-Control": "no-store",
        },
    )


@router.get("/{group_id}/audit", response_model=list[AuditRead])
def audit(ctx: GroupContext = Depends(require_member)):
    return audit_service.list_entries(ctx)
