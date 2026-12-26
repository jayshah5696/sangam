"""State machines behind chat effects, proposals, runs, tasks, requests and assignments.

Each test names one illegal or lost transition: a settled record that moves again, two
writers that both win, or a cancelled or crashed owner that leaves a record unfinished.
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import threading
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from types import SimpleNamespace
from typing import Any
from uuid import uuid4

import pytest
from chatkit.types import ErrorEvent
from conftest import run_in_app
from fastapi.testclient import TestClient
from test_chat import create_thread
from test_chat_capability_lifecycle import (
    prepare_effect,
    prepare_proposal,
    prepare_run,
    set_chat_autonomy,
)
from test_chat_continuity import owner, seed

from sangam.application import build_application_services
from sangam.assignments import (
    CONTROL_TRANSITIONS,
    Assignment,
    AssignmentService,
    CreateAssignment,
    ReviewResult,
)
from sangam.assistant_requests import AssistantRequests
from sangam.chat_continuity import MAX_TASK_NOTES, TaskCorrection, TaskDraft, TaskNote
from sangam.chat_effects import EFFECT_TRANSITIONS, transition_effects
from sangam.chat_runtime import BoundedChatAdmission, settle
from sangam.chat_store import BoundedThreadRunner
from sangam.config import Settings
from sangam.errors import (
    ConflictError,
    IntegrationError,
    ServiceUnavailableError,
    ValidationError,
)
from sangam.mcp_models import CancelAssistant, GetAssistant, SubmitAssistant
from sangam.schemas import AddProjectDocument, CreateProject
from sangam.security import Principal

NOTE = {"title": "Note", "content": "# Note", "content_type": "text/markdown"}
PAST = "2000-01-01T00:00:00.000000+00:00"


def new_effect(client: TestClient, call: str = "call_state"):
    return prepare_effect(
        client, capability_id="create_document", arguments=NOTE, tool_call_id=call
    )


def force(prepared, **columns: object) -> None:
    """Put the effect row in a state that a crash or another caller could leave."""
    assignments = ", ".join(f"{column} = ?" for column in columns)
    with prepared.chat.effects.database.transaction() as connection:
        connection.execute(
            f"UPDATE chat_effects SET {assignments} WHERE effect_id = ?",
            (*columns.values(), prepared.effect.effect_id),
        )


def stored_status(prepared) -> str:
    with prepared.chat.effects.database.connection() as connection:
        return connection.execute(
            "SELECT status FROM chat_effects WHERE effect_id = ?", (prepared.effect.effect_id,)
        ).fetchone()[0]


def decide(prepared, verdict: str = "approve"):
    return prepared.chat.effects.decide(
        prepared.principal,
        effect_id=prepared.effect.effect_id,
        verdict=verdict,
        argument_digest=prepared.effect.argument_digest,
        reason=None,
    )


def decisions(prepared) -> list[tuple[str, str]]:
    with prepared.chat.effects.database.connection() as connection:
        rows = connection.execute(
            "SELECT decided_by, verdict FROM chat_effect_decisions WHERE effect_id = ? "
            "ORDER BY decided_at",
            (prepared.effect.effect_id,),
        ).fetchall()
    return [(row["decided_by"], row["verdict"]) for row in rows]


def wrap_execution(prepared, execute: Callable[..., Any]) -> None:
    durable = prepared.chat.effects.durable
    durable["create_document"] = replace(durable["create_document"], execute=execute)


def test_an_effect_moves_only_along_its_transition_table(client: TestClient) -> None:
    prepared = new_effect(client)
    for source, targets in EFFECT_TRANSITIONS.items():
        for target in EFFECT_TRANSITIONS:
            force(prepared, status=source)
            with prepared.chat.effects.database.transaction() as connection:
                moved = transition_effects(
                    connection, target, where="effect_id = ?", params=(prepared.effect.effect_id,)
                )
            assert moved == int(target in targets), (source, target)
            assert stored_status(prepared) == (target if target in targets else source)


@pytest.mark.parametrize("verdict", ["approve", "deny"])
@pytest.mark.parametrize("status", ["denied", "expired", "cancelled"])
def test_a_settled_effect_cannot_be_decided_again(
    client: TestClient, status: str, verdict: str
) -> None:
    prepared = new_effect(client)
    force(prepared, status=status)

    with pytest.raises(ConflictError):
        decide(prepared, verdict)

    assert stored_status(prepared) == status
    assert decisions(prepared) == []
    assert client.get("/api/v1/documents").json() == []


@pytest.mark.parametrize("status", ["approved", "executing", "completed", "failed"])
def test_denial_cannot_overwrite_a_decided_effect(client: TestClient, status: str) -> None:
    prepared = new_effect(client)
    force(prepared, status=status)

    with pytest.raises(ConflictError):
        decide(prepared, "deny")

    assert stored_status(prepared) == status


def test_a_decision_reads_the_effect_in_its_own_transaction(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    prepared = new_effect(client)
    effects = prepared.chat.effects
    pending = effects.get(prepared.principal, prepared.effect.effect_id)
    decide(prepared, "deny")
    monkeypatch.setattr(effects, "get", lambda *_args: pending)

    with pytest.raises(ConflictError, match="already denied"):
        decide(prepared)

    assert stored_status(prepared) == "denied"


@pytest.mark.parametrize("status", ["approved", "executing", "failed"])
def test_a_decided_effect_resumes_after_its_approval_deadline(
    client: TestClient, status: str
) -> None:
    prepared = new_effect(client)
    force(prepared, status=status, expires_at=PAST, failure_json='{"retry_safe": true}')

    assert decide(prepared).effect.status == "completed"


def test_concurrent_approvals_run_the_effect_once(client: TestClient) -> None:
    prepared = new_effect(client)
    original = prepared.chat.effects.durable["create_document"].execute
    entered, release = threading.Event(), threading.Event()
    runs = []

    def held(*args):
        runs.append(args)
        entered.set()
        assert release.wait(5)
        return original(*args)

    wrap_execution(prepared, held)
    with ThreadPoolExecutor(2) as pool:
        first = pool.submit(decide, prepared)
        assert entered.wait(5)
        second = pool.submit(decide, prepared)
        with pytest.raises(TimeoutError):
            second.result(timeout=0.2)
        release.set()
        outcomes = [first.result(5), second.result(5)]

    assert len(runs) == 1
    assert [outcome.effect.status for outcome in outcomes] == ["completed", "completed"]
    assert decisions(prepared) == [("human:jay", "approve")]
    assert len(client.get("/api/v1/documents").json()) == 1


def test_a_late_failure_cannot_overwrite_a_completed_effect(client: TestClient) -> None:
    prepared = new_effect(client)

    def completes_elsewhere(*_args):
        force(prepared, status="completed")
        raise RuntimeError("late failure")

    wrap_execution(prepared, completes_elsewhere)
    with pytest.raises(RuntimeError, match="late failure"):
        decide(prepared)

    assert stored_status(prepared) == "completed"


@pytest.mark.parametrize("status", ["proposed", "pending_approval"])
def test_an_overdue_request_leaves_attention_and_can_be_acknowledged(
    client: TestClient, status: str
) -> None:
    prepared = new_effect(client)
    effects, person, thread = prepared.chat.effects, prepared.principal, prepared.thread_id
    force(prepared, status=status)
    assert [item.status for item in effects.list(person, thread_id=thread, view="attention")] == [
        status
    ]

    force(prepared, expires_at=PAST)

    assert effects.summary(person, thread).total_attention == 0
    assert effects.summary(person, thread).total_history == 1
    assert effects.list(person, thread_id=thread, view="attention") == []
    [history] = effects.list(person, view="history")
    assert history.status == "expired"
    [acknowledged] = effects.acknowledge(person, [prepared.effect.effect_id]).effects
    assert acknowledged.acknowledged_by == person.actor_id


def test_an_overdue_request_can_be_acknowledged_before_any_view_reads_it(
    client: TestClient,
) -> None:
    prepared = new_effect(client)
    force(prepared, expires_at=PAST)

    result = prepared.chat.effects.acknowledge(prepared.principal, [prepared.effect.effect_id])

    assert result.effects[0].status == "expired"


def test_the_decision_record_names_the_policy_that_approved(client: TestClient) -> None:
    set_chat_autonomy(client, "private")

    prepared = new_effect(client)

    assert prepared.effect.status == "completed"
    assert decisions(prepared) == [("policy:private", "approve")]


def test_retrying_a_failed_effect_records_a_second_decision(client: TestClient) -> None:
    prepared = new_effect(client)
    original = prepared.chat.effects.durable["create_document"].execute

    def unavailable(*_args):
        raise IntegrationError("Provider outage")

    wrap_execution(prepared, unavailable)
    with pytest.raises(IntegrationError):
        decide(prepared)
    assert stored_status(prepared) == "failed"
    wrap_execution(prepared, original)

    assert decide(prepared).effect.status == "completed"
    assert decisions(prepared) == [("human:jay", "approve")] * 2


class FakeAgentContext:
    """The part of a ChatKit agent context that a tool call uses."""

    def __init__(self, prepared) -> None:
        self.thread = SimpleNamespace(id=prepared.thread_id)
        self.workflow_item = SimpleNamespace(workflow=SimpleNamespace(tasks=[]))
        self.request_context = SimpleNamespace(
            run_id=prepared.run_id,
            principal=prepared.principal,
            document_id=None,
            pinned_revision_id=None,
            context_snapshot_id=None,
        )

    async def add_workflow_task(self, task) -> None:
        self.workflow_item.workflow.tasks.append(task)

    async def update_workflow_task(self, task, index: int) -> None:
        self.workflow_item.workflow.tasks[index] = task


def tool_context(prepared) -> Any:
    return SimpleNamespace(context=FakeAgentContext(prepared), tool_call_id="call_tool")


def tool_outcomes(prepared) -> list[str]:
    with prepared.chat.evidence.database.connection() as connection:
        rows = connection.execute(
            "SELECT outcome FROM chat_run_tools WHERE run_id = ?", (prepared.run_id,)
        ).fetchall()
    return [row["outcome"] for row in rows]


@pytest.mark.parametrize("cause", ["preflight", "cancelled"])
def test_a_refused_effect_request_reaches_the_model_and_the_evidence(
    client: TestClient, cause: str
) -> None:
    prepared = prepare_run(client, capability_id="create_document")
    arguments: dict[str, object] = {**NOTE, "path": "wrong.txt" if cause == "preflight" else None}
    if cause == "cancelled":
        prepared.chat.cancel_run(prepared.principal, thread_id=prepared.thread_id)

    result = run_in_app(
        client,
        prepared.chat.toolset._request_effect(
            tool_context(prepared),
            capability=prepared.capability,
            arguments=arguments,
            preview=arguments,
        ),
    )

    assert json.loads(result)["ok"] is False
    assert tool_outcomes(prepared) == ["failed"]
    assert prepared.chat.effects.list(prepared.principal) == []


def propose_update(client: TestClient, prepared, content: str) -> dict:
    result = run_in_app(
        client,
        prepared.chat.toolset.propose_update(
            tool_context(prepared),
            document_id=prepared.document["document_id"],
            expected_revision_id=prepared.document["current_revision_id"],
            summary="Edit",
            content=content,
        ),
    )
    return json.loads(result)


def test_an_automatically_applied_edit_reports_applied_to_the_model(client: TestClient) -> None:
    prepared = prepare_proposal(client)
    set_chat_autonomy(client, "private")

    payload = propose_update(client, prepared, "# Applied by policy")

    assert payload["status"] == "applied"
    document_id = prepared.document["document_id"]
    assert client.get(f"/api/v1/documents/{document_id}").json()["content"] == "# Applied by policy"


def test_a_failed_automatic_apply_reports_the_stored_status(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    prepared = prepare_proposal(client)
    set_chat_autonomy(client, "private")

    def changed(*_args, **_kwargs):
        raise ConflictError("The document changed")

    monkeypatch.setattr(prepared.chat.proposals.workspace, "write_document", changed)

    assert propose_update(client, prepared, "# Too late")["status"] == "stale"


def test_a_cancelled_run_cannot_add_a_proposal(client: TestClient) -> None:
    prepared = prepare_proposal(client)
    prepared.chat.cancel_run(prepared.principal, thread_id=prepared.thread_id)

    with pytest.raises(ValidationError, match="cancelled"):
        prepared.chat.proposals.create(
            prepared.principal,
            thread_id=prepared.thread_id,
            run_id=prepared.run_id,
            document_id=prepared.document["document_id"],
            expected_revision_id=prepared.document["current_revision_id"],
            content="# After cancellation",
            summary="Late",
        )


def test_run_cancellation_does_not_dismiss_a_proposal_being_applied(client: TestClient) -> None:
    prepared = prepare_proposal(client)
    repository = prepared.chat.proposals.repository
    proposal_id = prepared.proposal.proposal_id
    repository.reserve_apply(prepared.principal, proposal_id, "apply-key", prepared.content)

    prepared.chat.cancel_run(prepared.principal, thread_id=prepared.thread_id)

    assert repository.get_owned(prepared.principal, proposal_id).status == "pending"
    applied = prepared.chat.proposals.apply(
        prepared.principal,
        proposal_id=proposal_id,
        expected_revision_id=prepared.document["current_revision_id"],
        idempotency_key="apply-key",
    )
    assert applied.status == "applied"


def test_marking_applied_reports_a_lost_transition_and_accepts_a_replay(
    client: TestClient,
) -> None:
    prepared = prepare_proposal(client)
    repository, person = prepared.chat.proposals.repository, prepared.principal
    proposal_id = prepared.proposal.proposal_id
    revision = prepared.document["current_revision_id"]
    repository.dismiss(person, proposal_id, "No")

    with pytest.raises(ConflictError, match="already dismissed"):
        repository.mark_applied(person, proposal_id, revision)

    with repository.database.transaction() as connection:
        connection.execute("UPDATE chat_proposals SET status = 'pending'")
    first = repository.mark_applied(person, proposal_id, revision)
    assert repository.mark_applied(person, proposal_id, revision) == first


def test_a_legacy_applied_proposal_cannot_reserve_a_new_apply(client: TestClient) -> None:
    prepared = prepare_proposal(client)
    repository = prepared.chat.proposals.repository
    proposal_id = prepared.proposal.proposal_id
    with repository.database.transaction() as connection:
        connection.execute("UPDATE chat_proposals SET status = 'applied'")

    with pytest.raises(ConflictError, match="already applied"):
        repository.reserve_apply(prepared.principal, proposal_id, "new-key", prepared.content)

    with repository.database.connection() as connection:
        row = connection.execute("SELECT apply_idempotency_key FROM chat_proposals").fetchone()
    assert row[0] is None


def run_row(prepared) -> dict:
    with prepared.chat.evidence.database.connection() as connection:
        return dict(
            connection.execute(
                "SELECT * FROM chat_runs WHERE run_id = ?", (prepared.run_id,)
            ).fetchone()
        )


def test_a_run_settles_once(client: TestClient) -> None:
    prepared = prepare_run(client, capability_id="create_document")
    evidence = prepared.chat.evidence
    evidence.complete_run(prepared.run_id, status="failed", error_class="first")

    evidence.complete_run(prepared.run_id, status="completed", input_tokens=5)

    settled = run_row(prepared)
    assert (settled["status"], settled["error_class"]) == ("failed", "first")
    assert settled["input_tokens"] is None


def test_a_run_that_finishes_after_cancellation_is_cancelled(client: TestClient) -> None:
    prepared = prepare_run(client, capability_id="create_document")
    prepared.chat.cancel_run(prepared.principal, thread_id=prepared.thread_id)

    prepared.chat.evidence.complete_run(prepared.run_id, status="completed", input_tokens=5)

    assert run_row(prepared)["status"] == "cancelled"
    assert run_row(prepared)["input_tokens"] == 5


def test_startup_fails_only_runs_from_an_earlier_process(client: TestClient) -> None:
    orphan = prepare_run(client, capability_id="create_document", tool_call_id="call_orphan")
    live = prepare_run(client, capability_id="create_document", tool_call_id="call_live")
    with orphan.chat.evidence.database.transaction() as connection:
        connection.execute(
            "UPDATE chat_runs SET started_at = ? WHERE run_id = ?", (PAST, orphan.run_id)
        )

    client.app.state.services.assistant_requests.start()

    assert run_row(orphan)["status"] == "failed"
    assert run_row(orphan)["error_class"] == "server_interrupted"
    assert run_row(live)["status"] == "running"


def test_racing_context_attachments_agree_on_one_context(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    prepared = prepare_run(client, capability_id="create_document")
    evidence = prepared.chat.evidence
    contexts = [
        evidence.create_turn_context(
            prepared.principal,
            entry_point="workspace",
            document_id=None,
            revision_id=None,
            selected_text="",
        ).context_id
        for _ in range(2)
    ]
    lookup = evidence.context_for_item
    together = threading.Barrier(2)

    def simultaneous(*args):
        found = lookup(*args)
        with contextlib.suppress(threading.BrokenBarrierError):
            together.wait(timeout=0.3)
        return found

    monkeypatch.setattr(evidence, "context_for_item", simultaneous)

    def attach(context_id: str) -> str:
        return evidence.attach_turn_context(
            prepared.principal,
            context_id=context_id,
            thread_id=prepared.thread_id,
            user_item_id="item_shared",
            model_ref="model",
            capability_manifest=(),
        ).context_id

    with ThreadPoolExecutor(2) as pool:
        attached = list(pool.map(attach, contexts))

    assert attached[0] == attached[1]


def note(key: str, source: str, text: str = "Text") -> TaskNote:
    return TaskNote(key=key, kind="constraint", text=text, source_item_ids=[source])


def stored_task(client: TestClient, thread: str) -> dict:
    database = client.app.state.services.chat.evidence.database
    with database.connection() as connection:
        row = connection.execute(
            "SELECT state_json FROM chat_task_revisions WHERE thread_id = ? "
            "ORDER BY version DESC LIMIT 1",
            (thread,),
        ).fetchone()
    return json.loads(row["state_json"])


def test_correcting_a_stale_task_keeps_it_stale_and_saves_no_view_fields(
    client: TestClient,
) -> None:
    thread = create_thread(client)
    seed(client, thread, "kept", "Use French")
    seed(client, thread, "edited", "Limit to 300 words")
    service = client.app.state.services.chat.continuity
    draft = TaskDraft(notes=[note("language", "kept"), note("length", "edited")])
    service.save_generated(owner(), thread, 0, draft, "edited")
    service.correct(
        owner(),
        "correct-1",
        TaskCorrection(thread_id=thread, expected_version=1, key="language", text="Use English"),
    )
    generation = stored_task(client, thread)["history_generation"]
    seed(client, thread, "edited", "Limit to 500 words")
    assert service.get(owner(), thread).stale

    corrected = service.correct(
        owner(),
        "correct-2",
        TaskCorrection(thread_id=thread, expected_version=2, key="language", text="Use Hindi"),
    )

    assert corrected.stale
    assert [item.text for item in corrected.notes] == ["Use Hindi"]
    saved = stored_task(client, thread)
    assert saved["history_generation"] == generation
    assert [item["key"] for item in saved["notes"]] == ["language", "length"]
    assert not {"stale", "run_status", "effects", "coverage_incomplete"} & saved.keys()
    sources, _ = service.pending_sources(owner(), thread, corrected)
    assert {"kept", "edited"} <= {entry.item_id for entry in sources}


def test_a_task_saved_with_view_fields_still_loads(client: TestClient) -> None:
    thread = create_thread(client)
    seed(client, thread, "source", "Use French")
    service = client.app.state.services.chat.continuity
    service.save_generated(
        owner(), thread, 0, TaskDraft(notes=[note("language", "source")]), "source"
    )
    legacy = {**stored_task(client, thread), "stale": True, "run_status": "running", "effects": []}
    with service.database.transaction() as connection:
        connection.execute("UPDATE chat_task_revisions SET state_json = ?", (json.dumps(legacy),))

    state = service.get(owner(), thread)

    assert not state.stale
    assert [item.key for item in state.notes] == ["language"]


def test_dismissing_a_note_forgets_the_sources_only_it_cited(client: TestClient) -> None:
    thread = create_thread(client)
    seed(client, thread, "shared", "Use French")
    seed(client, thread, "only", "Limit to 300 words")
    service = client.app.state.services.chat.continuity
    draft = TaskDraft(notes=[note("language", "shared"), note("length", "only")])
    service.save_generated(owner(), thread, 0, draft, "only")

    service.correct(
        owner(),
        "dismiss",
        TaskCorrection(thread_id=thread, expected_version=1, key="length", text=""),
    )

    assert list(stored_task(client, thread)["source_hashes"]) == ["shared"]


def test_a_full_summary_makes_room_for_corrected_notes(client: TestClient) -> None:
    thread = create_thread(client)
    seed(client, thread, "source", "Everything")
    service = client.app.state.services.chat.continuity
    service.save_generated(owner(), thread, 0, TaskDraft(notes=[note("mine", "source")]), "source")
    service.correct(
        owner(),
        "keep",
        TaskCorrection(thread_id=thread, expected_version=1, key="mine", text="My wording"),
    )
    draft = TaskDraft(notes=[note(f"generated-{i}", "source") for i in range(MAX_TASK_NOTES)])

    state = service.save_generated(owner(), thread, 2, draft, "source")

    assert len(state.notes) == MAX_TASK_NOTES
    assert state.notes[0].key == "generated-0"
    assert [item.text for item in state.notes if item.corrected] == ["My wording"]


REVIEW = ReviewResult.model_validate(
    {
        "findings": [
            {"kind": kind, "explanation": kind, "missing_evidence": "None recorded"}
            for kind in ("weak_claim", "counterexample", "missing_experiment")
        ]
    }
)


class Assignments:
    """One project with one source, and an assignment service whose model is scripted."""

    def __init__(self, settings: Settings) -> None:
        self.services = build_application_services(settings)
        self.principal = Principal.trusted_human(
            actor_id=settings.trusted_human_actor_id, display_name="Local", operation_id="states"
        )
        self.project = self.services.projects.create_project(
            self.principal, CreateProject(name="States")
        )
        self.document = self.services.chat.workspace.create_document(
            self.principal, title="Doc", content="Evidence.", path=None, idempotency_key="doc"
        )
        self.services.projects.add_document_once(
            self.principal,
            "member",
            self.project.project_id,
            AddProjectDocument(document_id=self.document.document_id, role="source"),
        )
        self.service = AssignmentService(self.services.chat, self.services.projects)

    def create(self, key: str = "start", **fields: Any) -> Assignment:
        body = CreateAssignment(
            instructions="Review", document_ids=[self.document.document_id], **fields
        )
        return self.service.create(self.principal, self.project.project_id, body, key)

    def get(self, assignment: Assignment) -> Assignment:
        return self.service.get(self.principal, assignment.assignment_id)

    def control(self, assignment: Assignment, action: Any, content: str = "") -> Assignment:
        return self.service.control(
            self.principal, assignment.assignment_id, action, content, uuid4().hex
        )

    def force(self, assignment: Assignment, **fields: Any) -> None:
        self.service._save(self.get(assignment).model_copy(update=fields))

    def run(self, during: Callable[[], object] = lambda: None) -> None:
        """Claim and execute one assignment, with ``during`` happening inside inference."""

        async def generate(*_args):
            await asyncio.to_thread(during)
            return REVIEW, 10, 5

        self.service.generate = generate
        claimed = self.service.claim()
        assert claimed is not None
        asyncio.run(self.service.execute(claimed))


@pytest.fixture
def work(settings: Settings) -> Assignments:
    return Assignments(settings)


STATUSES = ("queued", "running", "paused", "stopped", "completed", "failed", "exhausted")


def test_assignment_controls_follow_their_transition_table(work: Assignments) -> None:
    assignment = work.create()
    for action, transitions in CONTROL_TRANSITIONS.items():
        for status in STATUSES:
            work.force(assignment, status=status)
            if status in transitions:
                controlled = work.control(assignment, action, "Look again")
                assert controlled.status == transitions[status], (action, status)
            else:
                with pytest.raises(ConflictError):
                    work.control(assignment, action, "Look again")
                assert work.get(assignment).status == status


def test_resuming_a_parent_leaves_children_alone(work: Assignments) -> None:
    parent = work.create("parent")
    paused = work.create("paused", parent_assignment_id=parent.assignment_id)
    work.control(parent, "pause")
    work.control(paused, "resume")

    work.control(parent, "resume")

    assert work.get(paused).status == "queued"
    assert work.get(paused).working_on == "Queued to resume"


def test_stopping_a_parent_stops_every_unfinished_descendant(work: Assignments) -> None:
    parent = work.create("parent")
    child = work.create("child", parent_assignment_id=parent.assignment_id)
    grandchild = work.create("grandchild", parent_assignment_id=child.assignment_id)
    finished = work.create("finished", parent_assignment_id=parent.assignment_id)
    work.control(child, "pause")
    work.force(finished, status="completed")

    work.control(parent, "stop")

    assert [work.get(item).status for item in (child, grandchild, finished)] == [
        "stopped",
        "stopped",
        "completed",
    ]


@pytest.mark.parametrize("action", ["resume", "steer"])
def test_a_failed_assignment_restarts_without_its_old_error_or_result(
    work: Assignments, action: str
) -> None:
    assignment = work.create()
    work.force(assignment, status="failed", error="Citation is outside", result=REVIEW, steps=3)

    restarted = work.control(assignment, action, "Look again")

    assert (restarted.status, restarted.error, restarted.result) == ("queued", None, None)
    work.run()
    assert work.get(assignment).status == "exhausted"


def test_steering_reaches_the_next_attempt(work: Assignments) -> None:
    assignment = work.create()
    work.control(assignment, "steer", "CPU matters")

    _, instructions, consumed = work.service.context(work.principal, assignment)
    work.run()

    assert "CPU matters" in instructions and consumed > 0
    assert work.get(assignment).status == "completed"


def test_steering_during_inference_requeues_the_assignment(work: Assignments) -> None:
    assignment = work.create()

    work.run(during=lambda: work.control(assignment, "steer", "CPU matters"))

    requeued = work.get(assignment)
    assert (requeued.status, requeued.result) == ("queued", None)
    work.run()
    assert work.get(assignment).status == "completed"


def test_writes_during_inference_survive_the_attempt(work: Assignments) -> None:
    assignment = work.create()
    children = []

    def interfere() -> None:
        child = work.create("child", max_steps=1, parent_assignment_id=assignment.assignment_id)
        children.append(child)
        parent = work.get(assignment)
        parent.input_tokens += 100
        parent.consumed_budget_cents += 7
        work.service._save(parent)

    work.run(during=interfere)

    finished = work.get(assignment)
    assert finished.status == "completed"
    assert finished.child_assignments == [children[0].assignment_id]
    assert (finished.input_tokens, finished.output_tokens) == (110, 5)
    assert finished.consumed_budget_cents == 7
    assert (finished.steps, finished.attempt_started_at) == (1, None)
    assert finished.elapsed_seconds > 0


@pytest.mark.parametrize("fails", [False, True])
@pytest.mark.parametrize(("action", "status"), [("pause", "paused"), ("stop", "stopped")])
def test_an_attempt_that_outlives_a_control_leaves_only_usage(
    work: Assignments, action: str, status: str, fails: bool
) -> None:
    assignment = work.create()

    def interrupt() -> None:
        work.control(assignment, action)
        if fails:
            raise RuntimeError("Provider disconnected")

    work.run(during=interrupt)

    settled = work.get(assignment)
    assert settled.status == status
    assert (settled.result, settled.error, settled.artifact_ids) == (None, None, [])
    assert settled.attempt_started_at is None and settled.elapsed_seconds > 0
    assert settled.input_tokens == (0 if fails else 10)


def test_a_result_that_arrives_after_pause_and_resume_is_not_wasted(work: Assignments) -> None:
    assignment = work.create(max_steps=1)

    def pause_and_resume() -> None:
        work.control(assignment, "pause")
        work.control(assignment, "resume")

    work.run(during=pause_and_resume)
    assert work.get(assignment).status == "queued"
    work.run()

    assert work.get(assignment).status == "completed"
    assert work.get(assignment).steps == 1


def test_exhaustion_does_not_overwrite_a_pause(work: Assignments) -> None:
    assignment = work.create()
    work.force(assignment, steps=3)
    claimed = work.service.claim()
    assert claimed is not None
    work.control(assignment, "pause")

    asyncio.run(work.service.execute(claimed))

    assert work.get(assignment).status == "paused"


def test_a_completed_child_reports_usage_to_its_running_parent(work: Assignments) -> None:
    parent = work.create("parent")
    child = work.create("child", parent_assignment_id=parent.assignment_id)
    work.force(parent, status="paused")

    work.run()

    assert work.get(child).status == "completed"
    reported = work.get(parent)
    assert (reported.status, reported.input_tokens) == ("paused", 10)
    assert reported.child_assignments == [child.assignment_id]


@pytest.mark.parametrize("completed_before_upgrade", [False, True])
def test_a_child_that_completes_again_reports_only_its_new_usage(
    work: Assignments, completed_before_upgrade: bool
) -> None:
    parent = work.create("parent")
    child = work.create("child", parent_assignment_id=parent.assignment_id)
    work.force(parent, status="paused")
    work.force(child, consumed_budget_cents=3)
    work.run()
    if completed_before_upgrade:
        work.force(child, usage_reported_to_parent=None)

    work.control(child, "steer", "Look again")
    work.run(lambda: work.force(child, consumed_budget_cents=7))

    assert work.get(child).status == "completed"
    for assignment in (child, parent):
        totals = work.get(assignment)
        assert (totals.input_tokens, totals.output_tokens) == (20, 10)
        assert totals.consumed_budget_cents == 7


@pytest.fixture
def requests(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> AssistantRequests:
    """Assistant requests whose provider is accepted; each test scripts the turn itself."""
    service = client.app.state.services.assistant_requests
    monkeypatch.setattr(service, "preflight", lambda *_args: None)
    return service


def request_row(requests: AssistantRequests, key: str) -> dict:
    with requests.database.connection() as connection:
        row = connection.execute(
            "SELECT * FROM assistant_requests WHERE request_key = ?", (key,)
        ).fetchone()
    return dict(row)


def insert_request(prepared, *, status: str, user_item_id: str | None, key: str = "req") -> None:
    finished = None if status == "running" else "2999-01-01T00:00:00.000000+00:00"
    with prepared.chat.evidence.database.transaction() as connection:
        connection.execute(
            "INSERT INTO assistant_requests (actor_id, request_key, request_hash, "
            "conversation_id, status, user_item_id, created_at, finished_at, context_json) "
            "VALUES (?, ?, 'hash', ?, ?, ?, ?, ?, '[]')",
            (
                prepared.principal.actor_id,
                key,
                prepared.thread_id,
                status,
                user_item_id,
                PAST,
                finished,
            ),
        )


def scripted_turn(monkeypatch: pytest.MonkeyPatch, requests: AssistantRequests, *events: Any):
    """Replace the chat turn with events, then hold it open until it is cancelled."""
    reached = asyncio.Event()

    class Held:
        async def __aiter__(self):
            for event in events:
                yield b"data: " + event.model_dump_json().encode()
            reached.set()
            await asyncio.Event().wait()

    async def process(*_args):
        return Held()

    monkeypatch.setattr("sangam.assistant_requests.StreamingResult", Held)
    monkeypatch.setattr(requests.chat, "process", process)
    return reached


def test_cancellation_drops_an_earlier_stream_error(
    client: TestClient, requests: AssistantRequests, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def scenario() -> None:
        reached = scripted_turn(monkeypatch, requests, ErrorEvent(message="broken"))
        await requests.submit(owner(), SubmitAssistant(request_key="r", message="Go"), None)
        await asyncio.wait_for(reached.wait(), 5)
        await requests.invoke(owner(), CancelAssistant(request_key="r"), None)

    run_in_app(client, scenario())

    row = request_row(requests, "r")
    assert (row["status"], row["error"]) == ("cancelled", None)


def test_repeated_cancellation_still_settles_the_request_and_its_slot(
    client: TestClient, requests: AssistantRequests, monkeypatch: pytest.MonkeyPatch
) -> None:
    finish = requests.finish
    finishing, release = threading.Event(), threading.Event()

    def slow_finish(*args):
        finishing.set()
        assert release.wait(5)
        finish(*args)

    monkeypatch.setattr(requests, "finish", slow_finish)

    async def scenario() -> None:
        reached = scripted_turn(monkeypatch, requests)
        await requests.submit(owner(), SubmitAssistant(request_key="r", message="Go"), None)
        await asyncio.wait_for(reached.wait(), 5)
        [task] = requests.tasks.values()
        task.cancel()
        assert await asyncio.to_thread(finishing.wait, 5)
        for _ in range(2):
            task.cancel()
            await asyncio.sleep(0)
        release.set()
        await asyncio.wait({task}, timeout=5)
        assert requests.chat.admission._active == 0

    run_in_app(client, scenario())

    assert request_row(requests, "r")["status"] == "cancelled"


@pytest.mark.parametrize("cause", ["launch", "closing", "cancelled"])
def test_a_reserved_request_that_never_starts_frees_its_conversation(
    client: TestClient,
    requests: AssistantRequests,
    monkeypatch: pytest.MonkeyPatch,
    cause: str,
) -> None:
    audited = requests.chat.workspace.audited
    reserved, release = threading.Event(), threading.Event()

    def held_after_commit(*args, **kwargs):
        result = audited(*args, **kwargs)
        reserved.set()
        assert release.wait(5)
        return result

    def broken_launch(*_args):
        raise RuntimeError("no task")

    monkeypatch.setattr(requests.chat.workspace, "audited", held_after_commit)
    if cause == "launch":
        monkeypatch.setattr(requests, "launch", broken_launch)

    async def scenario() -> None:
        accepting = asyncio.create_task(
            requests.accept(owner(), SubmitAssistant(request_key="r", message="Go"), None)
        )
        assert await asyncio.to_thread(reserved.wait, 5)
        if cause == "closing":
            requests.closing = True
        if cause == "cancelled":
            accepting.cancel()
            await asyncio.sleep(0)
        release.set()
        with pytest.raises((RuntimeError, ValidationError, asyncio.CancelledError)):
            await accepting
        assert requests.chat.admission._active == 0

    run_in_app(client, scenario())
    requests.closing = False

    assert request_row(requests, "r")["status"] == "interrupted"
    assert requests.tasks == {}


def test_a_request_is_not_reserved_once_shutdown_starts(
    client: TestClient, requests: AssistantRequests, monkeypatch: pytest.MonkeyPatch
) -> None:
    audited = requests.chat.workspace.audited

    def close_first(*args, **kwargs):
        requests.closing = True
        return audited(*args, **kwargs)

    monkeypatch.setattr(requests.chat.workspace, "audited", close_first)
    with pytest.raises(ValidationError, match="shutting down"):
        run_in_app(
            client,
            requests.accept(owner(), SubmitAssistant(request_key="r", message="Go"), None),
        )
    requests.closing = False

    with requests.database.connection() as connection:
        assert connection.execute("SELECT count(*) FROM assistant_requests").fetchone()[0] == 0


def test_cancelling_a_request_without_a_task_settles_it_and_its_effects(
    client: TestClient, requests: AssistantRequests
) -> None:
    prepared = new_effect(client)
    insert_request(prepared, status="running", user_item_id="item_call_state")

    result = run_in_app(
        client, requests.invoke(prepared.principal, CancelAssistant(request_key="req"), None)
    )

    assert result["status"] == "cancelled"
    assert stored_status(prepared) == "cancelled"
    requests.finish(prepared.principal, "req", "completed", "Late answer", None)
    assert request_row(requests, "req")["status"] == "cancelled"


def test_cancelling_a_request_leaves_a_later_run_in_the_conversation_alone(
    client: TestClient, requests: AssistantRequests
) -> None:
    prepared = new_effect(client)
    insert_request(prepared, status="completed", user_item_id="item_call_state")
    later = prepared.chat.evidence.begin_run(
        prepared.principal,
        thread_id=prepared.thread_id,
        user_item_id="item_later",
        context_id=prepared.context_id,
        connection_id="openrouter",
        model_ref="model",
        capability_manifest=(),
    )

    run_in_app(
        client, requests.invoke(prepared.principal, CancelAssistant(request_key="req"), None)
    )

    assert stored_status(prepared) == "cancelled"
    assert not prepared.chat.evidence.cancel_requested(later)


def test_a_request_cancelled_before_launch_never_runs_inference(
    client: TestClient, requests: AssistantRequests, monkeypatch: pytest.MonkeyPatch
) -> None:
    prepared = prepare_run(client, capability_id="create_document")
    insert_request(prepared, status="cancelled", user_item_id=None)
    turns = []
    monkeypatch.setattr(requests.chat, "process", lambda *args: turns.append(args))

    async def scenario() -> None:
        lease = await requests.chat.admission.acquire()
        query = SubmitAssistant(request_key="req", message="Go")
        await requests.run(prepared.principal, query, prepared.thread_id, lease)
        assert requests.chat.admission._active == 0

    run_in_app(client, scenario())

    assert turns == []
    assert request_row(requests, "req")["status"] == "cancelled"


def test_an_expired_effect_no_longer_needs_review(
    client: TestClient, requests: AssistantRequests
) -> None:
    prepared = new_effect(client)
    insert_request(prepared, status="completed", user_item_id="item_call_state")
    query = GetAssistant(request_key="req")
    assert requests.get(prepared.principal, query).status == "needs_review"

    force(prepared, expires_at=PAST)

    result = requests.get(prepared.principal, query)
    assert result.status == "result_expired"
    assert [effect.status for effect in result.effects] == ["expired"]


def test_a_request_without_a_recorded_message_still_reports_its_run(
    client: TestClient, requests: AssistantRequests
) -> None:
    prepared = new_effect(client)
    insert_request(prepared, status="failed", user_item_id=None)

    result = requests.get(prepared.principal, GetAssistant(request_key="req"))

    assert result.run_id == prepared.run_id
    assert [effect.effect_id for effect in result.effects] == [prepared.effect.effect_id]


def test_cancelling_between_admission_and_submission_keeps_the_worker_slot() -> None:
    async def scenario() -> None:
        runner = BoundedThreadRunner(max_concurrency=1, max_waiting=4)
        condition = runner._get_cond()
        finish = threading.Event()
        await condition.acquire()
        cancelled = asyncio.create_task(runner.run(finish.wait, 5))
        contender = asyncio.create_task(condition.acquire())
        await asyncio.sleep(0)
        condition.release()
        await contender
        cancelled.cancel()
        with pytest.raises(asyncio.CancelledError):
            await cancelled
        condition.release()
        finish.set()

        assert await asyncio.wait_for(runner.run(lambda: "next"), 2) == "next"
        await runner.close()

    asyncio.run(scenario())


def test_a_rejected_submission_returns_the_worker_slot() -> None:
    async def scenario() -> None:
        runner = BoundedThreadRunner(max_concurrency=1, max_waiting=1)
        runner._executor.shutdown(wait=True)
        with pytest.raises(RuntimeError):
            await runner.run(lambda: "never")
        assert runner._active_workers == 0

    asyncio.run(scenario())


def test_shutdown_lets_an_admitted_request_finish_its_database_work() -> None:
    async def scenario() -> None:
        admission = BoundedChatAdmission(max_active=1, max_waiting=1, wait_timeout=5)
        lease = await admission.acquire()
        waiting = asyncio.create_task(admission.acquire())
        await asyncio.sleep(0)
        closing = asyncio.create_task(admission.close(timeout=5))
        with pytest.raises(ServiceUnavailableError, match="shutting down"):
            await waiting
        assert not closing.done()

        assert await admission.run_sync(lambda: "settled") == "settled"
        await lease.release()

        await asyncio.wait_for(closing, 5)

    asyncio.run(scenario())


def test_shutdown_stops_waiting_for_a_request_at_its_deadline() -> None:
    async def scenario() -> None:
        admission = BoundedChatAdmission(max_active=1, max_waiting=0, wait_timeout=1)
        await admission.acquire()

        await asyncio.wait_for(admission.close(timeout=0.05), 3)

        with pytest.raises(ServiceUnavailableError):
            await admission.run_sync(lambda: "too late")

    asyncio.run(scenario())


def test_repeated_cancellation_waits_for_owned_work() -> None:
    async def scenario() -> None:
        admission = BoundedChatAdmission(max_active=1, max_waiting=0, wait_timeout=1)
        started, finish = threading.Event(), threading.Event()
        finished = []

        def operation() -> None:
            started.set()
            assert finish.wait(5)
            finished.append(True)

        task = asyncio.create_task(admission.run_sync(operation))
        assert await asyncio.to_thread(started.wait, 5)
        for _ in range(3):
            task.cancel()
            await asyncio.sleep(0)
        assert not task.done()
        finish.set()
        with pytest.raises(asyncio.CancelledError):
            await task
        assert finished == [True]
        await admission.close()

    asyncio.run(scenario())


def test_settling_reports_a_failure_unless_the_caller_was_cancelled() -> None:
    async def scenario() -> None:
        release = asyncio.Event()

        async def fail() -> None:
            await release.wait()
            raise ValidationError("broken")

        release.set()
        with pytest.raises(ValidationError):
            await settle(fail())
        release.clear()
        cancelled = asyncio.create_task(settle(fail()))
        await asyncio.sleep(0)
        cancelled.cancel()
        await asyncio.sleep(0)
        release.set()
        with pytest.raises(asyncio.CancelledError):
            await cancelled

    asyncio.run(scenario())


def test_cancelling_a_lease_release_still_frees_the_slot() -> None:
    async def scenario() -> None:
        admission = BoundedChatAdmission(max_active=1, max_waiting=0, wait_timeout=1)
        lease = await admission.acquire()
        await admission._condition.acquire()
        releasing = asyncio.create_task(lease.release())
        await asyncio.sleep(0)
        releasing.cancel()
        with pytest.raises(asyncio.CancelledError):
            await releasing
        admission._condition.release()
        await asyncio.sleep(0.01)

        await (await admission.acquire()).release()
        await admission.close()

    asyncio.run(scenario())
