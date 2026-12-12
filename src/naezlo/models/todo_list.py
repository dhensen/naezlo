"""Lists: a todo list belongs to one project and says who works on it (its mode)."""

import enum
import uuid

from sqlalchemy import Boolean, ForeignKey, Index, Integer, String, Text, false
from sqlalchemy.orm import Mapped, mapped_column

from naezlo.db import Base, TimestampMixin, UUIDPrimaryKeyMixin, value_enum
from naezlo.models.background import BackgroundColumns, one_background


class ListMode(enum.StrEnum):
    """Who works on a list: only people, only AI agents, or both."""

    HUMAN_ONLY = "human_only"
    AI_ONLY = "ai_only"
    MIXED = "mixed"


class NewItemsAt(enum.StrEnum):
    """Where a new item of a list goes: after the last one, or before the first one."""

    BOTTOM = "bottom"
    TOP = "top"


class TodoList(BackgroundColumns, UUIDPrimaryKeyMixin, TimestampMixin, Base):
    __tablename__ = "todo_lists"
    __table_args__ = (Index("ix_todo_lists_project_id", "project_id"), one_background())

    project_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("projects.id", ondelete="CASCADE"))
    name: Mapped[str] = mapped_column(String(200))
    description: Mapped[str | None] = mapped_column(Text)
    mode: Mapped[ListMode] = mapped_column(value_enum(ListMode, "list_mode"))
    # When set, an item can only be completed by its assignee: someone picks an item up (or
    # is given it) before working on it, so a person and an agent never do the same item.
    assignment_required: Mapped[bool] = mapped_column(
        Boolean, default=False, server_default=false()
    )
    # Where a new item goes, whoever adds it (the UI, the API or an agent).
    new_items_at: Mapped[NewItemsAt] = mapped_column(
        value_enum(NewItemsAt, "new_items_at"),
        default=NewItemsAt.BOTTOM,
        server_default=NewItemsAt.BOTTOM.value,
    )
    # Order of the lists within their project, lowest first. Not necessarily gap-free.
    position: Mapped[int] = mapped_column(Integer)
    # The user who created the list; empty when that user no longer exists.
    created_by: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL")
    )
    # The list's own background, over the project's; none: the list follows its project, also
    # in whether people may choose their own. With its own background, this says whether they
    # may.
    allow_personal_background: Mapped[bool] = mapped_column(
        Boolean, default=False, server_default=false()
    )
