"""Users: the humans who sign in."""

import enum

from sqlalchemy import CheckConstraint, String
from sqlalchemy.orm import Mapped, mapped_column, validates

from naezlo.db import Base, TimestampMixin, UUIDPrimaryKeyMixin, value_enum


class Theme(enum.StrEnum):
    """Light or dark, or whatever the device is set to (`system`)."""

    SYSTEM = "system"
    LIGHT = "light"
    DARK = "dark"


class Accent(enum.StrEnum):
    """The colour of what is pressed and selected. Blue is the logo's."""

    BLUE = "blue"
    VIOLET = "violet"
    TEAL = "teal"
    GREEN = "green"
    ORANGE = "orange"
    ROSE = "rose"


class User(UUIDPrimaryKeyMixin, TimestampMixin, Base):
    __tablename__ = "users"
    __table_args__ = (
        # The model lowercases on assignment; the database refuses anything that slipped past it.
        CheckConstraint("email = lower(email)", name="email_lowercase"),
    )

    email: Mapped[str] = mapped_column(String(320), unique=True)
    name: Mapped[str] = mapped_column(String(200))
    avatar_url: Mapped[str | None] = mapped_column(String(2048))
    # Google's stable account id; empty until the user signs in with Google.
    google_sub: Mapped[str | None] = mapped_column(String(255), unique=True)
    # How the app looks to this user, on every device; nobody else sees it.
    theme: Mapped[Theme] = mapped_column(
        value_enum(Theme, "theme"), default=Theme.SYSTEM, server_default=Theme.SYSTEM.value
    )
    accent: Mapped[Accent] = mapped_column(
        value_enum(Accent, "accent"), default=Accent.BLUE, server_default=Accent.BLUE.value
    )

    @validates("email")
    def _normalize_email(self, _key: str, value: str) -> str:
        return normalize_email(value)


def normalize_email(email: str) -> str:
    """The stored form of an email address. Use it for lookups too."""
    return email.strip().lower()
