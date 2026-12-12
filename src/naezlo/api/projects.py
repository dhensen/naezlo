"""Projects: created and listed in an organization, then addressed by their own id.

Every member of the organization can create a project and becomes its admin. After that the
project is visible only to principals with a role on it (see `naezlo.permissions`): reading
needs viewer, changing editor, deleting admin. Its editors also set its background; where they
allow it, each reader chooses their own (`PUT /api/projects/{id}/my-background`, see
`naezlo.services.backgrounds`).
"""

import uuid
from datetime import datetime
from typing import Annotated

from fastapi import APIRouter
from pydantic import BaseModel, StringConstraints, field_validator
from sqlalchemy.ext.asyncio import AsyncSession

from naezlo.api.backgrounds import MyBackgroundIn
from naezlo.api.deps import (
    OrgContextDep,
    ProjectAdminContextDep,
    ProjectContextDep,
    ProjectEditorContextDep,
)
from naezlo.db import SessionDep
from naezlo.models import ListMode, Project, ProjectRole, User
from naezlo.permissions import effective_project_roles
from naezlo.principals import Principal
from naezlo.services.backgrounds import (
    Background,
    BackgroundView,
    background_of,
    choose_project_background,
    forget_project_background,
    project_background_views,
)
from naezlo.services.lists import default_list_mode
from naezlo.services.projects import (
    create_project,
    delete_project,
    list_projects,
    open_item_counts,
    update_project,
)

org_router = APIRouter(prefix="/orgs/{org_id}/projects", tags=["projects"])
router = APIRouter(prefix="/projects/{project_id}", tags=["projects"])

# projects.name holds 200 characters.
ProjectName = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)]
ProjectDescription = Annotated[str, StringConstraints(strip_whitespace=True, max_length=2000)]


class ProjectIn(BaseModel):
    name: ProjectName
    description: ProjectDescription | None = None


class ProjectPatch(BaseModel):
    """Only the fields that are sent change. `description: null` removes the description."""

    name: ProjectName | None = None
    description: ProjectDescription | None = None
    # What everyone sees behind the project's page; null removes it.
    background: Background | None = None
    # Whether each person may choose their own background for the page.
    allow_personal_background: bool | None = None

    @field_validator("name", "allow_personal_background")
    @classmethod
    def _is_not_null(cls, value: object) -> object:
        # Runs only when the field is sent: leaving it out is fine, null is not a value.
        if value is None:
            raise ValueError("cannot be null")
        return value


class ProjectOut(BaseModel):
    id: uuid.UUID
    organization_id: uuid.UUID
    name: str
    description: str | None
    created_by: uuid.UUID | None
    created_at: datetime
    updated_at: datetime
    # The caller's effective role on the project: what the UI may offer.
    role: ProjectRole
    # The mode a new list gets when none is chosen (it follows the organization's agents):
    # what a "new list" form preselects.
    default_list_mode: ListMode
    # Open items in the lists of the project that the caller can see (the sidebar's number).
    open_item_count: int
    # The background everyone sees (set by the editors), and whether each person may choose
    # their own instead.
    background: Background | None
    allow_personal_background: bool
    # What the caller sees behind the page: their own choice where allowed, else `background`.
    effective_background: Background | None
    # Whether the caller may choose their own, and whether they did.
    personal_background_allowed: bool
    has_personal_background: bool


def _project_out(
    project: Project,
    role: ProjectRole,
    default_mode: ListMode,
    open_items: int,
    background: BackgroundView,
) -> ProjectOut:
    return ProjectOut(
        id=project.id,
        organization_id=project.organization_id,
        name=project.name,
        description=project.description,
        created_by=project.created_by,
        created_at=project.created_at,
        updated_at=project.updated_at,
        role=role,
        default_list_mode=default_mode,
        open_item_count=open_items,
        background=background_of(project),
        allow_personal_background=project.allow_personal_background,
        effective_background=background.effective,
        personal_background_allowed=background.personal_allowed,
        has_personal_background=background.has_personal,
    )


async def _one_out(
    session: AsyncSession, user: User, project: Project, role: ProjectRole
) -> ProjectOut:
    default_mode = await default_list_mode(session, project.organization_id)
    principal = Principal.for_user(user, project.organization_id)
    counts = await open_item_counts(session, principal, [project.id])
    views = await project_background_views(session, user.id, [project])
    return _project_out(project, role, default_mode, counts[project.id], views[project.id])


@org_router.get("")
async def list_projects_route(org: OrgContextDep, session: SessionDep) -> list[ProjectOut]:
    projects = await list_projects(session, org.principal)
    roles = await effective_project_roles(session, org.principal, projects)
    default_mode = await default_list_mode(session, org.organization.id)
    counts = await open_item_counts(session, org.principal, [project.id for project in projects])
    views = await project_background_views(session, org.user.id, projects)
    return [
        _project_out(
            project, roles[project.id], default_mode, counts[project.id], views[project.id]
        )
        for project in projects
        if project.id in roles
    ]


@org_router.post("", status_code=201)
async def create_project_route(
    body: ProjectIn, org: OrgContextDep, session: SessionDep
) -> ProjectOut:
    project = await create_project(session, org.principal, body.name, body.description)
    # The creator is the project's admin (their grant, or their role in the organization).
    roles = await effective_project_roles(session, org.principal, [project])
    return await _one_out(session, org.user, project, roles[project.id])


@router.get("")
async def get_project_route(ctx: ProjectContextDep, session: SessionDep) -> ProjectOut:
    return await _one_out(session, ctx.user, ctx.project, ctx.role)


@router.patch("")
async def update_project_route(
    body: ProjectPatch, ctx: ProjectEditorContextDep, session: SessionDep
) -> ProjectOut:
    project = await update_project(
        session,
        ctx.principal,
        ctx.project,
        name=body.name,
        description=body.description,
        set_description="description" in body.model_fields_set,
        background=body.background,
        set_background="background" in body.model_fields_set,
        allow_personal_background=body.allow_personal_background,
    )
    return await _one_out(session, ctx.user, project, ctx.role)


@router.put("/my-background")
async def choose_my_project_background_route(
    body: MyBackgroundIn, ctx: ProjectContextDep, session: SessionDep
) -> ProjectOut:
    """Choose your own background for the project's page, where its editors allow that
    (403 `personal_background_not_allowed` otherwise). Nobody else sees it."""
    await choose_project_background(session, ctx.user.id, ctx.project, body.background)
    return await _one_out(session, ctx.user, ctx.project, ctx.role)


@router.delete("/my-background")
async def forget_my_project_background_route(
    ctx: ProjectContextDep, session: SessionDep
) -> ProjectOut:
    """Go back to the background the project's editors chose."""
    await forget_project_background(session, ctx.user.id, ctx.project)
    return await _one_out(session, ctx.user, ctx.project, ctx.role)


@router.delete("", status_code=204)
async def delete_project_route(ctx: ProjectAdminContextDep, session: SessionDep) -> None:
    await delete_project(session, ctx.principal, ctx.project)
