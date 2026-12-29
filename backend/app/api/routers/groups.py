from datetime import date
from typing import Literal

from fastapi import APIRouter, BackgroundTasks, Depends, Request, status
from fastapi.responses import JSONResponse, Response
from sqlalchemy.orm import Session

from app.api.dependencies.auth import require_user
from app.api.dependencies.clock import Clock, get_clock, get_group_today
from app.api.dependencies.group import require_member
from app.config import APP_SLUG
from app.db.database import get_db
from app.models.user import User
from app.schemas.audit import AuditPage
from app.schemas.group import (
    GroupCreate,
    GroupDelete,
    GroupLinkRead,
    GroupRead,
    GroupUpdate,
    InviteCreate,
    MemberUpdate,
    PlaceholderCreate,
)
from app.schemas.imports import Imported, ImportWrite
from app.schemas.invitation import GroupInviteCreated
from app.services import audit_service, export_service, group_service, import_service
from app.services.access import GroupContext, load_group_context
from app.services.client_address import client_ip
from app.services.invitation_service import InvitationService
from app.services.mail import check_account_quota, require_mail

router = APIRouter()


@router.post("", response_model=GroupRead, status_code=status.HTTP_201_CREATED)
def create_group(
    data: GroupCreate, user=Depends(require_user), db: Session = Depends(get_db), clock: Clock = Depends(get_clock)
):
    group = group_service.create_group(db, user, data.name, data.currency)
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


@router.post("/{group_id}/leave", status_code=status.HTTP_204_NO_CONTENT)
def leave_group(ctx: GroupContext = Depends(require_member)):
    """Only with nothing open; what was entered stays."""
    group_service.leave(ctx)


@router.delete("/{group_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_group(data: GroupDelete, ctx: GroupContext = Depends(require_member)):
    """Deletes the group with everything in it (group admins only)."""
    group_service.delete_group(ctx, data.name)


@router.post("/{group_id}/members", response_model=GroupRead, status_code=status.HTTP_201_CREATED)
def add_person_without_account(
    data: PlaceholderCreate, ctx: GroupContext = Depends(require_member), today: date = Depends(get_group_today)
):
    """Adds someone who has no account; the others enter things for them. A personal link can
    follow later."""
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


@router.get("/{group_id}/link", response_model=GroupLinkRead)
def read_link(ctx: GroupContext = Depends(require_member)):
    """The link everybody can join with, for sharing it again (group admins only)."""
    return group_service.read_link(ctx)


@router.post("/{group_id}/link", response_model=GroupLinkRead, status_code=status.HTTP_201_CREATED)
def create_link(ctx: GroupContext = Depends(require_member)):
    """Makes the link; if there is one already, that one stops working."""
    return group_service.create_link(ctx)


@router.delete("/{group_id}/link", status_code=status.HTTP_204_NO_CONTENT)
def withdraw_link(ctx: GroupContext = Depends(require_member)):
    group_service.withdraw_link(ctx)


@router.post("/{group_id}/import", response_model=Imported, status_code=status.HTTP_201_CREATED)
def import_entries(
    data: ImportWrite, ctx: GroupContext = Depends(require_member), today: date = Depends(get_group_today)
):
    """Takes over the entries of a Splitwise export, as long as the group has none (admins only)."""
    return import_service.import_entries(ctx, data, today)


@router.get("/{group_id}/export.json")
def export_group(ctx: GroupContext = Depends(require_member)):
    """Everything the group keeps as one JSON document (receipt photos: receipts.zip)."""
    return JSONResponse(
        export_service.group_json(ctx),
        headers={
            "Content-Disposition": f'attachment; filename="{APP_SLUG}-group-{ctx.group.id}.json"',
            "Cache-Control": "no-store",
        },
    )


@router.get("/{group_id}/export.csv")
def export_table(ctx: GroupContext = Depends(require_member), lang: Literal["de", "en"] = "en"):
    """The entries as a table; each person's column adds up to their balance."""
    return Response(
        export_service.group_csv(ctx, lang),
        media_type="text/csv; charset=utf-8",
        headers={
            "Content-Disposition": f'attachment; filename="{APP_SLUG}-group-{ctx.group.id}.csv"',
            "Cache-Control": "no-store",
        },
    )


@router.get("/{group_id}/audit", response_model=AuditPage)
def audit(
    ctx: GroupContext = Depends(require_member),
    before: int | None = None,
    entry: int | None = None,
):
    """The newest first; ``before`` is the ``next`` of the page before, ``entry`` only one entry's."""
    return audit_service.list_page(ctx, before, entry)
