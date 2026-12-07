from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from agents.models.interface import ModelProvider

from sangam.access import WorkspaceAccessService
from sangam.activity import ActivityService
from sangam.actors import ActorService
from sangam.app_invocations import AppInvocationService
from sangam.assistant_requests import AssistantRequests
from sangam.authorization import AuthorizationPolicy
from sangam.backup import BackupManager
from sangam.backup_service import BackupService
from sangam.capture import CaptureService
from sangam.chat import SangamChatServer
from sangam.chat_models import ChatModelCatalog, ChatModelSettingsRepository
from sangam.comments import DocumentCommentService
from sangam.config import Settings
from sangam.db import Database, utc_now
from sangam.document_assets import DocumentAssetService
from sangam.html_javascript import HtmlJavascriptSettingsService
from sangam.idempotency import IdempotencyStore
from sangam.karakeep import KarakeepService
from sangam.karakeep_extraction import KarakeepExtractor
from sangam.karakeep_gateway import KarakeepClient
from sangam.karakeep_repository import KarakeepRepository
from sangam.mutations import MutationCoordinator
from sangam.organization import WorkspaceOrganizationService
from sangam.pdf_research import PdfResearchService
from sangam.projects import ProjectService
from sangam.provider_connections import (
    ProviderConnectionRepository,
    ProviderConnectionService,
)
from sangam.publication import PreviewTokenService, PublicationService
from sangam.readiness import ReadinessService
from sangam.reconciliation import ReconciliationPlanner, ReconciliationService
from sangam.saved_views import SavedViewService
from sangam.search import SearchIndex
from sangam.security import AuthenticationService, CloudflareAccessVerifier, IdentityService
from sangam.service import DocumentService
from sangam.workspace import DiskWorkspaceFilesystem


@dataclass(frozen=True)
class ApplicationServices:
    """Application-level services assembled at the process boundary."""

    documents: DocumentService
    organization: WorkspaceOrganizationService
    reconciliation: ReconciliationService
    backups: BackupService
    workspace_access: WorkspaceAccessService
    identity: IdentityService
    authentication: AuthenticationService
    activity: ActivityService
    authorization: AuthorizationPolicy
    publications: PublicationService
    html_javascript: HtmlJavascriptSettingsService
    pdf_research: PdfResearchService
    karakeep: KarakeepService
    chat: SangamChatServer
    assistant_requests: AssistantRequests
    provider_connections: ProviderConnectionService
    readiness: ReadinessService
    projects: ProjectService
    saved_views: SavedViewService
    comments: DocumentCommentService
    capture: CaptureService
    app_invocations: AppInvocationService


def initialize_application_state(settings: Settings) -> Database:
    """Prepare directories, migrate canonical state, and seed built-in actors."""
    settings.prepare()
    database = Database(settings.database_path)
    database.initialize()
    _bootstrap_actors(database, settings)
    return database


def build_application_services(
    settings: Settings,
    *,
    initialized_database: Database | None = None,
    model_provider: ModelProvider | Callable[[str], ModelProvider] | None = None,
) -> ApplicationServices:
    """Construct adapters and services after explicit state initialization."""
    database = initialized_database or initialize_application_state(settings)
    workspace = DiskWorkspaceFilesystem(settings.workspace_root)
    idempotency = IdempotencyStore(database)
    actors = ActorService()
    mutations = MutationCoordinator()
    organization = WorkspaceOrganizationService(
        database=database,
        workspace=workspace,
        idempotency=idempotency,
        actors=actors,
        mutations=mutations,
    )
    search_index = SearchIndex(database)
    documents = DocumentService(
        database=database,
        workspace=workspace,
        idempotency=idempotency,
        actors=actors,
        organization=organization,
        search_index=search_index,
        mutations=mutations,
        max_document_bytes=settings.max_document_bytes,
    )
    search_index.repair_pending()
    backup_manager = BackupManager(
        database=database,
        workspace_root=settings.workspace_root,
        backup_root=settings.backup_root,
        retention_count=settings.backup_retention_count,
        mutations=mutations,
    )
    backups = BackupService(
        database=database,
        idempotency=idempotency,
        manager=backup_manager,
        actors=actors,
    )
    readiness = ReadinessService(database=database, backups=backups, settings=settings)
    reconciliation = ReconciliationService(
        database=database,
        workspace=workspace,
        documents=documents,
        planner=ReconciliationPlanner(),
    )
    identity = IdentityService(database)
    access_verifier = None
    if settings.auth_mode == "cloudflare_access":
        if not all(
            (
                settings.cloudflare_access_team_domain,
                settings.cloudflare_access_audience,
                settings.cloudflare_access_email,
            )
        ):
            raise ValueError(
                "Cloudflare Access mode requires team domain, audience, and allowed email"
            )
        access_verifier = CloudflareAccessVerifier(
            team_domain=settings.cloudflare_access_team_domain or "",
            audience=settings.cloudflare_access_audience or "",
            allowed_email=settings.cloudflare_access_email or "",
        )
    authentication = AuthenticationService(
        identity=identity,
        auth_mode=settings.auth_mode,
        trusted_identity_value=settings.trusted_identity_value,
        trusted_human_actor_id=settings.trusted_human_actor_id,
        trusted_human_display_name=settings.trusted_human_display_name,
        access_identity_verifier=access_verifier,
    )
    activity = ActivityService(database)
    readiness.activity = activity
    authorization = AuthorizationPolicy()
    html_javascript = HtmlJavascriptSettingsService(database)
    publications = PublicationService(
        database=database,
        documents=documents,
        idempotency=idempotency,
        preview_tokens=PreviewTokenService(
            secret=settings.preview_hmac_secret.get_secret_value(),
            ttl_seconds=settings.preview_token_ttl_seconds,
            base_url=settings.trusted_preview_base_url,
        ),
        workspace=workspace,
        max_asset_bytes=settings.max_publication_asset_bytes,
        publication_base_url=settings.publication_base_url,
        html_javascript=html_javascript,
        app_allowed_models=settings.app_invocation_allowed_models,
    )
    pdf_research = PdfResearchService(
        database=database,
        workspace=workspace,
        documents=documents,
        idempotency=idempotency,
        actors=actors,
        search_index=search_index,
        mutations=mutations,
        max_pdf_bytes=settings.max_pdf_bytes,
    )
    documents.pdf_research = pdf_research
    pdf_research.recover_interrupted_extractions()
    karakeep_client = None
    if settings.karakeep_base_url and settings.karakeep_api_key:
        karakeep_client = KarakeepClient(
            base_url=settings.karakeep_base_url,
            api_key=settings.karakeep_api_key.get_secret_value(),
            timeout_seconds=settings.karakeep_timeout_seconds,
        )
    karakeep = KarakeepService(
        documents=documents,
        organization=organization,
        client=karakeep_client,
        extractor=KarakeepExtractor(max_source_bytes=settings.max_karakeep_source_bytes),
        repository=KarakeepRepository(database),
    )
    karakeep.recover_interrupted_imports()
    comments = DocumentCommentService(
        database=database,
        idempotency=idempotency,
        actors=actors,
        documents=documents,
    )
    workspace_access = WorkspaceAccessService(
        documents=documents,
        organization=organization,
        policy=authorization,
        activity=activity,
        publications=publications,
        pdf_research=pdf_research,
        assets=DocumentAssetService(
            workspace=workspace,
            max_bytes=settings.max_publication_asset_bytes,
            mutations=mutations,
        ),
        comments=comments,
    )
    chat_config = settings.chat_server_config()
    provider_connections = ProviderConnectionService(
        ProviderConnectionRepository(database),
        deployment_mode=chat_config.deployment_mode,
        timeout_seconds=chat_config.timeout_seconds,
        openrouter_api_key=chat_config.openrouter_api_key,
        openrouter_base_url=chat_config.openrouter_base_url,
        openrouter_http_referer=chat_config.openrouter_http_referer,
        openrouter_app_title=chat_config.openrouter_app_title,
    )
    model_settings_repository = ChatModelSettingsRepository(
        database,
        seed_default_model=chat_config.default_model,
        seed_enabled_models=chat_config.available_models,
    )
    model_catalog = ChatModelCatalog(
        model_settings_repository,
        connections=provider_connections,
    )
    projects = ProjectService(
        database=database,
        documents=documents,
        activity=activity,
        audited=workspace_access.audited,
    )
    chat = SangamChatServer(
        database=database,
        workspace=workspace_access,
        config=chat_config,
        model_catalog=model_catalog,
        provider_connections=provider_connections,
        projects=projects,
        model_provider=model_provider,
    )
    capture = CaptureService(
        workspace=workspace_access,
        documents=documents,
        pdf_research=pdf_research,
        projects=projects,
        extractor=karakeep.extractor,
    )
    app_invocation_api_key = (
        settings.app_invocation_openrouter_api_key.get_secret_value()
        if settings.app_invocation_openrouter_api_key
        else chat_config.openrouter_api_key
    )
    app_invocations = AppInvocationService(
        publications=publications,
        api_key=app_invocation_api_key,
        openrouter_base_url=chat_config.openrouter_base_url,
        http_referer=chat_config.openrouter_http_referer,
        app_title=chat_config.openrouter_app_title,
        timeout_seconds=settings.app_invocation_timeout_seconds,
        allowed_models=settings.app_invocation_allowed_models,
    )
    return ApplicationServices(
        documents=documents,
        organization=organization,
        reconciliation=reconciliation,
        backups=backups,
        workspace_access=workspace_access,
        identity=identity,
        authentication=authentication,
        activity=activity,
        authorization=authorization,
        publications=publications,
        html_javascript=html_javascript,
        pdf_research=pdf_research,
        karakeep=karakeep,
        chat=chat,
        assistant_requests=AssistantRequests(chat, identity, settings),
        provider_connections=provider_connections,
        readiness=readiness,
        projects=projects,
        saved_views=SavedViewService(database=database, audited=workspace_access.audited),
        comments=comments,
        capture=capture,
        app_invocations=app_invocations,
    )


def _bootstrap_actors(database: Database, settings: Settings) -> None:
    actors = (
        (
            settings.trusted_human_actor_id,
            settings.trusted_human_display_name,
            "human",
            "human",
        ),
        ("client:cli", "Sangam CLI", "client", "client"),
        ("system", "Sangam system", "system", "system"),
        ("system:reconcile", "Filesystem reconciliation", "system", "system"),
        ("integration:karakeep", "Karakeep importer", "client", "integration"),
    )
    with database.transaction() as connection:
        for actor_id, display_name, actor_type, identity_kind in actors:
            connection.execute(
                """
                INSERT INTO actors(
                    actor_id, display_name, actor_type, created_at, identity_kind
                ) VALUES (?, ?, ?, ?, ?)
                ON CONFLICT(actor_id) DO UPDATE SET
                    display_name = excluded.display_name,
                    identity_kind = excluded.identity_kind
                """,
                (actor_id, display_name, actor_type, utc_now(), identity_kind),
            )
