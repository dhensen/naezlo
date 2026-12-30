"""Builds the SDK's `MCPServer` and its ASGI app for one FastAPI app."""

from collections.abc import Callable
from urllib.parse import urlsplit

from mcp.server.auth.settings import AuthSettings
from mcp.server.mcpserver import MCPServer
from mcp.server.transport_security import TransportSecuritySettings
from starlette.types import ASGIApp

from naezlo.config import Settings
from naezlo.db import SessionScope
from naezlo.mailer import Mailer
from naezlo.mcp_scope import MCP_PATH
from naezlo.mcp_server.context import AgentTokenVerifier, agent_context_factory
from naezlo.mcp_server.scoped import ScopedEndpoint, ScopedMCPServer
from naezlo.mcp_server.tools import register_tools
from naezlo.services.oauth import MCP_SCOPE

# What `create_app` routes to the MCP app: the endpoint and its constrained paths
# (`naezlo.mcp_scope`); the ids are UUIDs in their canonical, lower-case form.
MCP_PATHS = (MCP_PATH, f"{MCP_PATH}/p/{{scope_id:uuid}}", f"{MCP_PATH}/l/{{scope_id:uuid}}")

_LOCAL_HOSTS = ("localhost", "127.0.0.1", "[::1]")


def create_mcp_server(
    settings: Settings, session_scope: SessionScope, current_mailer: Callable[[], Mailer | None]
) -> MCPServer:
    """A new server per app: its session manager can be started only once.

    `session_scope` opens a database session with its transaction; the token check and
    every tool call use one each. `current_mailer` is asked on every tool call.
    """
    server = ScopedMCPServer(
        settings.app_name,
        instructions=(
            "Todo lists shared by people and AI agents. You act as one agent and see only "
            "the lists that agent was given access to. Before you start working on an item, "
            "call claim_item so that people and other agents see it is taken; leave items "
            "alone that are assigned to someone else (to suggest that one is done, add a "
            "comment to it). That also holds when someone asks you in chat for work that an "
            "open item describes. Record progress and questions as comments (add_comment), "
            "not in the notes. "
            "When these tools got in your way (one you needed is missing, a description or an "
            "error misled you, you had to work around something), report it with send_feedback: "
            "what you tried to do, what happened and what would have helped. "
            "An unassigned item that you know is done may be claimed and "
            "completed: pass a comment that says how you know. "
            "Pass session to claim_item (and to add_comment and complete_item) when you know "
            "it: something a person can use to find and resume your session later, such as "
            "`claude --resume <session id>` with the machine and the working directory for "
            'Claude Code ("claude --resume 8a5a44fc-0c1e-4b7a-9f3e-2d6c1a0b5e7f in ~/work/app '
            'on laptop"), or the URL of a cloud session. Never put secrets in it.'
        ),
        token_verifier=AgentTokenVerifier(session_scope),
        # This app is a resource server here; its own OAuth endpoints (api/oauth.py) are the
        # authorization server. The 401 challenge points to the metadata built from this URL.
        auth=AuthSettings.model_validate(
            {
                "issuer_url": settings.oauth_issuer,
                "resource_server_url": settings.mcp_resource_url,
                "required_scopes": [MCP_SCOPE],
                # The token store only holds tokens issued for this endpoint, so there is
                # no other audience to refuse (and `resource` may be null on a token).
                "validate_token_resource": False,
            }
        ),
    )
    register_tools(server, agent_context_factory(session_scope, settings, current_mailer))
    return server


def transport_security(settings: Settings) -> TransportSecuritySettings:
    """Only answer requests addressed to the public host (DNS rebinding protection).

    Outside production the loopback names are allowed too, for a server run on a laptop.
    """
    public = urlsplit(settings.public_base_url)
    hosts = [public.netloc]
    origins = [f"{public.scheme}://{public.netloc}"]
    if settings.environment != "production":
        hosts += [f"{host}:*" for host in _LOCAL_HOSTS]
        origins += [f"http://{host}:*" for host in _LOCAL_HOSTS]
    return TransportSecuritySettings(allowed_hosts=hosts, allowed_origins=origins)


def mcp_asgi_app(server: MCPServer, settings: Settings) -> ASGIApp:
    """The ASGI app that serves `MCP_PATHS`. The caller runs `server.session_manager.run()`
    in its lifespan; a sub-application's own lifespan never runs.

    Stateless with JSON responses: every request stands alone and carries the bearer token,
    so nothing is kept in memory between requests and any worker can answer.
    """
    sdk_app = server.streamable_http_app(
        streamable_http_path=MCP_PATH,
        stateless_http=True,
        json_response=True,
        transport_security=transport_security(settings),
    )
    return ScopedEndpoint(sdk_app, settings)
