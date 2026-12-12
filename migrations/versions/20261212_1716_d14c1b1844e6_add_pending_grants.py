"""add pending grants

Revision ID: d14c1b1844e6
Revises: 9e46c0cacb9f
Create Date: 2026-12-12 17:16:16.054673
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "d14c1b1844e6"
down_revision: str | Sequence[str] | None = "9e46c0cacb9f"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "pending_project_grants",
        sa.Column("project_id", sa.Uuid(), nullable=False),
        sa.Column("invitation_id", sa.Uuid(), nullable=False),
        # The role types exist already (project_grants, list_grants).
        sa.Column(
            "role",
            postgresql.ENUM("viewer", "editor", "admin", name="project_role", create_type=False),
            nullable=False,
        ),
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(
            ["invitation_id"],
            ["invitations.id"],
            name=op.f("fk_pending_project_grants_invitation_id_invitations"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["project_id"],
            ["projects.id"],
            name=op.f("fk_pending_project_grants_project_id_projects"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_pending_project_grants")),
        sa.UniqueConstraint(
            "project_id",
            "invitation_id",
            name=op.f("uq_pending_project_grants_project_id_invitation_id"),
        ),
    )
    op.create_index(
        "ix_pending_project_grants_invitation_id",
        "pending_project_grants",
        ["invitation_id"],
        unique=False,
    )
    op.create_table(
        "pending_list_grants",
        sa.Column("list_id", sa.Uuid(), nullable=False),
        sa.Column("invitation_id", sa.Uuid(), nullable=False),
        sa.Column(
            "role",
            postgresql.ENUM(
                "none", "viewer", "editor", "admin", name="list_role", create_type=False
            ),
            nullable=False,
        ),
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(
            ["invitation_id"],
            ["invitations.id"],
            name=op.f("fk_pending_list_grants_invitation_id_invitations"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["list_id"],
            ["todo_lists.id"],
            name=op.f("fk_pending_list_grants_list_id_todo_lists"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_pending_list_grants")),
        sa.UniqueConstraint(
            "list_id", "invitation_id", name=op.f("uq_pending_list_grants_list_id_invitation_id")
        ),
    )
    op.create_index(
        "ix_pending_list_grants_invitation_id",
        "pending_list_grants",
        ["invitation_id"],
        unique=False,
    )


def downgrade() -> None:
    op.drop_index("ix_pending_list_grants_invitation_id", table_name="pending_list_grants")
    op.drop_table("pending_list_grants")
    op.drop_index("ix_pending_project_grants_invitation_id", table_name="pending_project_grants")
    op.drop_table("pending_project_grants")
    # project_role and list_role stay: the normal grants use them.
