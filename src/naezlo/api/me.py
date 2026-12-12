"""The signed-in user, their organizations and how the app looks to them."""

import uuid

from fastapi import APIRouter
from pydantic import BaseModel, ConfigDict
from sqlalchemy.ext.asyncio import AsyncSession

from naezlo.auth import CurrentUser
from naezlo.db import SessionDep
from naezlo.models import Accent, MembershipRole, Theme, User
from naezlo.services.organizations import list_user_organizations

router = APIRouter(tags=["me"])


class UserOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    email: str
    name: str
    avatar_url: str | None


class MyOrganizationOut(BaseModel):
    id: uuid.UUID
    name: str
    slug: str
    role: MembershipRole


class AppearanceOut(BaseModel):
    """The user's own theme and accent colour, the same on every device they sign in on."""

    model_config = ConfigDict(from_attributes=True)

    theme: Theme
    accent: Accent


class AppearanceIn(BaseModel):
    """What to change; a left-out field stays as it is."""

    theme: Theme | None = None
    accent: Accent | None = None


class MeOut(BaseModel):
    user: UserOut
    organizations: list[MyOrganizationOut]
    appearance: AppearanceOut


async def build_me(session: AsyncSession, user: User) -> MeOut:
    organizations = await list_user_organizations(session, user.id)
    return MeOut(
        user=UserOut.model_validate(user),
        organizations=[
            MyOrganizationOut(
                id=organization.id, name=organization.name, slug=organization.slug, role=role
            )
            for organization, role in organizations
        ],
        appearance=AppearanceOut.model_validate(user),
    )


@router.get("/me")
async def get_me(user: CurrentUser, session: SessionDep) -> MeOut:
    return await build_me(session, user)


@router.patch("/me/appearance")
async def change_appearance(
    body: AppearanceIn, user: CurrentUser, session: SessionDep
) -> AppearanceOut:
    """Change the caller's theme and accent. Only they see it: no audit event, nothing live."""
    if body.theme is not None:
        user.theme = body.theme
    if body.accent is not None:
        user.accent = body.accent
    await session.flush()
    return AppearanceOut.model_validate(user)
