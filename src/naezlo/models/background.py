"""Backgrounds of projects and lists: a colour or gradient from a fixed palette, or an image
that a member of the organization uploaded (see `naezlo.services.backgrounds`)."""

import enum
import uuid
from datetime import datetime

from sqlalchemy import (
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    LargeBinary,
    String,
    UniqueConstraint,
    func,
)
from sqlalchemy.orm import Mapped, mapped_column

from naezlo.db import Base, TimestampMixin, UUIDPrimaryKeyMixin, value_enum
from naezlo.models.project_grant import PrincipalKind


class BackgroundPreset(enum.StrEnum):
    """The palette. The frontend draws each one (`frontend/src/backgrounds/presets.ts` and the
    `backdrop-<id>` classes in `index.css`), in a light and a dark version. The database keeps
    the id as text, so a new colour needs no migration."""

    SKY = "sky"
    MINT = "mint"
    SAND = "sand"
    ROSE = "rose"
    LAVENDER = "lavender"
    PEACH = "peach"
    SAGE = "sage"
    STONE = "stone"
    DAWN_GRADIENT = "dawn-gradient"
    SUNSET_GRADIENT = "sunset-gradient"
    OCEAN_GRADIENT = "ocean-gradient"
    MEADOW_GRADIENT = "meadow-gradient"
    BERRY_GRADIENT = "berry-gradient"
    DUSK_GRADIENT = "dusk-gradient"


class BackgroundImage(UUIDPrimaryKeyMixin, Base):
    """An uploaded PNG, JPEG or WebP image. It belongs to an organization, whose members may
    read it. Never changed: a new upload is a new id, so the image can be cached forever."""

    __tablename__ = "background_images"
    __table_args__ = (
        Index("ix_background_images_organization_id", "organization_id"),
        CheckConstraint("size = octet_length(data)", name="size_matches"),
    )

    organization_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("organizations.id", ondelete="CASCADE")
    )
    # Only loaded when the image is served.
    data: Mapped[bytes] = mapped_column(LargeBinary, deferred=True)
    content_type: Mapped[str] = mapped_column(String(40))
    size: Mapped[int] = mapped_column(Integer)
    sha256: Mapped[str] = mapped_column(String(64))
    # Who uploaded it: a user (or later an agent), without a foreign key (like `Item.created_by_*`).
    created_by_kind: Mapped[PrincipalKind] = mapped_column(
        value_enum(PrincipalKind, "principal_kind")
    )
    created_by_id: Mapped[uuid.UUID]
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class BackgroundColumns:
    """A background in two columns: a preset id or an image, never both; neither is none."""

    background_preset: Mapped[str | None] = mapped_column(String(40))
    background_image_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("background_images.id", ondelete="SET NULL")
    )


def one_background() -> CheckConstraint:
    """The check every table with `BackgroundColumns` needs."""
    return CheckConstraint(
        "background_preset IS NULL OR background_image_id IS NULL", name="one_background"
    )


class _PersonalBackground(BackgroundColumns, UUIDPrimaryKeyMixin, TimestampMixin):
    """A person's own background for a project or a list, where its editors allow that. A row
    without a preset and without an image is "no background" by choice."""

    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    # A personal image that is gone takes the choice with it: back to the shared one.
    background_image_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("background_images.id", ondelete="CASCADE")
    )


class ProjectBackgroundChoice(_PersonalBackground, Base):
    __tablename__ = "project_background_choices"
    __table_args__ = (
        UniqueConstraint("user_id", "project_id"),
        Index("ix_project_background_choices_project_id", "project_id"),
        one_background(),
    )

    project_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("projects.id", ondelete="CASCADE"))


class ListBackgroundChoice(_PersonalBackground, Base):
    __tablename__ = "list_background_choices"
    __table_args__ = (
        UniqueConstraint("user_id", "list_id"),
        Index("ix_list_background_choices_list_id", "list_id"),
        one_background(),
    )

    list_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("todo_lists.id", ondelete="CASCADE"))
