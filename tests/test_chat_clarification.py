"""A structured clarification question: it ends the run, stays in history, and grants nothing."""

from __future__ import annotations

import json
from typing import Any

from conftest import issue_agent_token
from fastapi.testclient import TestClient
from test_chat import chatkit_request, create_thread_with_model, send_user_message
from test_chat_capability_lifecycle import set_chat_autonomy
from test_chat_end_to_end import (
    CREATE_ATLAS,
    assistant_text,
    events_of,
    review_request,
    script_model,
)
from test_chat_parity import human

from sangam.chat_models import Call, Say

QUESTION = "Which note should I update?"
CHOICES = ["Launch plan", "Launch retro"]
ASK = Call("ask_user", {"question": QUESTION, "choices": CHOICES})


def done_items(events: list[dict[str, Any]], kind: str) -> list[dict[str, Any]]:
    return [
        event["item"]
        for event in events
        if event["type"] == "thread.item.done" and event["item"]["type"] == kind
    ]


def choice_rows(widget_item: dict[str, Any]) -> list[tuple[str, dict[str, Any]]]:
    """Each row's visible text and the action it sends."""
    rows = []
    for row in widget_item["widget"]["children"]:
        [box] = row["children"]
        [text] = box["children"]
        rows.append((text["value"], row["onClickAction"]))
    return rows


def stored_items(client: TestClient, thread_id: str) -> list[dict[str, Any]]:
    response = chatkit_request(
        client, {"type": "threads.get_by_id", "params": {"thread_id": thread_id}}
    )
    assert response.status_code == 200
    return response.json()["items"]["data"]


def test_a_question_ends_the_run_and_survives_a_reload(client: TestClient) -> None:
    seen = script_model(client, [ASK, Say("must not run")])

    thread_id, events = create_thread_with_model(client, "Update the launch note")

    assert len(seen) == 1
    assert "error" not in {event["type"] for event in events}
    assert assistant_text(events) == QUESTION
    [widget] = done_items(events, "widget")
    assert choice_rows(widget) == [
        (
            choice,
            {
                "type": "sangam.answer",
                "payload": {"text": choice},
                "handler": "client",
                "loadingBehavior": "none",
                "streaming": True,
            },
        )
        for choice in CHOICES
    ]
    reloaded = stored_items(client, thread_id)
    assert [item["type"] for item in reloaded][-2:] == ["assistant_message", "widget"]
    assert reloaded[-2]["content"][0]["text"] == QUESTION
    assert reloaded[-1]["widget"] == widget["widget"]


def test_the_next_turn_sees_the_question_the_choices_and_the_answer(client: TestClient) -> None:
    seen = script_model(client, [ASK, Say("Updating the retro.")])
    thread_id, _ = create_thread_with_model(client, "Update the launch note")

    events = send_user_message(client, thread_id, "Launch retro")

    assert assistant_text(events) == "Updating the retro."
    replayed = [item for item in seen[1] if item.get("role") == "assistant"]
    for item in replayed:
        assert [part["type"] for part in item["content"]] == ["input_text"]
    assert replayed[0]["content"][0]["text"] == QUESTION
    assert replayed[1]["content"][0]["text"] == (
        "Choices offered to the user:\n- Launch plan\n- Launch retro"
    )
    assert seen[1][-1]["content"][-1]["text"] == "Launch retro"
    assert "sangam.answer" not in json.dumps(seen[1])


def test_the_question_is_evidence_for_compaction_and_history(client: TestClient) -> None:
    script_model(client, [ASK])
    thread_id, events = create_thread_with_model(client, "Update the launch note")
    [question] = done_items(events, "assistant_message")
    continuity = client.app.state.services.chat.continuity

    sources, _ = continuity.pending_sources(human(), thread_id, continuity.get(human(), thread_id))

    assert [entry.text for entry in sources] == ["Update the launch note", QUESTION]
    assert continuity.read(human(), thread_id, question["id"]).entries[0].role == "assistant"


def test_a_question_without_choices_is_a_plain_message(client: TestClient) -> None:
    seen = script_model(
        client, [Call("ask_user", {"question": QUESTION, "choices": []}), Say("must not run")]
    )

    _, events = create_thread_with_model(client, "Update the launch note")

    assert len(seen) == 1
    assert assistant_text(events) == QUESTION
    assert not done_items(events, "widget")


def test_invalid_choices_are_returned_to_the_model_and_nothing_is_shown(
    client: TestClient,
) -> None:
    for choices in (["a", "b", "c", "d", "e", "f"], ["same", "same"], [" "], ["x" * 81]):
        seen = script_model(
            client,
            [Call("ask_user", {"question": QUESTION, "choices": choices}), Say("Retrying.")],
        )

        _, events = create_thread_with_model(client, "Update the launch note")

        assert len(seen) == 2, choices
        assert assistant_text(events) == "Retrying.", choices
        assert not done_items(events, "widget"), choices
        [output] = [item for item in seen[1] if item.get("type") == "function_call_output"]
        assert json.loads(output["output"])["ok"] is False


def test_an_answer_never_approves_a_pending_effect(client: TestClient) -> None:
    set_chat_autonomy(client, "review")
    script_model(
        client,
        [
            Call("ask_user", {"question": "Create Atlas?", "choices": ["Yes", "No"]}),
            Call("update_project", CREATE_ATLAS),
            Say("It is still waiting for your review."),
        ],
    )
    thread_id, first = create_thread_with_model(client, "Set up a project")
    assert assistant_text(first) == "Create Atlas?"
    pending = review_request(send_user_message(client, thread_id, "Yes"))

    late_click = send_user_message(client, thread_id, "Yes")

    assert "error" not in {event["type"] for event in late_click}
    assert assistant_text(late_click) == "It is still waiting for your review."
    effect = client.get(f"/api/v1/chat/effects/{pending['effect_id']}").json()
    assert effect["status"] == "pending_approval"
    assert client.get("/api/v1/projects").json() == []


def test_document_chat_and_read_only_tokens_can_ask(client: TestClient) -> None:
    token = issue_agent_token(client, actor_id="agent:reader", capabilities=("read", "inference"))
    seen = script_model(client, [ASK])

    response = chatkit_request(
        client,
        {
            "type": "threads.create",
            "params": {
                "input": {
                    "content": [{"type": "input_text", "text": "Which one?"}],
                    "attachments": [],
                    "inference_options": {"model": "openai/gpt-5.4-nano"},
                }
            },
        },
        Authorization=f"Bearer {token}",
    )

    assert len(seen) == 1
    assert assistant_text(events_of(response.text)) == QUESTION
    registry = client.app.state.services.chat.capabilities
    assert registry.get("ask_user").allowed_entry_points == ("workspace", "document")
