"""The MCP tool `send_feedback`: what is stored, who gets it by email, and its limit."""

import uuid
from datetime import timedelta

import httpx2
import pytest
from fastapi import FastAPI
from httpx import AsyncClient
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from naezlo.config import Settings
from naezlo.models import Agent, Feedback, OAuthClient, Organization, PrincipalKind
from naezlo.principals import Principal
from naezlo.services.feedback import FEEDBACK_LIMIT, FEEDBACK_LOCK_KEY
from tests.test_audit import all_events
from tests.test_invitation_mails import FakeMailgun, mailgun  # noqa: F401 (fixture)
from tests.test_mcp import agent_token, mcp_client
from tests.test_mcp_read_tools import call, error_of

OPERATOR = "operator@example.com"
TEXT = "I wanted to archive a list.\nThere is no tool for it; an archive_list tool would help."


@pytest.fixture
def feedback_email(settings: Settings) -> str:
    settings.feedback_email = OPERATOR
    return OPERATOR


async def stored_feedback(session: AsyncSession) -> list[Feedback]:
    return list(await session.scalars(select(Feedback).order_by(Feedback.id)))


async def test_feedback_is_stored_with_who_sent_it_from_where(
    app: FastAPI, client: AsyncClient, db_session: AsyncSession
) -> None:
    # The agent has no list or project at all.
    authorized, token = await agent_token(client)
    oauth_client = (await db_session.scalars(select(OAuthClient))).one()
    oauth_client.client_name = "Claude Code"
    await db_session.flush()
    events = len(await all_events(db_session))

    async with mcp_client(app, token) as mcp:
        who = await call(mcp, "whoami")
        receipt = await call(mcp, "send_feedback", text=f"  {TEXT}\n")

    assert who["accessible_list_count"] == 0
    [row] = await stored_feedback(db_session)
    assert set(receipt) == {"id", "created_at"}
    assert receipt["id"] == str(row.id)
    assert row.text == TEXT
    assert row.organization_id == uuid.UUID(authorized.org_id)
    assert row.created_by_kind is PrincipalKind.AGENT
    assert row.created_by_id == uuid.UUID(authorized.agent["id"])
    assert row.author_name == authorized.agent["name"]
    assert row.client_name == "Claude Code"
    assert row.scope_kind == "none"
    # It changes nothing in the organization, so its activity does not show it.
    assert len(await all_events(db_session)) == events


async def test_feedback_is_mailed_to_the_people_who_run_the_server(
    app: FastAPI,
    client: AsyncClient,
    db_session: AsyncSession,
    mailgun: FakeMailgun,  # noqa: F811
    feedback_email: str,
) -> None:
    authorized, token = await agent_token(client)
    organization = await db_session.get_one(Organization, uuid.UUID(authorized.org_id))
    oauth_client = (await db_session.scalars(select(OAuthClient))).one()
    oauth_client.client_name = "Claude Code"
    await db_session.flush()

    async with mcp_client(app, token) as mcp:
        await call(mcp, "send_feedback", text=TEXT)

    [row] = await stored_feedback(db_session)
    [mail] = mailgun.mails
    assert mail["to"] == feedback_email
    assert mail["subject"] == (
        f"Naezlo feedback from {authorized.agent['name']} ({organization.name})"
    )
    assert mail["text"].startswith(TEXT)
    for part in (mail["text"], mail["html"]):
        assert "Client: Claude Code" in part
        assert "Connection limited to: none" in part
        assert f"Time: {row.created_at:%Y-%m-%d}" in part


async def test_names_and_text_cannot_break_the_mail(
    app: FastAPI,
    client: AsyncClient,
    db_session: AsyncSession,
    mailgun: FakeMailgun,  # noqa: F811
    feedback_email: str,
) -> None:
    authorized, token = await agent_token(client)
    agent = await db_session.get_one(Agent, uuid.UUID(authorized.agent["id"]))
    organization = await db_session.get_one(Organization, uuid.UUID(authorized.org_id))
    oauth_client = (await db_session.scalars(select(OAuthClient))).one()
    agent.name = "Bot\r\nBcc: everyone@example.com"
    organization.name = "R&D\n<script>"
    oauth_client.client_name = "Tool\n<b>"
    await db_session.flush()

    async with mcp_client(app, token) as mcp:
        await call(mcp, "send_feedback", text="<img src=x> & more")

    [mail] = mailgun.mails
    assert mail["subject"] == ("Naezlo feedback from Bot Bcc: everyone@example.com (R&D <script>)")
    assert "<img" not in mail["html"]
    assert "<b>" not in mail["html"]
    assert "&lt;img src=x&gt; &amp; more" in mail["html"]
    assert "Client: Tool &lt;b&gt;" in mail["html"]
    # The text part is not HTML: it says everything as it is.
    assert "<img src=x> & more" in mail["text"]
    assert "Client: Tool <b>\n" in mail["text"]


async def test_without_an_address_feedback_is_only_stored(
    app: FastAPI,
    client: AsyncClient,
    db_session: AsyncSession,
    mailgun: FakeMailgun,  # noqa: F811
) -> None:
    _, token = await agent_token(client)

    async with mcp_client(app, token) as mcp:
        await call(mcp, "send_feedback", text=TEXT)

    assert len(await stored_feedback(db_session)) == 1
    assert mailgun.requests == []


async def test_without_email_feedback_is_only_stored(
    app: FastAPI, client: AsyncClient, db_session: AsyncSession, feedback_email: str
) -> None:
    _, token = await agent_token(client)
    assert app.state.mailer is None

    async with mcp_client(app, token) as mcp:
        await call(mcp, "send_feedback", text=TEXT)

    assert len(await stored_feedback(db_session)) == 1


@pytest.mark.parametrize("failure", ["refused", "unreachable"])
async def test_feedback_stands_when_its_mail_fails(
    app: FastAPI,
    client: AsyncClient,
    db_session: AsyncSession,
    mailgun: FakeMailgun,  # noqa: F811
    feedback_email: str,
    failure: str,
) -> None:
    _, token = await agent_token(client)
    if failure == "refused":
        mailgun.status = 403
    else:
        mailgun.error = httpx2.ConnectError("no route")

    async with mcp_client(app, token) as mcp:
        receipt = await call(mcp, "send_feedback", text=TEXT)

    assert len(mailgun.requests) == 1
    assert [str(row.id) for row in await stored_feedback(db_session)] == [receipt["id"]]


async def test_the_length_of_the_text_is_checked(
    app: FastAPI, client: AsyncClient, db_session: AsyncSession
) -> None:
    _, token = await agent_token(client)

    async with mcp_client(app, token) as mcp:
        for text in ("", "  \n ", "x" * 4001):
            await error_of(mcp, "send_feedback", text=text)
        assert await stored_feedback(db_session) == []
        await call(mcp, "send_feedback", text="x" * 4000)

    assert len(await stored_feedback(db_session)) == 1


async def test_an_agent_can_send_twenty_in_a_day(
    app: FastAPI,
    client: AsyncClient,
    db_session: AsyncSession,
    mailgun: FakeMailgun,  # noqa: F811
    feedback_email: str,
) -> None:
    _, token = await agent_token(client)

    async with mcp_client(app, token) as mcp:
        for number in range(FEEDBACK_LIMIT):
            await call(mcp, "send_feedback", text=f"Problem {number}")
        refused = await error_of(mcp, "send_feedback", text="One more")
        rows = await stored_feedback(db_session)
        mails = len(mailgun.mails)
        # A day after the first one there is room for one again, and only one.
        rows[0].created_at -= timedelta(hours=24, seconds=1)
        await db_session.flush()
        await call(mcp, "send_feedback", text="The next day")
        again = await error_of(mcp, "send_feedback", text="One more")

    assert FEEDBACK_LIMIT == 20
    assert len(rows) == mails == 20
    for error in (refused, again):
        assert "Tell the person you work for instead" in error


async def test_the_limit_is_per_agent(
    app: FastAPI, client: AsyncClient, db_session: AsyncSession
) -> None:
    authorized, token = await agent_token(client)
    db_session.add_all(
        Feedback(
            organization_id=uuid.UUID(authorized.org_id),
            created_by_kind=PrincipalKind.AGENT,
            created_by_id=uuid.uuid4(),
            author_name="Another agent",
            scope_kind="none",
            text="Busy",
        )
        for _ in range(FEEDBACK_LIMIT)
    )
    await db_session.flush()

    async with mcp_client(app, token) as mcp:
        await call(mcp, "send_feedback", text=TEXT)


async def test_calls_of_one_agent_at_the_same_moment_wait_for_each_other(
    app: FastAPI, client: AsyncClient, db_session: AsyncSession, engine: AsyncEngine
) -> None:
    """The count and the new row are one step: until the transaction of a call ends (here:
    the test's), no other connection gets the agent's lock."""
    authorized, token = await agent_token(client)
    agent = await db_session.get_one(Agent, uuid.UUID(authorized.agent["id"]))
    principal = Principal.for_agent(agent)

    async with mcp_client(app, token) as mcp:
        await call(mcp, "send_feedback", text=TEXT)

    async with engine.connect() as other_call:

        async def free(sender_id: uuid.UUID) -> bool | None:
            return await other_call.scalar(
                select(
                    func.pg_try_advisory_xact_lock(FEEDBACK_LOCK_KEY, func.hashtext(str(sender_id)))
                )
            )

        assert await free(principal.id) is False
        assert await free(uuid.uuid4()) is True


async def test_the_tool_and_the_instructions_say_when_to_use_it(
    app: FastAPI, client: AsyncClient
) -> None:
    _, token = await agent_token(client)

    async with mcp_client(app, token) as mcp:
        instructions = mcp.instructions or ""
        tools = {tool.name: tool for tool in (await mcp.list_tools()).tools}

    assert "report it with send_feedback: what you tried to do" in instructions
    tool = tools["send_feedback"]
    description = " ".join((tool.description or "").split())
    for phrase in (
        "One problem per call",
        "people who run this server, not to the people of your organization",
        "Never put the contents of items, names of people or secrets in it",
        "that is add_comment",
    ):
        assert phrase in description
    assert set(tool.input_schema["properties"]) == {"text"}
    assert tool.input_schema["required"] == ["text"]
