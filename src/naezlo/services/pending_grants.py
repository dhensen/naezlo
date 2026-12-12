"""Pending grants: share a project or a list with someone who is invited but not a member yet.

A pending grant waits on an `Invitation` of the organization. The grant services list them with
the normal grants (as grantee kind `invitation`); `accept_pending_grants` turns them into normal
grants when the invitation is accepted at sign-in, and `drop_pending_grants` records that they
are gone when the invitation is revoked (the database deletes them with it).

The callers check that the acting principal may manage the grants of the project or list.
"""

import enum
import uuid
from typing import Any

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from naezlo.errors import AppError
from naezlo.models import (
    AuditAction,
    Invitation,
    ListGrant,
    ListRole,
    PendingListGrant,
    PendingProjectGrant,
    PrincipalKind,
    Project,
    ProjectGrant,
    ProjectRole,
    TodoList,
    User,
)
from naezlo.principals import Principal
from naezlo.services.audit import record_event


class GranteeKind(enum.StrEnum):
    """Who a grant is for: a user or an agent (a `PrincipalKind`), or an invitation, whose grant
    waits until the invited person signs in."""

    USER = "user"
    AGENT = "agent"
    INVITATION = "invitation"


def invitee(invitation: Invitation) -> dict[str, str]:
    """An invitation as the audit log keeps a grantee: its email is its name."""
    return {
        "kind": GranteeKind.INVITATION.value,
        "id": str(invitation.id),
        "name": invitation.email,
    }


async def find_invitation(
    session: AsyncSession, organization_id: uuid.UUID, invitation_id: uuid.UUID
) -> Invitation:
    """The pending invitation a grant in the organization can name; 422 `invalid_principal`
    for anything else (like an unknown user or agent)."""
    invitation = await session.scalar(
        select(Invitation).where(
            Invitation.id == invitation_id, Invitation.organization_id == organization_id
        )
    )
    if invitation is None:
        raise AppError(
            422,
            "invalid_principal",
            "The invitation is not a pending invitation of the project's organization",
        )
    return invitation


def _role_change(old: enum.StrEnum | None, new: enum.StrEnum) -> dict[str, str | None]:
    return {"old": None if old is None else old.value, "new": new.value}


async def pending_project_grants(
    session: AsyncSession, project: Project
) -> list[tuple[PendingProjectGrant, Invitation]]:
    """The pending grants on the project with their invitations, oldest first."""
    rows = await session.execute(
        select(PendingProjectGrant, Invitation)
        .join(Invitation, Invitation.id == PendingProjectGrant.invitation_id)
        .where(PendingProjectGrant.project_id == project.id)
        .order_by(PendingProjectGrant.id)
    )
    return [(grant, invitation) for grant, invitation in rows]


async def set_pending_project_grant(
    session: AsyncSession,
    actor: Principal,
    project: Project,
    invitation_id: uuid.UUID,
    role: ProjectRole,
) -> tuple[PendingProjectGrant, Invitation]:
    """Give the invited person `role` on the project once they sign in, replacing the pending
    role they had. 422 `invalid_principal` unless it is a pending invitation of the project's
    organization. Setting the role it already has records nothing."""
    invitation = await find_invitation(session, project.organization_id, invitation_id)
    existing = select(PendingProjectGrant).where(
        PendingProjectGrant.project_id == project.id,
        PendingProjectGrant.invitation_id == invitation.id,
    )
    grant = await session.scalar(existing)
    old_role = None if grant is None else grant.role
    if grant is None:
        try:
            async with session.begin_nested():
                grant = PendingProjectGrant(
                    project_id=project.id, invitation_id=invitation.id, role=role
                )
                session.add(grant)
                await session.flush()
        except IntegrityError:
            # Someone granted the same invitation at the same moment: change that grant instead.
            grant = (await session.scalars(existing)).one()
            old_role = grant.role
    if grant.role is not role:
        grant.role = role
        await session.flush()
    await session.refresh(grant)
    if old_role is not role:
        await record_event(
            session,
            actor,
            AuditAction.PROJECT_GRANT_SET,
            target_kind="project_grant",
            target_id=grant.id,
            project_id=project.id,
            details={"principal": invitee(invitation), "role": _role_change(old_role, role)},
        )
    return grant, invitation


async def revoke_pending_project_grant(
    session: AsyncSession, actor: Principal, project: Project, grant_id: uuid.UUID
) -> bool:
    """Delete a pending grant of this project; False when the project has no such grant."""
    row = (
        await session.execute(
            select(PendingProjectGrant, Invitation)
            .join(Invitation, Invitation.id == PendingProjectGrant.invitation_id)
            .where(PendingProjectGrant.id == grant_id, PendingProjectGrant.project_id == project.id)
        )
    ).one_or_none()
    if row is None:
        return False
    grant, invitation = row
    details = {"principal": invitee(invitation), "role": grant.role.value}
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
    return True


async def pending_list_grants(
    session: AsyncSession, todo_list: TodoList
) -> list[tuple[PendingListGrant, Invitation]]:
    """The pending grants on the list with their invitations, oldest first."""
    rows = await session.execute(
        select(PendingListGrant, Invitation)
        .join(Invitation, Invitation.id == PendingListGrant.invitation_id)
        .where(PendingListGrant.list_id == todo_list.id)
        .order_by(PendingListGrant.id)
    )
    return [(grant, invitation) for grant, invitation in rows]


async def set_pending_list_grant(
    session: AsyncSession,
    actor: Principal,
    todo_list: TodoList,
    project: Project,
    invitation_id: uuid.UUID,
    role: ListRole,
) -> tuple[PendingListGrant, Invitation]:
    """Give the invited person `role` on the list once they sign in (`none` hides it), replacing
    the pending role they had. `project` is the list's project. 422 `invalid_principal` unless
    it is a pending invitation of the project's organization."""
    if todo_list.project_id != project.id:
        raise ValueError("project is not the list's project")
    invitation = await find_invitation(session, project.organization_id, invitation_id)
    existing = select(PendingListGrant).where(
        PendingListGrant.list_id == todo_list.id, PendingListGrant.invitation_id == invitation.id
    )
    grant = await session.scalar(existing)
    old_role = None if grant is None else grant.role
    if grant is None:
        try:
            async with session.begin_nested():
                grant = PendingListGrant(
                    list_id=todo_list.id, invitation_id=invitation.id, role=role
                )
                session.add(grant)
                await session.flush()
        except IntegrityError:
            grant = (await session.scalars(existing)).one()
            old_role = grant.role
    if grant.role is not role:
        grant.role = role
        await session.flush()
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
            details={"principal": invitee(invitation), "role": _role_change(old_role, role)},
        )
    return grant, invitation


async def revoke_pending_list_grant(
    session: AsyncSession, actor: Principal, todo_list: TodoList, grant_id: uuid.UUID
) -> bool:
    """Delete a pending grant of this list; False when the list has no such grant."""
    row = (
        await session.execute(
            select(PendingListGrant, Invitation)
            .join(Invitation, Invitation.id == PendingListGrant.invitation_id)
            .where(PendingListGrant.id == grant_id, PendingListGrant.list_id == todo_list.id)
        )
    ).one_or_none()
    if row is None:
        return False
    grant, invitation = row
    details = {"principal": invitee(invitation), "role": grant.role.value}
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
    return True


async def _pending_of(
    session: AsyncSession, invitation: Invitation
) -> tuple[list[PendingProjectGrant], list[tuple[PendingListGrant, uuid.UUID]]]:
    """The pending grants of an invitation: on projects, and on lists with their project id."""
    project_grants = (
        await session.scalars(
            select(PendingProjectGrant)
            .where(PendingProjectGrant.invitation_id == invitation.id)
            .order_by(PendingProjectGrant.id)
        )
    ).all()
    list_rows = await session.execute(
        select(PendingListGrant, TodoList.project_id)
        .join(TodoList, TodoList.id == PendingListGrant.list_id)
        .where(PendingListGrant.invitation_id == invitation.id)
        .order_by(PendingListGrant.id)
    )
    return list(project_grants), [(grant, project_id) for grant, project_id in list_rows]


async def accept_pending_grants(session: AsyncSession, invitation: Invitation, user: User) -> None:
    """Turn the pending grants of an invitation into grants of `user`, who accepts it now.

    Call it before the invitation is deleted (that deletes the pending grants). Each new grant
    is recorded as `*_grant.accepted` by the user. A grant the user has already (on the same
    project or list) stays as it is.
    """
    project_grants, list_grants = await _pending_of(session, invitation)
    if not project_grants and not list_grants:
        return
    actor = Principal.for_user(user, invitation.organization_id)
    principal = {"kind": PrincipalKind.USER.value, "id": str(user.id), "name": user.name}
    via = {"id": str(invitation.id), "email": invitation.email}

    async def record(
        action: AuditAction,
        grant: ProjectGrant | ListGrant,
        project_id: uuid.UUID,
        list_id: uuid.UUID | None,
    ) -> None:
        details: dict[str, Any] = {
            "principal": principal,
            "role": _role_change(None, grant.role),
            "invitation": via,
        }
        await record_event(
            session,
            actor,
            action,
            target_kind="project_grant" if list_id is None else "list_grant",
            target_id=grant.id,
            project_id=project_id,
            list_id=list_id,
            details=details,
        )

    for pending in project_grants:
        has_grant = await session.scalar(
            select(ProjectGrant.id).where(
                ProjectGrant.project_id == pending.project_id, ProjectGrant.user_id == user.id
            )
        )
        if has_grant is not None:
            continue
        grant = ProjectGrant(
            project_id=pending.project_id,
            principal_kind=PrincipalKind.USER,
            user_id=user.id,
            role=pending.role,
        )
        session.add(grant)
        await session.flush()
        await record(AuditAction.PROJECT_GRANT_ACCEPTED, grant, pending.project_id, None)

    for pending, project_id in list_grants:
        has_grant = await session.scalar(
            select(ListGrant.id).where(
                ListGrant.list_id == pending.list_id, ListGrant.user_id == user.id
            )
        )
        if has_grant is not None:
            continue
        grant = ListGrant(
            list_id=pending.list_id,
            principal_kind=PrincipalKind.USER,
            user_id=user.id,
            role=pending.role,
        )
        session.add(grant)
        await session.flush()
        await record(AuditAction.LIST_GRANT_ACCEPTED, grant, project_id, pending.list_id)


async def drop_pending_grants(
    session: AsyncSession, actor: Principal, invitation: Invitation
) -> None:
    """Delete the invitation with its pending grants, on behalf of `actor`, who revokes it.

    Every pending grant is recorded as `*_grant.revoked`, so a project's log does not show a
    role given to an invitation that never ends.
    """
    project_grants, list_grants = await _pending_of(session, invitation)
    who = invitee(invitation)
    await session.delete(invitation)
    await session.flush()
    for grant in project_grants:
        await record_event(
            session,
            actor,
            AuditAction.PROJECT_GRANT_REVOKED,
            target_kind="project_grant",
            target_id=grant.id,
            project_id=grant.project_id,
            details={"principal": who, "role": grant.role.value},
        )
    for grant, project_id in list_grants:
        await record_event(
            session,
            actor,
            AuditAction.LIST_GRANT_REVOKED,
            target_kind="list_grant",
            target_id=grant.id,
            project_id=project_id,
            list_id=grant.list_id,
            details={"principal": who, "role": grant.role.value},
        )
