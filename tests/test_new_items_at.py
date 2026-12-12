"""Where new items go: the list setting `new_items_at` (bottom or top), for the HTTP API and
the MCP tool add_item alike."""

from typing import Any

from fastapi import FastAPI
from httpx import AsyncClient
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from tests.test_audit import last_event
from tests.test_items import ada_list, create
from tests.test_mcp import mcp_client
from tests.test_mcp_read_tools import add_item, call
from tests.test_mcp_write_tools import api_items, shared_list


def positions(items: list[dict[str, Any]]) -> list[tuple[str, int]]:
    return [(item["title"], item["position"]) for item in items]


async def test_a_list_is_created_and_changed_with_new_items_at(
    client: AsyncClient, db_session: AsyncSession
) -> None:
    _, project_id, list_id, _ = await ada_list(client)
    lists_url = f"/api/projects/{project_id}/lists"

    default = (await client.get(f"/api/lists/{list_id}")).json()
    created = await client.post(lists_url, json={"name": "Inbox", "new_items_at": "top"})
    switched = await client.patch(f"/api/lists/{list_id}", json={"new_items_at": "top"})
    event = await last_event(db_session)
    again = await client.patch(f"/api/lists/{list_id}", json={"new_items_at": "top"})
    unchanged = await last_event(db_session)
    null = await client.patch(f"/api/lists/{list_id}", json={"new_items_at": None})
    unknown = await client.post(lists_url, json={"name": "Odd", "new_items_at": "middle"})

    assert default["new_items_at"] == "bottom"
    assert created.status_code == 201, created.text
    assert created.json()["new_items_at"] == "top"
    assert switched.status_code == 200, switched.text
    assert switched.json()["new_items_at"] == "top"
    assert event.action == "list.updated"
    assert event.details["changes"] == {"new_items_at": {"old": "bottom", "new": "top"}}
    # Setting what is set already records nothing.
    assert again.status_code == 200
    assert unchanged.id == event.id
    assert null.status_code == 422
    assert unknown.status_code == 422


async def test_new_items_go_to_the_top_when_the_list_says_so(
    client: AsyncClient, db_session: AsyncSession
) -> None:
    _, _, list_id, url = await ada_list(client)
    await create(client, url, "First")
    done = await create(client, url, "Second")
    completed = await client.patch(f"/api/items/{done['id']}", json={"status": "done"})
    assert completed.status_code == 200, completed.text
    assert (
        await client.patch(f"/api/lists/{list_id}", json={"new_items_at": "top"})
    ).status_code == 200

    newest = await create(client, url, "Newest")
    latest = await create(client, url, "Latest")

    assert newest["position"] == 1
    assert latest["position"] == 1
    # Every item moves down one, also a done one; positions stay 1 to n.
    assert positions((await client.get(url)).json()) == [
        ("Latest", 1),
        ("Newest", 2),
        ("First", 3),
        ("Second", 4),
    ]
    event = await last_event(db_session)
    assert event.action == "item.created"
    assert event.details == {"title": "Latest"}

    # Back to the bottom: the next one goes after the last.
    assert (
        await client.patch(f"/api/lists/{list_id}", json={"new_items_at": "bottom"})
    ).status_code == 200
    assert (await create(client, url, "Last"))["position"] == 5
    # The unique (list_id, position), deferred to the commit, holds (the tests never commit).
    async with db_session.begin_nested():
        await db_session.execute(text("SET CONSTRAINTS ALL IMMEDIATE"))


async def test_add_item_follows_new_items_at(
    app: FastAPI, client: AsyncClient, db_session: AsyncSession
) -> None:
    _, token, list_id = await shared_list(client, db_session)
    await add_item(client, list_id, "Dishes")
    assert (
        await client.patch(f"/api/lists/{list_id}", json={"new_items_at": "top"})
    ).status_code == 200

    async with mcp_client(app, token) as mcp:
        [listed] = (await call(mcp, "list_lists"))["lists"]
        added = await call(mcp, "add_item", list_id=list_id, title="Laundry")
        tools = {tool.name: tool for tool in (await mcp.list_tools()).tools}

    assert listed["new_items_at"] == "top"
    assert added["position"] == 1
    assert positions(await api_items(client, list_id)) == [("Laundry", 1), ("Dishes", 2)]
    assert "new_items_at" in (tools["add_item"].description or "")
