from __future__ import annotations

import json
from collections.abc import Callable

from fastapi import APIRouter, Header, Request
from starlette.concurrency import run_in_threadpool

from sangam.app_invocations import AppInvocationService
from sangam.errors import ValidationError
from sangam.http_body import read_bounded_body
from sangam.json_strict import parse_finite_json_float, reject_json_constant
from sangam.schemas import AppInvocationRequest, AppInvocationResponse, ErrorResponse
from sangam.security import PublicationAccess

MAX_APP_INVOKE_BODY_BYTES = 16_384

PublicationAccessResolver = Callable[[Request, str | None], PublicationAccess]


def create_apps_router(
    *,
    app_invocations: AppInvocationService,
    resolve_publication_access: PublicationAccessResolver,
    subject_secret: str,
) -> APIRouter:
    router = APIRouter(prefix="/api/v1/apps", tags=["mini-apps"])

    @router.post(
        "/{slug}/invoke",
        response_model=AppInvocationResponse,
        responses={
            429: {
                "description": "Mini-app rate limit exceeded",
                "model": ErrorResponse,
                "headers": {
                    "Retry-After": {
                        "schema": {"type": "integer", "minimum": 1},
                        "description": "Seconds before retrying the invocation",
                    }
                },
            }
        },
        openapi_extra={
            "requestBody": {
                "required": True,
                "content": {
                    "application/json": {
                        "schema": AppInvocationRequest.model_json_schema(),
                    }
                },
            }
        },
    )
    async def invoke_app(
        slug: str,
        request: Request,
        invoke_header: str = Header(alias="X-Sangam-App-Invoke"),
        authorization_header: str | None = Header(default=None, alias="Authorization"),
    ) -> AppInvocationResponse:
        if invoke_header != "1":
            raise ValidationError("Mini-app invocation requires the X-Sangam-App-Invoke header")
        content_type = request.headers.get("content-type", "")
        media_type = content_type.split(";", 1)[0].strip().casefold()
        if media_type != "application/json":
            raise ValidationError("Mini-app invocation requires a JSON body")
        raw = await read_bounded_body(
            request,
            max_bytes=MAX_APP_INVOKE_BODY_BYTES,
            noun="Mini-app request",
        )
        try:
            parsed = json.loads(
                raw,
                parse_constant=reject_json_constant,
                parse_float=parse_finite_json_float,
            )
        except (ValueError, UnicodeDecodeError) as error:
            raise ValidationError("Mini-app invocation body is not valid JSON") from error
        try:
            body = AppInvocationRequest.model_validate(parsed)
        except ValueError as error:
            raise ValidationError("Mini-app invocation body is invalid") from error
        access = resolve_publication_access(request, authorization_header)
        return await run_in_threadpool(
            app_invocations.invoke,
            slug=slug,
            input_data=body.input_data,
            raw_unlisted_token=access.unlisted_token,
            administrator=access.administrator,
            actor_id=access.actor_id,
            client_host=request.client.host if request.client else "unknown",
            subject_secret=subject_secret,
        )

    return router
