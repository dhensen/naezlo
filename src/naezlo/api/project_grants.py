"""Project grants: who a project is shared with. Project admins only.

A grant can be for a user, an agent or a pending invitation (`principal_kind: invitation`,
`principal_id` the invitation's id), whose grant becomes a user's when they sign in.
`POST .../grants/invite` shares with an email address, inviting it when it is nobody yet.
"""

import uuid
from datetime import datetime
from typing import Literal

from fastapi import APIRouter
from pydantic import BaseModel, EmailStr
from sqlalchemy.ext.asyncio import AsyncSession

from naezlo.api.deps import ProjectAdminContextDep, ProjectContext
from naezlo.api.invitations import announce_added, announce_invitation
from naezlo.config import Settings, SettingsDep
from naezlo.db import SessionDep
from naezlo.mailer import Mailer, MailerDep
from naezlo.models import Organization, PrincipalKind, ProjectRole, User
from naezlo.services.pending_grants import GranteeKind, set_pending_project_grant
from naezlo.services.project_grants import (
    GrantView,
    list_project_grants,
    pending_view,
    revoke_project_grant,
    set_project_grant,
)
from naezlo.services.sharing import EmailGrantee, grantee_for_email

router = APIRouter(prefix="/projects/{project_id}/grants", tags=["project grants"])


class GrantIn(BaseModel):
    # `invitation`: a pending invitation of the organization (`principal_id` is its id).
    principal_kind: GranteeKind
    principal_id: uuid.UUID
    role: ProjectRole


class GrantOut(BaseModel):
    id: uuid.UUID
    # `invitation` for a pending grant: `name` and `email` are the invited address.
    principal_kind: GranteeKind
    principal_id: uuid.UUID
    name: str
    email: str | None
    role: ProjectRole
    created_at: datetime
    updated_at: datetime


class ShareByEmailIn(BaseModel):
    email: EmailStr
    role: ProjectRole


ShareStatus = Literal["granted", "added", "invited"]


class ShareByEmailOut(BaseModel):
    """`status`: `granted` (a member or a pending invitation had this address), `added` (it has
    an account and is a member now) or `invited` (a new invitation; the grant waits for the
    sign-in). `email_sent` tells whether the person was emailed; `message` says it in words."""

    status: ShareStatus
    message: str
    email_sent: bool
    grant: GrantOut


def grant_out(view: GrantView) -> GrantOut:
    return GrantOut(
        id=view.grant.id,
        principal_kind=view.kind,
        principal_id=view.principal_id,
        name=view.name,
        email=view.email,
        role=view.grant.role,
        created_at=view.grant.created_at,
        updated_at=view.grant.updated_at,
    )


async def announce_share(
    settings: Settings,
    mailer: Mailer | None,
    organization: Organization,
    inviter: User,
    grantee: EmailGrantee,
    email: str,
    shared: str,
) -> tuple[bool, str]:
    """Email a person who was invited or added to share `shared` with them (after the change
    is flushed; a failure leaves it in place); whether it went out and what happened."""
    if grantee.invitation is not None:
        return await announce_invitation(
            settings, mailer, organization, inviter, grantee.invitation, shared
        )
    if grantee.added is not None:
        return await announce_added(settings, mailer, organization, inviter, grantee.added, shared)
    return False, f"Shared {shared} with {email}."


@router.get("")
async def list_grants_route(ctx: ProjectAdminContextDep, session: SessionDep) -> list[GrantOut]:
    return [grant_out(view) for view in await list_project_grants(session, ctx.project)]


async def _set_grant(
    ctx: ProjectContext,
    session: AsyncSession,
    kind: GranteeKind,
    principal_id: uuid.UUID,
    role: ProjectRole,
) -> GrantView:
    if kind is GranteeKind.INVITATION:
        grant, invitation = await set_pending_project_grant(
            session, ctx.principal, ctx.project, principal_id, role
        )
        return pending_view(grant, invitation)
    return await set_project_grant(
        session, ctx.principal, ctx.project, PrincipalKind(kind.value), principal_id, role
    )


@router.put("")
async def set_grant_route(
    body: GrantIn, ctx: ProjectAdminContextDep, session: SessionDep
) -> GrantOut:
    view = await _set_grant(ctx, session, body.principal_kind, body.principal_id, body.role)
    return grant_out(view)


@router.post("/invite")
async def share_by_email_route(
    body: ShareByEmailIn,
    ctx: ProjectAdminContextDep,
    session: SessionDep,
    settings: SettingsDep,
    mailer: MailerDep,
) -> ShareByEmailOut:
    """Share the project with an email address: the member or the pending invitation with that
    address gets the role. Anyone else is invited to the organization as a member first, which
    only its owners and admins may do (403 for others); the role waits for their sign-in."""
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
        f'the project "{ctx.project.name}"',
    )
    return ShareByEmailOut(
        status=grantee.status, message=message, email_sent=sent, grant=grant_out(view)
    )


@router.delete("/{grant_id}", status_code=204)
async def revoke_grant_route(
    grant_id: uuid.UUID, ctx: ProjectAdminContextDep, session: SessionDep
) -> None:
    await revoke_project_grant(session, ctx.principal, ctx.project, grant_id)
