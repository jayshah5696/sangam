from __future__ import annotations

import sqlite3
from collections.abc import Callable
from contextlib import suppress
from dataclasses import dataclass
from typing import TYPE_CHECKING, Literal, Protocol, TypeVar

if TYPE_CHECKING:
    from sangam.comments import DocumentCommentService

from sangam.activity import ActivityService
from sangam.authorization import AuthorizationPolicy
from sangam.capabilities import Capability
from sangam.document_assets import (
    DocumentAssetService,
)
from sangam.errors import (
    AuthorizationError,
    ConflictError,
    SangamError,
)
from sangam.organization import WorkspaceOrganizationService
from sangam.pdf_research import PdfResearchService
from sangam.publication import PublicationService
from sangam.schemas import (
    DeleteDocument,
    Document,
    DuplicateDocument,
    Folder,
    IssuedPublication,
    PathMutation,
    Publication,
    RestoreDocument,
    UpdateDocument,
    UpdateDocumentMetadata,
    UpdateDocumentTrust,
)
from sangam.security import Principal
from sangam.service import DocumentService
from sangam.workspace import canonicalize_document_path

T = TypeVar("T")


@dataclass(frozen=True)
class Action:
    """What the activity ledger calls an operation, and whether it changes state."""

    name: str
    resource_type: str
    mutation: bool


def reads(name: str, resource_type: str) -> Action:
    """Declare an operation that never changes workspace state."""
    return Action(name, resource_type, mutation=False)


def writes(name: str, resource_type: str) -> Action:
    """Declare an operation whose acceptance must reach the activity ledger."""
    return Action(name, resource_type, mutation=True)


class Audited(Protocol):
    """``WorkspaceAccessService.audited``, for services that run their own transactions."""

    def __call__(
        self,
        principal: Principal,
        action: Action,
        operation: Callable[[], T],
        *,
        resource_id: str | None = None,
        path: str | None = None,
        details: dict[str, object] | None = None,
        estimated_bytes: int | None = None,
        subject: Callable[[T], str] | None = None,
    ) -> T: ...


DocumentWriteAction = Literal[
    "update", "duplicate", "tag", "materialize", "move", "delete", "restore", "trust"
]
DocumentWriteBody = (
    UpdateDocument
    | DuplicateDocument
    | UpdateDocumentMetadata
    | PathMutation
    | DeleteDocument
    | RestoreDocument
    | UpdateDocumentTrust
)


class RetryHttpMutationError(Exception):
    """Restart admission or lock selection before any storage side effect."""

    def __init__(self, estimated_bytes: int, replay_document_id: str | None = None) -> None:
        self.estimated_bytes = estimated_bytes
        self.replay_document_id = replay_document_id


class AccessBoundary:
    """Shared authorization and activity-ledger plumbing for every workspace access domain."""

    def __init__(
        self,
        *,
        documents: DocumentService,
        organization: WorkspaceOrganizationService,
        policy: AuthorizationPolicy,
        activity: ActivityService,
        publications: PublicationService,
        pdf_research: PdfResearchService,
        assets: DocumentAssetService,
        comments: DocumentCommentService | None = None,
    ) -> None:
        self.documents = documents
        self.organization = organization
        self.policy = policy
        self.activity = activity
        self.publications = publications
        self.pdf_research = pdf_research
        self.assets = assets
        self.comments = comments

    def _document_operation(
        self,
        principal: Principal,
        *,
        capability: Capability,
        action: Action,
        current: Document,
        operation: Callable[[], T],
        details: dict[str, object] | None = None,
        estimated_bytes: int | None = None,
    ) -> T:
        def authorized() -> T:
            self.policy.require(principal, capability, current.path)
            return operation()

        return self.audited(
            principal,
            action,
            authorized,
            resource_id=current.document_id,
            path=current.path,
            details=details,
            estimated_bytes=estimated_bytes,
        )

    def _require_global_read(self, principal: Principal) -> None:
        self.policy.require(principal, Capability.READ, None)

    def _authorize_destination_path(
        self,
        principal: Principal,
        *,
        capability: Capability,
        path: str | None,
    ) -> str | None:
        normalized_path = canonicalize_document_path(path) if path is not None else None
        self.policy.require(principal, capability, normalized_path)
        return normalized_path

    def audited(
        self,
        principal: Principal,
        action: Action,
        operation: Callable[[], T],
        *,
        resource_id: str | None = None,
        path: str | None = None,
        details: dict[str, object] | None = None,
        estimated_bytes: int | None = None,
        subject: Callable[[T], str] | None = None,
    ) -> T:
        """Run one operation under the activity-ledger contract.

        A mutation writes exactly one ledger row: inside the first storage
        transaction it commits (naming whatever that transaction passed to
        ``Database.set_audit_target``), or after the operation returns when it
        committed nothing. Denials, conflicts, and failures are recorded too.
        Reads are recorded only for non-human principals. ``subject`` names the
        resource of a returned value the ledger cannot otherwise identify.
        """
        name = action.name
        resource_type = action.resource_type
        is_mutation = action.mutation
        if principal.via or principal.approved_by:
            details = {
                **(details or {}),
                **({"via": principal.via} if principal.via else {}),
                **({"approved_by": principal.approved_by} if principal.approved_by else {}),
            }
        if estimated_bytes is None:
            estimated_bytes = 2048
            if details:
                with suppress(Exception):
                    estimated_bytes = max(
                        estimated_bytes,
                        self.activity.estimate_payload_bytes(details),
                    )
        with self.activity.admit(estimated_bytes=estimated_bytes) as reservation:
            audit_inserted = False
            audit_committed = False
            recorded_resource_id = resource_id
            recorded_path = path
            recorded_revision_id = None
            recorded_details = dict(details or {})

            def audit_commit_hook(connection: sqlite3.Connection) -> None:
                nonlocal \
                    audit_inserted, \
                    recorded_resource_id, \
                    recorded_path, \
                    recorded_revision_id, \
                    recorded_details
                if not audit_inserted and is_mutation:
                    target = self.documents.database.get_audit_target()
                    hook_resource_id = target.get("resource_id") or resource_id
                    hook_revision_id = target.get("revision_id")
                    hook_path = target.get("path") if target.get("path") is not None else path
                    hook_details = dict(details or {})
                    if "details" in target and isinstance(target["details"], dict):
                        hook_details.update(target["details"])

                    reservation.record_with_connection(
                        connection,
                        principal=principal,
                        action=name,
                        resource_type=resource_type,
                        resource_id=hook_resource_id,
                        path=hook_path,
                        outcome="accepted",
                        revision_id=hook_revision_id,
                        details=hook_details or None,
                    )
                    audit_inserted = True
                    recorded_resource_id = hook_resource_id
                    recorded_path = hook_path
                    recorded_revision_id = hook_revision_id
                    recorded_details = hook_details

            def audit_post_commit_hook() -> None:
                nonlocal audit_committed
                if audit_inserted:
                    audit_committed = True

            try:
                with (
                    self.documents.database.session(),
                    self.documents.database.commit_hook(audit_commit_hook),
                    self.documents.database.post_commit_hook(audit_post_commit_hook),
                ):
                    result = operation()
            except RetryHttpMutationError:
                raise
            except Exception as error:
                audit_err: Exception | None = None
                if audit_committed:
                    error_code = getattr(error, "code", "INTERNAL_ERROR")
                    fail_details = dict(recorded_details)
                    fail_details["stage"] = "materialization"
                    fail_details["error"] = str(error)
                    try:
                        self.activity.record(
                            principal=principal,
                            action=name,
                            resource_type=resource_type,
                            resource_id=recorded_resource_id,
                            path=recorded_path,
                            outcome="failed",
                            error_code=error_code,
                            revision_id=recorded_revision_id,
                            details=fail_details,
                        )
                    except Exception as ae:  # noqa: BLE001
                        audit_err = ae
                elif audit_inserted or reservation.spent:
                    if isinstance(error, AuthorizationError):
                        outcome = "denied"
                    elif isinstance(error, ConflictError):
                        outcome = "conflict"
                    else:
                        outcome = "failed"
                    fail_details = dict(recorded_details)
                    if isinstance(error, SangamError) and error.details:
                        fail_details.update(error.details)
                    fail_details["stage"] = "commit" if audit_inserted else "mutation"
                    fail_details["error"] = str(error)
                    try:
                        self.activity.record(
                            principal=principal,
                            action=name,
                            resource_type=resource_type,
                            resource_id=recorded_resource_id or resource_id,
                            path=recorded_path or path,
                            outcome=outcome,
                            error_code=getattr(error, "code", "INTERNAL_ERROR"),
                            details=fail_details or None,
                        )
                    except Exception as ae:  # noqa: BLE001
                        audit_err = ae
                else:
                    if isinstance(error, AuthorizationError):
                        outcome = "denied"
                    elif isinstance(error, ConflictError):
                        outcome = "conflict"
                    else:
                        outcome = "failed"
                    combined_details = dict(details or {})
                    if isinstance(error, SangamError) and error.details:
                        combined_details.update(error.details)
                    try:
                        reservation.record(
                            principal=principal,
                            action=name,
                            resource_type=resource_type,
                            resource_id=resource_id,
                            path=path,
                            outcome=outcome,
                            error_code=getattr(error, "code", "INTERNAL_ERROR"),
                            details=combined_details or None,
                        )
                    except Exception as ae:  # noqa: BLE001
                        audit_err = ae

                if audit_err is not None:
                    if isinstance(error, SangamError):
                        error.details["audit_persisted"] = False
                        error.details["audit_error"] = str(audit_err)
                    raise error from audit_err
                raise

            if not audit_committed and (is_mutation or principal.identity_kind != "human"):
                result_resource_id = resource_id
                result_path = path
                revision_id = None
                if isinstance(result, Document):
                    result_resource_id = result.document_id
                    result_path = result.path if result.path is not None else path
                    revision_id = result.current_revision_id
                elif isinstance(result, Folder):
                    result_resource_id = result.folder_id
                    result_path = result.path if result.path is not None else path
                elif isinstance(result, (Publication, IssuedPublication)):
                    result_resource_id = result.publication_id
                elif subject is not None:
                    result_resource_id = subject(result)
                reservation.record(
                    principal=principal,
                    action=name,
                    resource_type=resource_type,
                    resource_id=result_resource_id,
                    path=result_path,
                    outcome="accepted",
                    revision_id=revision_id,
                    details=details,
                )
            return result
