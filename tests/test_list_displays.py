"""List displays: each person chooses how a list's page is shown to them."""

from httpx import AsyncClient
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from naezlo.models import AuditEvent, ListDisplayChoice, MembershipRole, ProjectRole
from tests.helpers import add_member, grant_project_role, sign_in


async def ada_list(client: AsyncClient) -> tuple[str, str, str]:
    """Sign Ada in with a project and a list; returns the organization, project and list ids."""
    ada = await sign_in(client)
    org_id = ada["organizations"][0]["id"]
    response = await client.post(f"/api/orgs/{org_id}/projects", json={"name": "School"})
    assert response.status_code == 201, response.text
    project_id = response.json()["id"]
    response = await client.post(f"/api/projects/{project_id}/lists", json={"name": "Homework"})
    assert response.status_code == 201, response.text
    assert response.json()["display"] == "standard"
    return org_id, project_id, response.json()["id"]


async def choose(client: AsyncClient, list_id: str, display: object) -> int:
    response = await client.put(f"/api/lists/{list_id}/display", json={"display": display})
    if response.status_code == 200:
        assert response.json() == {"display": display}
    return response.status_code


async def display_of(client: AsyncClient, list_id: str) -> str:
    response = await client.get(f"/api/lists/{list_id}")
    assert response.status_code == 200, response.text
    return response.json()["display"]


async def test_the_display_is_the_callers_own(
    client: AsyncClient, other_client: AsyncClient, db_session: AsyncSession
) -> None:
    org_id, project_id, list_id = await ada_list(client)
    grace = await sign_in(other_client, "grace@example.com", "Grace")
    await add_member(db_session, org_id, grace["user"]["id"], MembershipRole.MEMBER)
    await grant_project_role(db_session, project_id, grace["user"]["id"], ProjectRole.VIEWER)

    # Reading the list is enough to choose how it is shown to you.
    assert await choose(other_client, list_id, "focus") == 200
    assert await choose(client, list_id, "dyslexia") == 200

    assert await display_of(other_client, list_id) == "focus"
    assert await display_of(client, list_id) == "dyslexia"
    lists = (await other_client.get(f"/api/projects/{project_id}/lists")).json()
    assert [entry["display"] for entry in lists] == ["focus"]
    patched = await client.patch(f"/api/lists/{list_id}", json={"name": "Homework now"})
    assert patched.json()["display"] == "dyslexia"


async def test_choosing_again_replaces_the_choice_and_standard_forgets_it(
    client: AsyncClient, db_session: AsyncSession
) -> None:
    _, _, list_id = await ada_list(client)
    choices = select(func.count()).select_from(ListDisplayChoice)

    assert await choose(client, list_id, "focus") == 200
    assert await choose(client, list_id, "dyslexia") == 200
    assert await display_of(client, list_id) == "dyslexia"
    assert await db_session.scalar(choices) == 1

    assert await choose(client, list_id, "standard") == 200
    assert await display_of(client, list_id) == "standard"
    assert await db_session.scalar(choices) == 0


async def test_a_choice_is_not_a_change_to_the_list(
    client: AsyncClient, db_session: AsyncSession
) -> None:
    _, _, list_id = await ada_list(client)
    events = select(func.count()).select_from(AuditEvent)
    before = await db_session.scalar(events)

    assert await choose(client, list_id, "focus") == 200

    assert await db_session.scalar(events) == before


async def test_only_a_known_display_for_a_list_you_can_see(
    client: AsyncClient, other_client: AsyncClient
) -> None:
    _, _, list_id = await ada_list(client)
    await sign_in(other_client, "grace@example.com", "Grace")

    assert await choose(client, list_id, "comic_sans") == 422
    assert await choose(client, list_id, None) == 422
    assert await choose(other_client, list_id, "focus") == 404
    assert (await other_client.get(f"/api/lists/{list_id}")).status_code == 404
