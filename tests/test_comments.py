"""Comments on items: adding, reading and deleting them, who may do which, and the names of
who created an item, completed it or wrote a comment."""

import uuid
from typing import Any

import pytest
from httpx import AsyncClient
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from naezlo.models import Agent, ItemComment, ItemStatus, ListMode, ProjectRole, TodoList
from naezlo.principals import Principal
from naezlo.services.comments import add_comment
from naezlo.services.items import create_item, shorten, update_item
from tests.test_items import ada_list, create, join


async def comment(client: AsyncClient, item_id: str, text: str) -> dict[str, Any]:
    response = await client.post(f"/api/items/{item_id}/comments", json={"text": text})
    assert response.status_code == 201, response.text
    return response.json()


async def comments_of(client: AsyncClient, item_id: str) -> list[dict[str, Any]]:
    response = await client.get(f"/api/items/{item_id}/comments")
    assert response.status_code == 200, response.text
    return response.json()


async def test_add_and_read_comments(client: AsyncClient) -> None:
    _, _, _, url = await ada_list(client)
    item = await create(client, url, "Buy domain")
    ada_id = (await client.get("/api/me")).json()["user"]["id"]

    first = await comment(client, item["id"], "  Ordered it.\nWaiting for DNS.  ")
    second = await comment(client, item["id"], "DNS is live.")

    assert set(first) == {
        "id",
        "item_id",
        "author",
        "text",
        "agent_session",
        "created_at",
        "can_delete",
    }
    assert first["agent_session"] is None
    assert first["item_id"] == item["id"]
    assert first["author"] == {"kind": "user", "id": ada_id, "name": "Ada"}
    assert first["text"] == "Ordered it.\nWaiting for DNS."
    assert first["created_at"]
    assert first["can_delete"] is True
    # Oldest first.
    assert [c["id"] for c in await comments_of(client, item["id"])] == [first["id"], second["id"]]


async def test_the_item_counts_its_comments(client: AsyncClient) -> None:
    _, _, _, url = await ada_list(client)
    item = await create(client, url, "Buy domain")
    other = await create(client, url, "Write copy")
    await comment(client, item["id"], "One")
    await comment(client, item["id"], "Two")

    assert [i["comment_count"] for i in (await client.get(url)).json()] == [2, 0]
    assert (await client.get(f"/api/items/{item['id']}")).json()["comment_count"] == 2
    assert (await client.get(f"/api/items/{other['id']}")).json()["comment_count"] == 0
    assert other["comment_count"] == 0


@pytest.mark.parametrize("text", ["", "   ", "x" * 10001, None])
async def test_a_bad_comment_is_refused(client: AsyncClient, text: str | None) -> None:
    _, _, _, url = await ada_list(client)
    item = await create(client, url)

    response = await client.post(f"/api/items/{item['id']}/comments", json={"text": text})

    assert response.status_code == 422
    assert await comments_of(client, item["id"]) == []


async def test_a_comment_of_the_longest_length_is_kept(client: AsyncClient) -> None:
    _, _, _, url = await ada_list(client)
    item = await create(client, url)

    assert (await comment(client, item["id"], "x" * 10000))["text"] == "x" * 10000


async def test_a_viewer_reads_comments_but_does_not_add_one(
    client: AsyncClient, other_client: AsyncClient, db_session: AsyncSession
) -> None:
    org_id, project_id, _, url = await ada_list(client)
    item = await create(client, url)
    await comment(client, item["id"], "Ordered it.")
    await join(db_session, other_client, org_id, project_id, ProjectRole.VIEWER)

    [seen] = await comments_of(other_client, item["id"])
    response = await other_client.post(f"/api/items/{item['id']}/comments", json={"text": "Hi"})

    assert seen["text"] == "Ordered it."
    assert seen["can_delete"] is False
    assert response.status_code == 403
    assert response.json()["code"] == "forbidden"


async def test_people_do_not_comment_in_an_ai_only_list(client: AsyncClient) -> None:
    _, _, list_id, url = await ada_list(client)
    item = await create(client, url)
    response = await client.patch(f"/api/lists/{list_id}", json={"mode": "ai_only"})
    assert response.status_code == 200, response.text

    response = await client.post(f"/api/items/{item['id']}/comments", json={"text": "Hi"})

    assert response.status_code == 403
    assert response.json()["code"] == "list_ai_only"
    assert "comment" not in (await client.get(f"/api/lists/{list_id}")).json()["actions"]


async def test_without_access_comments_do_not_exist(
    client: AsyncClient, other_client: AsyncClient, db_session: AsyncSession
) -> None:
    org_id, project_id, _, url = await ada_list(client)
    item = await create(client, url)
    made = await comment(client, item["id"], "Secret")
    # A member of the organization without any role on the project.
    await join(db_session, other_client, org_id, project_id, None)

    read = await other_client.get(f"/api/items/{item['id']}/comments")
    added = await other_client.post(f"/api/items/{item['id']}/comments", json={"text": "Hi"})
    deleted = await other_client.delete(f"/api/comments/{made['id']}")
    unknown = await client.delete(f"/api/comments/{uuid.uuid4()}")

    assert (read.status_code, read.json()["detail"]) == (404, "Item not found")
    assert (added.status_code, added.json()["detail"]) == (404, "Item not found")
    assert (deleted.status_code, deleted.json()["detail"]) == (404, "Comment not found")
    assert (unknown.status_code, unknown.json()["detail"]) == (404, "Comment not found")
    assert len(await comments_of(client, item["id"])) == 1


async def test_the_author_or_a_list_admin_deletes_a_comment(
    client: AsyncClient, other_client: AsyncClient, db_session: AsyncSession
) -> None:
    org_id, project_id, _, url = await ada_list(client)
    item = await create(client, url)
    await join(db_session, other_client, org_id, project_id, ProjectRole.EDITOR)
    by_ada = await comment(client, item["id"], "By Ada")
    by_grace = await comment(other_client, item["id"], "By Grace")
    other_by_grace = await comment(other_client, item["id"], "Also by Grace")

    # What each of them may delete: Grace her own, Ada (owner, so admin) everything.
    assert [c["can_delete"] for c in await comments_of(other_client, item["id"])] == [
        False,
        True,
        True,
    ]
    assert [c["can_delete"] for c in await comments_of(client, item["id"])] == [True, True, True]

    refused = await other_client.delete(f"/api/comments/{by_ada['id']}")
    assert refused.status_code == 403
    assert refused.json()["code"] == "forbidden"

    assert (await other_client.delete(f"/api/comments/{by_grace['id']}")).status_code == 204
    assert (await client.delete(f"/api/comments/{other_by_grace['id']}")).status_code == 204
    assert [c["id"] for c in await comments_of(client, item["id"])] == [by_ada["id"]]
    assert (await client.delete(f"/api/comments/{by_ada['id']}")).status_code == 204
    assert await comments_of(client, item["id"]) == []


async def test_deleting_an_item_deletes_its_comments(
    client: AsyncClient, db_session: AsyncSession
) -> None:
    _, _, _, url = await ada_list(client)
    item = await create(client, url)
    await comment(client, item["id"], "Soon")

    assert (await client.delete(f"/api/items/{item['id']}")).status_code == 204

    count = await db_session.scalar(select(func.count()).select_from(ItemComment))
    assert count == 0


async def test_names_of_who_created_completed_and_commented(
    client: AsyncClient, db_session: AsyncSession
) -> None:
    org_id, _, list_id, url = await ada_list(client)
    agent = Agent(organization_id=uuid.UUID(org_id), name="Claude")
    db_session.add(agent)
    await db_session.flush()
    todo_list = await db_session.get_one(TodoList, uuid.UUID(list_id))
    todo_list.mode = ListMode.MIXED
    claude = Principal.for_agent(agent)
    item = await create_item(db_session, claude, todo_list, "Check links")
    await update_item(db_session, claude, item, status=ItemStatus.DONE)
    await add_comment(db_session, claude, item, "All links work.")

    [body] = (await client.get(url)).json()
    by_claude = {"kind": "agent", "id": str(agent.id), "name": "Claude"}
    assert (body["created_by"], body["completed_by"]) == (by_claude, by_claude)
    [said] = await comments_of(client, str(item.id))
    assert said["author"] == by_claude

    # Renamed: the current name. Removed: "Removed agent", and the comment keeps the name
    # it was written under.
    agent.name = "Claude 2"
    await db_session.flush()
    assert (await client.get(url)).json()[0]["created_by"]["name"] == "Claude 2"
    assert (await comments_of(client, str(item.id)))[0]["author"]["name"] == "Claude 2"
    await db_session.delete(agent)
    await db_session.flush()
    [body] = (await client.get(url)).json()
    assert body["created_by"]["name"] == body["completed_by"]["name"] == "Removed agent"
    assert (await comments_of(client, str(item.id)))[0]["author"]["name"] == "Claude"


@pytest.mark.parametrize(
    ("text", "limit", "expected"),
    [
        ("Short", 10, "Short"),
        ("Exactly ten", 11, "Exactly ten"),
        ("Cut at the word boundary", 14, "Cut at the…"),
        ("Cut before a space here", 10, "Cut before…"),
        ("Averyveryverylongword and more", 10, "Averyveryv…"),
        ("Line one\nline two", 12, "Line one…"),
    ],
)
def test_shorten(text: str, limit: int, expected: str) -> None:
    assert shorten(text, limit) == expected
