"""List grants: who has their own role on a list. List admins only.

As on a project, a grant can be for a pending invitation, and `POST .../grants/invite` shares
with an email address.
"""

import uuid
from datetime import datetime

from fastapi import APIRouter
from pydantic import BaseModel, EmailStr
from sqlalchemy.ext.asyncio import AsyncSession

from naezlo.api.deps import ListAdminContextDep, ListContext
from naezlo.api.project_grants import GrantOut, ShareStatus, announce_share, grant_out
from naezlo.config import SettingsDep
from naezlo.db import SessionDep
from naezlo.mailer import MailerDep
from naezlo.models import ListRole, Organization, PrincipalKind
from naezlo.services.list_grants import (
    ListGrantView,
    list_list_grants,
    pending_list_view,
    revoke_list_grant,
    set_list_grant,
)
from naezlo.services.pending_grants import GranteeKind, set_pending_list_grant
from naezlo.services.project_grants import list_project_grants
from naezlo.services.sharing import grantee_for_email

router = APIRouter(prefix="/lists/{list_id}/grants", tags=["list grants"])


class ListGrantIn(BaseModel):
    # `invitation`: a pending invitation of the organization (`principal_id` is its id).
    principal_kind: GranteeKind
    principal_id: uuid.UUID
    # `none` hides the list from the principal, whatever their role on the project.
    role: ListRole


class ListGrantOut(BaseModel):
    id: uuid.UUID
    # `invitation` for a pending grant: `name` and `email` are the invited address.
    principal_kind: GranteeKind
    principal_id: uuid.UUID
    name: str
    email: str | None
    role: ListRole
    created_at: datetime
    updated_at: datetime


class ListShareByEmailIn(BaseModel):
    email: EmailStr
    role: ListRole


class ListShareByEmailOut(BaseModel):
    """As for a project (`ShareByEmailOut`), with the list grant."""

    status: ShareStatus
    message: str
    email_sent: bool
    grant: ListGrantOut


def _grant_out(view: ListGrantView) -> ListGrantOut:
    return ListGrantOut(
        id=view.grant.id,
        principal_kind=view.kind,
        principal_id=view.principal_id,
        name=view.name,
        email=view.email,
        role=view.grant.role,
        created_at=view.grant.created_at,
        updated_at=view.grant.updated_at,
    )


@router.get("")
async def list_grants_route(ctx: ListAdminContextDep, session: SessionDep) -> list[ListGrantOut]:
    return [_grant_out(view) for view in await list_list_grants(session, ctx.todo_list)]


@router.get("/inherited")
async def list_inherited_grants_route(
    ctx: ListAdminContextDep, session: SessionDep
) -> list[GrantOut]:
    """The grants on the list's project: the role of everyone without a grant on the list itself.

    A list admin may read them without a role on the project, to see who else gets in.
    """
    return [grant_out(view) for view in await list_project_grants(session, ctx.project)]


async def _set_grant(
    ctx: ListContext,
    session: AsyncSession,
    kind: GranteeKind,
    principal_id: uuid.UUID,
    role: ListRole,
) -> ListGrantView:
    if kind is GranteeKind.INVITATION:
        grant, invitation = await set_pending_list_grant(
            session, ctx.principal, ctx.todo_list, ctx.project, principal_id, role
        )
        return pending_list_view(grant, invitation)
    return await set_list_grant(
        session,
        ctx.principal,
        ctx.todo_list,
        ctx.project,
        PrincipalKind(kind.value),
        principal_id,
        role,
    )


@router.put("")
async def set_grant_route(
    body: ListGrantIn, ctx: ListAdminContextDep, session: SessionDep
) -> ListGrantOut:
    view = await _set_grant(ctx, session, body.principal_kind, body.principal_id, body.role)
    return _grant_out(view)


@router.post("/invite")
async def share_by_email_route(
    body: ListShareByEmailIn,
    ctx: ListAdminContextDep,
    session: SessionDep,
    settings: SettingsDep,
    mailer: MailerDep,
) -> ListShareByEmailOut:
    """Share the list with an email address, as `POST /api/projects/{id}/grants/invite` does
    for a project: inviting someone new needs an owner or admin of the organization (403)."""
    organization = await session.get_one(Organization, ctx.project.organization_id)
    grantee = await grantee_for_email(session, organization, ctx.user, body.email)
    view = await _set_grant(ctx, session, grantee.kind, grantee.id, body.role)
    sent, message = await announce_share(
        settings,
        mailer,
        organization,
        ctx.user,
        grantee,
        view.email or body.email,
        f'the list "{ctx.todo_list.name}"',
    )
    return ListShareByEmailOut(
        status=grantee.status, message=message, email_sent=sent, grant=_grant_out(view)
    )


@router.delete("/{grant_id}", status_code=204)
async def revoke_grant_route(
    grant_id: uuid.UUID, ctx: ListAdminContextDep, session: SessionDep
) -> None:
    await revoke_list_grant(session, ctx.principal, ctx.todo_list, grant_id)
