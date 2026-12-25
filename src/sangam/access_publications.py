from __future__ import annotations

from collections.abc import Callable

from sangam.access_base import (
    AccessBoundary,
    reads,
    writes,
)
from sangam.capabilities import Capability
from sangam.errors import (
    ConflictError,
    ValidationError,
)
from sangam.schemas import (
    AppManifestReference,
    IssuedPublication,
    Publication,
    PublicationRevision,
    PublishedEvidenceItem,
)
from sangam.security import Principal


class PublicationAccess(AccessBoundary):
    """Publication operations of the workspace boundary."""

    def _require_app_manifest_authority(
        self,
        principal: Principal,
        reference: AppManifestReference,
    ) -> None:
        self.policy.require(principal, Capability.INFERENCE, None)
        manifest = self.documents.get_document(reference.document_id)
        self.policy.require(principal, Capability.READ, manifest.path)

    def _asset_reader(self, principal: Principal) -> Callable[[str], None]:
        return lambda path: self.policy.require(principal, Capability.READ, path)

    def create_publication(
        self,
        principal: Principal,
        *,
        document_id: str,
        slug: str,
        access_policy: str,
        idempotency_key: str,
        revision_id: str | None = None,
        evidence: list[PublishedEvidenceItem] | None = None,
        app_manifest: AppManifestReference | None = None,
    ) -> IssuedPublication:
        current = self.documents.get_document(document_id)

        def operation() -> IssuedPublication:
            self.policy.require(principal, Capability.PUBLISH, current.path)
            if app_manifest is not None:
                self._require_app_manifest_authority(principal, app_manifest)
            return self.publications.create(
                document_id=document_id,
                slug=slug,
                access_policy=access_policy,
                actor_id=principal.actor_id,
                idempotency_key=idempotency_key,
                require_read=self._asset_reader(principal),
                revision_id=revision_id,
                evidence=evidence,
                app_manifest=app_manifest,
            )

        details: dict[str, object] = {
            "action_type": "publish",
            "target_file": current.path,
            "slug": slug,
            "access_policy": access_policy,
            "revision_id": revision_id or current.current_revision_id,
            "app_manifest": app_manifest.model_dump() if app_manifest is not None else None,
        }
        return self.audited(
            principal,
            writes("publish", "publication"),
            operation,
            resource_id=document_id,
            path=current.path,
            details=details,
        )

    def preflight_publish_document(
        self,
        principal: Principal,
        *,
        document_id: str,
        revision_id: str,
        slug: str,
        access_policy: str,
    ) -> None:
        current = self.documents.get_document(document_id)
        if current.deleted:
            raise ConflictError(f"Document no longer exists: {document_id}")
        self.policy.require(principal, Capability.PUBLISH, current.path)
        if current.content_type == "application/pdf":
            raise ValidationError("PDF documents cannot be published")
        if current.current_revision_id != revision_id:
            raise ConflictError(
                "The document changed before publication approval",
                details={"current_revision_id": current.current_revision_id},
            )
        self.publications._normalize_slug(slug)

    def document_publication(self, principal: Principal, document_id: str) -> Publication | None:
        """The publication of a document, for someone who may publish it."""
        current = self.documents.get_document(document_id)
        return self._document_operation(
            principal,
            capability=Capability.PUBLISH,
            action=reads("read_publication", "publication"),
            current=current,
            operation=lambda: self.publications.get_document_publication(document_id),
        )

    def preflight_update_publication(
        self, principal: Principal, *, publication_id: str, expected_version: int
    ) -> Publication:
        """Refuse an unpublish or update request that could not run as written."""
        publication = self.publications.get_publication(publication_id)
        current = self.documents.get_document(publication.document_id)
        self.policy.require(principal, Capability.PUBLISH, current.path)
        if publication.version != expected_version:
            raise ConflictError(
                "The publication changed since it was read",
                details={"current_version": publication.version},
            )
        return publication

    def update_publication(
        self,
        principal: Principal,
        *,
        publication_id: str,
        expected_version: int,
        slug: str,
        access_policy: str,
        idempotency_key: str,
        revision_id: str | None = None,
        evidence: list[PublishedEvidenceItem] | None = None,
        app_manifest: AppManifestReference | None = None,
        app_manifest_set: bool = False,
    ) -> IssuedPublication:
        publication = self.publications.get_publication(publication_id)
        current = self.documents.get_document(publication.document_id)

        def operation() -> IssuedPublication:
            self.policy.require(principal, Capability.PUBLISH, current.path)
            effective_manifest = app_manifest if app_manifest_set else publication.app_manifest
            if effective_manifest is not None:
                self._require_app_manifest_authority(principal, effective_manifest)
            return self.publications.update(
                publication_id=publication_id,
                expected_version=expected_version,
                slug=slug,
                access_policy=access_policy,
                actor_id=principal.actor_id,
                idempotency_key=idempotency_key,
                require_read=self._asset_reader(principal),
                revision_id=revision_id,
                evidence=evidence,
                app_manifest=app_manifest,
                app_manifest_set=app_manifest_set,
            )

        details: dict[str, object] = {
            "action_type": "publish",
            "target_file": current.path,
            "expected_metadata_version": expected_version,
            "slug": slug,
            "access_policy": access_policy,
            "revision_id": revision_id or publication.revision_id,
            "app_manifest_set": app_manifest_set,
            "app_manifest": (
                app_manifest.model_dump() if app_manifest_set and app_manifest is not None else None
            ),
        }
        return self.audited(
            principal,
            writes("publish", "publication"),
            operation,
            resource_id=publication_id,
            path=current.path,
            details=details,
        )

    def unpublish(
        self,
        principal: Principal,
        *,
        publication_id: str,
        expected_version: int,
        idempotency_key: str,
    ) -> Publication:
        publication = self.publications.get_publication(publication_id)
        current = self.documents.get_document(publication.document_id)

        def operation() -> Publication:
            self.policy.require(principal, Capability.PUBLISH, current.path)
            return self.publications.unpublish(
                publication_id=publication_id,
                expected_version=expected_version,
                actor_id=principal.actor_id,
                idempotency_key=idempotency_key,
            )

        details: dict[str, object] = {
            "action_type": "unpublish",
            "target_file": current.path,
            "expected_metadata_version": expected_version,
        }
        return self.audited(
            principal,
            writes("unpublish", "publication"),
            operation,
            resource_id=publication_id,
            path=current.path,
            details=details,
        )

    def expose_publication_revision(
        self,
        principal: Principal,
        *,
        publication_id: str,
        revision_id: str,
        idempotency_key: str,
    ) -> PublicationRevision:
        publication = self.publications.get_publication(publication_id)
        current = self.documents.get_document(publication.document_id)

        def operation() -> PublicationRevision:
            self.policy.require(principal, Capability.PUBLISH, current.path)
            return self.publications.expose_revision(
                publication_id=publication_id,
                revision_id=revision_id,
                actor_id=principal.actor_id,
                idempotency_key=idempotency_key,
                require_read=self._asset_reader(principal),
            )

        details: dict[str, object] = {
            "action_type": "expose_revision",
            "target_file": current.path,
            "revision_id": revision_id,
        }
        return self.audited(
            principal,
            writes("expose_revision", "publication"),
            operation,
            resource_id=publication_id,
            path=current.path,
            details=details,
        )

    def rotate_publication_token(
        self,
        principal: Principal,
        *,
        publication_id: str,
        idempotency_key: str,
    ) -> IssuedPublication:
        publication = self.publications.get_publication(publication_id)
        current = self.documents.get_document(publication.document_id)

        def operation() -> IssuedPublication:
            self.policy.require(principal, Capability.PUBLISH, current.path)
            return self.publications.rotate_token(
                publication_id=publication_id,
                actor_id=principal.actor_id,
                idempotency_key=idempotency_key,
            )

        return self.audited(
            principal,
            writes("rotate_token", "publication"),
            operation,
            resource_id=publication_id,
            path=current.path,
        )
