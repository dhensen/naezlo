"""The names of actors (users and agents) as they are now, looked up in bulk.

Actor columns (`Item.created_by_*`, `ItemComment.created_by_*`, ...) hold a kind and an id
without a foreign key, so the user or agent may be gone: `actor_name` then gives a fallback.
"""

import uuid
from collections.abc import Iterable, Mapping

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from naezlo.models import Agent, PrincipalKind, User

Actor = tuple[PrincipalKind, uuid.UUID]

# What an actor that no longer exists is called.
REMOVED_ACTOR_NAMES = {PrincipalKind.USER: "Removed user", PrincipalKind.AGENT: "Removed agent"}


async def actor_names(session: AsyncSession, actors: Iterable[Actor]) -> dict[Actor, str]:
    """The current name of each of these users and agents (at most two queries). One that no
    longer exists is left out."""
    ids: dict[PrincipalKind, set[uuid.UUID]] = {
        PrincipalKind.USER: set(),
        PrincipalKind.AGENT: set(),
    }
    for kind, actor_id in actors:
        ids[kind].add(actor_id)
    names: dict[Actor, str] = {}
    if ids[PrincipalKind.USER]:
        rows = await session.execute(
            select(User.id, User.name).where(User.id.in_(ids[PrincipalKind.USER]))
        )
        names.update({(PrincipalKind.USER, row_id): name for row_id, name in rows})
    if ids[PrincipalKind.AGENT]:
        rows = await session.execute(
            select(Agent.id, Agent.name).where(Agent.id.in_(ids[PrincipalKind.AGENT]))
        )
        names.update({(PrincipalKind.AGENT, row_id): name for row_id, name in rows})
    return names


def actor_name(
    names: Mapping[Actor, str],
    kind: PrincipalKind,
    actor_id: uuid.UUID,
    fallback: str | None = None,
) -> str:
    """The actor's name from `actor_names`; for one that is gone `fallback` (a name kept from
    when they acted) or "Removed user" / "Removed agent"."""
    return names.get((kind, actor_id)) or fallback or REMOVED_ACTOR_NAMES[kind]
