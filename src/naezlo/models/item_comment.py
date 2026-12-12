"""Comments on items: the log of progress, questions and decisions about one item."""

import uuid
from datetime import datetime

from sqlalchemy import CheckConstraint, DateTime, ForeignKey, Index, String, Text, func
from sqlalchemy.orm import Mapped, mapped_column

from naezlo.db import Base, UUIDPrimaryKeyMixin, value_enum
from naezlo.models.project_grant import PrincipalKind


class ItemComment(UUIDPrimaryKeyMixin, Base):
    """One comment by a user or an agent on an item. Comments are only added and deleted,
    never edited (`naezlo.services.comments`)."""

    __tablename__ = "item_comments"
    __table_args__ = (
        Index("ix_item_comments_item_id_created_at", "item_id", "created_at"),
        CheckConstraint("char_length(text) BETWEEN 1 AND 10000", name="text_length"),
    )

    item_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("items.id", ondelete="CASCADE"))
    # The author is a user or an agent, so the id has no foreign key (like `Item.created_by_*`).
    created_by_kind: Mapped[PrincipalKind] = mapped_column(
        value_enum(PrincipalKind, "principal_kind")
    )
    created_by_id: Mapped[uuid.UUID]
    # The author's name when they wrote it: what a comment shows once they are gone.
    author_name: Mapped[str] = mapped_column(String(200))
    text: Mapped[str] = mapped_column(Text)
    # The agent session that wrote the comment (free text, like `Item.agent_session`).
    agent_session: Mapped[str | None] = mapped_column(String(500))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
