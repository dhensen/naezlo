"""Items: the things to do on a list."""

import enum
import uuid
from datetime import date, datetime

from sqlalchemy import (
    CheckConstraint,
    Date,
    DateTime,
    ForeignKey,
    Integer,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.orm import Mapped, mapped_column

from naezlo.db import Base, TimestampMixin, UUIDPrimaryKeyMixin, value_enum
from naezlo.models.project_grant import PrincipalKind


class ItemStatus(enum.StrEnum):
    OPEN = "open"
    DONE = "done"


class Item(UUIDPrimaryKeyMixin, TimestampMixin, Base):
    __tablename__ = "items"
    __table_args__ = (
        # A done item says who completed it and when; an open one says neither.
        CheckConstraint(
            "(status = 'done' AND completed_by_kind IS NOT NULL"
            " AND completed_by_id IS NOT NULL AND completed_at IS NOT NULL)"
            " OR (status = 'open' AND completed_by_kind IS NULL"
            " AND completed_by_id IS NULL AND completed_at IS NULL)",
            name="completion_matches_status",
        ),
        # One item per position in a list. Deferred to the end of the transaction, so a move
        # can shift the items in between before the moved one takes its place.
        UniqueConstraint("list_id", "position", deferrable=True, initially="DEFERRED"),
        # An assignee is a kind and an id, or neither.
        CheckConstraint(
            "(assignee_kind IS NULL) = (assignee_id IS NULL)", name="assignee_kind_with_id"
        ),
        CheckConstraint("parent_id <> id", name="not_its_own_parent"),
    )

    list_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("todo_lists.id", ondelete="CASCADE"))
    # The item this one is a subtask of, None for an item of the list itself. An item of the
    # same list that is no subtask itself: one level deep (the item service keeps it that way).
    parent_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("items.id", ondelete="CASCADE"), index=True
    )
    title: Mapped[str] = mapped_column(String(500))
    notes: Mapped[str | None] = mapped_column(Text)
    status: Mapped[ItemStatus] = mapped_column(
        value_enum(ItemStatus, "item_status"), default=ItemStatus.OPEN
    )
    # Order of the items within their list, lowest first: 1, 2, 3, ... without gaps, with the
    # subtasks of an item right after it (the item service keeps it that way).
    position: Mapped[int] = mapped_column(Integer)
    # The actor is a user or an agent, so the id has no foreign key: it is a record of who
    # did it and stays when that user or agent is deleted.
    created_by_kind: Mapped[PrincipalKind] = mapped_column(
        value_enum(PrincipalKind, "principal_kind")
    )
    created_by_id: Mapped[uuid.UUID]
    completed_by_kind: Mapped[PrincipalKind | None] = mapped_column(
        value_enum(PrincipalKind, "principal_kind")
    )
    completed_by_id: Mapped[uuid.UUID | None]
    completed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # Who works on the item: the user or agent who picked it up or was given it. No foreign
    # key, like the actors above; an assignee who can no longer change the list's items
    # counts as nobody (`item_assignees` in the item service).
    assignee_kind: Mapped[PrincipalKind | None] = mapped_column(
        value_enum(PrincipalKind, "principal_kind")
    )
    assignee_id: Mapped[uuid.UUID | None]
    # Where the agent session that works on the item can be found and resumed, in free text
    # ("claude --resume <id> in ~/work/app on laptop", a cloud session's URL). For people who
    # want to see later which session built something.
    agent_session: Mapped[str | None] = mapped_column(String(500))
    # The day the item is due: a calendar date without a time or a time zone.
    due_on: Mapped[date | None] = mapped_column(Date)
