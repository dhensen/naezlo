"""HTTP API routers, all under `/api`."""

from fastapi import APIRouter

from naezlo.api import (
    agents,
    audit,
    auth,
    backgrounds,
    comments,
    config,
    imports,
    invitations,
    items,
    list_grants,
    lists,
    live,
    me,
    members,
    oauth,
    orgs,
    project_grants,
    projects,
)

api_router = APIRouter(prefix="/api")
api_router.include_router(auth.router)
api_router.include_router(config.router)
api_router.include_router(me.router)
api_router.include_router(orgs.router)
api_router.include_router(members.router)
api_router.include_router(invitations.router)
api_router.include_router(invitations.invitees_router)
api_router.include_router(agents.router)
api_router.include_router(projects.org_router)
api_router.include_router(projects.router)
api_router.include_router(project_grants.router)
api_router.include_router(lists.org_router)
api_router.include_router(lists.project_router)
api_router.include_router(lists.router)
api_router.include_router(list_grants.router)
api_router.include_router(items.list_router)
api_router.include_router(items.router)
api_router.include_router(items.assignees_router)
api_router.include_router(comments.item_router)
api_router.include_router(comments.router)
api_router.include_router(audit.project_router)
api_router.include_router(audit.list_router)
api_router.include_router(backgrounds.org_router)
api_router.include_router(backgrounds.router)
api_router.include_router(imports.org_router)
api_router.include_router(imports.project_router)
api_router.include_router(live.router)
api_router.include_router(oauth.router)

__all__ = ["api_router"]
