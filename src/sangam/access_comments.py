from __future__ import annotations

from sangam.access_base import (
    AccessBoundary,
    reads,
    writes,
)
from sangam.capabilities import Capability
from sangam.errors import (
    NotFoundError,
    ServiceUnavailableError,
)
from sangam.schemas import (
    CreateDocumentCommentRequest,
    Document,
    DocumentComment,
    ResolveDocumentCommentRequest,
)
from sangam.security import Principal


class CommentAccess(AccessBoundary):
    """Document comment operations of the workspace boundary."""

    def list_comments(
        self,
        principal: Principal,
        document_id: str,
        *,
        include_resolved: bool = True,
    ) -> list[DocumentComment]:
        current = self.documents.get_document(document_id)
        return self._document_operation(
            principal,
            capability=Capability.READ,
            action=reads("list_comments", "document"),
            current=current,
            operation=lambda: (
                []
                if self.comments is None
                else self.comments.list_comments(document_id, include_resolved=include_resolved)
            ),
        )

    def get_comment(
        self,
        principal: Principal,
        document_id: str,
        comment_id: str,
    ) -> DocumentComment:
        current = self.documents.get_document(document_id)

        def operation() -> DocumentComment:
            if self.comments is None:
                raise NotFoundError(f"Comment not found: {comment_id}")
            comment = self.comments.get_comment(comment_id)
            if comment.document_id != document_id:
                raise NotFoundError(f"Comment not found: {comment_id}")
            return comment

        return self._document_operation(
            principal,
            capability=Capability.READ,
            action=reads("get_comment", "document"),
            current=current,
            operation=operation,
        )

    def create_comment(
        self,
        principal: Principal,
        document_id: str,
        request: CreateDocumentCommentRequest,
        *,
        idempotency_key: str | None = None,
    ) -> DocumentComment:
        if self.comments is None:
            raise ServiceUnavailableError("Document comments are not configured")
        comments = self.comments
        details: dict[str, object] = {
            "action_type": "comment",
            "revision_id": request.revision_id,
            "exact": request.exact,
            "start": request.start,
            "end": request.end,
        }
        return self._change_document(
            principal,
            document_id=document_id,
            capability=Capability.UPDATE,
            action=writes("comment", "document"),
            operation=lambda _current: comments.create_comment(
                document_id=document_id,
                request=request,
                actor_id=principal.actor_id,
                idempotency_key=idempotency_key,
            ),
            details=details,
        )

    def resolve_comment(
        self,
        principal: Principal,
        document_id: str,
        comment_id: str,
        request: ResolveDocumentCommentRequest,
    ) -> DocumentComment:
        if self.comments is None:
            raise ServiceUnavailableError("Document comments are not configured")
        comments = self.comments
        details: dict[str, object] = {
            "action_type": "resolve_comment",
            "comment_id": comment_id,
            "resolved": request.resolved,
            "expected_version": request.expected_version,
        }

        def operation(_current: Document) -> DocumentComment:
            comment = comments.get_comment(comment_id)
            if comment.document_id != document_id:
                raise NotFoundError(f"Comment not found: {comment_id}")
            return comments.resolve_comment(
                comment_id=comment_id,
                resolved=request.resolved,
                expected_version=request.expected_version,
                actor_id=principal.actor_id,
            )

        return self._change_document(
            principal,
            document_id=document_id,
            capability=Capability.UPDATE,
            action=writes("resolve_comment", "document"),
            operation=operation,
            details=details,
        )
