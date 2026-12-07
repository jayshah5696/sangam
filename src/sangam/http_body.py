from __future__ import annotations

from starlette.requests import Request

from sangam.errors import ValidationError


async def read_bounded_body(request: Request, *, max_bytes: int, noun: str) -> bytes:
    declared = request.headers.get("content-length")
    if declared is not None:
        try:
            declared_length = int(declared)
        except ValueError as error:
            raise ValidationError(f"{noun} Content-Length is invalid") from error
        if declared_length < 0 or declared_length > max_bytes:
            raise ValidationError(
                f"{noun} exceeds the configured size limit",
                details={"max_bytes": max_bytes},
            )
    content = bytearray()
    async for chunk in request.stream():
        content.extend(chunk)
        if len(content) > max_bytes:
            raise ValidationError(
                f"{noun} exceeds the configured size limit",
                details={"max_bytes": max_bytes},
            )
    return bytes(content)
