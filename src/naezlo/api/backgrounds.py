"""Background images: uploaded to an organization, read by its members.

`POST /api/orgs/{org_id}/backgrounds` takes one PNG, JPEG or WebP image of at most 5 MB
(multipart, field `file`) and answers its id, which a project, a list or a person's own choice
then names as `{"kind": "image", "image_id": ...}`. `GET /api/backgrounds/{image_id}` serves it
to the members of its organization. An image never changes, so browsers may keep it for a year.
"""

import uuid
from collections.abc import AsyncGenerator, AsyncIterator

from fastapi import APIRouter, Request, Response
from pydantic import BaseModel
from starlette.datastructures import UploadFile
from starlette.formparsers import MultiPartException, MultiPartParser

from naezlo.api.deps import OrgContextDep
from naezlo.auth import CurrentUser
from naezlo.db import SessionDep
from naezlo.errors import AppError, NotFoundError
from naezlo.services.backgrounds import (
    MAX_IMAGE_BYTES,
    Background,
    readable_image,
    store_image,
)

org_router = APIRouter(prefix="/orgs/{org_id}/backgrounds", tags=["backgrounds"])
router = APIRouter(prefix="/backgrounds/{image_id}", tags=["backgrounds"])

# Room for the multipart boundaries and headers around the image.
_MAX_BODY_BYTES = MAX_IMAGE_BYTES + 64 * 1024

_TOO_LARGE = AppError(413, "image_too_large", "The image is larger than 5 MB")

_UPLOAD_BODY = {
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
                            "description": "A PNG, JPEG or WebP image of at most 5 MB",
                        }
                    },
                }
            }
        },
    }
}


class MyBackgroundIn(BaseModel):
    """The caller's own background for a page (`PUT .../my-background` of a project or a
    list); null: no background for them."""

    background: Background | None


class BackgroundImageOut(BaseModel):
    id: uuid.UUID
    content_type: str
    size: int


async def _capped(stream: AsyncIterator[bytes]) -> AsyncGenerator[bytes]:
    """The request body, cut off with a 413 once it is larger than any accepted upload: the
    limit holds also without a Content-Length (a chunked body)."""
    received = 0
    async for chunk in stream:
        received += len(chunk)
        if received > _MAX_BODY_BYTES:
            raise _TOO_LARGE
        yield chunk


async def _uploaded_bytes(request: Request) -> bytes:
    """The bytes of the form's `file`; 422 `no_image` without one."""
    if not request.headers.get("content-type", "").startswith("multipart/form-data"):
        raise AppError(422, "no_image", "Send the image as multipart/form-data, in the field file")
    length = request.headers.get("content-length", "")
    if length.isdigit() and int(length) > _MAX_BODY_BYTES:
        raise _TOO_LARGE
    parser = MultiPartParser(request.headers, _capped(request.stream()), max_files=1, max_fields=4)
    try:
        form = await parser.parse()
    except MultiPartException as error:
        raise AppError(422, "no_image", f"The upload could not be read: {error.message}") from None
    try:
        upload = form.get("file")
        if not isinstance(upload, UploadFile):
            raise AppError(422, "no_image", "Send the image in the field file")
        return await upload.read(MAX_IMAGE_BYTES + 1)
    finally:
        await form.close()


@org_router.post("", status_code=201, openapi_extra=_UPLOAD_BODY)
async def upload_background_route(
    request: Request, org: OrgContextDep, session: SessionDep
) -> BackgroundImageOut:
    """Upload an image for a background: PNG, JPEG or WebP (told by its content, not its name),
    at most 5 MB (413 `image_too_large`; 415 `unsupported_image` for anything else). Any member
    may upload; the image then belongs to the organization."""
    image = await store_image(session, org.principal, await _uploaded_bytes(request))
    return BackgroundImageOut(id=image.id, content_type=image.content_type, size=image.size)


@router.get(
    "",
    response_class=Response,
    responses={200: {"content": {"image/*": {}}, "description": "The image"}},
)
async def read_background_route(
    image_id: uuid.UUID, user: CurrentUser, session: SessionDep
) -> Response:
    """The image, for members of its organization (404 for anyone else)."""
    image = await readable_image(session, user.id, image_id)
    if image is None:
        raise NotFoundError("Image not found")
    return Response(
        content=image.data,
        media_type=image.content_type,
        headers={
            # Ids are never reused and an image never changes; only this person's browser keeps it.
            "Cache-Control": "private, max-age=31536000, immutable",
            "ETag": f'"{image.sha256}"',
            "X-Content-Type-Options": "nosniff",
            "Content-Security-Policy": "default-src 'none'; sandbox",
        },
    )
