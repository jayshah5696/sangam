from __future__ import annotations

import hashlib
import sqlite3
from collections.abc import Callable
from functools import partial

from sangam.errors import (
    ConflictError,
    IntegrationError,
    ValidationError,
    validate_metadata_text,
)
from sangam.idempotency import reserved_write
from sangam.karakeep_extraction import KarakeepExtractor
from sangam.karakeep_gateway import KarakeepGateway
from sangam.karakeep_repository import (
    KARAKEEP_ACTOR_ID,
    KarakeepRepository,
    StoredSnapshot,
)
from sangam.organization import WorkspaceOrganizationService
from sangam.schemas import (
    Document,
    KarakeepBookmarkPage,
    KarakeepConnection,
    KarakeepImport,
    KarakeepImportDetail,
)
from sangam.service import DocumentService


class KarakeepService:
    """Orchestrate imports while gateway, extraction, and persistence own their seams."""

    def __init__(
        self,
        *,
        documents: DocumentService,
        organization: WorkspaceOrganizationService,
        client: KarakeepGateway | None,
        extractor: KarakeepExtractor,
        repository: KarakeepRepository,
    ) -> None:
        self.documents = documents
        self.organization = organization
        self.client = client
        self.extractor = extractor
        self.repository = repository

    def recover_interrupted_imports(self) -> None:
        self.repository.recover_interrupted_imports()

    @property
    def configured(self) -> bool:
        return self.client is not None

    def connection_health(self) -> KarakeepConnection:
        if self.client is None:
            return KarakeepConnection(
                configured=False,
                connected=False,
                message="Set SANGAM_KARAKEEP_BASE_URL and SANGAM_KARAKEEP_API_KEY.",
            )
        try:
            self.client.health()
        except IntegrationError as error:
            return KarakeepConnection(configured=True, connected=False, message=error.message)
        return KarakeepConnection(
            configured=True,
            connected=True,
            message="Karakeep connection and bookmark read permission verified.",
        )

    def search_bookmarks(
        self, *, query: str, limit: int, cursor: str | None
    ) -> KarakeepBookmarkPage:
        validate_metadata_text(query, "Search query")
        page = self._require_client().search(query=query, limit=limit, cursor=cursor)
        imported = self.repository.imported_states()
        bookmarks = []
        for source in page.bookmarks:
            bookmark = source.summary()
            existing = imported.get(bookmark.bookmark_id)
            if existing:
                bookmark = bookmark.model_copy(
                    update={
                        "imported_document_id": existing[0],
                        "import_status": existing[1],
                    }
                )
            bookmarks.append(bookmark)
        return KarakeepBookmarkPage(bookmarks=bookmarks, next_cursor=page.next_cursor)

    def list_imports(self) -> list[KarakeepImport]:
        return self.repository.list_imports()

    def get_import(self, import_id: str) -> KarakeepImportDetail:
        return self.repository.get_import(import_id)

    def get_document_import(self, document_id: str) -> KarakeepImportDetail:
        return self.repository.get_document_import(document_id)

    def import_bookmark(self, bookmark_id: str) -> KarakeepImportDetail:
        existing = self.repository.find_by_bookmark(bookmark_id)
        if existing and existing.document_id:
            if existing.status in {"current", "review_required"}:
                self.repository.require_live_document(existing.document_id)
                return self.repository.get_import(existing.import_id)
            return self.refresh_import(existing.import_id)
        create_key = self._create_key(bookmark_id)
        with reserved_write(
            partial(self.repository.reserve, bookmark_id),
            release=lambda reserved, error: self.repository.mark_failed(reserved.import_id, error),
            release_on=(Exception,),
        ) as reservation:
            document_id = self.repository.recover_document_link(
                reservation.import_id, create_key=create_key
            )
            snapshot = self.repository.initial_snapshot(reservation.import_id)
            if snapshot is None:
                source = self._require_client().bookmark(bookmark_id)
                normalized = self.extractor.extract(source)
                snapshot_id = self.repository.store_snapshot(reservation.import_id, normalized)
                snapshot = StoredSnapshot(
                    snapshot_id=snapshot_id,
                    title=normalized.title,
                    tags=normalized.tags,
                    extracted_markdown=normalized.extracted_markdown,
                    content_hash=normalized.content_hash,
                )
            if document_id is None:
                document = self.documents.create_document(
                    title=snapshot.title,
                    content=snapshot.extracted_markdown,
                    path=None,
                    content_type="text/markdown",
                    actor_id=KARAKEEP_ACTOR_ID,
                    idempotency_key=create_key,
                )
                document_id = document.document_id
                self.repository.link_initial_document(
                    reservation.import_id, document_id, snapshot.snapshot_id
                )
            self._merge_source_tags(document_id, snapshot.tags, snapshot.content_hash)
            self.repository.complete_initial_import(reservation.import_id, snapshot.snapshot_id)
            return self.repository.get_import(reservation.import_id)

    def refresh_import(self, import_id: str) -> KarakeepImportDetail:
        current = self.repository.get_import(import_id)
        if current.document_id is None:
            return self.import_bookmark(current.bookmark_id)
        with reserved_write(
            partial(self.repository.claim_refresh, import_id),
            release=lambda _, error: self.repository.mark_failed(import_id, error),
            release_on=(Exception,),
        ):
            source = self._require_client().bookmark(current.bookmark_id)
            snapshot = self.extractor.extract(source)
            snapshot_id = self.repository.store_snapshot(import_id, snapshot)
            self._merge_source_tags(current.document_id, snapshot.tags, snapshot.content_hash)
            unchanged = self.repository.accepted_content_hash(import_id) == snapshot.content_hash
            self.repository.complete_refresh(import_id, snapshot_id, unchanged=unchanged)
            return self.repository.get_import(import_id)

    def apply_refresh(
        self,
        *,
        import_id: str,
        expected_revision_id: str,
        content: str | None,
        actor_id: str,
        idempotency_key: str,
    ) -> KarakeepImportDetail:
        """Write a reviewed refresh once; a replayed key never accepts a newer snapshot."""
        document_id = self.repository.get_import(import_id).document_id
        if document_id is None:
            raise ConflictError("The Karakeep import does not have a working document")
        committed_content = partial(
            self.repository.committed_update,
            actor_id=actor_id,
            idempotency_key=idempotency_key,
            document_id=document_id,
        )
        update = partial(
            self.documents.update_document,
            document_id=document_id,
            expected_revision_id=expected_revision_id,
            title=None,
            summary="Applied reviewed Karakeep source refresh",
            actor_id=actor_id,
            idempotency_key=idempotency_key,
        )
        original = committed_content()
        if original is None:
            try:
                self._apply_pending(import_id, content, update)
            except ConflictError:
                original = committed_content()
                if original is None:
                    raise
        if original is not None:
            update(content=original if content is None else content)
        return self.repository.get_import(import_id)

    def _apply_pending(
        self, import_id: str, content: str | None, update: Callable[..., Document]
    ) -> None:
        """Accept the reviewed snapshot in the transaction that commits its document revision."""
        review = self.repository.pending_review(import_id)
        accepted = False

        def accept(_connection: sqlite3.Connection) -> None:
            nonlocal accepted
            if not accepted:
                self.repository.complete_apply(
                    import_id, expected_pending_snapshot_id=review.snapshot_id
                )
                accepted = True

        with self.documents.database.commit_hook(accept):
            update(content=review.extracted_markdown if content is None else content)

    def _merge_source_tags(
        self, document_id: str, names: tuple[str, ...], source_hash: str
    ) -> None:
        if not names:
            return
        tag_ids = []
        for name in names:
            key_hash = hashlib.sha256(name.casefold().encode()).hexdigest()[:20]
            tag = self.organization.create_tag(
                name=name,
                color="#527ea3",
                actor_id=KARAKEEP_ACTOR_ID,
                idempotency_key=f"karakeep:tag:{key_hash}",
            )
            tag_ids.append(tag.tag_id)
        document = self.documents.get_document(document_id)
        existing_tag_ids = [tag.tag_id for tag in document.tags]
        merged = list(dict.fromkeys([*existing_tag_ids, *tag_ids]))
        if merged == existing_tag_ids:
            return
        self.documents.update_document_metadata(
            document_id=document_id,
            expected_metadata_version=document.metadata_version,
            category=document.category,
            tag_ids=merged,
            actor_id=KARAKEEP_ACTOR_ID,
            idempotency_key=f"karakeep:tags:{document_id}:{source_hash[:20]}",
        )

    @staticmethod
    def _create_key(bookmark_id: str) -> str:
        return f"karakeep:{bookmark_id}:create"

    def _require_client(self) -> KarakeepGateway:
        if self.client is None:
            raise ValidationError(
                "Karakeep is not configured",
                details={
                    "required_settings": [
                        "SANGAM_KARAKEEP_BASE_URL",
                        "SANGAM_KARAKEEP_API_KEY",
                    ]
                },
            )
        return self.client
