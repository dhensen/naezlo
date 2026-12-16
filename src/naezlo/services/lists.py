"""Lists: create, list, change and delete the todo lists of a project.

The callers check what the acting principal may do (`effective_project_role` / `list_access`
in `naezlo.permissions`).
"""

import uuid
from dataclasses import dataclass
from typing import Annotated

from pydantic import StringConstraints
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from naezlo.models import (
    Agent,
    AuditAction,
    ListMode,
    NewItemsAt,
    PrincipalKind,
    Project,
    ProjectRole,
    TodoList,
)
from naezlo.permissions import accessible_lists, list_principals, visible_lists
from naezlo.principals import Principal
from naezlo.services.audit import changes, record_event
from naezlo.services.backgrounds import (
    Background,
    background_of,
    describe,
    put_background,
    require_usable,
)
from naezlo.services.comments import count_list_comments
from naezlo.services.items import ItemCounts, count_items
from naezlo.services.pending_grants import (
    GranteeKind,
    pending_list_grants,
    pending_project_grants,
)

# The accepted name and description of a list (the API and the MCP tools); todo_lists.name
# holds 200 characters.
ListName = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)]
ListDescription = Annotated[str, StringConstraints(strip_whitespace=True, max_length=2000)]


def _clean_description(description: str | None) -> str | None:
    """Trimmed; an empty description is stored as no description."""
    if description is None:
        return None
    return description.strip() or None


async def default_list_mode(session: AsyncSession, organization_id: uuid.UUID) -> ListMode:
    """The mode of a new list when none is chosen: mixed once the organization has an agent,
    human-only before that."""
    agent = await session.scalar(
        select(Agent.id).where(Agent.organization_id == organization_id).limit(1)
    )
    return ListMode.HUMAN_ONLY if agent is None else ListMode.MIXED


async def list_lists(
    session: AsyncSession, principal: Principal, project: Project
) -> list[TodoList]:
    """The lists of the project that the principal can see, in their order (position, then
    age). Empty when they can see none; that includes a principal without any access."""
    todo_lists = await session.scalars(
        visible_lists(principal, project).order_by(TodoList.position, TodoList.id)
    )
    return list(todo_lists)


async def list_accessible_lists(
    session: AsyncSession, principal: Principal, project: Project | None = None
) -> list[tuple[TodoList, Project]]:
    """The lists the principal can see with their project: in all projects of the
    principal's organization, or in `project` only. Ordered by project (oldest first), then
    as within a project (position, then age)."""
    query = (
        accessible_lists(principal)
        .join(Project, Project.id == TodoList.project_id)
        .add_columns(Project)
        .order_by(Project.id, TodoList.position, TodoList.id)
    )
    if project is not None:
        query = query.where(TodoList.project_id == project.id)
    return [(todo_list, its_project) for todo_list, its_project in await session.execute(query)]


async def create_list(
    session: AsyncSession,
    principal: Principal,
    project: Project,
    name: str,
    description: str | None,
    mode: ListMode | None = None,
    assignment_required: bool = False,
    new_items_at: NewItemsAt = NewItemsAt.BOTTOM,
) -> TodoList:
    """Add a list at the end of the project. Without a `mode` it gets `default_list_mode`."""
    # Two lists created at the same moment must not get the same position.
    await session.execute(select(Project.id).where(Project.id == project.id).with_for_update())
    last = await session.scalar(
        select(func.max(TodoList.position)).where(TodoList.project_id == project.id)
    )
    todo_list = TodoList(
        project_id=project.id,
        name=name.strip(),
        description=_clean_description(description),
        mode=mode or await default_list_mode(session, project.organization_id),
        assignment_required=assignment_required,
        new_items_at=new_items_at,
        position=1 if last is None else last + 1,
        # created_by refers to a user; a list made by an agent has none.
        created_by=principal.id if principal.kind is PrincipalKind.USER else None,
    )
    session.add(todo_list)
    await session.flush()
    await record_event(
        session,
        principal,
        AuditAction.LIST_CREATED,
        target_kind="list",
        target_id=todo_list.id,
        project_id=project.id,
        list_id=todo_list.id,
        details={"name": todo_list.name, "mode": todo_list.mode.value},
    )
    return todo_list


def _audited_fields(todo_list: TodoList) -> dict[str, object]:
    return {
        "name": todo_list.name,
        "description": todo_list.description,
        "mode": todo_list.mode,
        "assignment_required": todo_list.assignment_required,
        "new_items_at": todo_list.new_items_at,
        "background": describe(background_of(todo_list)),
        "allow_personal_background": todo_list.allow_personal_background,
    }


async def update_list(
    session: AsyncSession,
    principal: Principal,
    todo_list: TodoList,
    *,
    name: str | None = None,
    description: str | None = None,
    set_description: bool = False,
    mode: ListMode | None = None,
    assignment_required: bool | None = None,
    new_items_at: NewItemsAt | None = None,
    background: Background | None = None,
    set_background: bool = False,
    allow_personal_background: bool | None = None,
    organization_id: uuid.UUID | None = None,
) -> TodoList:
    """Change the name, the mode, whether assignment is required, where new items go and
    whether people may choose their own background (when given), the description (when
    `set_description`; None clears it) and the background (when `set_background`; None: the
    project's). An image must be one of `organization_id` (422 otherwise)."""
    old = _audited_fields(todo_list)
    if name is not None:
        todo_list.name = name.strip()
    if set_description:
        todo_list.description = _clean_description(description)
    if mode is not None:
        todo_list.mode = mode
    if assignment_required is not None:
        todo_list.assignment_required = assignment_required
    if new_items_at is not None:
        todo_list.new_items_at = new_items_at
    if set_background:
        if background is not None:
            assert organization_id is not None, "an image is checked against the organization"
            await require_usable(session, organization_id, background)
        put_background(todo_list, background)
    if allow_personal_background is not None:
        todo_list.allow_personal_background = allow_personal_background
    await session.flush()
    # updated_at is set by the database.
    await session.refresh(todo_list)
    # A mode change is in here too, with the old and the new mode.
    changed = changes(old, _audited_fields(todo_list))
    if changed:
        await record_event(
            session,
            principal,
            AuditAction.LIST_UPDATED,
            target_kind="list",
            target_id=todo_list.id,
            project_id=todo_list.project_id,
            list_id=todo_list.id,
            details={"name": todo_list.name, "changes": changed},
        )
    return todo_list


@dataclass(frozen=True)
class ListAudienceMember:
    """Someone who can open the list, or will once they accept their invitation."""

    kind: GranteeKind
    # The user's, the agent's or the invitation's id.
    id: uuid.UUID
    # An invitation's name is its email address.
    name: str
    role: ProjectRole


@dataclass(frozen=True)
class ListDeletion:
    """What deleting a list takes away, and from whom."""

    items: ItemCounts
    comment_count: int
    access: list[ListAudienceMember]


async def list_deletion(
    session: AsyncSession, todo_list: TodoList, project: Project
) -> ListDeletion:
    """What goes when the list is deleted, for the person who is about to do that.

    `access` holds the people, then the agents, then the pending invitations the list or its
    project is shared with; as for members, a grant on the list replaces the one on the project.
    """
    access = [
        ListAudienceMember(
            GranteeKind(principal.kind.value), principal.id, principal.name, granted.role
        )
        for principal, granted in await list_principals(session, todo_list, project)
    ]
    invited = {
        invitation.id: (invitation.email, grant.role)
        for grant, invitation in await pending_project_grants(session, project)
    } | {
        invitation.id: (invitation.email, grant.role.project_role)
        for grant, invitation in await pending_list_grants(session, todo_list)
    }
    access += [
        ListAudienceMember(GranteeKind.INVITATION, invitation_id, email, role)
        for invitation_id, (email, role) in sorted(invited.items(), key=lambda entry: entry[1][0])
        if role is not None
    ]
    return ListDeletion(
        items=(await count_items(session, [todo_list.id]))[todo_list.id],
        comment_count=await count_list_comments(session, todo_list),
        access=access,
    )


async def delete_list(session: AsyncSession, principal: Principal, todo_list: TodoList) -> None:
    """Delete the list with its items. One event is recorded, for the list."""
    list_id, project_id, name = todo_list.id, todo_list.project_id, todo_list.name
    await session.delete(todo_list)
    await session.flush()
    await record_event(
        session,
        principal,
        AuditAction.LIST_DELETED,
        target_kind="list",
        target_id=list_id,
        project_id=project_id,
        list_id=list_id,
        details={"name": name},
    )
