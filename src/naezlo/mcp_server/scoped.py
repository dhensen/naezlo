"""The constrained paths of the MCP endpoint (`naezlo.mcp_scope`): `/mcp/p/<project_id>` and
`/mcp/l/<list_id>`.

`ScopedEndpoint` takes the constraint from the path, sets it for the request and hands the
request to the SDK app as one for `/mcp`. `ScopedMCPServer` hides the tools that make no
sense under the constraint, and in a project fills in their `project_id` itself. The tools
see the constraint as `AgentContext.scope`; `agent_context` refuses a call when the project or
list is not there for the agent (except for `send_feedback`, which reads neither).
"""

from typing import Any

from mcp.server.mcpserver import Context, MCPServer
from mcp.server.mcpserver.exceptions import ToolError
from mcp_types import CallToolResult, InputRequiredResult
from mcp_types import Tool as MCPTool
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from naezlo.config import Settings
from naezlo.mcp_scope import (
    MCP_PATH,
    McpScope,
    McpScopeKind,
    current_mcp_scope,
    mcp_scope_of_request,
    parse_mcp_path,
    resource_metadata_url,
)

# Tools that have nothing to do under a constraint: they only lead outside it.
HIDDEN_TOOLS = {
    McpScopeKind.PROJECT: frozenset({"list_projects"}),
    McpScopeKind.LIST: frozenset(
        {"list_projects", "list_lists", "create_list", "move_item_to_list"}
    ),
}
# Under a project constraint this argument is the project; the tools no longer show it.
PROJECT_ARGUMENT = "project_id"


def _visible(name: str, scope: McpScope | None) -> bool:
    return scope is None or name not in HIDDEN_TOOLS[scope.kind]


def _without_project(tool: MCPTool) -> MCPTool:
    schema = tool.input_schema
    properties = schema.get("properties", {})
    if PROJECT_ARGUMENT not in properties:
        return tool
    narrowed = {
        **schema,
        "properties": {key: value for key, value in properties.items() if key != PROJECT_ARGUMENT},
    }
    if "required" in schema:
        narrowed["required"] = [key for key in schema["required"] if key != PROJECT_ARGUMENT]
    return tool.model_copy(update={"input_schema": narrowed})


class ScopedMCPServer(MCPServer):
    """The SDK's server, with the tool list and the tool calls of the request's constraint."""

    async def list_tools(self) -> list[MCPTool]:
        scope = current_mcp_scope()
        tools = [tool for tool in await super().list_tools() if _visible(tool.name, scope)]
        if scope is not None and scope.kind is McpScopeKind.PROJECT:
            tools = [_without_project(tool) for tool in tools]
        return tools

    async def call_tool(
        self, name: str, arguments: dict[str, Any], context: Context[Any, Any] | None = None
    ) -> CallToolResult | InputRequiredResult:
        scope = current_mcp_scope()
        if scope is not None and not _visible(name, scope):
            raise ToolError(
                f"Unknown tool: {name}. This connection is limited to {scope.kind} {scope.id}."
            )
        if scope is not None and scope.kind is McpScopeKind.PROJECT:
            tools = await super().list_tools()
            tool = next((tool for tool in tools if tool.name == name), None)
            if tool is not None and PROJECT_ARGUMENT in tool.input_schema.get("properties", {}):
                given = arguments.get(PROJECT_ARGUMENT)
                if given is not None and str(given).lower() != str(scope.id):
                    raise ToolError(
                        f"This connection is limited to project {scope.id}: "
                        f"leave {PROJECT_ARGUMENT} out."
                    )
                arguments = {**arguments, PROJECT_ARGUMENT: str(scope.id)}
        return await super().call_tool(name, arguments, context)


class ScopedEndpoint:
    """The ASGI app for `/mcp` and its constrained paths, in front of the SDK's app (which
    serves `/mcp` only). The 401 challenge of a constrained path points to that path's own
    resource metadata. A class, not a function: Starlette would take a function for a
    request handler that only answers GET."""

    def __init__(self, app: ASGIApp, settings: Settings) -> None:
        self._app = app
        self._settings = settings
        self._base_metadata = self._metadata_parameter(None)

    def _metadata_parameter(self, scope: McpScope | None) -> bytes:
        return f'resource_metadata="{resource_metadata_url(self._settings, scope)}"'.encode()

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        mcp_scope = parse_mcp_path(scope["path"])
        if mcp_scope is None:
            with mcp_scope_of_request(None):
                await self._app(scope, receive, send)
            return
        own_metadata = self._metadata_parameter(mcp_scope)

        async def send_with_own_metadata(message: Message) -> None:
            if message["type"] == "http.response.start":
                message = {
                    **message,
                    "headers": [
                        (key, value.replace(self._base_metadata, own_metadata))
                        if key.lower() == b"www-authenticate"
                        else (key, value)
                        for key, value in message.get("headers", [])
                    ],
                }
            await send(message)

        with mcp_scope_of_request(mcp_scope):
            await self._app(
                {**scope, "path": MCP_PATH, "raw_path": MCP_PATH.encode()},
                receive,
                send_with_own_metadata,
            )
