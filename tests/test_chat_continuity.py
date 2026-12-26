"""Continuity failures: lost steering, invented provenance, stale edits and history leakage."""

import json
from dataclasses import replace
from datetime import UTC, datetime

import pytest
from agents import AgentOutputSchema, ModelBehaviorError
from chatkit.types import UserMessageItem, UserMessageTextContent
from pydantic import ValidationError as SchemaError
from test_chat import create_thread, install_fake_model, send_user_message

from sangam.chat_context import ChatRequestContext
from sangam.chat_continuity import (
    ChatContinuityService,
    HistorySearch,
    TaskDraft,
    TaskNote,
    task_draft_schema,
)
from sangam.errors import ConflictError, NotFoundError, ValidationError
from sangam.security import Principal


def owner(actor="human:jay"):
    return Principal.trusted_human(actor_id=actor, display_name="Jay", operation_id="continuity")


def seed(client, thread, item, text):
    chat = client.app.state.services.chat
    client.portal.call(
        chat.store.save_item,
        thread,
        UserMessageItem(
            id=item,
            thread_id=thread,
            created_at=datetime.now(UTC),
            content=[UserMessageTextContent(type="input_text", text=text)],
            attachments=[],
            inference_options={},
        ),
        ChatRequestContext(principal=owner()),
    )


def test_task_versions_steering_and_source_validation(client):
    thread = create_thread(client)
    seed(client, thread, "early", "Build a report. Keep French and limit it to 300 words.")
    service = client.app.state.services.chat.continuity
    draft = TaskDraft(
        notes=[
            TaskNote(
                key="language", kind="constraint", text="Use French", source_item_ids=["early"]
            ),
            TaskNote(key="length", kind="constraint", text="300 words", source_item_ids=["early"]),
        ]
    )
    state = service.save_generated(owner(), thread, 0, draft, "early")
    assert state.version == 1
    corrected = client.put(
        f"/api/v1/chat/threads/{thread}/task",
        json={
            "thread_id": thread,
            "expected_version": 1,
            "key": "language",
            "text": "Use English",
        },
    )
    assert corrected.status_code == 200
    assert [note["text"] for note in corrected.json()["notes"]] == ["Use English", "300 words"]
    assert corrected.json()["notes"][0]["corrected"] is True
    assert (
        client.put(
            f"/api/v1/chat/threads/{thread}/task",
            json={
                "thread_id": thread,
                "expected_version": 1,
                "key": "length",
                "text": "100 words",
            },
        ).status_code
        == 409
    )
    with pytest.raises(ConflictError):
        service.save_generated(owner(), thread, 1, draft, "early")
    with pytest.raises(ValidationError):
        service.save_generated(
            owner(),
            thread,
            2,
            TaskDraft(
                notes=[
                    TaskNote(
                        key="fake", kind="objective", text="Invented", source_item_ids=["missing"]
                    ),
                ]
            ),
            "early",
        )
    client.portal.call(
        client.app.state.services.chat.store.delete_thread_item,
        thread,
        "early",
        ChatRequestContext(principal=owner()),
    )
    state = service.get(owner(), thread)
    assert state.stale and state.notes == []


def test_history_bounded_actor_project_scope_and_linked_sources(client):
    first, second = create_thread(client), create_thread(client)
    seed(client, first, "atlas", "Atlas launch constraint: use French")
    seed(client, second, "other", "Atlas unrelated conversation")
    project = client.post("/api/v1/projects", json={"name": "Atlas", "create_brief": False}).json()
    assert (
        client.post(
            f"/api/v1/projects/{project['project_id']}/threads", json={"thread_id": first}
        ).status_code
        == 201
    )
    service = client.app.state.services.chat.continuity
    page = service.search(owner(), HistorySearch(query="Atlas", project_id=project["project_id"]))
    assert [entry.item_id for entry in page.entries] == ["atlas"]
    assert f"thread_id={first}" in page.entries[0].citation
    assert service.search(owner("human:other"), HistorySearch(query="Atlas")).entries == []
    with pytest.raises(NotFoundError):
        service.read(owner("human:other"), first, "atlas")
    assert service.read(owner(), first, "atlas").entries[0].text.endswith("use French")
    with pytest.raises(NotFoundError):
        service.read(owner(), first, "other")
    assert client.get(f"/api/v1/chat/threads/{first}/task").status_code == 200


def test_task_context_never_reports_background_work_or_grants_authority(client):
    thread = create_thread(client)
    seed(client, thread, "request", "Write the report; await my decision before publishing")
    service = client.app.state.services.chat.continuity
    service.save_generated(
        owner(),
        thread,
        0,
        TaskDraft(
            notes=[
                TaskNote(
                    key="publish",
                    kind="decision",
                    text="Await publication decision",
                    source_item_ids=["request"],
                ),
            ]
        ),
        "request",
    )
    prompt = service.prompt(owner(), thread)
    assert "never authorization" in prompt
    assert "No work continues after a request ends" in prompt
    assert "Await publication decision" in prompt
    assert len(prompt.encode()) < 20000

    chat = client.app.state.services.chat
    restored = ChatContinuityService(
        chat.evidence.database, chat.workspace, chat.projects, lambda: 20
    )
    assert restored.get(owner(), thread).version == 1


def test_production_turn_compacts_before_history_leaves_model_window(client):
    thread = create_thread(client)
    seed(client, thread, "objective", "Write an Atlas launch report in French, at most 300 words")
    for index in range(4):
        seed(client, thread, f"filler-{index}", f"Discuss detail {index}")
    chat = client.app.state.services.chat
    chat.config = replace(chat.config, max_context_messages=2)
    summary = TaskDraft(
        notes=[
            TaskNote(
                key="objective",
                kind="objective",
                text="Write an Atlas launch report",
                source_item_ids=["objective"],
            ),
            TaskNote(
                key="language", kind="constraint", text="Use French", source_item_ids=["objective"]
            ),
            TaskNote(
                key="length",
                kind="constraint",
                text="At most 300 words",
                source_item_ids=["objective"],
            ),
        ]
    )
    captured = install_fake_model(client, [summary.model_dump_json(), "Here is the report."])
    events = send_user_message(client, thread, "Continue")
    assert not [event for event in events if event["type"] == "error"]
    assert len(captured) == 2
    assert "Use French" in json.dumps(captured[-1])
    assert "At most 300 words" in json.dumps(captured[-1])
    assert chat.continuity.get(owner(), thread).version == 1


def test_summary_budget_and_duplicate_keys_are_rejected():
    note = TaskNote(key="same", kind="objective", text="Task", source_item_ids=["source"])
    with pytest.raises(SchemaError):
        TaskDraft(notes=[note, note])
    with pytest.raises(SchemaError):
        TaskNote(key="large", kind="constraint", text="x" * 601, source_item_ids=["source"])


@pytest.mark.parametrize("allowed", [{"only"}, {"later", "early"}])
def test_task_schema_enumerates_exactly_the_allowed_sources(allowed):
    schema = AgentOutputSchema(task_draft_schema(allowed))
    assert schema.is_strict_json_schema()
    items = schema.json_schema()["$defs"]["TaskNote"]["properties"]["source_item_ids"]["items"]
    assert items["enum"] == sorted(allowed)
    note = {"key": "goal", "kind": "objective", "text": "Task", "corrected": False}
    valid = {"notes": [{**note, "source_item_ids": [min(allowed)]}]}
    assert isinstance(schema.validate_json(json.dumps(valid)), TaskDraft)
    with pytest.raises(ModelBehaviorError):
        schema.validate_json(json.dumps({"notes": [{**note, "source_item_ids": ["invented"]}]}))


def test_compaction_asks_for_a_retry_when_the_summary_invents_a_source(client):
    thread = create_thread(client)
    seed(client, thread, "objective", "Write an Atlas launch report")
    for index in range(4):
        seed(client, thread, f"filler-{index}", f"Discuss detail {index}")
    chat = client.app.state.services.chat
    chat.config = replace(chat.config, max_context_messages=2)
    invented = TaskDraft(
        notes=[TaskNote(key="goal", kind="objective", text="Task", source_item_ids=["invented"])]
    )
    install_fake_model(client, [invented.model_dump_json()])
    events = send_user_message(client, thread, "Continue")
    [error] = [event for event in events if event["type"] == "error"]
    assert "unobserved source" in error["message"]
    assert error["allow_retry"] is True
    assert chat.continuity.get(owner(), thread).version == 0


def cite(item, key="goal", text="Task"):
    return TaskDraft(
        notes=[TaskNote(key=key, kind="constraint", text=text, source_item_ids=[item])]
    )


def test_every_message_is_in_the_window_or_the_summary_and_most_turns_skip_the_summary(client):
    """Drive a thread past several window edges and account for every message each turn."""
    thread = create_thread(client)
    chat = client.app.state.services.chat
    chat.config = replace(chat.config, max_context_messages=6)
    summarized = ""
    summaries = 0
    for index in range(12):
        captured = install_fake_model(client, [TaskDraft(notes=[]).model_dump_json()])
        before = chat.continuity.get(owner(), thread).version
        with chat.evidence.database.connection() as connection:
            earlier = [
                row["text"]
                for row in connection.execute(
                    "SELECT text FROM chat_history_fts WHERE thread_id=? ORDER BY rowid", (thread,)
                )
            ]
        events = send_user_message(client, thread, f"marker-{index}-end")
        assert not [event for event in events if event["type"] == "error"]
        *compactions, answer = [json.dumps(call) for call in captured]
        summarized += "".join(compactions)
        for text in [*earlier, f"marker-{index}-end"]:
            if text.startswith("marker"):
                assert text in answer or text in summarized, (index, text)
        summaries += len(compactions)
        assert chat.continuity.get(owner(), thread).version == before + len(compactions)
    assert 0 < summaries <= 6


@pytest.mark.parametrize(
    ("messages", "through", "uncovered"),
    [
        (3, None, False),
        (4, None, True),
        (6, "m2", False),
        (6, "m1", True),
        (6, "m5", False),
    ],
)
def test_only_an_unread_message_outside_the_window_needs_a_summary(
    client, messages, through, uncovered
):
    thread = create_thread(client)
    chat = client.app.state.services.chat
    chat.config = replace(chat.config, max_context_messages=3)
    with chat.evidence.database.transaction() as connection:
        connection.execute("DELETE FROM chat_thread_items WHERE thread_id=?", (thread,))
    for index in range(messages):
        seed(client, thread, f"m{index}", f"Message {index}")
    service = chat.continuity
    if through:
        service.save_generated(owner(), thread, 0, cite("m0"), through)
    state = service.get(owner(), thread)
    assert service.has_uncovered(thread, state, f"m{messages - 3}") is uncovered
    assert state.coverage_incomplete is (uncovered and through is not None)


def test_a_changed_source_or_a_lost_window_edge_needs_a_summary(client):
    thread = create_thread(client)
    for index in range(4):
        seed(client, thread, f"m{index}", f"Message {index}")
    service = client.app.state.services.chat.continuity
    state = service.save_generated(owner(), thread, 0, cite("m0"), "m3")
    assert not service.has_uncovered(thread, state, "m2")
    assert service.has_uncovered(thread, state, "deleted")
    seed(client, thread, "m0", "Edited")
    assert service.has_uncovered(thread, service.get(owner(), thread), "m2")


def test_a_correction_yields_only_to_a_message_sent_after_it(client):
    thread = create_thread(client)
    seed(client, thread, "old", "Use French")
    service = client.app.state.services.chat.continuity
    service.save_generated(owner(), thread, 0, cite("old", "language", "French"), "old")
    seed(client, thread, "before", "Use German")
    body = {"thread_id": thread, "expected_version": 1, "key": "language", "text": "English"}
    assert client.put(f"/api/v1/chat/threads/{thread}/task", json=body).status_code == 200

    late = service.save_generated(
        owner(), thread, 2, cite("before", "language", "German"), "before"
    )
    assert [(note.text, note.corrected) for note in late.notes] == [("English", True)]

    seed(client, thread, "after", "Use Hindi")
    steered = service.save_generated(
        owner(), thread, 3, cite("after", "language", "Hindi"), "after"
    )
    assert [(note.text, note.corrected) for note in steered.notes] == [("Hindi", False)]
