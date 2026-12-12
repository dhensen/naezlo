"""The agent session of an item and of a comment: where the agent session that worked on it
can be found and resumed. Set through the item PATCH and the comment API, and by the MCP tools
(`session` on claim_item, add_item, update_item, add_comment and complete_item)."""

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

RESUME = "claude --resume 8a5a44fc-0c1e-4b7a-9f3e-2d6c1a0b5e7f in ~/work/app on laptop"


async def patch(client: AsyncClient, item_id: str, **body: Any) -> dict[str, Any]:
    response = await client.patch(f"/api/items/{item_id}", json=body)
    assert response.status_code == 200, response.text
    return response.json()


async def api_comments(client: AsyncClient, item_id: str) -> list[dict[str, Any]]:
    response = await client.get(f"/api/items/{item_id}/comments")
    assert response.status_code == 200, response.text
    return response.json()


async def test_an_item_has_no_agent_session_at_first(client: AsyncClient) -> None:
    _, _, _, url = await ada_list(client)

    item = await create(client, url)

    assert item["agent_session"] is None
    assert (await client.get(url)).json()[0]["agent_session"] is None


async def test_the_item_patch_sets_and_clears_the_agent_session(
    client: AsyncClient, db_session: AsyncSession
) -> None:
    _, _, _, url = await ada_list(client)
    item = await create(client, url, "Write copy")

    changed = await patch(client, item["id"], agent_session=f"  {RESUME} ")
    same = await patch(client, item["id"], agent_session=RESUME)
    titled = await patch(client, item["id"], title="Write texts")
    cleared = await patch(client, item["id"], agent_session=None)
    await patch(client, item["id"], agent_session="https://claude.ai/code/session_1")
    emptied = await patch(client, item["id"], agent_session="  ")

    assert changed["agent_session"] == RESUME
    assert same["agent_session"] == RESUME
    assert titled["agent_session"] == RESUME
    assert cleared["agent_session"] is None
    assert emptied["agent_session"] is None
    updates = [e for e in await all_events(db_session) if e.action == "item.updated"]
    assert [e.details["changes"] for e in updates] == [
        {"agent_session": {"old": None, "new": RESUME}},
        {"title": {"old": "Write copy", "new": "Write texts"}},
        {"agent_session": {"old": RESUME, "new": None}},
        {"agent_session": {"old": None, "new": "https://claude.ai/code/session_1"}},
        {"agent_session": {"old": "https://claude.ai/code/session_1", "new": None}},
    ]


@pytest.mark.parametrize("value", ["x" * 501, 12])
async def test_the_agent_session_is_text_of_at_most_500_characters(
    client: AsyncClient, value: object
) -> None:
    _, _, _, url = await ada_list(client)
    item = await create(client, url)

    response = await client.patch(f"/api/items/{item['id']}", json={"agent_session": value})

    assert response.status_code == 422
    assert (await patch(client, item["id"], agent_session="x" * 500))["agent_session"] == "x" * 500


async def test_a_comment_can_say_which_agent_session_wrote_it(client: AsyncClient) -> None:
    _, _, _, url = await ada_list(client)
    item = await create(client, url)
    comments_url = f"/api/items/{item['id']}/comments"

    with_session = await client.post(
        comments_url, json={"text": "Half done", "agent_session": f" {RESUME} "}
    )
    empty = await client.post(comments_url, json={"text": "More", "agent_session": ""})
    too_long = await client.post(comments_url, json={"text": "No", "agent_session": "x" * 501})

    assert with_session.status_code == 201, with_session.text
    assert with_session.json()["agent_session"] == RESUME
    assert empty.json()["agent_session"] is None
    assert too_long.status_code == 422
    seen = await api_comments(client, item["id"])
    assert [c["agent_session"] for c in seen] == [RESUME, None]
    # A comment's session is its own: the item keeps none.
    assert (await client.get(f"/api/items/{item['id']}")).json()["agent_session"] is None


async def test_claim_item_with_a_session_sets_it_and_records_it_with_the_claim(
    app: FastAPI, client: AsyncClient, db_session: AsyncSession
) -> None:
    authorized, token, list_id = await shared_list(client, db_session)
    item_id = await add_item(client, list_id, "Dishes")
    other_id = await add_item(client, list_id, "Bins")
    before = len(await all_events(db_session))

    async with mcp_client(app, token) as mcp:
        claimed = await call(mcp, "claim_item", item_id=item_id, session=RESUME)
        again = await call(mcp, "claim_item", item_id=item_id, session="cloud session")
        unchanged = await call(mcp, "claim_item", item_id=item_id)
        plain = await call(mcp, "claim_item", item_id=other_id)
        detail = await call(mcp, "get_item", item_id=item_id)
        listed = await call(mcp, "get_list", list_id=list_id)

    assert claimed["agent_session"] == RESUME
    assert claimed["assigned_to_you"] is True
    assert again["agent_session"] == unchanged["agent_session"] == "cloud session"
    assert plain["agent_session"] is None
    assert detail["agent_session"] == "cloud session"
    assert [i["agent_session"] for i in listed["items"]] == ["cloud session", None]
    assert [i["agent_session"] for i in await api_items(client, list_id)] == [
        "cloud session",
        None,
    ]
    claim, update, other_claim = await events_since(db_session, before)
    assert_by_agent(claim, authorized)
    assert claim.action == "item.assigned"
    assert claim.details["agent_session"] == RESUME
    # Claiming an item that is already yours with another session only changes the session.
    assert update.action == "item.updated"
    assert update.details["changes"] == {"agent_session": {"old": RESUME, "new": "cloud session"}}
    assert other_claim.action == "item.assigned"
    assert "agent_session" not in other_claim.details


async def test_add_item_and_update_item_set_the_session(
    app: FastAPI, client: AsyncClient, db_session: AsyncSession
) -> None:
    _, token, list_id = await shared_list(client, db_session)

    async with mcp_client(app, token) as mcp:
        added = await call(mcp, "add_item", list_id=list_id, title="Dishes", session=RESUME)
        changed = await call(mcp, "update_item", item_id=added["id"], session="other")
        kept = await call(mcp, "update_item", item_id=added["id"], title="Plates")
        cleared = await call(mcp, "update_item", item_id=added["id"], session="")
        too_long = await error_of(mcp, "update_item", item_id=added["id"], session="x" * 501)

    assert added["agent_session"] == RESUME
    assert changed["agent_session"] == kept["agent_session"] == "other"
    assert cleared["agent_session"] is None
    assert "500" in too_long


async def test_add_comment_stores_the_session_with_the_comment(
    app: FastAPI, client: AsyncClient, db_session: AsyncSession
) -> None:
    _, token, list_id = await shared_list(client, db_session)
    item_id = await add_item(client, list_id, "Dishes")

    async with mcp_client(app, token) as mcp:
        added = await call(mcp, "add_comment", item_id=item_id, text="Started", session=RESUME)
        plain = await call(mcp, "add_comment", item_id=item_id, text="Still going")
        detail = await call(mcp, "get_item", item_id=item_id)

    assert added["agent_session"] == RESUME
    assert plain["agent_session"] is None
    assert [c["agent_session"] for c in detail["comments"]] == [RESUME, None]
    assert detail["agent_session"] is None
    assert [c["agent_session"] for c in await api_comments(client, item_id)] == [RESUME, None]


async def test_complete_item_fills_an_empty_session_but_does_not_overwrite_one(
    app: FastAPI, client: AsyncClient, db_session: AsyncSession
) -> None:
    _, token, list_id = await shared_list(client, db_session)
    empty_id = await add_item(client, list_id, "Dishes")
    set_id = await add_item(client, list_id, "Bins")
    await patch(client, set_id, agent_session="the first session")

    async with mcp_client(app, token) as mcp:
        filled = await call(mcp, "complete_item", item_id=empty_id, comment="Done", session=RESUME)
        kept = await call(mcp, "complete_item", item_id=set_id, comment="Done", session=RESUME)
        detail = await call(mcp, "get_item", item_id=set_id)

    assert filled["status"] == kept["status"] == "done"
    assert filled["agent_session"] == RESUME
    assert kept["agent_session"] == "the first session"
    assert [c["agent_session"] for c in detail["comments"]] == [RESUME]


async def test_complete_item_with_a_session_and_no_comment(
    app: FastAPI, client: AsyncClient, db_session: AsyncSession
) -> None:
    _, token, list_id = await shared_list(client, db_session)
    item_id = await add_item(client, list_id, "Dishes")

    async with mcp_client(app, token) as mcp:
        done = await call(mcp, "complete_item", item_id=item_id, session=RESUME)
        detail = await call(mcp, "get_item", item_id=item_id)

    assert (done["status"], done["agent_session"]) == ("done", RESUME)
    assert detail["comments"] == []


async def test_the_tools_and_the_instructions_explain_the_session(
    app: FastAPI, client: AsyncClient, db_session: AsyncSession
) -> None:
    _, token, _ = await shared_list(client, db_session)

    async with mcp_client(app, token) as mcp:
        tools = {tool.name: tool for tool in (await mcp.list_tools()).tools}
        instructions = mcp.instructions or ""

    for name in ("claim_item", "add_item", "update_item", "add_comment", "complete_item"):
        description = tools[name].input_schema["properties"]["session"]["description"]
        assert "claude --resume" in description, name
        assert "secret" in description, name
    assert "claude --resume" in instructions
    assert "claim_item" in instructions
