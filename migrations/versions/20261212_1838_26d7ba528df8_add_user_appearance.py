"""add user appearance

Revision ID: 26d7ba528df8
Revises: 308d8051f1e3
Create Date: 2026-12-12 18:38:43.144834
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "26d7ba528df8"
down_revision: str | Sequence[str] | None = "308d8051f1e3"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    # `add_column` does not create an enum type the way `create_table` does.
    sa.Enum("system", "light", "dark", name="theme").create(op.get_bind())
    sa.Enum("blue", "violet", "teal", "green", "orange", "rose", name="accent").create(
        op.get_bind()
    )
    op.add_column(
        "users",
        sa.Column(
            "theme",
            sa.Enum("system", "light", "dark", name="theme"),
            server_default="system",
            nullable=False,
        ),
    )
    op.add_column(
        "users",
        sa.Column(
            "accent",
            sa.Enum("blue", "violet", "teal", "green", "orange", "rose", name="accent"),
            server_default="blue",
            nullable=False,
        ),
    )


def downgrade() -> None:
    op.drop_column("users", "accent")
    op.drop_column("users", "theme")
    sa.Enum(name="accent").drop(op.get_bind())
    sa.Enum(name="theme").drop(op.get_bind())
