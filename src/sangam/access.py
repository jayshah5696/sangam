from __future__ import annotations

import difflib
import sqlite3

from sangam.access_base import (
    Action,
    Audited,
    DocumentWriteAction,
    DocumentWriteBody,
    RetryHttpMutationError,
    reads,
    writes,
)
from sangam.access_comments import CommentAccess
from sangam.access_organization import OrganizationAccess
from sangam.access_pdf import PdfAccess
from sangam.access_publications import PublicationAccess
from sangam.capabilities import Capability
from sangam.conditions import (
    ConditionalMutation,
    Preconditions,
    artifact_etag,
    conditional_mutation,
    document_etag,
)
from sangam.document_assets import (
    ATTACHMENTS_FOLDER,
    StoredAsset,
    resolve_asset_reference,
)
from sangam.errors import (
    AuthorizationError,
    ConflictError,
    IdempotencyError,
    ValidationError,
)
from sangam.idempotency import request_hash
from sangam.schemas import (
    TEXT_CONTENT_TYPES,
    DeleteDocument,
    Document,
    DocumentAsset,
    DocumentChange,
    DocumentSummary,
    DuplicateDocument,
    PathMutation,
    RestoreDocument,
    Revision,
    RevisionDiff,
    RevisionPage,
    TrustedPreviewGrant,
    UpdateDocument,
    UpdateDocumentMetadata,
    UpdateDocumentTrust,
)
from sangam.security import Principal, sanitize_sensitive_text
from sangam.service import default_duplicate_path

__all__ = ["Action", "Audited", "WorkspaceAccessService", "reads", "writes"]

_DOCUMENT_WRITE_CAPABILITY: dict[DocumentWriteAction, Capability | None] = {
    "update": Capability.UPDATE,
    "duplicate": Capability.READ,
    "tag": Capability.TAG,
    "materialize": Capability.MOVE,
    "move": Capability.MOVE,
    "delete": Capability.DELETE,
    "restore": Capability.RESTORE,
    "trust": None,
}


def detect_line_ending(text: str) -> str:
    if "\r\n" in text:
        return "crlf"
    if "\n" in text:
        return "lf"
    if "\r" in text:
        return "cr"
    return "none"


def compute_document_diff(
    old_content: str,
    new_content: str,
    fromfile: str = "before",
    tofile: str = "current",
) -> tuple[str, int, int, dict[str, object]]:
    if old_content == new_content:
        return (
            "",
            0,
            0,
            {
                "line_ending": detect_line_ending(new_content),
                "final_newline": new_content.endswith(("\n", "\r")),
            },
        )

    a_lines = old_content.splitlines(keepends=True)
    b_lines = new_content.splitlines(keepends=True)

    raw_diff = list(
        difflib.unified_diff(
            a_lines,
            b_lines,
            fromfile=fromfile,
            tofile=tofile,
            lineterm="",
        )
    )
    if not raw_diff:
        return (
            "",
            0,
            0,
            {
                "line_ending": detect_line_ending(new_content),
                "final_newline": new_content.endswith(("\n", "\r")),
            },
        )

    formatted_lines: list[str] = []
    lines_added = 0
    lines_removed = 0
    in_hunks = False

    for idx, line in enumerate(raw_diff):
        if idx < 2 and (line.startswith(("---", "+++"))):
            formatted_lines.append(line + "\n")
            continue

        if line.startswith("@@") and "@@" in line[2:]:
            in_hunks = True
            formatted_lines.append(line + "\n")
            continue

        if not in_hunks:
            formatted_lines.append(line + "\n")
            continue

        has_newline = line.endswith(("\n", "\r"))
        clean_line = line[:-1] if line.endswith("\n") else line

        if line.startswith("+"):
            lines_added += 1
            formatted_lines.append(clean_line + "\n")
            if not has_newline:
                formatted_lines.append("\\ No newline at end of file\n")
        elif line.startswith("-"):
            lines_removed += 1
            formatted_lines.append(clean_line + "\n")
            if not has_newline:
                formatted_lines.append("\\ No newline at end of file\n")
        elif line.startswith(" "):
            formatted_lines.append(clean_line + "\n")
            if not has_newline:
                formatted_lines.append("\\ No newline at end of file\n")
        else:
            formatted_lines.append(line + "\n")

    metadata: dict[str, object] = {
        "line_ending": detect_line_ending(new_content),
        "final_newline": new_content.endswith(("\n", "\r")),
    }
    diff = "".join(formatted_lines)
    safe_old = sanitize_sensitive_text(old_content)
    safe_new = sanitize_sensitive_text(new_content)
    if safe_old != old_content or safe_new != new_content:
        diff = compute_document_diff(safe_old, safe_new, fromfile, tofile)[0] or "[REDACTED]\n"
    return diff, lines_added, lines_removed, metadata


class WorkspaceAccessService(PdfAccess, CommentAccess, PublicationAccess, OrganizationAccess):
    """Public workspace boundary that authenticates policy before domain services run."""

    def http_document_read(
        self,
        principal: Principal,
        *,
        document_id: str,
        if_match: str | None,
        if_none_match: str | None,
        artifact: bool = False,
    ) -> tuple[Document, bytes | None, str, bool]:
        def operation() -> tuple[Document, bytes | None, str, bool]:
            document = self.documents.get_document(document_id)
            self.policy.require(principal, Capability.READ, document.path)
            content = None
            if artifact:
                content = (
                    self.pdf_research.pdf_bytes(document_id)[1]
                    if document.content_type == "application/pdf"
                    else document.content.encode("utf-8")
                )
                etag = artifact_etag(content, document.content_type)
            else:
                etag = document_etag(document)
            changed = Preconditions.parse(if_match, if_none_match).evaluate(etag, read=True)
            return document, content, etag, changed

        return self.audited(
            principal, reads("read", "document"), operation, resource_id=document_id
        )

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
        """Apply one revision-aware document write for HTTP, chat, and organization plans.

        Authorizes the document's fresh path (and the destination of a move,
        materialization, or duplicate), requires an expected revision unless HTTP
        conditions are given, and ledgers the change with its diff. A replayed
        idempotency key returns the committed result without running storage again.
        """
        payload = body.model_dump()
        details = {
            "action_type": action,
            **{key: value for key, value in payload.items() if value is not None},
        }
        admitted_bound = self.activity.estimate_payload_bytes(details) + 2048
        locked_document_ids = {document_id}

        def store(expected_revision_id: str) -> Document:
            return self._store_document_write(
                principal,
                document_id=document_id,
                action=action,
                body=body,
                expected_revision_id=expected_revision_id,
                idempotency_key=idempotency_key,
            )

        def authorized() -> Document:
            with self.documents.mutations.documents(*locked_document_ids):
                current = self.documents.get_document(document_id, include_deleted=True)
                capability = _DOCUMENT_WRITE_CAPABILITY[action]
                if capability is None:
                    if not principal.administrator:
                        raise AuthorizationError("Document trust requires administrator access")
                else:
                    self.policy.require(principal, capability, current.path)
                if action in {"move", "materialize", "duplicate"}:
                    details["source_path"] = current.path
                    destination = payload.get("path")
                    if action == "duplicate" and destination is None:
                        destination = default_duplicate_path(current)
                    self._authorize_destination_path(
                        principal,
                        capability=Capability.CREATE if action == "duplicate" else Capability.MOVE,
                        path=destination,
                    )
                    details["destination_path"] = destination
                    details["target_file"] = destination or current.path
                elif current.path is not None:
                    details["target_file"] = current.path
                conditions = Preconditions.parse(if_match, if_none_match)
                has_conditions = if_match is not None or if_none_match is not None
                expected = payload.get("expected_revision_id")
                if action not in {"trust", "tag"} and expected is None and not has_conditions:
                    raise ValidationError(
                        "expected_revision_id in body or HTTP condition is required"
                    )

                if isinstance(body, (UpdateDocument, DuplicateDocument, RestoreDocument)):
                    if isinstance(body, RestoreDocument):
                        details["current_revision_id"] = body.revision_id
                        content = self.documents.revision_content(document_id, body.revision_id)
                    elif isinstance(body, UpdateDocument):
                        content = body.content
                    else:
                        content = current.content
                    diff, added, removed, meta = compute_document_diff(
                        "" if action == "duplicate" else current.content,
                        content,
                        fromfile=current.current_revision_id,
                        tofile="current",
                    )
                    details.update(diff=diff, lines_added=added, lines_removed=removed, **meta)

                needed_bound = self.activity.estimate_payload_bytes(details)
                if needed_bound > admitted_bound:
                    raise RetryHttpMutationError(needed_bound + 2048)

                if not has_conditions and action != "duplicate":
                    return store(expected or current.current_revision_id)
                fingerprint = request_hash(
                    {
                        "document_id": document_id,
                        "action": action,
                        "payload": payload,
                        "if_match": if_match,
                        "if_none_match": if_none_match,
                    }
                )
                with self.documents.database.connection() as connection:
                    replay = self.documents.idempotency.lookup(
                        connection, actor_id=principal.actor_id, key=idempotency_key
                    )
                    if replay:
                        legacy_duplicate = (
                            action == "duplicate"
                            and not has_conditions
                            and replay.request_hash != fingerprint
                            and replay.operation == "create"
                            and replay.revision_id is not None
                            and isinstance(body, DuplicateDocument)
                            and body.expected_revision_id is not None
                            and self.documents.legacy_duplicate_replay_matches(
                                connection,
                                actor_id=principal.actor_id,
                                source_document_id=document_id,
                                expected_revision_id=body.expected_revision_id,
                                title=body.title,
                                path=body.path,
                                result_document_id=replay.resource_id,
                                result_revision_id=replay.revision_id,
                                stored_request_hash=replay.request_hash,
                            )
                        )
                        if replay.request_hash != fingerprint and not legacy_duplicate:
                            raise IdempotencyError(
                                "Idempotency key was already used for a different mutation"
                            )
                        if replay.resource_id not in locked_document_ids:
                            raise RetryHttpMutationError(admitted_bound, replay.resource_id)
                        with self.documents.mutations.document(replay.resource_id):
                            result = self.documents.get_document(
                                replay.resource_id, include_deleted=True
                            )
                            if action == "duplicate":
                                self.policy.require(principal, Capability.CREATE, result.path)
                            return self.documents.finish_replayed_write(result.document_id)

                def validate(connection: sqlite3.Connection) -> None:
                    snapshot = self.documents.get_document_in_connection(connection, document_id)
                    conditions.evaluate(document_etag(snapshot))

                with self.documents.database.connection() as connection:
                    validate(connection)
                with conditional_mutation(ConditionalMutation(fingerprint, validate)):
                    return store(expected or current.current_revision_id)

        while True:
            try:
                return self.audited(
                    principal,
                    writes(action, "document"),
                    authorized,
                    resource_id=document_id,
                    details=details,
                    estimated_bytes=admitted_bound,
                )
            except RetryHttpMutationError as retry:
                admitted_bound = max(admitted_bound, retry.estimated_bytes)
                if retry.replay_document_id is not None:
                    locked_document_ids.add(retry.replay_document_id)

    def _store_document_write(
        self,
        principal: Principal,
        *,
        document_id: str,
        action: DocumentWriteAction,
        body: DocumentWriteBody,
        expected_revision_id: str,
        idempotency_key: str,
    ) -> Document:
        """Map one authorized document write onto its storage operation."""
        documents = self.documents
        actor_id = principal.actor_id
        if action == "update" and isinstance(body, UpdateDocument):
            return documents.update_document(
                document_id=document_id,
                expected_revision_id=expected_revision_id,
                content=body.content,
                title=body.title,
                summary=body.summary,
                actor_id=actor_id,
                idempotency_key=idempotency_key,
            )
        if action == "duplicate" and isinstance(body, DuplicateDocument):
            return documents.duplicate_document(
                document_id=document_id,
                expected_revision_id=expected_revision_id,
                title=body.title,
                path=body.path,
                actor_id=actor_id,
                idempotency_key=idempotency_key,
            )
        if action == "tag" and isinstance(body, UpdateDocumentMetadata):
            return documents.update_document_metadata(
                document_id=document_id,
                expected_metadata_version=body.expected_metadata_version,
                category=body.category,
                tag_ids=body.tag_ids,
                actor_id=actor_id,
                idempotency_key=idempotency_key,
            )
        if action in {"move", "materialize"} and isinstance(body, PathMutation):
            write = documents.move_document if action == "move" else documents.materialize_document
            return write(
                document_id=document_id,
                expected_revision_id=expected_revision_id,
                path=body.path,
                summary=body.summary,
                actor_id=actor_id,
                idempotency_key=idempotency_key,
            )
        if action == "delete" and isinstance(body, DeleteDocument):
            return documents.delete_document(
                document_id=document_id,
                expected_revision_id=expected_revision_id,
                summary=body.summary,
                actor_id=actor_id,
                idempotency_key=idempotency_key,
            )
        if action == "restore" and isinstance(body, RestoreDocument):
            return documents.restore_document(
                document_id=document_id,
                expected_revision_id=expected_revision_id,
                revision_id=body.revision_id,
                summary=body.summary,
                actor_id=actor_id,
                idempotency_key=idempotency_key,
            )
        if action == "trust" and isinstance(body, UpdateDocumentTrust):
            return documents.update_trust(
                document_id=document_id,
                expected_trust_version=body.expected_trust_version,
                trust_level=body.trust_level,
                actor_id=actor_id,
                idempotency_key=idempotency_key,
            )
        raise ValidationError("Unsupported conditional document operation")

    def validate_proposed_update(
        self,
        principal: Principal,
        *,
        document_id: str,
        expected_revision_id: str,
        content: str,
    ) -> Document:
        """Authorize and validate a reviewable update without mutating the document."""
        current = self.documents.get_document(document_id)
        self.policy.require(principal, Capability.UPDATE, current.path)
        if current.content_type == "application/pdf":
            raise ValidationError("PDF source bytes cannot be updated through chat")
        if current.current_revision_id != expected_revision_id:
            raise ConflictError(
                "The document changed before the proposal was created",
                details={"current_revision_id": current.current_revision_id},
            )
        self.documents.validate_proposed_content(content)
        return current

    def list_documents(
        self,
        principal: Principal,
        *,
        include_deleted: bool = False,
        deleted_only: bool = False,
        limit: int = 100,
        offset: int = 0,
    ) -> list[DocumentSummary]:
        def operation() -> list[DocumentSummary]:
            return self.documents.list_document_summaries(
                include_deleted=include_deleted,
                deleted_only=deleted_only,
                path_prefixes=self.policy.allowed_prefixes(principal, Capability.READ),
                limit=limit,
                offset=offset,
            )

        return self.audited(principal, reads("list", "document"), operation)

    def list_changes(
        self,
        principal: Principal,
        *,
        since: str | None = None,
        until: str | None = None,
        actor_id: str | None = None,
        limit: int = 100,
        offset: int = 0,
    ) -> list[DocumentChange]:
        def operation() -> list[DocumentChange]:
            return self.documents.list_changes(
                since=since,
                until=until,
                actor_id=actor_id,
                path_prefixes=self.policy.allowed_prefixes(principal, Capability.READ),
                limit=limit,
                offset=offset,
            )

        return self.audited(principal, reads("list_changes", "document"), operation)

    def search_documents(
        self,
        principal: Principal,
        *,
        query: str,
        tag_id: str | None,
        category: str | None,
        actor_id: str | None,
        sort: str,
        content_type: str | None = None,
        limit: int = 50,
        offset: int = 0,
        match_any: bool = False,
    ) -> list[DocumentSummary]:
        def operation() -> list[DocumentSummary]:
            return self.documents.search_documents(
                query=query,
                tag_id=tag_id,
                category=category,
                actor_id=actor_id,
                content_type=content_type,
                sort=sort,
                path_prefixes=self.policy.allowed_prefixes(
                    principal, Capability.READ, Capability.SEARCH
                ),
                limit=limit,
                offset=offset,
                match_any=match_any,
            )

        return self.audited(principal, reads("search", "document"), operation)

    def get_document_backlinks(
        self,
        principal: Principal,
        *,
        document_id: str,
        limit: int = 50,
    ) -> list[DocumentSummary]:
        def operation() -> list[DocumentSummary]:
            target = self.documents.get_document(document_id)
            self.policy.require(principal, Capability.READ, target.path)
            return self.documents.get_backlinks(
                document_id,
                path_prefixes=self.policy.allowed_prefixes(principal, Capability.READ),
                limit=limit,
            )

        return self.audited(
            principal, reads("read", "document"), operation, resource_id=document_id
        )

    def get_document(
        self, principal: Principal, document_id: str, *, include_deleted: bool = False
    ) -> Document:
        document = self.documents.get_document(document_id, include_deleted=include_deleted)
        return self._document_operation(
            principal,
            capability=Capability.READ,
            action=reads("read", "document"),
            current=document,
            operation=lambda: document,
        )

    def create_document(
        self,
        principal: Principal,
        *,
        title: str,
        content: str,
        path: str | None,
        content_type: str = "text/markdown",
        idempotency_key: str,
    ) -> Document:
        def operation() -> Document:
            authorized_path = self._authorize_destination_path(
                principal, capability=Capability.CREATE, path=path
            )
            return self.documents.create_document(
                title=title,
                content=content,
                path=authorized_path,
                content_type=content_type,
                actor_id=principal.actor_id,
                idempotency_key=idempotency_key,
            )

        diff_text, lines_added, lines_removed, meta = compute_document_diff(
            "",
            content,
            fromfile="empty",
            tofile="current",
        )
        details: dict[str, object] = {
            "action_type": "create",
            "title": title,
            "content_type": content_type,
            "diff": diff_text,
            "lines_added": lines_added,
            "lines_removed": lines_removed,
            **meta,
        }
        if path is not None:
            details["target_file"] = path
        return self.audited(
            principal, writes("create", "document"), operation, path=path, details=details
        )

    def attach_document_asset(
        self,
        principal: Principal,
        *,
        document_id: str,
        filename: str,
        media_type: str,
        content: bytes,
    ) -> DocumentAsset:
        """Store an image beside a document the principal may update."""
        current = self.documents.get_document(document_id)
        return self._document_operation(
            principal,
            capability=Capability.UPDATE,
            action=writes("attach_asset", "document"),
            current=current,
            operation=lambda: self.assets.store(
                document=current, filename=filename, media_type=media_type, content=content
            ),
            details={
                "action_type": "attach_asset",
                "target_file": current.path,
                "filename": filename,
                "media_type": media_type,
                "size_bytes": len(content),
            },
        )

    def read_document_asset(
        self, principal: Principal, *, document_id: str, reference: str
    ) -> StoredAsset:
        current = self.documents.get_document(document_id)

        def operation() -> StoredAsset:
            workspace_path = resolve_asset_reference(current.path, reference)
            if not workspace_path.startswith(f"{ATTACHMENTS_FOLDER}/"):
                self.policy.require(principal, Capability.READ, workspace_path)
            return self.assets.read(document=current, reference=reference)

        return self._document_operation(
            principal,
            capability=Capability.READ,
            action=reads("read", "document"),
            current=current,
            operation=operation,
        )

    def issue_trusted_preview(
        self,
        principal: Principal,
        *,
        document_id: str,
        revision_id: str,
    ) -> TrustedPreviewGrant:
        current = self.documents.get_document(document_id)
        return self._document_operation(
            principal,
            capability=Capability.READ,
            action=reads("issue_trusted_preview", "document"),
            current=current,
            operation=lambda: self.publications.issue_trusted_preview(
                document_id=document_id,
                revision_id=revision_id,
                may_read=lambda path: self.policy.allows(principal, Capability.READ, path),
            ),
            details={"revision_id": revision_id},
        )

    def preflight_create_document(
        self,
        principal: Principal,
        *,
        title: str,
        content: str,
        content_type: str,
        path: str | None,
    ) -> None:
        self._authorize_destination_path(principal, capability=Capability.CREATE, path=path)
        self.documents._validate_content_size(content)
        normalized_path = self.documents._normalize_path(path) if path is not None else None
        if content_type not in TEXT_CONTENT_TYPES:
            raise ValidationError("Unsupported text document content type")
        self.documents._validate_path_type(normalized_path, content_type)
        if normalized_path is not None:
            with self.documents.database.connection() as connection:
                row = connection.execute(
                    "SELECT 1 FROM documents WHERE path = ? AND deleted = 0",
                    (normalized_path,),
                ).fetchone()
                if row is not None:
                    raise ConflictError(f"Destination document already exists: {normalized_path}")
                folder_row = connection.execute(
                    "SELECT 1 FROM folders WHERE path = ?",
                    (normalized_path,),
                ).fetchone()
                if folder_row is not None:
                    raise ConflictError(f"Destination folder already exists: {normalized_path}")

    def history(self, principal: Principal, document_id: str) -> list[Revision]:
        current = self.documents.get_document(document_id, include_deleted=True)

        return self._document_operation(
            principal,
            capability=Capability.READ,
            action=reads("history", "document"),
            current=current,
            operation=lambda: self.documents.history(document_id),
        )

    def revision_page(
        self,
        principal: Principal,
        document_id: str,
        *,
        limit: int,
        cursor: str | None,
    ) -> RevisionPage:
        current = self.documents.get_document(document_id, include_deleted=True)
        return self._document_operation(
            principal,
            capability=Capability.READ,
            action=reads("revision_page", "document"),
            current=current,
            operation=lambda: self.documents.revision_page(document_id, limit=limit, cursor=cursor),
        )

    def get_revision(self, principal: Principal, document_id: str, revision_id: str) -> Revision:
        current = self.documents.get_document(document_id, include_deleted=True)
        return self._document_operation(
            principal,
            capability=Capability.READ,
            action=reads("read_revision", "document"),
            current=current,
            operation=lambda: self.documents.get_revision(document_id, revision_id),
        )

    def revision_diff(
        self,
        principal: Principal,
        *,
        document_id: str,
        from_revision_id: str,
        to_revision_id: str | None,
    ) -> RevisionDiff:
        current = self.documents.get_document(document_id, include_deleted=True)

        return self._document_operation(
            principal,
            capability=Capability.READ,
            action=reads("diff", "document"),
            current=current,
            operation=lambda: self.documents.revision_diff(
                document_id=document_id,
                from_revision_id=from_revision_id,
                to_revision_id=to_revision_id,
            ),
        )
