"""Each person's theme and accent colour: stored on the user, seen only by them."""

import subprocess
import sys
from pathlib import Path

from httpx import AsyncClient
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from naezlo.models import AuditEvent
from tests.helpers import sign_in


async def appearance(client: AsyncClient) -> dict[str, str]:
    response = await client.get("/api/me")
    assert response.status_code == 200, response.text
    return response.json()["appearance"]


async def test_a_new_user_follows_the_system_in_blue(client: AsyncClient) -> None:
    me = await sign_in(client)

    assert me["appearance"] == {"theme": "system", "accent": "blue"}


async def test_changing_one_part_keeps_the_other(client: AsyncClient) -> None:
    await sign_in(client)

    response = await client.patch("/api/me/appearance", json={"theme": "dark"})
    assert response.status_code == 200, response.text
    assert response.json() == {"theme": "dark", "accent": "blue"}

    response = await client.patch("/api/me/appearance", json={"accent": "violet"})
    assert response.json() == {"theme": "dark", "accent": "violet"}

    response = await client.patch("/api/me/appearance", json={})
    assert response.json() == {"theme": "dark", "accent": "violet"}
    assert await appearance(client) == {"theme": "dark", "accent": "violet"}


async def test_it_follows_the_user_to_a_new_session(client: AsyncClient) -> None:
    await sign_in(client)
    await client.patch("/api/me/appearance", json={"theme": "light", "accent": "teal"})
    await client.post("/api/auth/logout")

    # Signing in again (another device) answers with the same choice.
    me = await sign_in(client)

    assert me["appearance"] == {"theme": "light", "accent": "teal"}


async def test_it_is_the_callers_own(client: AsyncClient, other_client: AsyncClient) -> None:
    await sign_in(client)
    await sign_in(other_client, "grace@example.com", "Grace")

    await client.patch("/api/me/appearance", json={"theme": "dark", "accent": "rose"})

    assert await appearance(other_client) == {"theme": "system", "accent": "blue"}
    assert await appearance(client) == {"theme": "dark", "accent": "rose"}


async def test_every_value_of_the_palette_is_accepted(client: AsyncClient) -> None:
    await sign_in(client)

    for accent in ("blue", "violet", "teal", "green", "orange", "rose"):
        response = await client.patch("/api/me/appearance", json={"accent": accent})
        assert response.status_code == 200, response.text
    for theme in ("system", "light", "dark"):
        response = await client.patch("/api/me/appearance", json={"theme": theme})
        assert response.status_code == 200, response.text


async def test_an_unknown_value_is_refused(client: AsyncClient) -> None:
    await sign_in(client)

    assert (await client.patch("/api/me/appearance", json={"theme": "sepia"})).status_code == 422
    assert (await client.patch("/api/me/appearance", json={"accent": "#ff0000"})).status_code == 422
    assert await appearance(client) == {"theme": "system", "accent": "blue"}


async def test_it_needs_a_session(client: AsyncClient) -> None:
    response = await client.patch("/api/me/appearance", json={"theme": "dark"})

    assert response.status_code == 401


async def test_no_audit_event(client: AsyncClient, db_session: AsyncSession) -> None:
    await sign_in(client)

    await client.patch("/api/me/appearance", json={"theme": "dark", "accent": "green"})

    assert (await db_session.execute(select(func.count(AuditEvent.id)))).scalar_one() == 0


def test_the_generated_palettes_are_up_to_date_and_keep_aa_contrast() -> None:
    script = Path(__file__).parent.parent / "frontend" / "scripts" / "appearance_palette.py"

    result = subprocess.run(
        [sys.executable, str(script), "--check"], capture_output=True, text=True, check=False
    )

    assert result.returncode == 0, result.stderr
