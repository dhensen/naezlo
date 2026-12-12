"""Path constraints of the MCP endpoint: what part of the organization a connection sees.

    /mcp                  everything the agent can access in its organization
    /mcp/p/<project_id>   only the lists of that project
    /mcp/l/<list_id>      only that list

A constraint only narrows: permissions stay the agent's, and every path takes the same
tokens. This module is plain data, so the OAuth services can use it without importing the
MCP server; `naezlo.mcp_server.scoped` applies it to requests and tools.
"""

import re
import uuid
from collections.abc import Generator
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass
from enum import StrEnum

from naezlo.config import Settings

MCP_PATH = "/mcp"
_PROTECTED_RESOURCE_METADATA = "/.well-known/oauth-protected-resource"
_UUID = r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}"
_SCOPED_PATH = re.compile(rf"{MCP_PATH}/(p|l)/({_UUID})")


class McpScopeKind(StrEnum):
    PROJECT = "project"
    LIST = "list"


_SEGMENTS = {McpScopeKind.PROJECT: "p", McpScopeKind.LIST: "l"}


@dataclass(frozen=True)
class McpScope:
    """One project or one list that a connection is limited to."""

    kind: McpScopeKind
    id: uuid.UUID

    @property
    def path(self) -> str:
        return f"{MCP_PATH}/{_SEGMENTS[self.kind]}/{self.id}"


def parse_mcp_path(path: str) -> McpScope | None:
    """The scope of an MCP path: None for `/mcp`. ValueError for any other path."""
    if path == MCP_PATH:
        return None
    match = _SCOPED_PATH.fullmatch(path)
    if match is None:
        raise ValueError(f"not an MCP path: {path}")
    segment, scope_id = match.groups()
    kind = McpScopeKind.PROJECT if segment == "p" else McpScopeKind.LIST
    return McpScope(kind, uuid.UUID(scope_id))


def mcp_url(settings: Settings, scope: McpScope | None) -> str:
    """The address of the MCP endpoint with this constraint: the OAuth resource (RFC 8707)."""
    return settings.mcp_resource_url if scope is None else f"{settings.oauth_issuer}{scope.path}"


def resource_metadata_url(settings: Settings, scope: McpScope | None) -> str:
    """Where the RFC 9728 metadata of that resource is: the well-known path plus its path."""
    path = MCP_PATH if scope is None else scope.path
    return f"{settings.oauth_issuer}{_PROTECTED_RESOURCE_METADATA}{path}"


def canonical_mcp_resource(settings: Settings, resource: str) -> str:
    """The RFC 8707 `resource` of an authorization or token request as it is stored: the MCP
    endpoint or one of its constrained paths, without a trailing slash. ValueError when it
    names anything else."""
    resource = resource.rstrip("/")
    if resource == settings.mcp_resource_url:
        return resource
    prefix = settings.oauth_issuer
    if resource.startswith(f"{prefix}{MCP_PATH}/"):
        return mcp_url(settings, parse_mcp_path(resource.removeprefix(prefix)))
    raise ValueError(resource)


def resource_requirement(settings: Settings) -> str:
    """What an OAuth error says when `canonical_mcp_resource` refuses a resource."""
    base = settings.mcp_resource_url
    return f"resource must be {base}, {base}/p/<project id> or {base}/l/<list id>"


# The constraint of the MCP request being handled; set by `naezlo.mcp_server.scoped`.
_current_scope: ContextVar[McpScope | None] = ContextVar("mcp_scope", default=None)


def current_mcp_scope() -> McpScope | None:
    return _current_scope.get()


@contextmanager
def mcp_scope_of_request(scope: McpScope | None) -> Generator[None]:
    """Set the constraint for what runs inside the block (and the tasks it starts)."""
    token = _current_scope.set(scope)
    try:
        yield
    finally:
        _current_scope.reset(token)
