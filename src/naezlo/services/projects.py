"""Projects: create, list, change and delete the projects of an organization.

The callers check the acting principal's role on the project (`require_project_role`, see
`naezlo.permissions`) or that the user is a member of the organization (`OrgContextDep`).
"""

import uuid
from collections.abc import Collection

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from naezlo.models import (
    AuditAction,
    Item,
    ItemStatus,
    Project,
    ProjectGrant,
    ProjectRole,
    TodoList,
)
from naezlo.permissions import accessible_lists, reachable_projects, visible_projects
from naezlo.principals import Principal
from naezlo.services.audit import changes, record_event
from naezlo.services.backgrounds import (
    Background,
    background_of,
    describe,
    put_background,
    require_usable,
)


def _clean_description(description: str | None) -> str | None:
    """Trimmed; an empty description is stored as no description."""
    if description is None:
        return None
    return description.strip() or None


async def list_projects(session: AsyncSession, principal: Principal) -> list[Project]:
    """The projects of the principal's organization that the principal has a role on, oldest
    first."""
    projects = await session.scalars(visible_projects(principal).order_by(Project.id))
    return list(projects)


async def list_reachable_projects(session: AsyncSession, principal: Principal) -> list[Project]:
    """The projects the principal has a role on or can see a list in (`reachable_projects`),
    oldest first."""
    projects = await session.scalars(reachable_projects(principal).order_by(Project.id))
    return list(projects)


async def open_item_counts(
    session: AsyncSession, principal: Principal, project_ids: Collection[uuid.UUID]
) -> dict[uuid.UUID, int]:
    """The number of open items in each of the projects, counted over the lists of it that the
    principal can see (`accessible_lists`): what the sidebar shows next to a project. Zero for
    a project without open items."""
    counts = dict.fromkeys(project_ids, 0)
    if not counts:
        return counts
    visible_list_ids = accessible_lists(principal).with_only_columns(TodoList.id)
    rows = await session.execute(
        select(TodoList.project_id, func.count(Item.id))
        .join(Item, Item.list_id == TodoList.id)
        .where(
            TodoList.project_id.in_(counts),
            TodoList.id.in_(visible_list_ids),
            Item.status == ItemStatus.OPEN,
        )
        .group_by(TodoList.project_id)
    )
    for project_id, count in rows:
        counts[project_id] = count
    return counts


async def create_project(
    session: AsyncSession,
    principal: Principal,
    name: str,
    description: str | None,
) -> Project:
    """Add a project to the organization the principal acts in; the principal becomes its
    admin."""
    project = Project(
        organization_id=principal.organization_id,
        name=name.strip(),
        description=_clean_description(description),
        # created_by refers to a user; a project made by an agent has none.
        created_by=principal.id if principal.is_user else None,
    )
    session.add(project)
    await session.flush()
    # The creator administers the project, whatever their role in the organization.
    session.add(
        ProjectGrant(
            project_id=project.id,
            principal_kind=principal.kind,
            user_id=principal.id if principal.is_user else None,
            agent_id=principal.id if principal.is_agent else None,
            role=ProjectRole.ADMIN,
        )
    )
    await session.flush()
    await record_event(
        session,
        principal,
        AuditAction.PROJECT_CREATED,
        target_kind="project",
        target_id=project.id,
        project_id=project.id,
        details={"name": project.name},
    )
    return project


def _audited_fields(project: Project) -> dict[str, object]:
    return {
        "name": project.name,
        "description": project.description,
        "background": describe(background_of(project)),
        "allow_personal_background": project.allow_personal_background,
    }


async def update_project(
    session: AsyncSession,
    principal: Principal,
    project: Project,
    *,
    name: str | None = None,
    description: str | None = None,
    set_description: bool = False,
    background: Background | None = None,
    set_background: bool = False,
    allow_personal_background: bool | None = None,
) -> Project:
    """Change the name and whether people may choose their own background (when given), the
    description (when `set_description`; None clears it) and the background (when
    `set_background`; None removes it). 422 for an image of another organization."""
    old = _audited_fields(project)
    if name is not None:
        project.name = name.strip()
    if set_description:
        project.description = _clean_description(description)
    if set_background:
        await require_usable(session, project.organization_id, background)
        put_background(project, background)
    if allow_personal_background is not None:
        project.allow_personal_background = allow_personal_background
    await session.flush()
    # updated_at is set by the database.
    await session.refresh(project)
    changed = changes(old, _audited_fields(project))
    if changed:
        await record_event(
            session,
            principal,
            AuditAction.PROJECT_UPDATED,
            target_kind="project",
            target_id=project.id,
            project_id=project.id,
            details={"name": project.name, "changes": changed},
        )
    return project


async def delete_project(session: AsyncSession, principal: Principal, project: Project) -> None:
    """Delete the project with its lists and items. One event is recorded, for the project."""
    project_id, name = project.id, project.name
    await session.delete(project)
    await session.flush()
    await record_event(
        session,
        principal,
        AuditAction.PROJECT_DELETED,
        target_kind="project",
        target_id=project_id,
        project_id=project_id,
        details={"name": name},
    )
