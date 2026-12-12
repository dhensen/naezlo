"""Backgrounds of projects and lists: who sets them, uploaded images, and each person's own."""

import uuid
from typing import Any

import pytest
from httpx import AsyncClient
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from naezlo.models import (
    AuditEvent,
    BackgroundImage,
    ListBackgroundChoice,
    MembershipRole,
    ProjectBackgroundChoice,
    ProjectRole,
)
from naezlo.services.backgrounds import MAX_IMAGE_BYTES, image_type
from tests.helpers import add_member, grant_project_role, sign_in

PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 64
JPEG = b"\xff\xd8\xff\xe0" + b"\x00" * 64
WEBP = b"RIFF\x24\x00\x00\x00WEBPVP8 " + b"\x00" * 64
SVG = b'<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'

SKY = {"kind": "preset", "id": "sky"}
SUNSET = {"kind": "preset", "id": "sunset-gradient"}


def image(image_id: str) -> dict[str, str]:
    return {"kind": "image", "image_id": image_id}


async def ada_project(client: AsyncClient) -> tuple[str, str, str]:
    """Sign Ada in with a project and a list in it; the organization, project and list ids."""
    ada = await sign_in(client)
    org_id = ada["organizations"][0]["id"]
    response = await client.post(f"/api/orgs/{org_id}/projects", json={"name": "Home"})
    assert response.status_code == 201, response.text
    project_id = response.json()["id"]
    response = await client.post(f"/api/projects/{project_id}/lists", json={"name": "Groceries"})
    assert response.status_code == 201, response.text
    return org_id, project_id, response.json()["id"]


async def join(
    db_session: AsyncSession,
    other_client: AsyncClient,
    org_id: str,
    project_id: str,
    role: ProjectRole,
) -> str:
    """Grace, a member of the organization with `role` on the project; her user id."""
    grace = await sign_in(other_client, "grace@example.com", "Grace")
    await add_member(db_session, org_id, grace["user"]["id"], MembershipRole.MEMBER)
    await grant_project_role(db_session, project_id, grace["user"]["id"], role)
    return grace["user"]["id"]


async def upload(
    client: AsyncClient,
    org_id: str,
    data: bytes = PNG,
    *,
    filename: str = "photo.png",
    content_type: str = "image/png",
) -> Any:
    return await client.post(
        f"/api/orgs/{org_id}/backgrounds", files={"file": (filename, data, content_type)}
    )


async def uploaded(client: AsyncClient, org_id: str, data: bytes = PNG) -> str:
    response = await upload(client, org_id, data)
    assert response.status_code == 201, response.text
    return response.json()["id"]


async def patch(client: AsyncClient, url: str, **body: Any) -> dict[str, Any]:
    response = await client.patch(url, json=body)
    assert response.status_code == 200, response.text
    return response.json()


async def get(client: AsyncClient, url: str) -> Any:
    response = await client.get(url)
    assert response.status_code == 200, response.text
    return response.json()


def view(body: dict[str, Any]) -> tuple[Any, bool, bool]:
    """What the caller sees and their part in it."""
    return (
        body["effective_background"],
        body["personal_background_allowed"],
        body["has_personal_background"],
    )


# Setting the shared background


async def test_a_project_editor_sets_the_background_everyone_sees(
    client: AsyncClient, other_client: AsyncClient, db_session: AsyncSession
) -> None:
    org_id, project_id, list_id = await ada_project(client)
    await join(db_session, other_client, org_id, project_id, ProjectRole.EDITOR)
    url = f"/api/projects/{project_id}"

    body = await patch(other_client, url, background=SUNSET)

    assert body["background"] == SUNSET
    assert body["allow_personal_background"] is False
    assert view(body) == (SUNSET, False, False)
    assert (await get(client, url))["effective_background"] == SUNSET
    listed = (await get(client, f"/api/orgs/{org_id}/projects"))[0]
    assert listed["background"] == SUNSET
    # A list without a background of its own shows the project's.
    the_list = await get(client, f"/api/lists/{list_id}")
    assert the_list["background"] is None
    assert the_list["effective_background"] == SUNSET

    # Other changes leave it alone; null removes it.
    assert (await patch(client, url, name="House"))["background"] == SUNSET
    body = await patch(client, url, background=None)
    assert body["background"] is None
    assert body["effective_background"] is None


async def test_a_project_viewer_cannot_set_the_background(
    client: AsyncClient, other_client: AsyncClient, db_session: AsyncSession
) -> None:
    org_id, project_id, _ = await ada_project(client)
    await join(db_session, other_client, org_id, project_id, ProjectRole.VIEWER)

    for body in ({"background": SKY}, {"allow_personal_background": True}):
        response = await other_client.patch(f"/api/projects/{project_id}", json=body)
        assert response.status_code == 403, response.text
    assert (await get(client, f"/api/projects/{project_id}"))["background"] is None


@pytest.mark.parametrize(
    "body",
    [
        {"background": {"kind": "preset", "id": "neon"}},
        {"background": {"kind": "preset"}},
        {"background": {"kind": "video", "id": "sky"}},
        {"background": {"kind": "image", "image_id": "not-an-id"}},
        {"background": "sky"},
        {"allow_personal_background": None},
    ],
)
async def test_only_a_known_background(client: AsyncClient, body: dict[str, Any]) -> None:
    _, project_id, list_id = await ada_project(client)

    for url in (f"/api/projects/{project_id}", f"/api/lists/{list_id}"):
        response = await client.patch(url, json=body)
        assert response.status_code == 422, response.text


async def test_an_image_must_be_one_of_the_organization(
    client: AsyncClient, other_client: AsyncClient
) -> None:
    _, project_id, list_id = await ada_project(client)
    grace = await sign_in(other_client, "grace@example.com", "Grace")
    elsewhere = await uploaded(other_client, grace["organizations"][0]["id"])

    for url in (f"/api/projects/{project_id}", f"/api/lists/{list_id}"):
        for image_id in (elsewhere, str(uuid.uuid7())):
            response = await client.patch(url, json={"background": image(image_id)})
            assert response.status_code == 422, response.text
            assert response.json()["code"] == "invalid_background_image"


async def test_a_list_editor_overrides_the_projects_background(
    client: AsyncClient, other_client: AsyncClient, db_session: AsyncSession
) -> None:
    org_id, project_id, list_id = await ada_project(client)
    await patch(client, f"/api/projects/{project_id}", background=SKY)
    photo = await uploaded(client, org_id)
    url = f"/api/lists/{list_id}"

    body = await patch(client, url, background=image(photo))

    assert body["background"] == image(photo)
    assert body["effective_background"] == image(photo)
    listed = await get(client, f"/api/projects/{project_id}/lists")
    assert listed[0]["effective_background"] == image(photo)
    # The project keeps its own.
    assert (await get(client, f"/api/projects/{project_id}"))["effective_background"] == SKY

    # A viewer cannot change it.
    await join(db_session, other_client, org_id, project_id, ProjectRole.VIEWER)
    response = await other_client.patch(url, json={"background": SUNSET})
    assert response.status_code == 403, response.text
    assert (await get(other_client, url))["effective_background"] == image(photo)

    # "Same as project" is no background of its own.
    body = await patch(client, url, background=None)
    assert body["background"] is None
    assert body["effective_background"] == SKY


# Uploaded images


@pytest.mark.parametrize(
    ("data", "content_type"),
    [(PNG, "image/png"), (JPEG, "image/jpeg"), (WEBP, "image/webp")],
)
async def test_upload_and_read_an_image(
    client: AsyncClient, db_session: AsyncSession, data: bytes, content_type: str
) -> None:
    org_id, _, _ = await ada_project(client)

    # The declared type and the name do not matter; the bytes do.
    response = await upload(
        client, org_id, data, filename="upload.bin", content_type="application/octet-stream"
    )

    assert response.status_code == 201, response.text
    body = response.json()
    assert set(body) == {"id", "content_type", "size"}
    assert body["content_type"] == content_type
    assert body["size"] == len(data)
    stored = await db_session.get(BackgroundImage, uuid.UUID(body["id"]))
    assert stored is not None
    assert stored.organization_id == uuid.UUID(org_id)
    assert len(stored.sha256) == 64

    served = await client.get(f"/api/backgrounds/{body['id']}")
    assert served.status_code == 200
    assert served.content == data
    assert served.headers["content-type"] == content_type
    assert served.headers["cache-control"] == "private, max-age=31536000, immutable"
    assert served.headers["x-content-type-options"] == "nosniff"


@pytest.mark.parametrize(
    ("data", "content_type"),
    [
        (SVG, "image/svg+xml"),
        (b"GIF89a" + b"\x00" * 32, "image/gif"),
        # A PNG by its name and type, but not by its bytes.
        (b"<html><script>alert(1)</script></html>", "image/png"),
        (b"", "image/png"),
    ],
)
async def test_only_png_jpeg_or_webp(
    client: AsyncClient, db_session: AsyncSession, data: bytes, content_type: str
) -> None:
    org_id, _, _ = await ada_project(client)

    response = await upload(client, org_id, data, content_type=content_type)

    assert response.status_code == 415, response.text
    assert response.json()["code"] == "unsupported_image"
    assert await db_session.scalar(select(func.count()).select_from(BackgroundImage)) == 0


async def test_an_image_of_more_than_5_mb_is_refused(client: AsyncClient) -> None:
    org_id, _, _ = await ada_project(client)

    largest = PNG + b"\x00" * (MAX_IMAGE_BYTES - len(PNG))
    assert (await upload(client, org_id, largest)).status_code == 201

    response = await upload(client, org_id, largest + b"\x00")
    assert response.status_code == 413, response.text
    assert response.json()["code"] == "image_too_large"
    response = await upload(client, org_id, largest + b"\x00" * MAX_IMAGE_BYTES)
    assert response.status_code == 413, response.text


async def test_an_upload_needs_a_file(client: AsyncClient) -> None:
    org_id, _, _ = await ada_project(client)
    url = f"/api/orgs/{org_id}/backgrounds"

    for response in (
        await client.post(url, content=PNG, headers={"content-type": "image/png"}),
        await client.post(url, data={"file": "not a file"}, files={"other": ("a.png", PNG)}),
    ):
        assert response.status_code == 422, response.text
        assert response.json()["code"] == "no_image"


async def test_only_members_upload_and_read_images(
    client: AsyncClient, other_client: AsyncClient, db_session: AsyncSession
) -> None:
    org_id, _, _ = await ada_project(client)
    photo = await uploaded(client, org_id)
    await sign_in(other_client, "grace@example.com", "Grace")

    assert (await other_client.get(f"/api/backgrounds/{photo}")).status_code == 404
    assert (await upload(other_client, org_id)).status_code == 404
    assert (await other_client.get(f"/api/backgrounds/{uuid.uuid7()}")).status_code == 404

    # Any member, also one without a role on a project that uses it.
    grace = (await other_client.get("/api/me")).json()["user"]["id"]
    await add_member(db_session, org_id, grace, MembershipRole.MEMBER)
    assert (await other_client.get(f"/api/backgrounds/{photo}")).status_code == 200
    assert (await upload(other_client, org_id)).status_code == 201

    await client.post("/api/auth/logout")
    assert (await client.get(f"/api/backgrounds/{photo}")).status_code == 401


def test_image_types_come_from_the_bytes() -> None:
    assert image_type(PNG) == "image/png"
    assert image_type(JPEG) == "image/jpeg"
    assert image_type(WEBP) == "image/webp"
    assert image_type(b"RIFF\x24\x00\x00\x00WAVEfmt ") is None
    assert image_type(SVG) is None
    assert image_type(b"") is None


# Each person's own background


async def test_a_personal_background_only_where_the_editors_allow_it(
    client: AsyncClient, other_client: AsyncClient, db_session: AsyncSession
) -> None:
    org_id, project_id, _ = await ada_project(client)
    await join(db_session, other_client, org_id, project_id, ProjectRole.VIEWER)
    url = f"/api/projects/{project_id}"
    await patch(client, url, background=SKY)

    response = await other_client.put(f"{url}/my-background", json={"background": SUNSET})
    assert response.status_code == 403, response.text
    assert response.json()["code"] == "personal_background_not_allowed"

    body = await patch(client, url, allow_personal_background=True)
    assert body["allow_personal_background"] is True
    assert view(body) == (SKY, True, False)

    # A viewer may choose their own: it is not a change to the project.
    response = await other_client.put(f"{url}/my-background", json={"background": SUNSET})
    assert response.status_code == 200, response.text
    assert view(response.json()) == (SUNSET, True, True)
    assert response.json()["background"] == SKY
    assert view(await get(other_client, url)) == (SUNSET, True, True)
    assert view(await get(client, url)) == (SKY, True, False)

    # No background at all is a choice too.
    response = await other_client.put(f"{url}/my-background", json={"background": None})
    assert view(response.json()) == (None, True, True)

    # Off again: everyone sees the project's; the choice is kept for when it is back on.
    await patch(client, url, allow_personal_background=False)
    assert view(await get(other_client, url)) == (SKY, False, False)
    await patch(client, url, allow_personal_background=True)
    assert view(await get(other_client, url)) == (None, True, True)

    # "Use the default" forgets it.
    response = await other_client.delete(f"{url}/my-background")
    assert response.status_code == 200, response.text
    assert view(response.json()) == (SKY, True, False)
    assert await db_session.scalar(select(func.count()).select_from(ProjectBackgroundChoice)) == 0


async def test_a_personal_image_must_be_one_of_the_organization(
    client: AsyncClient, other_client: AsyncClient
) -> None:
    org_id, project_id, list_id = await ada_project(client)
    await patch(client, f"/api/projects/{project_id}", allow_personal_background=True)
    grace = await sign_in(other_client, "grace@example.com", "Grace")
    elsewhere = await uploaded(other_client, grace["organizations"][0]["id"])

    for url in (f"/api/projects/{project_id}", f"/api/lists/{list_id}"):
        response = await client.put(f"{url}/my-background", json={"background": image(elsewhere)})
        assert response.status_code == 422, response.text
    mine = await uploaded(client, org_id)
    response = await client.put(
        f"/api/lists/{list_id}/my-background", json={"background": image(mine)}
    )
    assert view(response.json()) == (image(mine), True, True)


async def test_a_list_without_its_own_background_follows_the_project(
    client: AsyncClient, db_session: AsyncSession
) -> None:
    _, project_id, list_id = await ada_project(client)
    project_url, list_url = f"/api/projects/{project_id}", f"/api/lists/{list_id}"
    await patch(client, project_url, background=SKY)

    # The project does not allow personal backgrounds, so the list does not either.
    response = await client.put(f"{list_url}/my-background", json={"background": SUNSET})
    assert response.status_code == 403, response.text

    await patch(client, project_url, allow_personal_background=True)
    assert view(await get(client, list_url)) == (SKY, True, False)

    # My choice for the project shows on its lists that follow it...
    await client.put(f"{project_url}/my-background", json={"background": SUNSET})
    assert view(await get(client, list_url)) == (SUNSET, True, False)
    # ... and my choice for the list goes over it.
    response = await client.put(f"{list_url}/my-background", json={"background": None})
    assert view(response.json()) == (None, True, True)
    response = await client.delete(f"{list_url}/my-background")
    assert view(response.json()) == (SUNSET, True, False)
    assert await db_session.scalar(select(func.count()).select_from(ListBackgroundChoice)) == 0


async def test_a_list_with_its_own_background_decides_itself(client: AsyncClient) -> None:
    _, project_id, list_id = await ada_project(client)
    project_url, list_url = f"/api/projects/{project_id}", f"/api/lists/{list_id}"
    await patch(client, project_url, background=SKY, allow_personal_background=True)
    await client.put(f"{project_url}/my-background", json={"background": None})
    await client.put(f"{list_url}/my-background", json={"background": SKY})

    # Its own background, without personal ones: the list's for everyone, whatever the
    # project allows.
    body = await patch(client, list_url, background=SUNSET)
    assert body["allow_personal_background"] is False
    assert view(body) == (SUNSET, False, False)
    response = await client.put(f"{list_url}/my-background", json={"background": None})
    assert response.status_code == 403, response.text

    # Allowed on the list: my choice for the list wins (not the one for the project).
    body = await patch(client, list_url, allow_personal_background=True)
    assert view(body) == (SKY, True, True)

    # Also when the project no longer allows them.
    await patch(client, project_url, allow_personal_background=False)
    assert view(await get(client, list_url)) == (SKY, True, True)


async def test_backgrounds_in_the_audit_log(client: AsyncClient, db_session: AsyncSession) -> None:
    org_id, project_id, list_id = await ada_project(client)
    photo = await uploaded(client, org_id)
    events = select(AuditEvent).order_by(AuditEvent.id.desc()).limit(1)

    await patch(
        client, f"/api/projects/{project_id}", background=SKY, allow_personal_background=True
    )
    event = (await db_session.scalars(events)).one()
    assert event.action == "project.updated"
    assert event.details == {
        "name": "Home",
        "changes": {
            "background": {"old": None, "new": "sky"},
            "allow_personal_background": {"old": False, "new": True},
        },
    }

    await patch(client, f"/api/lists/{list_id}", background=image(photo))
    event = (await db_session.scalars(events)).one()
    assert event.action == "list.updated"
    assert event.list_id == uuid.UUID(list_id)
    assert event.details == {
        "name": "Groceries",
        "changes": {"background": {"old": None, "new": f"image:{photo}"}},
    }

    # Setting the same again changes nothing; a personal choice is no change to anything.
    count = select(func.count()).select_from(AuditEvent)
    before = await db_session.scalar(count)
    await patch(client, f"/api/projects/{project_id}", background=SKY)
    await client.put(f"/api/projects/{project_id}/my-background", json={"background": SUNSET})
    await client.put(f"/api/lists/{list_id}/my-background", json={"background": None})
    await client.delete(f"/api/lists/{list_id}/my-background")
    assert await db_session.scalar(count) == before
