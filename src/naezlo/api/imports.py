"""Importing a Todoist project from its CSV export.

`POST /api/orgs/{org_id}/imports/todoist` makes a new project of it (any member may, as with
creating a project); `POST /api/projects/{project_id}/imports/todoist` adds its lists to an
existing project (editors). Both take a multipart form: `file` (the CSV, at most 2 MB and 5,000
rows), `project_name` (new project) or `list_name` (existing project: the name of the list for
the tasks outside a section, the project's name when left out), `reference_date` (YYYY-MM-DD,
the day relative due dates count from; today in UTC when left out) and `dry_run` (`true`: read
the file and answer what an import would make, without writing anything).
"""

import uuid
from collections.abc import AsyncGenerator, AsyncIterator
from dataclasses import dataclass
from datetime import UTC, date, datetime

from fastapi import APIRouter, Request
from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.datastructures import UploadFile
from starlette.formparsers import MultiPartException, MultiPartParser

from naezlo.api.deps import OrgContextDep, ProjectEditorContextDep
from naezlo.db import SessionDep
from naezlo.errors import AppError
from naezlo.models import Project
from naezlo.principals import Principal
from naezlo.services.items import ISO_DATE
from naezlo.services.projects import create_project
from naezlo.services.todoist_csv import TodoistPlan, read_export
from naezlo.services.todoist_import import import_plan

org_router = APIRouter(prefix="/orgs/{org_id}/imports", tags=["imports"])
project_router = APIRouter(prefix="/projects/{project_id}/imports", tags=["imports"])

MAX_FILE_BYTES = 2 * 1024 * 1024
# Room for the multipart boundaries, headers and the other fields around the file.
_MAX_BODY_BYTES = MAX_FILE_BYTES + 64 * 1024
# projects.name and todo_lists.name hold 200 characters.
NAME_LENGTH = 200

_TOO_LARGE = AppError(413, "file_too_large", "The file is larger than 2 MB")


def _upload_body(name_field: str, name_description: str) -> dict[str, object]:
    return {
        "requestBody": {
            "required": True,
            "content": {
                "multipart/form-data": {
                    "schema": {
                        "type": "object",
                        "required": ["file"],
                        "properties": {
                            "file": {
                                "type": "string",
                                "format": "binary",
                                "description": "Todoist's CSV export of one project, at most 2 MB",
                            },
                            name_field: {"type": "string", "description": name_description},
                            "reference_date": {
                                "type": "string",
                                "description": "YYYY-MM-DD: the day relative due dates count "
                                "from (today when left out)",
                            },
                            "dry_run": {
                                "type": "string",
                                "description": "true: only answer what the import would make",
                            },
                        },
                    }
                }
            },
        }
    }


class ImportedListOut(BaseModel):
    # None on a dry run: the list does not exist.
    id: uuid.UUID | None
    name: str
    item_count: int
    comment_count: int


class UnreadableDateOut(BaseModel):
    # The item's title, and the due date's text, which went into its notes.
    title: str
    text: str


class TodoistImportOut(BaseModel):
    dry_run: bool
    # The project the lists are (or would be) in; None on a dry run for a new project.
    project_id: uuid.UUID | None
    lists: list[ImportedListOut]
    item_count: int
    comment_count: int
    # Items that got a due date.
    due_date_count: int
    unreadable_dates: list[UnreadableDateOut]
    # Rows that were skipped or changed, as sentences ("Line 7: …").
    warnings: list[str]


@dataclass(frozen=True)
class _ImportForm:
    data: bytes
    name: str | None
    reference: date
    dry_run: bool


async def _capped(stream: AsyncIterator[bytes]) -> AsyncGenerator[bytes]:
    """The request body, cut off with a 413 once it is larger than any accepted upload: the
    limit holds also without a Content-Length (a chunked body)."""
    received = 0
    async for chunk in stream:
        received += len(chunk)
        if received > _MAX_BODY_BYTES:
            raise _TOO_LARGE
        yield chunk


def _text(value: object, field: str) -> str | None:
    if value is None:
        return None
    if not isinstance(value, str):
        raise AppError(422, "invalid_import", f"{field} must be text")
    return value


async def _read_form(request: Request, name_field: str) -> _ImportForm:
    if not request.headers.get("content-type", "").startswith("multipart/form-data"):
        raise AppError(
            422, "no_file", "Send the CSV file as multipart/form-data, in the field file"
        )
    length = request.headers.get("content-length", "")
    if length.isdigit() and int(length) > _MAX_BODY_BYTES:
        raise _TOO_LARGE
    parser = MultiPartParser(request.headers, _capped(request.stream()), max_files=1, max_fields=8)
    try:
        form = await parser.parse()
    except MultiPartException as error:
        raise AppError(422, "no_file", f"The upload could not be read: {error.message}") from None
    try:
        upload = form.get("file")
        if not isinstance(upload, UploadFile):
            raise AppError(422, "no_file", "Send the CSV file in the field file")
        data = await upload.read(MAX_FILE_BYTES + 1)
        if len(data) > MAX_FILE_BYTES:
            raise _TOO_LARGE
        name = _text(form.get(name_field), name_field)
        reference_text = _text(form.get("reference_date"), "reference_date")
        dry_run_text = _text(form.get("dry_run"), "dry_run")
    finally:
        await form.close()

    if reference_text is None or reference_text.strip() == "":
        reference = datetime.now(UTC).date()
    else:
        try:
            if not ISO_DATE.fullmatch(reference_text.strip()):
                raise ValueError
            reference = date.fromisoformat(reference_text.strip())
        except ValueError:
            raise AppError(
                422, "invalid_reference_date", "reference_date must be a date as YYYY-MM-DD"
            ) from None
    dry_run = (dry_run_text or "").strip().lower()
    if dry_run not in ("", "true", "false", "1", "0"):
        raise AppError(422, "invalid_import", "dry_run must be true or false")
    return _ImportForm(
        data=data,
        name=None if name is None else name.strip(),
        reference=reference,
        dry_run=dry_run in ("true", "1"),
    )


def _checked_name(name: str | None, field: str) -> str:
    if name is None or name == "":
        raise AppError(422, "invalid_name", f"{field} is required")
    if len(name) > NAME_LENGTH:
        raise AppError(422, "invalid_name", f"{field} has more than {NAME_LENGTH} characters")
    return name


async def _summary(
    session: AsyncSession,
    principal: Principal,
    project: Project | None,
    plan: TodoistPlan,
    dry_run: bool,
) -> TodoistImportOut:
    """Write the plan into the project unless `dry_run`, and say what it made (or would)."""
    ids: list[uuid.UUID | None] = [None] * len(plan.lists)
    if not dry_run:
        assert project is not None
        ids = [todo_list.id for todo_list in await import_plan(session, principal, project, plan)]
    return TodoistImportOut(
        dry_run=dry_run,
        project_id=None if project is None else project.id,
        lists=[
            ImportedListOut(
                id=list_id,
                name=planned.name,
                item_count=len(planned.items),
                comment_count=sum(len(item.comments) for item in planned.items),
            )
            for list_id, planned in zip(ids, plan.lists, strict=True)
        ],
        item_count=plan.item_count,
        comment_count=plan.comment_count,
        due_date_count=plan.due_date_count,
        unreadable_dates=[
            UnreadableDateOut(title=unreadable.title, text=unreadable.text)
            for unreadable in plan.unreadable_dates
        ],
        warnings=plan.warnings,
    )


@org_router.post(
    "/todoist",
    openapi_extra=_upload_body("project_name", "The name of the new project (required)"),
)
async def import_todoist_project_route(
    request: Request, org: OrgContextDep, session: SessionDep
) -> TodoistImportOut:
    """Make a new project of a Todoist export: tasks outside a section go to a list named after
    the project, each section becomes a list. 413 `file_too_large`, 422 `not_a_todoist_export`,
    `too_many_rows`, `invalid_name`, `invalid_reference_date` or `no_file`."""
    form = await _read_form(request, "project_name")
    name = _checked_name(form.name, "project_name")
    plan = read_export(
        form.data, list_name=name, reference=form.reference, importer_name=org.user.name
    )
    project = None
    if not form.dry_run:
        project = await create_project(session, org.principal, name, None)
    return await _summary(session, org.principal, project, plan, form.dry_run)


@project_router.post(
    "/todoist",
    openapi_extra=_upload_body(
        "list_name",
        "The name of the list for the tasks outside a section (the project's name when left out)",
    ),
)
async def import_todoist_into_project_route(
    request: Request, ctx: ProjectEditorContextDep, session: SessionDep
) -> TodoistImportOut:
    """Add the lists of a Todoist export to this project (editors). Errors as for a new
    project."""
    form = await _read_form(request, "list_name")
    name = _checked_name(form.name or ctx.project.name, "list_name")
    plan = read_export(
        form.data, list_name=name, reference=form.reference, importer_name=ctx.user.name
    )
    return await _summary(session, ctx.principal, ctx.project, plan, form.dry_run)
