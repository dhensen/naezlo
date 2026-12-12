"""add item comments

Revision ID: 241d4caf7b5d
Revises: 9e46c0cacb9f
Create Date: 2026-12-12 17:15:52.771040
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "241d4caf7b5d"
down_revision: str | Sequence[str] | None = "9e46c0cacb9f"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "item_comments",
        sa.Column("item_id", sa.Uuid(), nullable=False),
        # principal_kind exists already (project_grants made it).
        sa.Column(
            "created_by_kind",
            postgresql.ENUM("user", "agent", name="principal_kind", create_type=False),
            nullable=False,
        ),
        sa.Column("created_by_id", sa.Uuid(), nullable=False),
        sa.Column("author_name", sa.String(length=200), nullable=False),
        sa.Column("text", sa.Text(), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.CheckConstraint(
            "char_length(text) BETWEEN 1 AND 10000", name=op.f("ck_item_comments_text_length")
        ),
        sa.ForeignKeyConstraint(
            ["item_id"],
            ["items.id"],
            name=op.f("fk_item_comments_item_id_items"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_item_comments")),
    )
    op.create_index(
        "ix_item_comments_item_id_created_at",
        "item_comments",
        ["item_id", "created_at"],
        unique=False,
    )


def downgrade() -> None:
    op.drop_index("ix_item_comments_item_id_created_at", table_name="item_comments")
    op.drop_table("item_comments")
