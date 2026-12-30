"""Who is calling and a database session, for MCP tool handlers.

    async with agent_context() as ctx:   # `agent_context` is what `register_tools` receives
        ctx.principal  # the agent the bearer token acts as
        ctx.session    # one transaction for this tool call

The bearer token is checked on every HTTP request by `AgentTokenVerifier`, before the SDK
runs a tool; the tool reads the result from the SDK's request context.
"""

from collections.abc import AsyncGenerator, Callable
from contextlib import AbstractAsyncContextManager, asynccontextmanager
from dataclasses import dataclass
from typing import Protocol

from mcp.server.auth.middleware.auth_context import get_access_token
from mcp.server.auth.provider import AccessToken
from mcp.server.mcpserver.exceptions import ToolError
from sqlalchemy import Select, select
from sqlalchemy.ext.asyncio import AsyncSession

from naezlo.config import Settings
from naezlo.db import SessionScope
from naezlo.errors import AppError, NotFoundError
from naezlo.mailer import Mailer
from naezlo.mcp_scope import McpScope, McpScopeKind, current_mcp_scope
from naezlo.models import Project, TodoList
from naezlo.permissions import accessible_lists, effective_project_role, list_access
from naezlo.principals import Principal
from naezlo.services.oauth import MCP_SCOPE
from naezlo.services.oauth_tokens import resolve_token_bearer


class AgentAccessToken(AccessToken):
    """The SDK's access token plus the agent it resolved to and the client it was issued to."""

    principal: Principal
    client_name: str | None


class AgentTokenVerifier:
    """The SDK's `TokenVerifier`: a bearer token is valid when it resolves to an agent."""

    def __init__(self, session_scope: SessionScope) -> None:
        self._session_scope = session_scope

    async def verify_token(self, token: str) -> AccessToken | None:
        async with self._session_scope() as session:
            bearer = await resolve_token_bearer(session, token)
        if bearer is None:
            return None
        principal = bearer.principal
        return AgentAccessToken(
            token=token,
            # The SDK only uses these two to name the caller; the agent is who is calling.
            client_id=str(principal.id),
            subject=str(principal.id),
            scopes=[MCP_SCOPE],
            principal=principal,
            client_name=bearer.client_name,
        )


@dataclass(frozen=True)
class AgentContext:
    principal: Principal
    session: AsyncSession
    # For the links the tools give (`settings.item_url`).
    settings: Settings
    # The project or list the connection's address limits it to (`naezlo.mcp_scope`).
    scope: McpScope | None = None
    # The name of the OAuth client the agent runs in, such as "Claude Code".
    client_name: str | None = None
    # None while no email can be sent.
    mailer: Mailer | None = None

    def reaches(self, todo_list: TodoList) -> bool:
        """Whether the list is inside the connection's constraint (not whether the agent may
        see it: that is `list_access`)."""
        match self.scope:
            case None:
                return True
            case McpScope(kind=McpScopeKind.PROJECT, id=project_id):
                return todo_list.project_id == project_id
            case McpScope(id=list_id):
                return todo_list.id == list_id

    def narrow(self, query: Select[TodoList]) -> Select[TodoList]:
        """A query for lists, limited to the connection's constraint."""
        match self.scope:
            case None:
                return query
            case McpScope(kind=McpScopeKind.PROJECT, id=project_id):
                return query.where(TodoList.project_id == project_id)
            case McpScope(id=list_id):
                return query.where(TodoList.id == list_id)

    @property
    def lists_hint(self) -> str:
        """Where to find the lists, for a not-found message."""
        match self.scope:
            case None:
                return "Call list_lists for the lists you can use."
            case McpScope(kind=McpScopeKind.PROJECT, id=project_id):
                return (
                    f"This connection only reaches the lists of project {project_id}: "
                    "call list_lists for them."
                )
            case McpScope(id=list_id):
                return f"This connection only reaches list {list_id}: call get_list with it."


async def project_reachable(session: AsyncSession, principal: Principal, project: Project) -> bool:
    """Whether the project exists for the agent: it has a role on it or sees a list in it
    (the rule of the HTTP list index)."""
    if await effective_project_role(session, principal, project) is not None:
        return True
    in_project = accessible_lists(principal).where(TodoList.project_id == project.id)
    return await session.scalar(select(in_project.exists())) or False


async def _require_scope(session: AsyncSession, principal: Principal, scope: McpScope) -> None:
    """The error of every tool call when the constraint names nothing the agent can see."""
    if scope.kind is McpScopeKind.PROJECT:
        project = await session.get(Project, scope.id)
        found = project is not None and await project_reachable(session, principal, project)
    else:
        todo_list = await session.get(TodoList, scope.id)
        found = todo_list is not None and (
            await list_access(
                session,
                principal,
                todo_list,
                await session.get_one(Project, todo_list.project_id),
            )
            is not None
        )
    if not found:
        raise NotFoundError(
            f"This connection is limited to {scope.kind} {scope.id} (its address ends in "
            f"{scope.path}), and that {scope.kind} does not exist or you have no access to "
            f"it. Ask a person to check the address in your MCP settings or to share the "
            f"{scope.kind} with you."
        )


def current_token() -> AgentAccessToken:
    """The token of the current MCP request, with its agent."""
    token = get_access_token()
    if not isinstance(token, AgentAccessToken):
        # Not reachable over HTTP: the endpoint answers 401 before a tool runs.
        raise RuntimeError("MCP tool called without an authenticated agent")
    return token


# What a tool module gets to open its context: `async with agent_context() as ctx`.
class AgentContextFactory(Protocol):
    def __call__(
        self, *, scope_must_exist: bool = True
    ) -> AbstractAsyncContextManager[AgentContext]: ...


def agent_context_factory(
    session_scope: SessionScope, settings: Settings, current_mailer: Callable[[], Mailer | None]
) -> AgentContextFactory:
    @asynccontextmanager
    async def agent_context(*, scope_must_exist: bool = True) -> AsyncGenerator[AgentContext]:
        """The calling agent and a session whose transaction is committed when the block
        ends and rolled back when it raises. An `AppError` raised inside the block becomes
        the SDK's `ToolError` with the same message. `scope_must_exist=False` is for a tool
        that reads no project or list: it also works on an address the agent cannot see."""
        token = current_token()
        scope = current_mcp_scope()
        try:
            async with session_scope() as session:
                if scope is not None and scope_must_exist:
                    await _require_scope(session, token.principal, scope)
                yield AgentContext(
                    principal=token.principal,
                    session=session,
                    settings=settings,
                    scope=scope,
                    client_name=token.client_name,
                    mailer=current_mailer(),
                )
        except AppError as error:
            # An error the services and the permission service raise on purpose (not found,
            # not allowed, conflict): the agent gets its message as the tool's error. The
            # transaction is rolled back by now. Anything else is a crash, which the SDK
            # logs and reports without details.
            raise ToolError(error.detail) from error

    return agent_context
