"""Regressions for state transitions that were implied by code order instead of enforced.

Failure cases: an import retry that discards a refresh under review; a replayed apply
that accepts a newer snapshot; receipts that contradict canonical commits; shutdown that
abandons storage threads; annotation retries that report 404; stale PDF pages; and
backups that are listed before they are verified or deleted while they are read.
"""

from __future__ import annotations

import asyncio
import json
import shutil
import threading
import time
from collections.abc import Callable, Iterator
from concurrent.futures import ThreadPoolExecutor
from contextlib import nullcontext
from dataclasses import replace
from uuid import uuid4

import pytest
from conftest import headers, issue_agent_token
from fastapi.testclient import TestClient
from test_karakeep import FakeKarakeep
from test_mcp_skills import protocol
from test_mcp_workspace import app_action, execute, rpc, seed
from test_pdf_research import import_pdf, text_pdf

from sangam.api import create_app
from sangam.config import Settings
from sangam.errors import (
    AuthenticationError,
    ConflictError,
    IdempotencyError,
    IntegrationError,
    MaterializationError,
    NotFoundError,
    ServiceUnavailableError,
    ValidationError,
)
from sangam.mcp_errors import McpMutationError
from sangam.mcp_models import (
    ApplyProposal,
    AssistantSubmitApp,
    CheckpointDraft,
    CreateProposal,
    SaveDraft,
    WaitAssistant,
)
from sangam.mcp_server import McpLifecycle
from sangam.pdf_runtime import PdfExtractionScheduler
from sangam.schemas import UpdateDocument


def wait_until(ready: Callable[[], object], timeout: float = 10) -> None:
    deadline = time.monotonic() + timeout
    while not ready():
        assert time.monotonic() < deadline, "Condition was not reached"
        time.sleep(0.01)


def trash(client: TestClient, document_id: str, revision_id: str) -> dict:
    response = client.request(
        "DELETE",
        f"/api/v1/documents/{document_id}",
        json={"expected_revision_id": revision_id},
        headers=headers("trash"),
    )
    assert response.status_code == 200, response.text
    return response.json()


@pytest.fixture
def mcp_client(settings: Settings) -> Iterator[TestClient]:
    settings.mcp_enabled = True
    with TestClient(create_app(settings)) as client:
        yield client


class VersionedKarakeep(FakeKarakeep):
    def bookmark(self, bookmark_id: str):
        source = super().bookmark(bookmark_id)
        return replace(source, source_html=f"<p>Evidence version {self.version}.</p>")


@pytest.fixture
def karakeep(client: TestClient):
    service = client.app.state.services.karakeep
    service.client = VersionedKarakeep()
    return service


def import_row(service, import_id: str) -> dict:
    with service.repository.database.connection() as connection:
        return dict(
            connection.execute(
                "SELECT * FROM karakeep_imports WHERE import_id = ?", (import_id,)
            ).fetchone()
        )


def import_under_review(service):
    imported = service.import_bookmark("bookmark-1")
    service.client.version = 2
    return service.refresh_import(imported.import_id)


def apply(service, detail, key: str, *, revision: str | None = None):
    return service.apply_refresh(
        import_id=detail.import_id,
        expected_revision_id=revision or detail.current_revision_id,
        content=None,
        actor_id="human:jay",
        idempotency_key=key,
    )


def test_import_retry_after_failed_refresh_keeps_the_pending_review(karakeep) -> None:
    review = import_under_review(karakeep)
    before = import_row(karakeep, review.import_id)
    karakeep.client.available = False
    with pytest.raises(IntegrationError):
        karakeep.refresh_import(review.import_id)
    with pytest.raises(IntegrationError):
        karakeep.import_bookmark("bookmark-1")
    failed = import_row(karakeep, review.import_id)
    assert failed["status"] == "failed"
    assert failed["pending_snapshot_id"] == before["pending_snapshot_id"]
    assert failed["accepted_snapshot_id"] == before["accepted_snapshot_id"]

    karakeep.client.available = True
    retried = karakeep.import_bookmark("bookmark-1")
    assert retried.status == "review_required"
    assert "version 2" in retried.pending_markdown
    assert "version 1" in retried.working_copy


def test_karakeep_transitions_reject_the_wrong_prior_state(karakeep) -> None:
    repository = karakeep.repository
    review = import_under_review(karakeep)
    before = import_row(karakeep, review.import_id)
    pending = before["pending_snapshot_id"]

    with pytest.raises(ConflictError, match="already has a document"):
        repository.reserve("bookmark-1")
    with pytest.raises(ConflictError, match="changed state"):
        repository.complete_refresh(review.import_id, pending, unchanged=True)
    with pytest.raises(ConflictError, match="changed state"):
        repository.complete_initial_import(review.import_id, pending)
    with pytest.raises(ConflictError, match="changed state"):
        repository.complete_apply(review.import_id, expected_pending_snapshot_id="another")
    repository.mark_failed(review.import_id, RuntimeError("late failure"))
    assert import_row(karakeep, review.import_id) == before

    unlinked = repository.reserve("bookmark-2")
    repository.mark_failed(unlinked.import_id, RuntimeError("no source"))
    with pytest.raises(ConflictError, match="no document"):
        repository.claim_refresh(unlinked.import_id)


def test_replayed_apply_does_not_accept_a_newer_snapshot(karakeep) -> None:
    review = import_under_review(karakeep)
    applied = apply(karakeep, review, "apply-two")
    assert applied.status == "current"
    assert "version 2" in applied.working_copy

    karakeep.client.version = 3
    newer = karakeep.refresh_import(review.import_id)
    assert newer.status == "review_required"
    replayed = apply(karakeep, review, "apply-two")
    assert replayed.status == "review_required"
    assert "version 3" in replayed.pending_markdown
    assert "version 2" in replayed.accepted_markdown
    assert "version 2" in replayed.working_copy


def test_apply_commits_nothing_when_the_reviewed_snapshot_was_replaced(
    karakeep, monkeypatch: pytest.MonkeyPatch
) -> None:
    review = import_under_review(karakeep)
    stale = karakeep.repository.pending_review(review.import_id)
    karakeep.client.version = 3
    newer = karakeep.refresh_import(review.import_id)
    monkeypatch.setattr(karakeep.repository, "pending_review", lambda _import_id: stale)
    with pytest.raises(ConflictError, match="changed state"):
        apply(karakeep, review, "apply-stale")
    current = karakeep.get_import(review.import_id)
    assert current.current_revision_id == newer.current_revision_id
    assert current.status == "review_required"
    assert "version 3" in current.pending_markdown


def test_simultaneous_applies_with_one_key_both_succeed(
    karakeep, monkeypatch: pytest.MonkeyPatch
) -> None:
    review = import_under_review(karakeep)
    original = karakeep.repository.pending_review
    both_reviewed = threading.Barrier(2)

    def reviewed_together(import_id: str):
        pending = original(import_id)
        both_reviewed.wait(5)
        return pending

    monkeypatch.setattr(karakeep.repository, "pending_review", reviewed_together)
    with ThreadPoolExecutor(2) as pool:
        attempts = [pool.submit(apply, karakeep, review, "apply-once") for _ in range(2)]
        results = [attempt.result(10) for attempt in attempts]
    assert [result.status for result in results] == ["current", "current"]
    assert len({result.current_revision_id for result in results}) == 1


def test_trashed_import_reports_its_state_and_recovers_after_restore(
    client: TestClient, karakeep
) -> None:
    detail = import_under_review(karakeep)
    path = f"/api/v1/documents/{detail.document_id}"
    trashed = trash(client, detail.document_id, detail.current_revision_id)
    page = client.get("/api/v1/karakeep/bookmarks", params={"q": "research"}).json()
    assert page["bookmarks"][0]["imported_document_id"] is None
    for operation in (
        lambda: karakeep.import_bookmark("bookmark-1"),
        lambda: karakeep.refresh_import(detail.import_id),
        lambda: apply(karakeep, detail, "apply-trashed"),
    ):
        with pytest.raises(ConflictError, match="in the trash"):
            operation()
    assert import_row(karakeep, detail.import_id)["status"] == "review_required"

    restored = client.post(
        f"{path}/restore",
        json={
            "revision_id": detail.current_revision_id,
            "expected_revision_id": trashed["current_revision_id"],
        },
        headers=headers("restore"),
    )
    assert restored.status_code == 200, restored.text
    assert karakeep.import_bookmark("bookmark-1").document_id == detail.document_id


def write_row(client: TestClient, operation_key: str) -> dict:
    with client.app.state.services.documents.database.connection() as connection:
        return dict(
            connection.execute(
                "SELECT * FROM mcp_execution_writes WHERE operation_key = ?", (operation_key,)
            ).fetchone()
        )


def test_execution_keeps_its_first_terminal_state(mcp_client: TestClient) -> None:
    runtime = mcp_client.app.state.mcp_runtime
    principal = runtime.principal(issue_agent_token(mcp_client))
    assert runtime.state.begin(principal, "settled", "hash", capacity=True)
    with pytest.raises(ValidationError, match="does not describe"):
        runtime.state.finish(principal, "settled", {"status": "interrupted"}, failed=False)
    runtime.state.finish(principal, "settled", {"output": 1}, failed=False)
    runtime.state.finish(principal, "settled", {"status": "interrupted"}, failed=True)
    assert runtime.state.status(principal, "settled") == {"output": 1}


def test_rejected_write_is_not_confirmed_but_can_be_retried(mcp_client: TestClient) -> None:
    runtime = mcp_client.app.state.mcp_runtime
    token = issue_agent_token(mcp_client, capabilities=("read", "update"))
    principal = runtime.principal(token)
    runtime.state.begin(principal, "receipt", "hash", capacity=True)
    runtime.state._reserve_write(principal, "receipt", "late-confirm", None)
    runtime.state._reject_write(principal, "receipt", "late-confirm")
    runtime.state._confirm_write(principal, "receipt", "late-confirm")
    assert write_row(mcp_client, "late-confirm")["outcome"] == "rejected"

    document = seed(mcp_client)
    update = (
        f"await documents_update(document_id='{document['document_id']}', "
        "expected_revision_id='{revision}', content='# Corrected', operation_key='corrected')"
    )
    reply = execute(
        mcp_client,
        token,
        "try:\n    "
        + update.format(revision="stale")
        + "\nexcept Exception:\n    pass\n"
        + update.format(revision=document["current_revision_id"]),
        "corrected-execution",
    )
    assert not reply.get("isError"), reply
    writes = runtime.state.writes(principal, "corrected-execution")
    assert [write["outcome"] for write in writes] == ["committed"]


def test_receipts_recognise_commits_whose_resource_was_not_recorded(
    mcp_client: TestClient,
) -> None:
    """A commit can exist before its receipt names the created resource."""
    runtime = mcp_client.app.state.mcp_runtime
    document, other = seed(mcp_client), seed(mcp_client, "mcp/other.md")
    pdf = import_pdf(mcp_client, content=text_pdf(), key="receipt-pdf", path="mcp/a.pdf").json()
    token = issue_agent_token(mcp_client, capabilities=("read", "create", "update", "publish"))
    reply = execute(
        mcp_client,
        token,
        "await documents_create(title='New', content='# New', path='mcp/new.md', "
        "content_type='text/markdown', operation_key='key-document')\n"
        f"await proposals_create(document_id='{document['document_id']}', "
        f"expected_revision_id='{document['current_revision_id']}', content='# Proposed', "
        "summary='Proof', operation_key='key-proposal')\n"
        f"await publications_create(document_id='{document['document_id']}', "
        f"revision_id='{document['current_revision_id']}', slug='receipt', "
        "access_policy='private', operation_key='key-publication')\n"
        f"await pdf_annotations_create(document_id='{pdf['document_id']}', page_number=1, "
        "annotation_type='page_note', note='Proof', operation_key='key-annotation')\n"
        "'done'",
        "receipts",
    )
    assert not reply.get("isError"), reply
    principal = runtime.principal(token)
    recorded = runtime.state.writes(principal, "receipts")
    assert {write["outcome"] for write in recorded} == {"committed"}
    assert len(recorded) == 4
    database = runtime.state.database
    with database.transaction() as connection:
        connection.execute(
            "UPDATE mcp_execution_writes SET outcome = 'unknown', resource_id = NULL, "
            "document_id = CASE resource_type WHEN 'document' THEN NULL ELSE document_id END"
        )
    assert runtime.state.writes(principal, "receipts") == recorded
    with database.transaction() as connection:
        connection.execute(
            "UPDATE mcp_execution_writes SET document_id = ?", (other["document_id"],)
        )
    assert {write["outcome"] for write in runtime.state.writes(principal, "receipts")} == {
        "unknown"
    }


@pytest.mark.parametrize("error", [AuthenticationError, NotFoundError])
def test_update_receipt_is_rejected_when_authority_or_document_disappears(
    mcp_client: TestClient, monkeypatch: pytest.MonkeyPatch, error: type[Exception]
) -> None:
    document = seed(mcp_client)
    token = issue_agent_token(mcp_client, capabilities=("read", "update"))
    access = mcp_client.app.state.services.workspace_access

    def refuse(*_args, **_kwargs):
        raise error("gone")

    monkeypatch.setattr(access, "write_document", refuse)
    execute(mcp_client, token, update_code(document, "refused"))
    assert write_row(mcp_client, "refused")["outcome"] == "rejected"


def test_update_receipt_is_committed_with_the_document(
    mcp_client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    document = seed(mcp_client)
    token = issue_agent_token(mcp_client, capabilities=("read", "update"))
    access = mcp_client.app.state.services.workspace_access
    original = access.write_document

    def lose_response(*args, **kwargs):
        original(*args, **kwargs)
        raise ConflictError("response lost after commit")

    monkeypatch.setattr(access, "write_document", lose_response)
    execute(mcp_client, token, update_code(document, "landed"))
    assert write_row(mcp_client, "landed")["outcome"] == "committed"


def update_code(document: dict, key: str) -> str:
    return (
        f"await documents_update(document_id='{document['document_id']}', "
        f"expected_revision_id='{document['current_revision_id']}', "
        f"content='# Updated', operation_key='{key}')"
    )


def open_workspace(client: TestClient, token: str, *documents: dict) -> dict:
    return rpc(
        client,
        token,
        "present",
        {
            "document_id": documents[0]["document_id"],
            "additional_document_ids": [item["document_id"] for item in documents[1:]],
        },
    )["structuredContent"]


def test_activating_the_compared_document_ends_the_comparison(mcp_client: TestClient) -> None:
    token = issue_agent_token(mcp_client)
    opened = open_workspace(
        mcp_client, token, seed(mcp_client, "mcp/one.md"), seed(mcp_client, "mcp/two.md")
    )
    first, second = [tab["workspace_id"] for tab in opened["layout"]["tabs"]]

    def navigate(kind: str, source: str, target: str, version: int) -> dict:
        return app_action(
            mcp_client,
            token,
            {
                "type": kind,
                "workspace_id": source,
                "target_workspace_id": target,
                "expected_layout_version": version,
            },
        )["structuredContent"]

    compared = navigate("compare", first, second, opened["layout"]["version"])
    assert compared["layout"]["comparison_workspace_id"] == second
    active = navigate("activate", first, second, compared["layout"]["version"])
    assert active["workspace_id"] == second
    assert active["layout"]["comparison_workspace_id"] is None
    returned = navigate("activate", second, first, active["layout"]["version"])
    assert returned["layout"]["comparison_workspace_id"] is None


def drafted_workspace(client: TestClient):
    runtime = client.app.state.mcp_runtime
    document = seed(client)
    token = issue_agent_token(client, capabilities=("read", "update"))
    principal = runtime.principal(token)
    opened = runtime.state.open(principal, document["document_id"])
    draft = runtime.state.change(
        principal,
        CheckpointDraft(
            type="checkpoint",
            workspace_id=opened["workspace_id"],
            expected_version=opened["version"],
            content="# Draft",
        ),
    )
    save = SaveDraft(
        type="save",
        workspace_id=opened["workspace_id"],
        expected_version=draft["version"],
        operation_key="save-key",
    )
    return runtime, principal, document, draft, save


def commit_save_key(runtime, principal, document: dict, content: str) -> str:
    saved = runtime.services.workspace_access.write_document(
        principal,
        document_id=document["document_id"],
        action="update",
        body=UpdateDocument(expected_revision_id=document["current_revision_id"], content=content),
        idempotency_key="save-key",
    )
    return saved.current_revision_id


def test_save_replay_reconciles_the_draft_without_a_commit_hook(
    mcp_client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    runtime, principal, document, draft, save = drafted_workspace(mcp_client)
    revision = commit_save_key(runtime, principal, document, "# Draft")
    monkeypatch.setattr(runtime.state.database, "commit_hook", lambda _callback: nullcontext())
    saved = runtime.state.change(principal, save)
    assert saved["saved_revision_id"] == saved["base_revision_id"] == revision
    assert saved["draft"] is None
    assert saved["version"] == draft["version"] + 1
    assert runtime.state.change(principal, save)["saved_revision_id"] == revision


def test_save_with_a_key_of_another_update_keeps_the_draft(mcp_client: TestClient) -> None:
    runtime, principal, document, draft, save = drafted_workspace(mcp_client)
    commit_save_key(runtime, principal, document, "# Something else")
    with pytest.raises(IdempotencyError):
        runtime.state.change(principal, save)
    kept = runtime.state.read(principal, save.workspace_id)
    assert (kept["draft"], kept["version"]) == ("# Draft", draft["version"])


@pytest.mark.parametrize("action", ["checkpoint", "save"])
def test_draft_change_fails_when_its_version_moved(
    mcp_client: TestClient, monkeypatch: pytest.MonkeyPatch, action: str
) -> None:
    runtime, principal, document, draft, save = drafted_workspace(mcp_client)
    observed = runtime.state._row(principal, save.workspace_id)
    with runtime.state.database.transaction() as connection:
        connection.execute("UPDATE mcp_workspaces SET version = version + 1, draft = '# Newer'")
    monkeypatch.setattr(runtime.state, "_row", lambda *_args: observed)
    change = (
        save
        if action == "save"
        else CheckpointDraft(
            type="checkpoint",
            workspace_id=save.workspace_id,
            expected_version=draft["version"],
            content="# Lost",
        )
    )
    with pytest.raises(ConflictError, match="changed in another view"):
        runtime.state.change(principal, change)
    with runtime.state.database.connection() as connection:
        assert connection.execute("SELECT draft FROM mcp_workspaces").fetchone()[0] == "# Newer"
    head = mcp_client.get(f"/api/v1/documents/{document['document_id']}").json()
    assert head["current_revision_id"] == document["current_revision_id"]


def prepared_apply(client: TestClient):
    runtime = client.app.state.mcp_runtime
    document = seed(client)
    principal = runtime.principal(issue_agent_token(client, capabilities=("read", "update")))
    proposal = runtime.proposals.invoke(
        principal,
        CreateProposal(
            document_id=document["document_id"],
            expected_revision_id=document["current_revision_id"],
            content="# Proposed",
            summary="Proof",
            operation_key="prepare",
        ),
    )
    operation = ApplyProposal(
        proposal_id=proposal["proposal_id"],
        expected_revision_id=document["current_revision_id"],
        content="# Proposed",
        operation_key="mine",
    )
    return runtime, principal, operation


@pytest.mark.parametrize(("holder", "outcome"), [("theirs", "rejected"), ("mine", "unknown")])
def test_concurrent_apply_outcome_depends_on_who_holds_the_reservation(
    mcp_client: TestClient, monkeypatch: pytest.MonkeyPatch, holder: str, outcome: str
) -> None:
    runtime, principal, operation = prepared_apply(mcp_client)
    service = runtime.services.chat.proposals

    def lose_race(*_args, **_kwargs):
        service.repository.reserve_apply(
            principal, operation.proposal_id, holder, operation.content
        )
        raise ConflictError("The proposal is already being applied; retry after it completes")

    monkeypatch.setattr(service, "apply", lose_race)
    with pytest.raises(McpMutationError) as failed:
        runtime.proposals.invoke(principal, operation)
    assert (failed.value.key, failed.value.outcome) == ("mine", outcome)


def test_proposal_receipt_is_rejected_when_the_token_is_revoked(
    mcp_client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    runtime, principal, operation = prepared_apply(mcp_client)
    runtime.state.begin(principal, "revoked", "hash", capacity=True)

    def revoked(*_args, **_kwargs):
        raise AuthenticationError("Token was revoked")

    monkeypatch.setattr(runtime.services.chat.proposals, "apply", revoked)
    with pytest.raises(AuthenticationError):
        runtime.proposals.invoke(principal, operation, "revoked")
    assert write_row(mcp_client, "mine")["outcome"] == "rejected"


def test_assistant_key_from_another_workspace_is_validated_and_rejected(
    mcp_client: TestClient,
) -> None:
    runtime = mcp_client.app.state.mcp_runtime
    token = issue_agent_token(mcp_client, capabilities=("read", "inference"))
    principal = runtime.principal(token)
    first, second = seed(mcp_client, "mcp/one.md"), seed(mcp_client, "mcp/two.md")
    owner = runtime.state.open(principal, first["document_id"])
    other = runtime.state.open(principal, second["document_id"])
    with runtime.state.database.transaction() as connection:
        connection.execute(
            "INSERT INTO assistant_requests (actor_id, request_key, request_hash, "
            "conversation_id, status, created_at, workspace_id) "
            "VALUES (?, 'reused', 'hash', 'thr_reused', 'completed', 'now', ?)",
            (principal.actor_id, owner["workspace_id"]),
        )
    assert runtime.assistant_app.accepted(principal, "reused", owner["workspace_id"]) == "hash"
    assert runtime.assistant_app.accepted(principal, "reused", other["workspace_id"]) is None
    action = AssistantSubmitApp(
        type="assistant_submit",
        workspace_id=other["workspace_id"],
        request_key="reused",
        message="Explain",
        document_id=first["document_id"],
        revision_id=first["current_revision_id"],
    )
    with pytest.raises(McpMutationError, match="saved revision of the active") as failed:
        mcp_client.portal.call(runtime.assistant_app.invoke, principal, action)
    assert failed.value.outcome == "rejected"


def test_execution_slot_is_held_until_the_outcome_is_stored(
    mcp_client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    runtime = mcp_client.app.state.mcp_runtime
    held: list[int] = []
    finish = runtime.state.finish

    def observed(*args, **kwargs):
        held.append(runtime.active)
        finish(*args, **kwargs)
        held.append(runtime.active)

    monkeypatch.setattr(runtime.state, "finish", observed)
    token = issue_agent_token(mcp_client)
    assert not execute(mcp_client, token, "42").get("isError")
    assert execute(mcp_client, token, "undefined_name")["isError"]
    assert held == [1, 1, 1, 1]
    assert runtime.active == 0


def test_app_reads_and_authentication_run_on_tracked_threads(
    mcp_client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    runtime = mcp_client.app.state.mcp_runtime
    token = issue_agent_token(mcp_client, capabilities=("read", "search"))
    opened = open_workspace(mcp_client, token, seed(mcp_client))
    loop_thread = mcp_client.portal.call(threading.get_ident)
    tracked: dict[str, bool] = {}

    def observe(owner: object, name: str) -> None:
        original = getattr(owner, name)

        def observed(*args, **kwargs):
            if threading.get_ident() != loop_thread:
                tracked[name] = bool(runtime.pending)
            return original(*args, **kwargs)

        monkeypatch.setattr(owner, name, observed)

    observe(runtime.services.identity, "authenticate")
    observe(runtime.state, "read")
    observe(runtime, "search_documents")
    workspace_id = opened["workspace_id"]
    for action in (
        {"type": "refresh", "workspace_id": workspace_id},
        {"type": "search", "query": "sangamneedle"},
    ):
        reply = app_action(mcp_client, token, action)
        assert not reply.get("isError"), reply
    assert tracked == {"authenticate": True, "read": True, "search_documents": True}


def test_shutdown_records_interrupted_executions_and_drains_their_writes(
    settings: Settings,
) -> None:
    settings.mcp_enabled = True
    client = TestClient(create_app(settings))
    client.__enter__()
    runtime = client.app.state.mcp_runtime
    portal = client.portal
    document = seed(client)
    token = issue_agent_token(client, capabilities=("read", "update"))
    principal = runtime.principal(token)
    with ThreadPoolExecutor(2) as pool:
        with runtime.services.documents.mutations.document(document["document_id"]):
            running = pool.submit(
                execute, client, token, update_code(document, "draining-write"), "draining"
            )
            wait_until(lambda: runtime.execution_threads)
            closing = pool.submit(client.__exit__, None, None, None)
            wait_until(lambda: runtime.lifecycle is McpLifecycle.DRAINING)
            with pytest.raises(ServiceUnavailableError):
                portal.call(runtime.blocking, lambda: None)
            with pytest.raises(ValidationError, match="capacity"):
                portal.call(runtime.execute, token, "1", "too-late")
            time.sleep(0.1)
            assert not closing.done()
        closing.result(15)
        running.exception(5)
    assert runtime.lifecycle is McpLifecycle.CLOSED
    assert not runtime.pending and not runtime.execution_threads
    assert runtime.active == 0
    receipt = runtime.state.status(principal, "draining")
    assert receipt["status"] == "interrupted"
    assert receipt["writes"][0]["outcome"] == "committed"
    refused = client.post("/mcp", headers={"Authorization": f"Bearer {token}"}, json={})
    assert refused.status_code == 503


def test_shutdown_waits_for_a_read_whose_caller_left(settings: Settings) -> None:
    settings.mcp_enabled = True
    client = TestClient(create_app(settings))
    client.__enter__()
    runtime = client.app.state.mcp_runtime
    started, release = threading.Event(), threading.Event()

    def slow_read() -> None:
        started.set()
        release.wait(5)

    reader = client.portal.start_task_soon(runtime.blocking, slow_read)
    assert started.wait(5)
    reader.cancel()
    with ThreadPoolExecutor(1) as pool:
        closing = pool.submit(client.__exit__, None, None, None)
        wait_until(lambda: runtime.lifecycle is McpLifecycle.DRAINING)
        time.sleep(0.1)
        assert not closing.done()
        release.set()
        closing.result(10)
    assert runtime.lifecycle is McpLifecycle.CLOSED


@pytest.mark.parametrize("surface", ["skills", "assistant"])
def test_shutdown_waits_for_skill_and_assistant_reads_whose_caller_left(
    settings: Settings, monkeypatch: pytest.MonkeyPatch, surface: str
) -> None:
    settings.mcp_enabled = True
    client = TestClient(create_app(settings))
    client.__enter__()
    runtime = client.app.state.mcp_runtime
    requests = runtime.services.assistant_requests
    token = issue_agent_token(client)
    started, release, finished = (threading.Event() for _ in range(3))

    def slow_read(*_args: object) -> None:
        started.set()
        release.wait(5)
        finished.set()
        raise NotFoundError("The read ended after its caller left.")

    with ThreadPoolExecutor(2) as pool:
        if surface == "skills":
            monkeypatch.setattr(runtime.skills, "catalog", slow_read)
            pool.submit(protocol, client, token, "skills/list", {})
            assert started.wait(5)
        else:
            monkeypatch.setattr(requests, "authorize", slow_read)
            query = WaitAssistant(request_key="any", wait_seconds=0)
            reader = client.portal.start_task_soon(requests.wait, runtime.principal(token), query)
            assert started.wait(5)
            reader.cancel()
        closing = pool.submit(client.__exit__, None, None, None)
        wait_until(lambda: runtime.lifecycle is McpLifecycle.DRAINING)
        time.sleep(0.1)
        assert not closing.done()
        assert runtime.lifecycle is McpLifecycle.DRAINING
        release.set()
        closing.result(10)
    assert finished.is_set()
    assert runtime.lifecycle is McpLifecycle.CLOSED


def note(client: TestClient, document_id: str):
    return client.post(
        f"/api/v1/pdfs/{document_id}/annotations",
        json={"page_number": 1, "annotation_type": "page_note", "note": "First"},
        headers=headers("note-create"),
    )


def test_annotation_retries_replay_after_deletion(client: TestClient) -> None:
    document = import_pdf(client, content=text_pdf(), key="annotated").json()
    created = note(client, document["document_id"]).json()
    url = f"/api/v1/annotations/{created['annotation_id']}"

    def update(key: str, version: int):
        body = {"expected_version": version, "note": "Second"}
        return client.patch(url, json=body, headers=headers(key))

    def delete(key: str, version: int):
        return client.delete(url, params={"expected_version": version}, headers=headers(key))

    assert update("note-update", 1).json()["version"] == 2
    deleted = delete("note-delete", 2)
    assert deleted.json()["deleted"] is True
    replayed = delete("note-delete", 2)
    assert (replayed.status_code, replayed.json()) == (200, deleted.json())
    assert update("note-update", 1).status_code == 200
    assert note(client, document["document_id"]).status_code == 201
    assert update("note-update-again", 3).status_code == 404
    assert delete("note-delete-again", 3).status_code == 404
    assert len(client.get(f"{url}/history").json()) == 3


@pytest.fixture
def paused_pdf(client: TestClient):
    """An imported PDF whose extraction only runs when a test asks for it."""
    client.portal.call(client.app.state.pdf_scheduler.close, 5)
    service = client.app.state.services.pdf_research
    document = service.import_pdf(
        title="Paused",
        path="paused.pdf",
        content=text_pdf("Paused evidence"),
        supersedes_document_id=None,
        actor_id="human:jay",
        idempotency_key="paused",
    )
    return service, document


def test_extraction_retry_is_only_for_failures_and_drops_stale_pages(paused_pdf) -> None:
    service, document = paused_pdf
    identifier = document.document_id
    assert service.extract_text(identifier) is True
    with pytest.raises(ConflictError, match="already complete"):
        service.retry_extraction(identifier)
    assert len(service.pages(identifier)) == 1

    with service.database.transaction() as connection:
        connection.execute("UPDATE pdf_documents SET extraction_status = 'failed'")
    assert service.pages(identifier) == []
    assert service.search_pages(identifier, "evidence") == []
    queued = service.retry_extraction(identifier)
    assert (queued.pdf_extraction_status, queued.pdf_page_count) == ("pending", None)
    with service.database.connection() as connection:
        assert connection.execute("SELECT count(*) FROM pdf_pages").fetchone()[0] == 0
    assert service.retry_extraction(identifier).pdf_extraction_status == "pending"
    assert service.extract_text(identifier) is True
    assert len(service.search_pages(identifier, "evidence")) == 1


@pytest.mark.parametrize("parser_fails", [False, True])
def test_pdf_trashed_while_parsing_returns_to_the_queue(
    client: TestClient, paused_pdf, monkeypatch: pytest.MonkeyPatch, parser_fails: bool
) -> None:
    service, document = paused_pdf
    url = f"/api/v1/documents/{document.document_id}"
    trashed: dict = {}

    def trash_then_parse(_document_id, _cancel_event):
        trashed.update(trash(client, document.document_id, document.current_revision_id))
        if parser_fails:
            raise NotFoundError("Document not found")
        return ["Paused evidence"]

    with monkeypatch.context() as patched:
        patched.setattr(service, "_parse_pages", trash_then_parse)
        assert service.extract_text(document.document_id) is False
    stored = service.documents.get_document(document.document_id, include_deleted=True)
    assert stored.pdf_extraction_status == "pending"
    assert service.pending_extractions() == []
    restored = client.post(
        f"{url}/restore",
        json={
            "revision_id": document.current_revision_id,
            "expected_revision_id": trashed["current_revision_id"],
        },
        headers=headers("restore-parsing"),
    )
    assert restored.status_code == 200, restored.text
    assert service.pending_extractions() == [document.document_id]
    assert service.extract_text(document.document_id) is True


def test_pdf_trashed_after_extraction_commits_does_not_fail_the_worker(
    paused_pdf, monkeypatch: pytest.MonkeyPatch
) -> None:
    service, document = paused_pdf
    monkeypatch.setattr(service, "_parse_pages", lambda *_args: ["Paused evidence"])
    original = service.documents.get_document

    def trashed_once_ready(document_id: str, *, include_deleted: bool = False):
        current = original(document_id, include_deleted=include_deleted)
        if current.pdf_extraction_status == "ready":
            raise NotFoundError("Document not found")
        return current

    monkeypatch.setattr(service.documents, "get_document", trashed_once_ready)
    assert service.extract_text(document.document_id) is True


def test_pdf_scheduler_has_one_start_and_a_safe_close(paused_pdf) -> None:
    service, document = paused_pdf
    unused = PdfExtractionScheduler(service)
    asyncio.run(unused.close(timeout=1))
    with pytest.raises(RuntimeError, match="closed"):
        unused.start()

    scheduler = PdfExtractionScheduler(service)
    scheduler.start()
    scheduler.start()
    wait_until(lambda: service.pages(document.document_id))
    asyncio.run(scheduler.close(timeout=5))
    asyncio.run(scheduler.close(timeout=5))


def test_duplicated_pdf_waits_for_the_scheduler(client: TestClient, paused_pdf) -> None:
    service, document = paused_pdf
    duplicated = client.post(
        f"/api/v1/documents/{document.document_id}/duplicate",
        json={"expected_revision_id": document.current_revision_id},
        headers=headers("duplicate"),
    )
    assert duplicated.status_code == 201
    identifier = duplicated.json()["document_id"]
    assert service.documents.get_document(identifier).pdf_extraction_status == "pending"
    assert identifier in service.pending_extractions()


@pytest.fixture
def backups(client: TestClient):
    seed(client, "backed-up.md")
    return client.app.state.services.backups.manager


def test_corrupt_backup_is_never_published(backups, monkeypatch: pytest.MonkeyPatch) -> None:
    original = backups._archive_workspace

    def lose_files(captured_root, destination):
        shutil.rmtree(captured_root)
        captured_root.mkdir()
        original(captured_root, destination)

    monkeypatch.setattr(backups, "_archive_workspace", lose_files)
    with pytest.raises(ValidationError, match="does not match the database"):
        backups.create()
    assert list(backups.backup_root.iterdir()) == []


def test_backup_is_verified_before_it_is_visible_and_survives_later_failures(
    backups, monkeypatch: pytest.MonkeyPatch
) -> None:
    def interrupted() -> None:
        raise RuntimeError("stopped right after publishing")

    with monkeypatch.context() as patched:
        patched.setattr(backups, "_fsync_backup_root", interrupted)
        with pytest.raises(RuntimeError, match="right after publishing"):
            backups.create()
    (published,) = backups.list()
    assert published.verified_at is not None
    assert backups.verify(published.backup_id).valid


def test_unverified_backup_is_not_listed_or_fresh(client: TestClient, backups) -> None:
    client.app.state.services.readiness.settings.backups_enabled = True
    published = backups.create()
    freshness = lambda: client.get("/api/v1/readiness").json()["checks"]["backup_freshness"]  # noqa: E731
    assert freshness()["detail"] == "fresh"
    manifest = backups.backup_root / published.backup_id / "manifest.json"
    content = json.loads(manifest.read_text(encoding="utf-8"))
    manifest.write_text(json.dumps({**content, "verified_at": None}), encoding="utf-8")
    assert backups.list() == []
    assert freshness()["detail"] == "missing"
    assert backups.verify(published.backup_id).valid
    assert freshness()["detail"] == "fresh"


def test_concurrent_due_checks_create_one_backup(backups) -> None:
    together = threading.Barrier(3)

    def due():
        together.wait(5)
        return backups.create_if_due()

    with ThreadPoolExecutor(3) as pool:
        attempts = [pool.submit(due) for _ in range(3)]
        created = [attempt.result(20) for attempt in attempts]
    assert sum(backup is not None for backup in created) == 1
    assert len(backups.list()) == 1


@pytest.mark.parametrize("operation", ["verify", "restore"])
def test_backup_cannot_be_deleted_while_it_is_read(
    backups, tmp_path, monkeypatch: pytest.MonkeyPatch, operation: str
) -> None:
    backup_id = backups.create().backup_id
    original = backups._verify_artifacts
    reading, release = threading.Event(), threading.Event()

    def paused(*args):
        reading.set()
        assert release.wait(5)
        return original(*args)

    monkeypatch.setattr(backups, "_verify_artifacts", paused)

    def read() -> None:
        if operation == "verify":
            backups.verify(backup_id)
        else:
            backups.restore_to(
                backup_id,
                database_path=tmp_path / "restored" / "database.sqlite3",
                workspace_root=tmp_path / "restored" / "workspace",
            )

    with ThreadPoolExecutor(2) as pool:
        reader = pool.submit(read)
        assert reading.wait(5)
        deletion = pool.submit(backups.delete, backup_id)
        time.sleep(0.1)
        assert not deletion.done()
        release.set()
        reader.result(10)
        deletion.result(10)
    assert backups.list() == []


def test_retention_keeps_a_backup_created_under_an_older_reserved_id(backups) -> None:
    backups.retention_count = 2
    backups.create()
    newest = backups.create()
    delayed = "20000101T000000000000Z-00000001"
    assert backups.create(backup_id=delayed).backup_id == delayed
    assert {backup.backup_id for backup in backups.list()} == {delayed, newest.backup_id}


def test_manual_scan_recovers_readiness_after_a_failed_startup(settings: Settings) -> None:
    app = create_app(settings)
    reconciliation = app.state.services.reconciliation
    scan = reconciliation.scan

    def unavailable():
        raise MaterializationError("Workspace is not writable yet")

    reconciliation.scan = unavailable
    with TestClient(app) as client:

        def startup() -> dict:
            return client.get("/api/v1/readiness").json()["checks"]["startup_reconciliation"]

        assert startup() == {"ok": False, "detail": "failed"}
        with pytest.raises(MaterializationError):
            app.state.services.reconciliation.scan()
        assert startup()["detail"] == "failed"
        reconciliation.scan = scan
        assert client.post("/api/v1/reconciliation/scan").status_code == 200
        assert startup() == {"ok": True, "detail": "complete"}
        assert client.get("/api/v1/readiness").status_code == 200


def test_trashed_documents_do_not_hold_readiness_back(client: TestClient) -> None:
    document = seed(client, str(uuid4()) + ".md")
    with client.app.state.services.documents.database.transaction() as connection:
        connection.execute(
            "UPDATE documents SET materialization_state = 'pending', deleted = 1 "
            "WHERE document_id = ?",
            (document["document_id"],),
        )
    check = client.get("/api/v1/readiness").json()["checks"]["pending_materializations"]
    assert check == {"ok": True, "detail": "none", "count": 0}
