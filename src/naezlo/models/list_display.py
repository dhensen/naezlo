"""List displays: how one person wants a list's page shown to them."""

import enum
import uuid

from sqlalchemy import ForeignKey, Index, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from naezlo.db import Base, TimestampMixin, UUIDPrimaryKeyMixin, value_enum


class ListDisplay(enum.StrEnum):
    """How a list's page shows its items: the usual way, set for easy reading (dyslexia),
    or one item at a time (focus, for people with AD(H)D). It changes nothing about the
    items themselves, and nothing for anyone else or for agents."""

    STANDARD = "standard"
    DYSLEXIA = "dyslexia"
    FOCUS = "focus"


class ListDisplayChoice(UUIDPrimaryKeyMixin, TimestampMixin, Base):
    """A user's display of one list. Without a row the list is shown the standard way."""

    __tablename__ = "list_display_choices"
    __table_args__ = (
        UniqueConstraint("user_id", "list_id"),
        Index("ix_list_display_choices_list_id", "list_id"),
    )

    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    list_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("todo_lists.id", ondelete="CASCADE"))
    display: Mapped[ListDisplay] = mapped_column(value_enum(ListDisplay, "list_display"))
