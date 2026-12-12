"""Sharing with an email address: find or make the grantee a grant by email goes to."""

import uuid
from dataclasses import dataclass
from typing import Literal

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from naezlo.errors import ForbiddenError
from naezlo.models import (
    Invitation,
    InvitationRole,
    Membership,
    Organization,
    User,
    normalize_email,
)
from naezlo.services.invitations import invite
from naezlo.services.organizations import can_manage_organization
from naezlo.services.pending_grants import GranteeKind


@dataclass(frozen=True)
class EmailGrantee:
    """Who a grant for an email address goes to, and what had to happen first.

    `status` is `granted` for a member or a pending invitation that existed already, `added`
    for someone with an account who just became a member (`added` holds the membership), and
    `invited` for a new invitation (`invitation`). The caller emails the last two.
    """

    kind: Literal[GranteeKind.USER, GranteeKind.INVITATION]
    id: uuid.UUID
    status: Literal["granted", "added", "invited"]
    invitation: Invitation | None = None
    added: tuple[Membership, User] | None = None


async def grantee_for_email(
    session: AsyncSession, organization: Organization, actor: User, email: str
) -> EmailGrantee:
    """The member of the organization with this email, else its pending invitation for it.

    When there is neither, the address is invited to the organization as a member (or added at
    once when it has an account, as `invite` does). Only owners and admins of the organization
    may do that: 403 for anyone else, who can still share with members and invitations.
    """
    email = normalize_email(email)
    user_id = await session.scalar(
        select(User.id)
        .join(Membership, Membership.user_id == User.id)
        .where(User.email == email, Membership.organization_id == organization.id)
    )
    if user_id is not None:
        return EmailGrantee(GranteeKind.USER, user_id, "granted")
    invitation_id = await session.scalar(
        select(Invitation.id).where(
            Invitation.organization_id == organization.id, Invitation.email == email
        )
    )
    if invitation_id is not None:
        return EmailGrantee(GranteeKind.INVITATION, invitation_id, "granted")

    role = await session.scalar(
        select(Membership.role).where(
            Membership.organization_id == organization.id, Membership.user_id == actor.id
        )
    )
    if role is None or not can_manage_organization(role):
        raise ForbiddenError(
            f"{email} is not a member of {organization.name} and has not been invited. "
            "Only owners and admins of the organization can invite someone new."
        )
    result = await invite(session, organization, actor, email, InvitationRole.MEMBER)
    if isinstance(result, Invitation):
        return EmailGrantee(GranteeKind.INVITATION, result.id, "invited", invitation=result)
    return EmailGrantee(GranteeKind.USER, result[1].id, "added", added=result)
