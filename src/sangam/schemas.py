from __future__ import annotations

from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

from sangam.capabilities import Capability

AutonomyMode = Literal["review", "private", "workspace"]


class MutationRequest(BaseModel):
    """Public mutation bodies reject misspelled or stale client fields."""

    model_config = ConfigDict(extra="forbid")


class Tag(BaseModel):
    tag_id: str
    name: str
    color: str
    created_at: str


class SearchMatch(BaseModel):
    """One located passage behind a search hit; `snippet` marks terms with [[ ]]."""

    source: Literal["content", "pdf_page", "annotation", "title", "path", "metadata"]
    snippet: str
    exact: str | None = None
    line: int | None = None
    heading: str | None = None
    page_number: int | None = None
    annotation_id: str | None = None


class SearchFilters(BaseModel):
    """The filters `GET /search` supports; a saved view stores exactly these."""

    model_config = ConfigDict(extra="forbid")

    query: str = Field(default="", max_length=500)
    sort: Literal["relevance", "updated", "title", "path"] = "relevance"
    tag_id: str | None = Field(default=None, max_length=200)
    content_type: Literal["text/markdown", "text/html", "text/csv", "application/pdf"] | None = None


class SaveView(MutationRequest):
    name: str = Field(min_length=1, max_length=120)
    filters: SearchFilters


class SavedView(BaseModel):
    view_id: str
    name: str
    filters: SearchFilters
    created_by: str
    created_at: str
    updated_at: str


class DocumentSummary(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    document_id: str
    title: str
    content_type: Literal["text/markdown", "text/html", "text/csv", "application/pdf"]
    path: str | None
    current_revision_id: str
    content_hash: str
    size_bytes: int
    materialization_state: Literal["none", "pending", "clean", "conflict"]
    file_hash: str | None
    deleted: bool
    created_by: str
    created_at: str
    updated_at: str
    updated_by: str
    updated_by_name: str
    revision_summary: str | None
    category: str | None
    metadata_version: int
    trust_level: Literal["untrusted", "trusted_interactive"]
    trust_version: int
    tags: list[Tag] = Field(default_factory=list)
    search_snippet: str | None = None
    search_matches: list[SearchMatch] | None = None
    pdf_page_count: int | None = None
    pdf_extraction_status: Literal["pending", "processing", "ready", "failed"] | None = None
    pdf_extraction_error: str | None = None
    supersedes_document_id: str | None = None


class Document(DocumentSummary):
    content: str


TEXT_CONTENT_TYPES = frozenset({"text/markdown", "text/html", "text/csv"})


class DocumentChange(BaseModel):
    """One saved revision and the document it belongs to now."""

    revision_id: str
    changed_at: str
    operation: str
    summary: str | None
    changed_by: str
    changed_by_name: str
    document_id: str
    title: str
    path: str | None
    content_type: str
    deleted: bool
    current_revision_id: str


ImageMediaType = Literal["image/png", "image/jpeg", "image/gif", "image/webp"]


class DocumentAsset(BaseModel):
    """An image stored beside its document; `reference` is relative to the document."""

    reference: str
    markdown: str
    media_type: ImageMediaType
    size_bytes: int


class KarakeepAsset(BaseModel):
    asset_id: str
    asset_type: str
    file_name: str | None = None


class KarakeepBookmark(BaseModel):
    bookmark_id: str
    title: str
    content_type: Literal["link", "text", "asset", "unknown"]
    source_url: str | None = None
    author: str | None = None
    created_at: str
    modified_at: str | None = None
    tags: list[str] = Field(default_factory=list)
    assets: list[KarakeepAsset] = Field(default_factory=list)
    imported_document_id: str | None = None
    import_status: str | None = None


class KarakeepBookmarkPage(BaseModel):
    bookmarks: list[KarakeepBookmark]
    next_cursor: str | None = None


class KarakeepConnection(BaseModel):
    configured: bool
    connected: bool
    message: str


class KarakeepImport(BaseModel):
    import_id: str
    bookmark_id: str
    document_id: str | None
    status: Literal["importing", "current", "review_required", "failed"]
    last_error: str | None
    last_attempt_at: str
    last_success_at: str | None
    created_at: str
    updated_at: str
    source_url: str | None = None
    title: str | None = None
    author: str | None = None
    source_created_at: str | None = None
    source_modified_at: str | None = None
    tags: list[str] = Field(default_factory=list)
    assets: list[KarakeepAsset] = Field(default_factory=list)


class KarakeepImportDetail(KarakeepImport):
    document_title: str | None = None
    current_revision_id: str | None = None
    working_copy: str | None = None
    accepted_markdown: str | None = None
    pending_markdown: str | None = None


class ImportKarakeepBookmark(MutationRequest):
    bookmark_id: str = Field(min_length=1, max_length=240)


class ApplyKarakeepRefresh(MutationRequest):
    expected_revision_id: str
    content: str | None = None


class Folder(BaseModel):
    folder_id: str
    path: str
    name: str
    category: str | None
    metadata_version: int
    tags: list[Tag] = Field(default_factory=list)
    document_count: int = 0
    created_at: str
    updated_at: str


class Revision(BaseModel):
    revision_id: str
    document_id: str
    parent_revision_id: str | None
    content: str
    content_hash: str
    size_bytes: int
    actor_id: str
    actor_display_name: str | None = None
    actor_kind: str | None = None
    operation_id: str | None = None
    operation: str
    summary: str | None
    created_at: str


class RevisionSummary(BaseModel):
    revision_id: str
    document_id: str
    parent_revision_id: str | None
    content_hash: str
    size_bytes: int
    actor_id: str
    actor_display_name: str | None = None
    actor_kind: str | None = None
    operation_id: str | None = None
    operation: str
    summary: str | None
    created_at: str


class RevisionPage(BaseModel):
    items: list[RevisionSummary]
    next_cursor: str | None = None


class CreateDocument(MutationRequest):
    title: str = Field(min_length=1, max_length=240)
    content: str = ""
    path: str | None = None
    content_type: Literal["text/markdown", "text/html", "text/csv"] = "text/markdown"


class UpdateDocumentMetadata(MutationRequest):
    expected_metadata_version: int = Field(ge=0)
    category: str | None = Field(default=None, max_length=120)
    tag_ids: list[str] = Field(default_factory=list, max_length=50)


class CreateTag(MutationRequest):
    name: str = Field(min_length=1, max_length=60)
    color: str = Field(pattern=r"^#[0-9a-fA-F]{6}$")


class CreateFolder(MutationRequest):
    path: str = Field(min_length=1, max_length=500)
    category: str | None = Field(default=None, max_length=120)
    tag_ids: list[str] = Field(default_factory=list, max_length=50)


class UpdateFolderMetadata(MutationRequest):
    expected_metadata_version: int = Field(ge=0)
    category: str | None = Field(default=None, max_length=120)
    tag_ids: list[str] = Field(default_factory=list, max_length=50)


class MoveFolder(MutationRequest):
    path: str


class OrganizationCreateFolder(MutationRequest):
    kind: Literal["create_folder"]
    path: str = Field(min_length=1, max_length=500)
    category: str | None = Field(default=None, max_length=120)
    tag_ids: list[str] = Field(default_factory=list, max_length=50)


class OrganizationMoveDocument(MutationRequest):
    kind: Literal["move_document"]
    document_id: str = Field(min_length=1, max_length=200)
    expected_revision_id: str = Field(min_length=1, max_length=200)
    expected_source_path: str = Field(min_length=1, max_length=500)
    destination_path: str = Field(min_length=1, max_length=500)


class OrganizationMaterializeDocument(MutationRequest):
    kind: Literal["materialize_document"]
    document_id: str = Field(min_length=1, max_length=200)
    expected_revision_id: str = Field(min_length=1, max_length=200)
    destination_path: str = Field(min_length=1, max_length=500)


class OrganizationTrashDocument(MutationRequest):
    kind: Literal["trash_document"]
    document_id: str = Field(min_length=1, max_length=200)
    expected_revision_id: str = Field(min_length=1, max_length=200)
    expected_source_path: str = Field(min_length=1, max_length=500)


class OrganizationRestoreDocument(MutationRequest):
    """Restore a document to a past revision's content, or bring a trashed one back."""

    kind: Literal["restore_document"]
    document_id: str = Field(min_length=1, max_length=200)
    expected_revision_id: str = Field(min_length=1, max_length=200)
    revision_id: str = Field(min_length=1, max_length=200)


class OrganizationDuplicateDocument(MutationRequest):
    kind: Literal["duplicate_document"]
    document_id: str = Field(min_length=1, max_length=200)
    expected_revision_id: str = Field(min_length=1, max_length=200)
    title: str | None = Field(default=None, min_length=1, max_length=240)
    destination_path: str | None = Field(default=None, max_length=500)


class OrganizationCreateTag(MutationRequest):
    """Create a tag for use in a subsequent plan.

    Later operations in the same plan cannot use it. Tag IDs are assigned
    on creation, so apply the tag in a second plan after inspecting the new ID.
    """

    kind: Literal["create_tag"]
    name: str = Field(min_length=1, max_length=60)
    color: str = Field(default="#527ea3", pattern=r"^#[0-9a-fA-F]{6}$")


class OrganizationMoveFolder(MutationRequest):
    kind: Literal["move_folder"]
    folder_id: str = Field(min_length=1, max_length=200)
    expected_source_path: str = Field(min_length=1, max_length=500)
    destination_path: str = Field(min_length=1, max_length=500)
    expected_descendant_documents: int = Field(ge=0, le=100_000)


class OrganizationUpdateDocumentMetadata(MutationRequest):
    kind: Literal["update_document_metadata"]
    document_id: str = Field(min_length=1, max_length=200)
    expected_metadata_version: int = Field(ge=0)
    expected_category: str | None = Field(default=None, max_length=120)
    expected_tag_ids: list[str] = Field(default_factory=list, max_length=50)
    category: str | None = Field(default=None, max_length=120)
    tag_ids: list[str] = Field(default_factory=list, max_length=50)


class OrganizationUpdateFolderMetadata(MutationRequest):
    kind: Literal["update_folder_metadata"]
    folder_id: str = Field(min_length=1, max_length=200)
    expected_metadata_version: int = Field(ge=0)
    expected_category: str | None = Field(default=None, max_length=120)
    expected_tag_ids: list[str] = Field(default_factory=list, max_length=50)
    category: str | None = Field(default=None, max_length=120)
    tag_ids: list[str] = Field(default_factory=list, max_length=50)


OrganizationOperation = Annotated[
    OrganizationCreateFolder
    | OrganizationMoveDocument
    | OrganizationMaterializeDocument
    | OrganizationTrashDocument
    | OrganizationMoveFolder
    | OrganizationUpdateDocumentMetadata
    | OrganizationUpdateFolderMetadata
    | OrganizationRestoreDocument
    | OrganizationDuplicateDocument
    | OrganizationCreateTag,
    Field(discriminator="kind"),
]


class ApplyOrganizationPlan(MutationRequest):
    operations: list[OrganizationOperation] = Field(min_length=1, max_length=100)

    @model_validator(mode="after")
    def reject_duplicate_state_changes(self) -> ApplyOrganizationPlan:
        seen: set[tuple[str, str]] = set()
        for operation in self.operations:
            key: tuple[str, str]
            if operation.kind == "create_folder":
                key = (operation.kind, operation.path)
            elif operation.kind == "create_tag":
                key = ("tag", " ".join(operation.name.split()).casefold())
            elif operation.kind == "duplicate_document":
                continue
            elif isinstance(
                operation,
                (
                    OrganizationMoveDocument,
                    OrganizationMaterializeDocument,
                    OrganizationTrashDocument,
                    OrganizationRestoreDocument,
                    OrganizationUpdateDocumentMetadata,
                ),
            ):
                key = (
                    "document_path"
                    if operation.kind
                    in {
                        "move_document",
                        "materialize_document",
                        "trash_document",
                        "restore_document",
                    }
                    else "document_metadata",
                    operation.document_id,
                )
            else:
                key = (
                    "folder_path" if operation.kind == "move_folder" else "folder_metadata",
                    operation.folder_id,
                )
            if key in seen:
                raise ValueError("A plan cannot change the same resource state more than once")
            seen.add(key)
        return self


class OrganizationPlanItemResult(BaseModel):
    index: int = Field(ge=0)
    kind: str
    status: Literal["completed", "skipped", "conflicted", "failed"]
    resource_type: Literal["document", "folder", "tag"]
    resource_id: str | None = None
    path: str | None = None
    operation_key: str | None = None
    message: str


class OrganizationPlanResult(BaseModel):
    status: Literal["completed", "partial", "failed"]
    argument_digest: str = Field(pattern=r"^[a-f0-9]{64}$")
    completed: int = Field(ge=0)
    skipped: int = Field(ge=0)
    conflicted: int = Field(ge=0)
    failed: int = Field(ge=0)
    items: list[OrganizationPlanItemResult] = Field(max_length=100)


class OrganizationDocumentSnapshot(BaseModel):
    kind: Literal["document"] = "document"
    document_id: str
    title: str
    content_type: Literal["text/markdown", "text/html", "text/csv", "application/pdf"]
    path: str | None
    current_revision_id: str
    metadata_version: int
    category: str | None
    tags: list[Tag]
    deleted: bool


class OrganizationFolderSnapshot(BaseModel):
    kind: Literal["folder"] = "folder"
    folder_id: str
    path: str
    metadata_version: int
    category: str | None
    tags: list[Tag]
    descendant_document_count: int = Field(ge=0)


class OrganizationTagSnapshot(BaseModel):
    kind: Literal["tag"] = "tag"
    tag_id: str
    name: str
    color: str


OrganizationSnapshotItem = Annotated[
    OrganizationDocumentSnapshot | OrganizationFolderSnapshot | OrganizationTagSnapshot,
    Field(discriminator="kind"),
]


class OrganizationSnapshotPage(BaseModel):
    items: list[OrganizationSnapshotItem] = Field(max_length=100)
    offset: int = Field(ge=0)
    limit: int = Field(ge=1, le=100)
    next_offset: int | None = Field(default=None, ge=0)


class UpdateDocument(MutationRequest):
    expected_revision_id: str | None = None
    content: str
    title: str | None = Field(default=None, min_length=1, max_length=240)
    summary: str | None = Field(default=None, max_length=500)


class PathMutation(MutationRequest):
    expected_revision_id: str | None = None
    path: str
    summary: str | None = Field(default=None, max_length=500)


class DeleteDocument(MutationRequest):
    expected_revision_id: str | None = None
    summary: str | None = Field(default=None, max_length=500)


class RestoreDocument(MutationRequest):
    expected_revision_id: str | None = None
    revision_id: str
    summary: str | None = Field(default=None, max_length=500)


class DuplicateDocument(MutationRequest):
    expected_revision_id: str | None = None
    title: str | None = Field(default=None, min_length=1, max_length=240)
    path: str | None = Field(default=None, max_length=500)


class RevisionDiff(BaseModel):
    document_id: str
    from_revision_id: str
    to_revision_id: str
    unified_diff: str
    additions: int
    deletions: int


class ReindexPath(MutationRequest):
    path: str


class ReconciliationConflict(BaseModel):
    conflict_id: str
    conflict_type: str
    document_id: str | None
    path: str
    candidate_path: str | None
    expected_hash: str | None
    actual_hash: str | None
    status: str
    created_at: str
    resolved_at: str | None


class ReconciliationReport(BaseModel):
    repaired_document_ids: list[str]
    conflicts: list[ReconciliationConflict]


class BackupArtifact(BaseModel):
    name: str
    sha256: str
    size_bytes: int


class BackupSet(BaseModel):
    backup_id: str
    created_at: str
    document_count: int
    revision_count: int
    artifacts: list[BackupArtifact]
    verified_at: str | None = None


class BackupVerification(BaseModel):
    backup_id: str
    valid: bool
    database_integrity: str
    workspace_members: int
    verified_at: str


class ErrorBody(BaseModel):
    code: str
    message: str
    details: dict[str, object] = Field(default_factory=dict)


class ErrorResponse(BaseModel):
    error: ErrorBody


class TokenScope(BaseModel):
    capability: Capability
    path_prefix: str | None = None


class Actor(BaseModel):
    actor_id: str
    display_name: str
    identity_kind: Literal["human", "agent", "integration", "client", "system"]
    created_at: str


class AgentToken(BaseModel):
    token_id: str
    actor_id: str
    actor_display_name: str
    label: str
    scopes: list[TokenScope]
    version: int
    created_at: str
    expires_at: str | None
    revoked_at: str | None
    last_used_at: str | None
    rotated_from_token_id: str | None
    recent_denied_count: int = 0


class IssuedAgentToken(AgentToken):
    token: str


class CreateAgentToken(MutationRequest):
    actor_id: str = Field(pattern=r"^agent:[a-z0-9][a-z0-9._-]{1,63}$")
    display_name: str = Field(min_length=1, max_length=120)
    label: str = Field(min_length=1, max_length=120)
    scopes: list[TokenScope] = Field(min_length=1, max_length=50)
    expires_at: str | None = None


class UpdateAgentToken(BaseModel):
    expected_version: int = Field(ge=1)
    label: str = Field(min_length=1, max_length=120)
    scopes: list[TokenScope] = Field(min_length=1, max_length=50)
    expires_at: str | None = None


class OperationEvent(BaseModel):
    event_id: str
    operation_id: str
    actor_id: str
    actor_display_name: str
    actor_kind: str
    token_id: str | None
    token_label: str | None
    action: str
    resource_type: str
    resource_id: str | None
    path: str | None
    outcome: Literal["accepted", "denied", "conflict", "failed"]
    error_code: str | None
    revision_id: str | None
    details: dict[str, object]
    created_at: str


class ActivityOutcomeCounts(BaseModel):
    total: int
    operations: int
    accepted: int
    denied: int
    conflict: int
    failed: int
    active_actors: int


class ActivityBucket(BaseModel):
    start: str
    accepted: int
    denied: int
    conflict: int
    failed: int


class ActivityActorSummary(BaseModel):
    actor_id: str
    actor_display_name: str
    accepted_changes: int
    reads: int
    denied: int
    conflict: int
    failed: int
    last_activity_at: str


class ActivityDocumentSummary(BaseModel):
    document_id: str
    title: str | None
    current_path: str | None
    historical_path: str | None
    count: int


class ActivityPublicationSummary(BaseModel):
    publication_id: str
    document_id: str | None
    document_title: str | None
    slug: str | None
    active: bool | None
    access_policy: Literal["public", "unlisted"] | None
    actor_id: str
    action: str
    outcome: Literal["accepted", "denied", "conflict", "failed"]
    created_at: str


class ActivityProblemSummary(BaseModel):
    category: Literal["access", "conflict", "publication", "failure"]
    actor_id: str
    actor_display_name: str
    token_id: str | None
    token_label: str | None
    action: str
    resource_type: str
    resource_id: str | None
    path: str | None
    error_code: str | None
    capability: str | None
    current_revision_id: str | None
    expected_revision_id: str | None
    count: int
    first_at: str
    latest_at: str
    latest_event_id: str
    acknowledged_at: str | None
    acknowledged_by: str | None


class ActivityProblemAcknowledgement(BaseModel):
    event_id: str
    acknowledged_at: str
    acknowledged_by: str


class AgentAccessHealth(BaseModel):
    active_tokens: int
    expired_tokens: int
    expiring_soon_tokens: int
    recent_denied: int
    latest_activity_at: str | None
    attention_count: int


class ActivitySummary(BaseModel):
    counts: ActivityOutcomeCounts
    buckets: list[ActivityBucket]
    actors: list[ActivityActorSummary]
    actors_truncated: bool
    changed_documents: list[ActivityDocumentSummary]
    read_documents: list[ActivityDocumentSummary]
    problem_documents: list[ActivityDocumentSummary]
    documents_truncated: bool
    publications: list[ActivityPublicationSummary]
    publications_truncated: bool
    problems: list[ActivityProblemSummary]
    problems_truncated: bool
    acknowledged_problems: list[ActivityProblemSummary]
    acknowledged_problems_truncated: bool
    attention_count: int
    access_health: AgentAccessHealth


class UpdateDocumentTrust(MutationRequest):
    expected_trust_version: int = Field(ge=0)
    trust_level: Literal["untrusted", "trusted_interactive"]


class McpSettings(BaseModel):
    enabled: bool


class HtmlJavascriptSettings(BaseModel):
    enabled: bool
    version: int = Field(ge=1)
    updated_by: str
    updated_at: str


class UpdateHtmlJavascriptSettings(BaseModel):
    expected_version: int = Field(ge=1)
    enabled: bool


class PublishedEvidenceItem(BaseModel):
    id: str
    claim: str | None = None
    selected_text: str
    note: str | None = None
    source_title: str
    source_document_id: str | None = None
    pinned_revision_id: str | None = None
    page_number: int | None = None
    source_is_public: bool = False
    source_slug: str | None = None


class AppManifestReference(BaseModel):
    document_id: str
    revision_id: str


class Publication(BaseModel):
    publication_id: str
    document_id: str
    document_title: str
    document_path: str | None
    slug: str
    access_policy: Literal["private", "public", "unlisted"]
    version: int
    active: bool
    has_active_token: bool
    created_by: str
    updated_by: str
    created_at: str
    updated_at: str
    url: str
    revision_id: str
    document_revision_id: str
    evidence: list[PublishedEvidenceItem] = Field(default_factory=list)
    app_manifest: AppManifestReference | None = None


class IssuedPublication(Publication):
    token: str | None = None


class CreatePublication(MutationRequest):
    document_id: str
    slug: str = Field(pattern=r"^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$")
    access_policy: Literal["private", "public", "unlisted"] = "private"
    revision_id: str | None = None
    evidence: list[PublishedEvidenceItem] | None = None
    app_manifest: AppManifestReference | None = None


class UpdatePublication(MutationRequest):
    expected_version: int = Field(ge=0)
    slug: str = Field(pattern=r"^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$")
    access_policy: Literal["private", "public", "unlisted"]
    revision_id: str | None = None
    evidence: list[PublishedEvidenceItem] | None = None
    app_manifest: AppManifestReference | None = None


class PublicationRevision(BaseModel):
    publication_id: str
    revision_id: str
    exposed_by: str
    exposed_at: str


class ExposePublicationRevision(MutationRequest):
    revision_id: str


class TrustedPreviewGrant(BaseModel):
    url: str
    token: str
    expires_at: str


class PublicationContent(BaseModel):
    publication_id: str
    document_id: str
    title: str
    slug: str
    revision_id: str
    content_type: Literal["text/markdown", "text/html", "text/csv"]
    content: str
    trust_level: Literal["untrusted", "trusted_interactive"]
    javascript_enabled: bool
    is_latest: bool
    asset_base_url: str
    interactive_preview: TrustedPreviewGrant | None = None
    evidence: list[PublishedEvidenceItem] = Field(default_factory=list)
    app_invocation_enabled: bool = False


class AppInvocationRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    input_data: dict[str, str | int | float | bool] = Field(alias="input")


class AppDecisionAnswer(BaseModel):
    type: Literal["choice"]
    choice: str
    confidence: float | None = None
    probabilities: dict[str, float] = Field(default_factory=dict)


class AppInvocationResponse(BaseModel):
    kind: Literal["openrouter_decisions"]
    model: str
    answers: dict[str, AppDecisionAnswer]


class PdfRect(BaseModel):
    x: float = Field(ge=0, le=1)
    y: float = Field(ge=0, le=1)
    width: float = Field(gt=0, le=1)
    height: float = Field(gt=0, le=1)


AnnotationType = Literal[
    "text_highlight",
    "area_highlight",
    "comment",
    "page_note",
    "bookmark",
    "citation_marker",
]


class PdfImportResult(BaseModel):
    document: Document


class PdfPage(BaseModel):
    document_id: str
    page_number: int
    text: str


class PdfSearchResult(PdfPage):
    snippet: str


class AnnotationFields(BaseModel):
    selected_text: str | None = Field(default=None, max_length=20_000)
    note: str | None = Field(default=None, max_length=20_000)
    geometry: list[PdfRect] = Field(default_factory=list, max_length=100)
    tags: list[str] = Field(default_factory=list, max_length=50)
    color: str = Field(default="#f0c75e", pattern=r"^#[0-9a-fA-F]{6}$")


class AnnotationSnapshot(AnnotationFields):
    annotation_id: str
    document_id: str
    page_number: int
    annotation_type: AnnotationType
    version: int
    deleted: bool


class Annotation(AnnotationSnapshot):
    created_by: str
    created_by_name: str
    updated_by: str
    updated_by_name: str
    created_at: str
    updated_at: str


class CreateAnnotation(AnnotationFields):
    model_config = ConfigDict(extra="forbid")
    page_number: int = Field(ge=1)
    annotation_type: AnnotationType


class UpdateAnnotation(AnnotationFields):
    model_config = ConfigDict(extra="forbid")
    expected_version: int = Field(ge=1)


class AnnotationEvent(BaseModel):
    event_id: str
    annotation_id: str
    document_id: str
    actor_id: str
    actor_display_name: str
    actor_kind: str
    operation: Literal["create", "update", "delete"]
    version: int
    snapshot: AnnotationSnapshot
    created_at: str


class ChatRuntimeConfig(BaseModel):
    status: Literal["disabled", "missing_credential", "ready", "unreachable", "incompatible"]
    inference_enabled: bool
    message: str
    transport: Literal["chatkit"] = "chatkit"
    transport_status: Literal["ready", "misconfigured"]
    transport_message: str
    chat_enabled: bool
    domain_key: str
    default_model: str
    available_models: list[ChatModelInfo]
    reasoning_effort: Literal["none", "low", "medium", "high", "xhigh", "max"]
    autonomy_mode: AutonomyMode
    workspace_agent: bool


class ChatModelInfo(BaseModel):
    id: str
    model_id: str
    connection_id: str
    connection_name: str
    name: str
    publisher: str
    protocol: Literal["openai_responses", "openai_chat_completions"]
    compatibility: Literal["verified", "unknown", "unsupported"]
    supports_tools: bool | None
    supports_reasoning: bool | None
    supports_images: bool | None
    operator_override: bool
    enabled: bool


ReasoningEffort = Literal["none", "low", "medium", "high", "xhigh", "max"]


class SavedChatAgentSettings(BaseModel):
    """The stored choices. A null field follows the server's environment."""

    workspace_agent: bool
    reasoning_effort: ReasoningEffort | None
    max_steps: int | None
    web_research: bool | None
    version: int


class ChatAgentSettings(SavedChatAgentSettings):
    """The stored choices, and what a run started now would use."""

    workspace_agent_active: bool
    effective_reasoning_effort: ReasoningEffort
    effective_max_steps: int
    effective_web_research: bool
    web_research_available: bool


class UpdateChatAgentSettings(BaseModel):
    model_config = ConfigDict(extra="forbid")

    expected_version: int = Field(ge=1)
    workspace_agent: bool
    reasoning_effort: ReasoningEffort | None = None
    max_steps: int | None = Field(default=None, ge=1, le=200)
    web_research: bool | None = None


class ChatModelSettings(BaseModel):
    workspace_enabled: bool
    autonomy_mode: AutonomyMode
    default_model: str
    enabled_models: list[str]
    catalog: list[ChatModelInfo]
    catalog_fetched_at: str | None
    version: int


class ChatModelSelectionUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    expected_version: int = Field(ge=1)
    workspace_enabled: bool
    autonomy_mode: AutonomyMode = "review"
    default_model: str = Field(min_length=1, max_length=320)
    enabled_models: list[str] = Field(min_length=1, max_length=100)
    unknown_model_overrides: list[str] = Field(default_factory=list, max_length=100)


class ProviderConnection(BaseModel):
    connection_id: str
    name: str
    preset: str | None
    protocol: Literal["openai_responses", "openai_chat_completions"]
    base_url: str
    credential_env: str | None
    credential_present: bool
    enabled: bool
    version: int
    status: Literal["disabled", "missing_credential", "ready", "unreachable", "incompatible"]
    last_checked_at: str | None
    last_error: str | None


class CreateProviderConnection(BaseModel):
    model_config = ConfigDict(extra="forbid")

    connection_id: str = Field(min_length=2, max_length=64)
    name: str = Field(min_length=1, max_length=120)
    protocol: Literal["openai_responses", "openai_chat_completions"]
    base_url: str = Field(min_length=8, max_length=500)
    credential_env: str | None = Field(default=None, max_length=128)
    enabled: bool = True


class UpdateProviderConnection(BaseModel):
    model_config = ConfigDict(extra="forbid")

    expected_version: int = Field(ge=1)
    name: str = Field(min_length=1, max_length=120)
    protocol: Literal["openai_responses", "openai_chat_completions"]
    base_url: str = Field(min_length=8, max_length=500)
    credential_env: str | None = Field(default=None, max_length=128)
    enabled: bool


class ProviderConnectionTest(BaseModel):
    connection: ProviderConnection
    discovered_models: int
    message: str


class ChatProposalEvidence(BaseModel):
    context_id: str
    document_id: str
    revision_id: str
    selected_text: str
    pdf_page_number: int | None
    annotation_id: str | None


class ChatProposalCitation(BaseModel):
    document_id: str
    revision_id: str | None = None
    title: str | None = None
    path: str | None = None
    page_number: int | None = None
    annotation_id: str | None = None
    snippet: str = ""
    location: str | None = None
    quote_start: int | None = None
    quote_end: int | None = None
    available: bool = True


class ChatProposalSource(BaseModel):
    document_id: str
    revision_id: str | None = None
    title: str
    path: str
    page_number: int | None = None


class ChatProposalSummary(BaseModel):
    proposal_id: str
    thread_id: str | None
    document_id: str
    expected_revision_id: str
    summary: str | None
    status: Literal["pending", "applied", "stale", "dismissed"]
    applied_revision_id: str | None
    created_at: str


ChatProposalStatus = Literal["pending", "applied", "stale", "dismissed"]


class ChatProposal(BaseModel):
    proposal_id: str
    thread_id: str | None
    document_id: str
    expected_revision_id: str
    content: str
    summary: str | None
    status: ChatProposalStatus
    applied_revision_id: str | None
    created_at: str
    applied_at: str | None
    evidence: ChatProposalEvidence | None = None
    evidence_status: Literal["not_recorded", "recorded", "unavailable"] = "not_recorded"
    rationale: str | None = None
    judgment_needed: str | None = None
    citations: list[ChatProposalCitation] = Field(default_factory=list)
    sources_retrieved: list[ChatProposalSource] = Field(default_factory=list)
    run_id: str | None = None
    sources_retrieved_truncated: bool = False
    applied_content: str | None = None
    model_opinion: str | None = None


class ApplyChatProposal(MutationRequest):
    expected_revision_id: str
    content: str | None = Field(default=None, max_length=2_000_000)


class DismissChatProposal(MutationRequest):
    reason: str | None = Field(default=None, max_length=500)


class CreateChatTurnContext(MutationRequest):
    entry_point: Literal["workspace", "document"]
    project_id: str | None = Field(default=None, min_length=1, max_length=200)
    instructions_override: str | None = Field(default=None, max_length=2000)
    document_id: str | None = Field(default=None, max_length=200)
    revision_id: str | None = Field(default=None, max_length=200)
    pdf_page_number: int | None = Field(default=None, ge=1)
    annotation_id: str | None = Field(default=None, max_length=200)
    selected_text: str = Field(default="", max_length=20_000)
    timezone: str | None = Field(default=None, max_length=100)


class ChatTurnContext(BaseModel):
    context_id: str
    entry_point: Literal["workspace", "document"]
    document_id: str | None
    revision_id: str | None
    pdf_page_number: int | None
    annotation_id: str | None
    selection_digest: str
    selected_characters: int
    created_at: str


class ChatEffectDecision(MutationRequest):
    verdict: Literal["approve", "deny"]
    argument_digest: str = Field(pattern=r"^[a-f0-9]{64}$")
    reason: str | None = Field(default=None, max_length=500)


class ChatEffect(BaseModel):
    effect_id: str
    thread_id: str
    requested_by: str
    capability_id: Literal[
        "create_document",
        "update_chat_profile",
        "update_chat_memory",
        "correct_task_state",
        "publish_document",
        "apply_workspace_organization_plan",
        "update_project",
        "update_publication",
        "annotate_pdf",
    ]
    capability_version: int
    argument_digest: str
    preview: dict[str, object]
    effect_class: Literal["write", "external"]
    risk: Literal["workspace", "external"]
    status: Literal[
        "proposed",
        "pending_approval",
        "approved",
        "denied",
        "executing",
        "completed",
        "failed",
        "expired",
        "cancelled",
    ]
    expires_at: str
    resource_type: str | None
    resource_id: str | None
    result: dict[str, object] | None
    failure: dict[str, object] | None
    created_at: str
    decided_at: str | None
    completed_at: str | None
    acknowledged_at: str | None = None
    acknowledged_by: str | None = None


class ChatEffectDecisionResult(BaseModel):
    effect: ChatEffect
    client_result: dict[str, object]


class AcknowledgeChatEffectsRequest(BaseModel):
    effect_ids: list[str] = Field(min_length=1, max_length=100)


class ChatEffectsAcknowledgementResult(BaseModel):
    acknowledged_ids: list[str]
    acknowledged_at: str
    effects: list[ChatEffect]


class ChatEffectsSummary(BaseModel):
    thread_id: str
    total_attention: int
    recovering_active: int
    retryable_failures: int
    terminal_failures: int
    total_history: int


ProjectRole = Literal["source", "draft", "output", "note", "decision"]


class ProjectTab(BaseModel):
    model_config = ConfigDict(extra="forbid", serialize_by_alias=True, validate_by_name=True)
    document_id: str = Field(alias="documentId", min_length=1)
    title: str
    pinned: bool


class ProjectGroup(BaseModel):
    model_config = ConfigDict(extra="forbid", serialize_by_alias=True, validate_by_name=True)
    kind: Literal["group"]
    id: str = Field(min_length=1)
    tabs: list[ProjectTab] = Field(max_length=100)
    active_tab_id: str | None = Field(alias="activeTabId")


class ProjectSplit(BaseModel):
    model_config = ConfigDict(extra="forbid")
    kind: Literal["split"]
    id: str = Field(min_length=1)
    direction: Literal["horizontal", "vertical"]
    ratio: float = Field(ge=10, le=90)
    first: ProjectGroup | ProjectSplit
    second: ProjectGroup | ProjectSplit


class ProjectClosedTab(BaseModel):
    model_config = ConfigDict(extra="forbid", serialize_by_alias=True, validate_by_name=True)
    group_id: str = Field(alias="groupId", min_length=1)
    tab: ProjectTab


class ProjectLayout(BaseModel):
    model_config = ConfigDict(extra="forbid", serialize_by_alias=True, validate_by_name=True)
    schema_version: Literal[1] = Field(alias="schemaVersion")
    root: ProjectGroup | ProjectSplit
    active_group_id: str = Field(alias="activeGroupId")
    recently_closed: list[ProjectClosedTab] = Field(
        alias="recentlyClosed", default_factory=list, max_length=12
    )

    def groups(self) -> list[ProjectGroup]:
        def visit(node: ProjectGroup | ProjectSplit) -> list[ProjectGroup]:
            return (
                [node] if isinstance(node, ProjectGroup) else visit(node.first) + visit(node.second)
            )

        return visit(self.root)

    @model_validator(mode="after")
    def valid_selection(self) -> ProjectLayout:
        def node_ids(node: ProjectGroup | ProjectSplit) -> list[str]:
            return (
                [node.id]
                if isinstance(node, ProjectGroup)
                else [node.id, *node_ids(node.first), *node_ids(node.second)]
            )

        all_ids = node_ids(self.root)
        if len(set(all_ids)) != len(all_ids):
            raise ValueError("Layout node IDs must be unique")
        groups = self.groups()
        ids = [g.id for g in groups]
        if len(groups) > 16 or len(set(ids)) != len(ids) or self.active_group_id not in ids:
            raise ValueError("Layout requires unique groups and a valid active group")
        for group in groups:
            tabs = [t.document_id for t in group.tabs]
            if len(set(tabs)) != len(tabs) or (
                group.active_tab_id is not None and group.active_tab_id not in tabs
            ):
                raise ValueError("Active tab must belong to its group")
        return self


class ProjectDocumentItem(BaseModel):
    project_id: str
    document_id: str
    document_title: str
    document_path: str | None
    content_type: str
    role: ProjectRole
    pinned_page: int | None = None
    notes: str | None = None
    source_revision_id: str | None = None
    current_revision_id: str | None = None
    source_updated: bool = False
    superseded_by_document_id: str | None = None
    superseded_by_title: str | None = None
    excerpt: str = ""
    updated_at: str
    created_at: str


class ProjectThreadItem(BaseModel):
    project_id: str
    thread_id: str
    title: str | None = None
    created_at: str


class ProjectAnnotationItem(BaseModel):
    project_id: str
    annotation_id: str
    document_id: str
    page_number: int
    annotation_type: str
    selected_text: str | None = None
    note: str | None = None
    created_at: str


class ProjectSummary(BaseModel):
    project_id: str
    name: str
    description: str | None = None
    brief_document_id: str | None = None
    brief_document_title: str | None = None
    active_thread_id: str | None = None
    active_document_id: str | None = None
    version: int = 1
    last_worked_at: str | None = None
    document_count: int = 0
    thread_count: int = 0
    annotation_count: int = 0
    created_by: str
    created_at: str
    updated_at: str


class ProjectDetail(ProjectSummary):
    workbench_state_json: str | None = Field(default=None, max_length=200_000)
    documents: list[ProjectDocumentItem] = Field(default_factory=list)
    threads: list[ProjectThreadItem] = Field(default_factory=list)
    annotations: list[ProjectAnnotationItem] = Field(default_factory=list)


class CreateProject(MutationRequest):
    name: str = Field(min_length=1, max_length=120)
    description: str | None = Field(default=None, max_length=2000)
    brief_document_id: str | None = None
    create_brief: bool = True


class UpdateProject(MutationRequest):
    expected_version: int | None = Field(default=None, ge=1)
    name: str | None = Field(default=None, min_length=1, max_length=120)
    description: str | None = Field(default=None, max_length=2000)
    brief_document_id: str | None = None
    workbench_state_json: str | None = Field(default=None, max_length=200_000)
    active_thread_id: str | None = None
    active_document_id: str | None = None

    @model_validator(mode="after")
    def validate_layout(self) -> UpdateProject:
        if self.workbench_state_json is not None:
            ProjectLayout.model_validate_json(self.workbench_state_json)
        if "name" in self.model_fields_set and (self.name is None or not self.name.strip()):
            raise ValueError("Project name cannot be empty")
        return self


class AddProjectDocument(MutationRequest):
    document_id: str
    role: ProjectRole = "source"
    pinned_page: int | None = Field(default=None, ge=1)
    notes: str | None = Field(default=None, max_length=2000)


class UpdateProjectDocument(MutationRequest):
    expected_version: int | None = Field(default=None, ge=1)
    source_revision_id: str | None = None
    role: ProjectRole | None = None
    pinned_page: int | None = Field(default=None, ge=1)
    notes: str | None = Field(default=None, max_length=2000)


class AddProjectThread(MutationRequest):
    thread_id: str


class AddProjectAnnotation(MutationRequest):
    annotation_id: str


class DocumentComment(BaseModel):
    comment_id: str
    document_id: str
    revision_id: str
    exact: str
    prefix: str = ""
    suffix: str = ""
    start: int
    end: int
    body: str
    resolved_at: str | None = None
    created_by: str
    created_at: str
    version: int = 1


class CreateDocumentCommentRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    revision_id: str
    exact: str = Field(min_length=1, max_length=20_000)
    prefix: str = Field(default="", max_length=2_000)
    suffix: str = Field(default="", max_length=2_000)
    start: int = Field(ge=0)
    end: int = Field(ge=0)
    body: str = Field(min_length=1, max_length=50_000)


class ResolveDocumentCommentRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    resolved: bool = True
    expected_version: int = Field(ge=1)
