"""ORM models.

Import every model module here: Alembic's autogenerate (`migrations/env.py`) imports this
package to fill `Base.metadata`.
"""

from naezlo.models.agent import Agent
from naezlo.models.audit_event import AuditAction, AuditEvent
from naezlo.models.background import (
    BackgroundImage,
    BackgroundPreset,
    ListBackgroundChoice,
    ProjectBackgroundChoice,
)
from naezlo.models.feedback import Feedback, FeedbackScope
from naezlo.models.invitation import Invitation, InvitationRole
from naezlo.models.item import Item, ItemStatus
from naezlo.models.item_comment import ItemComment
from naezlo.models.list_display import ListDisplay, ListDisplayChoice
from naezlo.models.list_grant import ListGrant, ListRole
from naezlo.models.oauth import (
    OAuthAccessToken,
    OAuthAuthorizationCode,
    OAuthAuthorizationRequest,
    OAuthClient,
    OAuthRefreshToken,
)
from naezlo.models.organization import Membership, MembershipRole, Organization
from naezlo.models.pending_grant import PendingListGrant, PendingProjectGrant
from naezlo.models.project import Project
from naezlo.models.project_grant import PrincipalKind, ProjectGrant, ProjectRole
from naezlo.models.todo_list import ListMode, NewItemsAt, TodoList
from naezlo.models.user import Accent, Theme, User, normalize_email

__all__ = [
    "Accent",
    "Agent",
    "AuditAction",
    "AuditEvent",
    "BackgroundImage",
    "BackgroundPreset",
    "Feedback",
    "FeedbackScope",
    "Invitation",
    "InvitationRole",
    "Item",
    "ItemComment",
    "ItemStatus",
    "ListBackgroundChoice",
    "ListDisplay",
    "ListDisplayChoice",
    "ListGrant",
    "ListMode",
    "ListRole",
    "Membership",
    "MembershipRole",
    "NewItemsAt",
    "OAuthAccessToken",
    "OAuthAuthorizationCode",
    "OAuthAuthorizationRequest",
    "OAuthClient",
    "OAuthRefreshToken",
    "Organization",
    "PendingListGrant",
    "PendingProjectGrant",
    "PrincipalKind",
    "Project",
    "ProjectBackgroundChoice",
    "ProjectGrant",
    "ProjectRole",
    "Theme",
    "TodoList",
    "User",
    "normalize_email",
]
