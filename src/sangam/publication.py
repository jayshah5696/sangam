from __future__ import annotations

import base64
import hashlib
import hmac
import json
import re
import secrets
import sqlite3
import time
import uuid
from collections.abc import Callable
from contextlib import suppress
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import PurePosixPath
from urllib.parse import urlsplit

from sangam.app_manifests import parse_manifest
from sangam.db import Database, utc_now
from sangam.document_assets import (
    ATTACHMENTS_FOLDER,
    PAGE_ASSET_EXTENSIONS,
    resolve_asset_reference,
)
from sangam.errors import (
    ConflictError,
    IdempotencyError,
    NotFoundError,
    ValidationError,
    validate_metadata_text,
)
from sangam.html_javascript import HtmlJavascriptSettingsService
from sangam.idempotency import IdempotencyStore, request_hash
from sangam.schemas import (
    AppManifestReference,
    Document,
    IssuedPublication,
    Publication,
    PublicationContent,
    PublicationRevision,
    PublishedEvidenceItem,
    TrustedPreviewGrant,
)
from sangam.service import DocumentService
from sangam.workspace import WorkspaceFilesystem


def _encode(value: bytes) -> str:
    return base64.urlsafe_b64encode(value).rstrip(b"=").decode("ascii")


def _decode(value: str) -> bytes:
    return base64.urlsafe_b64decode(value + "=" * (-len(value) % 4))


@dataclass(frozen=True)
class VerifiedPreview:
    document_id: str
    revision_id: str
    trust_version: int
    assets: tuple[str, ...]
    expires_at: int


@dataclass(frozen=True)
class PublicationAsset:
    content: bytes
    media_type: str


@dataclass(frozen=True)
class PublicationAppTarget:
    publication_id: str
    access_policy: str
    manifest_content: str


class PreviewTokenService:
    """Issues HMAC grants that the embedding page hands to the isolated preview shell."""

    def __init__(self, *, secret: str, ttl_seconds: int, base_url: str) -> None:
        self.secret = secret.encode("utf-8")
        self.ttl_seconds = ttl_seconds
        self.base_url = base_url.rstrip("/")

    def issue(
        self,
        *,
        document_id: str,
        revision_id: str,
        trust_version: int,
        assets: tuple[str, ...],
    ) -> TrustedPreviewGrant:
        expires = int(time.time()) + self.ttl_seconds
        payload = {
            "document_id": document_id,
            "revision_id": revision_id,
            "trust_version": trust_version,
            "assets": list(assets),
            "exp": expires,
            "nonce": secrets.token_urlsafe(12),
        }
        encoded = _encode(json.dumps(payload, sort_keys=True, separators=(",", ":")).encode())
        signature = _encode(hmac.digest(self.secret, f"v1.{encoded}".encode(), "sha256"))
        token = f"v1.{encoded}.{signature}"
        expires_at = datetime.fromtimestamp(expires, UTC).isoformat(timespec="seconds")
        return TrustedPreviewGrant(url=f"{self.base_url}/", token=token, expires_at=expires_at)

    def verify(self, token: str) -> VerifiedPreview:
        try:
            version, encoded, signature = token.split(".", 2)
            if version != "v1":
                raise ValueError
            expected = _encode(hmac.digest(self.secret, f"v1.{encoded}".encode(), "sha256"))
            if not hmac.compare_digest(signature, expected):
                raise ValueError
            payload = json.loads(_decode(encoded))
            document_id = str(payload["document_id"])
            revision_id = str(payload["revision_id"])
            trust_version = int(payload["trust_version"])
            assets = tuple(str(asset) for asset in payload["assets"])
            expires = int(payload["exp"])
        except (KeyError, TypeError, ValueError, json.JSONDecodeError) as error:
            raise NotFoundError("Trusted preview grant was not found") from error
        if expires < int(time.time()):
            raise NotFoundError("Trusted preview grant was not found")
        return VerifiedPreview(
            document_id=document_id,
            revision_id=revision_id,
            trust_version=trust_version,
            assets=assets,
            expires_at=expires,
        )


@dataclass(frozen=True)
class ReaderExposure:
    """Live workspace state that readers of public and unlisted publications depend on.

    Published text is pinned to a revision. What stays live is whether the
    document or mini-app manifest exists, and the files that relative and
    attachment references read.
    """

    documents: frozenset[str]
    relative: frozenset[str]
    files: frozenset[str]

    def serves(self, path: str | None) -> bool:
        return path in self.files

    def serves_under(self, folder: str) -> bool:
        return any(file.startswith(f"{folder}/") for file in self.files)


class PublicationService:
    """Read-only document projections, publication policy, and explicit trust state."""

    def __init__(
        self,
        *,
        database: Database,
        documents: DocumentService,
        idempotency: IdempotencyStore,
        preview_tokens: PreviewTokenService,
        workspace: WorkspaceFilesystem,
        max_asset_bytes: int,
        publication_base_url: str,
        html_javascript: HtmlJavascriptSettingsService,
        app_allowed_models: tuple[str, ...],
    ) -> None:
        self.database = database
        self.documents = documents
        self.idempotency = idempotency
        self.preview_tokens = preview_tokens
        self.workspace = workspace
        self.max_asset_bytes = max_asset_bytes
        self.publication_base_url = publication_base_url.rstrip("/")
        self.html_javascript = html_javascript
        self.app_allowed_models = app_allowed_models

    def list_publications(self) -> list[Publication]:
        with self.database.connection() as connection:
            rows = connection.execute(
                self._publication_query() + " WHERE d.deleted = 0 ORDER BY p.updated_at DESC"
            ).fetchall()
        return [self._publication_from_row(row) for row in rows]

    def get_publication(self, publication_id: str) -> Publication:
        """Read a publication whose document is live; a trashed one is not a publication."""
        with self.database.connection() as connection:
            return self._get_in_connection(connection, publication_id)

    def _get_in_connection(
        self, connection: sqlite3.Connection, publication_id: str
    ) -> Publication:
        row = connection.execute(
            self._publication_query() + " WHERE p.publication_id = ? AND d.deleted = 0",
            (publication_id,),
        ).fetchone()
        if row is None:
            raise NotFoundError(f"Publication not found: {publication_id}")
        return self._publication_from_row(row)

    def get_document_publication(self, document_id: str) -> Publication | None:
        with self.database.connection() as connection:
            row = connection.execute(
                self._publication_query() + " WHERE p.document_id = ? AND d.deleted = 0",
                (document_id,),
            ).fetchone()
        return self._publication_from_row(row) if row else None

    def reader_exposure(self) -> ReaderExposure:
        """Collect what a workspace change could alter for readers outside the workspace.

        A trashed document still counts as exposed, because restoring it brings its
        publication back. The files it references do not, because nobody can read them.
        """
        with self.database.connection() as connection:
            rows = connection.execute(
                """
                SELECT p.document_id, d.path, d.deleted, r.content, pa.manifest_document_id
                FROM publications p
                JOIN documents d ON d.document_id = p.document_id
                JOIN revisions r ON r.document_id = p.document_id AND (
                    r.revision_id = p.revision_id OR r.revision_id IN (
                        SELECT e.revision_id FROM publication_revision_exposures e
                        WHERE e.publication_id = p.publication_id
                    )
                )
                LEFT JOIN publication_apps pa ON pa.publication_id = p.publication_id
                WHERE p.active = 1 AND p.access_policy != 'private'
                """
            ).fetchall()
        documents: set[str] = set()
        relative: set[str] = set()
        files: set[str] = set()
        for row in rows:
            documents.add(row["document_id"])
            if row["manifest_document_id"]:
                documents.add(row["manifest_document_id"])
            if row["deleted"]:
                continue
            for reference in self._relative_asset_references(row["content"]):
                if not reference.startswith("/"):
                    relative.add(row["document_id"])
                with suppress(NotFoundError):
                    files.add(resolve_asset_reference(row["path"], reference))
        return ReaderExposure(frozenset(documents), frozenset(relative), frozenset(files))

    def create(
        self,
        *,
        document_id: str,
        slug: str,
        access_policy: str,
        actor_id: str,
        idempotency_key: str,
        require_read: Callable[[str], None],
        revision_id: str | None = None,
        evidence: list[PublishedEvidenceItem] | None = None,
        app_manifest: AppManifestReference | None = None,
    ) -> IssuedPublication:
        normalized_slug = self._normalize_slug(slug)
        self._validate_policy(access_policy)
        fingerprint_fields: dict[str, object] = {
            "document_id": document_id,
            "slug": normalized_slug,
            "access_policy": access_policy,
        }
        if revision_id is not None:
            fingerprint_fields["revision_id"] = revision_id
        if evidence is not None:
            fingerprint_fields["evidence"] = [item.model_dump() for item in evidence]
        if app_manifest is not None:
            fingerprint_fields["app_manifest"] = app_manifest.model_dump()
        fingerprint = request_hash(fingerprint_fields)
        with self.database.transaction() as connection:
            duplicate = self._idempotent_resource(
                connection,
                actor_id=actor_id,
                key=idempotency_key,
                operation="publish",
                fingerprint=fingerprint,
            )
            if duplicate:
                publication_id = duplicate
                raw_token = None
            else:
                document = self.documents.get_document_in_connection(
                    connection, document_id, include_deleted=False
                )
                if document.content_type == "application/pdf":
                    raise ValidationError(
                        "PDF publications are deferred; use the private research view"
                    )
                published_revision = revision_id or document.current_revision_id
                self._require_document_revision(
                    connection, document_id=document.document_id, revision_id=published_revision
                )
                self._require_readable_assets(
                    connection, document, published_revision, require_read
                )
                self._require_not_active_manifest(connection, document.document_id)
                if app_manifest is not None:
                    self._validate_app_binding(
                        connection,
                        app_document=document,
                        reference=app_manifest,
                    )
                publication_id = str(uuid.uuid4())
                now = utc_now()
                evidence_json = None
                if evidence:
                    sanitized = self._sanitize_evidence(connection, evidence)
                    evidence_json = json.dumps([item.model_dump() for item in sanitized])
                try:
                    connection.execute(
                        """
                        INSERT INTO publications(
                            publication_id, document_id, slug, access_policy, version, active,
                            created_by, updated_by, created_at, updated_at,
                            revision_id, evidence_json
                        ) VALUES (?, ?, ?, ?, 0, 1, ?, ?, ?, ?, ?, ?)
                        """,
                        (
                            publication_id,
                            document.document_id,
                            normalized_slug,
                            access_policy,
                            actor_id,
                            actor_id,
                            now,
                            now,
                            published_revision,
                            evidence_json,
                        ),
                    )
                except sqlite3.IntegrityError as error:
                    raise ConflictError(
                        "That document or publication slug is already published"
                    ) from error
                if app_manifest is not None:
                    self._upsert_app_binding(
                        connection,
                        publication_id=publication_id,
                        reference=app_manifest,
                        actor_id=actor_id,
                        now=now,
                    )
                raw_token = (
                    self._replace_unlisted_token(
                        connection, publication_id=publication_id, actor_id=actor_id
                    )
                    if access_policy == "unlisted"
                    else None
                )
                self._record_event(
                    connection,
                    publication_id=publication_id,
                    actor_id=actor_id,
                    operation="publish",
                    details={
                        "access_policy": access_policy,
                        "revision_id": published_revision,
                        "app_manifest": (
                            app_manifest.model_dump() if app_manifest is not None else None
                        ),
                    },
                )
                self._record_idempotency(
                    connection,
                    actor_id=actor_id,
                    key=idempotency_key,
                    operation="publish",
                    fingerprint=fingerprint,
                    resource_id=publication_id,
                )
            publication = self._get_in_connection(connection, publication_id)
        return IssuedPublication(**publication.model_dump(), token=raw_token)

    def update(
        self,
        *,
        publication_id: str,
        expected_version: int,
        slug: str,
        access_policy: str,
        actor_id: str,
        idempotency_key: str,
        require_read: Callable[[str], None],
        revision_id: str | None = None,
        evidence: list[PublishedEvidenceItem] | None = None,
        app_manifest: AppManifestReference | None = None,
        app_manifest_set: bool = False,
    ) -> IssuedPublication:
        normalized_slug = self._normalize_slug(slug)
        self._validate_policy(access_policy)
        fingerprint_fields: dict[str, object] = {
            "publication_id": publication_id,
            "expected_version": expected_version,
            "slug": normalized_slug,
            "access_policy": access_policy,
        }
        if revision_id is not None:
            fingerprint_fields["revision_id"] = revision_id
        if evidence is not None:
            fingerprint_fields["evidence"] = [item.model_dump() for item in evidence]
        if app_manifest_set:
            fingerprint_fields["app_manifest"] = (
                app_manifest.model_dump() if app_manifest is not None else None
            )
        fingerprint = request_hash(fingerprint_fields)
        raw_token: str | None = None
        with self.database.transaction() as connection:
            duplicate = self._idempotent_resource(
                connection,
                actor_id=actor_id,
                key=idempotency_key,
                operation="publication_update",
                fingerprint=fingerprint,
            )
            if duplicate is None:
                current = connection.execute(
                    "SELECT * FROM publications WHERE publication_id = ?", (publication_id,)
                ).fetchone()
                if current is None:
                    raise NotFoundError(f"Publication not found: {publication_id}")
                if current["version"] != expected_version:
                    raise ConflictError(
                        "The publication changed since it was read",
                        details={"current_version": current["version"]},
                    )
                app_document = self.documents.get_document_in_connection(
                    connection, current["document_id"], include_deleted=False
                )
                published_revision = revision_id or current["revision_id"]
                self._require_document_revision(
                    connection, document_id=current["document_id"], revision_id=published_revision
                )
                self._require_not_active_manifest(connection, current["document_id"])
                self._require_readable_assets(
                    connection, app_document, published_revision, require_read
                )
                if not app_manifest_set:
                    existing = connection.execute(
                        """
                        SELECT manifest_document_id, manifest_revision_id
                        FROM publication_apps WHERE publication_id = ?
                        """,
                        (publication_id,),
                    ).fetchone()
                    if existing is not None:
                        self._validate_app_binding(
                            connection,
                            app_document=app_document,
                            reference=AppManifestReference(
                                document_id=existing["manifest_document_id"],
                                revision_id=existing["manifest_revision_id"],
                            ),
                        )
                if app_manifest_set and app_manifest is not None:
                    self._validate_app_binding(
                        connection,
                        app_document=app_document,
                        reference=app_manifest,
                    )
                now = utc_now()
                if evidence is not None:
                    sanitized = self._sanitize_evidence(connection, evidence)
                    evidence_json = json.dumps([item.model_dump() for item in sanitized])
                else:
                    evidence_json = current["evidence_json"]
                try:
                    connection.execute(
                        """
                        UPDATE publications
                        SET slug = ?, access_policy = ?, version = version + 1,
                            active = 1, updated_by = ?, updated_at = ?, revision_id = ?,
                            evidence_json = ?
                        WHERE publication_id = ?
                        """,
                        (
                            normalized_slug,
                            access_policy,
                            actor_id,
                            now,
                            published_revision,
                            evidence_json,
                            publication_id,
                        ),
                    )
                except sqlite3.IntegrityError as error:
                    raise ConflictError("That publication slug is already in use") from error
                if app_manifest_set:
                    if app_manifest is None:
                        connection.execute(
                            "DELETE FROM publication_apps WHERE publication_id = ?",
                            (publication_id,),
                        )
                    else:
                        self._upsert_app_binding(
                            connection,
                            publication_id=publication_id,
                            reference=app_manifest,
                            actor_id=actor_id,
                            now=now,
                        )
                if access_policy == "unlisted" and not self._has_active_token(
                    connection, publication_id
                ):
                    raw_token = self._replace_unlisted_token(
                        connection, publication_id=publication_id, actor_id=actor_id
                    )
                if access_policy != "unlisted":
                    self._revoke_tokens(connection, publication_id)
                self._record_event(
                    connection,
                    publication_id=publication_id,
                    actor_id=actor_id,
                    operation="update" if current["active"] else "republish",
                    details={
                        "access_policy": access_policy,
                        "slug": normalized_slug,
                        "revision_id": published_revision,
                        "app_manifest_set": app_manifest_set,
                        "app_manifest": (
                            app_manifest.model_dump()
                            if app_manifest_set and app_manifest is not None
                            else None
                        ),
                    },
                )
                self._record_idempotency(
                    connection,
                    actor_id=actor_id,
                    key=idempotency_key,
                    operation="publication_update",
                    fingerprint=fingerprint,
                    resource_id=publication_id,
                )
            publication = self._get_in_connection(connection, publication_id)
        return IssuedPublication(**publication.model_dump(), token=raw_token)

    def unpublish(
        self,
        *,
        publication_id: str,
        expected_version: int,
        actor_id: str,
        idempotency_key: str,
    ) -> Publication:
        """Withdraw a publication; an already withdrawn one is left exactly as it is."""
        fingerprint = request_hash(
            {"publication_id": publication_id, "expected_version": expected_version}
        )
        with self.database.transaction() as connection:
            duplicate = self._idempotent_resource(
                connection,
                actor_id=actor_id,
                key=idempotency_key,
                operation="unpublish",
                fingerprint=fingerprint,
            )
            if duplicate is None:
                publication = self._get_in_connection(connection, publication_id)
                if publication.version != expected_version:
                    raise ConflictError(
                        "The publication changed since it was read",
                        details={"current_version": publication.version},
                    )
                if publication.active:
                    connection.execute(
                        """
                        UPDATE publications SET active = 0, version = version + 1,
                            updated_by = ?, updated_at = ? WHERE publication_id = ?
                        """,
                        (actor_id, utc_now(), publication_id),
                    )
                    self._revoke_tokens(connection, publication_id)
                    self._record_event(
                        connection,
                        publication_id=publication_id,
                        actor_id=actor_id,
                        operation="unpublish",
                    )
                self._record_idempotency(
                    connection,
                    actor_id=actor_id,
                    key=idempotency_key,
                    operation="unpublish",
                    fingerprint=fingerprint,
                    resource_id=publication_id,
                )
            return self._get_in_connection(connection, publication_id)

    def expose_revision(
        self,
        *,
        publication_id: str,
        revision_id: str,
        actor_id: str,
        idempotency_key: str,
        require_read: Callable[[str], None],
    ) -> PublicationRevision:
        """Let readers of an active publication open one more revision."""
        fingerprint = request_hash({"publication_id": publication_id, "revision_id": revision_id})
        with self.database.transaction() as connection:
            duplicate = self._idempotent_resource(
                connection,
                actor_id=actor_id,
                key=idempotency_key,
                operation="expose_revision",
                fingerprint=fingerprint,
            )
            if duplicate is None:
                publication = self._get_in_connection(connection, publication_id)
                if not publication.active:
                    raise ValidationError("Only an active publication can expose a revision")
                revision = connection.execute(
                    "SELECT 1 FROM revisions WHERE revision_id = ? AND document_id = ?",
                    (revision_id, publication.document_id),
                ).fetchone()
                if revision is None:
                    raise NotFoundError("Revision not found for the published document")
                document = self.documents.get_document_in_connection(
                    connection, publication.document_id, include_deleted=False
                )
                self._require_readable_assets(connection, document, revision_id, require_read)
                now = utc_now()
                connection.execute(
                    """
                    INSERT OR IGNORE INTO publication_revision_exposures(
                        publication_id, revision_id, exposed_by, exposed_at
                    ) VALUES (?, ?, ?, ?)
                    """,
                    (publication_id, revision_id, actor_id, now),
                )
                self._record_event(
                    connection,
                    publication_id=publication_id,
                    actor_id=actor_id,
                    operation="expose_revision",
                    details={"revision_id": revision_id},
                )
                self._record_idempotency(
                    connection,
                    actor_id=actor_id,
                    key=idempotency_key,
                    operation="expose_revision",
                    fingerprint=fingerprint,
                    resource_id=revision_id,
                )
            row = connection.execute(
                """
                SELECT * FROM publication_revision_exposures
                WHERE publication_id = ? AND revision_id = ?
                """,
                (publication_id, revision_id),
            ).fetchone()
        if row is None:
            raise RuntimeError("Revision exposure could not be reloaded")
        return PublicationRevision.model_validate(dict(row))

    def rotate_token(
        self,
        *,
        publication_id: str,
        actor_id: str,
        idempotency_key: str,
    ) -> IssuedPublication:
        """Replace the access link of an active unlisted publication."""
        fingerprint = request_hash({"publication_id": publication_id})
        with self.database.transaction() as connection:
            duplicate = self._idempotent_resource(
                connection,
                actor_id=actor_id,
                key=idempotency_key,
                operation="rotate_publication_token",
                fingerprint=fingerprint,
            )
            if duplicate is not None:
                raise IdempotencyError(
                    "Publication tokens are disclosed only once; use a new key to rotate again"
                )
            publication = self._get_in_connection(connection, publication_id)
            if publication.access_policy != "unlisted" or not publication.active:
                raise ValidationError("Only an active unlisted publication has an access token")
            raw_token = self._replace_unlisted_token(
                connection, publication_id=publication_id, actor_id=actor_id
            )
            connection.execute(
                """
                UPDATE publications SET version = version + 1, updated_by = ?, updated_at = ?
                WHERE publication_id = ?
                """,
                (actor_id, utc_now(), publication_id),
            )
            self._record_event(
                connection,
                publication_id=publication_id,
                actor_id=actor_id,
                operation="rotate_token",
            )
            self._record_idempotency(
                connection,
                actor_id=actor_id,
                key=idempotency_key,
                operation="rotate_publication_token",
                fingerprint=fingerprint,
                resource_id=publication_id,
            )
            result = self._get_in_connection(connection, publication_id)
        return IssuedPublication(**result.model_dump(), token=raw_token)

    def issue_trusted_preview(
        self, *, document_id: str, revision_id: str, may_read: Callable[[str], bool]
    ) -> TrustedPreviewGrant:
        """Sign a grant for one revision and the page assets the requester may read."""
        document = self.documents.get_document(document_id)
        if document.content_type != "text/html" or not self.html_javascript.get().enabled:
            raise ValidationError("HTML JavaScript is disabled by workspace policy")
        revision = self._revision_content(document_id=document_id, revision_id=revision_id)
        assets = tuple(
            sorted(
                reference
                for reference, path in self._page_assets(document, revision["content"]).items()
                if path.startswith(f"{ATTACHMENTS_FOLDER}/") or may_read(path)
            )
        )
        return self.preview_tokens.issue(
            document_id=document_id,
            revision_id=revision_id,
            trust_version=document.trust_version,
            assets=assets,
        )

    def trusted_preview_content(self, raw_token: str) -> str:
        verified = self.preview_tokens.verify(raw_token)
        self._trusted_preview_document(verified)
        content: str = self._revision_content(
            document_id=verified.document_id, revision_id=verified.revision_id
        )["content"]
        return content

    def trusted_preview_assets(self, raw_token: str) -> tuple[str, ...]:
        verified = self.preview_tokens.verify(raw_token)
        self._trusted_preview_document(verified)
        return verified.assets

    def trusted_preview_asset(self, *, raw_token: str, asset_reference: str) -> PublicationAsset:
        verified = self.preview_tokens.verify(raw_token)
        if asset_reference not in verified.assets:
            raise NotFoundError("Trusted preview asset was not found")
        document = self._trusted_preview_document(verified)
        return self._read_document_asset(document=document, asset_reference=asset_reference)

    def _trusted_preview_document(self, verified: VerifiedPreview) -> Document:
        document = self.documents.get_document(verified.document_id)
        if (
            document.content_type != "text/html"
            or not self.html_javascript.get().enabled
            or document.trust_version != verified.trust_version
        ):
            raise NotFoundError("Trusted preview grant was not found")
        return document

    def app_invocation_target(
        self,
        *,
        slug: str,
        raw_unlisted_token: str | None,
        administrator: bool,
    ) -> PublicationAppTarget:
        with self.database.connection() as connection:
            row = connection.execute(
                """
                SELECT p.publication_id, p.access_policy, pa.manifest_document_id,
                    pa.manifest_revision_id, d.content_type
                FROM publications p
                JOIN documents d ON d.document_id = p.document_id
                JOIN publication_apps pa ON pa.publication_id = p.publication_id
                JOIN documents md ON md.document_id = pa.manifest_document_id AND md.deleted = 0
                WHERE p.slug = ? COLLATE NOCASE AND p.active = 1 AND d.deleted = 0
                    AND NOT EXISTS(
                        SELECT 1 FROM publications mp
                        WHERE mp.document_id = pa.manifest_document_id AND mp.active = 1
                    )
                """,
                (slug,),
            ).fetchone()
            if row is None or row["content_type"] != "text/html":
                raise NotFoundError("Mini-app publication not found")
            if row["access_policy"] == "private" and not administrator:
                raise NotFoundError("Mini-app publication not found")
            if row["access_policy"] == "unlisted" and not self._valid_unlisted_token(
                connection, row["publication_id"], raw_unlisted_token
            ):
                raise NotFoundError("Mini-app publication not found")
            manifest = connection.execute(
                "SELECT content FROM revisions WHERE revision_id = ? AND document_id = ?",
                (row["manifest_revision_id"], row["manifest_document_id"]),
            ).fetchone()
            if manifest is None:
                raise NotFoundError("Mini-app manifest not found")
        return PublicationAppTarget(
            publication_id=row["publication_id"],
            access_policy=row["access_policy"],
            manifest_content=manifest["content"],
        )

    def get_content(
        self,
        *,
        slug: str,
        revision_id: str | None,
        raw_unlisted_token: str | None,
        administrator: bool,
    ) -> PublicationContent:
        with self.database.connection() as connection:
            row = connection.execute(
                """
                SELECT p.*, d.title, d.content_type, d.current_revision_id, d.trust_level,
                    d.deleted,
                    EXISTS(
                        SELECT 1 FROM publication_apps pa
                        JOIN documents md ON md.document_id = pa.manifest_document_id
                        WHERE pa.publication_id = p.publication_id AND md.deleted = 0
                            AND NOT EXISTS(
                                SELECT 1 FROM publications mp
                                WHERE mp.document_id = pa.manifest_document_id AND mp.active = 1
                            )
                    ) AS app_invocation_enabled
                FROM publications p JOIN documents d ON d.document_id = p.document_id
                WHERE p.slug = ? COLLATE NOCASE AND p.active = 1 AND d.deleted = 0
                """,
                (slug,),
            ).fetchone()
            if row is None:
                raise NotFoundError("Publication not found")
            if row["access_policy"] == "private" and not administrator:
                raise NotFoundError("Publication not found")
            if row["access_policy"] == "unlisted" and not self._valid_unlisted_token(
                connection, row["publication_id"], raw_unlisted_token
            ):
                raise NotFoundError("Publication not found")
            published_revision = row["revision_id"]
            resolved_revision = revision_id or published_revision
            if revision_id is not None and revision_id != published_revision:
                exposed = connection.execute(
                    """
                    SELECT 1 FROM publication_revision_exposures
                    WHERE publication_id = ? AND revision_id = ?
                    """,
                    (row["publication_id"], revision_id),
                ).fetchone()
                if exposed is None:
                    raise NotFoundError("Publication not found")
            revision = connection.execute(
                "SELECT content FROM revisions WHERE revision_id = ? AND document_id = ?",
                (resolved_revision, row["document_id"]),
            ).fetchone()
            if revision is None:
                raise NotFoundError("Publication not found")
        javascript_enabled = self.html_javascript.get().enabled
        interactive_preview = None
        if row["content_type"] == "text/html" and javascript_enabled:
            document = self.documents.get_document(row["document_id"])
            assets = tuple(sorted(self._relative_asset_references(revision["content"])))
            interactive_preview = self.preview_tokens.issue(
                document_id=row["document_id"],
                revision_id=resolved_revision,
                trust_version=document.trust_version,
                assets=assets,
            )
        raw_evidence = row["evidence_json"]
        evidence_items: list[PublishedEvidenceItem] = []
        if raw_evidence:
            try:
                evidence_items = [
                    PublishedEvidenceItem.model_validate(item) for item in json.loads(raw_evidence)
                ]
            except (ValueError, TypeError):
                evidence_items = []
        return PublicationContent(
            publication_id=row["publication_id"],
            document_id=row["document_id"],
            title=row["title"],
            slug=row["slug"],
            revision_id=resolved_revision,
            content_type=row["content_type"],
            content=revision["content"],
            trust_level=row["trust_level"],
            javascript_enabled=javascript_enabled,
            is_latest=resolved_revision == published_revision,
            asset_base_url=(
                f"/api/v1/publications/{row['slug']}/asset?revision={resolved_revision}&path="
            ),
            interactive_preview=interactive_preview,
            evidence=evidence_items,
            app_invocation_enabled=bool(row["app_invocation_enabled"]),
        )

    def get_asset(
        self,
        *,
        slug: str,
        revision_id: str,
        asset_reference: str,
        raw_unlisted_token: str | None,
        administrator: bool,
    ) -> PublicationAsset:
        publication = self.get_content(
            slug=slug,
            revision_id=revision_id,
            raw_unlisted_token=raw_unlisted_token,
            administrator=administrator,
        )
        references = self._relative_asset_references(publication.content)
        if asset_reference not in references:
            raise NotFoundError("Publication asset not found")
        document = self.documents.get_document(publication.document_id)
        return self._read_document_asset(document=document, asset_reference=asset_reference)

    def _read_document_asset(self, *, document: Document, asset_reference: str) -> PublicationAsset:
        try:
            workspace_path = resolve_asset_reference(document.path, asset_reference)
            if not self._is_page_asset(workspace_path):
                raise NotFoundError("Publication asset not found")
            content, media_type = self.workspace.read_asset(
                workspace_path, max_bytes=self.max_asset_bytes
            )
        except Exception as error:
            raise NotFoundError("Publication asset not found") from error
        return PublicationAsset(content=content, media_type=media_type)

    @staticmethod
    def _is_page_asset(workspace_path: str) -> bool:
        return PurePosixPath(workspace_path).suffix.lower() in PAGE_ASSET_EXTENSIONS

    def _page_assets(self, document: Document, content: str) -> dict[str, str]:
        """Map each servable asset reference in the content to its workspace path."""
        assets: dict[str, str] = {}
        for reference in self._relative_asset_references(content):
            with suppress(NotFoundError):
                path = resolve_asset_reference(document.path, reference)
                if self._is_page_asset(path):
                    assets[reference] = path
        return assets

    def _require_readable_assets(
        self,
        connection: sqlite3.Connection,
        document: Document,
        revision_id: str,
        require_read: Callable[[str], None],
    ) -> None:
        """Refuse to publish files that the publisher cannot read.

        The page and its path come from the publishing transaction, so the files that
        are checked are the files that the committed publication serves.
        """
        revision = self._select_revision_content(
            connection, document_id=document.document_id, revision_id=revision_id
        )
        for path in sorted(set(self._page_assets(document, revision["content"]).values())):
            if not path.startswith(f"{ATTACHMENTS_FOLDER}/"):
                require_read(path)

    @staticmethod
    def _relative_asset_references(content: str) -> set[str]:
        references = set(re.findall(r"!\[[^\]]*\]\(([^)\s]+)(?:\s+[^)]*)?\)", content))
        references.update(
            match[1]
            for match in re.findall(
                r"\b(?:src|href)\s*=\s*(['\"])(.*?)\1", content, flags=re.IGNORECASE
            )
        )
        relative_references: set[str] = set()
        for reference in references:
            try:
                parsed = urlsplit(reference)
            except ValueError:
                continue
            if (
                reference
                and not parsed.scheme
                and not parsed.netloc
                and not reference.startswith("#")
                and (
                    not reference.startswith("/") or reference.startswith(f"/{ATTACHMENTS_FOLDER}/")
                )
            ):
                relative_references.add(reference)
        return relative_references

    def _revision_content(self, *, document_id: str, revision_id: str) -> sqlite3.Row:
        with self.database.connection() as connection:
            return self._select_revision_content(
                connection, document_id=document_id, revision_id=revision_id
            )

    @staticmethod
    def _select_revision_content(
        connection: sqlite3.Connection, *, document_id: str, revision_id: str
    ) -> sqlite3.Row:
        row: sqlite3.Row | None = connection.execute(
            "SELECT content FROM revisions WHERE document_id = ? AND revision_id = ?",
            (document_id, revision_id),
        ).fetchone()
        if row is None:
            raise NotFoundError("Revision not found for document")
        return row

    @staticmethod
    def _normalize_slug(slug: str) -> str:
        normalized = slug.strip().lower()
        if not re.fullmatch(r"[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?", normalized):
            raise ValidationError(
                "Publication slug must contain 1-64 lowercase letters, numbers, or hyphens"
            )
        return normalized

    @staticmethod
    def _validate_policy(access_policy: str) -> None:
        if access_policy not in {"private", "public", "unlisted"}:
            raise ValidationError("Unsupported publication access policy")

    @staticmethod
    def _publication_query() -> str:
        return """
            SELECT p.*, d.title AS document_title, d.path AS document_path,
                d.current_revision_id AS document_revision_id,
                pa.manifest_document_id,
                pa.manifest_revision_id,
                EXISTS(
                    SELECT 1 FROM publication_tokens t
                    WHERE t.publication_id = p.publication_id AND t.revoked_at IS NULL
                ) AS has_active_token
            FROM publications p
            JOIN documents d ON d.document_id = p.document_id
            LEFT JOIN publication_apps pa ON pa.publication_id = p.publication_id
        """

    def _publication_from_row(self, row: sqlite3.Row) -> Publication:
        values = dict(row)
        values["active"] = bool(values["active"])
        values["has_active_token"] = bool(values["has_active_token"])
        values["url"] = f"{self.publication_base_url}/{values['slug']}"
        raw_evidence = values.pop("evidence_json", None)
        if raw_evidence:
            try:
                values["evidence"] = json.loads(raw_evidence)
            except (ValueError, TypeError):
                values["evidence"] = []
        else:
            values["evidence"] = []
        if values.get("manifest_document_id"):
            values["app_manifest"] = {
                "document_id": values["manifest_document_id"],
                "revision_id": values["manifest_revision_id"],
            }
        else:
            values["app_manifest"] = None
        values.pop("manifest_document_id", None)
        values.pop("manifest_revision_id", None)
        return Publication.model_validate(values)

    @staticmethod
    def _sanitize_evidence(
        connection: sqlite3.Connection,
        evidence: list[PublishedEvidenceItem],
    ) -> list[PublishedEvidenceItem]:
        sanitized: list[PublishedEvidenceItem] = []
        for item in evidence:
            validate_metadata_text(item.claim, "Evidence claim")
            validate_metadata_text(item.selected_text, "Evidence selected text")
            validate_metadata_text(item.note, "Evidence note")
            validate_metadata_text(item.source_title, "Evidence source title")
            source_is_public = False
            source_slug = None
            if item.source_document_id:
                row = connection.execute(
                    """
                    SELECT p.slug, p.access_policy FROM publications p
                    JOIN documents d ON d.document_id = p.document_id
                    WHERE p.document_id = ? AND p.active = 1 AND d.deleted = 0
                    """,
                    (item.source_document_id,),
                ).fetchone()
                if row and row["access_policy"] == "public":
                    source_is_public = True
                    source_slug = row["slug"]
            sanitized.append(
                item.model_copy(
                    update={
                        "source_is_public": source_is_public,
                        "source_slug": source_slug,
                    }
                )
            )
        return sanitized

    @staticmethod
    def _upsert_app_binding(
        connection: sqlite3.Connection,
        *,
        publication_id: str,
        reference: AppManifestReference,
        actor_id: str,
        now: str,
    ) -> None:
        connection.execute(
            """
            INSERT INTO publication_apps(
                publication_id, manifest_document_id, manifest_revision_id,
                created_by, created_at, updated_by, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(publication_id) DO UPDATE SET
                manifest_document_id = excluded.manifest_document_id,
                manifest_revision_id = excluded.manifest_revision_id,
                updated_by = excluded.updated_by,
                updated_at = excluded.updated_at
            """,
            (
                publication_id,
                reference.document_id,
                reference.revision_id,
                actor_id,
                now,
                actor_id,
                now,
            ),
        )

    @staticmethod
    def _require_not_active_manifest(connection: sqlite3.Connection, document_id: str) -> None:
        row = connection.execute(
            """
            SELECT 1 FROM publication_apps pa
            JOIN publications p ON p.publication_id = pa.publication_id
            JOIN documents d ON d.document_id = p.document_id
            WHERE pa.manifest_document_id = ? AND p.active = 1 AND d.deleted = 0
            """,
            (document_id,),
        ).fetchone()
        if row is not None:
            raise ValidationError("This document is pinned as an active mini-app manifest")

    def _validate_app_binding(
        self,
        connection: sqlite3.Connection,
        *,
        app_document: Document,
        reference: AppManifestReference,
    ) -> None:
        if app_document.content_type != "text/html":
            raise ValidationError("Mini-app publications require an HTML app document")
        if reference.document_id == app_document.document_id:
            raise ValidationError("Mini-app manifest must be a separate document")
        manifest_row = connection.execute(
            "SELECT content_type, deleted FROM documents WHERE document_id = ?",
            (reference.document_id,),
        ).fetchone()
        if (
            manifest_row is None
            or manifest_row["deleted"]
            or manifest_row["content_type"] != "text/markdown"
        ):
            raise ValidationError("Mini-app manifest must be an active markdown document")
        published_manifest = connection.execute(
            """
            SELECT 1 FROM publications
            WHERE document_id = ? AND active = 1
            """,
            (reference.document_id,),
        ).fetchone()
        if published_manifest is not None:
            raise ValidationError("Mini-app manifest must not be actively published")
        revision = connection.execute(
            "SELECT content FROM revisions WHERE revision_id = ? AND document_id = ?",
            (reference.revision_id, reference.document_id),
        ).fetchone()
        if revision is None:
            raise NotFoundError("Mini-app manifest revision was not found")
        parse_manifest(revision["content"], allowed_models=self.app_allowed_models)

    @staticmethod
    def _require_document_revision(
        connection: sqlite3.Connection, *, document_id: str, revision_id: str
    ) -> None:
        row = connection.execute(
            "SELECT 1 FROM revisions WHERE revision_id = ? AND document_id = ?",
            (revision_id, document_id),
        ).fetchone()
        if row is None:
            raise NotFoundError("Revision not found for the published document")

    @staticmethod
    def _has_active_token(connection: sqlite3.Connection, publication_id: str) -> bool:
        return (
            connection.execute(
                "SELECT 1 FROM publication_tokens WHERE publication_id = ? AND revoked_at IS NULL",
                (publication_id,),
            ).fetchone()
            is not None
        )

    @staticmethod
    def _revoke_tokens(connection: sqlite3.Connection, publication_id: str) -> None:
        connection.execute(
            """
            UPDATE publication_tokens SET revoked_at = COALESCE(revoked_at, ?)
            WHERE publication_id = ?
            """,
            (utc_now(), publication_id),
        )

    def _replace_unlisted_token(
        self, connection: sqlite3.Connection, *, publication_id: str, actor_id: str
    ) -> str:
        self._revoke_tokens(connection, publication_id)
        token_id = f"pub_{uuid.uuid4()}"
        raw_token = f"sgm_{token_id}.{secrets.token_urlsafe(32)}"
        connection.execute(
            """
            INSERT INTO publication_tokens(
                token_id, publication_id, secret_hash, created_by, created_at, revoked_at
            ) VALUES (?, ?, ?, ?, ?, NULL)
            """,
            (
                token_id,
                publication_id,
                hashlib.sha256(raw_token.encode()).hexdigest(),
                actor_id,
                utc_now(),
            ),
        )
        return raw_token

    @staticmethod
    def _valid_unlisted_token(
        connection: sqlite3.Connection, publication_id: str, raw_token: str | None
    ) -> bool:
        if not raw_token or not raw_token.startswith("sgm_pub_"):
            return False
        token_prefix, separator, _secret = raw_token.partition(".")
        if not separator:
            return False
        token_id = token_prefix.removeprefix("sgm_")
        row = connection.execute(
            """
            SELECT secret_hash FROM publication_tokens
            WHERE token_id = ? AND publication_id = ? AND revoked_at IS NULL
            """,
            (token_id, publication_id),
        ).fetchone()
        return row is not None and hmac.compare_digest(
            row["secret_hash"], hashlib.sha256(raw_token.encode()).hexdigest()
        )

    @staticmethod
    def _record_event(
        connection: sqlite3.Connection,
        *,
        publication_id: str,
        actor_id: str,
        operation: str,
        details: dict[str, object] | None = None,
    ) -> None:
        connection.execute(
            """
            INSERT INTO publication_events(
                event_id, publication_id, actor_id, operation, detail_json, created_at
            ) VALUES (?, ?, ?, ?, ?, ?)
            """,
            (
                str(uuid.uuid4()),
                publication_id,
                actor_id,
                operation,
                json.dumps(details or {}, sort_keys=True),
                utc_now(),
            ),
        )

    def _idempotent_resource(
        self,
        connection: sqlite3.Connection,
        *,
        actor_id: str,
        key: str,
        operation: str,
        fingerprint: str,
    ) -> str | None:
        record = self.idempotency.mutation_record(
            connection,
            actor_id=actor_id,
            key=key,
            operation=operation,
            request_hash=fingerprint,
        )
        return record.resource_id if record else None

    def _record_idempotency(
        self,
        connection: sqlite3.Connection,
        *,
        actor_id: str,
        key: str,
        operation: str,
        fingerprint: str,
        resource_id: str,
    ) -> None:
        if operation == "document_trust":
            resource_type = "document"
        elif operation == "expose_revision":
            resource_type = "publication_revision"
        else:
            resource_type = "publication"
        self.idempotency.record_mutation(
            connection,
            actor_id=actor_id,
            key=key,
            operation=operation,
            request_hash=fingerprint,
            resource_type=resource_type,
            resource_id=resource_id,
        )
