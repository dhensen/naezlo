"""add list new_items_at

Revision ID: 0a44da8062d8
Revises: 9e46c0cacb9f
Create Date: 2026-12-12 17:14:48.001067
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0a44da8062d8"
down_revision: str | Sequence[str] | None = "9e46c0cacb9f"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    new_items_at = sa.Enum("bottom", "top", name="new_items_at")
    new_items_at.create(op.get_bind())
    op.add_column(
        "todo_lists",
        sa.Column(
            "new_items_at",
            postgresql.ENUM("bottom", "top", name="new_items_at", create_type=False),
            server_default="bottom",
            nullable=False,
        ),
    )


def downgrade() -> None:
    op.drop_column("todo_lists", "new_items_at")
    sa.Enum(name="new_items_at").drop(op.get_bind())
