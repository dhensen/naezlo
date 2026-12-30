"""Lists: created and listed in a project, then addressed by their own id.

Access follows the caller's role on the list and the list mode (`list_access` in
`naezlo.permissions`): reading needs viewer, changing editor (admin when the list is
AI-only), deleting admin. Creating needs editor on the project; the index of a project gives
the lists the caller can see. Anyone who can read a list chooses how its page is shown to
them (`PUT /api/lists/{id}/display`); `ListOut.display` is the caller's own choice. Its
editors set its background; where allowed, each person chooses their own
(`PUT /api/lists/{id}/my-background`, see `naezlo.services.backgrounds`).
"""

import uuid
from dataclasses import replace
from datetime import datetime
from itertools import groupby

from fastapi import APIRouter
from pydantic import BaseModel, field_validator
from sqlalchemy.ext.asyncio import AsyncSession

from naezlo.api.backgrounds import MyBackgroundIn
from naezlo.api.deps import (
    ListAdminContextDep,
    ListContextDep,
    ListEditorContextDep,
    OrgContextDep,
    ProjectEditorContextDep,
    ProjectListsContextDep,
)
from naezlo.db import SessionDep
from naezlo.errors import NotFoundError
from naezlo.models import ListDisplay, ListMode, NewItemsAt, Project, ProjectRole, TodoList, User
from naezlo.permissions import ListAccess, ListAction, list_access, list_accesses
from naezlo.principals import Principal
from naezlo.services.backgrounds import (
    Background,
    BackgroundView,
    background_of,
    choose_list_background,
    forget_list_background,
    list_background_views,
)
from naezlo.services.items import count_items
from naezlo.services.list_displays import list_display, list_displays, set_list_display
from naezlo.services.lists import (
    ListDescription,
    ListName,
    create_list,
    delete_list,
    list_accessible_lists,
    list_deletion,
    update_list,
)
from naezlo.services.pending_grants import GranteeKind

org_router = APIRouter(prefix="/orgs/{org_id}/lists", tags=["lists"])
project_router = APIRouter(prefix="/projects/{project_id}/lists", tags=["lists"])
router = APIRouter(prefix="/lists/{list_id}", tags=["lists"])


class ListIn(BaseModel):
    name: ListName
    description: ListDescription | None = None
    # Left out or null: mixed when the organization has an agent, otherwise human_only.
    mode: ListMode | None = None
    # Only the assignee of an item can complete it.
    assignment_required: bool = False
    # Where a new item goes: after the last one or before the first one.
    new_items_at: NewItemsAt = NewItemsAt.BOTTOM


class ListPatch(BaseModel):
    """Only the fields that are sent change. `description: null` removes the description."""

    name: ListName | None = None
    description: ListDescription | None = None
    mode: ListMode | None = None
    assignment_required: bool | None = None
    new_items_at: NewItemsAt | None = None
    # The list's own background, over the project's; null: the same as the project.
    background: Background | None = None
    # With its own background: whether each person may choose their own for the list's page.
    allow_personal_background: bool | None = None

    @field_validator(
        "name", "mode", "assignment_required", "new_items_at", "allow_personal_background"
    )
    @classmethod
    def _is_not_null(cls, value: object) -> object:
        # Runs only when the field is sent: leaving it out is fine, null is not a value.
        if value is None:
            raise ValueError("cannot be null")
        return value


class ListOut(BaseModel):
    id: uuid.UUID
    project_id: uuid.UUID
    # For a caller who can open the list but not its project.
    project_name: str
    # The list's page lives under its organization's address.
    organization_id: uuid.UUID
    name: str
    description: str | None
    mode: ListMode
    # Only the assignee of an item can complete it.
    assignment_required: bool
    # Where a new item goes, also one an agent adds: after the last one or before the first.
    new_items_at: NewItemsAt
    # How the list's page shows the items to the caller (their own choice, see ListDisplayIn):
    # as usual, for easy reading, or one at a time.
    display: ListDisplay
    position: int
    # Items that are not done yet.
    open_item_count: int
    # The caller's effective role on the list, and what they may do with it (the role and
    # the list mode together): what the UI may offer.
    role: ProjectRole
    actions: list[ListAction]
    # The list's own background (null: it follows its project) and, with one, whether each
    # person may choose their own.
    background: Background | None
    allow_personal_background: bool
    # What the caller sees behind the list's page: their own choice where allowed, else the
    # list's background, else the project's (see `naezlo.services.backgrounds`).
    effective_background: Background | None
    # Whether the caller may choose their own background for the list, and whether they did.
    personal_background_allowed: bool
    has_personal_background: bool
    created_by: uuid.UUID | None
    created_at: datetime
    updated_at: datetime


class ListSummaryOut(BaseModel):
    """A list among all those of the organization: what is needed to name it, to choose it and
    to know what the caller may do with it."""

    id: uuid.UUID
    name: str
    project_id: uuid.UUID
    project_name: str
    actions: list[ListAction]


class ListDisplayIn(BaseModel):
    """How the list's page is shown to the caller; nobody else sees a difference."""

    display: ListDisplay


class ListDisplayOut(BaseModel):
    display: ListDisplay


class ListAccessorOut(BaseModel):
    """Someone who can open the list (or, for an invitation, will when they join)."""

    kind: GranteeKind
    id: uuid.UUID
    # An invitation's name is its email address.
    name: str
    role: ProjectRole


class ListDeletionOut(BaseModel):
    """What deleting the list takes away, and who loses it."""

    open_item_count: int
    done_item_count: int
    comment_count: int
    # People, then agents, then invitations.
    access: list[ListAccessorOut]


def _list_out(
    todo_list: TodoList,
    project: Project,
    access: ListAccess,
    open_item_count: int,
    display: ListDisplay,
    background: BackgroundView,
) -> ListOut:
    return ListOut(
        id=todo_list.id,
        project_id=todo_list.project_id,
        project_name=project.name,
        organization_id=project.organization_id,
        name=todo_list.name,
        description=todo_list.description,
        mode=todo_list.mode,
        assignment_required=todo_list.assignment_required,
        new_items_at=todo_list.new_items_at,
        display=display,
        position=todo_list.position,
        open_item_count=open_item_count,
        role=access.role,
        actions=access.actions,
        background=background_of(todo_list),
        allow_personal_background=todo_list.allow_personal_background,
        effective_background=background.effective,
        personal_background_allowed=background.personal_allowed,
        has_personal_background=background.has_personal,
        created_by=todo_list.created_by,
        created_at=todo_list.created_at,
        updated_at=todo_list.updated_at,
    )


async def _one_out(
    session: AsyncSession,
    user: User,
    todo_list: TodoList,
    project: Project,
    access: ListAccess,
) -> ListOut:
    views = await list_background_views(session, user.id, project, [todo_list])
    return _list_out(
        todo_list,
        project,
        access,
        (await count_items(session, [todo_list.id]))[todo_list.id].open,
        await list_display(session, user.id, todo_list.id),
        views[todo_list.id],
    )


@org_router.get("")
async def list_organization_lists_route(
    org: OrgContextDep, session: SessionDep
) -> list[ListSummaryOut]:
    """Every list of the organization that the caller can see, by project (oldest first) and
    then in the project's order. Also a list of a project they have no role on."""
    summaries: list[ListSummaryOut] = []
    found = await list_accessible_lists(session, org.principal)
    for _, group in groupby(found, key=lambda pair: pair[1].id):
        pairs = list(group)
        project = pairs[0][1]
        todo_lists = [todo_list for todo_list, _ in pairs]
        accesses = await list_accesses(session, org.principal, project, todo_lists)
        summaries += [
            ListSummaryOut(
                id=todo_list.id,
                name=todo_list.name,
                project_id=project.id,
                project_name=project.name,
                actions=accesses[todo_list.id].actions,
            )
            for todo_list in todo_lists
            if todo_list.id in accesses
        ]
    return summaries


@project_router.get("")
async def list_lists_route(ctx: ProjectListsContextDep, session: SessionDep) -> list[ListOut]:
    principal = Principal.for_user(ctx.user, ctx.project.organization_id)
    accesses = await list_accesses(session, principal, ctx.project, ctx.todo_lists)
    list_ids = [todo_list.id for todo_list in ctx.todo_lists]
    counts = await count_items(session, list_ids)
    displays = await list_displays(session, ctx.user.id, list_ids)
    backgrounds = await list_background_views(session, ctx.user.id, ctx.project, ctx.todo_lists)
    return [
        _list_out(
            todo_list,
            ctx.project,
            accesses[todo_list.id],
            counts[todo_list.id].open,
            displays[todo_list.id],
            backgrounds[todo_list.id],
        )
        for todo_list in ctx.todo_lists
        if todo_list.id in accesses
    ]


@project_router.post("", status_code=201)
async def create_list_route(
    body: ListIn, ctx: ProjectEditorContextDep, session: SessionDep
) -> ListOut:
    todo_list = await create_list(
        session,
        ctx.principal,
        ctx.project,
        body.name,
        body.description,
        body.mode,
        body.assignment_required,
        body.new_items_at,
    )
    access = await list_access(session, ctx.principal, todo_list, ctx.project)
    if access is None:
        # Cannot happen for a user who may create lists here; never answer without a role.
        raise NotFoundError("List not found")
    return await _one_out(session, ctx.user, todo_list, ctx.project, access)


@router.get("")
async def get_list_route(ctx: ListContextDep, session: SessionDep) -> ListOut:
    return await _one_out(session, ctx.user, ctx.todo_list, ctx.project, ctx.access)


@router.patch("")
async def update_list_route(
    body: ListPatch, ctx: ListEditorContextDep, session: SessionDep
) -> ListOut:
    todo_list = await update_list(
        session,
        ctx.principal,
        ctx.todo_list,
        name=body.name,
        description=body.description,
        set_description="description" in body.model_fields_set,
        mode=body.mode,
        assignment_required=body.assignment_required,
        new_items_at=body.new_items_at,
        background=body.background,
        set_background="background" in body.model_fields_set,
        allow_personal_background=body.allow_personal_background,
        organization_id=ctx.project.organization_id,
    )
    # A new mode changes what the caller may do from here on.
    access = replace(ctx.access, mode=todo_list.mode)
    return await _one_out(session, ctx.user, todo_list, ctx.project, access)


@router.put("/my-background")
async def choose_my_list_background_route(
    body: MyBackgroundIn, ctx: ListContextDep, session: SessionDep
) -> ListOut:
    """Choose your own background for the list's page, where the list (or its project, when
    the list has no background of its own) allows that (403 `personal_background_not_allowed`
    otherwise). Nobody else sees it; reading the list is enough."""
    await choose_list_background(session, ctx.user.id, ctx.todo_list, ctx.project, body.background)
    return await _one_out(session, ctx.user, ctx.todo_list, ctx.project, ctx.access)


@router.delete("/my-background")
async def forget_my_list_background_route(ctx: ListContextDep, session: SessionDep) -> ListOut:
    """Go back to the background the list (or its project) has for everyone."""
    await forget_list_background(session, ctx.user.id, ctx.todo_list)
    return await _one_out(session, ctx.user, ctx.todo_list, ctx.project, ctx.access)


@router.put("/display")
async def set_list_display_route(
    body: ListDisplayIn, ctx: ListContextDep, session: SessionDep
) -> ListDisplayOut:
    """Choose how the list's page is shown to you. Reading the list is enough."""
    await set_list_display(session, ctx.user.id, ctx.todo_list.id, body.display)
    return ListDisplayOut(display=body.display)


@router.get("/deletion")
async def list_deletion_route(ctx: ListAdminContextDep, session: SessionDep) -> ListDeletionOut:
    """What deleting the list would take away. It deletes nothing: `DELETE` does."""
    deletion = await list_deletion(session, ctx.todo_list, ctx.project)
    return ListDeletionOut(
        open_item_count=deletion.items.open,
        done_item_count=deletion.items.done,
        comment_count=deletion.comment_count,
        access=[
            ListAccessorOut(kind=member.kind, id=member.id, name=member.name, role=member.role)
            for member in deletion.access
        ],
    )


@router.delete("", status_code=204)
async def delete_list_route(ctx: ListAdminContextDep, session: SessionDep) -> None:
    await delete_list(session, ctx.principal, ctx.todo_list)
