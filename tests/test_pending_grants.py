"""Pending grants: sharing a project or a list with someone who is invited but not signed in."""

import uuid
from dataclasses import dataclass
from typing import Any

from httpx import AsyncClient
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from naezlo.models import (
    AuditEvent,
    Invitation,
    InvitationRole,
    MembershipRole,
    PendingListGrant,
    PendingProjectGrant,
    ProjectRole,
)
from tests.helpers import add_member, grant_project_role, sign_in
from tests.test_invitation_mails import FakeMailgun, mailgun  # noqa: F401 (fixture)

GRANT_KEYS = {
    "id",
    "principal_kind",
    "principal_id",
    "name",
    "email",
    "role",
    "created_at",
    "updated_at",
}


@dataclass
class Setup:
    ada_id: str
    org_id: str
    project_id: str
    list_id: str

    @property
    def project_grants(self) -> str:
        return f"/api/projects/{self.project_id}/grants"

    @property
    def list_grants(self) -> str:
        return f"/api/lists/{self.list_id}/grants"


async def setup(client: AsyncClient) -> Setup:
    """Ada signs in (owner of her organization) and makes a project with a list."""
    me = await sign_in(client)
    org_id = me["organizations"][0]["id"]
    project = await client.post(f"/api/orgs/{org_id}/projects", json={"name": "Website"})
    assert project.status_code == 201, project.text
    project_id = project.json()["id"]
    todo_list = await client.post(f"/api/projects/{project_id}/lists", json={"name": "Backlog"})
    assert todo_list.status_code == 201, todo_list.text
    return Setup(me["user"]["id"], org_id, project_id, todo_list.json()["id"])


async def invite(client: AsyncClient, org_id: str, email: str = "grace@example.com") -> str:
    response = await client.post(f"/api/orgs/{org_id}/invitations", json={"email": email})
    assert response.status_code == 201, response.text
    assert response.json()["status"] == "invited"
    return response.json()["invitation"]["id"]


async def set_user_role(client: AsyncClient, s: Setup, user_id: str, role: str) -> None:
    body = {"principal_kind": "user", "principal_id": user_id, "role": role}
    assert (await client.put(s.project_grants, json=body)).status_code == 200


def invitation_grant(invitation_id: str, role: str) -> dict[str, str]:
    return {"principal_kind": "invitation", "principal_id": invitation_id, "role": role}


async def pending_count(session: AsyncSession) -> int:
    projects = await session.scalar(select(func.count()).select_from(PendingProjectGrant))
    lists = await session.scalar(select(func.count()).select_from(PendingListGrant))
    return (projects or 0) + (lists or 0)


async def events(session: AsyncSession) -> list[AuditEvent]:
    return list(await session.scalars(select(AuditEvent).order_by(AuditEvent.id)))


async def test_a_project_is_shared_with_a_pending_invitation(
    client: AsyncClient, db_session: AsyncSession
) -> None:
    s = await setup(client)
    invitation_id = await invite(client, s.org_id)

    response = await client.put(s.project_grants, json=invitation_grant(invitation_id, "editor"))

    assert response.status_code == 200, response.text
    grant = response.json()
    assert set(grant) == GRANT_KEYS
    assert grant["principal_kind"] == "invitation"
    assert grant["principal_id"] == invitation_id
    assert grant["name"] == grant["email"] == "grace@example.com"
    assert grant["role"] == "editor"

    listed = (await client.get(s.project_grants)).json()
    assert [(g["principal_kind"], g["role"]) for g in listed] == [
        ("user", "admin"),
        ("invitation", "editor"),
    ]
    assert listed[1]["id"] == grant["id"]

    # Create-or-update, as for the other grants.
    again = await client.put(s.project_grants, json=invitation_grant(invitation_id, "viewer"))
    assert again.status_code == 200
    assert (again.json()["id"], again.json()["role"]) == (grant["id"], "viewer")

    # A list admin sees it among the inherited grants of a list.
    inherited = (await client.get(f"{s.list_grants}/inherited")).json()
    assert [g["principal_kind"] for g in inherited] == ["user", "invitation"]

    revoked = await client.delete(f"{s.project_grants}/{grant['id']}")
    assert revoked.status_code == 204
    assert [g["principal_kind"] for g in (await client.get(s.project_grants)).json()] == ["user"]
    assert await pending_count(db_session) == 0
    assert (await client.delete(f"{s.project_grants}/{grant['id']}")).status_code == 404


async def test_a_list_is_shared_with_a_pending_invitation_with_any_list_role(
    client: AsyncClient,
) -> None:
    s = await setup(client)
    invitation_id = await invite(client, s.org_id)

    response = await client.put(s.list_grants, json=invitation_grant(invitation_id, "none"))

    assert response.status_code == 200, response.text
    assert set(response.json()) == GRANT_KEYS
    assert response.json()["principal_kind"] == "invitation"
    assert response.json()["role"] == "none"
    listed = (await client.get(s.list_grants)).json()
    assert [(g["principal_kind"], g["email"]) for g in listed] == [
        ("invitation", "grace@example.com")
    ]
    assert (await client.delete(f"{s.list_grants}/{listed[0]['id']}")).status_code == 204
    assert (await client.get(s.list_grants)).json() == []


async def test_only_an_invitation_of_the_projects_organization_can_get_a_grant(
    client: AsyncClient, other_client: AsyncClient
) -> None:
    s = await setup(client)
    # Grace has an organization of her own, with an invitation in it.
    grace = await sign_in(other_client, "grace@example.com", "Grace")
    elsewhere = await invite(other_client, grace["organizations"][0]["id"], "alan@example.com")

    for url in (s.project_grants, s.list_grants):
        for invitation_id in (elsewhere, str(uuid.uuid4())):
            response = await client.put(url, json=invitation_grant(invitation_id, "viewer"))
            assert response.status_code == 422, response.text
            assert response.json()["code"] == "invalid_principal"
    # Nor is a user's or an agent's id an invitation.
    response = await client.put(
        s.project_grants, json=invitation_grant(grace["user"]["id"], "viewer")
    )
    assert response.status_code == 422


async def test_pending_grants_need_the_role_that_manages_the_grants(
    client: AsyncClient, other_client: AsyncClient, db_session: AsyncSession
) -> None:
    s = await setup(client)
    invitation_id = await invite(client, s.org_id, "alan@example.com")
    grace = await sign_in(other_client, "grace@example.com", "Grace")
    await add_member(db_session, s.org_id, grace["user"]["id"], MembershipRole.MEMBER)
    await grant_project_role(db_session, s.project_id, grace["user"]["id"], ProjectRole.EDITOR)

    body = invitation_grant(invitation_id, "viewer")
    assert (await other_client.put(s.project_grants, json=body)).status_code == 403
    assert (await other_client.put(s.list_grants, json=body)).status_code == 403
    assert await pending_count(db_session) == 0

    # A member who is admin of the project may, without managing the organization.
    await set_user_role(client, s, grace["user"]["id"], "admin")
    assert (await other_client.put(s.project_grants, json=body)).status_code == 200
    assert (await other_client.put(s.list_grants, json=body)).status_code == 200


async def test_every_member_reads_the_pending_invitations_for_the_picker(
    client: AsyncClient, other_client: AsyncClient, third_client: AsyncClient
) -> None:
    s = await setup(client)
    invitation_id = await invite(client, s.org_id)
    await sign_in(other_client, "alan@example.com", "Alan")
    url = f"/api/orgs/{s.org_id}/invitees"

    # Not a member: the organization does not exist for them.
    assert (await other_client.get(url)).status_code == 404
    # Alan has an account: inviting him makes him a (plain) member at once.
    added = await client.post(
        f"/api/orgs/{s.org_id}/invitations", json={"email": "alan@example.com"}
    )
    assert added.json()["status"] == "added"

    response = await other_client.get(url)
    assert response.status_code == 200, response.text
    assert response.json() == [{"id": invitation_id, "email": "grace@example.com"}]
    assert (await third_client.get(url)).status_code == 401


async def test_accepting_the_invitation_turns_its_pending_grants_into_grants(
    client: AsyncClient, other_client: AsyncClient, db_session: AsyncSession
) -> None:
    s = await setup(client)
    invitation_id = await invite(client, s.org_id)
    other_list = await client.post(f"/api/projects/{s.project_id}/lists", json={"name": "Secrets"})
    secrets_id = other_list.json()["id"]
    put = await client.put(s.project_grants, json=invitation_grant(invitation_id, "viewer"))
    assert put.status_code == 200
    put = await client.put(s.list_grants, json=invitation_grant(invitation_id, "editor"))
    assert put.status_code == 200
    hidden = await client.put(
        f"/api/lists/{secrets_id}/grants", json=invitation_grant(invitation_id, "none")
    )
    assert hidden.status_code == 200

    grace = await sign_in(other_client, "Grace@Example.com", "Grace")
    grace_id = grace["user"]["id"]

    assert await pending_count(db_session) == 0
    assert await db_session.get(Invitation, uuid.UUID(invitation_id)) is None
    project_grants = (await client.get(s.project_grants)).json()
    assert [(g["principal_kind"], g["principal_id"], g["role"]) for g in project_grants] == [
        ("user", s.ada_id, "admin"),
        ("user", grace_id, "viewer"),
    ]
    [list_grant] = (await client.get(s.list_grants)).json()
    assert (list_grant["principal_kind"], list_grant["principal_id"]) == ("user", grace_id)
    assert list_grant["role"] == "editor"

    # Grace sees the project and can change the items of the list she is editor on.
    assert (await other_client.get(f"/api/projects/{s.project_id}")).status_code == 200
    lists = (await other_client.get(f"/api/projects/{s.project_id}/lists")).json()
    assert [todo_list["name"] for todo_list in lists] == ["Backlog"]
    added = await other_client.post(f"/api/lists/{s.list_id}/items", json={"title": "Hello"})
    assert added.status_code == 201, added.text


async def test_acceptance_keeps_a_grant_the_user_has_already(
    client: AsyncClient, other_client: AsyncClient, db_session: AsyncSession
) -> None:
    """An invitation for someone who is a member already (it can only happen in a race):
    no second membership, and the grant they have stays."""
    s = await setup(client)
    grace = await sign_in(other_client, "grace@example.com", "Grace")
    grace_id = grace["user"]["id"]
    await add_member(db_session, s.org_id, grace_id, MembershipRole.MEMBER)
    await grant_project_role(db_session, s.project_id, grace_id, ProjectRole.EDITOR)
    invitation = Invitation(
        organization_id=uuid.UUID(s.org_id), email="grace@example.com", role=InvitationRole.ADMIN
    )
    db_session.add(invitation)
    await db_session.flush()
    for url, role in ((s.project_grants, "viewer"), (s.list_grants, "admin")):
        response = await client.put(url, json=invitation_grant(str(invitation.id), role))
        assert response.status_code == 200

    await sign_in(other_client, "grace@example.com", "Grace")

    grants = (await client.get(s.project_grants)).json()
    assert [(g["principal_id"], g["role"]) for g in grants][1:] == [(grace_id, "editor")]
    [list_grant] = (await client.get(s.list_grants)).json()
    assert (list_grant["principal_id"], list_grant["role"]) == (grace_id, "admin")
    members = (await client.get(f"/api/orgs/{s.org_id}/members")).json()
    assert [m["role"] for m in members if m["user_id"] == grace_id] == ["member"]


async def test_revoking_the_invitation_drops_its_pending_grants(
    client: AsyncClient, other_client: AsyncClient, db_session: AsyncSession
) -> None:
    s = await setup(client)
    invitation_id = await invite(client, s.org_id)
    await client.put(s.project_grants, json=invitation_grant(invitation_id, "editor"))
    await client.put(s.list_grants, json=invitation_grant(invitation_id, "viewer"))
    assert await pending_count(db_session) == 2

    response = await client.delete(f"/api/orgs/{s.org_id}/invitations/{invitation_id}")

    assert response.status_code == 204
    assert await pending_count(db_session) == 0
    assert (await client.get(s.project_grants)).json()[1:] == []
    assert (await client.get(s.list_grants)).json() == []
    # Signing in later gives nothing.
    grace = await sign_in(other_client, "grace@example.com", "Grace")
    assert s.org_id not in [org["id"] for org in grace["organizations"]]


async def test_deleting_the_project_or_list_deletes_its_pending_grants(
    client: AsyncClient, db_session: AsyncSession
) -> None:
    s = await setup(client)
    invitation_id = await invite(client, s.org_id)
    await client.put(s.project_grants, json=invitation_grant(invitation_id, "editor"))
    await client.put(s.list_grants, json=invitation_grant(invitation_id, "viewer"))

    assert (await client.delete(f"/api/lists/{s.list_id}")).status_code == 204
    assert await pending_count(db_session) == 1
    assert (await client.delete(f"/api/projects/{s.project_id}")).status_code == 204
    assert await pending_count(db_session) == 0
    # The invitation itself stays.
    assert await db_session.get(Invitation, uuid.UUID(invitation_id)) is not None


# Sharing with an email address.


async def share(client: AsyncClient, url: str, email: str, role: str) -> dict[str, Any]:
    response = await client.post(f"{url}/invite", json={"email": email, "role": role})
    assert response.status_code == 200, response.text
    body = response.json()
    assert set(body) == {"status", "message", "email_sent", "grant"}
    return body


async def test_sharing_with_a_new_address_invites_it_and_the_grant_waits(
    client: AsyncClient, other_client: AsyncClient, db_session: AsyncSession
) -> None:
    s = await setup(client)

    body = await share(client, s.project_grants, "Grace@Example.com", "editor")

    assert body["status"] == "invited"
    assert body["email_sent"] is False
    assert body["message"] == (
        "No email is sent. grace@example.com joins Ada's organization and gets access to "
        'the project "Website" the next time they sign in.'
    )
    assert body["grant"]["principal_kind"] == "invitation"
    assert body["grant"]["email"] == "grace@example.com"
    [invitation] = (await client.get(f"/api/orgs/{s.org_id}/invitations")).json()
    assert (invitation["id"], invitation["role"]) == (body["grant"]["principal_id"], "member")

    # The same address again (now invited) changes the pending grant; nobody is invited twice.
    again = await share(client, s.list_grants, "grace@example.com", "none")
    assert again["status"] == "granted"
    assert again["grant"]["principal_id"] == invitation["id"]
    assert again["message"] == 'Shared the list "Backlog" with grace@example.com.'

    grace = await sign_in(other_client, "grace@example.com", "Grace")
    assert s.org_id in [org["id"] for org in grace["organizations"]]
    assert (await other_client.get(f"/api/projects/{s.project_id}")).json()["role"] == "editor"
    assert (await other_client.get(f"/api/lists/{s.list_id}")).status_code == 404
    assert await pending_count(db_session) == 0


async def test_sharing_with_an_address_that_is_somebody_grants_it_to_them(
    client: AsyncClient, other_client: AsyncClient, db_session: AsyncSession
) -> None:
    s = await setup(client)
    grace = await sign_in(other_client, "grace@example.com", "Grace")
    await add_member(db_session, s.org_id, grace["user"]["id"], MembershipRole.MEMBER)
    alan = await sign_in(other_client, "alan@example.com", "Alan")

    member = await share(client, s.project_grants, "GRACE@example.com", "viewer")
    assert member["status"] == "granted"
    assert member["email_sent"] is False
    assert (member["grant"]["principal_kind"], member["grant"]["principal_id"]) == (
        "user",
        grace["user"]["id"],
    )

    # An account that is not a member yet becomes one at once, as an invitation does.
    added = await share(client, s.list_grants, "alan@example.com", "editor")
    assert added["status"] == "added"
    assert added["message"] == "alan@example.com already has an account and is now a member."
    assert (added["grant"]["principal_kind"], added["grant"]["principal_id"]) == (
        "user",
        alan["user"]["id"],
    )
    assert (await other_client.get(f"/api/lists/{s.list_id}")).json()["role"] == "editor"


async def test_sharing_by_email_sends_the_invitation_naming_what_was_shared(
    client: AsyncClient,
    mailgun: FakeMailgun,  # noqa: F811
) -> None:
    s = await setup(client)

    body = await share(client, s.list_grants, "grace@example.com", "viewer")

    assert body["email_sent"] is True
    assert body["message"] == (
        "An invitation was emailed to grace@example.com. They join and get access to "
        'the list "Backlog" when they sign in.'
    )
    [mail] = mailgun.mails
    assert mail["to"] == "grace@example.com"
    assert 'They shared the list "Backlog" with you.' in mail["text"]
    assert "They shared the list &quot;Backlog&quot; with you." in mail["html"]


async def test_only_organization_admins_invite_a_new_address_by_sharing(
    client: AsyncClient, other_client: AsyncClient, db_session: AsyncSession
) -> None:
    s = await setup(client)
    invitation_id = await invite(client, s.org_id)
    alan = await sign_in(other_client, "alan@example.com", "Alan")
    await add_member(db_session, s.org_id, alan["user"]["id"], MembershipRole.MEMBER)
    await grant_project_role(db_session, s.project_id, alan["user"]["id"], ProjectRole.ADMIN)

    for url in (s.project_grants, s.list_grants):
        response = await other_client.post(
            f"{url}/invite", json={"email": "new@example.com", "role": "viewer"}
        )
        assert response.status_code == 403, response.text
        assert response.json()["code"] == "forbidden"
    invitations = (await client.get(f"/api/orgs/{s.org_id}/invitations")).json()
    assert [invitation["email"] for invitation in invitations] == ["grace@example.com"]

    # Someone invited already, or a member, they may share with.
    body = await share(other_client, s.project_grants, "grace@example.com", "viewer")
    assert body["grant"]["principal_id"] == invitation_id
    body = await share(other_client, s.list_grants, "ada@example.com", "viewer")
    assert body["grant"]["principal_kind"] == "user"

    # And they need the admin role there, like any grant change.
    await set_user_role(client, s, alan["user"]["id"], "editor")
    response = await other_client.post(
        f"{s.project_grants}/invite", json={"email": "grace@example.com", "role": "viewer"}
    )
    assert response.status_code == 403


async def test_sharing_by_email_needs_a_valid_address(client: AsyncClient) -> None:
    s = await setup(client)
    response = await client.post(
        f"{s.project_grants}/invite", json={"email": "not an address", "role": "viewer"}
    )
    assert response.status_code == 422
    response = await client.post(
        f"{s.project_grants}/invite", json={"email": "a@example.com", "role": "none"}
    )
    assert response.status_code == 422
