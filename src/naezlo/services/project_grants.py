"""Project grants: share a project with users and agents of its organization, and (pending
until they sign in) with invitations (`services/pending_grants.py`).

The callers check that the acting principal is admin on the project
(`ProjectAdminContextDep`). The rules that depend on the target are applied here.
"""

import uuid
from dataclasses import dataclass

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from naezlo.errors import AppError, ConflictError, NotFoundError
from naezlo.models import (
    Agent,
    AuditAction,
    Invitation,
    Membership,
    PendingProjectGrant,
    PrincipalKind,
    Project,
    ProjectGrant,
    ProjectRole,
    User,
)
from naezlo.permissions import project_stays_administrable
from naezlo.principals import Principal
from naezlo.services.audit import record_event
from naezlo.services.pending_grants import (
    GranteeKind,
    pending_project_grants,
    revoke_pending_project_grant,
)


@dataclass(frozen=True)
class GrantView:
    """A grant, or a pending grant of an invitation, with the display data of its grantee."""

    grant: ProjectGrant | PendingProjectGrant
    kind: GranteeKind
    # The user's, the agent's or the invitation's id.
    principal_id: uuid.UUID
    # An invitation's name is its email address.
    name: str
    # Users and invitations; an agent has no email address.
    email: str | None


def _view(grant: ProjectGrant, user: User | None, agent: Agent | None) -> GrantView:
    kind = GranteeKind(grant.principal_kind.value)
    if user is not None:
        return GrantView(grant, kind, principal_id=user.id, name=user.name, email=user.email)
    # The check constraint on project_grants guarantees one of the two.
    assert agent is not None
    return GrantView(grant, kind, principal_id=agent.id, name=agent.name, email=None)


def pending_view(grant: PendingProjectGrant, invitation: Invitation) -> GrantView:
    return GrantView(
        grant,
        GranteeKind.INVITATION,
        principal_id=invitation.id,
        name=invitation.email,
        email=invitation.email,
    )


def grantee(kind: PrincipalKind, user: User | None, agent: Agent | None) -> dict[str, str]:
    """Who a grant is for, as the audit log keeps it (with the name at that moment)."""
    holder = user or agent
    assert holder is not None
    return {"kind": kind.value, "id": str(holder.id), "name": holder.name}


async def list_project_grants(session: AsyncSession, project: Project) -> list[GrantView]:
    """The grants on the project, pending ones of invitations included, oldest first."""
    rows = await session.execute(
        select(ProjectGrant, User, Agent)
        .outerjoin(User, User.id == ProjectGrant.user_id)
        .outerjoin(Agent, Agent.id == ProjectGrant.agent_id)
        .where(ProjectGrant.project_id == project.id)
    )
    views = [_view(grant, user, agent) for grant, user, agent in rows]
    pending = await pending_project_grants(session, project)
    views += [pending_view(grant, invitation) for grant, invitation in pending]
    # Ids are UUIDv7: in the order they were made, across both tables.
    return sorted(views, key=lambda view: view.grant.id)


def _invalid_principal(kind: PrincipalKind) -> AppError:
    detail = (
        "The user is not a member of the project's organization"
        if kind is PrincipalKind.USER
        else "The agent does not belong to the project's organization"
    )
    return AppError(422, "invalid_principal", detail)


async def find_grantable_principal(
    session: AsyncSession, organization_id: uuid.UUID, kind: PrincipalKind, principal_id: uuid.UUID
) -> tuple[User | None, Agent | None]:
    """The user or the agent (one of the two) that a grant in the organization can name.

    422 `invalid_principal` unless the user is a member of the organization or the agent
    belongs to it. Shared with the list grants.
    """
    if kind is PrincipalKind.USER:
        user = await session.scalar(
            select(User)
            .join(Membership, Membership.user_id == User.id)
            .where(User.id == principal_id, Membership.organization_id == organization_id)
        )
        if user is not None:
            return user, None
    else:
        agent = await session.scalar(
            select(Agent).where(Agent.id == principal_id, Agent.organization_id == organization_id)
        )
        if agent is not None:
            return None, agent
    raise _invalid_principal(kind)


async def _ensure_stays_administrable(
    session: AsyncSession, project: Project, grant: ProjectGrant
) -> None:
    """Raise 409 when `grant` is the last way a person administers the project.

    Call it before the admin grant of a user is revoked or downgraded. The project row is
    locked, so two admins who revoke each other at the same moment can't both pass.
    """
    await session.execute(select(Project.id).where(Project.id == project.id).with_for_update())
    if not await project_stays_administrable(session, project, without=grant):
        raise ConflictError(
            "last_project_admin",
            "A project needs someone who can administer it; make someone else admin first",
        )


def _is_user_admin_grant(grant: ProjectGrant) -> bool:
    return grant.principal_kind is PrincipalKind.USER and grant.role is ProjectRole.ADMIN


async def set_project_grant(
    session: AsyncSession,
    actor: Principal,
    project: Project,
    kind: PrincipalKind,
    principal_id: uuid.UUID,
    role: ProjectRole,
) -> GrantView:
    """Give the user or agent `role` on the project, replacing the role they had. `actor` is
    who does it, for the audit log (setting the role they already have records nothing).

    422 `invalid_principal` unless the user is a member of the project's organization or the
    agent belongs to it; 409 `last_project_admin` when a downgrade would leave the project
    without anyone to administer it.
    """
    user, agent = await find_grantable_principal(
        session, project.organization_id, kind, principal_id
    )
    principal_column = ProjectGrant.user_id if user is not None else ProjectGrant.agent_id

    existing = select(ProjectGrant).where(
        ProjectGrant.project_id == project.id, principal_column == principal_id
    )
    grant = await session.scalar(existing)
    old_role: ProjectRole | None = None if grant is None else grant.role
    if grant is None:
        try:
            async with session.begin_nested():
                grant = ProjectGrant(
                    project_id=project.id,
                    principal_kind=kind,
                    user_id=principal_id if user is not None else None,
                    agent_id=principal_id if agent is not None else None,
                    role=role,
                )
                session.add(grant)
                await session.flush()
        except IntegrityError:
            # Someone granted the same principal at the same moment: change that grant instead.
            grant = (await session.scalars(existing)).one()
            old_role = grant.role
    if grant.role is not role:
        if _is_user_admin_grant(grant):
            await _ensure_stays_administrable(session, project, grant)
        grant.role = role
        await session.flush()
    # updated_at is set by the database.
    await session.refresh(grant)
    if old_role is not role:
        await record_event(
            session,
            actor,
            AuditAction.PROJECT_GRANT_SET,
            target_kind="project_grant",
            target_id=grant.id,
            project_id=project.id,
            details={
                "principal": grantee(kind, user, agent),
                "role": {"old": None if old_role is None else old_role.value, "new": role.value},
            },
        )
    return _view(grant, user, agent)


async def revoke_project_grant(
    session: AsyncSession, actor: Principal, project: Project, grant_id: uuid.UUID
) -> None:
    """Delete a grant (or a pending grant of an invitation) of this project, on behalf of
    `actor`. 404 for an unknown id or a grant of another project."""
    row = (
        await session.execute(
            select(ProjectGrant, User, Agent)
            .outerjoin(User, User.id == ProjectGrant.user_id)
            .outerjoin(Agent, Agent.id == ProjectGrant.agent_id)
            .where(ProjectGrant.id == grant_id, ProjectGrant.project_id == project.id)
        )
    ).one_or_none()
    if row is None:
        if await revoke_pending_project_grant(session, actor, project, grant_id):
            return
        raise NotFoundError("Grant not found")
    grant, user, agent = row
    if _is_user_admin_grant(grant):
        await _ensure_stays_administrable(session, project, grant)
    details = {"principal": grantee(grant.principal_kind, user, agent), "role": grant.role.value}
    await session.delete(grant)
    await session.flush()
    await record_event(
        session,
        actor,
        AuditAction.PROJECT_GRANT_REVOKED,
        target_kind="project_grant",
        target_id=grant_id,
        project_id=project.id,
        details=details,
    )
