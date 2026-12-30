"""add feedback

Revision ID: 4fcc1cc2362c
Revises: cc7aea7bd936
Create Date: 2026-12-30 22:46:18.143475
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "4fcc1cc2362c"
down_revision: str | Sequence[str] | None = "cc7aea7bd936"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "feedback",
        sa.Column("organization_id", sa.Uuid(), nullable=False),
        # principal_kind exists already (project_grants made it).
        sa.Column(
            "created_by_kind",
            postgresql.ENUM("user", "agent", name="principal_kind", create_type=False),
            nullable=False,
        ),
        sa.Column("created_by_id", sa.Uuid(), nullable=False),
        sa.Column("author_name", sa.String(length=200), nullable=False),
        sa.Column("client_name", sa.String(length=200), nullable=True),
        sa.Column(
            "scope_kind", sa.Enum("none", "project", "list", name="feedback_scope"), nullable=False
        ),
        sa.Column("text", sa.Text(), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.CheckConstraint(
            "char_length(text) BETWEEN 1 AND 4000", name=op.f("ck_feedback_text_length")
        ),
        sa.ForeignKeyConstraint(
            ["organization_id"],
            ["organizations.id"],
            name=op.f("fk_feedback_organization_id_organizations"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_feedback")),
    )
    op.create_index(
        "ix_feedback_created_by_created_at",
        "feedback",
        ["created_by_kind", "created_by_id", "created_at"],
        unique=False,
    )
    op.create_index(
        op.f("ix_feedback_organization_id"), "feedback", ["organization_id"], unique=False
    )


def downgrade() -> None:
    op.drop_index(op.f("ix_feedback_organization_id"), table_name="feedback")
    op.drop_index("ix_feedback_created_by_created_at", table_name="feedback")
    op.drop_table("feedback")
    sa.Enum(name="feedback_scope").drop(op.get_bind())
