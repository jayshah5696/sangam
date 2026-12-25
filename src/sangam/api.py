from __future__ import annotations

import asyncio
import base64
import hashlib
import logging
import re
import uuid
import weakref
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager, suppress
from datetime import UTC, datetime
from typing import Annotated, Any, Literal
from urllib.parse import quote, urlsplit

from fastapi import BackgroundTasks, Depends, FastAPI, Header, Query, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.openapi.utils import get_openapi
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, PlainTextResponse, Response
from starlette.concurrency import run_in_threadpool
from starlette.middleware.base import RequestResponseEndpoint

from sangam import __version__
from sangam.access import WorkspaceAccessService, writes
from sangam.agent_docs import agent_skill, llms_txt
from sangam.api_apps import create_apps_router
from sangam.api_assignments import create_assignments_router
from sangam.api_capture import create_capture_router
from sangam.api_chat import create_chat_router
from sangam.api_comments import create_comments_router
from sangam.api_karakeep import create_karakeep_router
from sangam.api_pdf import create_pdf_router
from sangam.api_projects import create_projects_router
from sangam.api_saved_views import create_saved_views_router
from sangam.app_bridge import APP_BRIDGE_SCRIPT
from sangam.application import build_application_services, initialize_application_state
from sangam.assignments import AssignmentService
from sangam.chat_runtime import read_limited_body
from sangam.conditions import document_etag
from sangam.config import Settings
from sangam.errors import (
    AuthenticationError,
    AuthorizationError,
    ConflictError,
    IdempotencyError,
    IntegrationError,
    InvalidPathError,
    MaterializationError,
    NotFoundError,
    PreconditionError,
    RateLimitError,
    SangamError,
    ServiceUnavailableError,
    ValidationError,
)
from sangam.http_body import read_bounded_body
from sangam.http_delivery import CompressionMiddleware, ImmutableAssets
from sangam.mcp_server import McpEndpointPath, SangamMcp
from sangam.pdf_runtime import PdfExtractionScheduler
from sangam.schemas import (
    ActivityProblemAcknowledgement,
    ActivitySummary,
    Actor,
    AgentToken,
    ApplyOrganizationPlan,
    BackupSet,
    BackupVerification,
    CreateAgentToken,
    CreateDocument,
    CreateFolder,
    CreatePublication,
    CreateTag,
    DeleteDocument,
    Document,
    DocumentAsset,
    DocumentChange,
    DocumentSummary,
    DuplicateDocument,
    ErrorResponse,
    ExposePublicationRevision,
    Folder,
    HtmlJavascriptSettings,
    IssuedAgentToken,
    IssuedPublication,
    McpSettings,
    MoveFolder,
    OperationEvent,
    OrganizationPlanResult,
    OrganizationSnapshotPage,
    PathMutation,
    Publication,
    PublicationContent,
    PublicationRevision,
    ReconciliationReport,
    ReindexPath,
    RestoreDocument,
    Revision,
    RevisionDiff,
    RevisionPage,
    Tag,
    TrustedPreviewGrant,
    UpdateAgentToken,
    UpdateDocument,
    UpdateDocumentMetadata,
    UpdateDocumentTrust,
    UpdateFolderMetadata,
    UpdateHtmlJavascriptSettings,
    UpdatePublication,
)
from sangam.security import (
    Principal,
    PublicationAccess,
    configure_sanitizing_logging,
    sanitize_headers,
)
from sangam.spreadsheets import (
    MAX_WORKBOOK_BYTES,
    XLSX_TYPE,
    tables_workbook,
    workbook_tables,
)
from sangam.storage_ownership import StorageOwnership
from sangam.workspace_actions import WorkspaceActions, acting_principal

logger = logging.getLogger(__name__)


def _camel_case(value: str) -> str:
    first, *rest = value.split("_")
    return first + "".join(part.capitalize() for part in rest)


def _utc_text(value: datetime | None) -> str | None:
    """Stored timestamps are UTC text, so a bound compares only in the same form."""
    if value is None:
        return None
    return (value if value.tzinfo else value.replace(tzinfo=UTC)).astimezone(UTC).isoformat()


def _import_workbook(
    workspace: WorkspaceAccessService,
    principal: Principal,
    path: str,
    content: bytes,
    idempotency_key: str,
) -> list[Document]:
    """Save each sheet as a CSV document: one sheet at the path, several in a folder."""
    tables = workbook_tables(content)
    base = re.sub(r"\.(xlsx|csv)$", "", path, flags=re.IGNORECASE)
    title = base.rsplit("/", 1)[-1]
    plans = []
    for name, text in tables:
        leaf = re.sub(r"[^\w .()-]+", "-", name).strip(" .") or "Sheet"
        plans.append(
            {
                "title": title if len(tables) == 1 else f"{title}: {name}",
                "content": text,
                "content_type": "text/csv",
                "path": f"{base}.csv" if len(tables) == 1 else f"{base}/{leaf}.csv",
            }
        )
    for plan in plans:
        workspace.preflight_create_document(principal, **plan)
    return [
        workspace.create_document(principal, **plan, idempotency_key=f"{idempotency_key}:{index}")
        for index, plan in enumerate(plans)
    ]


def create_app(settings: Settings | None = None) -> FastAPI:
    configure_sanitizing_logging()
    resolved_settings = settings or Settings()
    storage_ownership = StorageOwnership(
        (
            resolved_settings.database_path,
            resolved_settings.workspace_root,
            resolved_settings.backup_root,
        )
    )
    try:
        database = initialize_application_state(resolved_settings)
        services = build_application_services(resolved_settings, initialized_database=database)
    except BaseException:
        storage_ownership.close()
        raise
    documents = services.documents
    reconciliation = services.reconciliation
    backups = services.backups
    workspace = services.workspace_access
    identity = services.identity
    authentication = services.authentication
    activity = services.activity
    authorization = services.authorization
    publications = services.publications
    html_javascript = services.html_javascript
    pdf_research = services.pdf_research
    karakeep = services.karakeep
    chat = services.chat
    readiness = services.readiness
    projects = services.projects
    assignments = AssignmentService(chat, projects)
    mcp_runtime = SangamMcp(services, resolved_settings) if resolved_settings.mcp_enabled else None

    @asynccontextmanager
    async def lifespan(application: FastAPI) -> AsyncIterator[None]:
        pdf_scheduler: PdfExtractionScheduler | None = None
        try:
            application.state.startup_reconciliation = None
            application.state.startup_reconciliation_error = None
            try:
                application.state.startup_reconciliation = reconciliation.scan()
            except MaterializationError as error:
                logger.exception("Startup materialization remains pending: %s", error.message)
                application.state.startup_reconciliation_error = error
            pdf_scheduler = PdfExtractionScheduler(
                pdf_research, workers=resolved_settings.pdf_extraction_workers
            )
            application.state.pdf_scheduler = pdf_scheduler
            pdf_scheduler.start()
            await assignments.start()
            await asyncio.to_thread(services.assistant_requests.start)
            if mcp_runtime is not None:
                await mcp_runtime.start()

            backup_stop = asyncio.Event()

            async def maintain_backups() -> None:
                while not backup_stop.is_set():
                    try:
                        await asyncio.to_thread(backups.create_if_due)
                    except Exception:
                        logger.exception("Scheduled backup failed")
                    with suppress(TimeoutError):
                        await asyncio.wait_for(
                            backup_stop.wait(),
                            timeout=resolved_settings.backup_check_interval_seconds,
                        )

            backup_task: asyncio.Task[None] | None = None
            if resolved_settings.backups_enabled:
                backup_task = asyncio.create_task(maintain_backups())
        except BaseException:
            await services.assistant_requests.close()
            if mcp_runtime is not None:
                await mcp_runtime.close()
            await assignments.close()
            ownership_is_safe = True
            if pdf_scheduler is not None:
                try:
                    await pdf_scheduler.close(
                        timeout=resolved_settings.pdf_extraction_shutdown_timeout_seconds
                    )
                except Exception:
                    logger.exception("PDF scheduler cleanup failed during startup recovery")
                    ownership_is_safe = False
            if ownership_is_safe:
                storage_ownership.close()
            else:
                application.state.storage_ownership_finalizer.detach()
                storage_ownership.retain_until_process_exit()
            raise
        try:
            yield
        finally:
            shutdown_error: Exception | None = None
            unsafe_shutdown = False
            try:
                await services.assistant_requests.close()
            except Exception as error:  # noqa: BLE001
                shutdown_error = error
                unsafe_shutdown = True
            if mcp_runtime is not None:
                try:
                    await mcp_runtime.close()
                except Exception as error:  # noqa: BLE001
                    shutdown_error = error
                    unsafe_shutdown = True
            try:
                await assignments.close()
            except Exception as error:  # noqa: BLE001
                shutdown_error = error
                unsafe_shutdown = True
            if backup_task:
                backup_stop.set()
                try:
                    await asyncio.wait_for(
                        asyncio.shield(backup_task),
                        timeout=resolved_settings.pdf_extraction_shutdown_timeout_seconds,
                    )
                except TimeoutError as error:
                    shutdown_error = error
                    unsafe_shutdown = True
                except Exception as error:  # noqa: BLE001
                    shutdown_error = error
                    unsafe_shutdown = True
            try:
                if pdf_scheduler is None:
                    raise RuntimeError("PDF extraction scheduler did not start")
                await pdf_scheduler.close(
                    timeout=resolved_settings.pdf_extraction_shutdown_timeout_seconds
                )
            except Exception as error:  # noqa: BLE001
                if shutdown_error is None:
                    shutdown_error = error
                unsafe_shutdown = True
            if hasattr(services, "chat") and hasattr(services.chat, "store_adapter"):
                try:
                    await services.chat.close()
                except Exception as error:  # noqa: BLE001
                    if shutdown_error is None:
                        shutdown_error = error
                    unsafe_shutdown = True
            try:
                services.activity.close()
            except Exception as error:  # noqa: BLE001
                if shutdown_error is None:
                    shutdown_error = error
                unsafe_shutdown = True
            if not unsafe_shutdown:
                storage_ownership.close()
            else:
                application.state.storage_ownership_finalizer.detach()
                storage_ownership.retain_until_process_exit()
            if shutdown_error is not None:
                raise shutdown_error

    app = FastAPI(
        title="Sangam API",
        version=__version__,
        description=(
            "Revision-aware document workspace API for humans and scoped agents. "
            "Read a document immediately before changing it, send its current revision as "
            "expected_revision_id, and give every intended mutation an Idempotency-Key."
        ),
        openapi_url="/api/v1/openapi.json",
        docs_url="/api/v1/docs",
        lifespan=lifespan,
        responses={
            status: {
                "model": ErrorResponse,
                "description": "Sangam error envelope",
            }
            for status in (400, 401, 403, 404, 409, 422, 500, 502, 503)
        },
    )
    app.state.services = services
    app.state.mcp_runtime = mcp_runtime
    if mcp_runtime is not None:
        app.add_middleware(McpEndpointPath)
        app.mount("/mcp", mcp_runtime.app)

        @app.get("/mcp-host.html", include_in_schema=False)
        def mcp_local_host() -> FileResponse:
            html = (resolved_settings.frontend_dist / "mcp-app" / "mcp-app.html").read_text()
            scripts = re.findall(r"<script\b[^>]*>([\s\S]*?)</script>", html)
            hashes = []
            for script in scripts:
                digest = base64.b64encode(hashlib.sha256(script.encode()).digest()).decode()
                hashes.append(f"'sha256-{digest}'")
            csp = (
                "default-src 'self'; script-src 'self' "
                + " ".join(hashes)
                + "; style-src 'self' 'unsafe-inline'; img-src 'self' data:; "
                "connect-src 'self'; frame-src 'self'; object-src 'none'; base-uri 'none'"
            )
            return FileResponse(
                resolved_settings.frontend_dist / "mcp-host.html",
                headers={"Content-Security-Policy": csp, "Cache-Control": "no-store"},
            )

    app.state.assignments = assignments
    app.state.storage_ownership = storage_ownership
    app.state.storage_ownership_finalizer = weakref.finalize(app, storage_ownership.close)

    def openapi_schema() -> dict[str, Any]:
        if app.openapi_schema:
            return app.openapi_schema
        schema = get_openapi(
            title=app.title,
            version=app.version,
            description=app.description,
            routes=app.routes,
        )
        components = schema.setdefault("components", {})
        components.setdefault("securitySchemes", {})["AgentBearer"] = {
            "type": "http",
            "scheme": "bearer",
            "bearerFormat": "Sangam agent token",
            "description": (
                "A scoped token issued once by the workspace owner. Send it only in the "
                "Authorization header. Tokens can restrict capabilities, paths, and lifetime."
            ),
        }
        public_operations = {
            ("/api/v1/health", "get"),
            ("/api/v1/readiness", "get"),
            ("/api/v1/publications/{slug}/content", "get"),
            ("/api/v1/apps/{slug}/invoke", "post"),
        }
        operation_descriptions = {
            ("/api/v1/documents", "get"): (
                "List visible current documents when no search query is available. Results are "
                "bounded by limit and offset and exclude full content."
            ),
            ("/api/v1/search", "get"): (
                "Search visible document titles, paths, content, PDF text, annotations, tags, and "
                "categories. Each result carries search_matches: located passages with a line, "
                "heading, PDF page, or annotation. Prefer this to listing or reading the whole "
                "workspace."
            ),
            ("/api/v1/documents/{document_id}/assets", "post"): (
                "Store a PNG, JPEG, GIF, or WebP image for a Markdown or HTML document in the "
                "shared attachments folder. Send the raw image with its Content-Type. Returns a "
                "root-relative /attachments/ reference and ready-to-insert Markdown that survive "
                "moving the document; the same bytes return the same reference."
            ),
            ("/api/v1/documents/{document_id}/assets", "get"): (
                "Read an image the document references: /attachments/<file> or a path relative to "
                "the document's folder."
            ),
            ("/api/v1/documents", "post"): (
                "Create a Markdown or HTML document. A path-scoped token must provide a "
                "destination inside its allowed prefix. Requires a fresh Idempotency-Key for "
                "the intended create."
            ),
            ("/api/v1/documents/{document_id}/comments", "get"): (
                "List anchored comments on Markdown and HTML document passages."
            ),
            ("/api/v1/documents/{document_id}/comments", "post"): (
                "Create an anchored comment on a document passage against a specific revision. "
                "Requires UPDATE capability and an Idempotency-Key."
            ),
            ("/api/v1/documents/{document_id}/comments/{comment_id}/resolve", "post"): (
                "Resolve or unresolve an anchored comment against expected_version. "
                "Requires UPDATE capability."
            ),
            ("/api/v1/documents/{document_id}/backlinks", "get"): (
                "List visible documents that link to this document via internal links, "
                "including context snippets."
            ),
            ("/api/v1/documents/{document_id}", "get"): (
                "Read current document metadata and content by stable ID. Use current_revision_id "
                "from this response as expected_revision_id for a subsequent content mutation."
            ),
            ("/api/v1/documents/{document_id}", "patch"): (
                "Replace a document's complete content against an expected current revision. "
                "Requires Idempotency-Key. A 409 revision_conflict means reread, merge, and retry "
                "with the new current revision and a new key."
            ),
            ("/api/v1/documents/{document_id}/raw", "get"): (
                "Return exact stored Markdown, HTML, or PDF bytes without the application shell. "
                "Prefer this route when content should be saved to disk instead of model context."
            ),
            ("/api/v1/documents/{document_id}/history", "get"): (
                "Deprecated full-content history for existing clients. Prefer /revisions for "
                "bounded summary pages and /revisions/{revision_id} for exact content."
            ),
            ("/api/v1/documents/{document_id}/diff", "get"): (
                "Compare two immutable revisions and return a unified diff with addition and "
                "deletion counts."
            ),
            ("/api/v1/documents/{document_id}/move", "post"): (
                "Move a materialized document against its expected revision. Requires authority "
                "over both current and destination paths plus an Idempotency-Key."
            ),
            ("/api/v1/documents/{document_id}/metadata", "patch"): (
                "Replace category and complete tag assignments against expected_metadata_version. "
                "Requires an Idempotency-Key."
            ),
            ("/api/v1/documents/{document_id}/restore", "post"): (
                "Restore an immutable snapshot as a new current revision. This changes workspace "
                "content and requires explicit user intent, restore authority, and Idempotency-Key."
            ),
            ("/api/v1/documents/{document_id}", "delete"): (
                "Move a document to trash against its expected current revision. This is a "
                "high-impact mutation requiring explicit user intent and an Idempotency-Key."
            ),
            ("/api/v1/pdfs/{document_id}/pages", "get"): (
                "Read extracted PDF text by page without changing the immutable PDF source bytes."
            ),
            ("/api/v1/pdfs/{document_id}/search", "get"): (
                "Search extracted PDF page text and return page-aware snippets."
            ),
            ("/api/v1/projects", "get"): ("List all projects ordered by most recent activity."),
            ("/api/v1/projects", "post"): ("Create a project with an optional brief document."),
            ("/api/v1/projects/{project_id}", "get"): (
                "Get detailed project state including documents, threads, and layout."
            ),
            ("/api/v1/projects/{project_id}", "patch"): (
                "Update project details, active thread, or workbench layout state."
            ),
            ("/api/v1/projects/{project_id}", "delete"): (
                "Delete a project while preserving its member documents, threads, and annotations."
            ),
            ("/api/v1/publications", "post"): (
                "Publish a document at a stable slug with private, public, or unlisted access. "
                "This can expose content outside the workspace and requires explicit user intent."
            ),
        }
        error_examples = {
            "401": {
                "invalidToken": {
                    "summary": "Missing, expired, revoked, or malformed bearer token",
                    "value": {
                        "error": {
                            "code": "authentication_required",
                            "message": "The bearer token is invalid",
                            "details": {},
                        }
                    },
                }
            },
            "403": {
                "outsideScope": {
                    "summary": "Token lacks the required capability or path grant",
                    "value": {
                        "error": {
                            "code": "authorization_denied",
                            "message": "The principal is not authorized for this operation",
                            "details": {"capability": "update", "path": "projects/plan.md"},
                        }
                    },
                }
            },
            "409": {
                "revisionConflict": {
                    "summary": "Document changed since the caller read it",
                    "value": {
                        "error": {
                            "code": "revision_conflict",
                            "message": "The document changed since it was read",
                            "details": {
                                "document_id": "doc_example",
                                "expected_revision_id": "rev_old",
                                "current_revision_id": "rev_current",
                            },
                        }
                    },
                }
            },
        }
        used_operation_ids: set[str] = set()
        for path, path_item in schema["paths"].items():
            for method, operation in path_item.items():
                if method not in {"get", "post", "put", "patch", "delete"}:
                    continue
                function_name = operation["operationId"].split("_api_v1_", 1)[0]
                operation_id = _camel_case(function_name)
                if operation_id in used_operation_ids:
                    resource = next(
                        part
                        for part in path.removeprefix("/api/v1/").split("/")
                        if part and not part.startswith("{")
                    )
                    operation_id = _camel_case(f"{resource}_{function_name}")
                operation["operationId"] = operation_id
                used_operation_ids.add(operation_id)
                if (path, method) == ("/api/v1/documents", "post"):
                    operation["responses"]["201"]["headers"] = {
                        "ETag": {
                            "description": "Strong document JSON representation validator.",
                            "schema": {"type": "string"},
                        },
                    }
                if (path, method) == ("/api/v1/documents/{document_id}", "get"):
                    operation["responses"]["200"].setdefault("headers", {})[
                        "X-Sangam-Revision-ID"
                    ] = {
                        "description": "Content revision for the independent body revision guard.",
                        "schema": {"type": "string"},
                    }
                condition_headers = {
                    parameter.get("name")
                    for parameter in operation.get("parameters", [])
                    if parameter.get("in") == "header"
                }
                if "If-Match" in condition_headers:
                    responses = operation.setdefault("responses", {})
                    responses["412"] = {
                        "description": (
                            "HTTP entity-tag precondition failed. "
                            "Legacy body version conflicts remain 409."
                        ),
                        "content": {
                            "application/json": {
                                "schema": {"$ref": "#/components/schemas/ErrorResponse"}
                            }
                        },
                    }
                    if method == "get":
                        responses["304"] = {
                            "description": "Representation is unchanged",
                            "headers": {"ETag": {"schema": {"type": "string"}}},
                        }
                    for status, response in responses.items():
                        if status in {"200", "201", "304"}:
                            response.setdefault("headers", {})["ETag"] = {
                                "description": (
                                    "Strong validator of the returned representation. "
                                    "Document JSON includes all represented fields; "
                                    "raw and download validate bytes and media type."
                                ),
                                "schema": {"type": "string"},
                            }
                if description := operation_descriptions.get((path, method)):
                    operation["description"] = description
                if (path, method) not in public_operations:
                    operation["security"] = [{"AgentBearer": []}]
                documented_errors = {"401", "403"}
                if (path, method) == ("/api/v1/documents/{document_id}", "patch"):
                    documented_errors.add("409")
                for status in documented_errors:
                    response = operation.get("responses", {}).get(status)
                    if response is not None:
                        response.setdefault("content", {}).setdefault("application/json", {})[
                            "examples"
                        ] = error_examples[status]
                for parameter in operation.get("parameters", []):
                    if parameter.get("in") == "header" and parameter.get("name") == "Authorization":
                        parameter["description"] = (
                            "Use `Bearer <token>` for scoped agent access. In trusted browser "
                            "deployments, the reverse proxy may authenticate a human instead."
                        )
        app.openapi_schema = schema
        return schema

    app.openapi = openapi_schema  # type: ignore[method-assign]

    preview_url = urlsplit(resolved_settings.trusted_preview_base_url)
    preview_origin = f"{preview_url.scheme}://{preview_url.netloc}"

    @app.middleware("http")
    async def operation_context(request: Request, call_next: RequestResponseEndpoint) -> Response:
        request.state.operation_id = str(uuid.uuid4())
        request.state.sanitized_headers = sanitize_headers(request.headers)
        response = await call_next(request)
        response.headers["X-Operation-ID"] = request.state.operation_id
        response.headers.setdefault(
            "Content-Security-Policy",
            "default-src 'self'; script-src 'self' https://cdn.platform.openai.com; "
            "style-src 'self' 'unsafe-inline'; "
            "img-src 'self' data: blob:; connect-src 'self'; font-src 'self'; "
            f"frame-src 'self' {preview_origin} https://*.openai.com; "
            "object-src 'none'; base-uri 'none'; "
            "frame-ancestors 'none'; form-action 'self'",
        )
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        response.headers.setdefault(
            "Permissions-Policy", "camera=(), microphone=(), geolocation=()"
        )
        if request.url.path.startswith(
            ("/api/v1/publications/", "/api/v1/apps/", "/p/", "/trusted-preview")
        ):
            response.headers["Cache-Control"] = "no-store, max-age=0"
            response.headers["Referrer-Policy"] = "no-referrer"
        return response

    def resolve_principal(
        request: Request,
        authorization_header: str | None = Header(default=None, alias="Authorization"),
        access_jwt_assertion: str | None = Header(default=None, alias="Cf-Access-Jwt-Assertion"),
    ) -> Principal:
        acting = acting_principal(request.scope, request.state.operation_id)
        if acting is not None:
            return services.identity.reauthorize(acting)
        return authentication.resolve(
            authorization_header=authorization_header,
            trusted_identity_assertion=request.headers.get(
                resolved_settings.trusted_identity_header
            ),
            operation_id=request.state.operation_id,
            access_jwt_assertion=access_jwt_assertion,
        )

    principal_dependency = Depends(resolve_principal)

    def require_administrator(
        request: Request, principal: Principal = principal_dependency
    ) -> Principal:
        try:
            authorization.require_administrator(principal)
        except AuthorizationError as error:
            activity.record(
                principal=principal,
                action="admin",
                resource_type="administration",
                path=request.url.path,
                outcome="denied",
                error_code=error.code,
            )
            raise
        return principal

    admin_dependency = Depends(require_administrator)

    app.add_middleware(
        CORSMiddleware,
        allow_origins=["http://localhost:5173", "http://127.0.0.1:5173"],
        allow_methods=["*"],
        allow_headers=["*"],
    )

    trusted_preview_api_paths = {
        "/api/v1/trusted-previews/content",
        "/api/v1/trusted-previews/asset",
    }

    @app.middleware("http")
    async def trusted_preview_opaque_origin_cors(
        request: Request, call_next: RequestResponseEndpoint
    ) -> Response:
        is_preview_api = request.url.path in trusted_preview_api_paths
        expected_host = resolved_settings.trusted_preview_host
        is_preview_host = not expected_host or request.url.hostname == expected_host
        is_opaque_origin = request.headers.get("origin") == "null"
        if not (is_preview_api and is_preview_host and is_opaque_origin):
            return await call_next(request)

        if request.method == "OPTIONS":
            requested_method = request.headers.get("access-control-request-method", "").upper()
            requested_headers = {
                header.strip().casefold()
                for header in request.headers.get("access-control-request-headers", "").split(",")
                if header.strip()
            }
            if requested_method != "GET" or not requested_headers.issubset({"authorization"}):
                return Response(status_code=400)
            return Response(
                status_code=204,
                headers={
                    "Access-Control-Allow-Origin": "null",
                    "Access-Control-Allow-Methods": "GET",
                    "Access-Control-Allow-Headers": "Authorization",
                    "Cache-Control": "no-store, max-age=0",
                    "Vary": "Origin, Access-Control-Request-Method, Access-Control-Request-Headers",
                },
            )

        response = await call_next(request)
        response.headers["Access-Control-Allow-Origin"] = "null"
        vary = {
            value.strip() for value in response.headers.get("Vary", "").split(",") if value.strip()
        }
        vary.add("Origin")
        response.headers["Vary"] = ", ".join(sorted(vary))
        return response

    @app.exception_handler(SangamError)
    async def handle_sangam_error(_request: Request, error: SangamError) -> JSONResponse:
        status = 500
        if isinstance(error, AuthenticationError):
            status = 401
        elif isinstance(error, AuthorizationError):
            status = 403
        elif isinstance(error, NotFoundError):
            status = 404
        elif isinstance(error, PreconditionError):
            status = 412
        elif isinstance(error, RateLimitError):
            status = 429
        elif isinstance(error, (ConflictError, IdempotencyError)):
            status = 409
        elif isinstance(error, (InvalidPathError, ValidationError)):
            status = 422
        elif isinstance(error, (MaterializationError, ServiceUnavailableError)):
            status = 503
        elif isinstance(error, IntegrationError):
            status = 502
        response = JSONResponse(
            status_code=status,
            content={
                "error": {
                    "code": error.code,
                    "message": error.message,
                    "details": error.details,
                }
            },
        )
        retry_after = error.details.get("retry_after_seconds")
        if (
            isinstance(error, RateLimitError)
            and isinstance(retry_after, int)
            and not isinstance(retry_after, bool)
        ):
            response.headers["Retry-After"] = str(retry_after)
        return response

    @app.exception_handler(RequestValidationError)
    async def handle_request_validation(
        _request: Request, error: RequestValidationError
    ) -> JSONResponse:
        return JSONResponse(
            status_code=422,
            content={
                "error": {
                    "code": "validation_error",
                    "message": "The request body or parameters are invalid",
                    "details": {
                        "errors": [
                            {
                                "location": list(item.get("loc", ())),
                                "message": item.get("msg", "Invalid value"),
                                "type": item.get("type", "validation_error"),
                            }
                            for item in error.errors()
                        ]
                    },
                }
            },
        )

    @app.get("/llms.txt", response_class=PlainTextResponse, include_in_schema=False)
    def agent_index(request: Request) -> PlainTextResponse:
        return PlainTextResponse(
            llms_txt(str(request.base_url), mcp_enabled=mcp_runtime is not None),
            media_type="text/plain; charset=utf-8",
            headers={"Cache-Control": "public, max-age=300"},
        )

    @app.get(
        "/skills/sangam/SKILL.md",
        response_class=PlainTextResponse,
        include_in_schema=False,
    )
    def sangam_agent_skill(request: Request) -> PlainTextResponse:
        return PlainTextResponse(
            agent_skill(str(request.base_url)),
            media_type="text/markdown; charset=utf-8",
            headers={"Cache-Control": "public, max-age=300"},
        )

    @app.get("/api/v1/health")
    def health() -> dict[str, object]:
        return {
            "status": "ok",
            "version": __version__,
            "karakeep_configured": karakeep.configured,
        }

    @app.get("/api/v1/readiness")
    def readiness_status(request: Request) -> JSONResponse:
        result = readiness.check(
            startup_complete=request.app.state.startup_reconciliation is not None,
            startup_reconciliation_error=request.app.state.startup_reconciliation_error,
        )
        return JSONResponse(status_code=200 if result["status"] == "ready" else 503, content=result)

    @app.get("/api/v1/actors", response_model=list[Actor])
    def list_actors(_principal: Principal = admin_dependency) -> list[Actor]:
        return identity.list_actors()

    @app.get("/api/v1/agent-tokens", response_model=list[AgentToken])
    def list_agent_tokens(
        _principal: Principal = admin_dependency,
    ) -> list[AgentToken]:
        return identity.list_tokens()

    @app.post("/api/v1/agent-tokens", response_model=IssuedAgentToken, status_code=201)
    def issue_agent_token(
        body: CreateAgentToken,
        principal: Principal = admin_dependency,
    ) -> IssuedAgentToken:
        return workspace.audited(
            principal,
            writes("issue", "agent_token"),
            lambda: identity.issue_agent_token(
                actor_id=body.actor_id,
                display_name=body.display_name,
                label=body.label,
                scopes=body.scopes,
                expires_at=body.expires_at,
            ),
        )

    @app.patch("/api/v1/agent-tokens/{token_id}", response_model=AgentToken)
    def update_agent_token(
        token_id: str,
        body: UpdateAgentToken,
        principal: Principal = admin_dependency,
    ) -> AgentToken:
        return workspace.audited(
            principal,
            writes("update", "agent_token"),
            lambda: identity.update_token(
                token_id,
                expected_version=body.expected_version,
                label=body.label,
                scopes=body.scopes,
                expires_at=body.expires_at,
                actor_id=principal.actor_id,
            ),
            resource_id=token_id,
        )

    @app.post("/api/v1/agent-tokens/{token_id}/rotate", response_model=IssuedAgentToken)
    def rotate_agent_token(
        token_id: str,
        principal: Principal = admin_dependency,
    ) -> IssuedAgentToken:
        return workspace.audited(
            principal,
            writes("rotate", "agent_token"),
            lambda: identity.rotate_token(token_id),
            resource_id=token_id,
        )

    @app.delete("/api/v1/agent-tokens/{token_id}", response_model=AgentToken)
    def revoke_agent_token(
        token_id: str,
        principal: Principal = admin_dependency,
    ) -> AgentToken:
        return workspace.audited(
            principal,
            writes("revoke", "agent_token"),
            lambda: identity.revoke_token(token_id),
            resource_id=token_id,
        )

    @app.get("/api/v1/activity/export.jsonl", response_class=PlainTextResponse)
    def export_activity_jsonl(
        actor_id: str | None = Query(default=None, max_length=120),
        actor_kind: str | None = Query(
            default="agent", pattern="^(human|agent|integration|client|system)$"
        ),
        outcome: str | None = Query(default=None, pattern="^(accepted|denied|conflict|failed)$"),
        token_id: str | None = Query(default=None, max_length=120),
        action: str | None = Query(default=None, max_length=80),
        resource_type: str | None = Query(default=None, max_length=80),
        resource_id: str | None = Query(default=None, max_length=160),
        path: str | None = Query(default=None, max_length=500),
        error_code: str | None = Query(default=None, max_length=120),
        operation_id: str | None = Query(default=None, max_length=160),
        via: Literal["chat", "mcp"] | None = None,
        attention: bool = Query(default=False),
        since: str | None = Query(default=None, max_length=40),
        until: str | None = Query(default=None, max_length=40),
        limit: int = Query(default=100, ge=1, le=200),
        offset: int = Query(default=0, ge=0, le=10_000),
        _principal: Principal = admin_dependency,
    ) -> PlainTextResponse:
        content = activity.export_json_lines(
            actor_id=actor_id,
            actor_kind=actor_kind,
            outcome=outcome,
            token_id=token_id,
            action=action,
            resource_type=resource_type,
            resource_id=resource_id,
            path=path,
            error_code=error_code,
            operation_id=operation_id,
            via=via,
            attention=attention,
            since=since,
            until=until,
            limit=limit,
            offset=offset,
        )
        return PlainTextResponse(
            content=content,
            media_type="application/x-ndjson",
            headers={"Content-Disposition": 'attachment; filename="audit_events.jsonl"'},
        )

    @app.get("/api/v1/activity", response_model=list[OperationEvent])
    def list_activity(
        actor_id: str | None = Query(default=None, max_length=120),
        actor_kind: str | None = Query(
            default="agent", pattern="^(human|agent|integration|client|system)$"
        ),
        outcome: str | None = Query(default=None, pattern="^(accepted|denied|conflict|failed)$"),
        token_id: str | None = Query(default=None, max_length=120),
        action: str | None = Query(default=None, max_length=80),
        resource_type: str | None = Query(default=None, max_length=80),
        resource_id: str | None = Query(default=None, max_length=160),
        path: str | None = Query(default=None, max_length=500),
        error_code: str | None = Query(default=None, max_length=120),
        operation_id: str | None = Query(default=None, max_length=160),
        via: Literal["chat", "mcp"] | None = None,
        attention: bool = Query(default=False),
        since: str | None = Query(default=None, max_length=40),
        until: str | None = Query(default=None, max_length=40),
        limit: int = Query(default=100, ge=1, le=200),
        offset: int = Query(default=0, ge=0, le=10_000),
        _principal: Principal = admin_dependency,
    ) -> list[OperationEvent]:
        return activity.list_events(
            actor_id=actor_id,
            actor_kind=actor_kind,
            outcome=outcome,
            token_id=token_id,
            action=action,
            resource_type=resource_type,
            resource_id=resource_id,
            path=path,
            error_code=error_code,
            operation_id=operation_id,
            via=via,
            attention=attention,
            since=since,
            until=until,
            limit=limit,
            offset=offset,
        )

    @app.post(
        "/api/v1/activity/problems/{event_id}/acknowledgement",
        response_model=ActivityProblemAcknowledgement,
    )
    def acknowledge_activity_problem(
        event_id: str,
        principal: Principal = admin_dependency,
    ) -> ActivityProblemAcknowledgement:
        return activity.acknowledge_problem(principal=principal, event_id=event_id)

    @app.delete(
        "/api/v1/activity/problems/{event_id}/acknowledgement",
        status_code=204,
    )
    def restore_activity_problem(
        event_id: str,
        _principal: Principal = admin_dependency,
    ) -> Response:
        activity.restore_problem(event_id=event_id)
        return Response(status_code=204)

    @app.get("/api/v1/activity/summary", response_model=ActivitySummary)
    def summarize_activity(
        actor_id: str | None = Query(default=None, max_length=120),
        actor_kind: str | None = Query(
            default="agent", pattern="^(human|agent|integration|client|system)$"
        ),
        outcome: str | None = Query(default=None, pattern="^(accepted|denied|conflict|failed)$"),
        token_id: str | None = Query(default=None, max_length=120),
        action: str | None = Query(default=None, max_length=80),
        resource_type: str | None = Query(default=None, max_length=80),
        resource_id: str | None = Query(default=None, max_length=160),
        path: str | None = Query(default=None, max_length=500),
        error_code: str | None = Query(default=None, max_length=120),
        operation_id: str | None = Query(default=None, max_length=160),
        via: Literal["chat", "mcp"] | None = None,
        attention: bool = Query(default=False),
        since: str | None = Query(default=None, max_length=40),
        until: str | None = Query(default=None, max_length=40),
        _principal: Principal = admin_dependency,
    ) -> ActivitySummary:
        return activity.summarize(
            actor_id=actor_id,
            actor_kind=actor_kind,
            outcome=outcome,
            token_id=token_id,
            action=action,
            resource_type=resource_type,
            resource_id=resource_id,
            path=path,
            error_code=error_code,
            operation_id=operation_id,
            via=via,
            attention=attention,
            since=since,
            until=until,
        )

    @app.get("/api/v1/documents", response_model=list[DocumentSummary])
    def list_documents(
        include_deleted: bool = Query(default=False),
        deleted_only: bool = Query(default=False),
        limit: int = Query(default=100, ge=1, le=200),
        offset: int = Query(default=0, ge=0),
        principal: Principal = principal_dependency,
    ) -> list[DocumentSummary]:
        return workspace.list_documents(
            principal,
            include_deleted=include_deleted,
            deleted_only=deleted_only,
            limit=limit,
            offset=offset,
        )

    @app.get("/api/v1/changes", response_model=list[DocumentChange])
    def list_changes(
        since: Annotated[datetime | None, Query()] = None,
        until: Annotated[datetime | None, Query()] = None,
        actor_id: str | None = Query(default=None, max_length=120),
        limit: int = Query(default=100, ge=1, le=200),
        offset: int = Query(default=0, ge=0),
        principal: Principal = principal_dependency,
    ) -> list[DocumentChange]:
        return workspace.list_changes(
            principal,
            since=_utc_text(since),
            until=_utc_text(until),
            actor_id=actor_id,
            limit=limit,
            offset=offset,
        )

    @app.post("/api/v1/spreadsheets", response_model=list[Document], status_code=201)
    async def import_spreadsheet(
        request: Request,
        path: str = Query(min_length=1, max_length=400),
        idempotency_key: str = Header(alias="Idempotency-Key"),
        principal: Principal = principal_dependency,
    ) -> list[Document]:
        content = await read_limited_body(request, max_bytes=MAX_WORKBOOK_BYTES)
        return await asyncio.to_thread(
            _import_workbook, workspace, principal, path, content, idempotency_key
        )

    @app.get("/api/v1/spreadsheets", response_class=Response)
    def export_spreadsheet(
        document_id: Annotated[list[str], Query(min_length=1, max_length=50)],
        principal: Principal = principal_dependency,
    ) -> Response:
        documents = [workspace.get_document(principal, item) for item in document_id]
        if any(item.content_type != "text/csv" for item in documents):
            raise ValidationError("Only CSV documents can be exported to Excel")
        content = tables_workbook([(item.title, item.content) for item in documents])
        return Response(
            content=content,
            media_type=XLSX_TYPE,
            headers={
                "Cache-Control": "private, no-store",
                "Content-Disposition": (
                    f"attachment; filename*=UTF-8''{quote(documents[0].title)}.xlsx"
                ),
            },
        )

    @app.get("/api/v1/search", response_model=list[DocumentSummary])
    def search_documents(
        q: str = Query(default="", max_length=500),
        tag_id: str | None = Query(default=None),
        category: str | None = Query(default=None, max_length=120),
        actor_id: str | None = Query(default=None, max_length=120),
        content_type: Literal["text/markdown", "text/html", "text/csv", "application/pdf"]
        | None = Query(default=None),
        sort: str = Query(default="relevance", pattern="^(relevance|updated|title|path)$"),
        limit: int = Query(default=50, ge=1, le=200),
        offset: int = Query(default=0, ge=0),
        principal: Principal = principal_dependency,
    ) -> list[DocumentSummary]:
        return workspace.search_documents(
            principal,
            query=q,
            tag_id=tag_id,
            category=category,
            actor_id=actor_id,
            content_type=content_type,
            sort=sort,
            limit=limit,
            offset=offset,
        )

    @app.post("/api/v1/search/reindex")
    def rebuild_search_index(
        principal: Principal = principal_dependency,
    ) -> dict[str, int]:
        authorization.require_administrator(principal)
        indexed = workspace.audited(
            principal, writes("reindex", "search_index"), documents.rebuild_search_index
        )
        return {"indexed_documents": indexed}

    @app.get("/api/v1/tags", response_model=list[Tag])
    def list_tags(principal: Principal = principal_dependency) -> list[Tag]:
        return workspace.list_tags(principal)

    @app.post("/api/v1/tags", response_model=Tag, status_code=201)
    def create_tag(
        body: CreateTag,
        idempotency_key: str = Header(alias="Idempotency-Key"),
        principal: Principal = principal_dependency,
    ) -> Tag:
        return workspace.create_tag(
            principal,
            name=body.name,
            color=body.color,
            idempotency_key=idempotency_key,
        )

    @app.get("/api/v1/folders", response_model=list[Folder])
    def list_folders(principal: Principal = principal_dependency) -> list[Folder]:
        return workspace.list_folders(principal)

    @app.post("/api/v1/folders", response_model=Folder, status_code=201)
    def create_folder(
        body: CreateFolder,
        idempotency_key: str = Header(alias="Idempotency-Key"),
        principal: Principal = principal_dependency,
    ) -> Folder:
        return workspace.create_folder(
            principal,
            path=body.path,
            category=body.category,
            tag_ids=body.tag_ids,
            idempotency_key=idempotency_key,
        )

    @app.patch("/api/v1/folders/{folder_id}", response_model=Folder)
    def update_folder_metadata(
        folder_id: str,
        body: UpdateFolderMetadata,
        idempotency_key: str = Header(alias="Idempotency-Key"),
        principal: Principal = principal_dependency,
    ) -> Folder:
        return workspace.update_folder_metadata(
            principal,
            folder_id=folder_id,
            expected_metadata_version=body.expected_metadata_version,
            category=body.category,
            tag_ids=body.tag_ids,
            idempotency_key=idempotency_key,
        )

    @app.post("/api/v1/folders/{folder_id}/move", response_model=Folder)
    def move_folder(
        folder_id: str,
        body: MoveFolder,
        idempotency_key: str = Header(alias="Idempotency-Key"),
        principal: Principal = principal_dependency,
    ) -> Folder:
        return workspace.move_folder(
            principal,
            folder_id=folder_id,
            path=body.path,
            idempotency_key=idempotency_key,
        )

    @app.get("/api/v1/organization", response_model=OrganizationSnapshotPage)
    def inspect_workspace_organization(
        item_type: str | None = Query(default=None, pattern="^(document|folder|tag)$"),
        path_prefix: str | None = Query(default=None, max_length=500),
        offset: int = Query(default=0, ge=0),
        limit: int = Query(default=50, ge=1, le=100),
        principal: Principal = principal_dependency,
    ) -> OrganizationSnapshotPage:
        return workspace.inspect_workspace_organization(
            principal,
            item_type=item_type,
            path_prefix=path_prefix,
            offset=offset,
            limit=limit,
        )

    @app.post("/api/v1/organization/plans", response_model=OrganizationPlanResult)
    def apply_workspace_organization_plan(
        body: ApplyOrganizationPlan,
        idempotency_key: str = Header(alias="Idempotency-Key"),
        principal: Principal = principal_dependency,
    ) -> OrganizationPlanResult:
        return workspace.apply_workspace_organization_plan(
            principal,
            plan=body,
            idempotency_key=idempotency_key,
        )

    @app.post("/api/v1/documents", response_model=Document, status_code=201)
    def create_document(
        body: CreateDocument,
        response: Response,
        idempotency_key: str = Header(alias="Idempotency-Key"),
        principal: Principal = principal_dependency,
    ) -> Document:
        doc = workspace.create_document(
            principal,
            title=body.title,
            content=body.content,
            path=body.path,
            content_type=body.content_type,
            idempotency_key=idempotency_key,
        )
        response.headers["ETag"] = document_etag(doc)
        return doc

    app.include_router(
        create_pdf_router(
            workspace=workspace,
            pdf_research=pdf_research,
            resolve_principal=resolve_principal,
            require_administrator=require_administrator,
        )
    )
    app.include_router(
        create_chat_router(
            chat=chat,
            resolve_principal=resolve_principal,
            require_administrator=require_administrator,
        )
    )
    app.include_router(
        create_projects_router(
            projects=projects,
            resolve_principal=resolve_principal,
        )
    )
    app.include_router(
        create_comments_router(
            workspace=workspace,
            resolve_principal=resolve_principal,
        )
    )
    app.include_router(create_assignments_router(assignments, resolve_principal))
    app.include_router(
        create_saved_views_router(
            saved_views=services.saved_views, resolve_principal=resolve_principal
        )
    )
    app.include_router(
        create_karakeep_router(
            karakeep=karakeep,
            workspace=workspace,
            require_administrator=require_administrator,
        )
    )
    app.include_router(
        create_capture_router(
            capture=services.capture,
            require_administrator=require_administrator,
        )
    )

    @app.get("/api/v1/settings/mcp", response_model=McpSettings)
    def get_mcp_settings(_principal: Principal = admin_dependency) -> McpSettings:
        return McpSettings(enabled=mcp_runtime is not None)

    @app.get("/api/v1/settings/html-javascript", response_model=HtmlJavascriptSettings)
    def get_html_javascript_settings(
        _principal: Principal = admin_dependency,
    ) -> HtmlJavascriptSettings:
        return html_javascript.get()

    @app.put("/api/v1/settings/html-javascript", response_model=HtmlJavascriptSettings)
    def update_html_javascript_settings(
        body: UpdateHtmlJavascriptSettings,
        principal: Principal = admin_dependency,
    ) -> HtmlJavascriptSettings:
        return workspace.audited(
            principal,
            writes("update", "html_javascript_settings"),
            lambda: html_javascript.update(
                expected_version=body.expected_version,
                enabled=body.enabled,
                actor_id=principal.actor_id,
            ),
            resource_id="workspace",
        )

    @app.patch("/api/v1/documents/{document_id}/trust", response_model=Document)
    def update_document_trust(
        document_id: str,
        body: UpdateDocumentTrust,
        response: Response,
        idempotency_key: str = Header(alias="Idempotency-Key"),
        if_match: str | None = Header(default=None, alias="If-Match"),
        if_none_match: str | None = Header(default=None, alias="If-None-Match"),
        principal: Principal = admin_dependency,
    ) -> Document:
        result = workspace.write_document(
            principal,
            document_id=document_id,
            action="trust",
            body=body,
            if_match=if_match,
            if_none_match=if_none_match,
            idempotency_key=idempotency_key,
        )
        response.headers["ETag"] = document_etag(result)
        return result

    @app.post(
        "/api/v1/documents/{document_id}/trusted-preview",
        response_model=TrustedPreviewGrant,
    )
    def issue_trusted_preview(
        document_id: str,
        revision_id: str = Query(),
        principal: Principal = principal_dependency,
    ) -> TrustedPreviewGrant:
        return workspace.issue_trusted_preview(
            principal, document_id=document_id, revision_id=revision_id
        )

    @app.get("/api/v1/publications", response_model=list[Publication])
    def list_publications(_principal: Principal = admin_dependency) -> list[Publication]:
        return publications.list_publications()

    @app.get("/api/v1/publications/by-document/{document_id}", response_model=Publication | None)
    def get_document_publication(
        document_id: str, _principal: Principal = admin_dependency
    ) -> Publication | None:
        return publications.get_document_publication(document_id)

    @app.post("/api/v1/publications", response_model=IssuedPublication, status_code=201)
    def create_publication(
        body: CreatePublication,
        idempotency_key: str = Header(alias="Idempotency-Key"),
        principal: Principal = principal_dependency,
    ) -> IssuedPublication:
        return workspace.create_publication(
            principal,
            document_id=body.document_id,
            slug=body.slug,
            access_policy=body.access_policy,
            idempotency_key=idempotency_key,
            revision_id=body.revision_id,
            evidence=body.evidence,
            app_manifest=body.app_manifest,
        )

    @app.patch("/api/v1/publications/{publication_id}", response_model=IssuedPublication)
    def update_publication(
        publication_id: str,
        body: UpdatePublication,
        idempotency_key: str = Header(alias="Idempotency-Key"),
        principal: Principal = principal_dependency,
    ) -> IssuedPublication:
        return workspace.update_publication(
            principal,
            publication_id=publication_id,
            expected_version=body.expected_version,
            slug=body.slug,
            access_policy=body.access_policy,
            idempotency_key=idempotency_key,
            revision_id=body.revision_id,
            evidence=body.evidence,
            app_manifest=body.app_manifest,
            app_manifest_set="app_manifest" in body.model_fields_set,
        )

    @app.delete("/api/v1/publications/{publication_id}", response_model=Publication)
    def unpublish(
        publication_id: str,
        expected_version: int = Query(ge=0),
        idempotency_key: str = Header(alias="Idempotency-Key"),
        principal: Principal = principal_dependency,
    ) -> Publication:
        return workspace.unpublish(
            principal,
            publication_id=publication_id,
            expected_version=expected_version,
            idempotency_key=idempotency_key,
        )

    @app.post(
        "/api/v1/publications/{publication_id}/revisions",
        response_model=PublicationRevision,
    )
    def expose_publication_revision(
        publication_id: str,
        body: ExposePublicationRevision,
        idempotency_key: str = Header(alias="Idempotency-Key"),
        principal: Principal = principal_dependency,
    ) -> PublicationRevision:
        return workspace.expose_publication_revision(
            principal,
            publication_id=publication_id,
            revision_id=body.revision_id,
            idempotency_key=idempotency_key,
        )

    @app.post(
        "/api/v1/publications/{publication_id}/rotate-token",
        response_model=IssuedPublication,
    )
    def rotate_publication_token(
        publication_id: str,
        idempotency_key: str = Header(alias="Idempotency-Key"),
        principal: Principal = principal_dependency,
    ) -> IssuedPublication:
        return workspace.rotate_publication_token(
            principal,
            publication_id=publication_id,
            idempotency_key=idempotency_key,
        )

    @app.get("/api/v1/publications/{slug}/content", response_model=PublicationContent)
    def publication_content(
        slug: str,
        request: Request,
        revision: str | None = Query(default=None),
        authorization_header: str | None = Header(default=None, alias="Authorization"),
    ) -> JSONResponse:
        access = resolve_publication_access(request, authorization_header)
        content = publications.get_content(
            slug=slug,
            revision_id=revision,
            raw_unlisted_token=access.unlisted_token,
            administrator=access.administrator,
        )
        return JSONResponse(
            content=content.model_dump(),
            headers={"Cache-Control": "no-store, max-age=0", "Vary": "Authorization"},
        )

    def resolve_publication_access(
        request: Request, authorization_header: str | None
    ) -> PublicationAccess:
        return authentication.resolve_publication_access(
            authorization_header=authorization_header,
            trusted_identity_assertion=request.headers.get(
                resolved_settings.trusted_identity_header
            ),
            access_jwt_assertion=request.headers.get("Cf-Access-Jwt-Assertion"),
            operation_id=request.state.operation_id,
        )

    app.include_router(
        create_apps_router(
            app_invocations=services.app_invocations,
            resolve_publication_access=resolve_publication_access,
            subject_secret=resolved_settings.preview_hmac_secret.get_secret_value(),
        )
    )

    @app.get("/api/v1/publications/{slug}/asset", include_in_schema=False)
    def publication_asset(
        slug: str,
        request: Request,
        revision: str = Query(),
        path: str = Query(min_length=1, max_length=1000),
        authorization_header: str | None = Header(default=None, alias="Authorization"),
    ) -> Response:
        access = resolve_publication_access(request, authorization_header)
        asset = publications.get_asset(
            slug=slug,
            revision_id=revision,
            asset_reference=path,
            raw_unlisted_token=access.unlisted_token,
            administrator=access.administrator,
        )
        return Response(
            content=asset.content,
            media_type=asset.media_type,
            headers={
                "Cache-Control": "no-store, max-age=0",
                "Content-Security-Policy": "default-src 'none'",
                "Vary": "Authorization",
            },
        )

    def require_preview_host(request: Request) -> None:
        expected = resolved_settings.trusted_preview_host
        if expected and request.url.hostname != expected:
            raise NotFoundError("Trusted preview endpoint was not found")

    @app.get("/trusted-preview/", response_class=HTMLResponse, include_in_schema=False)
    def trusted_preview_shell(request: Request) -> HTMLResponse:
        require_preview_host(request)
        parents = " ".join(resolved_settings.trusted_preview_parent_origins) or "'none'"
        preview_api = f"{preview_origin}/api/v1/trusted-previews"
        csp = (
            "default-src 'none'; script-src 'unsafe-inline' blob:; "
            f"connect-src {preview_api}/content {preview_api}/asset; "
            "style-src 'unsafe-inline'; img-src data: blob:; "
            f"frame-ancestors {parents}; "
            "base-uri 'none'; form-action 'none'"
        )
        shell = """<!doctype html><meta charset=\"utf-8\"><title>Trusted Sangam preview</title>
<p id=\"status\">Opening trusted preview…</p><script>
(() => {
'use strict';
const missing = setTimeout(() => {
  document.getElementById('status').textContent = 'Preview token is missing.';
}, 10000);
const receive = event => {
  if (event.source !== parent || event.data?.type !== 'sangam.preview/grant') return;
  removeEventListener('message', receive);
  clearTimeout(missing);
  open(event.data.token);
};
addEventListener('message', receive);
const open = token => fetch('/api/v1/trusted-previews/content', {
  headers: {Authorization: `Sangam-Preview ${token}`}
})
  .then(response => { if (!response.ok) throw new Error(); return response.text(); })
  .then(async html => {
    const parsed = new DOMParser().parseFromString(html, 'text/html');
    const assets = Array.from(parsed.querySelectorAll('[src]')).filter(element => {
      const source = element.getAttribute('src') || '';
      return source && !source.startsWith('/') && !source.startsWith('data:') &&
        !source.startsWith('blob:') && !source.includes('://');
    });
    const loaded = await Promise.all(assets.map(async element => {
      const source = element.getAttribute('src');
      const response = await fetch(
        `/api/v1/trusted-previews/asset?path=${encodeURIComponent(source)}`,
        {headers: {Authorization: `Sangam-Preview ${token}`}}
      );
      if (response.status === 404) return null;
      if (!response.ok) throw new Error();
      return {
        element,
        source,
        isModule: element.getAttribute('type') === 'module',
        blob: await response.blob()
      };
    }));
    const fetched = loaded.filter(asset => asset !== null);
    for (const asset of fetched.filter(({element}) => element.tagName !== 'SCRIPT')) {
      asset.element.setAttribute('src', URL.createObjectURL(asset.blob));
    }
    for (const asset of fetched.filter(({element}) => element.tagName === 'SCRIPT')) {
      asset.element.setAttribute('type', 'application/x-sangam-pending');
      asset.element.setAttribute('data-sangam-source', asset.source);
      asset.element.removeAttribute('src');
    }
    document.open();
    document.write('<!doctype html>' + parsed.documentElement.outerHTML);
    document.close();
    for (const asset of fetched.filter(({element}) => element.tagName === 'SCRIPT')) {
      const pending = Array.from(document.querySelectorAll('script[data-sangam-source]'))
        .find(element => element.dataset.sangamSource === asset.source);
      if (!pending) continue;
      const script = document.createElement('script');
      script.src = URL.createObjectURL(asset.blob);
      if (asset.isModule) script.type = 'module';
      pending.replaceWith(script);
    }
  })
  .catch(() => {
    document.getElementById('status').textContent = 'Preview expired or was revoked.';
  });
})();
</script>"""
        return HTMLResponse(
            shell,
            headers={"Content-Security-Policy": csp, "Cache-Control": "no-store"},
        )

    @app.get("/api/v1/trusted-previews/content", include_in_schema=False)
    def trusted_preview_content(
        request: Request,
        authorization_header: str | None = Header(default=None, alias="Authorization"),
    ) -> HTMLResponse:
        require_preview_host(request)
        scheme, separator, token = (authorization_header or "").partition(" ")
        if not separator or scheme.casefold() != "sangam-preview" or not token.strip():
            raise NotFoundError("Trusted preview grant was not found")
        content = publications.trusted_preview_content(token.strip())
        connect_sources = " ".join(resolved_settings.trusted_preview_connect_src) or "'none'"
        script_sources = ["'unsafe-inline'"]
        for asset in publications.trusted_preview_assets(token.strip()):
            if asset.lower().split("?", 1)[0].endswith((".js", ".mjs")):
                script_sources.append("blob:")
                break
        csp = (
            f"default-src 'none'; script-src {' '.join(script_sources)}; "
            "style-src 'unsafe-inline'; "
            f"connect-src {connect_sources}; img-src data: blob:; media-src 'none'; "
            "font-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'"
        )
        wrapped = (
            '<!doctype html><html><head><meta charset="utf-8">'
            f'<meta http-equiv="Content-Security-Policy" content="{csp}">'
            '<meta name="referrer" content="no-referrer"></head><body>'
            f"{APP_BRIDGE_SCRIPT}{content}</body></html>"
        )
        return HTMLResponse(wrapped, headers={"Cache-Control": "no-store, max-age=0"})

    @app.get("/api/v1/trusted-previews/asset", include_in_schema=False)
    def trusted_preview_asset(
        request: Request,
        path: str = Query(min_length=1, max_length=1000),
        authorization_header: str | None = Header(default=None, alias="Authorization"),
    ) -> Response:
        require_preview_host(request)
        scheme, separator, token = (authorization_header or "").partition(" ")
        if not separator or scheme.casefold() != "sangam-preview" or not token.strip():
            raise NotFoundError("Trusted preview asset was not found")
        asset = publications.trusted_preview_asset(raw_token=token.strip(), asset_reference=path)
        return Response(
            content=asset.content,
            media_type=asset.media_type,
            headers={"Cache-Control": "no-store, max-age=0"},
        )

    @app.post(
        "/api/v1/documents/{document_id}/assets",
        response_model=DocumentAsset,
        status_code=201,
        openapi_extra={
            "requestBody": {
                "required": True,
                "content": {
                    media_type: {"schema": {"type": "string", "format": "binary"}}
                    for media_type in ("image/png", "image/jpeg", "image/gif", "image/webp")
                },
            }
        },
    )
    async def attach_document_asset(
        document_id: str,
        request: Request,
        filename: str = Query(min_length=1, max_length=240),
        principal: Principal = principal_dependency,
    ) -> DocumentAsset:
        media_type = request.headers.get("content-type", "").split(";", 1)[0].strip().casefold()
        content = await read_bounded_body(
            request, max_bytes=resolved_settings.max_publication_asset_bytes, noun="Image"
        )
        return await run_in_threadpool(
            workspace.attach_document_asset,
            principal,
            document_id=document_id,
            filename=filename,
            media_type=media_type,
            content=content,
        )

    @app.get("/api/v1/documents/{document_id}/assets")
    def read_document_asset(
        document_id: str,
        path: str = Query(min_length=1, max_length=1000),
        principal: Principal = principal_dependency,
    ) -> Response:
        asset = workspace.read_document_asset(principal, document_id=document_id, reference=path)
        return Response(
            content=asset.content,
            media_type=asset.media_type,
            headers={
                "Cache-Control": "private, max-age=3600",
                "Content-Security-Policy": "default-src 'none'",
            },
        )

    @app.get("/api/v1/documents/{document_id}/raw")
    def raw_document(
        document_id: str,
        if_match: str | None = Header(default=None, alias="If-Match"),
        if_none_match: str | None = Header(default=None, alias="If-None-Match"),
        principal: Principal = principal_dependency,
    ) -> Response:
        document, content, etag, changed = workspace.http_document_read(
            principal,
            document_id=document_id,
            if_match=if_match,
            if_none_match=if_none_match,
            artifact=True,
        )
        if not changed:
            return Response(
                status_code=304, headers={"ETag": etag, "Cache-Control": "private, no-store"}
            )
        return Response(
            content=content,
            media_type=document.content_type,
            headers={"Cache-Control": "private, no-store", "ETag": etag},
        )

    @app.get("/api/v1/documents/{document_id}/download")
    def download_document(
        document_id: str,
        if_match: str | None = Header(default=None, alias="If-Match"),
        if_none_match: str | None = Header(default=None, alias="If-None-Match"),
        principal: Principal = principal_dependency,
    ) -> Response:
        document, content, etag, changed = workspace.http_document_read(
            principal,
            document_id=document_id,
            if_match=if_match,
            if_none_match=if_none_match,
            artifact=True,
        )
        if not changed:
            return Response(
                status_code=304, headers={"ETag": etag, "Cache-Control": "private, no-store"}
            )
        fallback_suffix = {
            "text/markdown": ".md",
            "text/html": ".html",
            "text/csv": ".csv",
            "application/pdf": ".pdf",
        }[document.content_type]
        filename = (document.path or document.title).rsplit("/", 1)[-1]
        if "." not in filename:
            filename += fallback_suffix
        return Response(
            content=content,
            media_type=document.content_type,
            headers={
                "Cache-Control": "private, no-store",
                "Content-Disposition": f"attachment; filename*=UTF-8''{quote(filename)}",
                "ETag": etag,
            },
        )

    @app.get("/api/v1/documents/{document_id}/backlinks", response_model=list[DocumentSummary])
    def get_document_backlinks(
        document_id: str,
        principal: Principal = principal_dependency,
    ) -> list[DocumentSummary]:
        return workspace.get_document_backlinks(principal, document_id=document_id)

    @app.get("/api/v1/documents/{document_id}", response_model=Document)
    def get_document(
        document_id: str,
        response: Response,
        if_match: str | None = Header(default=None, alias="If-Match"),
        if_none_match: str | None = Header(default=None, alias="If-None-Match"),
        principal: Principal = principal_dependency,
    ) -> Document | Response:
        doc, _, etag, changed = workspace.http_document_read(
            principal, document_id=document_id, if_match=if_match, if_none_match=if_none_match
        )
        response.headers["ETag"] = etag
        response.headers["X-Sangam-Revision-ID"] = doc.current_revision_id
        if not changed:
            return Response(status_code=304, headers={"ETag": etag})
        return doc

    @app.patch("/api/v1/documents/{document_id}", response_model=Document)
    def update_document(
        document_id: str,
        body: UpdateDocument,
        response: Response,
        idempotency_key: str = Header(alias="Idempotency-Key"),
        if_match: str | None = Header(default=None, alias="If-Match"),
        if_none_match: str | None = Header(default=None, alias="If-None-Match"),
        principal: Principal = principal_dependency,
    ) -> Document:
        result = workspace.write_document(
            principal,
            document_id=document_id,
            action="update",
            body=body,
            if_match=if_match,
            if_none_match=if_none_match,
            idempotency_key=idempotency_key,
        )
        response.headers["ETag"] = document_etag(result)
        return result

    @app.post("/api/v1/documents/{document_id}/duplicate", response_model=Document, status_code=201)
    def duplicate_document(
        document_id: str,
        body: DuplicateDocument,
        background_tasks: BackgroundTasks,
        response: Response,
        idempotency_key: str = Header(alias="Idempotency-Key"),
        if_match: str | None = Header(default=None, alias="If-Match"),
        if_none_match: str | None = Header(default=None, alias="If-None-Match"),
        principal: Principal = principal_dependency,
    ) -> Document:
        result = workspace.write_document(
            principal,
            document_id=document_id,
            action="duplicate",
            body=body,
            if_match=if_match,
            if_none_match=if_none_match,
            idempotency_key=idempotency_key,
        )
        if result.content_type == "application/pdf":
            background_tasks.add_task(pdf_research.extract_text, result.document_id)
        response.headers["ETag"] = document_etag(result)
        return result

    @app.patch("/api/v1/documents/{document_id}/metadata", response_model=Document)
    def update_document_metadata(
        document_id: str,
        body: UpdateDocumentMetadata,
        response: Response,
        idempotency_key: str = Header(alias="Idempotency-Key"),
        if_match: str | None = Header(default=None, alias="If-Match"),
        if_none_match: str | None = Header(default=None, alias="If-None-Match"),
        principal: Principal = principal_dependency,
    ) -> Document:
        result = workspace.write_document(
            principal,
            document_id=document_id,
            action="tag",
            body=body,
            if_match=if_match,
            if_none_match=if_none_match,
            idempotency_key=idempotency_key,
        )
        response.headers["ETag"] = document_etag(result)
        return result

    @app.post("/api/v1/documents/{document_id}/materialize", response_model=Document)
    def materialize_document(
        document_id: str,
        body: PathMutation,
        response: Response,
        idempotency_key: str = Header(alias="Idempotency-Key"),
        if_match: str | None = Header(default=None, alias="If-Match"),
        if_none_match: str | None = Header(default=None, alias="If-None-Match"),
        principal: Principal = principal_dependency,
    ) -> Document:
        result = workspace.write_document(
            principal,
            document_id=document_id,
            action="materialize",
            body=body,
            if_match=if_match,
            if_none_match=if_none_match,
            idempotency_key=idempotency_key,
        )
        response.headers["ETag"] = document_etag(result)
        return result

    @app.post("/api/v1/documents/{document_id}/move", response_model=Document)
    def move_document(
        document_id: str,
        body: PathMutation,
        response: Response,
        idempotency_key: str = Header(alias="Idempotency-Key"),
        if_match: str | None = Header(default=None, alias="If-Match"),
        if_none_match: str | None = Header(default=None, alias="If-None-Match"),
        principal: Principal = principal_dependency,
    ) -> Document:
        result = workspace.write_document(
            principal,
            document_id=document_id,
            action="move",
            body=body,
            if_match=if_match,
            if_none_match=if_none_match,
            idempotency_key=idempotency_key,
        )
        response.headers["ETag"] = document_etag(result)
        return result

    @app.delete("/api/v1/documents/{document_id}", response_model=Document)
    def delete_document(
        document_id: str,
        body: DeleteDocument,
        response: Response,
        idempotency_key: str = Header(alias="Idempotency-Key"),
        if_match: str | None = Header(default=None, alias="If-Match"),
        if_none_match: str | None = Header(default=None, alias="If-None-Match"),
        principal: Principal = principal_dependency,
    ) -> Document:
        result = workspace.write_document(
            principal,
            document_id=document_id,
            action="delete",
            body=body,
            if_match=if_match,
            if_none_match=if_none_match,
            idempotency_key=idempotency_key,
        )
        response.headers["ETag"] = document_etag(result)
        return result

    @app.get(
        "/api/v1/documents/{document_id}/history", response_model=list[Revision], deprecated=True
    )
    def history(document_id: str, principal: Principal = principal_dependency) -> list[Revision]:
        return workspace.history(principal, document_id)

    @app.get("/api/v1/documents/{document_id}/revisions", response_model=RevisionPage)
    def revision_page(
        document_id: str,
        limit: int = Query(default=20, ge=1, le=100),
        cursor: str | None = Query(default=None, max_length=1000),
        principal: Principal = principal_dependency,
    ) -> RevisionPage:
        return workspace.revision_page(principal, document_id, limit=limit, cursor=cursor)

    @app.get(
        "/api/v1/documents/{document_id}/revisions/{revision_id}",
        response_model=Revision,
    )
    def get_revision(
        document_id: str,
        revision_id: str,
        principal: Principal = principal_dependency,
    ) -> Revision:
        return workspace.get_revision(principal, document_id, revision_id)

    @app.get("/api/v1/documents/{document_id}/diff", response_model=RevisionDiff)
    def revision_diff(
        document_id: str,
        from_revision_id: str = Query(),
        to_revision_id: str | None = Query(default=None),
        principal: Principal = principal_dependency,
    ) -> RevisionDiff:
        return workspace.revision_diff(
            principal,
            document_id=document_id,
            from_revision_id=from_revision_id,
            to_revision_id=to_revision_id,
        )

    @app.post("/api/v1/documents/{document_id}/restore", response_model=Document)
    def restore_document(
        document_id: str,
        body: RestoreDocument,
        response: Response,
        idempotency_key: str = Header(alias="Idempotency-Key"),
        if_match: str | None = Header(default=None, alias="If-Match"),
        if_none_match: str | None = Header(default=None, alias="If-None-Match"),
        principal: Principal = principal_dependency,
    ) -> Document:
        result = workspace.write_document(
            principal,
            document_id=document_id,
            action="restore",
            body=body,
            if_match=if_match,
            if_none_match=if_none_match,
            idempotency_key=idempotency_key,
        )
        response.headers["ETag"] = document_etag(result)
        return result

    @app.get("/api/v1/reconciliation", response_model=ReconciliationReport)
    def reconciliation_status(
        _principal: Principal = admin_dependency,
    ) -> ReconciliationReport:
        return ReconciliationReport(
            repaired_document_ids=[], conflicts=reconciliation.list_conflicts()
        )

    @app.post("/api/v1/reconciliation/scan", response_model=ReconciliationReport)
    def reconciliation_scan(
        principal: Principal = admin_dependency,
    ) -> ReconciliationReport:
        return workspace.audited(
            principal, writes("reconcile_scan", "workspace"), reconciliation.scan
        )

    @app.post("/api/v1/reconciliation/reindex", response_model=Document, status_code=201)
    def reconciliation_reindex(
        body: ReindexPath,
        principal: Principal = admin_dependency,
    ) -> Document:
        return workspace.audited(
            principal,
            writes("reconcile_reindex", "document"),
            lambda: reconciliation.reindex_path(body.path),
            path=body.path,
            details={"action_type": "reconcile_reindex", "target_file": body.path},
        )

    @app.post("/api/v1/reconciliation/{conflict_id}/accept-disk", response_model=Document)
    def reconciliation_accept_disk(
        conflict_id: str,
        principal: Principal = admin_dependency,
    ) -> Document:
        return workspace.audited(
            principal,
            writes("reconcile_accept_disk", "document"),
            lambda: reconciliation.accept_disk_content(conflict_id),
            resource_id=conflict_id,
            details={"action_type": "reconcile_accept_disk"},
        )

    @app.post("/api/v1/reconciliation/{conflict_id}/restore-database", response_model=Document)
    def reconciliation_restore_database(
        conflict_id: str,
        principal: Principal = admin_dependency,
    ) -> Document:
        return workspace.audited(
            principal,
            writes("reconcile_restore_database", "document"),
            lambda: reconciliation.restore_database_content(conflict_id),
            resource_id=conflict_id,
            details={"action_type": "reconcile_restore_database"},
        )

    @app.post("/api/v1/reconciliation/{conflict_id}/recognize-move", response_model=Document)
    def reconciliation_recognize_move(
        conflict_id: str,
        principal: Principal = admin_dependency,
    ) -> Document:
        return workspace.audited(
            principal,
            writes("reconcile_recognize_move", "document"),
            lambda: reconciliation.recognize_move(conflict_id),
            resource_id=conflict_id,
            details={"action_type": "reconcile_recognize_move"},
        )

    @app.post("/api/v1/reconciliation/{conflict_id}/ignore", response_model=ReconciliationReport)
    def reconciliation_ignore(
        conflict_id: str,
        principal: Principal = admin_dependency,
    ) -> ReconciliationReport:
        return workspace.audited(
            principal,
            writes("reconcile_ignore", "reconciliation_conflict"),
            lambda: reconciliation.ignore_unknown_file(conflict_id),
            resource_id=conflict_id,
            details={"action_type": "reconcile_ignore"},
        )

    @app.get("/api/v1/backups", response_model=list[BackupSet])
    def list_backups(
        _principal: Principal = admin_dependency,
    ) -> list[BackupSet]:
        return backups.list()

    @app.post("/api/v1/backups", response_model=BackupSet, status_code=201)
    def create_backup(
        idempotency_key: str = Header(alias="Idempotency-Key"),
        principal: Principal = admin_dependency,
    ) -> BackupSet:
        return workspace.audited(
            principal,
            writes("create", "backup"),
            lambda: backups.create(actor_id=principal.actor_id, idempotency_key=idempotency_key),
            subject=lambda backup: backup.backup_id,
        )

    @app.post("/api/v1/backups/{backup_id}/verify", response_model=BackupVerification)
    def verify_backup(
        backup_id: str,
        _principal: Principal = admin_dependency,
    ) -> BackupVerification:
        return backups.verify(backup_id)

    @app.delete("/api/v1/backups/{backup_id}", status_code=204)
    def delete_backup(
        backup_id: str,
        principal: Principal = admin_dependency,
    ) -> Response:
        workspace.audited(
            principal,
            writes("delete", "backup"),
            lambda: backups.delete(backup_id),
            resource_id=backup_id,
        )
        return Response(status_code=204)

    frontend_dist = resolved_settings.frontend_dist
    if frontend_dist.is_dir() and (frontend_dist / "index.html").is_file():
        assets = frontend_dist / "assets"
        if assets.is_dir():
            app.mount("/assets", ImmutableAssets(directory=assets), name="assets")

        @app.get("/{spa_path:path}", include_in_schema=False)
        def spa(spa_path: str) -> FileResponse:
            candidate = (frontend_dist / spa_path).resolve(strict=False)
            if candidate.is_file() and candidate.is_relative_to(frontend_dist.resolve()):
                return FileResponse(candidate)
            return FileResponse(frontend_dist / "index.html", headers={"Cache-Control": "no-cache"})

    app.add_middleware(CompressionMiddleware)
    if hasattr(services, "chat"):
        services.chat.attach_actions(WorkspaceActions(app))
    return app
