"""The MCP tool create_list: an agent with the editor role on a project adds a list to it."""

import uuid

import pytest
from fastapi import FastAPI
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from naezlo.models import AuditAction, ListRole
from tests.test_audit import all_events
from tests.test_mcp import agent_token, grant_agent, make_list, mcp_client
from tests.test_mcp_read_tools import call, error_of, grant_agent_project, project_of
from tests.test_mcp_write_tools import assert_by_agent, events_since


async def test_create_list_explains_itself(app: FastAPI, client: AsyncClient) -> None:
    _, token = await agent_token(client)

    async with mcp_client(app, token) as mcp:
        tools = {tool.name: tool for tool in (await mcp.list_tools()).tools}

    tool = tools["create_list"]
    assert tool.description is not None
    assert (
        "For work with many steps, create a list for it instead of putting the steps in "
        "one item's notes; for a few steps, add subtasks to the item"
        in " ".join(tool.description.split())
    )
    schema = tool.input_schema
    assert set(schema["properties"]) == {
        "project_id",
        "name",
        "description",
        "mode",
        "assignment_required",
    }
    assert sorted(schema["required"]) == ["name", "project_id"]
    for parameter, property_schema in schema["properties"].items():
        assert property_schema.get("description"), parameter
    # human_only would lock the agent out of its own list.
    assert schema["properties"]["mode"]["enum"] == ["mixed", "ai_only"]
    assert schema["properties"]["mode"]["default"] == "mixed"
    assert schema["properties"]["assignment_required"]["default"] is False


async def test_an_agent_finds_an_empty_project_and_creates_its_first_list(
    app: FastAPI, client: AsyncClient
) -> None:
    authorized, token = await agent_token(client)
    empty = await client.post(f"/api/orgs/{authorized.org_id}/projects", json={"name": "New"})
    project_id = empty.json()["id"]
    await grant_agent_project(client, project_id, authorized.agent["id"], "editor")

    async with mcp_client(app, token) as mcp:
        # list_projects gives a project the agent has a role on, also without lists.
        [found] = (await call(mcp, "list_projects"))["projects"]
        assert found["id"] == project_id
        assert found["role"] == "editor"
        created = await call(mcp, "create_list", project_id=found["id"], name="Steps")
        assert created["project"] == {"id": project_id, "name": "New"}
        whoami = await call(mcp, "whoami")

    assert whoami["accessible_list_count"] == 1


@pytest.mark.parametrize("role", ["editor", "admin"])
async def test_an_editor_of_the_project_creates_a_list(
    app: FastAPI, client: AsyncClient, db_session: AsyncSession, role: str
) -> None:
    authorized, token = await agent_token(client)
    existing = await make_list(client, authorized.org_id, "Existing", "mixed")
    project_id = await project_of(client, existing)
    await grant_agent_project(client, project_id, authorized.agent["id"], role)
    before = len(await all_events(db_session))

    async with mcp_client(app, token) as mcp:
        plain = await call(mcp, "create_list", project_id=project_id, name="  Release 2.0 ")
        detailed = await call(
            mcp,
            "create_list",
            project_id=project_id,
            name="Agents only",
            description="Steps of the migration",
            mode="ai_only",
            assignment_required=True,
        )
        listed = await call(mcp, "list_lists", project_id=project_id)

    assert plain == {
        "id": plain["id"],
        "name": "Release 2.0",
        "description": None,
        "mode": "mixed",
        "assignment_required": False,
        "new_items_at": "bottom",
        "project": {"id": project_id, "name": "Existing project"},
        "role": role,
        "open_item_count": 0,
        "done_item_count": 0,
    }
    assert detailed["mode"] == "ai_only"
    assert detailed["description"] == "Steps of the migration"
    assert detailed["assignment_required"] is True
    # At the end of the project, and visible to the agent and to people.
    assert [entry["id"] for entry in listed["lists"]] == [existing, plain["id"], detailed["id"]]
    response = await client.get(f"/api/lists/{detailed['id']}")
    assert response.status_code == 200, response.text
    assert response.json()["mode"] == "ai_only"
    events = await events_since(db_session, before)
    assert [event.action for event in events] == [AuditAction.LIST_CREATED] * 2
    for event, created in zip(events, (plain, detailed), strict=True):
        assert_by_agent(event, authorized)
        assert event.target_id == uuid.UUID(created["id"])
        assert event.project_id == uuid.UUID(project_id)


async def test_a_viewer_of_the_project_may_not_create_a_list(
    app: FastAPI, client: AsyncClient
) -> None:
    authorized, token = await agent_token(client)
    project_id = await project_of(
        client, await make_list(client, authorized.org_id, "Existing", "mixed")
    )
    await grant_agent_project(client, project_id, authorized.agent["id"], "viewer")

    async with mcp_client(app, token) as mcp:
        error = await error_of(mcp, "create_list", project_id=project_id, name="No")

    assert "needs the editor role on project Existing project; you have the viewer role" in error
    assert (await client.get(f"/api/projects/{project_id}/lists")).json()[0]["name"] == "Existing"
    assert len((await client.get(f"/api/projects/{project_id}/lists")).json()) == 1


async def test_a_list_grant_is_not_enough(
    app: FastAPI, client: AsyncClient, db_session: AsyncSession
) -> None:
    authorized, token = await agent_token(client)
    list_id = await make_list(client, authorized.org_id, "Shared", "mixed")
    await grant_agent(db_session, list_id, authorized.agent["id"], ListRole.ADMIN)

    async with mcp_client(app, token) as mcp:
        error = await error_of(
            mcp, "create_list", project_id=await project_of(client, list_id), name="No"
        )

    assert "needs the editor role on project Shared project" in error
    assert "no role on it, only on some of its lists" in error
    assert "A person who administers the project can give you the editor role" in error


async def test_a_project_the_agent_cannot_see_is_not_found(
    app: FastAPI, client: AsyncClient
) -> None:
    authorized, token = await agent_token(client)
    hidden = await project_of(client, await make_list(client, authorized.org_id, "Hidden", "mixed"))

    async with mcp_client(app, token) as mcp:
        errors = [
            await error_of(mcp, "create_list", project_id=project_id, name="No")
            for project_id in (hidden, str(uuid.uuid4()))
        ]
        human_only = await error_of(
            mcp, "create_list", project_id=hidden, name="No", mode="human_only"
        )

    for error, project_id in zip(errors, (hidden, None), strict=True):
        assert "not found: it does not exist or you have no access to it" in error
        if project_id is not None:
            assert project_id in error
    assert "mode" in human_only
