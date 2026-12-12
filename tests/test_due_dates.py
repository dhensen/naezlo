"""Due dates on items: set and cleared with the item PATCH and the MCP tools add_item and
update_item, returned by the API, get_item and get_list, audited as a change of `item.updated`."""

from typing import Any

import pytest
from fastapi import FastAPI
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from tests.test_audit import all_events
from tests.test_items import ada_list, create
from tests.test_mcp import mcp_client
from tests.test_mcp_read_tools import add_item, call, error_of
from tests.test_mcp_write_tools import api_items, assert_by_agent, events_since, shared_list


async def patch(client: AsyncClient, item_id: str, **body: Any) -> dict[str, Any]:
    response = await client.patch(f"/api/items/{item_id}", json=body)
    assert response.status_code == 200, response.text
    return response.json()


async def test_the_item_patch_sets_and_clears_the_due_date(
    client: AsyncClient, db_session: AsyncSession
) -> None:
    _, _, _, url = await ada_list(client)
    item = await create(client, url, "Buy presents")
    assert item["due_on"] is None

    due = await patch(client, item["id"], due_on="2026-12-24")
    same = await patch(client, item["id"], due_on="2026-12-24")
    titled = await patch(client, item["id"], title="Buy gifts")
    moved = await patch(client, item["id"], due_on="2027-01-05")
    cleared = await patch(client, item["id"], due_on=None)

    assert due["due_on"] == same["due_on"] == titled["due_on"] == "2026-12-24"
    assert moved["due_on"] == "2027-01-05"
    assert cleared["due_on"] is None
    assert (await client.get(url)).json()[0]["due_on"] is None
    updates = [e for e in await all_events(db_session) if e.action == "item.updated"]
    assert [e.details["changes"] for e in updates] == [
        {"due_on": {"old": None, "new": "2026-12-24"}},
        {"title": {"old": "Buy presents", "new": "Buy gifts"}},
        {"due_on": {"old": "2026-12-24", "new": "2027-01-05"}},
        {"due_on": {"old": "2027-01-05", "new": None}},
    ]


@pytest.mark.parametrize(
    "value",
    ["24-12-2026", "2026-02-30", "2026-12-24T10:00:00", "tomorrow", "", 1766534400, "20261224"],
)
async def test_the_due_date_must_be_an_iso_date(client: AsyncClient, value: object) -> None:
    _, _, _, url = await ada_list(client)
    item = await create(client, url)

    response = await client.patch(f"/api/items/{item['id']}", json={"due_on": value})

    assert response.status_code == 422, value
    assert (await client.get(f"/api/items/{item['id']}")).json()["due_on"] is None


async def test_agents_set_and_read_due_dates(
    app: FastAPI, client: AsyncClient, db_session: AsyncSession
) -> None:
    authorized, token, list_id = await shared_list(client, db_session)
    plain_id = await add_item(client, list_id, "Dishes")
    before = len(await all_events(db_session))

    async with mcp_client(app, token) as mcp:
        added = await call(mcp, "add_item", list_id=list_id, title="Gifts", due_on="2026-12-24")
        plain = await call(mcp, "get_item", item_id=plain_id)
        changed = await call(mcp, "update_item", item_id=plain_id, due_on=" 2026-12-31 ")
        kept = await call(mcp, "update_item", item_id=plain_id, title="Plates")
        listed = await call(mcp, "get_list", list_id=list_id)
        cleared = await call(mcp, "update_item", item_id=plain_id, due_on="")
        detail = await call(mcp, "get_item", item_id=added["id"])

    assert added["due_on"] == "2026-12-24"
    assert plain["due_on"] is None
    assert changed["due_on"] == kept["due_on"] == "2026-12-31"
    assert [i["due_on"] for i in listed["items"]] == ["2026-12-31", "2026-12-24"]
    assert cleared["due_on"] is None
    assert detail["due_on"] == "2026-12-24"
    assert [i["due_on"] for i in await api_items(client, list_id)] == [None, "2026-12-24"]
    update = (await events_since(db_session, before))[1]
    assert_by_agent(update, authorized)
    assert update.details["changes"] == {"due_on": {"old": None, "new": "2026-12-31"}}


@pytest.mark.parametrize("value", ["24-12-2026", "2026-02-30", "next friday", "20261224"])
async def test_a_tool_rejects_a_due_date_that_is_not_an_iso_date(
    app: FastAPI, client: AsyncClient, db_session: AsyncSession, value: str
) -> None:
    _, token, list_id = await shared_list(client, db_session)
    item_id = await add_item(client, list_id, "Dishes")

    async with mcp_client(app, token) as mcp:
        updating = await error_of(mcp, "update_item", item_id=item_id, due_on=value)
        adding = await error_of(mcp, "add_item", list_id=list_id, title="Gifts", due_on=value)
        tools = {tool.name: tool for tool in (await mcp.list_tools()).tools}

    for error in (updating, adding):
        assert "YYYY-MM-DD" in error
        assert value in error
    assert [(i["title"], i["due_on"]) for i in await api_items(client, list_id)] == [
        ("Dishes", None)
    ]
    for name in ("add_item", "update_item"):
        assert "YYYY-MM-DD" in tools[name].input_schema["properties"]["due_on"]["description"]
        assert "due_on" in (tools[name].description or "")
