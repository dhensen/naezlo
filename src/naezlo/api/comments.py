"""Comments on items: read (viewer), add (`ListAction.COMMENT`: editor, and not a person in an
AI-only list) and delete (the author or an admin of the list).

A comment is never edited. The item's notes are its description; comments are the log of
progress, questions and decisions.
"""

import uuid
from collections.abc import Collection
from datetime import datetime

from fastapi import APIRouter
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from naezlo.api.deps import CommentContextDep, ItemCommenterContextDep, ItemContextDep
from naezlo.db import SessionDep
from naezlo.models import ItemComment, PrincipalKind
from naezlo.permissions import ListAccess
from naezlo.principals import Principal
from naezlo.services.actors import actor_name, actor_names
from naezlo.services.comments import (
    CommentText,
    add_comment,
    delete_comment,
    list_comments,
    may_delete_comment,
)
from naezlo.services.items import ItemAgentSession

item_router = APIRouter(prefix="/items/{item_id}/comments", tags=["comments"])
router = APIRouter(prefix="/comments/{comment_id}", tags=["comments"])


class CommentIn(BaseModel):
    text: CommentText
    agent_session: ItemAgentSession | None = Field(
        default=None,
        description="The agent session that writes the comment, where it can be found and "
        "resumed (free text, as on an item)",
    )


class CommentAuthorOut(BaseModel):
    """Who wrote a comment: their name as it is now, or as it was when they wrote it once they
    are gone."""

    kind: PrincipalKind
    id: uuid.UUID
    name: str


class CommentOut(BaseModel):
    id: uuid.UUID
    item_id: uuid.UUID
    author: CommentAuthorOut
    text: str
    agent_session: str | None = Field(description="The agent session that wrote the comment")
    created_at: datetime
    can_delete: bool = Field(description="Whether the caller may delete the comment")


async def comments_out(
    session: AsyncSession,
    principal: Principal,
    access: ListAccess,
    comments: Collection[ItemComment],
) -> list[CommentOut]:
    names = await actor_names(
        session, [(comment.created_by_kind, comment.created_by_id) for comment in comments]
    )
    return [
        CommentOut(
            id=comment.id,
            item_id=comment.item_id,
            author=CommentAuthorOut(
                kind=comment.created_by_kind,
                id=comment.created_by_id,
                name=actor_name(
                    names, comment.created_by_kind, comment.created_by_id, comment.author_name
                ),
            ),
            text=comment.text,
            agent_session=comment.agent_session,
            created_at=comment.created_at,
            can_delete=may_delete_comment(principal, access, comment),
        )
        for comment in comments
    ]


@item_router.get("")
async def list_comments_route(ctx: ItemContextDep, session: SessionDep) -> list[CommentOut]:
    """The comments of the item, oldest first."""
    comments = await list_comments(session, ctx.item)
    return await comments_out(session, ctx.principal, ctx.access, comments)


@item_router.post("", status_code=201)
async def add_comment_route(
    body: CommentIn, ctx: ItemCommenterContextDep, session: SessionDep
) -> CommentOut:
    comment = await add_comment(
        session, ctx.principal, ctx.item, body.text, agent_session=body.agent_session
    )
    return (await comments_out(session, ctx.principal, ctx.access, [comment]))[0]


@router.delete("", status_code=204)
async def delete_comment_route(ctx: CommentContextDep, session: SessionDep) -> None:
    """Delete a comment: its author or an admin of the list (403 for anyone else who can read
    the list)."""
    item = ctx.item
    await delete_comment(session, item.principal, item.access, item.item, ctx.comment)
