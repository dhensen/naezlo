"""Importing a Todoist export over the API: a new project, or lists added to an existing one."""

import uuid
from typing import Any

import pytest
from httpx import AsyncClient, Response
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from naezlo.models import (
    AuditEvent,
    Item,
    ItemComment,
    ListMode,
    MembershipRole,
    Project,
    ProjectRole,
    TodoList,
)
from tests.helpers import add_member, grant_project_role, sign_in
from tests.test_todoist_csv import export, fixture, note, section, task


async def ada_org(client: AsyncClient) -> str:
    ada = await sign_in(client, "ada@example.com", "Ada Lovelace")
    return ada["organizations"][0]["id"]


async def post_import(
    client: AsyncClient,
    url: str,
    data: bytes,
    filename: str = "Home.csv",
    **fields: str,
) -> Response:
    return await client.post(
        url,
        files={"file": (filename, data, "text/csv")},
        data={"reference_date": "2026-12-12", **fields},
    )


async def counts(session: AsyncSession) -> tuple[int, int, int, int]:
    """Projects, lists, items and comments in the database."""
    return (
        await session.scalar(select(func.count()).select_from(Project)) or 0,
        await session.scalar(select(func.count()).select_from(TodoList)) or 0,
        await session.scalar(select(func.count()).select_from(Item)) or 0,
        await session.scalar(select(func.count()).select_from(ItemComment)) or 0,
    )


async def test_a_new_project_from_an_export(client: AsyncClient, db_session: AsyncSession) -> None:
    org_id = await ada_org(client)

    response = await post_import(
        client,
        f"/api/orgs/{org_id}/imports/todoist",
        fixture("relative.csv"),
        project_name=" Home ",
    )

    assert response.status_code == 200, response.text
    body = response.json()
    assert set(body) == {
        "dry_run",
        "project_id",
        "lists",
        "item_count",
        "comment_count",
        "due_date_count",
        "unreadable_dates",
        "warnings",
    }
    assert body["dry_run"] is False
    assert [
        (found["name"], found["item_count"], found["comment_count"]) for found in body["lists"]
    ] == [
        ("Home", 12, 1),
        ("Garden", 3, 1),
    ]
    assert (body["item_count"], body["comment_count"], body["due_date_count"]) == (15, 2, 9)
    assert body["unreadable_dates"] == [{"title": "Read the meter", "text": "some day soon"}]
    assert body["warnings"] == []

    project = (await client.get(f"/api/projects/{body['project_id']}")).json()
    assert (project["name"], project["role"], project["open_item_count"]) == ("Home", "admin", 15)
    lists = (await client.get(f"/api/projects/{body['project_id']}/lists")).json()
    assert [(found["id"], found["name"], found["description"]) for found in lists] == [
        (body["lists"][0]["id"], "Home", None),
        (body["lists"][1]["id"], "Garden", "Spring jobs, outside"),
    ]
    # No agent in the organization yet: the project's default mode.
    assert {found["mode"] for found in lists} == {ListMode.HUMAN_ONLY.value}

    items = (await client.get(f"/api/lists/{lists[0]['id']}/items")).json()
    assert [item["title"] for item in items][:3] == [
        "Buy paint, white and grey",
        "Call the plumber",
        "Water the plants",
    ]
    assert [item["position"] for item in items] == list(range(1, 13))
    plumber = items[1]
    assert plumber["due_on"] == "2026-12-25"
    assert plumber["notes"] == (
        "From Todoist:\n- Priority: p2\n- Due time: 14:30 (Europe/Amsterdam)"
    )
    kitchen = next(item for item in items if item["title"] == "Paint the kitchen")
    assert kitchen["comment_count"] == 1
    comments = (await client.get(f"/api/items/{kitchen['id']}/comments")).json()
    assert [(comment["author"]["name"], comment["text"]) for comment in comments] == [
        (
            "Ada Lovelace",
            "Grace in Todoist, 12 Dec 2026 19:04:\n"
            'Bought the brushes, with "soft" bristles https://example.org',
        )
    ]


async def test_into_an_existing_project(client: AsyncClient, db_session: AsyncSession) -> None:
    org_id = await ada_org(client)
    project = (await client.post(f"/api/orgs/{org_id}/projects", json={"name": "House"})).json()
    first = await client.post(f"/api/projects/{project['id']}/lists", json={"name": "Already here"})
    assert first.status_code == 201

    response = await post_import(
        client,
        f"/api/projects/{project['id']}/imports/todoist",
        export(task("Loose"), section("Garden"), task("Mow")),
    )

    assert response.status_code == 200, response.text
    assert response.json()["project_id"] == project["id"]
    lists = (await client.get(f"/api/projects/{project['id']}/lists")).json()
    # Tasks outside a section go to a list named after the project, after the lists it has.
    assert [found["name"] for found in lists] == ["Already here", "House", "Garden"]

    named = await post_import(
        client,
        f"/api/projects/{project['id']}/imports/todoist",
        export(task("Loose")),
        list_name="From Todoist",
    )
    assert [found["name"] for found in named.json()["lists"]] == ["From Todoist"]


async def test_a_dry_run_writes_nothing(client: AsyncClient, db_session: AsyncSession) -> None:
    org_id = await ada_org(client)
    project = (await client.post(f"/api/orgs/{org_id}/projects", json={"name": "House"})).json()
    before = await counts(db_session)
    events = await db_session.scalar(select(func.count()).select_from(AuditEvent))

    new = await post_import(
        client,
        f"/api/orgs/{org_id}/imports/todoist",
        fixture("relative.csv"),
        project_name="Home",
        dry_run="true",
    )
    existing = await post_import(
        client,
        f"/api/projects/{project['id']}/imports/todoist",
        fixture("relative.csv"),
        dry_run="true",
    )

    assert new.status_code == 200, new.text
    assert existing.status_code == 200, existing.text
    for body in (new.json(), existing.json()):
        assert body["dry_run"] is True
        assert [(found["id"], found["item_count"]) for found in body["lists"]] == [
            (None, 12),
            (None, 3),
        ]
        assert (body["item_count"], body["comment_count"]) == (15, 2)
    assert new.json()["project_id"] is None
    assert existing.json()["project_id"] == project["id"]
    assert existing.json()["lists"][0]["name"] == "House"
    assert await counts(db_session) == before
    assert await db_session.scalar(select(func.count()).select_from(AuditEvent)) == events


async def test_the_import_is_in_the_audit_log(
    client: AsyncClient, db_session: AsyncSession
) -> None:
    org_id = await ada_org(client)

    body = (
        await post_import(
            client,
            f"/api/orgs/{org_id}/imports/todoist",
            export(task("A"), note("On A"), section("S"), task("B")),
            project_name="Home",
        )
    ).json()

    events = (
        await db_session.scalars(
            select(AuditEvent)
            .where(AuditEvent.project_id == uuid.UUID(body["project_id"]))
            .order_by(AuditEvent.id)
        )
    ).all()
    assert [(event.action, event.actor_name) for event in events] == [
        ("project.created", "Ada Lovelace"),
        ("list.created", "Ada Lovelace"),
        ("item.created", "Ada Lovelace"),
        ("item.commented", "Ada Lovelace"),
        ("list.created", "Ada Lovelace"),
        ("item.created", "Ada Lovelace"),
    ]
    assert events[3].details["excerpt"] == "Ada in Todoist, 12 Dec 2026 19:04:\nOn A"


async def test_relative_dates_count_from_the_reference_date(
    client: AsyncClient, db_session: AsyncSession
) -> None:
    org_id = await ada_org(client)
    data = export(task("A", DATE="in 2 days"))

    body = (
        await post_import(
            client,
            f"/api/orgs/{org_id}/imports/todoist",
            data,
            project_name="Home",
            reference_date="2027-01-30",
        )
    ).json()

    items = (await client.get(f"/api/lists/{body['lists'][0]['id']}/items")).json()
    assert items[0]["due_on"] == "2027-02-01"


async def test_any_member_imports_a_new_project_but_only_editors_into_one(
    client: AsyncClient, other_client: AsyncClient, db_session: AsyncSession
) -> None:
    org_id = await ada_org(client)
    project = (await client.post(f"/api/orgs/{org_id}/projects", json={"name": "House"})).json()
    grace = await sign_in(other_client, "grace@example.com", "Grace")
    into = f"/api/projects/{project['id']}/imports/todoist"
    data = export(task("A"))

    # Not a member: neither the organization nor the project exists for her.
    outside = await post_import(
        other_client, f"/api/orgs/{org_id}/imports/todoist", data, project_name="X"
    )
    assert (outside.status_code, outside.json()["code"]) == (404, "not_found")
    assert (await post_import(other_client, into, data)).status_code == 404

    await add_member(db_session, org_id, grace["user"]["id"], MembershipRole.MEMBER)
    created = await post_import(
        other_client, f"/api/orgs/{org_id}/imports/todoist", data, project_name="Mine"
    )
    assert created.status_code == 200, created.text
    # A member without a role on the project does not see it.
    assert (await post_import(other_client, into, data)).status_code == 404

    await grant_project_role(db_session, project["id"], grace["user"]["id"], ProjectRole.VIEWER)
    viewer = await post_import(other_client, into, data, dry_run="true")
    assert (viewer.status_code, viewer.json()["code"]) == (403, "forbidden")


@pytest.mark.parametrize(
    ("fields", "code"),
    [
        ({"project_name": ""}, "invalid_name"),
        ({"project_name": "x" * 201}, "invalid_name"),
        ({"project_name": "Home", "reference_date": "12-12-2026"}, "invalid_reference_date"),
        ({"project_name": "Home", "reference_date": "2026-02-30"}, "invalid_reference_date"),
        ({"project_name": "Home", "dry_run": "maybe"}, "invalid_import"),
    ],
)
async def test_invalid_fields(client: AsyncClient, fields: dict[str, str], code: str) -> None:
    org_id = await ada_org(client)
    response = await post_import(
        client, f"/api/orgs/{org_id}/imports/todoist", export(task("A")), **fields
    )
    assert (response.status_code, response.json()["code"]) == (422, code)


async def test_a_file_that_is_not_an_export(client: AsyncClient, db_session: AsyncSession) -> None:
    org_id = await ada_org(client)
    before = await counts(db_session)

    response = await post_import(
        client,
        f"/api/orgs/{org_id}/imports/todoist",
        b"name,email\r\nAda,ada@example.com\r\n",
        project_name="Home",
    )

    assert response.status_code == 422
    assert response.json()["code"] == "not_a_todoist_export"
    assert response.json()["detail"].startswith("This is not a Todoist export")
    assert await counts(db_session) == before


async def test_without_a_file(client: AsyncClient) -> None:
    org_id = await ada_org(client)
    url = f"/api/orgs/{org_id}/imports/todoist"

    no_form = await client.post(url, json={"project_name": "Home"})
    no_file = await client.post(
        url, data={"project_name": "Home"}, files={"other": ("a.csv", b"x")}
    )

    assert (no_form.status_code, no_form.json()["code"]) == (422, "no_file")
    assert (no_file.status_code, no_file.json()["code"]) == (422, "no_file")


async def test_at_most_2_mb(client: AsyncClient) -> None:
    org_id = await ada_org(client)
    data = export(task("A")) + b"x" * (2 * 1024 * 1024)

    response = await post_import(
        client, f"/api/orgs/{org_id}/imports/todoist", data, project_name="Home"
    )

    assert (response.status_code, response.json()["code"]) == (413, "file_too_large")


async def test_at_most_5000_rows(client: AsyncClient) -> None:
    org_id = await ada_org(client)
    data = export(*[task(f"Task {number}") for number in range(5001)])

    response = await post_import(
        client, f"/api/orgs/{org_id}/imports/todoist", data, project_name="Home"
    )

    assert (response.status_code, response.json()["code"]) == (422, "too_many_rows")


async def test_the_project_name_is_required_only_for_a_new_project(
    client: AsyncClient,
) -> None:
    org_id = await ada_org(client)
    response = await client.post(
        f"/api/orgs/{org_id}/imports/todoist",
        files={"file": ("Home.csv", export(task("A")), "text/csv")},
    )
    body: dict[str, Any] = response.json()
    assert (response.status_code, body["code"]) == (422, "invalid_name")
