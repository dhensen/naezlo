"""Items: listed and added in a list, then addressed by their own id.

Access follows the caller's role on the item's list and the list mode (`list_access` in
`naezlo.permissions`): reading needs viewer, everything else (also moving) editor. In an
AI-only list people only read: changing anything is a 403 `list_ai_only`.

An item can be assigned to anyone who may change the items of its list (`/assignee`, and
`GET /api/lists/{id}/assignees` for who that is). In a list with `assignment_required` only
the assignee can complete an item (409 `item_not_assigned` / `item_assigned_to_other`).

An item can have subtasks (`parent_id`), one level deep: they are items too, moved and deleted
with their parent. An item with open subtasks cannot be completed (409 `open_subtasks`).
`PUT /api/items/{id}/parent` makes an existing item a subtask, or an item of its own again.

`POST /api/items/{id}/move-to-list` moves an item to another list of the organization, with its
subtasks; that needs the editor role on both lists. A request for an item that someone moved away
at the same moment is a 409 `item_moved`.
"""

import uuid
from collections.abc import Collection
from datetime import date, datetime

from fastapi import APIRouter
from pydantic import BaseModel, Field, field_validator
from sqlalchemy.ext.asyncio import AsyncSession

from naezlo.api.deps import (
    ItemContext,
    ItemContextDep,
    ItemEditorContextDep,
    ListContext,
    ListContextDep,
    ListItemEditorContextDep,
    list_context,
)
from naezlo.db import SessionDep
from naezlo.errors import NotFoundError
from naezlo.models import Item, ItemStatus, Organization, PrincipalKind, Project, TodoList
from naezlo.permissions import ListAction, assignable_principals
from naezlo.principals import Principal
from naezlo.services.actors import Actor, actor_name, actor_names
from naezlo.services.comments import count_comments
from naezlo.services.items import (
    ItemAgentSession,
    ItemDueOn,
    ItemNotes,
    ItemTitle,
    assign_item,
    create_item,
    delete_item,
    item_assignees,
    list_items,
    move_item,
    move_item_to_list,
    set_item_parent,
    unassign_item,
    update_item,
)

list_router = APIRouter(prefix="/lists/{list_id}/items", tags=["items"])
assignees_router = APIRouter(prefix="/lists/{list_id}/assignees", tags=["items"])
router = APIRouter(prefix="/items/{item_id}", tags=["items"])


class ItemIn(BaseModel):
    title: ItemTitle
    notes: ItemNotes | None = None
    parent_id: uuid.UUID | None = Field(
        default=None,
        description="Make it a subtask of this item of the same list, after its other subtasks",
    )


class ItemPatch(BaseModel):
    """Only the fields that are sent change. `notes: null` removes the notes,
    `agent_session: null` (or an empty string) the agent session and `due_on: null` the due
    date."""

    title: ItemTitle | None = None
    notes: ItemNotes | None = None
    status: ItemStatus | None = None
    agent_session: ItemAgentSession | None = None
    due_on: ItemDueOn | None = Field(
        default=None, description="The day the item is due, as YYYY-MM-DD; null removes it"
    )

    @field_validator("title", "status")
    @classmethod
    def _is_not_null(cls, value: object) -> object:
        # Runs only when the field is sent: leaving it out is fine, null is not a value.
        if value is None:
            raise ValueError("cannot be null")
        return value


class ItemMove(BaseModel):
    """Where the item goes: before this item of the same list, or to the end when null. A
    subtask goes before another subtask of its parent, or after the last one. The field must be
    sent, so an empty body does not move anything."""

    before_item_id: uuid.UUID | None


class ItemParentIn(BaseModel):
    """The item of the same list this one becomes a subtask of (after its other subtasks), or
    null for an item of its own. The field must be sent, so an empty body changes nothing."""

    parent_id: uuid.UUID | None


class ItemMoveToList(BaseModel):
    """The list of the same organization the item goes to."""

    list_id: uuid.UUID


class ActorOut(BaseModel):
    """Who did something: a user or an agent, with their name as it is now ("Removed user" /
    "Removed agent" once they are gone)."""

    kind: PrincipalKind
    id: uuid.UUID
    name: str


class AssigneeIn(BaseModel):
    """The user or agent to assign the item to."""

    kind: PrincipalKind
    id: uuid.UUID


class AssigneeOut(BaseModel):
    """Someone an item is or can be assigned to."""

    kind: PrincipalKind
    id: uuid.UUID
    name: str


class ItemOut(BaseModel):
    id: uuid.UUID
    list_id: uuid.UUID
    parent_id: uuid.UUID | None = Field(
        description="The item this one is a subtask of; null for an item of the list itself. "
        "Subtasks come right after their parent in the order of the list"
    )
    title: str
    notes: str | None
    status: ItemStatus
    position: int
    created_by: ActorOut
    completed_by: ActorOut | None
    completed_at: datetime | None
    # Who works on the item; null when nobody does (or they lost access to the list).
    assignee: AssigneeOut | None
    # How many comments the item has (`GET /api/items/{id}/comments`).
    comment_count: int
    agent_session: str | None = Field(
        description="Where the agent session that works on the item can be found and resumed "
        '(free text, such as "claude --resume <id> in ~/work/app on laptop")'
    )
    due_on: date | None = Field(description="The day the item is due; null when it has none")
    created_at: datetime
    updated_at: datetime


class ItemLocationOut(BaseModel):
    """Where an item is: what the app's short link to an item (`/i/<id>`) needs to open the
    item's list page at `/o/<organization_slug>/l/<list_id>?item=<item_id>`."""

    item_id: uuid.UUID
    list_id: uuid.UUID
    project_id: uuid.UUID
    organization_id: uuid.UUID
    organization_slug: str


def _assignee_out(principal: Principal) -> AssigneeOut:
    return AssigneeOut(kind=principal.kind, id=principal.id, name=principal.name)


async def items_out(
    session: AsyncSession, todo_list: TodoList, project: Project, items: Collection[Item]
) -> list[ItemOut]:
    """The items as the API gives them, with their assignees, the names of who created and
    completed them and their comment counts looked up (a few queries for all of them)."""
    assignees = await item_assignees(session, todo_list, project, items)
    actors: list[Actor] = []
    for item in items:
        actors.append((item.created_by_kind, item.created_by_id))
        if item.completed_by_kind is not None and item.completed_by_id is not None:
            actors.append((item.completed_by_kind, item.completed_by_id))
    names = await actor_names(session, actors)
    comment_counts = await count_comments(session, [item.id for item in items])

    def actor(kind: PrincipalKind, actor_id: uuid.UUID) -> ActorOut:
        return ActorOut(kind=kind, id=actor_id, name=actor_name(names, kind, actor_id))

    out: list[ItemOut] = []
    for item in items:
        assignee = assignees.get(item.id)
        out.append(
            ItemOut(
                id=item.id,
                list_id=item.list_id,
                parent_id=item.parent_id,
                title=item.title,
                notes=item.notes,
                status=item.status,
                position=item.position,
                created_by=actor(item.created_by_kind, item.created_by_id),
                completed_by=None
                if item.completed_by_kind is None or item.completed_by_id is None
                else actor(item.completed_by_kind, item.completed_by_id),
                completed_at=item.completed_at,
                assignee=None if assignee is None else _assignee_out(assignee),
                comment_count=comment_counts[item.id],
                agent_session=item.agent_session,
                due_on=item.due_on,
                created_at=item.created_at,
                updated_at=item.updated_at,
            )
        )
    return out


async def _one_out(session: AsyncSession, ctx: ItemContext | ListContext, item: Item) -> ItemOut:
    """The item as the API gives it."""
    return (await items_out(session, ctx.todo_list, ctx.project, [item]))[0]


@list_router.get("")
async def list_items_route(ctx: ListContextDep, session: SessionDep) -> list[ItemOut]:
    items = await list_items(session, ctx.todo_list)
    return await items_out(session, ctx.todo_list, ctx.project, items)


@list_router.post("", status_code=201)
async def create_item_route(
    body: ItemIn, ctx: ListItemEditorContextDep, session: SessionDep
) -> ItemOut:
    item = await create_item(
        session, ctx.principal, ctx.todo_list, body.title, body.notes, parent_id=body.parent_id
    )
    return await _one_out(session, ctx, item)


@assignees_router.get("")
async def list_assignees_route(ctx: ListContextDep, session: SessionDep) -> list[AssigneeOut]:
    """Everyone an item of the list can be assigned to: people first, each kind by name."""
    principals = await assignable_principals(session, ctx.todo_list, ctx.project)
    return [_assignee_out(principal) for principal in principals]


@router.get("")
async def get_item_route(ctx: ItemContextDep, session: SessionDep) -> ItemOut:
    return await _one_out(session, ctx, ctx.item)


@router.get("/location")
async def get_item_location_route(ctx: ItemContextDep, session: SessionDep) -> ItemLocationOut:
    """Where the item is, for a link to it. 404 `Item not found` for anyone who cannot read
    its list, as for the item itself."""
    organization = await session.get_one(Organization, ctx.project.organization_id)
    return ItemLocationOut(
        item_id=ctx.item.id,
        list_id=ctx.todo_list.id,
        project_id=ctx.project.id,
        organization_id=organization.id,
        organization_slug=organization.slug,
    )


@router.patch("")
async def update_item_route(
    body: ItemPatch, ctx: ItemEditorContextDep, session: SessionDep
) -> ItemOut:
    item = await update_item(
        session,
        ctx.principal,
        ctx.item,
        title=body.title,
        notes=body.notes,
        set_notes="notes" in body.model_fields_set,
        status=body.status,
        agent_session=body.agent_session,
        set_agent_session="agent_session" in body.model_fields_set,
        due_on=body.due_on,
        set_due_on="due_on" in body.model_fields_set,
    )
    return await _one_out(session, ctx, item)


@router.delete("", status_code=204)
async def delete_item_route(ctx: ItemEditorContextDep, session: SessionDep) -> None:
    await delete_item(session, ctx.principal, ctx.item)


@router.post("/move")
async def move_item_route(
    body: ItemMove, ctx: ItemEditorContextDep, session: SessionDep
) -> ItemOut:
    item = await move_item(session, ctx.principal, ctx.item, body.before_item_id)
    return await _one_out(session, ctx, item)


@router.post("/move-to-list")
async def move_item_to_list_route(
    body: ItemMoveToList, ctx: ItemEditorContextDep, session: SessionDep
) -> ItemOut:
    """Move the item with its subtasks to another list, where new items go there. It keeps its
    id, link, comments and status. An assignee who cannot change the items of that list is
    taken off."""
    target = await list_context(body.list_id, ctx.user, session)
    if target.project.organization_id != ctx.project.organization_id:
        # Also when the user is a member there: an item stays in its organization.
        raise NotFoundError("List not found")
    target.access.require(ListAction.CHANGE_ITEMS)
    item = await move_item_to_list(
        session, ctx.principal, ctx.item, target.todo_list, target.project
    )
    return await _one_out(session, target, item)


@router.put("/parent")
async def set_item_parent_route(
    body: ItemParentIn, ctx: ItemEditorContextDep, session: SessionDep
) -> ItemOut:
    """Make the item a subtask of another item of its list, or an item of its own. 422
    `invalid_parent` when it cannot go under that item, 409 `parent_is_done` for an open item
    under a done one."""
    item = await set_item_parent(session, ctx.principal, ctx.item, body.parent_id)
    return await _one_out(session, ctx, item)


@router.put("/assignee")
async def assign_item_route(
    body: AssigneeIn, ctx: ItemEditorContextDep, session: SessionDep
) -> ItemOut:
    """Assign the item to a user or agent, in place of its assignee. 422 `invalid_assignee`
    when they cannot change the items of the list."""
    item = await assign_item(
        session, ctx.principal, ctx.item, ctx.todo_list, ctx.project, body.kind, body.id
    )
    return await _one_out(session, ctx, item)


@router.delete("/assignee")
async def unassign_item_route(ctx: ItemEditorContextDep, session: SessionDep) -> ItemOut:
    """Take the assignee off the item."""
    item = await unassign_item(session, ctx.principal, ctx.item, ctx.todo_list, ctx.project)
    return await _one_out(session, ctx, item)
