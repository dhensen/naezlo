"""Constrained MCP paths: `/mcp/p/<project_id>` sees one project, `/mcp/l/<list_id>` one list.
The same token works on every path; a constraint only narrows what the agent can do."""

import uuid
from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager
from dataclasses import dataclass
from typing import Any, Literal

import pytest
from fastapi import FastAPI
from httpx import AsyncClient
from mcp import Client
from mcp.client.streamable_http import streamable_http_client
from sqlalchemy.ext.asyncio import AsyncSession

from naezlo.models import Feedback, ListRole
from tests.test_mcp import (
    INITIALIZE,
    MCP_HEADERS,
    agent_token,
    grant_agent,
    make_list,
    mcp_client,
    mcp_http,
    running,
)
from tests.test_mcp_read_tools import (
    add_item,
    add_list,
    call,
    error_of,
    grant_agent_project,
    project_of,
)
from tests.test_oauth_authorize import ISSUER

EVERY_TOOL = {
    "whoami",
    "list_projects",
    "list_lists",
    "create_list",
    "get_list",
    "add_item",
    "update_item",
    "complete_item",
    "reopen_item",
    "claim_item",
    "list_assignees",
    "assign_item",
    "release_item",
    "move_item",
    "move_item_to_list",
    "set_item_parent",
    "delete_item",
    "send_feedback",
}


@dataclass
class Setup:
    token: str
    # Project A: the agent is an editor of the project, which has two lists.
    project: str
    first: str
    second: str
    # A list in another project, shared with the agent on its own.
    elsewhere: str
    first_item: str
    second_item: str
    elsewhere_item: str


async def setup(client: AsyncClient, db_session: AsyncSession) -> Setup:
    authorized, token = await agent_token(client)
    agent_id = authorized.agent["id"]
    first = await make_list(client, authorized.org_id, "First", "mixed")
    project = await project_of(client, first)
    await grant_agent_project(client, project, agent_id, "editor")
    second = await add_list(client, project, "Second", "mixed")
    elsewhere = await make_list(client, authorized.org_id, "Elsewhere", "mixed")
    await grant_agent(db_session, elsewhere, agent_id, ListRole.EDITOR)
    return Setup(
        token=token,
        project=project,
        first=first,
        second=second,
        elsewhere=elsewhere,
        first_item=await add_item(client, first, "In the first list"),
        second_item=await add_item(client, second, "In the second list"),
        elsewhere_item=await add_item(client, elsewhere, "Elsewhere"),
    )


@asynccontextmanager
async def connected(
    app: FastAPI, token: str, path: str, mode: Literal["auto", "legacy"] = "auto"
) -> AsyncGenerator[Client]:
    """The SDK's client at `path`, on an app that is already `running`."""
    async with (
        mcp_http(app, token) as http,
        Client(streamable_http_client(f"{ISSUER}{path}", http_client=http), mode=mode) as mcp,
    ):
        yield mcp


@pytest.mark.parametrize("mode", ["auto", "legacy"])
async def test_each_path_offers_the_tools_that_fit_it(
    app: FastAPI, client: AsyncClient, db_session: AsyncSession, mode: Literal["auto", "legacy"]
) -> None:
    s = await setup(client, db_session)

    async def tools(path: str) -> dict[str, dict[str, Any]]:
        async with connected(app, s.token, path, mode) as mcp:
            return {tool.name: tool.input_schema for tool in (await mcp.list_tools()).tools}

    async with running(app):
        everything = await tools("/mcp")
        in_project = await tools(f"/mcp/p/{s.project}")
        in_list = await tools(f"/mcp/l/{s.first}")

    assert set(everything) >= EVERY_TOOL
    assert "project_id" in everything["list_lists"]["properties"]
    assert set(everything) - set(in_project) == {"list_projects"}
    # In a project, the project is the path's: list_lists and create_list do not ask for it.
    assert in_project["list_lists"].get("properties", {}) == {}
    assert set(in_project["create_list"]["properties"]) == {
        "name",
        "description",
        "mode",
        "assignment_required",
    }
    assert in_project["create_list"]["required"] == ["name"]
    assert in_project["get_list"] == everything["get_list"]
    assert set(everything) - set(in_list) == {
        "list_projects",
        "list_lists",
        "create_list",
        "move_item_to_list",
    }


async def test_feedback_can_be_sent_from_every_path(
    app: FastAPI, client: AsyncClient, db_session: AsyncSession
) -> None:
    s = await setup(client, db_session)

    async with running(app):
        for path, scope in (
            ("/mcp", "none"),
            (f"/mcp/p/{s.project}", "project"),
            (f"/mcp/l/{s.first}", "list"),
            # An address that leads nowhere is itself something to report.
            (f"/mcp/l/{uuid.uuid4()}", "list"),
        ):
            async with connected(app, s.token, path) as mcp:
                receipt = await call(mcp, "send_feedback", text="A tool is missing")
            stored = await db_session.get_one(Feedback, uuid.UUID(receipt["id"]))
            assert stored.scope_kind == scope, path


async def test_a_project_path_only_reaches_that_project(
    app: FastAPI, client: AsyncClient, db_session: AsyncSession
) -> None:
    s = await setup(client, db_session)

    async with mcp_client(app, s.token, path=f"/mcp/p/{s.project}") as mcp:
        who = await call(mcp, "whoami")
        listed = await call(mcp, "list_lists")
        read = await call(mcp, "get_list", list_id=s.second)
        added = await call(mcp, "add_item", list_id=s.first, title="Added in scope")
        completed = await call(mcp, "complete_item", item_id=s.second_item)
        outside_list = await error_of(mcp, "get_list", list_id=s.elsewhere)
        outside_add = await error_of(mcp, "add_item", list_id=s.elsewhere, title="No")
        outside_item = await error_of(mcp, "complete_item", item_id=s.elsewhere_item)
        hidden = await error_of(mcp, "list_projects")
        created = await call(mcp, "create_list", name="Steps")
        other_project = await error_of(
            mcp, "create_list", project_id=await project_of(client, s.elsewhere), name="No"
        )
        same_project = await call(mcp, "list_lists", project_id=s.project)

    assert who["limited_to"] == {"kind": "project", "id": s.project, "name": "First project"}
    assert who["accessible_list_count"] == 2
    assert [entry["id"] for entry in listed["lists"]] == [s.first, s.second]
    assert [item["id"] for item in read["items"]] == [s.second_item]
    assert added["list_id"] == s.first
    assert completed["status"] == "done"
    for error in (outside_list, outside_add):
        assert f"List {s.elsewhere} not found" in error
        assert f"only reaches the lists of project {s.project}" in error
    assert f"Item {s.elsewhere_item} not found" in outside_item
    assert "Unknown tool: list_projects" in hidden
    assert created["project"]["id"] == s.project
    assert f"limited to project {s.project}" in other_project
    # Naming the path's own project is fine.
    assert len(same_project["lists"]) == 3
    # Nothing outside the project changed.
    items = (await client.get(f"/api/lists/{s.elsewhere}/items")).json()
    assert [(item["title"], item["status"]) for item in items] == [("Elsewhere", "open")]


async def test_a_list_path_only_reaches_that_list(
    app: FastAPI, client: AsyncClient, db_session: AsyncSession
) -> None:
    s = await setup(client, db_session)

    async with mcp_client(app, s.token, path=f"/mcp/l/{s.elsewhere}") as mcp:
        who = await call(mcp, "whoami")
        read = await call(mcp, "get_list", list_id=s.elsewhere)
        claimed = await call(mcp, "claim_item", item_id=s.elsewhere_item)
        same_project = await error_of(mcp, "get_list", list_id=s.first)
        other_item = await error_of(mcp, "delete_item", item_id=s.first_item)
        hidden = [await error_of(mcp, name) for name in ("list_lists", "list_projects")]

    assert who["limited_to"] == {"kind": "list", "id": s.elsewhere, "name": "Elsewhere"}
    assert who["accessible_list_count"] == 1
    assert [item["id"] for item in read["items"]] == [s.elsewhere_item]
    assert claimed["assigned_to_you"] is True
    assert f"List {s.first} not found" in same_project
    assert f"only reaches list {s.elsewhere}: call get_list" in same_project
    assert f"Item {s.first_item} not found" in other_item
    assert "Unknown tool: list_lists" in hidden[0]
    assert "Unknown tool: list_projects" in hidden[1]
    assert len((await client.get(f"/api/lists/{s.first}/items")).json()) == 1


async def test_a_path_to_what_the_agent_cannot_see_fails_every_tool(
    app: FastAPI, client: AsyncClient, db_session: AsyncSession
) -> None:
    s = await setup(client, db_session)
    authorized_org = (await client.get("/api/me")).json()["organizations"][0]["id"]
    unshared = await make_list(client, authorized_org, "Unshared", "mixed")
    people = await add_list(client, s.project, "People", "human_only")

    async with running(app):
        for path, kind, scope_id in (
            (f"/mcp/p/{uuid.uuid4()}", "project", None),
            (f"/mcp/p/{await project_of(client, unshared)}", "project", None),
            (f"/mcp/l/{unshared}", "list", unshared),
            # The agent is an editor of the project, but the list is closed to agents.
            (f"/mcp/l/{people}", "list", people),
        ):
            async with connected(app, s.token, path) as mcp:
                errors = [
                    await error_of(mcp, "whoami"),
                    await error_of(mcp, "get_list", list_id=scope_id or s.first),
                ]
            for error in errors:
                assert f"This connection is limited to {kind}" in error, path
                assert f"its address ends in {path}" in error
                assert "does not exist or you have no access to it" in error


async def test_a_constrained_path_answers_401_with_its_own_metadata(
    app: FastAPI, client: AsyncClient
) -> None:
    project_id = uuid.uuid4()
    async with running(app), mcp_http(app) as http:
        response = await http.post(f"/mcp/p/{project_id}", json=INITIALIZE, headers=MCP_HEADERS)

    assert response.status_code == 401, response.text
    metadata_url = f"{ISSUER}/.well-known/oauth-protected-resource/mcp/p/{project_id}"
    assert f'resource_metadata="{metadata_url}"' in response.headers["www-authenticate"]
    metadata = await client.get(metadata_url.removeprefix(ISSUER))
    assert metadata.json()["resource"] == f"{ISSUER}/mcp/p/{project_id}"


@pytest.mark.parametrize(
    "path", ["/mcp/p", "/mcp/p/not-a-uuid", f"/mcp/x/{uuid.uuid4()}", f"/mcp/p/{uuid.uuid4()}/x"]
)
async def test_other_paths_under_mcp_are_not_found(
    app: FastAPI, client: AsyncClient, path: str
) -> None:
    _, token = await agent_token(client)

    async with running(app), mcp_http(app, token) as http:
        response = await http.post(path, json=INITIALIZE, headers=MCP_HEADERS)

    assert response.status_code == 404, response.text
