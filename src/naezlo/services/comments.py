"""Comments on items: read, add and delete them.

Shared by the HTTP API and the MCP tools. Comments are the log of progress, questions and
decisions about an item; its notes stay the description of the task. A comment is never
edited. Its author, or an admin of the list, may delete it (for text that should not have been
posted, such as a secret).

The callers check that the principal may read the list (`ListAction.READ`) or comment on it
(`ListAction.COMMENT`); `delete_comment` checks its own rule.
"""

import uuid
from collections.abc import Collection
from typing import Annotated

from pydantic import StringConstraints
from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from naezlo.errors import ForbiddenError
from naezlo.models import AuditAction, AuditEvent, Item, ItemComment, TodoList
from naezlo.permissions import ListAccess, ListAction
from naezlo.principals import Principal
from naezlo.services.audit import record_event
from naezlo.services.items import clean_agent_session, reread_item, shorten

# What a caller (HTTP API, MCP tools) accepts as a comment.
CommentText = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=10000)
]

# How much of a comment its audit event keeps: enough to recognise it, not the whole text.
EXCERPT_LENGTH = 140


async def list_comments(session: AsyncSession, item: Item) -> list[ItemComment]:
    """The comments of the item, oldest first."""
    comments = await session.scalars(
        select(ItemComment)
        .where(ItemComment.item_id == item.id)
        .order_by(ItemComment.created_at, ItemComment.id)
    )
    return list(comments)


async def count_comments(
    session: AsyncSession, item_ids: Collection[uuid.UUID]
) -> dict[uuid.UUID, int]:
    """How many comments each of the items has (0 for one without)."""
    counts = dict.fromkeys(item_ids, 0)
    if not counts:
        return counts
    rows = await session.execute(
        select(ItemComment.item_id, func.count())
        .where(ItemComment.item_id.in_(counts))
        .group_by(ItemComment.item_id)
    )
    for item_id, count in rows:
        counts[item_id] = count
    return counts


async def count_list_comments(session: AsyncSession, todo_list: TodoList) -> int:
    """How many comments the items of the list have together."""
    count = await session.scalar(
        select(func.count())
        .select_from(ItemComment)
        .join(Item, Item.id == ItemComment.item_id)
        .where(Item.list_id == todo_list.id)
    )
    return count or 0


async def _project_id(session: AsyncSession, item: Item) -> uuid.UUID | None:
    return await session.scalar(select(TodoList.project_id).where(TodoList.id == item.list_id))


async def add_comment(
    session: AsyncSession,
    principal: Principal,
    item: Item,
    text: str,
    *,
    agent_session: str | None = None,
) -> ItemComment:
    """Add a comment by `principal` to the item and record `item.commented` with an excerpt
    of the text. `agent_session` is the agent session that writes it (empty: none). 409
    `item_moved` when the item went to another list in the meantime."""
    await reread_item(session, item, lock=True)
    comment = ItemComment(
        item_id=item.id,
        created_by_kind=principal.kind,
        created_by_id=principal.id,
        author_name=principal.name,
        text=text.strip(),
        agent_session=clean_agent_session(agent_session),
    )
    session.add(comment)
    await session.flush()
    await session.refresh(comment)
    await record_event(
        session,
        principal,
        AuditAction.ITEM_COMMENTED,
        target_kind="item",
        target_id=item.id,
        project_id=await _project_id(session, item),
        list_id=item.list_id,
        details={
            "title": item.title,
            "comment_id": str(comment.id),
            "excerpt": shorten(comment.text, EXCERPT_LENGTH),
        },
    )
    return comment


def may_delete_comment(principal: Principal, access: ListAccess, comment: ItemComment) -> bool:
    """Whether `principal` may delete the comment: they wrote it, or they are an admin of the
    list (`access` is theirs on the comment's list)."""
    is_author = (comment.created_by_kind, comment.created_by_id) == (principal.kind, principal.id)
    return is_author or access.allows(ListAction.ADMINISTER)


async def delete_comment(
    session: AsyncSession,
    principal: Principal,
    access: ListAccess,
    item: Item,
    comment: ItemComment,
) -> None:
    """Delete the comment of the item: 403 unless `principal` wrote it or administers the list.

    Records `item.comment_deleted` (with the author, not the text) and takes the excerpt out
    of the comment's `item.commented` event: a comment is deleted because its text should not
    be there, so the log does not keep it either. That event is in the list the item was in
    when the comment was written, which can be another one than it is in now.
    """
    await reread_item(session, item, lock=True)
    if not may_delete_comment(principal, access, comment):
        raise ForbiddenError("Only the author of a comment or an admin of the list can delete it")
    await session.execute(
        update(AuditEvent)
        .where(
            AuditEvent.target_id == item.id,
            AuditEvent.action == AuditAction.ITEM_COMMENTED.value,
            AuditEvent.details["comment_id"].astext == str(comment.id),
        )
        .values(details=AuditEvent.details.op("-")("excerpt"))
        .execution_options(synchronize_session="fetch")
    )
    await record_event(
        session,
        principal,
        AuditAction.ITEM_COMMENT_DELETED,
        target_kind="item",
        target_id=item.id,
        project_id=await _project_id(session, item),
        list_id=item.list_id,
        details={
            "title": item.title,
            "comment_id": str(comment.id),
            "author": {
                "kind": comment.created_by_kind.value,
                "id": str(comment.created_by_id),
                "name": comment.author_name,
            },
        },
    )
    await session.delete(comment)
    await session.flush()
