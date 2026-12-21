"""Dates in chat follow the browser's timezone, pinned to the turn that sent it."""

from __future__ import annotations

import json
from datetime import UTC, datetime
from typing import Any

import pytest
from fastapi.testclient import TestClient
from test_chat import chatkit_request
from test_chat_capability_lifecycle import set_chat_autonomy
from test_chat_end_to_end import (
    CREATE_ATLAS,
    events_of,
    resume_with,
    review_request,
    script_model,
)

from sangam.chat_models import Call, Say


def freeze(client: TestClient, moment: datetime) -> None:
    client.app.state.services.chat.clock = lambda: moment


def turn_context(client: TestClient, timezone: str | None) -> str:
    response = client.post(
        "/api/v1/chat/contexts",
        json={"entry_point": "workspace", "selected_text": "", "timezone": timezone},
    )
    assert response.status_code == 201, response.text
    return response.json()["context_id"]


def ask(client: TestClient, context_id: str | None) -> tuple[str, list[dict[str, Any]]]:
    headers = {"X-Sangam-Context-ID": context_id} if context_id else {}
    response = chatkit_request(
        client,
        {
            "type": "threads.create",
            "params": {
                "input": {
                    "content": [{"type": "input_text", "text": "What is due today?"}],
                    "attachments": [],
                    "inference_options": {"model": "openai/gpt-5.4-nano"},
                }
            },
        },
        **headers,
    )
    assert response.status_code == 200
    events = events_of(response.text)
    thread_id = next(event["thread"]["id"] for event in events if event["type"] == "thread.created")
    return thread_id, events


def developer_text(model_input: list[Any]) -> str:
    return model_input[0]["content"][0]["text"]


@pytest.mark.parametrize(
    ("timezone", "moment", "expected"),
    [
        (
            "Asia/Tokyo",
            datetime(2026, 3, 10, 23, 30, tzinfo=UTC),
            "Wednesday 2026-03-11 08:30 (Asia/Tokyo, UTC+09:00)",
        ),
        (
            "America/Los_Angeles",
            datetime(2026, 3, 11, 2, 0, tzinfo=UTC),
            "Tuesday 2026-03-10 19:00 (America/Los_Angeles, UTC-07:00)",
        ),
    ],
)
def test_the_local_date_is_given_across_midnight_without_web_research(
    client: TestClient, timezone: str, moment: datetime, expected: str
) -> None:
    freeze(client, moment)
    seen = script_model(client, [Say("Nothing.")])

    ask(client, turn_context(client, timezone))

    assert expected in developer_text(seen[0])
    assert "timezone is not known" not in developer_text(seen[0])


@pytest.mark.parametrize(
    "timezone", [None, "", "Mars/Olympus_Mons", "../../etc/passwd", "America", "a\x00b"]
)
def test_an_unusable_timezone_falls_back_to_utc(client: TestClient, timezone: str | None) -> None:
    freeze(client, datetime(2026, 3, 10, 23, 30, tzinfo=UTC))
    seen = script_model(client, [Say("Nothing.")])

    ask(client, turn_context(client, timezone))

    text = developer_text(seen[0])
    assert "Tuesday 2026-03-10 23:30 UTC" in text
    assert "The user's timezone is not known" in text


def test_a_retry_keeps_the_timezone_of_the_original_turn(client: TestClient) -> None:
    freeze(client, datetime(2026, 3, 10, 23, 30, tzinfo=UTC))
    seen = script_model(client, [Say("First."), Say("Again.")])
    thread_id, events = ask(client, turn_context(client, "Asia/Tokyo"))
    user_item = next(
        event["item"]
        for event in events
        if event["type"] == "thread.item.done" and event["item"]["type"] == "user_message"
    )
    turn_context(client, "Europe/Paris")

    response = chatkit_request(
        client,
        {
            "type": "threads.retry_after_item",
            "params": {"thread_id": thread_id, "item_id": user_item["id"]},
        },
    )

    assert response.status_code == 200
    assert "(Asia/Tokyo, UTC+09:00)" in developer_text(seen[1])


def test_an_approval_continuation_keeps_the_timezone_of_its_turn(client: TestClient) -> None:
    set_chat_autonomy(client, "review")
    freeze(client, datetime(2026, 3, 10, 23, 30, tzinfo=UTC))
    seen = script_model(client, [Call("update_project", CREATE_ATLAS), Say("Atlas is ready.")])
    thread_id, first = ask(client, turn_context(client, "Asia/Tokyo"))
    review = review_request(first)
    decision = client.post(
        f"/api/v1/chat/effects/{review['effect_id']}/decision",
        json={"verdict": "approve", "argument_digest": review["argument_digest"]},
    )

    resume_with(client, thread_id, decision.json()["client_result"])

    assert "(Asia/Tokyo, UTC+09:00)" in developer_text(seen[1])
    assert "Asia/Tokyo" not in json.dumps(seen[1][1:])
