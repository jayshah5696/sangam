from __future__ import annotations

import hmac
import json
import threading
import time
from typing import Any
from urllib.parse import urlsplit

import httpx

from sangam.app_manifests import (
    AppManifest,
    build_decision_state,
    normalize_decision_answers,
    parse_manifest,
    response_model,
    validate_invocation_input,
)
from sangam.db import utc_now
from sangam.errors import IntegrationError, RateLimitError, ServiceUnavailableError, ValidationError
from sangam.publication import PublicationService
from sangam.schemas import AppInvocationResponse

MAX_PROVIDER_RESPONSE_BYTES = 128_000
MAX_CONCURRENT_INVOCATIONS = 4


def openrouter_decisions_url(base_url: str) -> str:
    parsed = urlsplit(base_url)
    if parsed.scheme not in {"http", "https"} or not parsed.netloc:
        raise ValidationError("OpenRouter base URL must be an absolute HTTP or HTTPS URL")
    path = parsed.path.rstrip("/")
    suffix = "/api/v1"
    if path.endswith(suffix):
        path = path[: -len(suffix)]
    return f"{parsed.scheme}://{parsed.netloc}{path}/api/alpha/decisions"


def app_subject_key(
    *,
    actor_id: str | None,
    access_policy: str,
    unlisted_token: str | None,
    client_host: str,
    subject_secret: str,
) -> str:
    if actor_id:
        return "actor:" + actor_id
    secret = subject_secret.encode()
    if access_policy == "unlisted" and unlisted_token:
        subject = f"app-subject:v1:unlisted:{unlisted_token}|{client_host}".encode()
        return "unlisted:" + hmac.digest(secret, subject, "sha256").hex()
    subject = f"app-subject:v1:public:{client_host}".encode()
    return "public:" + hmac.digest(secret, subject, "sha256").hex()


class AppInvocationService:
    """Invokes pinned structured-decision mini-apps with server-held credentials."""

    def __init__(
        self,
        *,
        publications: PublicationService,
        api_key: str | None,
        openrouter_base_url: str,
        http_referer: str | None,
        app_title: str,
        timeout_seconds: float,
        allowed_models: tuple[str, ...],
    ) -> None:
        self.publications = publications
        self.api_key = api_key
        self.decisions_url = openrouter_decisions_url(openrouter_base_url)
        self.http_referer = http_referer
        self.app_title = app_title
        self.timeout_seconds = timeout_seconds
        self.allowed_models = allowed_models
        self.provider_slots = threading.BoundedSemaphore(MAX_CONCURRENT_INVOCATIONS)

    def invoke(
        self,
        *,
        slug: str,
        input_data: dict[str, str | int | float | bool],
        raw_unlisted_token: str | None,
        administrator: bool,
        actor_id: str | None,
        client_host: str,
        subject_secret: str,
    ) -> AppInvocationResponse:
        target = self.publications.app_invocation_target(
            slug=slug,
            raw_unlisted_token=raw_unlisted_token,
            administrator=administrator,
        )
        if not self.publications.html_javascript.get().enabled:
            raise ServiceUnavailableError("HTML JavaScript is disabled by workspace policy")
        if not self.api_key:
            raise ServiceUnavailableError("OpenRouter inference is not configured for mini-apps")
        subject_key = app_subject_key(
            actor_id=actor_id,
            access_policy=target.access_policy,
            unlisted_token=raw_unlisted_token,
            client_host=client_host,
            subject_secret=subject_secret,
        )
        manifest = parse_manifest(target.manifest_content, allowed_models=self.allowed_models)
        validated_input = validate_invocation_input(manifest, input_data)
        if not self.provider_slots.acquire(blocking=False):
            raise ServiceUnavailableError("Mini-app inference capacity is exhausted")
        try:
            self._consume_rate_budget(
                publication_id=target.publication_id,
                subject_key=subject_key,
                manifest=manifest,
            )
            provider_response = self._call_decisions(manifest, validated_input)
        finally:
            self.provider_slots.release()
        answers = normalize_decision_answers(manifest, provider_response)
        return AppInvocationResponse(
            kind="openrouter_decisions",
            model=response_model(manifest, provider_response),
            answers=answers,
        )

    def _consume_rate_budget(
        self,
        *,
        publication_id: str,
        subject_key: str,
        manifest: AppManifest,
    ) -> None:
        now = int(time.time())
        minute_start = now - (now % 60)
        day_start = now - (now % 86_400)
        windows = [
            (subject_key, "minute", minute_start, manifest.limits.subject_per_minute),
            (subject_key, "day", day_start, manifest.limits.subject_per_day),
            ("publication", "publication_day", day_start, manifest.limits.publication_per_day),
        ]
        with self.publications.database.transaction() as connection:
            for scope_key, kind, start, limit in windows:
                row = connection.execute(
                    """
                    SELECT count FROM app_invocation_windows
                    WHERE publication_id = ? AND scope_key = ? AND window_kind = ?
                        AND window_start = ?
                    """,
                    (publication_id, scope_key, kind, start),
                ).fetchone()
                count = int(row["count"]) if row else 0
                if count >= limit:
                    retry_after = (start + (60 if kind == "minute" else 86_400)) - now
                    raise RateLimitError(
                        "Mini-app rate limit exceeded",
                        details={"retry_after_seconds": max(1, retry_after)},
                    )
            timestamp = utc_now()
            for scope_key, kind, start, _limit in windows:
                connection.execute(
                    """
                    INSERT INTO app_invocation_windows(
                        publication_id, scope_key, window_kind, window_start, count, updated_at
                    ) VALUES (?, ?, ?, ?, 1, ?)
                    ON CONFLICT(publication_id, scope_key, window_kind, window_start)
                    DO UPDATE SET count = count + 1, updated_at = excluded.updated_at
                    """,
                    (publication_id, scope_key, kind, start, timestamp),
                )
            connection.execute(
                "DELETE FROM app_invocation_windows WHERE window_start < ?",
                (day_start - 172_800,),
            )

    def _call_decisions(
        self,
        manifest: AppManifest,
        validated_input: dict[str, object],
    ) -> dict[str, Any]:
        payload = {
            "model": manifest.model,
            "state": build_decision_state(manifest, validated_input),
            "questions": {
                name: question.model_dump() for name, question in manifest.questions.items()
            },
        }
        headers = {
            "Authorization": f"Bearer {self.api_key}",
            "Content-Type": "application/json",
            "X-Title": self.app_title,
        }
        if self.http_referer:
            headers["HTTP-Referer"] = self.http_referer
        try:
            with httpx.stream(
                "POST",
                self.decisions_url,
                headers=headers,
                json=payload,
                timeout=self.timeout_seconds,
                follow_redirects=False,
            ) as response:
                if response.status_code != 200:
                    raise IntegrationError(
                        "The OpenRouter decisions API returned an error",
                        details={"status_code": response.status_code},
                    )
                body = bytearray()
                for chunk in response.iter_bytes():
                    body.extend(chunk)
                    if len(body) > MAX_PROVIDER_RESPONSE_BYTES:
                        raise IntegrationError("The OpenRouter decisions API response is too large")
        except httpx.HTTPError as error:
            raise IntegrationError("The OpenRouter decisions API could not be reached") from error
        try:
            result: object = json.loads(bytes(body))
        except ValueError as error:
            raise IntegrationError("The OpenRouter decisions API returned invalid JSON") from error
        if not isinstance(result, dict):
            raise IntegrationError("The OpenRouter decisions API returned a non-object response")
        return result
