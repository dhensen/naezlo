"""Backgrounds of projects and lists.

A background is a preset of the palette (`BackgroundPreset`, drawn by the frontend) or an image
that a member of the organization uploaded (`BackgroundImage`, stored in PostgreSQL). A
project's editors set the one everyone sees on its page, a list's editors one for the list page
that replaces the project's. Where the editors allow it, each person may choose their own
instead (`ProjectBackgroundChoice`, `ListBackgroundChoice`): that is not a change to the
project or the list, so it records no audit event and announces nothing, like a list display.

What a person sees on a list page (`list_background_views`):

- a list with its own background: their own choice for the list when the list allows one,
  otherwise the list's background;
- a list without one follows its project, also in whether people may choose: when the project
  allows it, their own choice for the list, else their own choice for the project, else the
  project's background.
"""

import hashlib
import uuid
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import delete, func, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import undefer

from naezlo.errors import AppError
from naezlo.models import (
    BackgroundImage,
    BackgroundPreset,
    ListBackgroundChoice,
    Membership,
    Project,
    ProjectBackgroundChoice,
    TodoList,
)
from naezlo.models.background import BackgroundColumns
from naezlo.principals import Principal

# The largest image that is accepted. Images are not scaled down: a photo of a phone fits.
MAX_IMAGE_BYTES = 5 * 1024 * 1024

# The first bytes of each accepted type. SVG is not accepted: it can carry scripts.
_SIGNATURES = {
    "image/png": (b"\x89PNG\r\n\x1a\n",),
    "image/jpeg": (b"\xff\xd8\xff",),
}


class PresetBackground(BaseModel):
    """A colour or gradient of the palette."""

    model_config = ConfigDict(frozen=True)

    kind: Literal["preset"] = "preset"
    id: BackgroundPreset


class ImageBackground(BaseModel):
    """An image uploaded to the organization (`POST /api/orgs/{org_id}/backgrounds`)."""

    model_config = ConfigDict(frozen=True)

    kind: Literal["image"] = "image"
    image_id: uuid.UUID


Background = Annotated[PresetBackground | ImageBackground, Field(discriminator="kind")]


def image_type(data: bytes) -> str | None:
    """The content type of a PNG, JPEG or WebP image, from its first bytes; None for anything
    else, whatever its name or declared type say."""
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "image/webp"
    for content_type, signatures in _SIGNATURES.items():
        if any(data.startswith(signature) for signature in signatures):
            return content_type
    return None


async def store_image(session: AsyncSession, principal: Principal, data: bytes) -> BackgroundImage:
    """Keep an uploaded image in the principal's organization. 413 when it is too large, 415
    when it is no PNG, JPEG or WebP image."""
    if len(data) > MAX_IMAGE_BYTES:
        raise AppError(413, "image_too_large", "The image is larger than 5 MB")
    content_type = image_type(data)
    if content_type is None:
        raise AppError(415, "unsupported_image", "Only PNG, JPEG and WebP images can be used")
    image = BackgroundImage(
        organization_id=principal.organization_id,
        data=data,
        content_type=content_type,
        size=len(data),
        sha256=hashlib.sha256(data).hexdigest(),
        created_by_kind=principal.kind,
        created_by_id=principal.id,
    )
    session.add(image)
    await session.flush()
    return image


async def readable_image(
    session: AsyncSession, user_id: uuid.UUID, image_id: uuid.UUID
) -> BackgroundImage | None:
    """The image with its bytes when the user is a member of its organization; None (404)
    otherwise. Every project and list of the organization may use any of its images, so the
    membership is the rule (it is also needed for any role in it)."""
    return await session.scalar(
        select(BackgroundImage)
        .join(Membership, Membership.organization_id == BackgroundImage.organization_id)
        .where(BackgroundImage.id == image_id, Membership.user_id == user_id)
        .options(undefer(BackgroundImage.data))
    )


async def require_usable(
    session: AsyncSession, organization_id: uuid.UUID, background: Background | None
) -> None:
    """422 when the background is an image that is not one of the organization's."""
    if not isinstance(background, ImageBackground):
        return
    found = await session.scalar(
        select(BackgroundImage.id).where(
            BackgroundImage.id == background.image_id,
            BackgroundImage.organization_id == organization_id,
        )
    )
    if found is None:
        raise AppError(
            422, "invalid_background_image", "No such image: upload it to this organization first"
        )


def background_of(row: BackgroundColumns) -> Background | None:
    """The background kept in the row's columns. A preset this version does not know is none."""
    if row.background_image_id is not None:
        return ImageBackground(image_id=row.background_image_id)
    if row.background_preset in BackgroundPreset:
        return PresetBackground(id=BackgroundPreset(row.background_preset))
    return None


def _columns(background: Background | None) -> dict[str, object]:
    return {
        "background_preset": background.id.value
        if isinstance(background, PresetBackground)
        else None,
        "background_image_id": background.image_id
        if isinstance(background, ImageBackground)
        else None,
    }


def put_background(row: BackgroundColumns, background: Background | None) -> None:
    """Keep the background in the row's columns; None removes it."""
    for column, value in _columns(background).items():
        setattr(row, column, value)


def describe(background: Background | None) -> str | None:
    """The background as the audit log keeps it: the preset's id, or `image:<id>`."""
    if isinstance(background, PresetBackground):
        return background.id.value
    if isinstance(background, ImageBackground):
        return f"image:{background.image_id}"
    return None


@dataclass(frozen=True)
class BackgroundView:
    """The background one person sees on a page, and their part in it."""

    effective: Background | None
    # Whether they may choose their own here.
    personal_allowed: bool
    # Whether their own choice for this project or list is what they see.
    has_personal: bool


# A person's own choices: a key only where they made one; its value None is "no background".
type Choices = dict[uuid.UUID, Background | None]


async def _choices(
    session: AsyncSession,
    model: type[ProjectBackgroundChoice] | type[ListBackgroundChoice],
    user_id: uuid.UUID,
    ids: Sequence[uuid.UUID],
) -> Choices:
    if not ids:
        return {}
    target = (
        ProjectBackgroundChoice.project_id
        if model is ProjectBackgroundChoice
        else ListBackgroundChoice.list_id
    )
    rows = await session.scalars(select(model).where(model.user_id == user_id, target.in_(ids)))
    return {
        row.project_id if isinstance(row, ProjectBackgroundChoice) else row.list_id: background_of(
            row
        )
        for row in rows
    }


async def project_background_views(
    session: AsyncSession, user_id: uuid.UUID, projects: Sequence[Project]
) -> dict[uuid.UUID, BackgroundView]:
    """What the user sees behind the page of each of the projects."""
    choices = await _choices(
        session, ProjectBackgroundChoice, user_id, [project.id for project in projects]
    )
    views: dict[uuid.UUID, BackgroundView] = {}
    for project in projects:
        mine = project.allow_personal_background and project.id in choices
        views[project.id] = BackgroundView(
            effective=choices[project.id] if mine else background_of(project),
            personal_allowed=project.allow_personal_background,
            has_personal=mine,
        )
    return views


async def list_background_views(
    session: AsyncSession, user_id: uuid.UUID, project: Project, todo_lists: Sequence[TodoList]
) -> dict[uuid.UUID, BackgroundView]:
    """What the user sees behind the page of each of the lists, all of `project` (see the
    module's docstring for the order)."""
    choices = await _choices(
        session, ListBackgroundChoice, user_id, [todo_list.id for todo_list in todo_lists]
    )
    project_view = (await project_background_views(session, user_id, [project]))[project.id]
    views: dict[uuid.UUID, BackgroundView] = {}
    for todo_list in todo_lists:
        own = background_of(todo_list)
        allowed = (
            todo_list.allow_personal_background
            if own is not None
            else project.allow_personal_background
        )
        if allowed and todo_list.id in choices:
            views[todo_list.id] = BackgroundView(choices[todo_list.id], True, True)
        elif own is not None:
            views[todo_list.id] = BackgroundView(own, allowed, False)
        else:
            # The project's background, or the user's own for the project where it allows one.
            views[todo_list.id] = BackgroundView(project_view.effective, allowed, False)
    return views


def personal_allowed_on_list(todo_list: TodoList, project: Project) -> bool:
    if background_of(todo_list) is not None:
        return todo_list.allow_personal_background
    return project.allow_personal_background


_NOT_ALLOWED = "Personal backgrounds are off here: its editors decide what everyone sees"


async def _upsert(
    session: AsyncSession,
    model: type[ProjectBackgroundChoice] | type[ListBackgroundChoice],
    values: dict[str, object],
    background: Background | None,
) -> None:
    # Two tabs that choose at the same moment must not fail on the unique constraint.
    columns = _columns(background)
    statement = insert(model).values(**values, **columns)
    target = "project_id" if model is ProjectBackgroundChoice else "list_id"
    await session.execute(
        statement.on_conflict_do_update(
            index_elements=["user_id", target],
            set_={**columns, "updated_at": func.now()},
        )
    )


async def choose_project_background(
    session: AsyncSession, user_id: uuid.UUID, project: Project, background: Background | None
) -> None:
    """Remember the user's own background for the project (None: no background for them).
    403 when the project does not allow one."""
    if not project.allow_personal_background:
        raise AppError(403, "personal_background_not_allowed", _NOT_ALLOWED)
    await require_usable(session, project.organization_id, background)
    await _upsert(
        session,
        ProjectBackgroundChoice,
        {"user_id": user_id, "project_id": project.id},
        background,
    )


async def forget_project_background(
    session: AsyncSession, user_id: uuid.UUID, project: Project
) -> None:
    """Back to the project's background for the user."""
    await session.execute(
        delete(ProjectBackgroundChoice).where(
            ProjectBackgroundChoice.user_id == user_id,
            ProjectBackgroundChoice.project_id == project.id,
        )
    )


async def choose_list_background(
    session: AsyncSession,
    user_id: uuid.UUID,
    todo_list: TodoList,
    project: Project,
    background: Background | None,
) -> None:
    """Remember the user's own background for the list (None: no background for them). 403
    when the list (or the project it follows) does not allow one."""
    if not personal_allowed_on_list(todo_list, project):
        raise AppError(403, "personal_background_not_allowed", _NOT_ALLOWED)
    await require_usable(session, project.organization_id, background)
    await _upsert(
        session, ListBackgroundChoice, {"user_id": user_id, "list_id": todo_list.id}, background
    )


async def forget_list_background(
    session: AsyncSession, user_id: uuid.UUID, todo_list: TodoList
) -> None:
    """Back to the shared background of the list (or the project's) for the user."""
    await session.execute(
        delete(ListBackgroundChoice).where(
            ListBackgroundChoice.user_id == user_id,
            ListBackgroundChoice.list_id == todo_list.id,
        )
    )
