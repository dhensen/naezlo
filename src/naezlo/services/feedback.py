"""Feedback about the MCP tools: store it, and the email that brings it to the people who run
this server (`Settings.feedback_email`).

It changes no project, list or item, so it records no audit event and announces nothing live.
"""

import html
from datetime import UTC, timedelta
from typing import Annotated

from pydantic import StringConstraints
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from naezlo.config import Settings
from naezlo.errors import AppError
from naezlo.mailer import Mail, one_line
from naezlo.models import Feedback, FeedbackScope, Organization
from naezlo.principals import Principal

# What a caller (the MCP tool) accepts as feedback.
FeedbackText = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=4000)
]

# How much one sender can send: enough for a bad day, too little to flood the mailbox.
FEEDBACK_LIMIT = 20
FEEDBACK_PERIOD = timedelta(hours=24)
# First key of the PostgreSQL advisory lock that makes counting and adding one step; the second
# is a hash of the sender's id.
FEEDBACK_LOCK_KEY = 7_105_002


async def add_feedback(
    session: AsyncSession,
    principal: Principal,
    text: str,
    *,
    client_name: str | None,
    scope: FeedbackScope,
) -> Feedback:
    """Store feedback by `principal`; 429 `feedback_limit` over `FEEDBACK_LIMIT` per
    `FEEDBACK_PERIOD`.

    Holds a lock per sender until the transaction ends, so calls at the same moment cannot
    all find the last place free.
    """
    await session.execute(
        select(func.pg_advisory_xact_lock(FEEDBACK_LOCK_KEY, func.hashtext(str(principal.id))))
    )
    recent = await session.scalar(
        select(func.count())
        .select_from(Feedback)
        .where(
            Feedback.created_by_kind == principal.kind,
            Feedback.created_by_id == principal.id,
            Feedback.created_at > func.now() - FEEDBACK_PERIOD,
        )
    )
    if (recent or 0) >= FEEDBACK_LIMIT:
        raise AppError(
            429,
            "feedback_limit",
            f"This feedback was not stored: you already sent {FEEDBACK_LIMIT} in the last 24 "
            "hours, which is the limit. Tell the person you work for instead.",
        )
    feedback = Feedback(
        organization_id=principal.organization_id,
        created_by_kind=principal.kind,
        created_by_id=principal.id,
        author_name=principal.name,
        client_name=client_name,
        scope_kind=scope,
        text=text.strip(),
    )
    session.add(feedback)
    await session.flush()
    await session.refresh(feedback)
    return feedback


def feedback_mail(
    settings: Settings, to: str, organization: Organization, feedback: Feedback
) -> Mail:
    """The feedback as an email to the people who run this server. The text and every name in
    it come from outside: escaped in the HTML, the names on one line."""
    author = one_line(feedback.author_name)
    facts = [
        f"Client: {one_line(feedback.client_name or '') or 'unknown'}",
        f"Connection limited to: {feedback.scope_kind.value}",
        f"Time: {feedback.created_at.astimezone(UTC):%Y-%m-%d %H:%M:%S} UTC",
    ]
    return Mail(
        to=to,
        subject=f"{one_line(settings.app_name)} feedback from {author} "
        f"({one_line(organization.name)})",
        text="\n".join([feedback.text, "", *facts]) + "\n",
        html=(
            '<div style="font-family:Arial,Helvetica,sans-serif;font-size:16px;line-height:1.5;'
            'color:#15171f;max-width:640px">'
            '<p style="margin:0 0 24px;white-space:pre-wrap;overflow-wrap:anywhere">'
            f"{html.escape(feedback.text)}</p>"
            '<p style="margin:0;font-size:13px;color:#6c7389">'
            f"{'<br>'.join(html.escape(fact) for fact in facts)}</p>"
            "</div>"
        ),
    )
