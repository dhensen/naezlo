"""List grants: give users and agents of the organization their own role on one list.

The callers check that the acting principal is admin on the list (`ListAdminContextDep`).
A list grant replaces the principal's project role on that list (`naezlo.permissions`).
Pending grants of invitations (`services/pending_grants.py`) are listed and revoked here too.
"""

import uuid
from dataclasses import dataclass

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from naezlo.errors import NotFoundError
from naezlo.models import (
    Agent,
    AuditAction,
    Invitation,
    ListGrant,
    ListRole,
    PendingListGrant,
    PrincipalKind,
    Project,
    TodoList,
    User,
)
from naezlo.principals import Principal
from naezlo.services.audit import record_event
from naezlo.services.pending_grants import (
    GranteeKind,
    pending_list_grants,
    revoke_pending_list_grant,
)
from naezlo.services.project_grants import find_grantable_principal, grantee


@dataclass(frozen=True)
class ListGrantView:
    """A list grant, or a pending one of an invitation, with the display data of its grantee."""

    grant: ListGrant | PendingListGrant
    kind: GranteeKind
    # The user's, the agent's or the invitation's id.
    principal_id: uuid.UUID
    # An invitation's name is its email address.
    name: str
    # Users and invitations; an agent has no email address.
    email: str | None


def _view(grant: ListGrant, user: User | None, agent: Agent | None) -> ListGrantView:
    kind = GranteeKind(grant.principal_kind.value)
    if user is not None:
        return ListGrantView(grant, kind, principal_id=user.id, name=user.name, email=user.email)
    # The check constraint on list_grants guarantees one of the two.
    assert agent is not None
    return ListGrantView(grant, kind, principal_id=agent.id, name=agent.name, email=None)


def pending_list_view(grant: PendingListGrant, invitation: Invitation) -> ListGrantView:
    return ListGrantView(
        grant,
        GranteeKind.INVITATION,
        principal_id=invitation.id,
        name=invitation.email,
        email=invitation.email,
    )


async def list_list_grants(session: AsyncSession, todo_list: TodoList) -> list[ListGrantView]:
    """The grants on the list itself (not the inherited project roles), pending ones of
    invitations included, oldest first."""
    rows = await session.execute(
        select(ListGrant, User, Agent)
        .outerjoin(User, User.id == ListGrant.user_id)
        .outerjoin(Agent, Agent.id == ListGrant.agent_id)
        .where(ListGrant.list_id == todo_list.id)
    )
    views = [_view(grant, user, agent) for grant, user, agent in rows]
    pending = await pending_list_grants(session, todo_list)
    views += [pending_list_view(grant, invitation) for grant, invitation in pending]
    # Ids are UUIDv7: in the order they were made, across both tables.
    return sorted(views, key=lambda view: view.grant.id)


async def set_list_grant(
    session: AsyncSession,
    actor: Principal,
    todo_list: TodoList,
    project: Project,
    kind: PrincipalKind,
    principal_id: uuid.UUID,
    role: ListRole,
) -> ListGrantView:
    """Give the user or agent `role` on the list, replacing the list grant they had.

    `project` is the list's project; `actor` is who does it, for the audit log (setting the
    role they already have records nothing). 422 `invalid_principal` unless the user is a member of
    its organization or the agent belongs to it.
    """
    if todo_list.project_id != project.id:
        raise ValueError("project is not the list's project")
    user, agent = await find_grantable_principal(
        session, project.organization_id, kind, principal_id
    )
    principal_column = ListGrant.user_id if user is not None else ListGrant.agent_id
    existing = select(ListGrant).where(
        ListGrant.list_id == todo_list.id, principal_column == principal_id
    )
    grant = await session.scalar(existing)
    old_role: ListRole | None = None if grant is None else grant.role
    if grant is None:
        try:
            async with session.begin_nested():
                grant = ListGrant(
                    list_id=todo_list.id,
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
        grant.role = role
        await session.flush()
    # updated_at is set by the database.
    await session.refresh(grant)
    if old_role is not role:
        await record_event(
            session,
            actor,
            AuditAction.LIST_GRANT_SET,
            target_kind="list_grant",
            target_id=grant.id,
            project_id=project.id,
            list_id=todo_list.id,
            details={
                "principal": grantee(kind, user, agent),
                "role": {"old": None if old_role is None else old_role.value, "new": role.value},
            },
        )
    return _view(grant, user, agent)


async def revoke_list_grant(
    session: AsyncSession, actor: Principal, todo_list: TodoList, grant_id: uuid.UUID
) -> None:
    """Delete a grant (or a pending grant of an invitation) of this list, on behalf of `actor`.
    404 for an unknown id or a grant of another list.

    The principal falls back to their role on the project, if they have one.
    """
    row = (
        await session.execute(
            select(ListGrant, User, Agent)
            .outerjoin(User, User.id == ListGrant.user_id)
            .outerjoin(Agent, Agent.id == ListGrant.agent_id)
            .where(ListGrant.id == grant_id, ListGrant.list_id == todo_list.id)
        )
    ).one_or_none()
    if row is None:
        if await revoke_pending_list_grant(session, actor, todo_list, grant_id):
            return
        raise NotFoundError("Grant not found")
    grant, user, agent = row
    details = {"principal": grantee(grant.principal_kind, user, agent), "role": grant.role.value}
    await session.delete(grant)
    await session.flush()
    await record_event(
        session,
        actor,
        AuditAction.LIST_GRANT_REVOKED,
        target_kind="list_grant",
        target_id=grant_id,
        project_id=todo_list.project_id,
        list_id=todo_list.id,
        details=details,
    )
