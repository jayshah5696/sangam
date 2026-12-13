from __future__ import annotations

import os
from functools import lru_cache
from pathlib import Path
from threading import Lock
from typing import TYPE_CHECKING

from pydantic import BaseModel, ConfigDict, Field, JsonValue

if TYPE_CHECKING:
    from baml_bridge import BamlRuntime


class BamlAssignmentResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    review: JsonValue
    input_tokens: int = Field(ge=0)
    output_tokens: int = Field(ge=0)


_runtime_lock = Lock()


def _runtime() -> BamlRuntime:
    with _runtime_lock:
        return _initialize_runtime()


@lru_cache(maxsize=1)
def _initialize_runtime() -> BamlRuntime:
    os.environ["BAML_TELEMETRY"] = "off"
    from baml_bridge import BamlRuntime  # noqa: PLC0415

    root = Path(__file__).parent / "assignment_baml"
    files = {
        path.relative_to(root).as_posix(): path.read_text(encoding="utf-8")
        for path in (root / "baml_src").rglob("*.baml")
    }
    if not files:
        raise RuntimeError("Native assignment review is enabled without packaged BAML source")
    return BamlRuntime.initialize_runtime(root_path=str(root), files=files)


async def review_assignment(
    *,
    request_json: str,
    source_locators_json: str,
    instructions: str,
    protocol: str,
    model: str,
    base_url: str,
    api_key: str,
    timeout_seconds: float,
    max_output_tokens: int,
    headers: dict[str, str],
) -> BamlAssignmentResponse:
    runtime = _runtime()
    from baml_bridge import call_function  # noqa: PLC0415

    result = await call_function(
        runtime,
        "user.review_assignment",
        {
            "request_json": request_json,
            "source_locators_json": source_locators_json,
            "instructions": instructions,
            "protocol": protocol,
            "model": model,
            "base_url": base_url,
            "api_key": api_key,
            "timeout_seconds": timeout_seconds,
            "max_output_tokens": max_output_tokens,
            "headers": headers,
        },
    )  # type: ignore[no-untyped-call]
    value = result.result()
    if not isinstance(value, str):
        raise ValueError("Native assignment review returned an invalid response")
    return BamlAssignmentResponse.model_validate_json(value)
