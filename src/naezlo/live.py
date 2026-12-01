"""Live updates: tell the open browser tabs that something changed, so they fetch it again.

A change is announced with PostgreSQL's NOTIFY in the transaction that makes it (`publish`):
the notification goes out when that transaction commits and never when it is rolled back.
Every server process keeps one connection that listens (`listening`) and hands what it hears
to its `Hub`, which gives it to the streams of that process (`GET /api/orgs/{org_id}/events`).
So a change made in one process reaches a browser that is connected to another one.

A `Change` only names what changed. The browser fetches the data through the API as always,
so the permission rules stay in one place.
"""

import asyncio
import contextlib
import json
import logging
import signal
import threading
import uuid
from collections.abc import AsyncGenerator, Generator
from dataclasses import dataclass
from types import FrameType
from typing import Any, Literal

import asyncpg
from sqlalchemy import func, make_url, select
from sqlalchemy.ext.asyncio import AsyncSession

logger = logging.getLogger(__name__)

CHANNEL = "naezlo_changes"

# The request header with which a browser tab names itself, and where `get_session` keeps
# it on the session (`session.info`). A tab is not told about its own changes.
CLIENT_ID_HEADER = "X-Client-Id"
CLIENT_ID_MAX_LENGTH = 64
ORIGIN_INFO_KEY = "live_origin"

# A stream that is this many changes behind is ended instead; the browser connects again
# and fetches everything.
MAX_WAITING_CHANGES = 256
# How many streams one user can have open in one server process. A browser only holds one
# per tab that is shown; this is against a client that opens them without end, because
# every open stream asks the database what its user can see whenever something changes.
MAX_STREAMS_PER_USER = 8
RECONNECT_SECONDS = 2.0
# How often the listening connection is asked whether it is still there, and how long it
# may take to answer.
CHECK_SECONDS = 30.0
CHECK_TIMEOUT_SECONDS = 5.0


@dataclass(frozen=True)
class Change:
    """Something changed in a project of the organization: the project itself (or who has
    access to it) when `list_id` is None, otherwise that list, its items or its grants.

    `origin` is the client id of the browser tab that made the change; None for an agent.
    """

    organization_id: uuid.UUID
    project_id: uuid.UUID
    list_id: uuid.UUID | None = None
    origin: str | None = None

    @property
    def subject_id(self) -> uuid.UUID:
        """What someone must be able to see to be told about the change."""
        return self.list_id or self.project_id

    def encode(self) -> str:
        return json.dumps(
            {
                "o": str(self.organization_id),
                "p": str(self.project_id),
                "l": None if self.list_id is None else str(self.list_id),
                "c": self.origin,
            },
            separators=(",", ":"),
        )

    @classmethod
    def decode(cls, payload: str) -> Change:
        fields = json.loads(payload)
        return cls(
            organization_id=uuid.UUID(fields["o"]),
            project_id=uuid.UUID(fields["p"]),
            list_id=None if fields["l"] is None else uuid.UUID(fields["l"]),
            origin=fields["c"],
        )


def client_id(value: str | None) -> str | None:
    """The client id a browser sent, or None when it sent none or one that is too long."""
    return value if value and len(value) <= CLIENT_ID_MAX_LENGTH else None


async def publish(
    session: AsyncSession,
    organization_id: uuid.UUID,
    project_id: uuid.UUID,
    list_id: uuid.UUID | None = None,
) -> None:
    """Announce a change in the caller's transaction; it is heard when that one commits.

    PostgreSQL sends equal notifications of one transaction once, so a request that changes
    the same list several times announces it once.
    """
    change = Change(organization_id, project_id, list_id, session.info.get(ORIGIN_INFO_KEY))
    await session.execute(select(func.pg_notify(CHANNEL, change.encode())))


class TooManyStreamsError(Exception):
    """The user already has `MAX_STREAMS_PER_USER` streams open in this process."""


class Subscription:
    """The changes in one organization, for one stream."""

    def __init__(self, organization_id: uuid.UUID) -> None:
        self.organization_id = organization_id
        # None ends the stream.
        self._waiting: asyncio.Queue[Change | None] = asyncio.Queue()

    def put(self, change: Change) -> None:
        if self._waiting.qsize() >= MAX_WAITING_CHANGES:
            self.close()
        else:
            self._waiting.put_nowait(change)

    def close(self) -> None:
        """End the stream: whatever still waits is dropped, the browser fetches everything."""
        while not self._waiting.empty():
            self._waiting.get_nowait()
        self._waiting.put_nowait(None)

    async def next_changes(self) -> list[Change] | None:
        """Wait for a change and give it with all that wait behind it; None when the
        stream must end."""
        changes = [await self._waiting.get()]
        while not self._waiting.empty():
            changes.append(self._waiting.get_nowait())
        if None in changes:
            return None
        return [change for change in changes if change is not None]


class Hub:
    """The streams of this process, by organization. It lives on `app.state.live`."""

    def __init__(self) -> None:
        self._subscriptions: dict[uuid.UUID, set[Subscription]] = {}
        self._shut_down = False
        self._streams_of: dict[uuid.UUID, int] = {}

    def take_slot(self, user_id: uuid.UUID) -> None:
        """Count one more stream of the user; `TooManyStreamsError` when they have the most
        they can have. `give_slot` when that stream is over."""
        streams = self._streams_of.get(user_id, 0)
        if streams >= MAX_STREAMS_PER_USER:
            raise TooManyStreamsError
        self._streams_of[user_id] = streams + 1

    def give_slot(self, user_id: uuid.UUID) -> None:
        if self._streams_of[user_id] == 1:
            del self._streams_of[user_id]
        else:
            self._streams_of[user_id] -= 1

    @contextlib.contextmanager
    def subscribe(self, organization_id: uuid.UUID) -> Generator[Subscription]:
        subscription = Subscription(organization_id)
        if self._shut_down:
            subscription.close()
        self._subscriptions.setdefault(organization_id, set()).add(subscription)
        try:
            yield subscription
        finally:
            subscriptions = self._subscriptions[organization_id]
            subscriptions.discard(subscription)
            if not subscriptions:
                del self._subscriptions[organization_id]

    def dispatch(self, change: Change) -> None:
        for subscription in self._subscriptions.get(change.organization_id, ()):
            subscription.put(change)

    def close_all(self) -> None:
        """End every stream, because changes may have been missed."""
        for subscriptions in self._subscriptions.values():
            for subscription in subscriptions:
                subscription.close()

    def shut_down(self) -> None:
        """End every stream for good: the process is stopping. A stream that is opened
        after this ends at once."""
        self._shut_down = True
        self.close_all()


_SslMode = Literal["disable", "allow", "prefer", "require", "verify-ca", "verify-full"]
_SSL_MODES: dict[str, _SslMode] = {
    "disable": "disable",
    "allow": "allow",
    "prefer": "prefer",
    "require": "require",
    "verify-ca": "verify-ca",
    "verify-full": "verify-full",
}


async def _connect(database_url: str) -> asyncpg.Connection[asyncpg.Record]:
    """A connection of asyncpg itself to the database of the app's URL.

    The parts are handed over one by one. The URL is one for SQLAlchemy: asyncpg would take
    what it does not know in the query of a DSN (`prepared_statement_cache_size`) for a
    setting of the server, and be refused. Of the query only `ssl` is taken over.
    """
    url = make_url(database_url)
    asked = url.query.get("ssl")
    ssl = _SSL_MODES.get(asked) if isinstance(asked, str) else None
    return await asyncpg.connect(
        host=url.host,
        port=url.port,
        user=url.username,
        password=url.password,
        database=url.database,
        ssl=ssl,
    )


async def _listen_once(database_url: str, hub: Hub, ready: asyncio.Event) -> None:
    """Hear the changes on one connection, until it is lost."""

    def heard(_connection: object, _pid: int, _channel: str, payload: object) -> None:
        try:
            hub.dispatch(Change.decode(str(payload)))
        except Exception:
            logger.exception("Live updates: a notification that is not a change")

    lost = asyncio.Event()
    connection = await _connect(database_url)
    try:
        connection.add_termination_listener(lambda _connection: lost.set())
        await connection.add_listener(CHANNEL, heard)
        # Whatever happened while nothing listened was not heard: the streams that are open
        # end, and their browsers fetch everything when they connect again.
        hub.close_all()
        ready.set()
        while not lost.is_set():
            # The connection is silent by nature, so one that was dropped without a word
            # (a firewall, a network that went away) looks like one with nothing to say.
            # A question now and then tells them apart: no answer in time is an error.
            with contextlib.suppress(TimeoutError):
                await asyncio.wait_for(lost.wait(), timeout=CHECK_SECONDS)
                break
            await connection.execute("SELECT 1", timeout=CHECK_TIMEOUT_SECONDS)
    finally:
        ready.clear()
        if not connection.is_closed():
            # Not a clean close: that waits for the server, and the task may be cancelled.
            connection.terminate()


async def _listen(database_url: str, hub: Hub, ready: asyncio.Event) -> None:
    """Hear the changes on a connection of its own, for as long as the task runs. A lost
    connection is made again."""
    while True:
        try:
            await _listen_once(database_url, hub, ready)
            logger.warning("Live updates: the database connection was lost")
        except (OSError, asyncpg.PostgresError) as error:
            logger.warning("Live updates: cannot listen to the database (%s)", error)
        except Exception:
            # Whatever it is, the task must not end: the process would go on serving streams
            # that never say anything, and nobody would know.
            logger.exception("Live updates: listening to the database failed")
        await asyncio.sleep(RECONNECT_SECONDS)


@contextlib.asynccontextmanager
async def listening(database_url: str, hub: Hub) -> AsyncGenerator[asyncio.Event]:
    """Hand the changes of every process to `hub` while the block runs (the app's lifespan).

    It does not wait for the database: the app starts without it, like the engine. The
    event it gives is set while the connection listens; tests wait for it.
    """
    ready = asyncio.Event()
    task = asyncio.create_task(_listen(database_url, hub, ready))
    try:
        yield ready
    finally:
        task.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await task


@contextlib.contextmanager
def ending_on_signal(hub: Hub) -> Generator[None]:
    """End the streams when the process is told to stop (SIGINT, SIGTERM), while the block
    runs (the app's lifespan).

    A server waits for its open connections before it stops, and a stream never ends by
    itself: without this, stopping the server (a deploy, the reloader in development) hangs
    for as long as a browser tab is open. The handler that was there, the server's own,
    runs after ours.
    """
    if threading.current_thread() is not threading.main_thread():
        # Signal handlers can only be set there; a server in another thread stops otherwise.
        yield
        return
    loop = asyncio.get_running_loop()
    previous: dict[int, Any] = {}

    def handle(signum: int, frame: FrameType | None) -> None:
        handler = previous[signum]
        if handler == signal.SIG_IGN:
            # The process was told to ignore this signal and does not stop.
            return
        # Not here: a signal handler runs between any two instructions of the event loop.
        loop.call_soon_threadsafe(hub.shut_down)
        if callable(handler):
            handler(signum, frame)
        elif handler == signal.SIG_DFL:
            signal.signal(signum, signal.SIG_DFL)
            signal.raise_signal(signum)

    for signum in (signal.SIGINT, signal.SIGTERM):
        previous[signum] = signal.signal(signum, handle)
    try:
        yield
    finally:
        for signum, handler in previous.items():
            # Only when it is still ours: whoever replaced it meanwhile keeps theirs.
            if signal.getsignal(signum) is handle:
                signal.signal(signum, handler)
