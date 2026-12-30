"""Making an existing item a subtask, moving a subtask to another item, and making it an item
of its own again, for the HTTP API and the MCP tools alike."""

import uuid
from typing import Any

import pytest
from fastapi import FastAPI
from httpx import AsyncClient
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from naezlo.models import ProjectRole
from tests.test_audit import all_events, last_event
from tests.test_item_moves import ada_list_again, order
from tests.test_items import ITEM_NOT_FOUND, ada_list, create, join
from tests.test_mcp import mcp_client
from tests.test_mcp_read_tools import add_item, call, error_of
from tests.test_mcp_scopes import setup
from tests.test_mcp_write_tools import assert_by_agent, shared_list
from tests.test_subtasks import set_status, tree


async def put_parent(
    client: AsyncClient, item: dict[str, Any], parent: dict[str, Any] | None
) -> Any:
    return await client.put(
        f"/api/items/{item['id']}/parent",
        json={"parent_id": None if parent is None else parent["id"]},
    )


@pytest.mark.parametrize(
    ("moved", "parent", "position", "expected"),
    [
        # An item becomes the last subtask: of an item before it, or after it.
        ("C", "A", 4, "AabCBcd"),
        ("C", "B", 7, "AabBcdC"),
        # A subtask goes to another item, up and down.
        ("a", "B", 6, "AbBcdaC"),
        ("c", "A", 4, "AabcBdC"),
        ("a", "C", 7, "AbBcdCa"),
        # An item of its own, right after the block of its former parent.
        ("a", None, 3, "AbaBcdC"),
        ("b", None, 3, "AabBcdC"),
        ("c", None, 6, "AabBdcC"),
    ],
)
async def test_an_item_gets_another_parent(
    client: AsyncClient,
    db_session: AsyncSession,
    moved: str,
    parent: str | None,
    position: int,
    expected: str,
) -> None:
    _, _, _, url = await ada_list(client)
    items = await tree(client, url)
    target = None if parent is None else items[parent]

    response = await put_parent(client, items[moved], target)

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["position"] == position
    assert body["parent_id"] == (None if target is None else target["id"])
    assert await order(client, url) == expected
    # The unique positions are checked at the commit, which a test never reaches.
    await db_session.execute(text("SET CONSTRAINTS ALL IMMEDIATE"))


async def test_everything_else_of_the_item_stays(client: AsyncClient) -> None:
    _, _, _, url = await ada_list(client)
    ada = (await client.get("/api/me")).json()["user"]
    items = await tree(client, url)
    item_url = f"/api/items/{items['C']['id']}"
    await client.patch(item_url, json={"notes": "Oat milk", "due_on": "2026-12-24"})
    await client.put(f"{item_url}/assignee", json={"kind": "user", "id": ada["id"]})
    await client.post(f"{item_url}/comments", json={"text": "Which shop?"})
    before = (await client.get(item_url)).json()

    after = (await put_parent(client, items["C"], items["A"])).json()

    changed = {"parent_id", "position", "updated_at"}
    assert {k: v for k, v in after.items() if k not in changed} == {
        k: v for k, v in before.items() if k not in changed
    }
    assert after["comment_count"] == 1
    assert after["assignee"]["id"] == ada["id"]


async def test_the_parent_it_already_has_changes_nothing(
    client: AsyncClient, db_session: AsyncSession
) -> None:
    _, _, _, url = await ada_list(client)
    items = await tree(client, url)
    count = len(await all_events(db_session))

    # "a" stays the first subtask, and an item of its own stays where it is.
    assert (await put_parent(client, items["a"], items["A"])).json() == items["a"]
    assert (await put_parent(client, items["B"], None)).status_code == 200

    assert await order(client, url) == "AabBcdC"
    assert len(await all_events(db_session)) == count


async def test_one_level_deep_and_in_the_same_list(client: AsyncClient) -> None:
    _, _, _, url = await ada_list(client)
    items = await tree(client, url)
    _, _, _, other_url = await ada_list_again(client)
    elsewhere = await create(client, other_url, "Elsewhere")

    async def refused(item: str, parent: dict[str, Any]) -> tuple[int, str, str]:
        response = await put_parent(client, items[item], parent)
        return response.status_code, response.json()["code"], response.json()["detail"]

    not_here = (422, "invalid_parent", "The parent is not an item of this list")
    assert await refused("C", elsewhere) == not_here
    assert await refused("C", {"id": str(uuid.uuid4())}) == not_here
    assert (await refused("C", items["a"]))[:2] == (422, "invalid_parent")
    assert (await refused("C", items["C"]))[:2] == (422, "invalid_parent")
    status, code, detail = await refused("A", items["C"])
    assert (status, code) == (422, "invalid_parent")
    assert "subtasks of its own" in detail
    # The field has to be there: an empty body changes nothing.
    assert (await client.put(f"/api/items/{items['a']['id']}/parent", json={})).status_code == 422
    assert await order(client, url) == "AabBcdC"


async def test_a_done_item_has_no_open_subtasks(client: AsyncClient) -> None:
    _, _, _, url = await ada_list(client)
    items = await tree(client, url)
    assert (await set_status(client, items["C"], "done")).status_code == 200

    refused = await put_parent(client, items["a"], items["C"])
    assert (refused.status_code, refused.json()["code"]) == (409, "parent_is_done")

    # A done item goes under a done one and under an open one, and stays done.
    assert (await set_status(client, items["a"], "done")).status_code == 200
    under_done = await put_parent(client, items["a"], items["C"])
    assert (under_done.status_code, under_done.json()["status"]) == (200, "done")
    under_open = await put_parent(client, items["a"], items["B"])
    assert (under_open.status_code, under_open.json()["status"]) == (200, "done")
    assert await order(client, url) == "AbBcdaC"


async def test_it_needs_the_editor_role(
    client: AsyncClient, other_client: AsyncClient, db_session: AsyncSession
) -> None:
    org_id, project_id, _, url = await ada_list(client)
    items = await tree(client, url)

    grace_id = await join(db_session, other_client, org_id, project_id, None)
    hidden = await put_parent(other_client, items["C"], items["A"])
    assert (hidden.status_code, hidden.json()) == (404, ITEM_NOT_FOUND)

    for role, status in ((ProjectRole.VIEWER, 403), (ProjectRole.EDITOR, 200)):
        response = await client.put(
            f"/api/projects/{project_id}/grants",
            json={"principal_kind": "user", "principal_id": grace_id, "role": role.value},
        )
        assert response.status_code == 200, response.text
        response = await put_parent(other_client, items["C"], items["A"])
        assert response.status_code == status, response.text


async def test_the_audit_log_has_the_old_and_the_new_parent(
    client: AsyncClient, db_session: AsyncSession
) -> None:
    _, _, list_id, url = await ada_list(client)
    items = await tree(client, url)
    a = {"id": items["A"]["id"], "title": "A"}
    b = {"id": items["B"]["id"], "title": "B"}

    for parent, details in (
        ("A", {"title": "C", "parent": a, "previous_parent": None}),
        ("B", {"title": "C", "parent": b, "previous_parent": a}),
        (None, {"title": "C", "parent": None, "previous_parent": b}),
    ):
        response = await put_parent(client, items["C"], None if parent is None else items[parent])
        assert response.status_code == 200, response.text
        event = await last_event(db_session)
        assert event.action == "item.moved"
        assert event.target_id == uuid.UUID(items["C"]["id"])
        assert event.list_id == uuid.UUID(list_id)
        assert event.details == details


async def test_an_agent_changes_the_parent(
    app: FastAPI, client: AsyncClient, db_session: AsyncSession
) -> None:
    authorized, token, list_id = await shared_list(client, db_session)
    party, cake, taxes = [
        await add_item(client, list_id, title) for title in ("Party", "Cake", "Taxes")
    ]

    async with mcp_client(app, token) as mcp:
        under = await call(mcp, "set_item_parent", item_id=taxes, parent_item_id=party)
        event = await last_event(db_session)
        deeper = await error_of(mcp, "set_item_parent", item_id=cake, parent_item_id=taxes)
        has_steps = await error_of(mcp, "set_item_parent", item_id=party, parent_item_id=cake)
        moved = await call(mcp, "set_item_parent", item_id=taxes, parent_item_id=cake)
        own = await call(mcp, "set_item_parent", item_id=taxes)
        unknown = await error_of(mcp, "set_item_parent", item_id=str(uuid.uuid4()))

    assert (under["parent_item_id"], under["position"]) == (party, 2)
    assert_by_agent(event, authorized)
    assert "a subtask has no subtasks" in deeper
    assert "subtasks of its own" in has_steps
    assert (moved["parent_item_id"], moved["position"]) == (cake, 3)
    assert (own["parent_item_id"], own["position"]) == (None, 3)
    assert "not found" in unknown


@pytest.mark.parametrize("kind", ["project", "list"])
async def test_a_constrained_connection_changes_parents_inside_it_only(
    app: FastAPI, client: AsyncClient, db_session: AsyncSession, kind: str
) -> None:
    s = await setup(client, db_session)
    step = await add_item(client, s.first, "Step")

    path = f"/mcp/p/{s.project}" if kind == "project" else f"/mcp/l/{s.first}"

    async with mcp_client(app, s.token, path=path) as mcp:
        under = await call(mcp, "set_item_parent", item_id=step, parent_item_id=s.first_item)
        own = await call(mcp, "set_item_parent", item_id=step)
        outside = await error_of(mcp, "set_item_parent", item_id=s.elsewhere_item)
        other_list = await error_of(
            mcp, "set_item_parent", item_id=step, parent_item_id=s.second_item
        )

    assert under["parent_item_id"] == s.first_item
    assert own["parent_item_id"] is None
    assert f"Item {s.elsewhere_item} not found" in outside
    assert "not an item of this list" in other_list
