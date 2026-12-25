"""Compress and cache HTTP responses that browsers download repeatedly."""

from __future__ import annotations

import os
import zlib

from starlette.datastructures import Headers, MutableHeaders
from starlette.responses import Response
from starlette.staticfiles import StaticFiles
from starlette.types import ASGIApp, Message, Receive, Scope, Send

_GZIP_WINDOW_BITS = 31
_MINIMUM_SIZE = 1024
_ASSET_TYPES = ("text/", "application/javascript", "application/json", "image/svg+xml")


def _is_compressible(path: str, status: int, headers: Headers) -> bool:
    """Accept built assets and API JSON of known size.

    An API ``ETag`` is a strong validator that clients send back in ``If-Match``,
    so those bodies keep their exact bytes. PDF ranges and streams never qualify.
    """
    if status != 200 or "content-encoding" in headers:
        return False
    if int(headers.get("content-length", "0")) < _MINIMUM_SIZE:
        return False
    content_type = headers.get("content-type", "")
    if path.startswith("/assets/"):
        return content_type.startswith(_ASSET_TYPES)
    return (
        path.startswith("/api/")
        and content_type.startswith("application/json")
        and "etag" not in headers
    )


class CompressionMiddleware:
    """Gzip eligible responses for clients that accept it."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http" or scope["method"] == "HEAD":
            await self.app(scope, receive, send)
            return
        accepts_gzip = "gzip" in Headers(scope=scope).get("accept-encoding", "")
        compressor = None

        async def send_compressed(message: Message) -> None:
            nonlocal compressor
            if message["type"] == "http.response.start":
                headers = MutableHeaders(raw=message["headers"])
                if _is_compressible(scope["path"], message["status"], headers):
                    headers.add_vary_header("Accept-Encoding")
                    if accepts_gzip:
                        compressor = zlib.compressobj(5, zlib.DEFLATED, _GZIP_WINDOW_BITS)
                        headers["Content-Encoding"] = "gzip"
                        del headers["Content-Length"]
                        if "etag" in headers:
                            headers["ETag"] = f"W/{headers['etag']}"
            elif message["type"] == "http.response.body" and compressor is not None:
                body = compressor.compress(message.get("body", b""))
                if not message.get("more_body", False):
                    body += compressor.flush()
                message = {**message, "body": body}
            await send(message)

        await self.app(scope, receive, send_compressed)


class ImmutableAssets(StaticFiles):
    """Serve build output whose file names contain a content hash."""

    def file_response(
        self,
        full_path: str | os.PathLike[str],
        stat_result: os.stat_result,
        scope: Scope,
        status_code: int = 200,
    ) -> Response:
        response = super().file_response(full_path, stat_result, scope, status_code)
        response.headers["Cache-Control"] = "public, max-age=31536000, immutable"
        return response
