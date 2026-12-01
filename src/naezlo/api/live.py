"""Live updates: a stream that says what changed in an organization, as server-sent events.

    GET /api/orgs/{org_id}/events?client=<client id>

Every event is a `LiveChangeOut`: the project, and the list when the change is about one
list (its items, its settings, its grants). It carries no data: the browser fetches what it
shows of that project or list again. A stream that ends (the server restarted, or the
browser fell too far behind) may have missed changes: the browser connects again and
fetches everything.
"""

import asyncio
import uuid
from collections.abc import AsyncGenerator
from typing import Annotated

from fastapi import APIRouter, Depends, Query, Request
from fastapi.sse import EventSourceResponse, ServerSentEvent
from pydantic import BaseModel, ConfigDict

from naezlo.api.deps import OrgContextDep
from naezlo.db import CLIENT_ID_MAX_LENGTH, SessionScope
from naezlo.errors import TooManyRequestsError
from naezlo.live import Hub, TooManyStreamsError
from naezlo.permissions import visible_ids
from naezlo.principals import Principal
from naezlo.services.organizations import get_organization_membership

router = APIRouter(prefix="/orgs/{org_id}/events", tags=["live"])


class LiveChangeOut(BaseModel):
    # Frozen, so equal changes that waited together can be told once (a set).
    model_config = ConfigDict(frozen=True)

    project_id: uuid.UUID
    # None when the change is about the project itself: its name, its grants, or that it is gone.
    list_id: uuid.UUID | None


async def _visible(
    session_scope: SessionScope, principal: Principal
) -> frozenset[uuid.UUID] | None:
    """What the caller can see now; None when they are no longer a member of the organization."""

    async def look() -> frozenset[uuid.UUID] | None:
        async with session_scope() as session:
            member = await get_organization_membership(
                session, principal.organization_id, principal.id
            )
            return None if member is None else await visible_ids(session, principal)

    # Shielded: a browser that goes away cancels the stream at any moment. A query that is
    # under way then still finishes, and its connection goes back to the pool in order.
    return await asyncio.shield(look())


async def stream_slot(org: OrgContextDep, request: Request) -> AsyncGenerator[None]:
    """One of the caller's streams, for as long as the request lasts; 429 when they have
    the most they can have. A dependency, because the route itself only runs when the
    answer has begun and can no longer refuse."""
    hub: Hub = request.app.state.live
    try:
        hub.take_slot(org.user.id)
    except TooManyStreamsError:
        raise TooManyRequestsError("Too many live streams are open") from None
    try:
        yield
    finally:
        hub.give_slot(org.user.id)


@router.get("", response_class=EventSourceResponse, dependencies=[Depends(stream_slot)])
async def org_events_route(
    org: OrgContextDep,
    request: Request,
    # The id the tab sends as `X-Client-Id` with its own requests; those changes are left out.
    client: Annotated[str | None, Query(max_length=CLIENT_ID_MAX_LENGTH)] = None,
) -> AsyncGenerator[LiveChangeOut | ServerSentEvent]:
    hub: Hub = request.app.state.live
    # The request's own session is closed before the stream starts; each look at what the
    # caller can see is a short transaction of its own.
    session_scope: SessionScope = request.app.state.session_scope
    principal = org.principal
    with hub.subscribe(principal.organization_id) as subscription:
        visible = await _visible(session_scope, principal)
        if visible is None:  # pragma: no cover (removed between the request and its answer)
            return
        # Something to send at once, so the browser knows the stream is open.
        yield ServerSentEvent(comment="open")
        # What the caller saw and sees no longer, until they are told so (see below).
        owed: frozenset[uuid.UUID] = frozenset()
        while (changes := await subscription.next_changes()) is not None:
            # A change can give or take access (a grant, a new or a deleted list), so someone
            # is told when they could see its subject before the change or can see it now.
            # This look can already show a change that is announced only in a later batch: what
            # went out of sight stays owed until it is told, or the change that hid it would
            # then find it neither before nor now and be kept from the one it concerns.
            before, now = visible, await _visible(session_scope, principal)
            if now is None:
                # No longer a member: the stream ends. The browser's next try is answered 404.
                return
            visible = now
            owed = (owed | before) - visible
            told: set[LiveChangeOut] = set()
            for change in changes:
                out = LiveChangeOut(project_id=change.project_id, list_id=change.list_id)
                if client is not None and change.origin == client:
                    continue
                if change.subject_id in visible | owed and out not in told:
                    told.add(out)
                    yield out
            owed -= {change.subject_id for change in changes}
