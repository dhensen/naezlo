"""What deleting a list takes away (`GET /api/lists/{id}/deletion`), shown before it happens."""

from typing import Any

import pytest
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from naezlo.models import ListRole, ProjectRole
from tests.helpers import grant_list_role
from tests.test_items import ada_list, create, join
from tests.test_mcp import grant_agent


def deletion_url(list_id: str) -> str:
    return f"/api/lists/{list_id}/deletion"


async def access(client: AsyncClient, list_id: str) -> list[tuple[str, str, str]]:
    response = await client.get(deletion_url(list_id))
    assert response.status_code == 200, response.text
    return [(who["kind"], who["name"], who["role"]) for who in response.json()["access"]]


async def new_agent(client: AsyncClient, org_id: str, name: str) -> str:
    response = await client.post(f"/api/orgs/{org_id}/agents", json={"name": name})
    assert response.status_code == 201, response.text
    return response.json()["id"]


async def share(client: AsyncClient, target: str, email: str, role: str) -> None:
    response = await client.post(f"{target}/grants/invite", json={"email": email, "role": role})
    assert response.is_success, response.text


async def test_it_counts_the_items_and_comments_of_this_list_and_deletes_nothing(
    client: AsyncClient,
) -> None:
    _, project_id, list_id, items = await ada_list(client)
    first = await create(client, items, "Buy domain")
    await create(client, items, "Pick a name")
    done = await create(client, items, "Write it down")
    await client.patch(f"/api/items/{done['id']}", json={"status": "done"})
    for item in (first, done):
        await client.post(f"/api/items/{item['id']}/comments", json={"text": "Noted."})
    other = await client.post(f"/api/projects/{project_id}/lists", json={"name": "Other"})
    elsewhere = await create(client, f"/api/lists/{other.json()['id']}/items", "Elsewhere")
    await client.post(f"/api/items/{elsewhere['id']}/comments", json={"text": "Not counted."})

    response = await client.get(deletion_url(list_id))

    assert response.status_code == 200
    body: dict[str, Any] = response.json()
    assert set(body) == {"open_item_count", "done_item_count", "comment_count", "access"}
    assert (body["open_item_count"], body["done_item_count"], body["comment_count"]) == (2, 1, 2)
    [ada] = body["access"]
    assert set(ada) == {"kind", "id", "name", "role"}
    assert (ada["kind"], ada["name"], ada["role"]) == ("user", "Ada", "admin")
    assert (await client.get(f"/api/lists/{list_id}")).status_code == 200


async def test_access_has_people_agents_and_invitations(
    client: AsyncClient, other_client: AsyncClient, db_session: AsyncSession
) -> None:
    org_id, project_id, list_id, _ = await ada_list(client)
    await client.patch(f"/api/lists/{list_id}", json={"mode": "mixed"})
    await join(db_session, other_client, org_id, project_id, ProjectRole.VIEWER)
    await new_agent(client, org_id, "Not shared with")
    await grant_agent(
        db_session, list_id, await new_agent(client, org_id, "Claude"), ListRole.EDITOR
    )
    await share(client, f"/api/projects/{project_id}", "zoe@example.com", "viewer")
    await share(client, f"/api/lists/{list_id}", "alan@example.com", "editor")

    assert await access(client, list_id) == [
        ("user", "Ada", "admin"),
        ("user", "Grace", "viewer"),
        ("agent", "Claude", "editor"),
        ("invitation", "alan@example.com", "editor"),
        ("invitation", "zoe@example.com", "viewer"),
    ]


async def test_a_list_grant_replaces_the_project_grant(
    client: AsyncClient, other_client: AsyncClient, db_session: AsyncSession
) -> None:
    org_id, project_id, list_id, _ = await ada_list(client)
    grace_id = await join(db_session, other_client, org_id, project_id, ProjectRole.EDITOR)
    await grant_list_role(db_session, list_id, grace_id, ListRole.NONE)
    for email in ("alan@example.com", "zoe@example.com"):
        await share(client, f"/api/projects/{project_id}", email, "viewer")
    await share(client, f"/api/lists/{list_id}", "alan@example.com", "none")
    await share(client, f"/api/lists/{list_id}", "zoe@example.com", "admin")

    assert await access(client, list_id) == [
        ("user", "Ada", "admin"),
        ("invitation", "zoe@example.com", "admin"),
    ]


async def test_an_agent_has_no_access_to_a_human_only_list(
    client: AsyncClient, db_session: AsyncSession
) -> None:
    org_id, _, list_id, _ = await ada_list(client)
    agent_id = await new_agent(client, org_id, "Claude")
    await grant_agent(db_session, list_id, agent_id, ListRole.EDITOR)

    assert await access(client, list_id) == [("user", "Ada", "admin")]


@pytest.mark.parametrize(
    ("role", "status"),
    [
        (None, 404),
        (ProjectRole.VIEWER, 403),
        (ProjectRole.EDITOR, 403),
        (ProjectRole.ADMIN, 200),
    ],
)
async def test_only_those_who_may_delete_the_list_see_it(
    client: AsyncClient,
    other_client: AsyncClient,
    db_session: AsyncSession,
    role: ProjectRole | None,
    status: int,
) -> None:
    org_id, project_id, list_id, _ = await ada_list(client)
    await join(db_session, other_client, org_id, project_id, role)

    assert (await other_client.get(deletion_url(list_id))).status_code == status
