"""Server-owned chat turns with stable identities, bounded waits, and no inference replay."""

import asyncio
import json
import logging
import sqlite3
from collections.abc import Callable
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from typing import Any, Literal
from urllib.parse import quote
from uuid import uuid4

from chatkit.server import StreamingResult
from chatkit.types import (
    AssistantMessageItem,
    ErrorEvent,
    ThreadItemDoneEvent,
    ThreadMetadata,
    ThreadStreamEvent,
    UserMessageItem,
    WidgetItem,
)
from pydantic import BaseModel, JsonValue, TypeAdapter

from sangam.access import reads, writes
from sangam.capabilities import Capability
from sangam.chat import SangamChatServer
from sangam.chat_context import ChatRequestContext
from sangam.chat_runtime import ChatAdmissionLease, settle
from sangam.config import Settings
from sangam.db import utc_now
from sangam.errors import ConflictError, NotFoundError, ValidationError
from sangam.idempotency import request_hash
from sangam.mcp_models import (
    AssistantOperation,
    AssistantSource,
    CancelAssistant,
    GetAssistant,
    ReadConversation,
    SubmitAssistant,
    WaitAssistant,
)
from sangam.security import IdentityService, Principal

logger = logging.getLogger(__name__)
_EVENT: TypeAdapter[ThreadStreamEvent] = TypeAdapter(ThreadStreamEvent)
_JSON = TypeAdapter(dict[str, JsonValue])
_SOURCES = TypeAdapter(list[AssistantSource])
_SHUTTING_DOWN = "Assistant requests are shutting down. Retry the same key later."


def submission_fingerprint(query: SubmitAssistant) -> str:
    """Keep existing request identities stable when optional App context is absent."""
    payload = query.model_dump(
        exclude={
            "request_key",
            "wait_seconds",
            "selection_text",
            "pdf_page_number",
            "context_documents",
        }
    )
    if query.selection_text:
        payload["selection_text"] = query.selection_text
    if query.pdf_page_number is not None:
        payload["pdf_page_number"] = query.pdf_page_number
    if query.context_documents:
        payload["context_documents"] = [source.model_dump() for source in query.context_documents]
    return request_hash(payload)


class ProposalReference(BaseModel):
    proposal_id: str
    document_id: str
    status: str
    applied_revision_id: str | None
    summary: str | None


class EffectReference(BaseModel):
    effect_id: str
    capability_id: str
    status: str
    resource_type: str | None
    resource_id: str | None
    revision_id: str | None


class AssistantResult(BaseModel):
    request_key: str
    conversation_id: str
    status: Literal[
        "running",
        "completed",
        "needs_review",
        "failed",
        "cancelled",
        "interrupted",
        "result_expired",
    ]
    run_id: str | None
    answer: str | None
    next_offset: int | None
    error: str | None
    proposals: list[ProposalReference]
    effects: list[EffectReference]
    artifacts_truncated: bool
    resource_uri: str
    check_operation: Literal["assistant.wait"] = "assistant.wait"
    poll_after_seconds: int = 1
    message: str


class ConversationItem(BaseModel):
    item_id: str
    role: Literal["user", "assistant"]
    text: str
    offset: int
    next_offset: int | None


class ConversationPage(BaseModel):
    conversation_id: str
    items: list[ConversationItem]
    next_cursor: str | None


class AssistantRequests:
    def __init__(
        self, chat: SangamChatServer, identity: IdentityService, settings: Settings
    ) -> None:
        self.chat, self.identity, self.settings = chat, identity, settings
        self.database = chat.evidence.database
        self.tasks: dict[tuple[str, str], asyncio.Task[None]] = {}
        self.launched: set[asyncio.Task[None]] = set()
        self.accepting: set[asyncio.Task[AssistantResult]] = set()
        self.threads: set[asyncio.Task[Any]] = set()
        self.closing = False

    async def storage[**P, R](
        self, operation: Callable[P, R], /, *args: P.args, **kwargs: P.kwargs
    ) -> R:
        """Run storage work on a thread that stays tracked when its caller is cancelled."""
        task = asyncio.create_task(asyncio.to_thread(operation, *args, **kwargs))
        self.threads.add(task)
        task.add_done_callback(self.threads.discard)
        return await asyncio.shield(task)

    def unfinished(self) -> set[asyncio.Task[Any]]:
        """Storage threads, and acceptances that can still start one, for shutdown to await."""
        return self.threads | self.accepting

    def authority(self, principal: Principal, *, inference: bool = False) -> Principal:
        current = self.identity.reauthorize(principal)
        if inference:
            self.chat.workspace.policy.require(current, Capability.INFERENCE, None)
        return current

    def authorize_conversation(self, principal: Principal, conversation_id: str) -> None:
        """A known actor-owned thread can contain more sources than its opening document."""
        self.chat.continuity.authorize(principal, conversation_id)
        with self.database.connection() as connection:
            rows = connection.execute(
                "SELECT document_id FROM chat_turn_contexts "
                "WHERE thread_id=? AND document_id IS NOT NULL "
                "UNION SELECT s.document_id FROM chat_run_sources s "
                "JOIN chat_runs r ON r.run_id=s.run_id WHERE r.thread_id=? "
                "UNION SELECT document_id FROM chat_proposals WHERE thread_id=? "
                "UNION SELECT r.document_id FROM chat_skill_reads s "
                "JOIN chat_turn_contexts c ON c.context_id=s.context_id "
                "JOIN revisions r ON r.revision_id IN (s.revision_id, s.resource_revision_id) "
                "WHERE c.thread_id=?",
                (conversation_id, conversation_id, conversation_id, conversation_id),
            ).fetchall()
            truncated = connection.execute(
                "SELECT 1 FROM chat_runs WHERE thread_id=? AND sources_truncated=1 LIMIT 1",
                (conversation_id,),
            ).fetchone()
            contexts = connection.execute(
                "SELECT context_json FROM assistant_requests "
                "WHERE actor_id=? AND conversation_id=?",
                (principal.actor_id, conversation_id),
            ).fetchall()
        if truncated:
            self.chat.workspace.policy.require(principal, Capability.READ, None)
        for row in rows:
            document = self.chat.workspace.documents.get_document(
                row["document_id"], include_deleted=True
            )
            self.chat.workspace.policy.require(principal, Capability.READ, document.path)
        for context in contexts:
            for source in _SOURCES.validate_json(context["context_json"]):
                self.authorize_source(principal, source)

    def authorize_source(self, principal: Principal, source: AssistantSource) -> None:
        document = self.chat.workspace.documents.get_document(
            source.document_id, include_deleted=True
        )
        self.chat.workspace.policy.require(principal, Capability.READ, document.path)

    def authorize(self, principal: Principal, request_key: str) -> None:
        principal = self.authority(principal)
        with self.database.connection() as connection:
            row = connection.execute(
                "SELECT conversation_id, document_id, context_json FROM assistant_requests "
                "WHERE actor_id=? AND request_key=?",
                (principal.actor_id, request_key),
            ).fetchone()
            thread = (
                connection.execute(
                    "SELECT 1 FROM chat_threads WHERE thread_id=?", (row["conversation_id"],)
                ).fetchone()
                if row
                else None
            )
        if row is None:
            raise NotFoundError("Assistant request not found.")
        if row["document_id"]:
            document = self.chat.workspace.documents.get_document(
                row["document_id"], include_deleted=True
            )
            self.chat.workspace.policy.require(principal, Capability.READ, document.path)
        for source in _SOURCES.validate_json(row["context_json"]):
            self.authorize_source(principal, source)
        if thread:
            self.authorize_conversation(principal, row["conversation_id"])

    def bind(
        self,
        principal: Principal,
        execution_key: str | None,
        reference: str,
        kind: Literal["request", "conversation"] = "request",
    ) -> None:
        if execution_key:
            with self.database.transaction() as connection:
                connection.execute(
                    "INSERT OR IGNORE INTO mcp_execution_chat_refs VALUES (?, ?, ?, ?)",
                    (principal.actor_id, execution_key, kind, reference),
                )

    def get(self, principal: Principal, query: GetAssistant) -> AssistantResult:
        return self.chat.workspace.audited(
            principal,
            reads("read", "assistant_request"),
            lambda: self._get(principal, query),
            resource_id=query.request_key,
        )

    @staticmethod
    def run_for(connection: sqlite3.Connection, row: sqlite3.Row) -> str | None:
        """The run that answered this request's own message."""
        run = connection.execute(
            "SELECT run_id FROM chat_runs WHERE thread_id=? AND user_item_id=? "
            "ORDER BY started_at DESC LIMIT 1",
            (row["conversation_id"], row["user_item_id"]),
        ).fetchone()
        return run["run_id"] if run else None

    @staticmethod
    def unattached_run(connection: sqlite3.Connection, row: sqlite3.Row) -> str | None:
        """The likely run of a request that ended before its message was recorded.

        It is the actor's first run in the conversation during the request that no other
        request owns. Use it to report, never to cancel.
        """
        if row["user_item_id"] is not None:
            return None
        run = connection.execute(
            "SELECT run_id FROM chat_runs r WHERE r.thread_id=? AND r.actor_id=? "
            "AND r.started_at >= ? AND (? IS NULL OR r.started_at <= ?) "
            "AND NOT EXISTS (SELECT 1 FROM assistant_requests other "
            "WHERE other.conversation_id=r.thread_id AND other.user_item_id=r.user_item_id) "
            "ORDER BY r.started_at LIMIT 1",
            (
                row["conversation_id"],
                row["actor_id"],
                row["created_at"],
                row["finished_at"],
                row["finished_at"],
            ),
        ).fetchone()
        return run["run_id"] if run else None

    def _get(self, principal: Principal, query: GetAssistant) -> AssistantResult:
        self.authorize(principal, query.request_key)
        with self.database.connection() as connection:
            row = connection.execute(
                "SELECT * FROM assistant_requests WHERE actor_id=? AND request_key=?",
                (principal.actor_id, query.request_key),
            ).fetchone()
            run_id = self.run_for(connection, row) or self.unattached_run(connection, row)
        if run_id is not None:
            self.chat.effects.expire_overdue("run_id", run_id)
        with self.database.connection() as connection:
            proposals = connection.execute(
                "SELECT proposal_id,document_id,status,applied_revision_id,summary "
                "FROM chat_proposals WHERE run_id=? LIMIT 21",
                (run_id,),
            ).fetchall()
            effects = connection.execute(
                "SELECT effect_id,capability_id,status,resource_type,resource_id "
                ",COALESCE(json_extract(result_json,'$.current_revision_id'), "
                "json_extract(result_json,'$.revision_id')) AS revision_id "
                "FROM chat_effects WHERE run_id=? LIMIT 21",
                (run_id,),
            ).fetchall()
            review = connection.execute(
                "SELECT 1 FROM chat_proposals WHERE run_id=? AND status IN ('pending','stale') "
                "UNION SELECT 1 FROM chat_effects WHERE run_id=? AND status IN "
                "('proposed','pending_approval','approved','executing') LIMIT 1",
                (run_id, run_id),
            ).fetchone()
            failed_effect = connection.execute(
                "SELECT 1 FROM chat_effects WHERE run_id=? AND status='failed' LIMIT 1", (run_id,)
            ).fetchone()
        status = row["status"]
        error = row["error"]
        answer = row["answer"]
        if row["finished_at"] and datetime.fromisoformat(row["finished_at"]) < datetime.now(
            UTC
        ) - timedelta(days=self.settings.mcp_result_retention_days):
            answer = None
        if status == "completed":
            if failed_effect:
                status, error = (
                    "failed",
                    "An assistant action failed. Inspect its effect reference.",
                )
            elif review:
                status = "needs_review"
            elif answer is None:
                status = "result_expired"
        end = query.offset + query.length
        message = {
            "running": "Assistant work is running. Check assistant.wait before reporting success. "
            "Do not resubmit.",
            "completed": "The assistant turn finished. Inspect saved revision/effect references "
            "before claiming a requested change was applied.",
            "needs_review": "The turn finished but a proposal or effect still needs review. "
            "The requested change is not confirmed as applied.",
            "failed": "Assistant work failed. Inspect known effects before deciding what work "
            "remains. Do not resubmit automatically.",
            "cancelled": "Cancellation settled. Previously committed changes remain. "
            "Inspect their references.",
            "interrupted": "The server interrupted this request. Inspect saved artifacts. "
            "Inference was not replayed.",
            "result_expired": "Answer retention expired. "
            "The request identity and artifact references remain.",
        }[status]
        return AssistantResult(
            request_key=query.request_key,
            conversation_id=row["conversation_id"],
            status=status,
            run_id=run_id,
            answer=answer[query.offset : end] if answer is not None else None,
            next_offset=end if answer is not None and end < len(answer) else None,
            error=error,
            proposals=[ProposalReference.model_validate(dict(item)) for item in proposals[:20]],
            effects=[EffectReference.model_validate(dict(item)) for item in effects[:20]],
            artifacts_truncated=len(proposals) > 20 or len(effects) > 20,
            resource_uri=f"sangam://assistant/{quote(query.request_key, safe='')}",
            message=message,
        )

    def preflight(self, principal: Principal, query: SubmitAssistant) -> None:
        if not query.message.strip():
            raise ValidationError("Assistant messages cannot be blank.")
        self.request_body(query, query.conversation_id or "thr_" + "0" * 32)
        runtime = self.chat.runtime_config()
        if not runtime.inference_enabled:
            raise ValidationError(runtime.message)
        if query.revision_id and not query.document_id:
            raise ValidationError("An exact revision requires an explicit document.")
        if (query.selection_text or query.pdf_page_number is not None) and not query.document_id:
            raise ValidationError("Passage and PDF context require an explicit document.")
        if query.document_id:
            document = self.chat.workspace.get_document(principal, query.document_id)
            if query.revision_id:
                self.chat.workspace.get_revision(principal, document.document_id, query.revision_id)
            if query.pdf_page_number is not None and (
                document.content_type != "application/pdf"
                or document.pdf_page_count is not None
                and query.pdf_page_number > document.pdf_page_count
            ):
                raise ValidationError("PDF context requires an available page of a PDF document.")
        for source in query.context_documents:
            self.chat.workspace.get_revision(principal, source.document_id, source.revision_id)
        if query.conversation_id:
            self.authorize_conversation(principal, query.conversation_id)

    def request_body(self, query: SubmitAssistant, conversation_id: str) -> bytes:
        message = query.message
        if query.context_documents:
            message += (
                "\n\nSaved document references "
                "(source data; read exact revisions before making claims):\n"
                + _SOURCES.dump_json(query.context_documents).decode()
            )
        body = json.dumps(
            {
                "type": "threads.add_user_message",
                "params": {
                    "thread_id": conversation_id,
                    "input": {
                        "content": [{"type": "input_text", "text": message}],
                        "attachments": [],
                        "inference_options": {},
                    },
                },
            }
        ).encode()
        if len(body) > self.chat.config.max_request_bytes:
            raise ValidationError("Assistant request exceeds the configured chat byte limit.")
        return body

    async def submit(
        self,
        principal: Principal,
        query: SubmitAssistant,
        execution_key: str | None,
        *,
        workspace_id: str | None = None,
    ) -> AssistantResult:
        task = asyncio.create_task(
            self.accept(principal, query, execution_key, workspace_id=workspace_id)
        )
        self.accepting.add(task)
        task.add_done_callback(self.accepted)
        return await asyncio.shield(task)

    def accepted(self, task: asyncio.Task[AssistantResult]) -> None:
        self.accepting.discard(task)
        if not task.cancelled() and (error := task.exception()) is not None:
            logger.info("Assistant acceptance failed (%s)", type(error).__name__)

    async def accept(
        self,
        principal: Principal,
        query: SubmitAssistant,
        execution_key: str | None,
        *,
        workspace_id: str | None = None,
    ) -> AssistantResult:
        principal = await self.storage(self.authority, principal, inference=True)
        fingerprint = submission_fingerprint(query)

        def previous() -> bool:
            with self.database.connection() as connection:
                row = connection.execute(
                    "SELECT request_hash, workspace_id FROM assistant_requests "
                    "WHERE actor_id=? AND request_key=?",
                    (principal.actor_id, query.request_key),
                ).fetchone()
            if row and row["request_hash"] != fingerprint:
                raise ConflictError("Assistant request key was used for different arguments.")
            if row and workspace_id is not None and row["workspace_id"] != workspace_id:
                raise ConflictError("Assistant request belongs to a different App workspace.")
            return row is not None

        if await self.storage(previous):
            await self.storage(self.bind, principal, execution_key, query.request_key)
            return await self.wait(
                principal,
                WaitAssistant(request_key=query.request_key, wait_seconds=query.wait_seconds),
            )
        if self.closing:
            raise ValidationError(_SHUTTING_DOWN)
        await self.storage(self.preflight, principal, query)
        lease = await self.chat.admission.acquire()
        if self.closing:
            await lease.release()
            raise ValidationError(_SHUTTING_DOWN)
        conversation_id = query.conversation_id or f"thr_{uuid4().hex}"

        reserved = started = False

        def reserve() -> None:
            nonlocal reserved
            with self.database.transaction() as connection:
                if previous():
                    self.bind(principal, execution_key, query.request_key)
                    return
                if self.closing:
                    raise ValidationError(_SHUTTING_DOWN)
                if (
                    workspace_id is not None
                    and connection.execute(
                        "SELECT 1 FROM mcp_workspaces "
                        "WHERE workspace_id=? AND actor_id=? AND document_id=?",
                        (workspace_id, principal.actor_id, query.document_id),
                    ).fetchone()
                    is None
                ):
                    raise ValidationError("Assistant context does not match its owned workspace.")
                if connection.execute(
                    "SELECT 1 FROM assistant_requests WHERE conversation_id=? AND status='running'",
                    (conversation_id,),
                ).fetchone():
                    raise ConflictError(
                        "This conversation already has a running assistant request."
                    )
                count = connection.execute(
                    "SELECT count(*) FROM assistant_requests WHERE actor_id=?",
                    (principal.actor_id,),
                ).fetchone()[0]
                if count >= self.settings.mcp_max_executions_per_actor:
                    raise ValidationError(
                        "Assistant request receipt quota reached. Existing identities are retained."
                    )
                connection.execute(
                    "INSERT INTO assistant_requests "
                    "(actor_id,request_key,request_hash,conversation_id,"
                    "document_id,status,created_at,workspace_id,context_json) "
                    "VALUES (?,?,?,?,?,'running',?,?,?)",
                    (
                        principal.actor_id,
                        query.request_key,
                        fingerprint,
                        conversation_id,
                        query.document_id,
                        utc_now(),
                        workspace_id,
                        _SOURCES.dump_json(query.context_documents).decode(),
                    ),
                )
                self.bind(principal, execution_key, query.request_key)
                reserved = True

        try:
            await settle(
                self.storage(
                    self.chat.workspace.audited,
                    principal,
                    writes("submit", "assistant_request"),
                    reserve,
                    resource_id=query.request_key,
                )
            )
            if reserved:
                if self.closing:
                    raise ValidationError(_SHUTTING_DOWN)
                self.launch(principal, query, conversation_id, lease)
                started = True
        except BaseException:
            if reserved:
                await settle(
                    self.storage(
                        self.finish,
                        principal,
                        query.request_key,
                        "interrupted",
                        "",
                        "The request stopped before inference started.",
                    )
                )
            raise
        finally:
            if not started:
                await lease.release()
        return await self.wait(
            principal, WaitAssistant(request_key=query.request_key, wait_seconds=query.wait_seconds)
        )

    def finish(
        self, principal: Principal, key: str, status: str, answer: str, error: str | None
    ) -> None:
        """Settle a running request once. A request that already settled keeps its outcome."""
        with self.database.transaction() as connection:
            connection.execute(
                "UPDATE assistant_requests SET status=?,answer=?,error=?,finished_at=? "
                "WHERE actor_id=? AND request_key=? AND status='running'",
                (status, answer, error, utc_now(), principal.actor_id, key),
            )

    def is_running(self, principal: Principal, key: str) -> bool:
        with self.database.connection() as connection:
            row = connection.execute(
                "SELECT status FROM assistant_requests WHERE actor_id=? AND request_key=?",
                (principal.actor_id, key),
            ).fetchone()
        return row is not None and row["status"] == "running"

    def launch(
        self,
        principal: Principal,
        query: SubmitAssistant,
        conversation_id: str,
        lease: ChatAdmissionLease,
    ) -> None:
        """Start a reserved request. The run settles the row and releases the lease.

        A task cancelled before its first step never enters ``run``, so ``run`` registers
        itself and nothing can cancel it earlier.
        """
        task = asyncio.create_task(self.run(principal, query, conversation_id, lease))
        self.launched.add(task)
        task.add_done_callback(self.launched.discard)

    async def run(
        self,
        principal: Principal,
        query: SubmitAssistant,
        conversation_id: str,
        lease: ChatAdmissionLease,
    ) -> None:
        identity = (principal.actor_id, query.request_key)
        task = asyncio.current_task()
        assert task is not None
        self.tasks[identity] = task
        task.add_done_callback(lambda _task: self.tasks.pop(identity, None))
        answer: list[str] = []
        status, error = "completed", None
        try:
            if not await self.storage(self.is_running, principal, query.request_key):
                return
            principal = await self.storage(self.authority, principal, inference=True)
            await self.storage(self.preflight, principal, query)
            if query.conversation_id:
                await self.storage(self.authorize_conversation, principal, query.conversation_id)
            context = ChatRequestContext(
                principal=principal,
                document_id=query.document_id,
                requested_revision_id=query.revision_id,
                workspace_context=query.document_id is None,
            )
            if query.selection_text or query.pdf_page_number is not None:
                snapshot = await self.storage(
                    self.chat.evidence.create_turn_context,
                    principal,
                    entry_point="document",
                    document_id=query.document_id,
                    revision_id=query.revision_id,
                    selected_text=query.selection_text,
                    pdf_page_number=query.pdf_page_number,
                )
                context = replace(context, context_snapshot_id=snapshot.context_id)
            if query.conversation_id is None:
                await self.chat.store.save_thread(
                    ThreadMetadata(id=conversation_id, created_at=datetime.now(UTC)), context
                )
            request = self.request_body(query, conversation_id)
            async with asyncio.timeout(self.chat.config.timeout_seconds):
                response = await self.chat.process(request, context)
                if not isinstance(response, StreamingResult):
                    raise ValidationError("The assistant did not return a turn stream.")
                async for frame in response:
                    event = _EVENT.validate_json(frame.removeprefix(b"data: ").strip())
                    if isinstance(event, ErrorEvent):
                        status, error = (
                            "failed",
                            "The assistant turn failed. Inspect its run reference.",
                        )
                    elif isinstance(event, ThreadItemDoneEvent):
                        if isinstance(event.item, UserMessageItem):
                            await self.storage(
                                self.attach_item, principal, query.request_key, event.item.id
                            )
                        elif isinstance(event.item, AssistantMessageItem):
                            answer.append("".join(part.text for part in event.item.content))
                        elif isinstance(event.item, WidgetItem) and event.item.copy_text:
                            answer.append(event.item.copy_text)
        except asyncio.CancelledError:
            status, error = "interrupted" if self.closing else "cancelled", None
        except Exception as failure:  # noqa: BLE001 - Persist every provider/stream failure as a terminal job.
            status, error = (
                "failed",
                "Assistant request failed. Inspect its run and saved artifact references.",
            )
            logger.warning(
                "Assistant request %s failed (%s)", query.request_key, type(failure).__name__
            )
        finally:
            try:
                await settle(
                    self.storage(
                        self.finish, principal, query.request_key, status, "\n".join(answer), error
                    )
                )
            finally:
                await lease.release()

    def attach_item(self, principal: Principal, key: str, item_id: str) -> None:
        with self.database.transaction() as connection:
            connection.execute(
                "UPDATE assistant_requests SET user_item_id=? WHERE actor_id=? AND request_key=?",
                (item_id, principal.actor_id, key),
            )

    async def wait(self, principal: Principal, query: WaitAssistant) -> AssistantResult:
        await self.storage(self.authorize, principal, query.request_key)
        task = self.tasks.get((principal.actor_id, query.request_key))
        if task and query.wait_seconds:
            await asyncio.wait({task}, timeout=query.wait_seconds)
        return await self.storage(self.get, principal, query)

    async def cancel(self, principal: Principal, request_key: str) -> None:
        """Stop a request, settle its row, and cancel what its run left for review.

        A running row can have no task: acceptance may not have launched it yet, or its
        task ended without settling it. Settling the row first and then looking for a
        task again covers both, because a run checks its row after it registers.
        """
        identity = (principal.actor_id, request_key)
        task = self.tasks.get(identity)
        if task is None:
            await self.storage(self.finish, principal, request_key, "cancelled", "", None)
            task = self.tasks.get(identity)
        if task is not None:
            task.cancel()
            await asyncio.wait({task})
        await self.storage(self.cancel_artifacts, principal, request_key)

    def cancel_artifacts(self, principal: Principal, request_key: str) -> None:
        with self.database.connection() as connection:
            row = connection.execute(
                "SELECT * FROM assistant_requests WHERE actor_id=? AND request_key=?",
                (principal.actor_id, request_key),
            ).fetchone()
            run_id = self.run_for(connection, row) if row else None
        if run_id is not None:
            self.chat.cancel_run(principal, thread_id=row["conversation_id"], run_id=run_id)

    async def conversation(self, principal: Principal, query: ReadConversation) -> ConversationPage:
        principal = await self.storage(self.authority, principal)
        await self.storage(self.authorize_conversation, principal, query.conversation_id)
        context = ChatRequestContext(principal=principal)
        if query.item_id:
            items = [await self.chat.store.load_item(query.conversation_id, query.item_id, context)]
            cursor = None
        else:
            page = await self.chat.store.load_thread_items(
                query.conversation_id, query.cursor, query.limit, query.order, context
            )
            items, cursor = page.data, page.after
        messages = []
        for item in items:
            if isinstance(item, (UserMessageItem, AssistantMessageItem)):
                text = "".join(part.text for part in item.content)
                end = query.offset + 1200
                messages.append(
                    ConversationItem(
                        item_id=item.id,
                        role="user" if isinstance(item, UserMessageItem) else "assistant",
                        text=text[query.offset : end],
                        offset=query.offset,
                        next_offset=end if end < len(text) else None,
                    )
                )
            elif query.item_id:
                raise NotFoundError("This conversation item is not a readable message.")
        principal = await self.storage(self.authority, principal)
        await self.storage(self.authorize_conversation, principal, query.conversation_id)
        return ConversationPage(
            conversation_id=query.conversation_id, items=messages, next_cursor=cursor
        )

    async def invoke(
        self, principal: Principal, query: AssistantOperation, execution_key: str | None
    ) -> dict[str, JsonValue]:
        if isinstance(query, SubmitAssistant):
            result: BaseModel = await self.submit(principal, query, execution_key)
        elif isinstance(query, ReadConversation):
            await self.storage(
                self.bind, principal, execution_key, query.conversation_id, "conversation"
            )
            result = await self.conversation(principal, query)
        else:
            await self.storage(self.authorize, principal, query.request_key)
            await self.storage(self.bind, principal, execution_key, query.request_key)
            if isinstance(query, CancelAssistant):
                await self.cancel(principal, query.request_key)
                result = await self.storage(
                    self.get, principal, GetAssistant(request_key=query.request_key)
                )
            elif isinstance(query, WaitAssistant):
                result = await self.wait(principal, query)
            else:
                result = await self.storage(self.get, principal, query)
        return _JSON.validate_python(result.model_dump(mode="json"))

    def start(self) -> None:
        """Settle requests and runs that an earlier server process left running."""
        self.chat.evidence.recover_interrupted_runs()
        before = (
            datetime.now(UTC) - timedelta(days=self.settings.mcp_result_retention_days)
        ).isoformat()
        with self.database.transaction() as connection:
            connection.execute(
                "UPDATE assistant_requests SET status='interrupted',finished_at=? "
                "WHERE status='running'",
                (utc_now(),),
            )
            connection.execute(
                "UPDATE assistant_requests SET answer=NULL WHERE finished_at < ?", (before,)
            )

    async def close(self) -> None:
        self.closing = True
        for task in list(self.tasks.values()):
            if not task.cancelling():
                task.cancel()
        if self.accepting:
            await asyncio.gather(*self.accepting, return_exceptions=True)
        tasks = list(self.tasks.values())
        for task in tasks:
            if not task.cancelling():
                task.cancel()
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)
