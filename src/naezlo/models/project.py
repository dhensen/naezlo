"""Projects: a project belongs to one organization and groups related lists."""

import uuid

from sqlalchemy import Boolean, ForeignKey, Index, String, Text, false
from sqlalchemy.orm import Mapped, mapped_column

from naezlo.db import Base, TimestampMixin, UUIDPrimaryKeyMixin
from naezlo.models.background import BackgroundColumns, one_background


class Project(BackgroundColumns, UUIDPrimaryKeyMixin, TimestampMixin, Base):
    __tablename__ = "projects"
    __table_args__ = (Index("ix_projects_organization_id", "organization_id"), one_background())

    organization_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("organizations.id", ondelete="CASCADE")
    )
    name: Mapped[str] = mapped_column(String(200))
    description: Mapped[str | None] = mapped_column(Text)
    # The user who created the project; empty when that user no longer exists.
    created_by: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL")
    )
    # The background (`BackgroundColumns`) is what everyone sees; with this on, each person
    # may choose their own for the project's page instead.
    allow_personal_background: Mapped[bool] = mapped_column(
        Boolean, default=False, server_default=false()
    )
