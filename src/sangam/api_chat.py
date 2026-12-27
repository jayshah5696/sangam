from __future__ import annotations

import asyncio
from collections.abc import Callable, Mapping
from typing import Annotated, Literal
from urllib.parse import unquote, urlsplit
from uuid import uuid4

from chatkit.server import NonStreamingResult, StreamingResult
from fastapi import APIRouter, Depends, Header, Query, Request, Response, status
from fastapi.responses import JSONResponse, StreamingResponse
from starlette.responses import ContentStream
from starlette.types import Receive, Scope, Send

from sangam.access import writes
from sangam.chat import SangamChatServer
from sangam.chat_context import ChatRequestContext
from sangam.chat_continuity import HistoryPage, HistorySearch, TaskCorrection, TaskState
from sangam.chat_profiles import (
    MemoryChange,
    MemoryEntry,
    MemoryPage,
    MemorySearch,
    ProfileContext,
    ProfileEntry,
    UpdateProfile,
)
from sangam.chat_runtime import ChatAdmissionLease, read_limited_body
from sangam.chat_skills import RegisterSkillRequest, SkillSummary
from sangam.errors import NotFoundError, ServiceUnavailableError, ValidationError
from sangam.provider_connections import ProviderConnection as ResolvedProviderConnection
from sangam.schemas import (
    AcknowledgeChatEffectsRequest,
    ApplyChatProposal,
    ChatAgentSettings,
    ChatEffect,
    ChatEffectDecision,
    ChatEffectDecisionResult,
    ChatEffectsAcknowledgementResult,
    ChatEffectsSummary,
    ChatModelSelectionUpdate,
    ChatModelSettings,
    ChatProposal,
    ChatProposalStatus,
    ChatRuntimeConfig,
    ChatTurnContext,
    CreateChatTurnContext,
    CreateProviderConnection,
    DismissChatProposal,
    ProviderConnection,
    ProviderConnectionTest,
    UpdateChatAgentSettings,
    UpdateProviderConnection,
)
from sangam.security import Principal

PrincipalResolver = Callable[..., Principal]


def create_chat_router(
    *,
    chat: SangamChatServer,
    resolve_principal: PrincipalResolver,
    require_administrator: PrincipalResolver,
) -> APIRouter:
    router = APIRouter(prefix="/api/v1", tags=["chat"])
    principal_dependency = Depends(resolve_principal)
    admin_dependency = Depends(require_administrator)

    @router.get("/chat/threads/{thread_id}/task", response_model=TaskState)
    def get_task(thread_id: str, principal: Principal = principal_dependency) -> TaskState:
        return chat.continuity.get(principal, thread_id)

    @router.put("/chat/threads/{thread_id}/task", response_model=TaskState)
    def correct_task(
        thread_id: str,
        body: TaskCorrection,
        key: str | None = Header(default=None, alias="Idempotency-Key"),
        principal: Principal = principal_dependency,
    ) -> TaskState:
        if body.thread_id != thread_id:
            raise ValidationError("Task correction must target this conversation")
        return chat.continuity.correct(principal, key or str(uuid4()), body)

    @router.get("/chat/history", response_model=HistoryPage)
    def search_history(
        query: str = Query(min_length=1, max_length=200),
        project_id: str | None = Query(default=None, max_length=200),
        offset: int = Query(default=0, ge=0, le=10000),
        principal: Principal = principal_dependency,
    ) -> HistoryPage:
        return chat.continuity.search(
            principal, HistorySearch(query=query, project_id=project_id, offset=offset)
        )

    @router.get("/chat/threads/{thread_id}/messages/{item_id}", response_model=HistoryPage)
    def read_history(
        thread_id: str,
        item_id: str,
        offset: int = Query(default=0, ge=0, le=1000000),
        principal: Principal = principal_dependency,
    ) -> HistoryPage:
        return chat.continuity.read(principal, thread_id, item_id, offset)

    @router.get("/chat/memory", response_model=MemoryPage)
    def get_memory(
        project_id: str | None = Query(default=None, min_length=1, max_length=200),
        query: str = Query(default="", max_length=200),
        offset: int = Query(default=0, ge=0, le=10000),
        principal: Principal = admin_dependency,
    ) -> MemoryPage:
        return chat.profiles.list_memory(
            principal, MemorySearch(project_id=project_id, query=query, offset=offset)
        )

    @router.put("/chat/memory", response_model=MemoryEntry)
    def change_memory(
        body: MemoryChange,
        key: str | None = Header(default=None, alias="Idempotency-Key"),
        principal: Principal = admin_dependency,
    ) -> MemoryEntry:
        return chat.profiles.change_memory(principal, key or str(uuid4()), body)

    @router.get("/chat/profile", response_model=ProfileContext)
    def get_profile(
        project_id: str | None = Query(default=None, min_length=1, max_length=200),
        thread_id: str | None = Query(default=None, min_length=1, max_length=200),
        principal: Principal = principal_dependency,
    ) -> ProfileContext:
        if thread_id:
            chat.proposals.repository.require_thread_owner(thread_id, principal)
            applied = chat.profiles.latest(principal, thread_id)
            return applied if applied is not None else ProfileContext(entries=[])
        return chat.profiles.resolve(ChatRequestContext(principal=principal, project_id=project_id))

    @router.put("/chat/profile", response_model=ProfileEntry)
    def update_profile(
        body: UpdateProfile,
        key: str | None = Header(default=None, alias="Idempotency-Key"),
        principal: Principal = admin_dependency,
    ) -> ProfileEntry:
        return chat.profiles.update(principal, key or str(uuid4()), body)

    @router.get("/chat/config", response_model=ChatRuntimeConfig)
    def runtime_config(
        request: Request,
        origin: str | None = Header(default=None),
        _principal: Principal = principal_dependency,
    ) -> ChatRuntimeConfig:
        return chat.runtime_config(request_is_loopback=_request_is_loopback(request, origin))

    @router.get("/chat/models", response_model=ChatModelSettings)
    def get_models(_principal: Principal = principal_dependency) -> ChatModelSettings:
        return chat.model_catalog.as_schema()

    @router.put("/chat/models", response_model=ChatModelSettings)
    def update_models(
        body: ChatModelSelectionUpdate,
        _principal: Principal = admin_dependency,
    ) -> ChatModelSettings:
        return chat.model_catalog.update(
            expected_version=body.expected_version,
            workspace_enabled=body.workspace_enabled,
            autonomy_mode=body.autonomy_mode,
            default_model=body.default_model,
            enabled_models=body.enabled_models,
            unknown_model_overrides=body.unknown_model_overrides,
        )

    @router.post("/chat/models/refresh", response_model=ChatModelSettings)
    def refresh_models(_principal: Principal = admin_dependency) -> ChatModelSettings:
        return chat.model_catalog.refresh("openrouter")

    @router.post(
        "/chat/connections/{connection_id}/models/refresh",
        response_model=ChatModelSettings,
    )
    def refresh_connection_models(
        connection_id: str, _principal: Principal = admin_dependency
    ) -> ChatModelSettings:
        return chat.model_catalog.refresh(connection_id)

    @router.get("/chat/agent-settings", response_model=ChatAgentSettings)
    def get_chat_agent_settings(_principal: Principal = admin_dependency) -> ChatAgentSettings:
        """Read whether the workspace agent is on, its effort and step limit, and web research."""
        return chat.agent_settings()

    @router.put("/chat/agent-settings", response_model=ChatAgentSettings)
    def update_chat_agent_settings(
        body: UpdateChatAgentSettings, principal: Principal = admin_dependency
    ) -> ChatAgentSettings:
        """Change chat agent settings. Null follows the server default."""
        return chat.workspace.audited(
            principal,
            writes("update", "chat_agent_settings"),
            lambda: chat.update_agent_settings(body),
            resource_id="workspace",
        )

    @router.get("/chat/connections", response_model=list[ProviderConnection])
    def list_connections(
        _principal: Principal = principal_dependency,
    ) -> list[ProviderConnection]:
        return [_connection_schema(item) for item in chat.provider_connections.list()]

    @router.post("/chat/connections", response_model=ProviderConnection, status_code=201)
    def create_connection(
        body: CreateProviderConnection,
        principal: Principal = admin_dependency,
    ) -> ProviderConnection:
        result = chat.workspace.audited(
            principal,
            writes("create", "provider_connection"),
            lambda: chat.provider_connections.create(**body.model_dump()),
            resource_id=body.connection_id,
        )
        return _connection_schema(result)

    @router.put("/chat/connections/{connection_id}", response_model=ProviderConnection)
    def update_connection(
        connection_id: str,
        body: UpdateProviderConnection,
        principal: Principal = admin_dependency,
    ) -> ProviderConnection:
        result = chat.workspace.audited(
            principal,
            writes("update", "provider_connection"),
            lambda: chat.provider_connections.update(connection_id, **body.model_dump()),
            resource_id=connection_id,
        )
        return _connection_schema(result)

    @router.post("/chat/connections/{connection_id}/test", response_model=ProviderConnectionTest)
    def test_connection(
        connection_id: str,
        principal: Principal = admin_dependency,
    ) -> ProviderConnectionTest:
        connection, models = chat.workspace.audited(
            principal,
            writes("test", "provider_connection"),
            lambda: chat.provider_connections.test(connection_id),
            resource_id=connection_id,
        )
        return ProviderConnectionTest(
            connection=_connection_schema(connection),
            discovered_models=len(models),
            message=f"Connected and discovered {len(models)} models.",
        )

    @router.post(
        "/chatkit",
        description="ChatKit transport with streaming byte limits and bounded admission. "
        "A 422 rejects invalid or oversized input. A 503 with Retry-After rejects overload "
        "before context preparation or inference; retry after the indicated delay. "
        "Admission remains held until the response stream and storage work finish.",
        responses={503: {"description": "Chat capacity exhausted or waiting deadline expired"}},
    )
    async def chatkit_endpoint(
        request: Request,
        document_id: str | None = Header(default=None, alias="X-Sangam-Document-ID"),
        revision_id: str | None = Header(default=None, alias="X-Sangam-Revision-ID"),
        workspace_context: str | None = Header(default=None, alias="X-Sangam-Workspace-Context"),
        context_id: str | None = Header(default=None, alias="X-Sangam-Context-ID"),
        entry_point: str = Header(default="workspace", alias="X-Sangam-Chat-Entry"),
        project_id: str | None = Header(default=None, alias="X-Sangam-Project-ID", max_length=200),
        instructions_override: str | None = Header(
            default=None, alias="X-Sangam-Instructions-Override", max_length=12000
        ),
        principal: Principal = principal_dependency,
    ) -> Response:
        decoded_override = unquote(instructions_override) if instructions_override else None
        if decoded_override and len(decoded_override) > 2000:
            raise ValidationError("Next-turn instructions must be at most 2000 characters")
        try:
            lease = await chat.admission.acquire()
        except ServiceUnavailableError as error:
            return _overloaded_response(error)
        try:
            try:
                async with asyncio.timeout(30):
                    body = await read_limited_body(request, max_bytes=chat.config.max_request_bytes)
            except TimeoutError as error:
                raise ValidationError("Chat request body must arrive within 30 seconds") from error
            result = await chat.process(
                body,
                context=ChatRequestContext(
                    principal=principal,
                    document_id=document_id,
                    requested_revision_id=revision_id,
                    workspace_context=workspace_context == "1",
                    context_snapshot_id=context_id,
                    project_id=project_id,
                    instructions_override=decoded_override,
                    entry_point="document" if entry_point == "document" else "workspace",
                ),
            )
        except BaseException:
            await lease.release()
            raise
        if isinstance(result, StreamingResult):
            return _LeasedStreamingResponse(
                result,
                lease,
                media_type="text/event-stream",
                headers={
                    "Cache-Control": "no-cache, no-store",
                    "X-Accel-Buffering": "no",
                },
            )
        if not isinstance(result, NonStreamingResult):
            await lease.release()
            raise TypeError("Unsupported ChatKit result")
        await lease.release()
        return Response(content=result.json, media_type="application/json")

    @router.post("/chat/contexts", response_model=ChatTurnContext, status_code=201)
    def create_turn_context(
        body: CreateChatTurnContext,
        principal: Principal = principal_dependency,
    ) -> ChatTurnContext:
        context = chat.evidence.create_turn_context(
            principal,
            entry_point=body.entry_point,
            document_id=body.document_id,
            revision_id=body.revision_id,
            selected_text=body.selected_text,
            pdf_page_number=body.pdf_page_number,
            annotation_id=body.annotation_id,
            timezone=body.timezone,
        )
        chat.profiles.resolve(
            ChatRequestContext(
                principal=principal,
                document_id=body.document_id,
                project_id=body.project_id,
                instructions_override=body.instructions_override,
                context_snapshot_id=context.context_id,
            )
        )
        return ChatTurnContext(
            context_id=context.context_id,
            entry_point=context.entry_point,
            document_id=context.document_id,
            revision_id=context.revision_id,
            pdf_page_number=context.pdf_page_number,
            annotation_id=context.annotation_id,
            selection_digest=context.selection_digest,
            selected_characters=len(context.selection_text),
            created_at=context.created_at,
        )

    @router.get("/chat/effects", response_model=list[ChatEffect])
    def list_effects(
        thread_id: str | None = Query(default=None),
        status: Annotated[list[str] | None, Query()] = None,
        view: Literal["attention", "history"] | None = Query(default=None),
        limit: int = Query(default=100, ge=1, le=100),
        cursor: str | None = Query(default=None),
        principal: Principal = principal_dependency,
    ) -> list[ChatEffect]:
        return chat.effects.list(
            principal,
            thread_id=thread_id,
            statuses=tuple(status or ()),
            view=view,
            limit=limit,
            cursor=cursor,
        )

    @router.get("/chat/effects/summary", response_model=ChatEffectsSummary)
    def get_effects_summary(
        thread_id: str = Query(),
        principal: Principal = principal_dependency,
    ) -> ChatEffectsSummary:
        return chat.effects.summary(principal, thread_id=thread_id)

    @router.post("/chat/effects/acknowledge", response_model=ChatEffectsAcknowledgementResult)
    def acknowledge_effects(
        body: AcknowledgeChatEffectsRequest,
        principal: Principal = principal_dependency,
    ) -> ChatEffectsAcknowledgementResult:
        return chat.effects.acknowledge(principal, effect_ids=body.effect_ids)

    @router.post("/chat/threads/{thread_id}/cancel")
    def cancel_active_run(
        thread_id: str,
        principal: Principal = principal_dependency,
    ) -> dict[str, str | bool | None]:
        run_id = chat.cancel_run(principal, thread_id=thread_id)
        return {"cancelled": run_id is not None, "run_id": run_id}

    @router.get("/chat/effects/{effect_id}", response_model=ChatEffect)
    def get_effect(
        effect_id: str,
        principal: Principal = principal_dependency,
    ) -> ChatEffect:
        return chat.effects.get(principal, effect_id)

    @router.post("/chat/effects/{effect_id}/decision", response_model=ChatEffectDecisionResult)
    def decide_effect(
        effect_id: str,
        body: ChatEffectDecision,
        principal: Principal = principal_dependency,
    ) -> ChatEffectDecisionResult:
        execution = chat.effects.decide(
            principal,
            effect_id=effect_id,
            verdict=body.verdict,
            argument_digest=body.argument_digest,
            reason=body.reason,
        )
        return ChatEffectDecisionResult(
            effect=execution.effect,
            client_result=execution.client_result,
        )

    @router.get("/chat/proposals", response_model=list[ChatProposal])
    def list_proposals(
        thread_id: str | None = Query(default=None),
        document_id: str | None = Query(default=None),
        status: Annotated[list[ChatProposalStatus] | None, Query()] = None,
        principal: Principal = principal_dependency,
    ) -> list[ChatProposal]:
        return chat.proposals.list(
            principal,
            thread_id=thread_id,
            document_id=document_id,
            statuses=tuple(status or ()),
        )

    @router.post("/chat/proposals/{proposal_id}/apply", response_model=ChatProposal)
    def apply_proposal(
        proposal_id: str,
        body: ApplyChatProposal,
        idempotency_key: str = Header(alias="Idempotency-Key"),
        principal: Principal = principal_dependency,
    ) -> ChatProposal:
        return chat.proposals.apply(
            principal,
            proposal_id=proposal_id,
            expected_revision_id=body.expected_revision_id,
            idempotency_key=idempotency_key,
            content=body.content,
        )

    @router.post("/chat/proposals/{proposal_id}/dismiss", response_model=ChatProposal)
    def dismiss_proposal(
        proposal_id: str,
        body: DismissChatProposal,
        principal: Principal = principal_dependency,
    ) -> ChatProposal:
        return chat.proposals.dismiss(principal, proposal_id, body.reason)

    @router.get("/chat/skills", response_model=list[SkillSummary])
    def list_skills(
        project_id: str | None = Query(default=None, min_length=1, max_length=200),
        principal: Principal = principal_dependency,
    ) -> list[SkillSummary]:
        return chat.skills.list_for_actor(principal, project_id=project_id)

    @router.get("/chat/skills/{skill_id}", response_model=SkillSummary)
    def get_skill(
        skill_id: str,
        principal: Principal = principal_dependency,
    ) -> SkillSummary:
        skill = chat.skills.get(principal, skill_id)
        if not skill:
            raise NotFoundError(f"Skill '{skill_id}' not found")
        return skill

    @router.post("/chat/skills", response_model=SkillSummary, status_code=status.HTTP_201_CREATED)
    def register_skill(
        body: RegisterSkillRequest,
        key: str | None = Header(default=None, alias="Idempotency-Key"),
        principal: Principal = principal_dependency,
    ) -> SkillSummary:
        return chat.skills.register(principal, key or str(uuid4()), body)

    @router.delete("/chat/skills/{skill_id}", status_code=status.HTTP_204_NO_CONTENT)
    def unregister_skill(
        skill_id: str,
        key: str | None = Header(default=None, alias="Idempotency-Key"),
        principal: Principal = principal_dependency,
    ) -> Response:
        chat.skills.unregister(principal, key or str(uuid4()), skill_id)
        return Response(status_code=status.HTTP_204_NO_CONTENT)

    return router


class _LeasedStreamingResponse(StreamingResponse):
    def __init__(
        self,
        response: ContentStream,
        lease: ChatAdmissionLease,
        *,
        media_type: str | None = None,
        headers: Mapping[str, str] | None = None,
    ) -> None:
        super().__init__(response, media_type=media_type, headers=headers)
        self._lease = lease

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        try:
            await super().__call__(scope, receive, send)
        finally:
            await asyncio.shield(self._lease.release())


def _overloaded_response(error: ServiceUnavailableError) -> JSONResponse:
    retry_after = str(error.details.get("retry_after_seconds", 1))
    return JSONResponse(
        status_code=503,
        headers={"Retry-After": retry_after},
        content={
            "error": {
                "code": error.code,
                "message": error.message,
                "details": error.details,
            }
        },
    )


def _request_is_loopback(request: Request, origin: str | None) -> bool:
    candidate = origin or str(request.base_url)
    try:
        hostname = (urlsplit(candidate).hostname or "").lower().rstrip(".")
    except ValueError:
        return False
    return hostname in {"localhost", "127.0.0.1", "::1"}


def _connection_schema(value: ResolvedProviderConnection) -> ProviderConnection:
    return ProviderConnection(
        connection_id=value.connection_id,
        name=value.name,
        preset=value.preset,
        protocol=value.protocol,
        base_url=value.base_url,
        credential_env=value.credential_env,
        credential_present=value.credential_present,
        enabled=value.enabled,
        version=value.version,
        status=value.status,
        last_checked_at=value.last_checked_at,
        last_error=value.last_error,
    )
