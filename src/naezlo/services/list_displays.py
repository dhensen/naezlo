"""List displays: each person chooses how a list's page is shown to them.

A choice is personal: it is not a change to the list, so it records no audit event and
announces nothing to the other people who have the list open.
"""

import uuid
from collections.abc import Sequence

from sqlalchemy import delete, func, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from naezlo.models import ListDisplay, ListDisplayChoice


async def list_displays(
    session: AsyncSession, user_id: uuid.UUID, list_ids: Sequence[uuid.UUID]
) -> dict[uuid.UUID, ListDisplay]:
    """The user's display of each of the lists; standard for a list without a choice."""
    displays = dict.fromkeys(list_ids, ListDisplay.STANDARD)
    if list_ids:
        rows = await session.execute(
            select(ListDisplayChoice.list_id, ListDisplayChoice.display).where(
                ListDisplayChoice.user_id == user_id,
                ListDisplayChoice.list_id.in_(list_ids),
            )
        )
        for list_id, display in rows:
            displays[list_id] = display
    return displays


async def list_display(
    session: AsyncSession, user_id: uuid.UUID, list_id: uuid.UUID
) -> ListDisplay:
    return (await list_displays(session, user_id, [list_id]))[list_id]


async def set_list_display(
    session: AsyncSession, user_id: uuid.UUID, list_id: uuid.UUID, display: ListDisplay
) -> None:
    """Remember the user's display of the list. Standard is what a list without a choice
    gets, so choosing it forgets the choice."""
    if display is ListDisplay.STANDARD:
        await session.execute(
            delete(ListDisplayChoice).where(
                ListDisplayChoice.user_id == user_id, ListDisplayChoice.list_id == list_id
            )
        )
        return
    # Two tabs that choose at the same moment must not fail on the unique constraint.
    statement = insert(ListDisplayChoice).values(user_id=user_id, list_id=list_id, display=display)
    await session.execute(
        statement.on_conflict_do_update(
            index_elements=[ListDisplayChoice.user_id, ListDisplayChoice.list_id],
            set_={"display": statement.excluded.display, "updated_at": func.now()},
        )
    )
