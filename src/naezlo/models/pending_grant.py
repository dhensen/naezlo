"""Pending grants: a project or list role for someone who is invited but has not signed in yet.

They wait on the invitation and become normal grants (`ProjectGrant`, `ListGrant`) for the new
member when the invitation is accepted at sign-in. Revoking the invitation drops them.
"""

import uuid

from sqlalchemy import ForeignKey, Index, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from naezlo.db import Base, TimestampMixin, UUIDPrimaryKeyMixin, value_enum
from naezlo.models.list_grant import ListRole
from naezlo.models.project_grant import ProjectRole


class PendingProjectGrant(UUIDPrimaryKeyMixin, TimestampMixin, Base):
    __tablename__ = "pending_project_grants"
    __table_args__ = (
        UniqueConstraint("project_id", "invitation_id"),
        Index("ix_pending_project_grants_invitation_id", "invitation_id"),
    )

    project_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("projects.id", ondelete="CASCADE"))
    invitation_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("invitations.id", ondelete="CASCADE")
    )
    role: Mapped[ProjectRole] = mapped_column(value_enum(ProjectRole, "project_role"))


class PendingListGrant(UUIDPrimaryKeyMixin, TimestampMixin, Base):
    __tablename__ = "pending_list_grants"
    __table_args__ = (
        UniqueConstraint("list_id", "invitation_id"),
        Index("ix_pending_list_grants_invitation_id", "invitation_id"),
    )

    list_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("todo_lists.id", ondelete="CASCADE"))
    invitation_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("invitations.id", ondelete="CASCADE")
    )
    role: Mapped[ListRole] = mapped_column(value_enum(ListRole, "list_role"))
