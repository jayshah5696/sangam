from __future__ import annotations

import sqlite3
from collections.abc import Callable, Mapping
from contextlib import suppress
from dataclasses import dataclass
from enum import Enum, auto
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


class AuditState(Enum):
    """Where one operation's ledger row stands, and so who may still write it.

    The admission ticket is single-use. Only ``ADMITTED`` may spend it, and every later
    row is written without it. A commit hook that runs again while the state is
    ``INSERTED`` proves the earlier transaction rolled back and took its row with it.
    """

    ADMITTED = auto()
    """The ticket is unspent and no row exists."""

    SETTLED = auto()
    """The ticket is spent, but its row did not reach a transaction."""

    INSERTED = auto()
    """A row was written inside a transaction that has not reported a commit."""

    COMMITTED = auto()
    """The accepted row is durable, so any later failure happened after the commit."""


def _failure_outcome(error: Exception) -> str:
    """Name the ledger outcome of an operation that committed nothing."""
    if isinstance(error, AuthorizationError):
        return "denied"
    return "conflict" if isinstance(error, ConflictError) else "failed"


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
        """Authorize against a document the caller already read; a change reads it again."""

        def authorized() -> T:
            if not action.mutation:
                self.policy.require(principal, capability, current.path)
                return operation()
            with self.documents.mutations.document(current.document_id):
                latest = self.documents.get_document(current.document_id)
                self.policy.require(principal, capability, latest.path)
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

    def _change_document(
        self,
        principal: Principal,
        *,
        document_id: str,
        capability: Capability,
        action: Action,
        operation: Callable[[Document], T],
        details: dict[str, object],
        resource_id: str | None = None,
    ) -> T:
        """Run a change attached to a live document while owning that document.

        The document is read, authorized, and named in ``details`` only after its lock
        is held, so a concurrent move cannot leave the change authorized for an old
        path. A refused or missing document is a recorded failure.
        """

        def authorized() -> T:
            with self.documents.mutations.document(document_id):
                current = self.documents.get_document(document_id)
                if current.path is not None:
                    details["target_file"] = current.path
                self.policy.require(principal, capability, current.path)
                return operation(current)

        return self.audited(
            principal,
            action,
            authorized,
            resource_id=resource_id or document_id,
            details=details,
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
        provenance: dict[str, object] = {}
        if principal.via:
            provenance["via"] = principal.via
        if principal.approved_by:
            provenance["approved_by"] = principal.approved_by

        def ledger_details(*extras: Mapping[str, object]) -> dict[str, object]:
            """Read ``details`` when a row is written, because the operation may fill it in."""
            merged = dict(details or {})
            for extra in extras:
                merged.update(extra)
            return {**merged, **provenance}

        if estimated_bytes is None:
            estimated_bytes = 2048
            with suppress(Exception):
                estimated_bytes = max(
                    estimated_bytes,
                    self.activity.estimate_payload_bytes(ledger_details()),
                )
        with self.activity.admit(estimated_bytes=estimated_bytes) as reservation:
            state = AuditState.ADMITTED
            recorded_resource_id = resource_id
            recorded_path = path
            recorded_revision_id = None
            recorded_details: dict[str, object] | None = None

            def audit_commit_hook(connection: sqlite3.Connection) -> None:
                nonlocal \
                    state, \
                    recorded_resource_id, \
                    recorded_path, \
                    recorded_revision_id, \
                    recorded_details
                if not is_mutation or state is AuditState.COMMITTED:
                    return
                target = self.documents.database.get_audit_target()
                recorded_resource_id = target.get("resource_id") or resource_id
                recorded_revision_id = target.get("revision_id")
                target_path = target.get("path")
                recorded_path = target_path if target_path is not None else path
                recorded_details = ledger_details(target.get("details") or {})
                record = (
                    reservation.record_with_connection
                    if state is AuditState.ADMITTED
                    else self.activity.record_with_connection
                )
                state = AuditState.SETTLED
                record(
                    connection,
                    principal=principal,
                    action=name,
                    resource_type=resource_type,
                    resource_id=recorded_resource_id,
                    path=recorded_path,
                    outcome="accepted",
                    revision_id=recorded_revision_id,
                    details=recorded_details or None,
                )
                state = AuditState.INSERTED

            def audit_post_commit_hook() -> None:
                nonlocal state
                if state is AuditState.INSERTED:
                    state = AuditState.COMMITTED

            def current_state() -> AuditState:
                """Read the state the hooks left, which a type checker cannot follow."""
                return state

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
                final = current_state()
                record = (
                    reservation.record if final is AuditState.ADMITTED else self.activity.record
                )
                error_details = error.details if isinstance(error, SangamError) else {}
                failure: dict[str, object]
                if final is AuditState.COMMITTED:
                    outcome = "failed"
                    failure = {
                        **(recorded_details or {}),
                        "stage": "materialization",
                        "error": str(error),
                    }
                else:
                    outcome = _failure_outcome(error)
                    failure = ledger_details(recorded_details or {}, error_details)
                    if final is not AuditState.ADMITTED:
                        failure["stage"] = "commit" if final is AuditState.INSERTED else "mutation"
                        failure["error"] = str(error)
                try:
                    record(
                        principal=principal,
                        action=name,
                        resource_type=resource_type,
                        resource_id=recorded_resource_id or resource_id,
                        path=recorded_path or path,
                        outcome=outcome,
                        error_code=getattr(error, "code", "INTERNAL_ERROR"),
                        revision_id=(
                            recorded_revision_id if final is AuditState.COMMITTED else None
                        ),
                        details=failure or None,
                    )
                except Exception as audit_error:
                    if isinstance(error, SangamError):
                        error.details["audit_persisted"] = False
                        error.details["audit_error"] = str(audit_error)
                    raise error from audit_error
                raise

            final = current_state()
            if final is not AuditState.COMMITTED and (
                is_mutation or principal.identity_kind != "human"
            ):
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
                record = (
                    reservation.record if final is AuditState.ADMITTED else self.activity.record
                )
                record(
                    principal=principal,
                    action=name,
                    resource_type=resource_type,
                    resource_id=result_resource_id,
                    path=result_path,
                    outcome="accepted",
                    revision_id=revision_id,
                    details=ledger_details() or None,
                )
            return result
