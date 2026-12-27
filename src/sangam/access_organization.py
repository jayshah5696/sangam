from __future__ import annotations

import json
import logging
import sqlite3
import uuid
from typing import Literal

from sangam.access_base import (
    DocumentWriteAction,
    DocumentWriteBody,
    reads,
)
from sangam.access_folders import FolderAccess
from sangam.capabilities import Capability
from sangam.db import utc_now
from sangam.errors import (
    ConflictError,
    NotFoundError,
    SangamError,
    ValidationError,
)
from sangam.idempotency import request_hash
from sangam.schemas import (
    ApplyOrganizationPlan,
    DeleteDocument,
    Document,
    DuplicateDocument,
    Folder,
    OrganizationCreateFolder,
    OrganizationCreateTag,
    OrganizationDocumentSnapshot,
    OrganizationDuplicateDocument,
    OrganizationFolderSnapshot,
    OrganizationMaterializeDocument,
    OrganizationMoveDocument,
    OrganizationMoveFolder,
    OrganizationPlanItemResult,
    OrganizationPlanResult,
    OrganizationRestoreDocument,
    OrganizationSnapshotPage,
    OrganizationTagSnapshot,
    OrganizationTrashDocument,
    OrganizationUpdateDocumentMetadata,
    OrganizationUpdateFolderMetadata,
    PathMutation,
    RestoreDocument,
    Tag,
    UpdateDocumentMetadata,
)
from sangam.security import Principal, path_matches
from sangam.service import _content_hash, default_duplicate_path
from sangam.workspace import canonicalize_document_path

logger = logging.getLogger(__name__)


def _plan_resource_type(kind: str) -> Literal["document", "folder", "tag"]:
    if kind == "create_tag":
        return "tag"
    return "document" if "document" in kind else "folder"


def _plan_resource_id(result: Document | Folder | Tag) -> str:
    if isinstance(result, Document):
        return result.document_id
    return result.tag_id if isinstance(result, Tag) else result.folder_id


class OrganizationAccess(FolderAccess):
    """Organization snapshot and plan operations of the workspace boundary."""

    def write_document(
        self,
        principal: Principal,
        *,
        document_id: str,
        action: DocumentWriteAction,
        body: DocumentWriteBody,
        idempotency_key: str,
        if_match: str | None = None,
        if_none_match: str | None = None,
    ) -> Document:
        """Apply one document write; the composed service supplies the shared write path."""
        raise NotImplementedError

    def inspect_workspace_organization(
        self,
        principal: Principal,
        *,
        item_type: str | None,
        path_prefix: str | None,
        offset: int,
        limit: int,
        trashed: bool = False,
    ) -> OrganizationSnapshotPage:
        return self.audited(
            principal,
            reads("list_organization", "workspace"),
            lambda: self._inspect_workspace_organization(
                principal,
                item_type=item_type,
                path_prefix=path_prefix,
                offset=offset,
                limit=limit,
                trashed=trashed,
            ),
        )

    def _inspect_workspace_organization(
        self,
        principal: Principal,
        *,
        item_type: str | None,
        path_prefix: str | None,
        offset: int,
        limit: int,
        trashed: bool = False,
    ) -> OrganizationSnapshotPage:
        """Return a bounded, path-authorized snapshot; trashed lists only documents in Trash."""
        if item_type not in {None, "document", "folder", "tag"}:
            raise ValidationError("Unknown organization item type")
        if trashed:
            if item_type not in {None, "document"}:
                raise ValidationError("Only documents can be listed from Trash")
            item_type = "document"
        normalized_prefix = (
            self.organization.normalize_folder_path(path_prefix) if path_prefix else None
        )
        allowed = self.policy.allowed_prefixes(principal, Capability.READ)
        document_prefixes = allowed
        if normalized_prefix is not None:
            if allowed is None:
                document_prefixes = (normalized_prefix,)
            else:
                document_prefixes = tuple(
                    normalized_prefix if path_matches(prefix, normalized_prefix) else prefix
                    for prefix in allowed
                    if path_matches(prefix, normalized_prefix)
                    or path_matches(normalized_prefix, prefix)
                )
        items: list[
            OrganizationDocumentSnapshot | OrganizationFolderSnapshot | OrganizationTagSnapshot
        ] = []
        source_limit = offset + limit + 1
        if item_type in {None, "document"}:
            documents = self.documents.search_documents(
                path_prefixes=document_prefixes,
                sort="path",
                limit=source_limit,
                offset=0,
                trashed=trashed,
            )
            items.extend(
                OrganizationDocumentSnapshot(
                    document_id=document.document_id,
                    title=document.title,
                    content_type=document.content_type,
                    path=document.path,
                    current_revision_id=document.current_revision_id,
                    metadata_version=document.metadata_version,
                    category=document.category,
                    tags=document.tags,
                    deleted=document.deleted,
                )
                for document in documents
                if normalized_prefix is None or path_matches(normalized_prefix, document.path)
            )
        if item_type in {None, "folder"}:
            for folder in self._visible_folders(principal):
                if allowed == () or (
                    allowed is not None
                    and not any(
                        path_matches(prefix, folder.path) or path_matches(folder.path, prefix)
                        for prefix in allowed
                    )
                ):
                    continue
                if normalized_prefix is not None and not path_matches(
                    normalized_prefix, folder.path
                ):
                    continue
                items.append(
                    OrganizationFolderSnapshot(
                        folder_id=folder.folder_id,
                        path=folder.path,
                        metadata_version=folder.metadata_version,
                        category=folder.category,
                        tags=folder.tags,
                        descendant_document_count=folder.document_count,
                    )
                )
        if item_type in {None, "tag"} and allowed is None:
            items.extend(
                OrganizationTagSnapshot(tag_id=tag.tag_id, name=tag.name, color=tag.color)
                for tag in self.organization.list_tags()
            )

        def item_key(
            item: OrganizationDocumentSnapshot
            | OrganizationFolderSnapshot
            | OrganizationTagSnapshot,
        ) -> tuple[str, str, str]:
            if isinstance(item, OrganizationDocumentSnapshot):
                return item.kind, item.path or "", item.document_id
            if isinstance(item, OrganizationFolderSnapshot):
                return item.kind, item.path, item.folder_id
            return item.kind, item.name, item.tag_id

        items.sort(key=item_key)
        page = items[offset : offset + limit]
        return OrganizationSnapshotPage(
            items=page,
            offset=offset,
            limit=limit,
            next_offset=offset + limit if offset + limit < len(items) else None,
        )

    def organization_plan_reaches_readers(
        self, principal: Principal, plan: ApplyOrganizationPlan
    ) -> bool:
        """Whether any operation would change what publication readers see."""
        exposure = self.publications.reader_exposure()
        for operation in self._normalize_organization_plan(plan).operations:
            if isinstance(operation, OrganizationTrashDocument):
                reaches = operation.document_id in exposure.documents or exposure.serves(
                    operation.expected_source_path
                )
            elif isinstance(operation, OrganizationMoveDocument):
                reaches = (
                    operation.document_id in exposure.relative
                    or exposure.serves(operation.expected_source_path)
                    or exposure.serves(operation.destination_path)
                )
            elif isinstance(operation, OrganizationMaterializeDocument):
                reaches = operation.document_id in exposure.relative or exposure.serves(
                    operation.destination_path
                )
            elif isinstance(operation, OrganizationRestoreDocument):
                document = self.documents.get_document(operation.document_id, include_deleted=True)
                reaches = exposure.serves(document.path) or (
                    document.deleted and document.document_id in exposure.documents
                )
            elif isinstance(operation, OrganizationDuplicateDocument):
                source = self.documents.get_document(operation.document_id)
                reaches = exposure.serves(
                    operation.destination_path or default_duplicate_path(source)
                )
            elif isinstance(operation, OrganizationMoveFolder):
                reaches = exposure.serves_under(
                    operation.expected_source_path
                ) or exposure.serves_under(operation.destination_path)
            else:
                reaches = False
            if reaches:
                return True
        return False

    def apply_workspace_organization_plan(
        self,
        principal: Principal,
        *,
        plan: ApplyOrganizationPlan,
        idempotency_key: str,
    ) -> OrganizationPlanResult:
        """Preflight and execute a resumable, bounded organization plan.

        One thread runs a given key at a time, and a concurrent retry waits and then
        returns the first result. An unexpected error leaves the execution
        ``partial`` or ``failed`` with fewer results than operations, which marks it
        as interrupted: the next request with the same key resumes it.
        """
        normalized = self._normalize_organization_plan(plan)
        with self.documents.mutations.organization_plan(principal.actor_id, idempotency_key):
            try:
                return self._run_organization_plan(
                    principal, normalized=normalized, idempotency_key=idempotency_key
                )
            except SangamError:
                raise
            except Exception:
                self._mark_plan_interrupted(principal.actor_id, idempotency_key)
                raise

    @staticmethod
    def _plan_is_settled(recorded: OrganizationPlanResult, plan: ApplyOrganizationPlan) -> bool:
        """Whether a stored result is final rather than the progress of an interrupted run."""
        if len(recorded.items) != len(plan.operations):
            return False
        return recorded.status == "completed" or recorded.completed < len(plan.operations)

    def _mark_plan_interrupted(self, actor_id: str, idempotency_key: str) -> None:
        """Stop an execution from claiming to run, without hiding the error that ended it."""
        try:
            with self.organization.database.transaction() as connection:
                connection.execute(
                    """
                    UPDATE organization_plan_executions
                    SET status = CASE WHEN next_operation > 0 THEN 'partial' ELSE 'failed' END,
                        updated_at = ?
                    WHERE actor_id = ? AND idempotency_key = ? AND status = 'running'
                    """,
                    (utc_now(), actor_id, idempotency_key),
                )
        except sqlite3.Error:
            logger.exception("An interrupted organization plan could not be marked")

    def _run_organization_plan(
        self,
        principal: Principal,
        *,
        normalized: ApplyOrganizationPlan,
        idempotency_key: str,
    ) -> OrganizationPlanResult:
        """Admit or resume one plan execution and run its remaining operations."""
        payload = normalized.model_dump(mode="json")
        digest = request_hash(payload)
        database = self.organization.database
        next_operation = 0
        results: list[OrganizationPlanItemResult] = []
        with database.transaction() as connection:
            existing = connection.execute(
                """
                SELECT argument_digest, result_json, next_operation
                FROM organization_plan_executions
                WHERE actor_id = ? AND idempotency_key = ?
                """,
                (principal.actor_id, idempotency_key),
            ).fetchone()
            if existing:
                if existing["argument_digest"] != digest:
                    raise ConflictError(
                        "The organization idempotency key was used for a different plan"
                    )
                if existing["result_json"]:
                    recorded = OrganizationPlanResult.model_validate_json(existing["result_json"])
                    if self._plan_is_settled(recorded, normalized):
                        return recorded
                    results = list(recorded.items)
                next_operation = existing["next_operation"]
                connection.execute(
                    """
                    UPDATE organization_plan_executions SET status = 'running', updated_at = ?
                    WHERE actor_id = ? AND idempotency_key = ?
                    """,
                    (utc_now(), principal.actor_id, idempotency_key),
                )
            else:
                self._preflight_organization_plan(principal, normalized)
                now = utc_now()
                connection.execute(
                    """
                    INSERT INTO organization_plan_executions(
                        execution_id, actor_id, idempotency_key, argument_digest,
                        normalized_plan_json, status, created_at, updated_at
                    ) VALUES (?, ?, ?, ?, ?, 'running', ?, ?)
                    """,
                    (
                        f"org_{uuid.uuid4().hex}",
                        principal.actor_id,
                        idempotency_key,
                        digest,
                        json.dumps(payload, sort_keys=True, separators=(",", ":")),
                        now,
                        now,
                    ),
                )

        for index, operation in enumerate(
            normalized.operations[next_operation:], start=next_operation
        ):
            child_key = f"{idempotency_key}:{index}"
            try:
                if not self.documents.idempotency.committed(
                    actor_id=principal.actor_id, key=child_key
                ):
                    self._preflight_organization_plan(
                        principal,
                        ApplyOrganizationPlan(operations=[operation]),
                    )
                result = self._execute_organization_operation(
                    principal, operation=operation, idempotency_key=child_key
                )
            except SangamError as error:
                failure_status: Literal["conflicted", "failed"] = (
                    "conflicted" if isinstance(error, ConflictError) else "failed"
                )
                results.append(
                    OrganizationPlanItemResult(
                        index=index,
                        kind=operation.kind,
                        status=failure_status,
                        resource_type=_plan_resource_type(operation.kind),
                        resource_id=getattr(
                            operation, "document_id", getattr(operation, "folder_id", None)
                        ),
                        operation_key=child_key,
                        message=error.message,
                    )
                )
                for skipped_index, skipped in enumerate(
                    normalized.operations[index + 1 :], start=index + 1
                ):
                    results.append(
                        OrganizationPlanItemResult(
                            index=skipped_index,
                            kind=skipped.kind,
                            status="skipped",
                            resource_type=_plan_resource_type(skipped.kind),
                            resource_id=getattr(
                                skipped,
                                "document_id",
                                getattr(skipped, "folder_id", None),
                            ),
                            operation_key=f"{idempotency_key}:{skipped_index}",
                            message="Not attempted after an earlier operation failed",
                        )
                    )
                break
            results.append(
                OrganizationPlanItemResult(
                    index=index,
                    kind=operation.kind,
                    status="completed",
                    resource_type=_plan_resource_type(operation.kind),
                    resource_id=_plan_resource_id(result),
                    path=None if isinstance(result, Tag) else result.path,
                    operation_key=child_key,
                    message="Completed",
                )
            )
            progress = OrganizationPlanResult(
                status="partial",
                argument_digest=digest,
                completed=len(results),
                skipped=0,
                conflicted=0,
                failed=0,
                items=results,
            )
            with database.transaction() as connection:
                connection.execute(
                    """
                    UPDATE organization_plan_executions
                    SET result_json = ?, next_operation = ?, updated_at = ?
                    WHERE actor_id = ? AND idempotency_key = ?
                    """,
                    (
                        progress.model_dump_json(),
                        index + 1,
                        utc_now(),
                        principal.actor_id,
                        idempotency_key,
                    ),
                )
        completed = sum(item.status == "completed" for item in results)
        conflicted = sum(item.status == "conflicted" for item in results)
        failed = sum(item.status == "failed" for item in results)
        skipped_count = sum(item.status == "skipped" for item in results)
        status: Literal["completed", "partial", "failed"]
        if completed == len(normalized.operations):
            status = "completed"
        elif completed:
            status = "partial"
        else:
            status = "failed"
        response = OrganizationPlanResult(
            status=status,
            argument_digest=digest,
            completed=completed,
            skipped=skipped_count,
            conflicted=conflicted,
            failed=failed,
            items=results,
        )
        with database.transaction() as connection:
            connection.execute(
                """
                UPDATE organization_plan_executions
                SET status = ?, result_json = ?, next_operation = ?, updated_at = ?
                WHERE actor_id = ? AND idempotency_key = ?
                """,
                (
                    status,
                    response.model_dump_json(),
                    completed,
                    utc_now(),
                    principal.actor_id,
                    idempotency_key,
                ),
            )
        return response

    def organization_plan_started(self, *, actor_id: str, idempotency_key: str) -> bool:
        """Whether a plan under this key was admitted, so a retry resumes it."""
        with self.organization.database.connection() as connection:
            return (
                connection.execute(
                    "SELECT 1 FROM organization_plan_executions "
                    "WHERE actor_id = ? AND idempotency_key = ?",
                    (actor_id, idempotency_key),
                ).fetchone()
                is not None
            )

    def _normalize_organization_plan(self, plan: ApplyOrganizationPlan) -> ApplyOrganizationPlan:
        operations: list[dict[str, object]] = []
        for operation in plan.operations:
            data = operation.model_dump(mode="json")
            if isinstance(
                operation,
                (OrganizationCreateFolder, OrganizationMoveFolder),
            ):
                path_key = "path" if operation.kind == "create_folder" else "destination_path"
                data[path_key] = self.organization.normalize_folder_path(str(data[path_key]))
            if isinstance(operation, OrganizationMoveFolder):
                data["expected_source_path"] = self.organization.normalize_folder_path(
                    operation.expected_source_path
                )
            if isinstance(operation, (OrganizationMoveDocument, OrganizationMaterializeDocument)):
                if isinstance(operation, OrganizationMoveDocument):
                    data["expected_source_path"] = canonicalize_document_path(
                        operation.expected_source_path
                    )
                data["destination_path"] = canonicalize_document_path(operation.destination_path)
            if isinstance(operation, OrganizationTrashDocument):
                data["expected_source_path"] = canonicalize_document_path(
                    operation.expected_source_path
                )
            if isinstance(operation, OrganizationDuplicateDocument) and operation.destination_path:
                data["destination_path"] = canonicalize_document_path(operation.destination_path)
            if "tag_ids" in data:
                data["tag_ids"] = sorted(set(data["tag_ids"]))
            if "expected_tag_ids" in data:
                data["expected_tag_ids"] = sorted(set(data["expected_tag_ids"]))
            if "category" in data:
                category = data["category"]
                data["category"] = (
                    str(category).strip() if category and str(category).strip() else None
                )
            operations.append(data)
        return ApplyOrganizationPlan.model_validate({"operations": operations})

    def preflight_organization_plan(
        self, principal: Principal, plan: ApplyOrganizationPlan
    ) -> None:
        """Refuse a plan whose operations could not all start from the current state."""
        tag_ids = {item.tag_id for item in self.organization.list_tags()}
        planned_destinations: set[str] = set()

        def require_free(destination: str, document_id: str | None = None) -> None:
            """Refuse a path held by another document, even a trashed one, or by a folder."""
            holder = self.documents.find_path_holder(destination)
            if holder is not None and holder.document_id != document_id:
                if holder.deleted:
                    raise ConflictError(f"A document in Trash still holds that path: {destination}")
                raise ConflictError(f"Destination document already exists: {destination}")
            if self.organization.find_folder_id(destination) is not None:
                raise ConflictError(f"Destination folder already exists: {destination}")

        def require_no_live_document(folder_path: str) -> None:
            """Refuse a folder path held by a live document; Trash does not block folders."""
            holder = self.documents.find_path_holder(folder_path)
            if holder is not None and not holder.deleted:
                raise ConflictError(f"Destination document already exists: {folder_path}")

        for operation in plan.operations:
            if isinstance(operation, OrganizationCreateFolder):
                normalized_folder = self.organization.normalize_folder_path(operation.path)
                self.policy.require(principal, Capability.CREATE, normalized_folder)
                if self.organization.find_folder_id(normalized_folder) is not None:
                    raise ConflictError(f"Destination folder already exists: {normalized_folder}")
                require_no_live_document(normalized_folder)
                if self.documents.workspace.folder_path_is_file(normalized_folder):
                    raise ConflictError(f"A workspace file already exists: {normalized_folder}")
                destination = normalized_folder
            elif isinstance(operation, OrganizationMoveDocument):
                document = self.documents.find_document_summary(operation.document_id)
                if document is None or document.deleted:
                    raise ConflictError(f"Document no longer exists: {operation.document_id}")
                if document.path != operation.expected_source_path:
                    raise ConflictError(
                        "Document source path changed",
                        details={
                            "document_id": operation.document_id,
                            "current_path": document.path,
                        },
                    )
                if document.current_revision_id != operation.expected_revision_id:
                    raise ConflictError(
                        "Document revision changed",
                        details={
                            "document_id": operation.document_id,
                            "current_revision_id": document.current_revision_id,
                        },
                    )
                normalized_destination = self.documents.normalize_document_path(
                    operation.destination_path
                )
                if normalized_destination == document.path:
                    raise ValidationError("An organization plan cannot contain a no-op move")
                self.documents._validate_path_type(normalized_destination, document.content_type)
                self.policy.require(principal, Capability.MOVE, document.path)
                self.policy.require(principal, Capability.MOVE, normalized_destination)
                require_free(normalized_destination, operation.document_id)
                self.documents._check_workspace_target(
                    normalized_destination, document.content_hash
                )
                destination = normalized_destination
            elif isinstance(operation, OrganizationMaterializeDocument):
                document = self.documents.find_document_summary(operation.document_id)
                if document is None or document.deleted:
                    raise ConflictError(f"Document no longer exists: {operation.document_id}")
                if document.path is not None:
                    raise ConflictError(
                        "Document is already materialized",
                        details={
                            "document_id": operation.document_id,
                            "current_path": document.path,
                        },
                    )
                if document.current_revision_id != operation.expected_revision_id:
                    raise ConflictError(
                        "Document revision changed",
                        details={
                            "document_id": operation.document_id,
                            "current_revision_id": document.current_revision_id,
                        },
                    )
                if document.content_type == "application/pdf":
                    raise ValidationError("PDFs are materialized when they are imported")
                normalized_destination = self.documents.normalize_document_path(
                    operation.destination_path
                )
                self.documents._validate_path_type(normalized_destination, document.content_type)
                self.policy.require(principal, Capability.MOVE, None)
                self.policy.require(principal, Capability.MOVE, normalized_destination)
                require_free(normalized_destination, operation.document_id)
                self.documents._check_workspace_target(
                    normalized_destination, document.content_hash
                )
                destination = normalized_destination
            elif isinstance(operation, OrganizationTrashDocument):
                document = self.documents.find_document_summary(operation.document_id)
                if document is None or document.deleted:
                    raise ConflictError(f"Document no longer exists: {operation.document_id}")
                if document.path != operation.expected_source_path:
                    raise ConflictError(
                        "Document source path changed",
                        details={
                            "document_id": operation.document_id,
                            "current_path": document.path,
                        },
                    )
                if document.current_revision_id != operation.expected_revision_id:
                    raise ConflictError(
                        "Document revision changed",
                        details={
                            "document_id": operation.document_id,
                            "current_revision_id": document.current_revision_id,
                        },
                    )
                self.policy.require(principal, Capability.DELETE, document.path)
                destination = ""
            elif isinstance(operation, OrganizationCreateTag):
                self.policy.require_administrator(principal)
                clash = next(
                    (
                        tag
                        for tag in self.organization.list_tags()
                        if tag.name.casefold() == " ".join(operation.name.split()).casefold()
                    ),
                    None,
                )
                if clash is not None:
                    raise ConflictError(
                        f"Tag already exists: {clash.name}",
                        details={"tag_id": clash.tag_id},
                    )
                destination = ""
            elif isinstance(operation, OrganizationRestoreDocument):
                try:
                    document = self.documents.get_document(
                        operation.document_id, include_deleted=True
                    )
                except NotFoundError as error:
                    raise ConflictError(
                        f"Document no longer exists: {operation.document_id}"
                    ) from error
                if document.current_revision_id != operation.expected_revision_id:
                    raise ConflictError(
                        "Document revision changed",
                        details={
                            "document_id": operation.document_id,
                            "current_revision_id": document.current_revision_id,
                        },
                    )
                self.policy.require(principal, Capability.RESTORE, document.path)
                if document.content_type == "application/pdf":
                    if not document.deleted:
                        raise ValidationError(
                            "Immutable PDF source bytes cannot be restored as text revisions"
                        )
                    restored_hash = document.content_hash
                else:
                    restored_content = self.documents.revision_content(
                        operation.document_id, operation.revision_id
                    )
                    restored_hash = _content_hash(restored_content)
                destination = ""
                if document.deleted and document.path:
                    require_free(document.path, operation.document_id)
                    self.documents._check_workspace_target(document.path, restored_hash)
                    destination = document.path
            elif isinstance(operation, OrganizationDuplicateDocument):
                document = self.documents.find_document_summary(operation.document_id)
                if document is None or document.deleted:
                    raise ConflictError(f"Document no longer exists: {operation.document_id}")
                if document.current_revision_id != operation.expected_revision_id:
                    raise ConflictError(
                        "Document revision changed",
                        details={
                            "document_id": operation.document_id,
                            "current_revision_id": document.current_revision_id,
                        },
                    )
                self.policy.require(principal, Capability.READ, document.path)
                target = operation.destination_path or default_duplicate_path(document)
                destination = ""
                if target:
                    destination = self.documents.normalize_document_path(target)
                    self.documents._validate_path_type(destination, document.content_type)
                    require_free(destination)
                    self.documents._check_workspace_target(destination, document.content_hash)
                self.policy.require(principal, Capability.CREATE, destination or None)
            elif isinstance(operation, OrganizationMoveFolder):
                folder = self.organization.find_folder(operation.folder_id)
                if folder is None:
                    raise ConflictError(f"Folder no longer exists: {operation.folder_id}")
                if folder.path != operation.expected_source_path:
                    raise ConflictError(
                        "Folder source path changed",
                        details={"folder_id": operation.folder_id, "current_path": folder.path},
                    )
                if folder.document_count != operation.expected_descendant_documents:
                    raise ConflictError(
                        "Folder contents changed",
                        details={
                            "folder_id": operation.folder_id,
                            "current_descendant_documents": folder.document_count,
                        },
                    )
                normalized_destination = self.organization.normalize_folder_path(
                    operation.destination_path
                )
                if normalized_destination == folder.path:
                    raise ValidationError("An organization plan cannot contain a no-op move")
                if path_matches(folder.path, normalized_destination):
                    raise ValidationError("A folder cannot be moved inside itself")
                self.policy.require(principal, Capability.MOVE, folder.path)
                self.policy.require(principal, Capability.MOVE, normalized_destination)
                owner = self.organization.find_folder_id(normalized_destination)
                if owner is not None and owner != operation.folder_id:
                    raise ConflictError(
                        f"Destination folder already exists: {normalized_destination}"
                    )
                require_no_live_document(normalized_destination)
                if self.documents.workspace.folder_path_exists(normalized_destination):
                    raise ConflictError(
                        f"Destination folder path already exists: {normalized_destination}"
                    )
                destination = normalized_destination
            elif isinstance(operation, OrganizationUpdateDocumentMetadata):
                document = self.documents.find_document_summary(operation.document_id)
                if document is None or document.deleted:
                    raise ConflictError(f"Document no longer exists: {operation.document_id}")
                if document.metadata_version != operation.expected_metadata_version:
                    raise ConflictError("Document metadata changed")
                if (
                    document.category != operation.expected_category
                    or sorted(tag.tag_id for tag in document.tags) != operation.expected_tag_ids
                ):
                    raise ConflictError("Document metadata no longer matches the reviewed plan")
                if (
                    operation.category == operation.expected_category
                    and operation.tag_ids == operation.expected_tag_ids
                ):
                    raise ValidationError(
                        "An organization plan cannot contain a no-op metadata update"
                    )
                self.policy.require(principal, Capability.TAG, document.path)
                destination = ""
            elif isinstance(operation, OrganizationUpdateFolderMetadata):
                folder = self.organization.find_folder(operation.folder_id)
                if folder is None:
                    raise ConflictError(f"Folder no longer exists: {operation.folder_id}")
                if folder.metadata_version != operation.expected_metadata_version:
                    raise ConflictError("Folder metadata changed")
                if (
                    folder.category != operation.expected_category
                    or sorted(tag.tag_id for tag in folder.tags) != operation.expected_tag_ids
                ):
                    raise ConflictError("Folder metadata no longer matches the reviewed plan")
                if (
                    operation.category == operation.expected_category
                    and operation.tag_ids == operation.expected_tag_ids
                ):
                    raise ValidationError(
                        "An organization plan cannot contain a no-op metadata update"
                    )
                self.policy.require(principal, Capability.TAG, folder.path)
                destination = ""
            else:
                raise ValidationError("Unsupported organization operation")
            operation_tags = getattr(operation, "tag_ids", [])
            missing_tags = [tag_id for tag_id in operation_tags if tag_id not in tag_ids]
            if missing_tags:
                raise ValidationError(
                    "One or more tags do not exist", details={"tag_ids": missing_tags}
                )
            if destination:
                if destination in planned_destinations:
                    raise ConflictError(f"Two operations target the same path: {destination}")
                planned_destinations.add(destination)

    _preflight_organization_plan = preflight_organization_plan

    def _execute_organization_operation(
        self,
        principal: Principal,
        *,
        operation: OrganizationCreateFolder
        | OrganizationMoveDocument
        | OrganizationMaterializeDocument
        | OrganizationTrashDocument
        | OrganizationRestoreDocument
        | OrganizationDuplicateDocument
        | OrganizationCreateTag
        | OrganizationMoveFolder
        | OrganizationUpdateDocumentMetadata
        | OrganizationUpdateFolderMetadata,
        idempotency_key: str,
    ) -> Document | Folder | Tag:
        if isinstance(operation, OrganizationCreateFolder):
            return self.create_folder(
                principal,
                path=operation.path,
                category=operation.category,
                tag_ids=operation.tag_ids,
                idempotency_key=idempotency_key,
            )
        if isinstance(operation, OrganizationMoveDocument):
            return self.write_document(
                principal,
                document_id=operation.document_id,
                action="move",
                body=PathMutation(
                    expected_revision_id=operation.expected_revision_id,
                    path=operation.destination_path,
                    summary="Applied workspace organization plan",
                ),
                idempotency_key=idempotency_key,
            )
        if isinstance(operation, OrganizationMaterializeDocument):
            return self.write_document(
                principal,
                document_id=operation.document_id,
                action="materialize",
                body=PathMutation(
                    expected_revision_id=operation.expected_revision_id,
                    path=operation.destination_path,
                    summary="Saved draft through workspace organization plan",
                ),
                idempotency_key=idempotency_key,
            )
        if isinstance(operation, OrganizationTrashDocument):
            return self.write_document(
                principal,
                document_id=operation.document_id,
                action="delete",
                body=DeleteDocument(
                    expected_revision_id=operation.expected_revision_id,
                    summary="Moved to trash by workspace organization plan",
                ),
                idempotency_key=idempotency_key,
            )
        if isinstance(operation, OrganizationCreateTag):
            return self.create_tag(
                principal,
                name=operation.name,
                color=operation.color,
                idempotency_key=idempotency_key,
            )
        if isinstance(operation, OrganizationRestoreDocument):
            return self.write_document(
                principal,
                document_id=operation.document_id,
                action="restore",
                body=RestoreDocument(
                    expected_revision_id=operation.expected_revision_id,
                    revision_id=operation.revision_id,
                    summary="Restored by workspace organization plan",
                ),
                idempotency_key=idempotency_key,
            )
        if isinstance(operation, OrganizationDuplicateDocument):
            return self.write_document(
                principal,
                document_id=operation.document_id,
                action="duplicate",
                body=DuplicateDocument(
                    expected_revision_id=operation.expected_revision_id,
                    title=operation.title,
                    path=operation.destination_path,
                ),
                idempotency_key=idempotency_key,
            )
        if isinstance(operation, OrganizationMoveFolder):
            return self.move_folder(
                principal,
                folder_id=operation.folder_id,
                path=operation.destination_path,
                idempotency_key=idempotency_key,
            )
        if isinstance(operation, OrganizationUpdateDocumentMetadata):
            return self.write_document(
                principal,
                document_id=operation.document_id,
                action="tag",
                body=UpdateDocumentMetadata(
                    expected_metadata_version=operation.expected_metadata_version,
                    category=operation.category,
                    tag_ids=operation.tag_ids,
                ),
                idempotency_key=idempotency_key,
            )
        return self.update_folder_metadata(
            principal,
            folder_id=operation.folder_id,
            expected_metadata_version=operation.expected_metadata_version,
            category=operation.category,
            tag_ids=operation.tag_ids,
            idempotency_key=idempotency_key,
        )
