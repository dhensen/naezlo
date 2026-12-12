"""Lists: created and listed in a project, then addressed by their own id.

Access follows the caller's role on the list and the list mode (`list_access` in
`naezlo.permissions`): reading needs viewer, changing editor (admin when the list is
AI-only), deleting admin. Creating needs editor on the project; the index of a project gives
the lists the caller can see. Anyone who can read a list chooses how its page is shown to
them (`PUT /api/lists/{id}/display`); `ListOut.display` is the caller's own choice.
"""

import uuid
from dataclasses import replace
from datetime import datetime
from typing import Annotated

from fastapi import APIRouter
from pydantic import BaseModel, StringConstraints, field_validator
from sqlalchemy.ext.asyncio import AsyncSession

from naezlo.api.deps import (
    ListAdminContextDep,
    ListContextDep,
    ListEditorContextDep,
    ProjectEditorContextDep,
    ProjectListsContextDep,
)
from naezlo.db import SessionDep
from naezlo.errors import NotFoundError
from naezlo.models import ListDisplay, ListMode, NewItemsAt, Project, ProjectRole, TodoList
from naezlo.permissions import ListAccess, ListAction, list_access, list_accesses
from naezlo.principals import Principal
from naezlo.services.items import count_items
from naezlo.services.list_displays import list_display, list_displays, set_list_display
from naezlo.services.lists import create_list, delete_list, update_list

project_router = APIRouter(prefix="/projects/{project_id}/lists", tags=["lists"])
router = APIRouter(prefix="/lists/{list_id}", tags=["lists"])

# todo_lists.name holds 200 characters.
ListName = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)]
ListDescription = Annotated[str, StringConstraints(strip_whitespace=True, max_length=2000)]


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

    @field_validator("name", "mode", "assignment_required", "new_items_at")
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
    created_by: uuid.UUID | None
    created_at: datetime
    updated_at: datetime


class ListDisplayIn(BaseModel):
    """How the list's page is shown to the caller; nobody else sees a difference."""

    display: ListDisplay


class ListDisplayOut(BaseModel):
    display: ListDisplay


def _list_out(
    todo_list: TodoList,
    project: Project,
    access: ListAccess,
    open_item_count: int,
    display: ListDisplay,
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
        created_by=todo_list.created_by,
        created_at=todo_list.created_at,
        updated_at=todo_list.updated_at,
    )


async def _open_item_count(session: AsyncSession, todo_list: TodoList) -> int:
    return (await count_items(session, [todo_list.id]))[todo_list.id].open


@project_router.get("")
async def list_lists_route(ctx: ProjectListsContextDep, session: SessionDep) -> list[ListOut]:
    principal = Principal.for_user(ctx.user, ctx.project.organization_id)
    accesses = await list_accesses(session, principal, ctx.project, ctx.todo_lists)
    list_ids = [todo_list.id for todo_list in ctx.todo_lists]
    counts = await count_items(session, list_ids)
    displays = await list_displays(session, ctx.user.id, list_ids)
    return [
        _list_out(
            todo_list,
            ctx.project,
            accesses[todo_list.id],
            counts[todo_list.id].open,
            displays[todo_list.id],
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
    return _list_out(todo_list, ctx.project, access, 0, ListDisplay.STANDARD)


@router.get("")
async def get_list_route(ctx: ListContextDep, session: SessionDep) -> ListOut:
    return _list_out(
        ctx.todo_list,
        ctx.project,
        ctx.access,
        await _open_item_count(session, ctx.todo_list),
        await list_display(session, ctx.user.id, ctx.todo_list.id),
    )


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
    )
    # A new mode changes what the caller may do from here on.
    access = replace(ctx.access, mode=todo_list.mode)
    return _list_out(
        todo_list,
        ctx.project,
        access,
        await _open_item_count(session, todo_list),
        await list_display(session, ctx.user.id, todo_list.id),
    )


@router.put("/display")
async def set_list_display_route(
    body: ListDisplayIn, ctx: ListContextDep, session: SessionDep
) -> ListDisplayOut:
    """Choose how the list's page is shown to you. Reading the list is enough."""
    await set_list_display(session, ctx.user.id, ctx.todo_list.id, body.display)
    return ListDisplayOut(display=body.display)


@router.delete("", status_code=204)
async def delete_list_route(ctx: ListAdminContextDep, session: SessionDep) -> None:
    await delete_list(session, ctx.principal, ctx.todo_list)
