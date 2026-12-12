"""Shared environment, HTTP, and evidence helpers for the live verification scripts."""

from __future__ import annotations

import json
import os
import uuid
from pathlib import Path
from typing import Any

import httpx

API_PREFIX = "/api/v1"


def api_url() -> str:
    """Return the origin of the isolated instance under verification."""
    return os.environ["SANGAM_API_URL"]


def api_base() -> str:
    """Return the versioned API base URL of the isolated instance."""
    return api_url() + API_PREFIX


def database_path() -> Path:
    """Return the SQLite database path of the isolated instance."""
    return Path(os.environ["SANGAM_DATABASE_PATH"])


def artifacts_dir() -> Path:
    """Return the directory that collects this run's evidence files."""
    return Path(os.environ["SANGAM_ARTIFACTS_DIR"])


def idempotency_key(prefix: str = "") -> str:
    """Return a fresh unique Idempotency-Key value, optionally prefixed."""
    return f"{prefix}{uuid.uuid4().hex}"


def idempotency_headers(prefix: str = "", **extra: str) -> dict[str, str]:
    """Return mutation headers carrying a fresh Idempotency-Key."""
    return {"Idempotency-Key": idempotency_key(prefix), **extra}


def api_client(timeout: float = 30, base_url: str | None = None) -> httpx.Client:
    """Return an HTTP client rooted at the versioned API of the isolated instance."""
    return httpx.Client(base_url=base_url or api_base(), timeout=timeout)


def expect_status(
    response: httpx.Response, expected: int | tuple[int, ...] = 200
) -> httpx.Response:
    """Return the response, failing with its request and body unless the status matches."""
    allowed = (expected,) if isinstance(expected, int) else expected
    assert response.status_code in allowed, (
        response.request.method,
        response.request.url.path,
        response.status_code,
        response.text,
    )
    return response


def call(
    client: httpx.Client,
    method: str,
    path: str,
    body: Any = None,
    *,
    key: str | None = None,
    token: str | None = None,
    expected: int | tuple[int, ...] = 200,
    headers: dict[str, str] | None = None,
) -> httpx.Response:
    """Send an idempotent JSON request and assert the expected status."""
    request_headers = {"Idempotency-Key": key or idempotency_key(), **(headers or {})}
    if token:
        request_headers["Authorization"] = f"Bearer {token}"
    return expect_status(client.request(method, path, json=body, headers=request_headers), expected)


def write_evidence(name: str, payload: Any, *, newline: bool = True) -> Path:
    """Write a JSON evidence file into the run's artifacts directory and return its path."""
    path = artifacts_dir() / name
    path.write_text(json.dumps(payload, indent=2) + ("\n" if newline else ""), encoding="utf-8")
    return path
