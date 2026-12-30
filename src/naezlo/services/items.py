"""Items: list, add, change, complete, move and delete the items of a list.

Shared by the HTTP API and the MCP tools. The callers check the acting principal's role on
the list and the list mode (`list_access` in `naezlo.permissions`).

An item can have an assignee: the person or agent who works on it. In a list with
`assignment_required` only the assignee can complete an item, which `update_item` checks.
People assign freely; an agent never changes the assignee of an item someone else holds, which
`assign_item` and `unassign_item` check.

An item can have subtasks: items of the same list with a `parent_id`, one level deep. They
stand right after their parent in the positions, are moved and deleted with it, and are always
done when it is done: an item with open subtasks cannot be completed, and reopening a subtask
reopens its parent. `set_item_parent` makes an existing item a subtask, and back.

An item can go to another list (`move_item_to_list`). So a function that is given an item takes
its lock and then calls `reread_item`: the item may have left the list the caller was checked for.
"""

import re
import uuid
from collections.abc import Collection
from dataclasses import dataclass
from datetime import date, datetime
from typing import Annotated

from pydantic import BeforeValidator, StringConstraints
from sqlalchemy import case, func, null, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from naezlo.errors import AppError, ConflictError, NotFoundError
from naezlo.models import (
    Agent,
    AuditAction,
    Item,
    ItemStatus,
    NewItemsAt,
    PrincipalKind,
    Project,
    TodoList,
    User,
)
from naezlo.permissions import assignable_principals
from naezlo.principals import Principal
from naezlo.services.audit import changes, record_event

# What a caller (HTTP API, MCP tools) accepts as an item's title and notes. items.title holds
# 500 characters.
ItemTitle = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=500)]
ItemNotes = Annotated[str, StringConstraints(strip_whitespace=True, max_length=10000)]
# Where the agent session that works on an item (or wrote a comment) can be found and resumed:
# free text such as "claude --resume <id> in ~/work/app on laptop". Empty means none.
ItemAgentSession = Annotated[str, StringConstraints(strip_whitespace=True, max_length=500)]
ISO_DATE = re.compile(r"\d{4}-\d{2}-\d{2}")


def _iso_date(value: object) -> object:
    """Only a date or a text of the form YYYY-MM-DD; pydantic would also take a time stamp,
    a number or "20261224"."""
    if (isinstance(value, str) and ISO_DATE.fullmatch(value)) or (
        isinstance(value, date) and not isinstance(value, datetime)
    ):
        return value
    raise ValueError("must be a date as YYYY-MM-DD")


# The day an item is due, as an ISO date (YYYY-MM-DD) and nothing else.
ItemDueOn = Annotated[date, BeforeValidator(_iso_date)]


def shorten(text: str, limit: int) -> str:
    """The text when it has at most `limit` characters, otherwise its start cut at a word
    boundary (when there is one in the second half) with "…" added."""
    if len(text) <= limit:
        return text
    cut = text[:limit]
    # The cut falls inside a word unless the next character is a space.
    if not text[limit].isspace():
        boundary = max(cut.rfind(" "), cut.rfind("\n"), cut.rfind("\t"))
        if boundary > limit // 2:
            cut = cut[:boundary]
    return cut.rstrip() + "…"


def _clean_notes(notes: str | None) -> str | None:
    """Trimmed; empty notes are stored as no notes."""
    if notes is None:
        return None
    return notes.strip() or None


def clean_agent_session(agent_session: str | None) -> str | None:
    """Trimmed; an empty agent session is stored as none."""
    return _clean_notes(agent_session)


async def _lock_list(session: AsyncSession, list_id: uuid.UUID) -> None:
    """Make other transactions that change the positions of this list wait for this one.

    Everything that picks or changes a position (create, move, delete) takes this lock first,
    so the positions stay 1, 2, 3, ... when two of them happen at the same moment. So does a
    change of an item's status, which depends on its subtasks or its parent.
    """
    await _lock_lists(session, [list_id])


async def _lock_lists(
    session: AsyncSession, list_ids: Collection[uuid.UUID]
) -> Collection[uuid.UUID]:
    """`_lock_list` for several lists, always in the same order: two moves in opposite
    directions wait for each other instead of blocking each other. Gives the ones that exist."""
    found = await session.scalars(
        select(TodoList.id).where(TodoList.id.in_(list_ids)).order_by(TodoList.id).with_for_update()
    )
    return found.all()


async def reread_item(session: AsyncSession, item: Item, *, lock: bool = False) -> None:
    """See the item as it is now, after waiting for a lock. With `lock` the item itself is
    locked too: other transactions that change it or move it to another list wait.

    The caller was allowed to change the list the item was in when the request began. When it
    was moved to another list since then that says nothing about the list it is in now: 409
    `item_moved`. 404 when it was deleted.
    """
    list_id = item.list_id
    query = select(Item).where(Item.id == item.id).execution_options(populate_existing=True)
    if await session.scalar(query.with_for_update() if lock else query) is None:
        raise NotFoundError("Item not found")
    if item.list_id != list_id:
        raise ConflictError(
            ITEM_MOVED, "This item was just moved to another list. Look it up again."
        )


async def _shift_positions(
    session: AsyncSession, list_id: uuid.UUID, first: int, last: int | None, by: int
) -> None:
    """Add `by` to the position of the list's items from position `first` up to and including
    `last` (to the end when None). The caller holds the list lock."""
    in_range = (Item.list_id == list_id) & (Item.position >= first)
    if last is not None:
        in_range &= Item.position <= last
    await session.execute(
        update(Item)
        .where(in_range)
        # Shifting an item is not a change to it: keep its updated_at.
        .values(position=Item.position + by, updated_at=Item.updated_at)
        .execution_options(synchronize_session="fetch")
    )


async def _record(
    session: AsyncSession,
    principal: Principal,
    action: AuditAction,
    item: Item,
    project_id: uuid.UUID | None = None,
    **details: object,
) -> None:
    """Record an event about the item. Call it before the item is deleted or expired."""
    if project_id is None:
        project_id = await session.scalar(
            select(TodoList.project_id).where(TodoList.id == item.list_id)
        )
    await record_event(
        session,
        principal,
        action,
        target_kind="item",
        target_id=item.id,
        project_id=project_id,
        list_id=item.list_id,
        # The title makes the event readable after the item is gone.
        details={"title": item.title, **details},
    )


def _item_ref(item: Item | None) -> dict[str, object] | None:
    """An item as the event of another one names it (its id and title), None without one."""
    return None if item is None else {"id": str(item.id), "title": item.title}


async def list_subtasks(session: AsyncSession, item: Item) -> list[Item]:
    """The subtasks of the item in their order, open and done ones."""
    return list(
        await session.scalars(
            select(Item).where(Item.parent_id == item.id).order_by(Item.position, Item.id)
        )
    )


ITEM_NOT_ASSIGNED = "item_not_assigned"
OPEN_SUBTASKS = "open_subtasks"
ITEM_MOVED = "item_moved"
INVALID_PARENT = "invalid_parent"
PARENT_IS_DONE = "parent_is_done"
ITEM_ASSIGNED_TO_OTHER = "item_assigned_to_other"


async def _principal_name(
    session: AsyncSession, kind: PrincipalKind, principal_id: uuid.UUID
) -> str | None:
    """The name of the user or agent as it is now; None when they no longer exist."""
    model = User if kind is PrincipalKind.USER else Agent
    return await session.scalar(select(model.name).where(model.id == principal_id))


async def _assignee_details(session: AsyncSession, item: Item) -> dict[str, object] | None:
    """The item's assignee as an audit event keeps it (kind, id and name), None without one."""
    if item.assignee_kind is None or item.assignee_id is None:
        return None
    return {
        "kind": item.assignee_kind.value,
        "id": str(item.assignee_id),
        "name": await _principal_name(session, item.assignee_kind, item.assignee_id),
    }


async def _require_assignee(session: AsyncSession, principal: Principal, item: Item) -> None:
    """In a list with `assignment_required`, refuse unless `principal` is the item's assignee."""
    required = await session.scalar(
        select(TodoList.assignment_required).where(TodoList.id == item.list_id)
    )
    if not required:
        return
    if item.assignee_kind is None or item.assignee_id is None:
        raise ConflictError(
            ITEM_NOT_ASSIGNED,
            "Nobody is assigned to this item. In this list only the assignee can complete "
            "an item: pick it up first.",
        )
    if (item.assignee_kind, item.assignee_id) != (principal.kind, principal.id):
        name = await _principal_name(session, item.assignee_kind, item.assignee_id)
        raise ConflictError(
            ITEM_ASSIGNED_TO_OTHER,
            f"This item is assigned to {name or 'someone else'}. In this list only the "
            "assignee can complete an item.",
        )


async def _require_no_open_subtasks(session: AsyncSession, item: Item) -> None:
    """Refuse while the item has open subtasks. The caller holds the list lock."""
    count = await session.scalar(
        select(func.count())
        .select_from(Item)
        .where(Item.parent_id == item.id, Item.status == ItemStatus.OPEN)
    )
    if count:
        subtasks = "1 open subtask" if count == 1 else f"{count} open subtasks"
        raise ConflictError(
            OPEN_SUBTASKS,
            f"This item has {subtasks}. Complete or delete {'it' if count == 1 else 'them'} first.",
        )


async def _lock_item(session: AsyncSession, item: Item) -> None:
    """Make other transactions that assign this item wait, and see it as it is now."""
    await reread_item(session, item, lock=True)


async def item_assignees(
    session: AsyncSession, todo_list: TodoList, project: Project, items: Collection[Item]
) -> dict[uuid.UUID, Principal]:
    """The assignee of each of these items of the list, by item id. An item without one is
    left out, and so is an item whose assignee can no longer change the list's items (they
    left, lost their role or the list mode shut them out): that item is free again."""
    if all(item.assignee_id is None for item in items):
        return {}
    assignable = {
        (principal.kind, principal.id): principal
        for principal in await assignable_principals(session, todo_list, project)
    }
    assignees: dict[uuid.UUID, Principal] = {}
    for item in items:
        if item.assignee_kind is not None and item.assignee_id is not None:
            assignee = assignable.get((item.assignee_kind, item.assignee_id))
            if assignee is not None:
                assignees[item.id] = assignee
    return assignees


async def _require_may_reassign(
    session: AsyncSession, principal: Principal, item: Item, todo_list: TodoList, project: Project
) -> None:
    """Refuse when an agent would change the assignee of an item that someone else holds: 409
    `item_assigned_to_other`. People may. A holder who can no longer change the list's items
    counts as nobody (`item_assignees`). The caller holds the item lock."""
    if not principal.is_agent:
        return
    holder = (await item_assignees(session, todo_list, project, [item])).get(item.id)
    if holder is not None and (holder.kind, holder.id) != (principal.kind, principal.id):
        raise ConflictError(ITEM_ASSIGNED_TO_OTHER, f"This item is assigned to {holder.name}")


async def assign_item(
    session: AsyncSession,
    principal: Principal,
    item: Item,
    todo_list: TodoList,
    project: Project,
    assignee_kind: PrincipalKind,
    assignee_id: uuid.UUID,
    *,
    agent_session: str | None = None,
) -> Item:
    """Make the user or agent the item's assignee, in place of whoever it was. An agent can only
    do that with an item that is free or its own.

    With an `agent_session` (an agent claiming the item for its session) that becomes the
    item's agent session too, recorded in the `item.assigned` event. When the item already
    has this assignee, only the agent session changes (an `item.updated` event).

    422 `invalid_assignee` when they cannot change the items of the list
    (`assignable_principals`). 409 `item_assigned_to_other` when `principal` is an agent and
    someone else holds the item. Assigning the item to the assignee it already has changes
    nothing and records nothing.
    """
    assignable = {
        (candidate.kind, candidate.id): candidate
        for candidate in await assignable_principals(session, todo_list, project)
    }
    assignee = assignable.get((assignee_kind, assignee_id))
    if assignee is None:
        raise AppError(
            422,
            "invalid_assignee",
            "An item can only be assigned to someone who can change the items of its list",
        )
    # Two principals picking the item up at the same moment: the second one sees the first.
    await _lock_item(session, item)
    agent_session = clean_agent_session(agent_session)
    if (item.assignee_kind, item.assignee_id) == (assignee_kind, assignee_id):
        if agent_session is None:
            return item
        return await update_item(
            session, principal, item, agent_session=agent_session, set_agent_session=True
        )
    await _require_may_reassign(session, principal, item, todo_list, project)
    previous = await _assignee_details(session, item)
    item.assignee_kind = assignee_kind
    item.assignee_id = assignee_id
    session_details: dict[str, object] = {}
    if agent_session is not None:
        session_details["agent_session"] = agent_session
        item.agent_session = agent_session
    await session.flush()
    await session.refresh(item)
    await _record(
        session,
        principal,
        AuditAction.ITEM_ASSIGNED,
        item,
        todo_list.project_id,
        assignee={"kind": assignee.kind.value, "id": str(assignee.id), "name": assignee.name},
        previous_assignee=previous,
        **session_details,
    )
    return item


async def unassign_item(
    session: AsyncSession, principal: Principal, item: Item, todo_list: TodoList, project: Project
) -> Item:
    """Take the assignee off the item. An item without one stays as it is, without an event.
    409 `item_assigned_to_other` when `principal` is an agent and someone else holds the item."""
    await _lock_item(session, item)
    await _require_may_reassign(session, principal, item, todo_list, project)
    previous = await _assignee_details(session, item)
    if previous is None:
        return item
    item.assignee_kind = None
    item.assignee_id = None
    await session.flush()
    await session.refresh(item)
    await _record(session, principal, AuditAction.ITEM_UNASSIGNED, item, previous_assignee=previous)
    return item


async def list_items(
    session: AsyncSession,
    todo_list: TodoList,
    *,
    include_done: bool = True,
    done_newest_first: bool = False,
) -> list[Item]:
    """The items of the list in their order (position, then age); only the open ones
    without `include_done`. With `done_newest_first` the open items come first, in that order,
    and then the done ones, the last completed first."""
    query = select(Item).where(Item.list_id == todo_list.id)
    if not include_done:
        query = query.where(Item.status == ItemStatus.OPEN)
    if done_newest_first:
        # Open items have no completed_at, so the second key only orders the done ones.
        query = query.order_by(Item.status == ItemStatus.DONE, Item.completed_at.desc())
    items = await session.scalars(query.order_by(Item.position, Item.id))
    return list(items)


@dataclass(frozen=True)
class ItemCounts:
    """How many items of a list are open and how many are done."""

    open: int = 0
    done: int = 0


async def count_items(
    session: AsyncSession, list_ids: Collection[uuid.UUID]
) -> dict[uuid.UUID, ItemCounts]:
    """The open and done item counts of each of the lists (zeros for a list without items).

    The caller has checked that the principal can read these lists.
    """
    counts = {list_id: ItemCounts() for list_id in list_ids}
    if not counts:
        return counts
    rows = await session.execute(
        select(
            Item.list_id,
            func.count().filter(Item.status == ItemStatus.OPEN),
            func.count().filter(Item.status == ItemStatus.DONE),
        )
        .where(Item.list_id.in_(counts))
        .group_by(Item.list_id)
    )
    for list_id, open_count, done_count in rows:
        counts[list_id] = ItemCounts(open=open_count, done=done_count)
    return counts


async def _block_size(session: AsyncSession, item: Item) -> int:
    """How many positions the item takes: its own and those of its subtasks."""
    subtasks = await session.scalar(
        select(func.count()).select_from(Item).where(Item.parent_id == item.id)
    )
    return 1 + (subtasks or 0)


async def _parent_for_subtask(
    session: AsyncSession, list_id: uuid.UUID, parent_id: uuid.UUID, status: ItemStatus
) -> Item:
    """The item that a subtask with this status goes under, as it is now. The caller holds the
    list lock."""
    parent = await session.scalar(
        select(Item)
        .where(Item.id == parent_id, Item.list_id == list_id)
        .execution_options(populate_existing=True)
    )
    if parent is None:
        raise AppError(422, INVALID_PARENT, "The parent is not an item of this list")
    if parent.parent_id is not None:
        raise AppError(
            422, INVALID_PARENT, "The parent is a subtask itself: a subtask has no subtasks"
        )
    if parent.status is ItemStatus.DONE and status is ItemStatus.OPEN:
        raise ConflictError(
            PARENT_IS_DONE, "The item is done. Reopen it before you add a subtask to it."
        )
    return parent


async def create_item(
    session: AsyncSession,
    principal: Principal,
    todo_list: TodoList,
    title: str,
    notes: str | None = None,
    *,
    agent_session: str | None = None,
    due_on: date | None = None,
    parent_id: uuid.UUID | None = None,
) -> Item:
    """Add an open item to the list, created by `principal`: at the end, or at the top (the
    others move down one) when the list has `new_items_at` top.

    With a `parent_id` it becomes the last subtask of that item. 422 `invalid_parent` when
    that is not an item of this list or is a subtask itself, 409 `parent_is_done` when it is
    done.
    """
    # Two items created at the same moment must not get the same position.
    await _lock_list(session, todo_list.id)
    details: dict[str, object] = {}
    if parent_id is not None:
        parent = await _parent_for_subtask(session, todo_list.id, parent_id, ItemStatus.OPEN)
        details["parent"] = _item_ref(parent)
        position = parent.position + await _block_size(session, parent)
        await _shift_positions(session, todo_list.id, position, None, 1)
    elif todo_list.new_items_at is NewItemsAt.TOP:
        await _shift_positions(session, todo_list.id, 1, None, 1)
        position = 1
    else:
        last = await session.scalar(
            select(func.max(Item.position)).where(Item.list_id == todo_list.id)
        )
        position = 1 if last is None else last + 1
    item = Item(
        list_id=todo_list.id,
        parent_id=parent_id,
        title=title.strip(),
        notes=_clean_notes(notes),
        agent_session=clean_agent_session(agent_session),
        due_on=due_on,
        status=ItemStatus.OPEN,
        position=position,
        created_by_kind=principal.kind,
        created_by_id=principal.id,
    )
    session.add(item)
    await session.flush()
    await _record(
        session, principal, AuditAction.ITEM_CREATED, item, todo_list.project_id, **details
    )
    return item


def _editable(item: Item) -> dict[str, object]:
    """The fields of an item that `item.updated` records the changes of."""
    return {
        "title": item.title,
        "notes": item.notes,
        "agent_session": item.agent_session,
        "due_on": item.due_on,
    }


async def update_item(
    session: AsyncSession,
    principal: Principal,
    item: Item,
    *,
    title: str | None = None,
    notes: str | None = None,
    set_notes: bool = False,
    status: ItemStatus | None = None,
    agent_session: str | None = None,
    set_agent_session: bool = False,
    due_on: date | None = None,
    set_due_on: bool = False,
) -> Item:
    """Change the title and the status (when given), the notes (when `set_notes`; None
    clears them), the agent session (when `set_agent_session`; None or empty clears it) and
    the due date (when `set_due_on`; None clears it).

    Going from open to done records `principal` and the time as the completion; going back to
    open clears both. In a list with `assignment_required` only the item's assignee can
    complete it: 409 `item_not_assigned` when it has none, 409 `item_assigned_to_other` when
    it is someone else's. An item with open subtasks cannot be completed either (409
    `open_subtasks`), and reopening a subtask of a done item reopens that item too. Setting the
    status an item already has changes nothing: an item that is done keeps its first completion.

    The audit log gets `item.updated` for a changed title, notes, agent session or due date and
    `item.completed` or `item.reopened` for a changed status (both when one call does both).
    """
    if status is not None:
        # The rules about subtasks need the other items to stay as they are, and the status
        # as it is now that nobody else can change it.
        await _lock_list(session, item.list_id)
    await reread_item(session, item, lock=True)
    old = _editable(item)
    status_action: AuditAction | None = None
    if title is not None:
        item.title = title.strip()
    if set_notes:
        item.notes = _clean_notes(notes)
    if set_agent_session:
        item.agent_session = clean_agent_session(agent_session)
    if set_due_on:
        item.due_on = due_on
    if status is not None and status is not item.status:
        if status is ItemStatus.DONE:
            await _require_assignee(session, principal, item)
            await _require_no_open_subtasks(session, item)
        elif item.parent_id is not None:
            parent = await session.get_one(Item, item.parent_id)
            await update_item(session, principal, parent, status=ItemStatus.OPEN)
        item.status = status
        status_action = (
            AuditAction.ITEM_COMPLETED if status is ItemStatus.DONE else AuditAction.ITEM_REOPENED
        )
        if status is ItemStatus.DONE:
            item.completed_by_kind = principal.kind
            item.completed_by_id = principal.id
            # The database's clock, like created_at and updated_at.
            item.completed_at = func.now()
        else:
            item.completed_by_kind = None
            item.completed_by_id = None
            item.completed_at = None
    await session.flush()
    # updated_at and completed_at are set by the database.
    await session.refresh(item)
    changed = changes(old, _editable(item))
    if changed:
        await _record(session, principal, AuditAction.ITEM_UPDATED, item, changes=changed)
    if status_action is not None:
        await _record(session, principal, status_action, item)
    return item


async def _move_block(session: AsyncSession, item: Item, following: int) -> int:
    """Put the item with its subtasks right before what is at position `following` now, and
    give its new position. The items in between shift. The caller holds the list lock and
    refreshes the item, unless it stays where it is."""
    old = item.position
    block_ids = [item.id, *(subtask.id for subtask in await list_subtasks(session, item))]
    size = len(block_ids)
    # Taking the item and its subtasks out moves everything after them up.
    new = following - size if following > old else following
    if new == old:
        return new
    if new > old:
        await _shift_positions(session, item.list_id, old + size, following - 1, -size)
    else:
        await _shift_positions(session, item.list_id, new, old - 1, size)
    # By id: the items that shifted have positions of the block now.
    await session.execute(
        update(Item)
        .where(Item.id.in_(block_ids))
        .values(
            position=Item.position + (new - old),
            # The subtasks only came along; the item itself was changed.
            updated_at=case((Item.id == item.id, func.now()), else_=Item.updated_at),
        )
        .execution_options(synchronize_session="fetch")
    )
    return new


async def move_item(
    session: AsyncSession,
    principal: Principal,
    item: Item,
    before_item_id: uuid.UUID | None,
) -> Item:
    """Move the item, with its subtasks, to just before the item `before_item_id` of the same
    list, or to the end of the list when None. A subtask moves among the subtasks of its
    parent: before another one of them, or after the last. The items in between shift; the
    positions stay 1 to n.

    422 `invalid_before_item` when there is no such item in the item's list (it does not
    exist or it is in another list: the answer is the same, so it tells nothing about lists
    the caller cannot see), or when it is not on the same level (the subtasks of one item, or
    the items that are no subtask). Moving an item before itself leaves it where it is.
    `principal` is the actor, for the audit log; an item that stays where it is records nothing.
    """
    await _lock_list(session, item.list_id)
    # The position as it is now that nobody else can change it.
    await reread_item(session, item)
    old = item.position
    # The position right after the place the item goes to, with everything still in place.
    if before_item_id is None:
        level = (
            Item.list_id == item.list_id
            if item.parent_id is None
            else Item.parent_id == item.parent_id
        )
        last = await session.scalar(select(func.max(Item.position)).where(level))
        following = (last or old) + 1
    elif before_item_id == item.id:
        following = old
    else:
        before = (
            await session.execute(
                select(Item.position, Item.parent_id).where(
                    Item.id == before_item_id, Item.list_id == item.list_id
                )
            )
        ).one_or_none()
        if before is None:
            raise AppError(422, "invalid_before_item", "before_item_id is not an item of this list")
        following, before_parent_id = before
        if before_parent_id != item.parent_id:
            raise AppError(
                422,
                "invalid_before_item",
                "before_item_id is a subtask: name an item that is not one"
                if item.parent_id is None
                else "before_item_id is not a subtask of the same item",
            )
    new = await _move_block(session, item, following)
    if new == old:
        return item
    await session.refresh(item)
    await _record(
        session,
        principal,
        AuditAction.ITEM_MOVED,
        item,
        changes={"position": {"old": old, "new": new}},
    )
    return item


async def set_item_parent(
    session: AsyncSession, principal: Principal, item: Item, parent_id: uuid.UUID | None
) -> Item:
    """Make the item the last subtask of the item `parent_id` of the same list, or with None
    an item of its own, right after its former parent and the subtasks of that one. Nothing
    else about the item changes.

    422 `invalid_parent` when there is no such item in the item's list (one answer, whether it
    is in another list or does not exist), when it is a subtask or the item itself, or when the
    item has subtasks of its own: one level deep. 409 `parent_is_done` for an open item under a
    done one. The parent it already has changes nothing and records nothing.
    """
    await _lock_list(session, item.list_id)
    # The parent, the status and the position as they are now that nobody can change them.
    await reread_item(session, item)
    if parent_id == item.parent_id:
        return item
    former = None if item.parent_id is None else await session.get_one(Item, item.parent_id)
    parent = None
    if parent_id is not None:
        if parent_id == item.id:
            raise AppError(422, INVALID_PARENT, "An item cannot be a subtask of itself")
        parent = await _parent_for_subtask(session, item.list_id, parent_id, item.status)
        if await _block_size(session, item) > 1:
            raise AppError(
                422,
                INVALID_PARENT,
                "This item has subtasks of its own, so it cannot become a subtask",
            )
    # After the last subtask of the new parent, or of the former one.
    beside = parent or former
    assert beside is not None, "the parent changes, so there is an old or a new one"
    await session.refresh(beside)
    await _move_block(session, item, beside.position + await _block_size(session, beside))
    item.parent_id = parent_id
    await session.flush()
    await session.refresh(item)
    await _record(
        session,
        principal,
        AuditAction.ITEM_MOVED,
        item,
        parent=_item_ref(parent),
        previous_parent=_item_ref(former),
    )
    return item


async def move_item_to_list(
    session: AsyncSession,
    principal: Principal,
    item: Item,
    target: TodoList,
    target_project: Project,
) -> Item:
    """Move the item, with its subtasks, to another list of the organization, where new items
    go in that list (`new_items_at`). A subtask becomes an item of its own there. It stays the
    same item: only its list, its place and possibly its assignee change.

    An assignee who cannot change the items of the target list is taken off, also of a subtask;
    409 `item_assigned_to_other` when `principal` is an agent and someone else holds it. The
    list it is in already changes nothing and records nothing.

    The caller has checked that `principal` may change the items of both lists. Both get the
    event, with the ids of the lists only: a reader of one may not know the other.
    """
    if target.id == item.list_id:
        return item
    if target.id not in await _lock_lists(session, [item.list_id, target.id]):
        raise NotFoundError("List not found")
    await reread_item(session, item)
    # Where new items go, as it is now.
    await session.refresh(target)
    # Locked, so nobody is assigned while the assignees are looked at.
    block = list(
        await session.scalars(
            select(Item)
            .where((Item.id == item.id) | (Item.parent_id == item.id))
            .order_by(Item.position)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
    )
    source = await session.get_one(TodoList, item.list_id)
    await _unassign_for_list(session, principal, block, source, target, target_project)

    old, size = item.position, len(block)
    lists = {"from_list_id": str(source.id), "to_list_id": str(target.id)}
    await _record(
        session, principal, AuditAction.ITEM_MOVED_TO_LIST, item, source.project_id, **lists
    )
    if target.new_items_at is NewItemsAt.TOP:
        await _shift_positions(session, target.id, 1, None, size)
        new = 1
    else:
        last = await session.scalar(
            select(func.max(Item.position)).where(Item.list_id == target.id)
        )
        new = (last or 0) + 1
    is_item = Item.id == item.id
    await session.execute(
        update(Item)
        .where(Item.id.in_([each.id for each in block]))
        .values(
            list_id=target.id,
            position=Item.position + (new - old),
            parent_id=case((is_item, null()), else_=Item.parent_id),
            # The subtasks only came along; the item itself was changed.
            updated_at=case((is_item, func.now()), else_=Item.updated_at),
        )
        .execution_options(synchronize_session="fetch")
    )
    # Close the gap they leave.
    await _shift_positions(session, source.id, old + size, None, -size)
    await session.refresh(item)
    await _record(
        session, principal, AuditAction.ITEM_MOVED_TO_LIST, item, target.project_id, **lists
    )
    return item


async def _unassign_for_list(
    session: AsyncSession,
    principal: Principal,
    items: Collection[Item],
    source: TodoList,
    target: TodoList,
    target_project: Project,
) -> None:
    """Take the assignees off these items of `source` who cannot change the items of `target`,
    each with its own event in `source`. The caller holds the locks of the items."""
    assigned = [item for item in items if item.assignee_id is not None]
    if not assigned:
        return
    allowed = {
        (candidate.kind, candidate.id)
        for candidate in await assignable_principals(session, target, target_project)
    }
    source_project = await session.get_one(Project, source.project_id)
    for item in assigned:
        if (item.assignee_kind, item.assignee_id) in allowed:
            continue
        await _require_may_reassign(session, principal, item, source, source_project)
        previous = await _assignee_details(session, item)
        item.assignee_kind = None
        item.assignee_id = None
        await session.flush()
        await session.refresh(item)
        await _record(
            session,
            principal,
            AuditAction.ITEM_UNASSIGNED,
            item,
            source.project_id,
            previous_assignee=previous,
        )


async def delete_item(session: AsyncSession, principal: Principal, item: Item) -> None:
    """Remove the item with its subtasks and close the gap they leave in the positions.
    `principal` is the actor, for the audit log, which gets an event for each of them."""
    list_id = item.list_id
    await _lock_list(session, list_id)
    await reread_item(session, item)
    position = item.position
    subtasks = await list_subtasks(session, item)
    for subtask in subtasks:
        await _record(session, principal, AuditAction.ITEM_DELETED, subtask)
        await session.delete(subtask)
    await _record(session, principal, AuditAction.ITEM_DELETED, item)
    # The subtasks before their parent, whose deletion would take them along.
    await session.flush()
    await session.delete(item)
    await session.flush()
    await _shift_positions(session, list_id, position + 1 + len(subtasks), None, -1 - len(subtasks))
