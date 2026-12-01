"""Live updates: what is announced, who hears it, and what the stream tells a browser.

The tests of the stream call the route function itself: httpx's ASGI transport gives a
response only when it is complete, and this one never is. They hand the changes to the hub
themselves, because a test's transaction is never committed, so PostgreSQL announces nothing.
Two tests at the end do commit, to cover the way through the database.
"""

import asyncio
import signal
import uuid
from collections.abc import AsyncGenerator, Awaitable, MutableMapping
from typing import Any

import asyncpg
import pytest
from fastapi import FastAPI
from fastapi.sse import ServerSentEvent
from httpx import ASGITransport, AsyncClient
from sqlalchemy import delete, func, select, text
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker
from starlette.requests import Request

from naezlo import live
from naezlo.api.deps import OrgContext
from naezlo.api.live import LiveChangeOut, org_events_route
from naezlo.app import create_app
from naezlo.config import Settings
from naezlo.db import CLIENT_ID_HEADER, ORIGIN_INFO_KEY, client_id, transaction
from naezlo.live import (
    CHANNEL,
    MAX_STREAMS_PER_USER,
    MAX_WAITING_CHANGES,
    Change,
    Hub,
    ending_on_signal,
    listening,
    publish,
)
from naezlo.models import ListRole, Membership, Organization, ProjectRole, User
from tests.helpers import grant_list_role, grant_project_role, sign_in
from tests.test_items import ada_list, create, join

ORG, PROJECT, LIST = uuid.uuid7(), uuid.uuid7(), uuid.uuid7()

Stream = AsyncGenerator[LiveChangeOut | ServerSentEvent]


async def soon[T](awaitable: Awaitable[T]) -> T:
    """The result, or a failure when it does not come: a stream that says nothing would
    otherwise hang the test run."""
    return await asyncio.wait_for(awaitable, timeout=5)


# --- The change and the hub ---


def test_a_change_survives_the_notification_payload() -> None:
    for change in (
        Change(ORG, PROJECT),
        Change(ORG, PROJECT, LIST, origin="tab-1"),
    ):
        assert Change.decode(change.encode()) == change


@pytest.mark.parametrize("payload", ["", "[]", "{}", '{"o":1,"p":1,"l":1,"c":null}'])
async def test_a_notification_that_is_not_a_change_is_passed_over(
    settings: Settings, engine: AsyncEngine, payload: str
) -> None:
    hub = Hub()
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    organization_id = uuid.uuid7()

    async with listening(settings.database_url, hub) as ready:
        await soon(ready.wait())
        with hub.subscribe(organization_id) as subscription:
            async with transaction(sessions) as session:
                await session.execute(select(func.pg_notify(CHANNEL, payload)))
                await publish(session, organization_id, PROJECT)

            assert await soon(subscription.next_changes()) == [Change(organization_id, PROJECT)]


def test_the_subject_of_a_change_is_the_list_or_else_the_project() -> None:
    assert Change(ORG, PROJECT).subject_id == PROJECT
    assert Change(ORG, PROJECT, LIST).subject_id == LIST


def test_a_client_id_that_is_missing_or_too_long_counts_as_none() -> None:
    assert client_id("tab-1") == "tab-1"
    assert client_id(None) is None
    assert client_id("") is None
    assert client_id("x" * 65) is None


async def test_the_hub_gives_a_change_to_the_streams_of_its_organization() -> None:
    hub = Hub()
    other_org = uuid.uuid7()
    with (
        hub.subscribe(ORG) as first,
        hub.subscribe(ORG) as second,
        hub.subscribe(other_org) as elsewhere,
    ):
        hub.dispatch(Change(ORG, PROJECT, LIST))
        hub.dispatch(Change(other_org, PROJECT))

        assert await soon(first.next_changes()) == [Change(ORG, PROJECT, LIST)]
        assert await soon(second.next_changes()) == [Change(ORG, PROJECT, LIST)]
        assert await soon(elsewhere.next_changes()) == [Change(other_org, PROJECT)]


async def test_changes_that_wait_come_together() -> None:
    hub = Hub()
    with hub.subscribe(ORG) as subscription:
        hub.dispatch(Change(ORG, PROJECT))
        hub.dispatch(Change(ORG, PROJECT, LIST))

        assert await soon(subscription.next_changes()) == [
            Change(ORG, PROJECT),
            Change(ORG, PROJECT, LIST),
        ]


async def test_a_stream_that_is_gone_gets_nothing() -> None:
    hub = Hub()
    with hub.subscribe(ORG) as subscription:
        pass

    hub.dispatch(Change(ORG, PROJECT))

    hub.close_all()  # Only this reaches it: it is no longer one of the hub's streams.
    assert subscription._waiting.qsize() == 0  # pyright: ignore[reportPrivateUsage]


async def test_a_stream_that_falls_behind_is_ended() -> None:
    hub = Hub()
    with hub.subscribe(ORG) as subscription:
        for _ in range(MAX_WAITING_CHANGES + 1):
            hub.dispatch(Change(ORG, PROJECT))

        assert await soon(subscription.next_changes()) is None


async def test_closing_all_ends_every_stream() -> None:
    hub = Hub()
    with hub.subscribe(ORG) as subscription:
        hub.dispatch(Change(ORG, PROJECT))
        hub.close_all()

        assert await soon(subscription.next_changes()) is None


async def test_after_a_shutdown_a_new_stream_ends_at_once() -> None:
    hub = Hub()
    with hub.subscribe(ORG) as open_before:
        hub.shut_down()

        assert await soon(open_before.next_changes()) is None
    with hub.subscribe(ORG) as opened_after:
        assert await soon(opened_after.next_changes()) is None


async def test_a_signal_to_stop_ends_the_streams_and_reaches_the_servers_handler() -> None:
    hub = Hub()
    received: list[int] = []
    original = signal.signal(signal.SIGTERM, lambda signum, _frame: received.append(signum))
    servers = signal.getsignal(signal.SIGTERM)
    try:
        with ending_on_signal(hub), hub.subscribe(ORG) as subscription:
            signal.raise_signal(signal.SIGTERM)

            assert await soon(subscription.next_changes()) is None
            assert received == [signal.SIGTERM]
        # The server's own handler is back.
        assert signal.getsignal(signal.SIGTERM) is servers
    finally:
        signal.signal(signal.SIGTERM, original)


async def test_a_signal_that_the_process_ignores_ends_nothing() -> None:
    hub = Hub()
    original = signal.signal(signal.SIGTERM, signal.SIG_IGN)
    try:
        with ending_on_signal(hub), hub.subscribe(ORG) as subscription:
            signal.raise_signal(signal.SIGTERM)
            await asyncio.sleep(0.01)
            hub.dispatch(Change(ORG, PROJECT))

            assert await soon(subscription.next_changes()) == [Change(ORG, PROJECT)]
    finally:
        signal.signal(signal.SIGTERM, original)


# --- The stream ---


async def open_stream(
    app: FastAPI, db_session: AsyncSession, email: str, org_id: str, client: str | None = None
) -> Stream:
    """The stream of the organization for the user with this email, already open."""
    user = (await db_session.scalars(select(User).where(User.email == email))).one()
    organization = await db_session.get_one(Organization, uuid.UUID(org_id))
    membership = (
        await db_session.scalars(
            select(Membership).where(
                Membership.organization_id == organization.id, Membership.user_id == user.id
            )
        )
    ).one()
    stream = org_events_route(
        org=OrgContext(organization=organization, membership=membership, user=user),
        request=Request({"type": "http", "app": app, "headers": []}),
        client=client,
    )
    opened = await soon(anext(stream))
    assert isinstance(opened, ServerSentEvent)
    assert opened.comment == "open"
    return stream


def change(
    org_id: str, project_id: str, list_id: str | None = None, origin: str | None = None
) -> Change:
    return Change(
        uuid.UUID(org_id),
        uuid.UUID(project_id),
        None if list_id is None else uuid.UUID(list_id),
        origin,
    )


def out(project_id: str, list_id: str | None = None) -> LiveChangeOut:
    return LiveChangeOut(
        project_id=uuid.UUID(project_id), list_id=None if list_id is None else uuid.UUID(list_id)
    )


async def test_the_stream_names_the_project_and_the_list_that_changed(
    app: FastAPI, client: AsyncClient, db_session: AsyncSession
) -> None:
    org_id, project_id, list_id, _ = await ada_list(client)
    stream = await open_stream(app, db_session, "ada@example.com", org_id)

    app.state.live.dispatch(change(org_id, project_id, list_id))
    assert await soon(anext(stream)) == out(project_id, list_id)

    app.state.live.dispatch(change(org_id, project_id))
    assert await soon(anext(stream)) == out(project_id)
    await stream.aclose()


async def test_changes_that_wait_together_are_told_once_each(
    app: FastAPI, client: AsyncClient, db_session: AsyncSession
) -> None:
    org_id, project_id, list_id, _ = await ada_list(client)
    stream = await open_stream(app, db_session, "ada@example.com", org_id)

    for _ in range(3):
        app.state.live.dispatch(change(org_id, project_id, list_id))
    app.state.live.dispatch(change(org_id, project_id))

    assert await soon(anext(stream)) == out(project_id, list_id)
    assert await soon(anext(stream)) == out(project_id)
    await stream.aclose()


async def test_a_tab_is_not_told_about_its_own_changes(
    app: FastAPI, client: AsyncClient, db_session: AsyncSession
) -> None:
    org_id, project_id, list_id, _ = await ada_list(client)
    stream = await open_stream(app, db_session, "ada@example.com", org_id, client="tab-1")

    app.state.live.dispatch(change(org_id, project_id, list_id, origin="tab-1"))
    app.state.live.dispatch(change(org_id, project_id, origin="tab-2"))

    assert await soon(anext(stream)) == out(project_id)
    await stream.aclose()


async def test_a_stream_without_a_client_id_is_told_everything(
    app: FastAPI, client: AsyncClient, db_session: AsyncSession
) -> None:
    org_id, project_id, list_id, _ = await ada_list(client)
    stream = await open_stream(app, db_session, "ada@example.com", org_id)

    app.state.live.dispatch(change(org_id, project_id, list_id))  # An agent: no origin.

    assert await soon(anext(stream)) == out(project_id, list_id)
    await stream.aclose()


async def test_nobody_is_told_about_what_they_cannot_see(
    app: FastAPI, client: AsyncClient, other_client: AsyncClient, db_session: AsyncSession
) -> None:
    org_id, project_id, list_id, _ = await ada_list(client)
    response = await client.post(f"/api/projects/{project_id}/lists", json={"name": "Hidden"})
    hidden_id = response.json()["id"]
    grace_id = await join(db_session, other_client, org_id, project_id, ProjectRole.VIEWER)
    await grant_list_role(db_session, hidden_id, grace_id, ListRole.NONE)
    response = await client.post(f"/api/orgs/{org_id}/projects", json={"name": "Not hers"})
    other_project_id = response.json()["id"]
    stream = await open_stream(app, db_session, "grace@example.com", org_id)

    app.state.live.dispatch(change(org_id, project_id, hidden_id))
    app.state.live.dispatch(change(org_id, other_project_id))
    app.state.live.dispatch(change(org_id, project_id, list_id))

    assert await soon(anext(stream)) == out(project_id, list_id)
    await stream.aclose()


async def test_someone_who_gets_access_is_told(
    app: FastAPI, client: AsyncClient, other_client: AsyncClient, db_session: AsyncSession
) -> None:
    org_id, project_id, list_id, _ = await ada_list(client)
    grace_id = await join(db_session, other_client, org_id, project_id, None)
    response = await client.post(f"/api/orgs/{org_id}/projects", json={"name": "Hers already"})
    hers_id = response.json()["id"]
    await grant_project_role(db_session, hers_id, grace_id, ProjectRole.VIEWER)
    stream = await open_stream(app, db_session, "grace@example.com", org_id)

    app.state.live.dispatch(change(org_id, project_id, list_id))  # Not hers yet.
    app.state.live.dispatch(change(org_id, hers_id))
    assert await soon(anext(stream)) == out(hers_id)

    response = await client.put(
        f"/api/projects/{project_id}/grants",
        json={"principal_kind": "user", "principal_id": grace_id, "role": "viewer"},
    )
    assert response.status_code == 200, response.text
    app.state.live.dispatch(change(org_id, project_id))
    assert await soon(anext(stream)) == out(project_id)

    # And from then on about the lists of the project.
    app.state.live.dispatch(change(org_id, project_id, list_id))
    assert await soon(anext(stream)) == out(project_id, list_id)
    await stream.aclose()


async def test_someone_who_loses_what_they_saw_is_told_once(
    app: FastAPI, client: AsyncClient, other_client: AsyncClient, db_session: AsyncSession
) -> None:
    org_id, project_id, list_id, _ = await ada_list(client)
    response = await client.post(f"/api/projects/{project_id}/lists", json={"name": "Stays"})
    staying_id = response.json()["id"]
    grace_id = await join(db_session, other_client, org_id, project_id, ProjectRole.VIEWER)
    stream = await open_stream(app, db_session, "grace@example.com", org_id)

    await grant_list_role(db_session, list_id, grace_id, ListRole.NONE)
    app.state.live.dispatch(change(org_id, project_id, list_id))
    assert await soon(anext(stream)) == out(project_id, list_id)

    # The list is hidden from her now: what happens in it is no longer hers to know.
    app.state.live.dispatch(change(org_id, project_id, list_id))
    app.state.live.dispatch(change(org_id, project_id, staying_id))
    assert await soon(anext(stream)) == out(project_id, staying_id)
    await stream.aclose()


async def test_a_loss_of_access_that_is_seen_before_it_is_announced_is_still_told(
    app: FastAPI, client: AsyncClient, other_client: AsyncClient, db_session: AsyncSession
) -> None:
    org_id, project_id, list_id, _ = await ada_list(client)
    response = await client.post(f"/api/projects/{project_id}/lists", json={"name": "Stays"})
    staying_id = response.json()["id"]
    grace_id = await join(db_session, other_client, org_id, project_id, ProjectRole.VIEWER)
    stream = await open_stream(app, db_session, "grace@example.com", org_id)

    # The list is hidden from her, but the first change she hears of is another one: the
    # look at what she can see already shows the list gone.
    await grant_list_role(db_session, list_id, grace_id, ListRole.NONE)
    app.state.live.dispatch(change(org_id, project_id, staying_id))
    assert await soon(anext(stream)) == out(project_id, staying_id)

    # Then the change that hid it is announced, and after that it is not hers to know.
    app.state.live.dispatch(change(org_id, project_id, list_id))
    assert await soon(anext(stream)) == out(project_id, list_id)
    app.state.live.dispatch(change(org_id, project_id, list_id))
    app.state.live.dispatch(change(org_id, project_id, staying_id))
    assert await soon(anext(stream)) == out(project_id, staying_id)
    await stream.aclose()


async def test_a_deleted_list_is_told(
    app: FastAPI, client: AsyncClient, db_session: AsyncSession
) -> None:
    org_id, project_id, list_id, _ = await ada_list(client)
    stream = await open_stream(app, db_session, "ada@example.com", org_id)

    assert (await client.delete(f"/api/lists/{list_id}")).status_code == 204
    app.state.live.dispatch(change(org_id, project_id, list_id))

    assert await soon(anext(stream)) == out(project_id, list_id)
    await stream.aclose()


async def test_the_stream_of_someone_who_is_no_longer_a_member_ends(
    app: FastAPI, client: AsyncClient, other_client: AsyncClient, db_session: AsyncSession
) -> None:
    org_id, project_id, list_id, _ = await ada_list(client)
    grace_id = await join(db_session, other_client, org_id, project_id, ProjectRole.VIEWER)
    stream = await open_stream(app, db_session, "grace@example.com", org_id)

    await db_session.execute(
        delete(Membership).where(
            Membership.organization_id == uuid.UUID(org_id),
            Membership.user_id == uuid.UUID(grace_id),
        )
    )
    app.state.live.dispatch(change(org_id, project_id, list_id))

    with pytest.raises(StopAsyncIteration):
        await soon(anext(stream))


async def test_the_stream_ends_when_the_hub_closes_it(
    app: FastAPI, client: AsyncClient, db_session: AsyncSession
) -> None:
    org_id, _, _, _ = await ada_list(client)
    stream = await open_stream(app, db_session, "ada@example.com", org_id)

    app.state.live.close_all()

    with pytest.raises(StopAsyncIteration):
        await soon(anext(stream))


async def test_a_closed_stream_leaves_the_hub(
    app: FastAPI, client: AsyncClient, db_session: AsyncSession
) -> None:
    org_id, _, _, _ = await ada_list(client)
    hub: Hub = app.state.live
    stream = await open_stream(app, db_session, "ada@example.com", org_id)
    assert hub._subscriptions  # pyright: ignore[reportPrivateUsage]

    await stream.aclose()

    assert not hub._subscriptions  # pyright: ignore[reportPrivateUsage]


async def test_the_stream_is_for_members_only(
    client: AsyncClient, other_client: AsyncClient
) -> None:
    org_id, _, _, _ = await ada_list(client)
    await sign_in(other_client, "grace@example.com", "Grace")

    response = await other_client.get(f"/api/orgs/{org_id}/events")
    assert response.status_code == 404
    assert response.json() == {"detail": "Organization not found", "code": "not_found"}


async def test_the_stream_needs_a_signed_in_user(client: AsyncClient) -> None:
    response = await client.get(f"/api/orgs/{uuid.uuid7()}/events")
    assert response.status_code == 401


async def test_a_client_id_that_is_too_long_is_refused(client: AsyncClient) -> None:
    org_id, _, _, _ = await ada_list(client)

    response = await client.get(f"/api/orgs/{org_id}/events", params={"client": "x" * 65})

    assert response.status_code == 422


# --- Over HTTP ---


class OpenRequest:
    """A GET that the test keeps open, the way a browser keeps a stream: httpx's transport
    for an app only answers when the whole response is there."""

    def __init__(self, app: FastAPI, client: AsyncClient, path: str) -> None:
        self.status: int | None = None
        self.headers: dict[str, str] = {}
        self.body = b""
        self.ended = False
        self._heard = asyncio.Event()
        self._asked = False
        self._left = asyncio.Event()
        cookies = "; ".join(f"{cookie.name}={cookie.value}" for cookie in client.cookies.jar)
        scope = {
            "type": "http",
            "asgi": {"version": "3.0"},
            "http_version": "1.1",
            "method": "GET",
            "scheme": "http",
            "path": path,
            "raw_path": path.encode(),
            "query_string": b"",
            "root_path": "",
            "headers": [(b"host", b"test"), (b"cookie", cookies.encode())],
            "client": ("127.0.0.1", 1),
            "server": ("test", 80),
        }
        self._task = asyncio.create_task(app(scope, self._receive, self._send))

    async def _receive(self) -> MutableMapping[str, Any]:
        if not self._asked:
            self._asked = True
            return {"type": "http.request", "body": b"", "more_body": False}
        await self._left.wait()
        return {"type": "http.disconnect"}

    async def _send(self, message: MutableMapping[str, Any]) -> None:
        if message["type"] == "http.response.start":
            self.status = message["status"]
            self.headers = {name.decode(): value.decode() for name, value in message["headers"]}
        else:
            self.body += message.get("body", b"")
            self.ended = not message.get("more_body", False)
        self._heard.set()

    async def until(self, text: str) -> None:
        """Wait until the response has this text in it."""
        while text.encode() not in self.body:
            assert not self.ended, self.body
            self._heard.clear()
            await soon(self._heard.wait())

    async def leave(self) -> None:
        """The browser goes away."""
        self._left.set()
        await soon(self._task)

    async def finished(self) -> None:
        """Wait until the server has ended the response."""
        await soon(self._task)


async def test_over_http_the_stream_is_server_sent_events(
    app: FastAPI, client: AsyncClient
) -> None:
    org_id, project_id, list_id, _ = await ada_list(client)
    hub: Hub = app.state.live
    request = OpenRequest(app, client, f"/api/orgs/{org_id}/events")

    await request.until(": open")
    assert request.status == 200
    assert request.headers["content-type"].startswith("text/event-stream")
    assert request.headers["cache-control"] == "no-cache"

    hub.dispatch(change(org_id, project_id, list_id))
    await request.until(f'data: {{"project_id":"{project_id}","list_id":"{list_id}"}}\n\n')

    hub.close_all()
    await request.finished()
    assert request.ended


async def test_a_browser_that_goes_away_leaves_the_hub(app: FastAPI, client: AsyncClient) -> None:
    org_id, _, _, _ = await ada_list(client)
    hub: Hub = app.state.live
    request = OpenRequest(app, client, f"/api/orgs/{org_id}/events")
    await request.until(": open")
    assert hub._subscriptions  # pyright: ignore[reportPrivateUsage]
    assert hub._streams_of  # pyright: ignore[reportPrivateUsage]

    await request.leave()

    assert not hub._subscriptions  # pyright: ignore[reportPrivateUsage]
    assert not hub._streams_of  # pyright: ignore[reportPrivateUsage]


async def test_a_user_can_have_only_so_many_streams(
    app: FastAPI, client: AsyncClient, other_client: AsyncClient, db_session: AsyncSession
) -> None:
    org_id, project_id, _, _ = await ada_list(client)
    await join(db_session, other_client, org_id, project_id, ProjectRole.VIEWER)
    path = f"/api/orgs/{org_id}/events"
    requests = [OpenRequest(app, client, path) for _ in range(MAX_STREAMS_PER_USER)]
    for request in requests:
        await request.until(": open")

    response = await client.get(path)
    assert response.status_code == 429
    assert response.json() == {
        "detail": "Too many live streams are open",
        "code": "too_many_requests",
    }
    # It is per user: someone else is not kept out.
    others = OpenRequest(app, other_client, path)
    await others.until(": open")

    # And a stream that ends makes room for a next one.
    await requests[0].leave()
    again = OpenRequest(app, client, path)
    await again.until(": open")
    for request in [*requests[1:], others, again]:
        await request.leave()


# --- Through the database (these commit) ---


async def test_a_change_is_heard_when_its_transaction_commits(
    settings: Settings, engine: AsyncEngine
) -> None:
    hub = Hub()
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    organization_id = uuid.uuid7()

    async with listening(settings.database_url, hub) as ready:
        await soon(ready.wait())
        with hub.subscribe(organization_id) as subscription:
            async with sessions() as session:
                await publish(session, organization_id, uuid.uuid7())
                await session.rollback()
            async with transaction(sessions) as session:
                session.info[ORIGIN_INFO_KEY] = "tab-1"
                # Twice the same: PostgreSQL announces it once.
                await publish(session, organization_id, PROJECT, LIST)
                await publish(session, organization_id, PROJECT, LIST)

            assert await soon(subscription.next_changes()) == [
                Change(organization_id, PROJECT, LIST, origin="tab-1")
            ]
            assert subscription._waiting.qsize() == 0  # pyright: ignore[reportPrivateUsage]


async def test_the_listener_goes_on_after_an_error_nobody_expected(
    settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    connect = asyncpg.connect
    tries = 0

    async def failing_once(**parts: Any) -> object:
        nonlocal tries
        tries += 1
        if tries == 1:
            raise asyncpg.InterfaceError("not an error of the network or of the database")
        return await connect(**parts)

    monkeypatch.setattr(asyncpg, "connect", failing_once)
    monkeypatch.setattr(live, "RECONNECT_SECONDS", 0.01)

    async with listening(settings.database_url, Hub()) as ready:
        await soon(ready.wait())

    assert tries == 2


async def test_the_listener_connects_with_a_url_that_has_options_for_sqlalchemy(
    settings: Settings,
) -> None:
    url = f"{settings.database_url}?prepared_statement_cache_size=0&ssl=prefer"

    async with listening(url, Hub()) as ready:
        await soon(ready.wait())


async def test_a_lost_listening_connection_is_made_again_and_ends_the_streams(
    settings: Settings, engine: AsyncEngine, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(live, "RECONNECT_SECONDS", 0.01)
    hub = Hub()
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    organization_id = uuid.uuid7()

    async with listening(settings.database_url, hub) as ready:
        await soon(ready.wait())
        with hub.subscribe(organization_id) as subscription:
            async with sessions() as session:
                await session.execute(
                    text(
                        "SELECT pg_terminate_backend(pid) FROM pg_stat_activity"
                        " WHERE pid <> pg_backend_pid() AND query LIKE 'LISTEN%naezlo_changes%'"
                    )
                )
            # Changes may have been missed: the stream ends.
            assert await soon(subscription.next_changes()) is None
        await soon(ready.wait())
        with hub.subscribe(organization_id) as subscription:
            async with transaction(sessions) as session:
                await publish(session, organization_id, PROJECT)
            assert await soon(subscription.next_changes()) == [Change(organization_id, PROJECT)]


async def test_a_listening_connection_that_does_not_answer_is_made_again(
    settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(live, "RECONNECT_SECONDS", 0.01)
    monkeypatch.setattr(live, "CHECK_SECONDS", 0.01)
    connect = asyncpg.connect
    execute = asyncpg.Connection.execute
    made: list[Any] = []
    second = asyncio.Event()

    async def counting(**parts: Any) -> object:
        made.append(await connect(**parts))
        if len(made) == 2:
            second.set()
        return made[-1]

    async def silent_on_the_first(connection: Any, query: str, *args: Any, **more: Any) -> str:
        if connection is made[0] and query == "SELECT 1":
            raise TimeoutError
        return await execute(connection, query, *args, **more)

    monkeypatch.setattr(asyncpg, "connect", counting)
    monkeypatch.setattr(asyncpg.Connection, "execute", silent_on_the_first)

    async with listening(settings.database_url, Hub()) as ready:
        await soon(second.wait())
        await soon(ready.wait())
        # The second one answers, and is kept.
        await asyncio.sleep(0.1)
        assert len(made) == 2

    assert made[0].is_closed()


async def test_what_the_api_changes_reaches_the_hub(settings: Settings) -> None:
    """The whole way: a request with a client id, the audit event, the commit, the listening
    connection, the hub. It uses the app as it runs, so it commits, and removes what it made."""
    app = create_app(settings)
    email = f"live-{uuid.uuid7()}@example.com"
    async with (
        app.router.lifespan_context(app),
        AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client,
    ):
        me = await sign_in(client, email, "Live")
        org_id = me["organizations"][0]["id"]
        try:
            # The lifespan does not wait for the listening connection; a first change could
            # be too early for it.
            hub: Hub = app.state.live
            with hub.subscribe(uuid.UUID(org_id)) as subscription:
                await client.post(f"/api/orgs/{org_id}/projects", json={"name": "Warm-up"})
                while not await soon(subscription.next_changes()):
                    pass  # pragma: no cover

                headers = {CLIENT_ID_HEADER: "tab-1"}
                response = await client.post(
                    f"/api/orgs/{org_id}/projects", json={"name": "Website"}, headers=headers
                )
                project_id = response.json()["id"]
                assert await soon(subscription.next_changes()) == [
                    change(org_id, project_id, origin="tab-1")
                ]

                response = await client.post(
                    f"/api/projects/{project_id}/lists", json={"name": "Launch"}
                )
                list_id = response.json()["id"]
                assert await soon(subscription.next_changes()) == [
                    change(org_id, project_id, list_id)
                ]

                await create(client, f"/api/lists/{list_id}/items")
                assert await soon(subscription.next_changes()) == [
                    change(org_id, project_id, list_id)
                ]
        finally:
            async with transaction(app.state.session_factory) as session:
                await session.execute(
                    delete(Organization).where(Organization.id == uuid.UUID(org_id))
                )
                await session.execute(delete(User).where(User.email == email))
