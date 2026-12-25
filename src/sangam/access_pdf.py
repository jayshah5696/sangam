from __future__ import annotations

from collections.abc import Iterator
from typing import BinaryIO

from sangam.access_base import (
    AccessBoundary,
    reads,
    writes,
)
from sangam.capabilities import Capability
from sangam.errors import (
    AuthorizationError,
)
from sangam.schemas import (
    Annotation,
    AnnotationEvent,
    AnnotationType,
    Document,
    PdfPage,
    PdfRect,
    PdfSearchResult,
)
from sangam.security import Principal


class PdfAccess(AccessBoundary):
    """PDF import, page, and annotation operations of the workspace boundary."""

    def import_pdf(
        self,
        principal: Principal,
        *,
        title: str,
        path: str,
        content: bytes | BinaryIO,
        supersedes_document_id: str | None,
        idempotency_key: str,
    ) -> Document:
        def operation() -> Document:
            authorized_path = self._authorize_destination_path(
                principal, capability=Capability.CREATE, path=path
            )
            if authorized_path is None:
                raise AuthorizationError("PDF imports require a materialized workspace path")
            if supersedes_document_id:
                previous = self.documents.get_document(supersedes_document_id)
                self.policy.require(principal, Capability.READ, previous.path)
            return self.pdf_research.import_pdf(
                title=title,
                path=authorized_path,
                content=content,
                supersedes_document_id=supersedes_document_id,
                actor_id=principal.actor_id,
                idempotency_key=idempotency_key,
            )

        details: dict[str, object] = {
            "action_type": "import",
            "target_file": path,
            "title": title,
            "content_type": "application/pdf",
        }
        if supersedes_document_id:
            details["supersedes_document_id"] = supersedes_document_id
        return self.audited(
            principal, writes("import", "pdf_document"), operation, path=path, details=details
        )

    def pdf_bytes(self, principal: Principal, document_id: str) -> tuple[Document, bytes]:
        current = self.documents.get_document(document_id)
        return self._document_operation(
            principal,
            capability=Capability.READ,
            action=reads("read_pdf", "document"),
            current=current,
            operation=lambda: self.pdf_research.pdf_bytes(document_id),
        )

    def pdf_stream_info(self, principal: Principal, document_id: str) -> tuple[Document, int]:
        current = self.documents.get_document(document_id)
        return self._document_operation(
            principal,
            capability=Capability.READ,
            action=reads("read_pdf", "document"),
            current=current,
            operation=lambda: self.pdf_research.pdf_stream_info(document_id),
        )

    def pdf_stream(
        self,
        principal: Principal,
        document_id: str,
        *,
        start: int = 0,
        end: int | None = None,
    ) -> Iterator[bytes]:
        current = self.documents.get_document(document_id)
        self.policy.require(principal, Capability.READ, current.path)
        return self.pdf_research.pdf_stream(document_id, start=start, end=end)

    def pdf_pages(self, principal: Principal, document_id: str) -> list[PdfPage]:
        current = self.documents.get_document(document_id)
        return self._document_operation(
            principal,
            capability=Capability.READ,
            action=reads("read_pdf_text", "document"),
            current=current,
            operation=lambda: self.pdf_research.pages(document_id),
        )

    def search_pdf_pages(
        self, principal: Principal, document_id: str, query: str
    ) -> list[PdfSearchResult]:
        current = self.documents.get_document(document_id)

        def operation() -> list[PdfSearchResult]:
            self.policy.require(principal, Capability.READ, current.path)
            self.policy.require(principal, Capability.SEARCH, current.path)
            return self.pdf_research.search_pages(document_id, query)

        return self.audited(
            principal,
            reads("search_pdf", "pdf_document"),
            operation,
            resource_id=document_id,
            path=current.path,
        )

    def list_annotations(
        self,
        principal: Principal,
        document_id: str,
        *,
        page_number: int | None,
        query: str,
        include_deleted: bool,
    ) -> list[Annotation]:
        current = self.documents.get_document(document_id)
        return self._document_operation(
            principal,
            capability=Capability.READ,
            action=reads("list_annotations", "document"),
            current=current,
            operation=lambda: self.pdf_research.list_annotations(
                document_id,
                page_number=page_number,
                query=query,
                include_deleted=include_deleted,
            ),
        )

    def create_annotation(
        self,
        principal: Principal,
        *,
        document_id: str,
        page_number: int,
        annotation_type: AnnotationType,
        selected_text: str | None,
        note: str | None,
        geometry: list[PdfRect],
        tags: list[str],
        color: str,
        idempotency_key: str,
    ) -> Annotation:
        current = self.documents.get_document(document_id)
        details: dict[str, object] = {
            "action_type": "annotate",
            "target_file": current.path,
            "annotation_type": str(annotation_type),
            "page_number": page_number,
            "color": color,
            "tags": tags,
        }
        if note:
            details["note"] = note
        return self._document_operation(
            principal,
            capability=Capability.UPDATE,
            action=writes("annotate", "document"),
            current=current,
            operation=lambda: self.pdf_research.create_annotation(
                document_id=document_id,
                page_number=page_number,
                annotation_type=annotation_type,
                selected_text=selected_text,
                note=note,
                geometry=geometry,
                tags=tags,
                color=color,
                actor_id=principal.actor_id,
                idempotency_key=idempotency_key,
            ),
            details=details,
        )

    def update_annotation(
        self,
        principal: Principal,
        *,
        annotation_id: str,
        expected_version: int,
        selected_text: str | None,
        note: str | None,
        geometry: list[PdfRect],
        tags: list[str],
        color: str,
        idempotency_key: str,
    ) -> Annotation:
        annotation = self.pdf_research.get_annotation(annotation_id, include_deleted=True)
        current = self.documents.get_document(annotation.document_id)
        details: dict[str, object] = {
            "action_type": "annotate",
            "target_file": current.path,
            "annotation_type": str(annotation.annotation_type),
            "page_number": annotation.page_number,
            "color": color,
            "tags": tags,
        }
        if note:
            details["note"] = note
        return self._document_operation(
            principal,
            capability=Capability.UPDATE,
            action=writes("annotate", "document"),
            current=current,
            operation=lambda: self.pdf_research.update_annotation(
                annotation_id=annotation_id,
                expected_version=expected_version,
                selected_text=selected_text,
                note=note,
                geometry=geometry,
                tags=tags,
                color=color,
                actor_id=principal.actor_id,
                idempotency_key=idempotency_key,
            ),
            details=details,
        )

    def delete_annotation(
        self,
        principal: Principal,
        *,
        annotation_id: str,
        expected_version: int,
        idempotency_key: str,
    ) -> Annotation:
        annotation = self.pdf_research.get_annotation(annotation_id, include_deleted=True)
        current = self.documents.get_document(annotation.document_id)
        details: dict[str, object] = {
            "action_type": "annotate",
            "target_file": current.path,
            "annotation_type": str(annotation.annotation_type),
            "page_number": annotation.page_number,
        }
        return self._document_operation(
            principal,
            capability=Capability.UPDATE,
            action=writes("annotate", "document"),
            current=current,
            operation=lambda: self.pdf_research.delete_annotation(
                annotation_id=annotation_id,
                expected_version=expected_version,
                actor_id=principal.actor_id,
                idempotency_key=idempotency_key,
            ),
            details=details,
        )

    def annotation_history(self, principal: Principal, annotation_id: str) -> list[AnnotationEvent]:
        annotation = self.pdf_research.get_annotation(annotation_id, include_deleted=True)
        current = self.documents.get_document(annotation.document_id)
        return self._document_operation(
            principal,
            capability=Capability.READ,
            action=reads("annotation_history", "document"),
            current=current,
            operation=lambda: self.pdf_research.annotation_history(annotation_id),
        )
