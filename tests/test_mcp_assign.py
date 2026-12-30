"""Agents assign items over MCP: list_assignees, assign_item and add_item with an assignee_id.
The rule about items someone else holds is tested in `tests/test_assignment.py`."""

import uuid

import pytest
from fastapi import FastAPI
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from naezlo.models import Agent, ListRole, ProjectRole
from tests.helpers import grant_list_role, sign_in
from tests.test_audit import all_events
from tests.test_items import join
from tests.test_mcp import agent_token, grant_agent, make_list, mcp_client, running
from tests.test_mcp_read_tools import add_item, call, error_of, project_of
from tests.test_mcp_scopes import connected, setup
from tests.test_mcp_write_tools import (
    NEEDS_EDITOR,
    api_items,
    assert_by_agent,
    assign_to_ada,
    events_since,
    require_assignment,
    shared_list,
)


async def ada_ref(client: AsyncClient) -> dict[str, str]:
    ada = (await client.get("/api/me")).json()["user"]
    return {"kind": "user", "id": ada["id"], "name": "Ada"}


async def add_helper(session: AsyncSession, org_id: str, list_id: str) -> dict[str, str]:
    """A second agent, an editor of the list."""
    helper = Agent(organization_id=uuid.UUID(org_id), name="Helper")
    session.add(helper)
    await session.flush()
    await grant_agent(session, list_id, str(helper.id), ListRole.EDITOR)
    return {"kind": "agent", "id": str(helper.id), "name": "Helper"}


async def test_the_tools_explain_themselves(app: FastAPI, client: AsyncClient) -> None:
    _, token = await agent_token(client)

    async with mcp_client(app, token) as mcp:
        tools = {tool.name: tool for tool in (await mcp.list_tools()).tools}

    assert tools["list_assignees"].input_schema["required"] == ["list_id"]
    assert tools["assign_item"].input_schema["required"] == ["item_id", "assignee_id"]
    description = tools["assign_item"].description or ""
    for text in ("editor", "claim_item", "someone else holds"):
        assert text in description
    for name in ("assign_item", "add_item"):
        parameter = tools[name].input_schema["properties"]["assignee_id"]
        assert "list_assignees" in parameter["description"], name


async def test_list_assignees_gives_people_then_agents_to_a_reader(
    app: FastAPI,
    client: AsyncClient,
    other_client: AsyncClient,
    third_client: AsyncClient,
    db_session: AsyncSession,
) -> None:
    # The agent itself only reads the list, so it is not in the answer.
    authorized, token, list_id = await shared_list(client, db_session, ListRole.VIEWER)
    project_id = await project_of(client, list_id)
    grace = await join(db_session, other_client, authorized.org_id, project_id, ProjectRole.EDITOR)
    helper = await add_helper(db_session, authorized.org_id, list_id)
    await sign_in(third_client, "linus@example.com", "Linus")
    hidden = await make_list(client, authorized.org_id, "Hidden", "mixed")

    async with mcp_client(app, token) as mcp:
        listed = await call(mcp, "list_assignees", list_id=list_id)
        await grant_list_role(db_session, list_id, grace, ListRole.VIEWER)
        without_grace = await call(mcp, "list_assignees", list_id=list_id)
        not_shared = await error_of(mcp, "list_assignees", list_id=hidden)

    ada = await ada_ref(client)
    assert listed == {"assignees": [ada, {"kind": "user", "id": grace, "name": "Grace"}, helper]}
    assert without_grace == {"assignees": [ada, helper]}
    assert f"List {hidden} not found" in not_shared


async def test_an_agent_assigns_a_free_item_and_hands_over_its_own(
    app: FastAPI, client: AsyncClient, db_session: AsyncSession
) -> None:
    authorized, token, list_id = await shared_list(client, db_session)
    ada = await ada_ref(client)
    helper = await add_helper(db_session, authorized.org_id, list_id)
    me = {"kind": "agent", "id": authorized.agent["id"], "name": authorized.agent["name"]}
    dishes = await add_item(client, list_id, "Dishes")
    laundry = await add_item(client, list_id, "Laundry")
    before = len(await all_events(db_session))

    async with mcp_client(app, token) as mcp:
        to_agent = await call(mcp, "assign_item", item_id=dishes, assignee_id=helper["id"])
        await call(mcp, "claim_item", item_id=laundry)
        to_person = await call(mcp, "assign_item", item_id=laundry, assignee_id=ada["id"])
        again = await call(mcp, "assign_item", item_id=laundry, assignee_id=ada["id"])

    assert (to_agent["id"], to_agent["assignee"]) == (dishes, helper)
    assert (to_person["assignee"], to_person["assigned_to_you"]) == (ada, False)
    assert again["assignee"] == ada
    assert [item["assignee"] for item in await api_items(client, list_id)] == [helper, ada]
    events = await events_since(db_session, before)
    assert [event.action for event in events] == ["item.assigned"] * 3
    for event in events:
        assert_by_agent(event, authorized)
    assert [(e.details["assignee"], e.details["previous_assignee"]) for e in events] == [
        (helper, None),
        (me, None),
        (ada, me),
    ]


async def test_assign_item_refuses_what_is_not_the_agents_to_assign(
    app: FastAPI, client: AsyncClient, db_session: AsyncSession
) -> None:
    authorized, token, list_id = await shared_list(client, db_session)
    helper = await add_helper(db_session, authorized.org_id, list_id)
    free = await add_item(client, list_id, "Dishes")
    hers = await add_item(client, list_id, "Laundry")
    await assign_to_ada(client, hers)
    before = len(await all_events(db_session))
    nobody = str(uuid.uuid7())

    async with mcp_client(app, token) as mcp:
        held = await error_of(mcp, "assign_item", item_id=hers, assignee_id=helper["id"])
        invalid = await error_of(mcp, "assign_item", item_id=free, assignee_id=nobody)
        unknown = await error_of(mcp, "assign_item", item_id=nobody, assignee_id=helper["id"])

    assert "This item is assigned to Ada" in held
    assert "add_comment" in held
    assert nobody in invalid
    assert "call list_assignees for who can be assigned" in invalid
    assert f"Item {nobody} not found" in unknown
    assignees = [item["assignee"] for item in await api_items(client, list_id)]
    assert assignees == [None, await ada_ref(client)]
    assert await events_since(db_session, before) == []


async def test_assigning_needs_the_editor_role(
    app: FastAPI, client: AsyncClient, db_session: AsyncSession
) -> None:
    _, token, list_id = await shared_list(client, db_session, ListRole.VIEWER)
    item_id = await add_item(client, list_id, "Dishes")
    ada = await ada_ref(client)

    async with mcp_client(app, token) as mcp:
        refused = await error_of(mcp, "assign_item", item_id=item_id, assignee_id=ada["id"])

    assert NEEDS_EDITOR in refused
    assert (await api_items(client, list_id))[0]["assignee"] is None


async def test_add_item_for_a_person(
    app: FastAPI, client: AsyncClient, db_session: AsyncSession
) -> None:
    authorized, token, list_id = await shared_list(client, db_session)
    await require_assignment(client, list_id)
    ada = await ada_ref(client)
    before = len(await all_events(db_session))

    async with mcp_client(app, token) as mcp:
        added = await call(
            mcp, "add_item", list_id=list_id, title="Sign the lease", assignee_id=ada["id"]
        )
        step = await call(
            mcp,
            "add_item",
            list_id=list_id,
            title="Read it",
            parent_item_id=added["id"],
            assignee_id=authorized.agent["id"],
        )
        not_mine = await error_of(mcp, "complete_item", item_id=added["id"])

    assert (added["assignee"], added["assigned_to_you"]) == (ada, False)
    assert (step["parent_item_id"], step["assigned_to_you"]) == (added["id"], True)
    assert "This item is assigned to Ada" in not_mine
    events = await events_since(db_session, before)
    assert [event.action for event in events] == ["item.created", "item.assigned"] * 2
    for event in events:
        assert_by_agent(event, authorized)
    assert events[1].details == {
        "title": "Sign the lease",
        "assignee": ada,
        "previous_assignee": None,
    }


@pytest.mark.parametrize("new_items_at", ["bottom", "top"])
async def test_add_item_with_a_bad_assignee_adds_nothing(
    app: FastAPI, client: AsyncClient, db_session: AsyncSession, new_items_at: str
) -> None:
    _, token, list_id = await shared_list(client, db_session)
    changed = await client.patch(f"/api/lists/{list_id}", json={"new_items_at": new_items_at})
    assert changed.status_code == 200, changed.text
    await add_item(client, list_id, "Dishes")
    await add_item(client, list_id, "Laundry")
    items = await api_items(client, list_id)
    before = len(await all_events(db_session))

    async with mcp_client(app, token) as mcp:
        error = await error_of(
            mcp, "add_item", list_id=list_id, title="Bins", assignee_id=str(uuid.uuid7())
        )

    # The test's session is not rolled back after the call: whatever the tool had written
    # before it failed (an item, shifted positions, an event) would still be here.
    assert "call list_assignees" in error
    assert await api_items(client, list_id) == items
    assert await events_since(db_session, before) == []


async def test_the_tools_follow_the_limit_of_the_path(
    app: FastAPI, client: AsyncClient, db_session: AsyncSession
) -> None:
    s = await setup(client, db_session)
    ada = await ada_ref(client)

    async with running(app):
        for path, list_id, item_id, outside_list, outside_item in (
            (f"/mcp/p/{s.project}", s.first, s.first_item, s.elsewhere, s.elsewhere_item),
            (f"/mcp/l/{s.elsewhere}", s.elsewhere, s.elsewhere_item, s.first, s.first_item),
        ):
            async with connected(app, s.token, path) as mcp:
                listed = await call(mcp, "list_assignees", list_id=list_id)
                no_list = await error_of(mcp, "list_assignees", list_id=outside_list)
                no_item = await error_of(
                    mcp, "assign_item", item_id=outside_item, assignee_id=ada["id"]
                )
                assigned = await call(mcp, "assign_item", item_id=item_id, assignee_id=ada["id"])
            assert ada in listed["assignees"], path
            assert f"List {outside_list} not found" in no_list
            assert f"Item {outside_item} not found" in no_item
            assert assigned["assignee"] == ada
