"""add list display

Revision ID: c079763bdfb7
Revises: c284038e8b7f
Create Date: 2026-12-05 14:13:25.049544
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "c079763bdfb7"
down_revision: str | Sequence[str] | None = "c284038e8b7f"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    # add_column does not create the enum type itself.
    display = postgresql.ENUM("standard", "dyslexia", "focus", name="list_display")
    display.create(op.get_bind())
    op.add_column(
        "todo_lists",
        sa.Column(
            "display",
            postgresql.ENUM(name="list_display", create_type=False),
            server_default="standard",
            nullable=False,
        ),
    )


def downgrade() -> None:
    op.drop_column("todo_lists", "display")
    sa.Enum(name="list_display").drop(op.get_bind())
