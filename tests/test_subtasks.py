"""Subtasks: items with a parent, one level deep, for the HTTP API and the MCP tools alike."""

from typing import Any

import pytest
from fastapi import FastAPI
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from tests.test_audit import all_events, last_event
from tests.test_item_moves import ada_list_again, move, order
from tests.test_items import ada_list, create
from tests.test_mcp import mcp_client
from tests.test_mcp_read_tools import call, error_of
from tests.test_mcp_write_tools import api_items, shared_list


async def add_subtask(
    client: AsyncClient, url: str, parent: dict[str, Any], title: str
) -> dict[str, Any]:
    response = await client.post(url, json={"title": title, "parent_id": parent["id"]})
    assert response.status_code == 201, response.text
    return response.json()


async def set_status(client: AsyncClient, item: dict[str, Any], status: str) -> Any:
    return await client.patch(f"/api/items/{item['id']}", json={"status": status})


async def statuses(client: AsyncClient, url: str) -> dict[str, str]:
    return {item["title"]: item["status"] for item in (await client.get(url)).json()}


async def tree(client: AsyncClient, url: str) -> dict[str, dict[str, Any]]:
    """A (a, b), B (c, d) and C in that order, by title."""
    items = {title: await create(client, url, title) for title in "ABC"}
    for parent, titles in (("A", "ab"), ("B", "cd")):
        for title in titles:
            items[title] = await add_subtask(client, url, items[parent], title)
    assert await order(client, url) == "AabBcdC"
    return items


async def test_a_subtask_is_an_item_right_after_its_parents_other_subtasks(
    client: AsyncClient, db_session: AsyncSession
) -> None:
    _, _, list_id, url = await ada_list(client)
    parent = await create(client, url, "Party")
    await create(client, url, "Taxes")

    first = await add_subtask(client, url, parent, "Cake")
    event = await last_event(db_session)
    await add_subtask(client, url, parent, "Music")

    assert parent["parent_id"] is None
    assert first["parent_id"] == parent["id"]
    assert (first["position"], first["status"]) == (2, "open")
    items = (await client.get(url)).json()
    assert [(item["title"], item["position"], item["parent_id"]) for item in items] == [
        ("Party", 1, None),
        ("Cake", 2, parent["id"]),
        ("Music", 3, parent["id"]),
        ("Taxes", 4, None),
    ]
    assert event.action == "item.created"
    assert event.details == {"title": "Cake", "parent": {"id": parent["id"], "title": "Party"}}
    # They count as the items they are.
    assert (await client.get(f"/api/lists/{list_id}")).json()["open_item_count"] == 4


async def test_subtasks_go_last_also_where_new_items_go_to_the_top(client: AsyncClient) -> None:
    _, _, list_id, url = await ada_list(client)
    await client.patch(f"/api/lists/{list_id}", json={"new_items_at": "top"})
    parent = await create(client, url, "A")
    await create(client, url, "B")
    for title in "ab":
        await add_subtask(client, url, parent, title)

    assert await order(client, url) == "BAab"


async def test_the_parent_must_be_an_open_item_of_the_list_that_is_no_subtask(
    client: AsyncClient,
) -> None:
    _, _, _, url = await ada_list(client)
    items = await tree(client, url)
    _, _, _, other_url = await ada_list_again(client)
    elsewhere = await create(client, other_url, "Elsewhere")
    assert (await set_status(client, items["C"], "done")).status_code == 200

    async def refused(parent: dict[str, Any]) -> tuple[int, str]:
        response = await client.post(url, json={"title": "x", "parent_id": parent["id"]})
        return response.status_code, response.json()["code"]

    assert await refused(elsewhere) == (422, "invalid_parent")
    assert await refused(items["a"]) == (422, "invalid_parent")
    assert await refused(items["C"]) == (409, "parent_is_done")
    assert await order(client, url) == "AabBcdC"


async def test_an_item_is_completed_after_its_subtasks(
    client: AsyncClient, db_session: AsyncSession
) -> None:
    _, _, _, url = await ada_list(client)
    items = await tree(client, url)

    two = await set_status(client, items["A"], "done")
    await set_status(client, items["a"], "done")
    one = await set_status(client, items["A"], "done")
    await set_status(client, items["b"], "done")
    done = await set_status(client, items["A"], "done")

    assert (two.status_code, two.json()) == (
        409,
        {
            "code": "open_subtasks",
            "detail": "This item has 2 open subtasks. Complete or delete them first.",
        },
    )
    assert one.status_code == 409
    assert one.json()["detail"] == "This item has 1 open subtask. Complete or delete it first."
    assert done.status_code == 200, done.text
    assert done.json()["status"] == "done"

    # A done item has no open subtasks: reopening one reopens the item, not the other subtask.
    count = len(await all_events(db_session))
    assert (await set_status(client, items["b"], "open")).status_code == 200
    now = await statuses(client, url)
    assert (now["A"], now["a"], now["b"]) == ("open", "done", "open")
    events = (await all_events(db_session))[count:]
    assert [(event.action, event.details["title"]) for event in events] == [
        ("item.reopened", "A"),
        ("item.reopened", "b"),
    ]


@pytest.mark.parametrize(
    ("moved", "before", "position", "expected"),
    [
        ("A", "C", 4, "BcdAabC"),
        ("A", None, 5, "BcdCAab"),
        ("B", "A", 1, "BcdAabC"),
        ("C", "B", 4, "AabCBcd"),
        ("C", "A", 1, "CAabBcd"),
        # Already there.
        ("A", "B", 1, "AabBcdC"),
        ("C", None, 7, "AabBcdC"),
        # Subtasks move among those of their parent; the end is after the last of them.
        ("b", "a", 2, "AbaBcdC"),
        ("c", None, 6, "AabBdcC"),
        ("d", None, 6, "AabBcdC"),
    ],
)
async def test_an_item_moves_with_its_subtasks(
    client: AsyncClient, moved: str, before: str | None, position: int, expected: str
) -> None:
    _, _, _, url = await ada_list(client)
    items = await tree(client, url)

    body = await move(client, items[moved], None if before is None else items[before])

    assert body["position"] == position
    assert await order(client, url) == expected


@pytest.mark.parametrize(("moved", "before"), [("C", "a"), ("A", "a"), ("a", "B"), ("a", "c")])
async def test_an_item_stays_on_its_level(client: AsyncClient, moved: str, before: str) -> None:
    _, _, _, url = await ada_list(client)
    items = await tree(client, url)

    response = await client.post(
        f"/api/items/{items[moved]['id']}/move", json={"before_item_id": items[before]["id"]}
    )

    assert response.status_code == 422
    assert response.json()["code"] == "invalid_before_item"
    assert await order(client, url) == "AabBcdC"


async def test_an_item_is_deleted_with_its_subtasks(
    client: AsyncClient, db_session: AsyncSession
) -> None:
    _, _, _, url = await ada_list(client)
    items = await tree(client, url)
    count = len(await all_events(db_session))

    assert (await client.delete(f"/api/items/{items['A']['id']}")).status_code == 204
    assert await order(client, url) == "BcdC"
    assert (await client.delete(f"/api/items/{items['c']['id']}")).status_code == 204
    assert await order(client, url) == "BdC"

    events = (await all_events(db_session))[count:]
    assert [(event.action, event.details["title"]) for event in events] == [
        ("item.deleted", "a"),
        ("item.deleted", "b"),
        ("item.deleted", "A"),
        ("item.deleted", "c"),
    ]


async def test_an_agent_adds_reads_and_completes_subtasks(
    app: FastAPI, client: AsyncClient, db_session: AsyncSession
) -> None:
    _, token, list_id = await shared_list(client, db_session)

    async with mcp_client(app, token) as mcp:
        parent = await call(mcp, "add_item", list_id=list_id, title="Release")
        step = await call(
            mcp, "add_item", list_id=list_id, title="Tag it", parent_item_id=parent["id"]
        )
        deeper = await error_of(
            mcp, "add_item", list_id=list_id, title="x", parent_item_id=step["id"]
        )
        listed = await call(mcp, "get_list", list_id=list_id)
        detail = await call(mcp, "get_item", item_id=parent["id"])
        step_detail = await call(mcp, "get_item", item_id=step["id"])
        refused = await error_of(mcp, "complete_item", item_id=parent["id"], comment="Released")
        await call(mcp, "complete_item", item_id=step["id"])
        completed = await call(mcp, "complete_item", item_id=parent["id"])

    assert parent["parent_item_id"] is None
    assert step["parent_item_id"] == parent["id"]
    assert "a subtask has no subtasks" in deeper
    assert [(item["title"], item["parent_item_id"]) for item in listed["items"]] == [
        ("Release", None),
        ("Tag it", parent["id"]),
    ]
    assert detail["parent"] is None
    assert detail["subtasks"] == [{"id": step["id"], "title": "Tag it", "status": "open"}]
    assert step_detail["parent"] == {"id": parent["id"], "title": "Release"}
    assert step_detail["subtasks"] == []
    assert refused.endswith(
        "This item has 1 open subtask. Complete or delete it first. get_item lists the subtasks."
    )
    assert completed["status"] == "done"
    # The refused completion did not leave its comment behind.
    assert [item["comment_count"] for item in await api_items(client, list_id)] == [0, 0]
