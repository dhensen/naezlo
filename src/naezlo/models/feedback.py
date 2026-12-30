"""Feedback about the MCP tools, from the agents that use them to the people who run this server."""

import enum
import uuid
from datetime import datetime

from sqlalchemy import CheckConstraint, DateTime, ForeignKey, Index, String, Text, func
from sqlalchemy.orm import Mapped, mapped_column

from naezlo.db import Base, UUIDPrimaryKeyMixin, value_enum
from naezlo.models.project_grant import PrincipalKind


class FeedbackScope(enum.StrEnum):
    """What the address of the sender's connection limited it to (`naezlo.mcp_scope`)."""

    NONE = "none"
    PROJECT = "project"
    LIST = "list"


class Feedback(UUIDPrimaryKeyMixin, Base):
    """One report. Feedback is only added, never edited (`naezlo.services.feedback`)."""

    __tablename__ = "feedback"
    __table_args__ = (
        # For the limit per sender.
        Index(
            "ix_feedback_created_by_created_at", "created_by_kind", "created_by_id", "created_at"
        ),
        CheckConstraint("char_length(text) BETWEEN 1 AND 4000", name="text_length"),
    )

    organization_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("organizations.id", ondelete="CASCADE"), index=True
    )
    # The author has no foreign key (like `ItemComment.created_by_*`): the feedback stays when
    # the agent is deleted, with the name it had.
    created_by_kind: Mapped[PrincipalKind] = mapped_column(
        value_enum(PrincipalKind, "principal_kind")
    )
    created_by_id: Mapped[uuid.UUID]
    author_name: Mapped[str] = mapped_column(String(200))
    # The tool the agent runs in, as its OAuth client registered itself ("Claude Code").
    client_name: Mapped[str | None] = mapped_column(String(200))
    scope_kind: Mapped[FeedbackScope] = mapped_column(value_enum(FeedbackScope, "feedback_scope"))
    text: Mapped[str] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
