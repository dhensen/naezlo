"""Moving an item to another list: what comes along, who may, what the logs say, and what
happens to requests that meet the move halfway. For the HTTP API and the MCP tools alike."""

import asyncio
import uuid
from collections.abc import Awaitable, Callable
from datetime import date
from typing import Any

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from sqlalchemy import delete, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from naezlo.app import create_app
from naezlo.config import Settings
from naezlo.db import transaction
from naezlo.errors import AppError
from naezlo.models import (
    Item,
    ItemStatus,
    ListRole,
    Organization,
    PrincipalKind,
    Project,
    ProjectRole,
    TodoList,
    User,
)
from naezlo.principals import Principal
from naezlo.services.comments import add_comment
from naezlo.services.items import (
    assign_item,
    create_item,
    delete_item,
    move_item,
    move_item_to_list,
    set_item_parent,
    unassign_item,
    update_item,
)
from tests.helpers import grant_list_role, sign_in
from tests.test_audit import all_events
from tests.test_comments import comment, comments_of
from tests.test_item_moves import order
from tests.test_items import LIST_NOT_FOUND, ada_list, create, join
from tests.test_mcp import mcp_client
from tests.test_mcp_read_tools import add_list, call, error_of
from tests.test_mcp_scopes import setup
from tests.test_subtasks import add_subtask, tree


def items_url(list_id: str) -> str:
    return f"/api/lists/{list_id}/items"


async def list_elsewhere(client: AsyncClient, org_id: str, **fields: Any) -> tuple[str, str]:
    """A list "Groceries" in a project of its own: (project id, list id)."""
    response = await client.post(f"/api/orgs/{org_id}/projects", json={"name": "Household"})
    assert response.status_code == 201, response.text
    project_id = response.json()["id"]
    response = await client.post(
        f"/api/projects/{project_id}/lists", json={"name": "Groceries", **fields}
    )
    assert response.status_code == 201, response.text
    return project_id, response.json()["id"]


async def to_list(client: AsyncClient, item: dict[str, Any], list_id: str) -> Any:
    return await client.post(f"/api/items/{item['id']}/move-to-list", json={"list_id": list_id})


async def log(client: AsyncClient, list_id: str) -> list[dict[str, Any]]:
    """The events of the list, oldest first."""
    response = await client.get(f"/api/lists/{list_id}/audit")
    assert response.status_code == 200, response.text
    return response.json()["events"][::-1]


@pytest.mark.parametrize(
    ("moved", "at", "position", "left", "arrived"),
    [
        # With its subtasks, where new items go in the other list.
        ("A", "bottom", 3, "BcdC", "XYAab"),
        ("B", "top", 1, "AabC", "BcdXY"),
        ("C", "bottom", 3, "AabBcd", "XYC"),
        # A subtask becomes an item of its own.
        ("a", "bottom", 3, "AbBcdC", "XYa"),
        ("d", "top", 1, "AabBcC", "dXY"),
    ],
)
async def test_an_item_moves_to_a_list_of_another_project(
    client: AsyncClient,
    db_session: AsyncSession,
    moved: str,
    at: str,
    position: int,
    left: str,
    arrived: str,
) -> None:
    org_id, _, _, url = await ada_list(client)
    items = await tree(client, url)
    _, target = await list_elsewhere(client, org_id, new_items_at=at)
    for title in "XY" if at == "bottom" else "YX":
        await create(client, items_url(target), title)

    response = await to_list(client, items[moved], target)

    assert response.status_code == 200, response.text
    body = response.json()
    assert (body["id"], body["list_id"]) == (items[moved]["id"], target)
    assert (body["position"], body["parent_id"]) == (position, None)
    assert await order(client, url) == left
    assert await order(client, items_url(target)) == arrived
    after = {item["title"]: item for item in (await client.get(items_url(target))).json()}
    for title in arrived:
        if title in "ab" and moved == "A":
            assert after[title]["parent_id"] == items["A"]["id"]
            assert after[title]["updated_at"] == items[title]["updated_at"]
    # The unique positions are checked at the commit, which a test never reaches.
    await db_session.execute(text("SET CONSTRAINTS ALL IMMEDIATE"))


async def test_it_stays_the_same_item(client: AsyncClient) -> None:
    org_id, _, _, url = await ada_list(client)
    _, target = await list_elsewhere(client, org_id)
    ada = (await client.get("/api/me")).json()["user"]
    item = await create(client, url, "Buy oats", notes="Two bags")
    item_url = f"/api/items/{item['id']}"
    step = await add_subtask(client, url, item, "Find a bag")
    await comment(client, item["id"], "Which brand?")
    await client.put(f"{item_url}/assignee", json={"kind": "user", "id": ada["id"]})
    await client.patch(f"/api/items/{step['id']}", json={"status": "done"})
    await client.patch(
        item_url, json={"status": "done", "due_on": "2026-12-24", "agent_session": "s1"}
    )
    before = (await client.get(item_url)).json()

    after = (await to_list(client, item, target)).json()

    changed = {"list_id", "position", "updated_at"}
    assert {k: v for k, v in after.items() if k not in changed} == {
        k: v for k, v in before.items() if k not in changed
    }
    assert after["status"] == "done"
    assert after["assignee"]["id"] == ada["id"]
    assert [each["text"] for each in await comments_of(client, item["id"])] == ["Which brand?"]
    # Its link leads there.
    location = (await client.get(f"{item_url}/location")).json()
    assert location["list_id"] == target


async def test_the_list_it_is_in_changes_nothing(
    client: AsyncClient, db_session: AsyncSession
) -> None:
    _, _, list_id, url = await ada_list(client)
    items = await tree(client, url)
    count = len(await all_events(db_session))

    # Also for a subtask: it stays one.
    response = await to_list(client, items["a"], list_id)

    assert (response.status_code, response.json()) == (200, items["a"])
    assert await order(client, url) == "AabBcdC"
    assert len(await all_events(db_session)) == count


async def test_it_needs_the_editor_role_on_both_lists(
    client: AsyncClient, other_client: AsyncClient, db_session: AsyncSession
) -> None:
    org_id, project_id, _, url = await ada_list(client)
    item = await create(client, url)
    _, target = await list_elsewhere(client, org_id)
    grace_id = await join(db_session, other_client, org_id, project_id, ProjectRole.EDITOR)

    async def grant(list_id: str, role: str) -> None:
        response = await client.put(
            f"/api/lists/{list_id}/grants",
            json={"principal_kind": "user", "principal_id": grace_id, "role": role},
        )
        assert response.status_code == 200, response.text

    # A list Grace cannot see is no list, like one that does not exist.
    hidden = await to_list(other_client, item, target)
    unknown = await to_list(other_client, item, str(uuid.uuid4()))
    assert (hidden.status_code, hidden.json()) == (404, LIST_NOT_FOUND)
    assert (unknown.status_code, unknown.json()) == (404, LIST_NOT_FOUND)

    await grant(target, "viewer")
    reader = await to_list(other_client, item, target)
    assert (reader.status_code, reader.json()["code"]) == (403, "forbidden")

    await grant(target, "editor")
    await grant(item["list_id"], "viewer")
    leaving = await to_list(other_client, item, target)
    assert (leaving.status_code, leaving.json()["code"]) == (403, "forbidden")

    await grant(item["list_id"], "editor")
    assert (await to_list(other_client, item, target)).status_code == 200


async def test_people_do_not_move_items_into_an_ai_only_list(client: AsyncClient) -> None:
    org_id, _, _, url = await ada_list(client)
    item = await create(client, url)
    _, target = await list_elsewhere(client, org_id, mode="ai_only")

    response = await to_list(client, item, target)

    assert (response.status_code, response.json()["code"]) == (403, "list_ai_only")


async def test_an_item_stays_in_its_organization(client: AsyncClient) -> None:
    _, _, _, url = await ada_list(client)
    item = await create(client, url)
    other = await client.post("/api/orgs", json={"name": "Choir"})
    _, target = await list_elsewhere(client, other.json()["id"])

    response = await to_list(client, item, target)

    assert (response.status_code, response.json()) == (404, LIST_NOT_FOUND)
    assert (await client.get(f"/api/items/{item['id']}")).json() == item


async def test_an_assignee_who_cannot_change_the_other_list_is_taken_off(
    client: AsyncClient, other_client: AsyncClient, db_session: AsyncSession
) -> None:
    org_id, project_id, list_id, url = await ada_list(client)
    items = await tree(client, url)
    _, target = await list_elsewhere(client, org_id)
    grace_id = await join(db_session, other_client, org_id, project_id, ProjectRole.EDITOR)
    # Seeing the other list is not enough.
    await grant_list_role(db_session, target, grace_id, ListRole.VIEWER)
    ada = (await client.get("/api/me")).json()["user"]
    for title, who in (("A", grace_id), ("a", ada["id"]), ("b", grace_id)):
        response = await client.put(
            f"/api/items/{items[title]['id']}/assignee", json={"kind": "user", "id": who}
        )
        assert response.status_code == 200, response.text

    moved = await to_list(client, items["A"], target)

    assert moved.json()["assignee"] is None
    after = {
        item["title"]: item["assignee"] for item in (await client.get(items_url(target))).json()
    }
    assert after["A"] is None
    assert after["a"]["name"] == "Ada"
    assert after["b"] is None
    # Not only hidden: they are not back once they get access.
    row = await db_session.get(Item, uuid.UUID(items["b"]["id"]))
    assert row is not None
    assert (row.assignee_kind, row.assignee_id) == (None, None)
    grace = {"kind": "user", "id": grace_id, "name": "Grace"}
    assert [(event["action"], event["details"]) for event in (await log(client, list_id))[-3:]] == [
        ("item.unassigned", {"title": "A", "previous_assignee": grace}),
        ("item.unassigned", {"title": "b", "previous_assignee": grace}),
        ("item.moved_to_list", {"title": "A", "from_list_id": list_id, "to_list_id": target}),
    ]


async def test_both_logs_have_the_move_without_the_name_of_the_other_list(
    client: AsyncClient, db_session: AsyncSession
) -> None:
    org_id, project_id, list_id, url = await ada_list(client)
    item = await create(client, url, "Buy oats")
    other_project, target = await list_elsewhere(client, org_id)

    assert (await to_list(client, item, target)).status_code == 200

    details = {"title": "Buy oats", "from_list_id": list_id, "to_list_id": target}
    left, arrived = (await all_events(db_session))[-2:]
    assert (left.project_id, left.list_id) == (uuid.UUID(project_id), uuid.UUID(list_id))
    assert (arrived.project_id, arrived.list_id) == (uuid.UUID(other_project), uuid.UUID(target))
    for event in (left, arrived):
        assert event.action == "item.moved_to_list"
        assert event.target_id == uuid.UUID(item["id"])
        assert event.details == details
        assert "Groceries" not in str(event.details)
        assert "Launch" not in str(event.details)
    assert (await log(client, list_id))[-1]["details"] == details
    assert (await log(client, target))[-1]["details"] == details


async def test_a_comment_deleted_after_the_move_leaves_the_old_log_too(
    client: AsyncClient,
) -> None:
    org_id, _, list_id, url = await ada_list(client)
    _, target = await list_elsewhere(client, org_id)
    item = await create(client, url)
    added = await comment(client, item["id"], "The code is 1234")
    assert (await to_list(client, item, target)).status_code == 200

    assert (await client.delete(f"/api/comments/{added['id']}")).status_code == 204

    assert "1234" not in str(await log(client, list_id))
    assert "1234" not in str(await log(client, target))
    assert (await log(client, target))[-1]["action"] == "item.comment_deleted"


# --- A request that was checked for the old list ---

Change = Callable[[AsyncSession, Principal, Item, TodoList, Project], Awaitable[object]]

CHANGES: dict[str, Change] = {
    "title": lambda s, p, i, _l, _p: update_item(s, p, i, title="New"),
    "status": lambda s, p, i, _l, _p: update_item(s, p, i, status=ItemStatus.DONE),
    "due date": lambda s, p, i, _l, _p: update_item(
        s, p, i, due_on=date(2026, 12, 24), set_due_on=True
    ),
    "move": lambda s, p, i, _l, _p: move_item(s, p, i, None),
    "parent": lambda s, p, i, _l, _p: set_item_parent(s, p, i, None),
    "delete": lambda s, p, i, _l, _p: delete_item(s, p, i),
    "assign": lambda s, p, i, todo_list, project: assign_item(
        s, p, i, todo_list, project, p.kind, p.id
    ),
    "unassign": lambda s, p, i, todo_list, project: unassign_item(s, p, i, todo_list, project),
    "comment": lambda s, p, i, _l, _p: add_comment(s, p, i, "Hello"),
}


async def checked(
    client: AsyncClient, session: AsyncSession
) -> tuple[Principal, Item, TodoList, Project, TodoList, Project]:
    """Ada as the actor, an item with its list and project as a request has them after its
    permission check, and another list with its project. Both lists have a second item."""
    org_id, project_id, list_id, url = await ada_list(client)
    item_id = (await create(client, url, "A"))["id"]
    await create(client, url, "B")
    other_project, target = await list_elsewhere(client, org_id)
    await create(client, items_url(target), "X")
    user = (await session.scalars(select(User).where(User.email == "ada@example.com"))).one()
    return (
        Principal.for_user(user, uuid.UUID(org_id)),
        await session.get_one(Item, uuid.UUID(item_id)),
        await session.get_one(TodoList, uuid.UUID(list_id)),
        await session.get_one(Project, uuid.UUID(project_id)),
        await session.get_one(TodoList, uuid.UUID(target)),
        await session.get_one(Project, uuid.UUID(other_project)),
    )


async def moved_by_someone_else(session: AsyncSession, item: Item, target: TodoList) -> None:
    """The row is in the other list, while the loaded object still says the first one: what a
    request sees that waited for the lock."""
    await session.execute(
        text("UPDATE items SET list_id = :target, position = 2 WHERE id = :item"),
        {"target": target.id, "item": item.id},
    )
    await session.execute(
        text("UPDATE items SET position = 1 WHERE list_id = :source"), {"source": item.list_id}
    )
    assert item.list_id != target.id


@pytest.mark.parametrize("change", CHANGES)
async def test_a_change_that_meets_the_move_is_refused(
    client: AsyncClient, db_session: AsyncSession, change: str
) -> None:
    principal, item, source, project, target, _ = await checked(client, db_session)
    await moved_by_someone_else(db_session, item, target)
    events = len(await all_events(db_session))

    with pytest.raises(AppError) as refused:
        await CHANGES[change](db_session, principal, item, source, project)

    assert (refused.value.status_code, refused.value.code) == (409, "item_moved")
    assert await order(client, items_url(str(source.id))) == "B"
    assert await order(client, items_url(str(target.id))) == "XA"
    assert len(await all_events(db_session)) == events
    assert (item.status, item.assignee_id) == (ItemStatus.OPEN, None)


@pytest.mark.parametrize("change", CHANGES)
async def test_a_change_that_meets_a_deletion_is_not_found(
    client: AsyncClient, db_session: AsyncSession, change: str
) -> None:
    principal, item, source, project, _, _ = await checked(client, db_session)
    await db_session.execute(text("DELETE FROM items WHERE id = :id"), {"id": item.id})

    with pytest.raises(AppError) as refused:
        await CHANGES[change](db_session, principal, item, source, project)

    assert (refused.value.status_code, refused.value.detail) == (404, "Item not found")


async def test_a_second_move_that_meets_the_first_is_refused(
    client: AsyncClient, db_session: AsyncSession
) -> None:
    principal, item, source, _, target, target_project = await checked(client, db_session)
    await moved_by_someone_else(db_session, item, target)

    with pytest.raises(AppError) as refused:
        await move_item_to_list(db_session, principal, item, target, target_project)

    assert refused.value.code == "item_moved"
    assert await order(client, items_url(str(source.id))) == "B"
    assert await order(client, items_url(str(target.id))) == "XA"


async def test_a_subtask_is_not_added_under_an_item_that_left(
    client: AsyncClient, db_session: AsyncSession
) -> None:
    principal, item, source, _, target, _ = await checked(client, db_session)
    await moved_by_someone_else(db_session, item, target)

    with pytest.raises(AppError) as refused:
        await create_item(db_session, principal, source, "Step", parent_id=item.id)

    assert refused.value.code == "invalid_parent"


async def test_a_list_that_was_deleted_meanwhile_is_not_found(
    client: AsyncClient, db_session: AsyncSession
) -> None:
    principal, item, source, _, target, target_project = await checked(client, db_session)
    await db_session.execute(text("DELETE FROM todo_lists WHERE id = :id"), {"id": target.id})

    with pytest.raises(AppError) as refused:
        await move_item_to_list(db_session, principal, item, target, target_project)

    assert (refused.value.status_code, refused.value.detail) == (404, "List not found")
    assert await order(client, items_url(str(source.id))) == "AB"


async def test_moves_in_opposite_directions_at_the_same_moment(settings: Settings) -> None:
    """Requests with a transaction of their own, which commit: no deadlock, positions 1 to n
    (the constraint is checked at every commit), and a change that comes too late is refused.
    It removes what it made."""
    app = create_app(settings)
    email = f"moves-{uuid.uuid7()}@example.com"
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        org_id = (await sign_in(client, email, "Mover"))["organizations"][0]["id"]
        try:
            _, one = await list_elsewhere(client, org_id)
            _, two = await list_elsewhere(client, org_id, new_items_at="top")
            here = [await create(client, items_url(one), title) for title in "ABCD"]
            there = [await create(client, items_url(two), title) for title in "WXYZ"]

            answers = await asyncio.gather(
                *(to_list(client, item, two) for item in here),
                *(to_list(client, item, one) for item in there),
                *(
                    client.post(f"/api/items/{item['id']}/move", json={"before_item_id": None})
                    for item in (*here, *there)
                ),
                *(
                    client.patch(f"/api/items/{item['id']}", json={"status": "done"})
                    for item in (*here, *there)
                ),
                *(
                    client.post(f"/api/items/{item['id']}/comments", json={"text": "Hello"})
                    for item in (*here, *there)
                ),
            )

            assert [answer.status_code for answer in answers[:8]] == [200] * 8
            for answer in answers[8:]:
                assert answer.status_code in (200, 201) or (
                    answer.json()["code"] in ("item_moved", "invalid_before_item")
                ), answer.text
            assert sorted(await order(client, items_url(one))) == list("WXYZ")
            assert sorted(await order(client, items_url(two))) == list("ABCD")
        finally:
            async with transaction(app.state.session_factory) as session:
                await session.execute(
                    delete(Organization).where(Organization.id == uuid.UUID(org_id))
                )
                await session.execute(delete(User).where(User.email == email))


# --- The lists an item can go to ---


async def test_the_lists_of_an_organization_that_someone_can_see(
    client: AsyncClient,
    other_client: AsyncClient,
    third_client: AsyncClient,
    db_session: AsyncSession,
) -> None:
    org_id, project_id, list_id, _ = await ada_list(client)
    other_project, groceries = await list_elsewhere(client, org_id)
    robots = await add_list(client, project_id, "Robots", "ai_only")
    grace_id = await join(db_session, other_client, org_id, project_id, None)
    await grant_list_role(db_session, groceries, grace_id, ListRole.VIEWER)
    url = f"/api/orgs/{org_id}/lists"

    everything = (await client.get(url)).json()

    # By project, the oldest first, and then in the project's order.
    assert [entry["id"] for entry in everything] == [list_id, robots, groceries]
    assert everything[2] == {
        "id": groceries,
        "name": "Groceries",
        "project_id": other_project,
        "project_name": "Household",
        "actions": ["read", "change_items", "comment", "edit_list", "administer"],
    }
    assert "change_items" not in everything[1]["actions"]
    # Someone with a grant on one list sees that one, with what they may do.
    (shared,) = (await other_client.get(url)).json()
    assert (shared["id"], shared["actions"]) == (groceries, ["read"])
    await sign_in(third_client, "alan@example.com", "Alan")
    assert (await third_client.get(url)).status_code == 404


# --- MCP ---


async def test_an_agent_moves_an_item_with_its_subtasks_and_comments(
    app: FastAPI, client: AsyncClient, db_session: AsyncSession
) -> None:
    s = await setup(client, db_session)
    parent = {"id": s.first_item}
    step = await add_subtask(client, items_url(s.first), parent, "Step")
    await comment(client, s.first_item, "Progress")

    async with mcp_client(app, s.token) as mcp:
        await call(mcp, "claim_item", item_id=s.first_item)
        moved = await call(mcp, "move_item_to_list", item_id=s.first_item, list_id=s.elsewhere)
        event = (await all_events(db_session))[-1]
        detail = await call(mcp, "get_item", item_id=s.first_item)
        no_list = await error_of(
            mcp, "move_item_to_list", item_id=s.first_item, list_id=str(uuid.uuid4())
        )
        no_item = await error_of(
            mcp, "move_item_to_list", item_id=str(uuid.uuid4()), list_id=s.first
        )

    assert (moved["id"], moved["list_id"], moved["position"]) == (s.first_item, s.elsewhere, 2)
    assert moved["assigned_to_you"] is True
    assert (event.actor_kind, event.action) == (PrincipalKind.AGENT, "item.moved_to_list")
    assert [each["id"] for each in detail["subtasks"]] == [step["id"]]
    assert [each["text"] for each in detail["comments"]] == ["Progress"]
    assert "List" in no_list
    assert "not found" in no_list
    assert "not found" in no_item
    assert (await client.get(items_url(s.first))).json() == []


async def test_an_agent_does_not_take_an_item_off_someone(
    app: FastAPI, client: AsyncClient, other_client: AsyncClient, db_session: AsyncSession
) -> None:
    s = await setup(client, db_session)
    org_id = (await client.get("/api/me")).json()["organizations"][0]["id"]
    grace_id = await join(db_session, other_client, org_id, s.project, ProjectRole.EDITOR)
    step = await add_subtask(client, items_url(s.first), {"id": s.first_item}, "Step")
    await client.put(f"/api/items/{step['id']}/assignee", json={"kind": "user", "id": grace_id})

    async with mcp_client(app, s.token) as mcp:
        refused = await error_of(
            mcp, "move_item_to_list", item_id=s.first_item, list_id=s.elsewhere
        )
        # Where Grace can go on with it, it may go.
        allowed = await call(mcp, "move_item_to_list", item_id=s.first_item, list_id=s.second)
        # Someone who lost access counts as nobody.
        response = await client.put(
            f"/api/projects/{s.project}/grants",
            json={"principal_kind": "user", "principal_id": grace_id, "role": "viewer"},
        )
        assert response.status_code == 200, response.text
        away = await call(mcp, "move_item_to_list", item_id=s.first_item, list_id=s.elsewhere)

    assert "This item is assigned to Grace, who cannot change the items of that list" in refused
    assert allowed["list_id"] == s.second
    assert away["list_id"] == s.elsewhere


@pytest.mark.parametrize("kind", ["project", "list"])
async def test_a_constrained_connection_moves_items_inside_it_only(
    app: FastAPI, client: AsyncClient, db_session: AsyncSession, kind: str
) -> None:
    s = await setup(client, db_session)
    path = f"/mcp/p/{s.project}" if kind == "project" else f"/mcp/l/{s.first}"

    async with mcp_client(app, s.token, path=path) as mcp:
        if kind == "list":
            hidden = await error_of(
                mcp, "move_item_to_list", item_id=s.first_item, list_id=s.second
            )
            assert "Unknown tool: move_item_to_list" in hidden
            return
        outside = await error_of(
            mcp, "move_item_to_list", item_id=s.first_item, list_id=s.elsewhere
        )
        inwards = await error_of(
            mcp, "move_item_to_list", item_id=s.elsewhere_item, list_id=s.first
        )
        moved = await call(mcp, "move_item_to_list", item_id=s.first_item, list_id=s.second)

    assert f"List {s.elsewhere} not found" in outside
    assert f"Item {s.elsewhere_item} not found" in inwards
    assert moved["list_id"] == s.second
