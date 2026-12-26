from __future__ import annotations

import hashlib
import json
import os
import sqlite3
import tempfile
import uuid
from collections import Counter, defaultdict
from collections.abc import Callable
from pathlib import Path, PurePosixPath

from sangam.actors import ActorService
from sangam.db import Database, utc_now
from sangam.errors import ConflictError, NotFoundError, ValidationError, validate_metadata_text
from sangam.idempotency import IdempotencyStore, request_hash
from sangam.mutations import MutationCoordinator
from sangam.schemas import Folder, Tag
from sangam.search import SearchIndex
from sangam.workspace import WorkspaceFilesystem


class WorkspaceOrganizationService:
    """Owns folder, tag, and organization metadata transactions."""

    def __init__(
        self,
        *,
        database: Database,
        workspace: WorkspaceFilesystem,
        idempotency: IdempotencyStore,
        actors: ActorService,
        mutations: MutationCoordinator,
    ) -> None:
        self.database = database
        self.workspace = workspace
        self.idempotency = idempotency
        self.actors = actors
        self.mutations = mutations

    def normalize_folder_path(self, raw_path: str) -> str:
        return self.workspace.normalize_folder_path(raw_path)

    def ensure_document_folder_hierarchy(
        self, connection: sqlite3.Connection, document_path: str
    ) -> None:
        parent = PurePosixPath(document_path).parent
        if parent != PurePosixPath("."):
            self.ensure_folder_path_hierarchy(connection, parent.as_posix())

    @classmethod
    def ensure_folder_path_hierarchy(cls, connection: sqlite3.Connection, folder_path: str) -> None:
        """Create the missing rows of a folder path that no live document occupies."""
        cls._require_no_document_in_path(connection, folder_path)
        now = utc_now()
        parts: list[str] = []
        for part in PurePosixPath(folder_path).parts:
            parts.append(part)
            current_path = "/".join(parts)
            connection.execute(
                """
                INSERT OR IGNORE INTO folders(
                    folder_id, path, name, category, metadata_version, created_at, updated_at
                ) VALUES (?, ?, ?, NULL, 0, ?, ?)
                """,
                (str(uuid.uuid4()), current_path, part, now, now),
            )

    @staticmethod
    def _require_no_document_in_path(connection: sqlite3.Connection, folder_path: str) -> None:
        """Refuse a folder whose path, or any ancestor of it, is a live document's file."""
        parts = PurePosixPath(folder_path).parts
        prefixes = ["/".join(parts[:length]) for length in range(1, len(parts) + 1)]
        placeholders = ",".join("?" for _ in prefixes)
        document = connection.execute(
            f"SELECT path FROM documents WHERE deleted = 0 AND path IN ({placeholders}) LIMIT 1",
            prefixes,
        ).fetchone()
        if document is not None:
            raise ConflictError(f"Folder path conflicts with a document: {document['path']}")

    @staticmethod
    def validate_tag_ids(connection: sqlite3.Connection, tag_ids: list[str]) -> list[str]:
        unique_ids = list(dict.fromkeys(tag_ids))
        if not unique_ids:
            return []
        placeholders = ",".join("?" for _ in unique_ids)
        rows = connection.execute(
            f"SELECT tag_id FROM tags WHERE tag_id IN ({placeholders})", unique_ids
        ).fetchall()
        found = {row["tag_id"] for row in rows}
        missing = [tag_id for tag_id in unique_ids if tag_id not in found]
        if missing:
            raise ValidationError("One or more tags do not exist", details={"tag_ids": missing})
        return unique_ids

    def list_tags(self, *, limit: int | None = None, offset: int = 0) -> list[Tag]:
        with self.database.connection() as connection:
            query = "SELECT * FROM tags ORDER BY name COLLATE NOCASE"
            parameters: tuple[object, ...] = ()
            if limit is not None:
                query += " LIMIT ? OFFSET ?"
                parameters = (limit, offset)
            rows = connection.execute(query, parameters).fetchall()
        return [Tag.model_validate(dict(row)) for row in rows]

    def create_tag(self, *, name: str, color: str, actor_id: str, idempotency_key: str) -> Tag:
        validate_metadata_text(name, "Tag name")
        validate_metadata_text(color, "Tag color")
        normalized_name = " ".join(name.strip().split())
        if not normalized_name:
            raise ValidationError("Tag name cannot be blank")
        normalized_color = color.lower()
        fingerprint = request_hash({"name": normalized_name, "color": normalized_color})
        with self.database.transaction() as connection:
            self.actors.require_known(connection, actor_id)
            duplicate = self.idempotency.mutation_record(
                connection,
                actor_id=actor_id,
                key=idempotency_key,
                operation="create_tag",
                request_hash=fingerprint,
            )
            if duplicate:
                tag_id = duplicate.resource_id
            else:
                existing = connection.execute(
                    "SELECT * FROM tags WHERE name = ? COLLATE NOCASE", (normalized_name,)
                ).fetchone()
                if existing:
                    tag_id = existing["tag_id"]
                else:
                    now = utc_now()
                    tag_id = str(uuid.uuid4())
                    connection.execute(
                        "INSERT INTO tags(tag_id, name, color, created_at) VALUES (?, ?, ?, ?)",
                        (tag_id, normalized_name, normalized_color, now),
                    )
                    after = {
                        "tag_id": tag_id,
                        "name": normalized_name,
                        "color": normalized_color,
                        "created_at": now,
                    }
                    connection.execute(
                        """
                        INSERT INTO metadata_events(
                            event_id, entity_type, entity_id, actor_id,
                            operation, before_json, after_json, created_at
                        ) VALUES (?, 'tag', ?, ?, 'create', NULL, ?, ?)
                        """,
                        (str(uuid.uuid4()), tag_id, actor_id, json.dumps(after), now),
                    )
                self.idempotency.record_mutation(
                    connection,
                    actor_id=actor_id,
                    key=idempotency_key,
                    operation="create_tag",
                    request_hash=fingerprint,
                    resource_type="tag",
                    resource_id=tag_id,
                )
            row = connection.execute("SELECT * FROM tags WHERE tag_id = ?", (tag_id,)).fetchone()
            if row is None:
                raise RuntimeError("Idempotent tag result could not be reloaded")
            return Tag.model_validate(dict(row))

    def list_folders(self, *, limit: int | None = None, offset: int = 0) -> list[Folder]:
        with self.database.connection() as connection:
            query = "SELECT * FROM folders ORDER BY path COLLATE NOCASE"
            parameters: tuple[object, ...] = ()
            if limit is not None:
                query += " LIMIT ? OFFSET ?"
                parameters = (limit, offset)
            rows = connection.execute(query, parameters).fetchall()
            tags: defaultdict[str, list[Tag]] = defaultdict(list)
            for tag_row in connection.execute(
                """
                SELECT ft.folder_id, t.* FROM tags t
                JOIN folder_tags ft ON ft.tag_id = t.tag_id
                ORDER BY t.name COLLATE NOCASE
                """
            ).fetchall():
                tags[tag_row["folder_id"]].append(Tag.model_validate(dict(tag_row)))
            document_counts: Counter[str] = Counter()
            for document_row in connection.execute(
                "SELECT path FROM documents WHERE deleted = 0 AND path IS NOT NULL"
            ).fetchall():
                ancestor = document_row["path"].rpartition("/")[0]
                while ancestor:
                    document_counts[ancestor] += 1
                    ancestor = ancestor.rpartition("/")[0]
        return [
            self._folder(row, tags[row["folder_id"]], document_counts[row["path"]]) for row in rows
        ]

    def create_folder(
        self,
        *,
        path: str,
        category: str | None,
        tag_ids: list[str],
        actor_id: str,
        idempotency_key: str,
    ) -> Folder:
        normalized_path = self.normalize_folder_path(path)
        validate_metadata_text(category, "Folder category")
        normalized_category = category.strip() if category and category.strip() else None
        fingerprint = request_hash(
            {
                "path": normalized_path,
                "category": normalized_category,
                "tag_ids": sorted(set(tag_ids)),
            }
        )
        with (
            self.mutations.mutation(),
            self.mutations.path(normalized_path),
        ):
            result = self._create_folder_locked(
                path=normalized_path,
                category=normalized_category,
                tag_ids=tag_ids,
                actor_id=actor_id,
                idempotency_key=idempotency_key,
                fingerprint=fingerprint,
            )
            if result.path == normalized_path:
                self._sync_folder_manifests(normalized_path)
            return result

    def _create_folder_locked(
        self,
        *,
        path: str,
        category: str | None,
        tag_ids: list[str],
        actor_id: str,
        idempotency_key: str,
        fingerprint: str,
    ) -> Folder:
        """Commit a folder row and its directory while the caller owns the path."""
        with self.database.transaction() as connection:
            self.actors.require_known(connection, actor_id)
            duplicate = self.idempotency.mutation_record(
                connection,
                actor_id=actor_id,
                key=idempotency_key,
                operation="create_folder",
                request_hash=fingerprint,
            )
            if duplicate:
                folder_id = duplicate.resource_id
            else:
                valid_tag_ids = self.validate_tag_ids(connection, tag_ids)
                target_existed = (
                    connection.execute("SELECT 1 FROM folders WHERE path = ?", (path,)).fetchone()
                    is not None
                )
                self.ensure_folder_path_hierarchy(connection, path)
                row = connection.execute("SELECT * FROM folders WHERE path = ?", (path,)).fetchone()
                if row is None:
                    raise RuntimeError("Folder hierarchy creation did not return its target")
                folder_id = row["folder_id"]
                current_tag_rows = connection.execute(
                    "SELECT tag_id FROM folder_tags WHERE folder_id = ? ORDER BY tag_id",
                    (folder_id,),
                ).fetchall()
                current_tag_ids = [tag_row["tag_id"] for tag_row in current_tag_rows]
                metadata_unchanged = (
                    target_existed
                    and row["category"] == category
                    and set(current_tag_ids) == set(valid_tag_ids)
                )
                if not metadata_unchanged:
                    self._write_folder_metadata(
                        connection,
                        row=row,
                        category=category,
                        tag_ids=valid_tag_ids,
                        actor_id=actor_id,
                        operation="create_or_organize",
                    )
                self.idempotency.record_mutation(
                    connection,
                    actor_id=actor_id,
                    key=idempotency_key,
                    operation="create_folder",
                    request_hash=fingerprint,
                    resource_type="folder",
                    resource_id=folder_id,
                )
            self.database.set_audit_target(resource_id=folder_id, path=path)
            row = connection.execute(
                "SELECT * FROM folders WHERE folder_id = ?", (folder_id,)
            ).fetchone()
            if row is None:
                raise RuntimeError("Idempotent folder result could not be reloaded")
            if row["path"] == path:
                self.workspace.create_folder(path)
            return self._folder_from_row(connection, row)

    def update_folder_metadata(
        self,
        *,
        folder_id: str,
        expected_metadata_version: int,
        category: str | None,
        tag_ids: list[str],
        actor_id: str,
        idempotency_key: str,
        authorize: Callable[[str], None],
    ) -> Folder:
        """Change folder metadata after ``authorize`` accepts the path that cannot move."""
        validate_metadata_text(category, "Folder category")
        normalized_category = category.strip() if category and category.strip() else None
        fingerprint = request_hash(
            {
                "folder_id": folder_id,
                "expected_metadata_version": expected_metadata_version,
                "category": normalized_category,
                "tag_ids": sorted(set(tag_ids)),
            }
        )
        with self.mutations.mutation():
            folder_path = self._folder_path(folder_id)
            authorize(folder_path)
            with self.mutations.path(folder_path):
                result = self._update_folder_metadata_locked(
                    folder_id=folder_id,
                    expected_metadata_version=expected_metadata_version,
                    category=normalized_category,
                    tag_ids=tag_ids,
                    actor_id=actor_id,
                    idempotency_key=idempotency_key,
                    fingerprint=fingerprint,
                )
                self._sync_folder_manifests(folder_path)
                return result

    def find_folder(self, folder_id: str) -> Folder | None:
        """Read one folder with its tags and live document count, or None if it is gone."""
        with self.database.connection() as connection:
            row = connection.execute(
                "SELECT * FROM folders WHERE folder_id = ?", (folder_id,)
            ).fetchone()
            return None if row is None else self._folder_from_row(connection, row)

    def find_folder_id(self, path: str) -> str | None:
        """Return the folder at exactly this normalized path, or None."""
        with self.database.connection() as connection:
            row = connection.execute(
                "SELECT folder_id FROM folders WHERE path = ?", (path,)
            ).fetchone()
        return None if row is None else row["folder_id"]

    def _folder_path(self, folder_id: str) -> str:
        """Read a folder's path inside a generation, where no other move can change it."""
        with self.database.connection() as connection:
            row = connection.execute(
                "SELECT path FROM folders WHERE folder_id = ?", (folder_id,)
            ).fetchone()
        if row is None:
            raise NotFoundError(f"Folder not found: {folder_id}")
        path: str = row["path"]
        return path

    def _update_folder_metadata_locked(
        self,
        *,
        folder_id: str,
        expected_metadata_version: int,
        category: str | None,
        tag_ids: list[str],
        actor_id: str,
        idempotency_key: str,
        fingerprint: str,
    ) -> Folder:
        """Commit folder metadata while the caller owns the folder's current path."""
        with self.database.transaction() as connection:
            self.actors.require_known(connection, actor_id)
            duplicate = self.idempotency.mutation_record(
                connection,
                actor_id=actor_id,
                key=idempotency_key,
                operation="update_folder_metadata",
                request_hash=fingerprint,
            )
            row = connection.execute(
                "SELECT * FROM folders WHERE folder_id = ?", (folder_id,)
            ).fetchone()
            if not row:
                raise NotFoundError(f"Folder not found: {folder_id}")
            if duplicate is None:
                if row["metadata_version"] != expected_metadata_version:
                    raise ConflictError(
                        "Folder metadata changed since it was read",
                        details={
                            "folder_id": folder_id,
                            "expected_metadata_version": expected_metadata_version,
                            "current_metadata_version": row["metadata_version"],
                        },
                    )
                valid_tag_ids = self.validate_tag_ids(connection, tag_ids)
                self._write_folder_metadata(
                    connection,
                    row=row,
                    category=category,
                    tag_ids=valid_tag_ids,
                    actor_id=actor_id,
                    operation="organize",
                )
                self.idempotency.record_mutation(
                    connection,
                    actor_id=actor_id,
                    key=idempotency_key,
                    operation="update_folder_metadata",
                    request_hash=fingerprint,
                    resource_type="folder",
                    resource_id=folder_id,
                )
            self.database.set_audit_target(resource_id=folder_id, path=row["path"])
            updated = connection.execute(
                "SELECT * FROM folders WHERE folder_id = ?", (folder_id,)
            ).fetchone()
            if updated is None:
                raise RuntimeError("Updated folder could not be reloaded")
            return self._folder_from_row(connection, updated)

    def rename_folder(
        self,
        *,
        folder_id: str,
        destination_path: str,
        actor_id: str,
        idempotency_key: str,
        authorize: Callable[[str], None],
    ) -> Folder:
        """Move a folder as one database/workspace generation.

        ``authorize`` checks the source path inside that generation, so a concurrent
        move cannot change the folder between the check and this move.
        The filesystem move happens before the SQLite commit and is rolled back
        if the transaction fails. The exclusive generation barrier prevents a
        backup or document mutation from observing either intermediate state.
        Folder manifests are written after the commit, so a rollback never leaves
        a manifest that disagrees with the database.
        """
        normalized_dest = self.normalize_folder_path(destination_path)
        fingerprint = request_hash({"folder_id": folder_id, "destination_path": normalized_dest})
        with self.mutations.exclusive():
            authorize(self._folder_path(folder_id))
            with self.database.connection() as connection:
                duplicate = self.idempotency.mutation_record(
                    connection,
                    actor_id=actor_id,
                    key=idempotency_key,
                    operation="rename_folder",
                    request_hash=fingerprint,
                )
                if duplicate:
                    row = connection.execute(
                        "SELECT * FROM folders WHERE folder_id = ?", (duplicate.resource_id,)
                    ).fetchone()
                    if row is None:
                        raise RuntimeError("Idempotent folder result could not be reloaded")
                    if row["path"] == normalized_dest:
                        self._sync_folder_manifests(normalized_dest, include_descendants=True)
                    return self._folder_from_row(connection, row)

                folder_row = connection.execute(
                    "SELECT * FROM folders WHERE folder_id = ?", (folder_id,)
                ).fetchone()
                if folder_row is None:
                    raise NotFoundError(f"Folder not found: {folder_id}")
                source_path = folder_row["path"]
                if source_path == normalized_dest:
                    return self._record_unmoved_folder(
                        folder_id=folder_id,
                        actor_id=actor_id,
                        idempotency_key=idempotency_key,
                        fingerprint=fingerprint,
                    )
                if normalized_dest.startswith(f"{source_path}/"):
                    raise ValidationError("A folder cannot be moved inside itself")
                if connection.execute(
                    "SELECT 1 FROM folders WHERE path = ?", (normalized_dest,)
                ).fetchone():
                    raise ConflictError(f"Destination folder already exists: {normalized_dest}")
                self._validate_folder_move_targets(
                    connection, source_path=source_path, destination_path=normalized_dest
                )

            self.workspace.rename_folder(source_path, normalized_dest)
            try:
                with self.database.transaction() as connection:
                    self.actors.require_known(connection, actor_id)
                    duplicate = self.idempotency.mutation_record(
                        connection,
                        actor_id=actor_id,
                        key=idempotency_key,
                        operation="rename_folder",
                        request_hash=fingerprint,
                    )
                    if duplicate:
                        raise RuntimeError("Folder move was committed concurrently")
                    result = self._commit_folder_move(
                        connection,
                        folder_id=folder_id,
                        source_path=source_path,
                        destination_path=normalized_dest,
                        actor_id=actor_id,
                        idempotency_key=idempotency_key,
                        fingerprint=fingerprint,
                    )
            except Exception:
                try:
                    self.workspace.rename_folder(normalized_dest, source_path)
                except Exception as rollback_error:
                    raise RuntimeError(
                        "Folder move failed and its filesystem rollback also failed"
                    ) from rollback_error
                raise
            self._sync_folder_manifests(normalized_dest, include_descendants=True)
            return result

    def _record_unmoved_folder(
        self, *, folder_id: str, actor_id: str, idempotency_key: str, fingerprint: str
    ) -> Folder:
        """Bind the key of a move to the folder's own path, so a late retry never moves it."""
        with self.database.transaction() as connection:
            self.actors.require_known(connection, actor_id)
            self.idempotency.record_mutation(
                connection,
                actor_id=actor_id,
                key=idempotency_key,
                operation="rename_folder",
                request_hash=fingerprint,
                resource_type="folder",
                resource_id=folder_id,
            )
            row = connection.execute(
                "SELECT * FROM folders WHERE folder_id = ?", (folder_id,)
            ).fetchone()
            if row is None:
                raise RuntimeError("Unmoved folder could not be reloaded")
            self.database.set_audit_target(resource_id=folder_id, path=row["path"])
            return self._folder_from_row(connection, row)

    @staticmethod
    def _path_range(path: str) -> tuple[str, str]:
        """Return the binary SQLite range containing descendants of path."""
        return f"{path}/", f"{path}0"

    def _validate_folder_move_targets(
        self,
        connection: sqlite3.Connection,
        *,
        source_path: str,
        destination_path: str,
    ) -> None:
        source_start, source_end = self._path_range(source_path)
        destination_start, destination_end = self._path_range(destination_path)
        moving_folder_ids = {
            row["folder_id"]
            for row in connection.execute(
                "SELECT folder_id FROM folders WHERE path = ? OR (path >= ? AND path < ?)",
                (source_path, source_start, source_end),
            ).fetchall()
        }
        for row in connection.execute(
            "SELECT folder_id, path FROM folders WHERE path = ? OR (path >= ? AND path < ?)",
            (destination_path, destination_start, destination_end),
        ).fetchall():
            if row["folder_id"] not in moving_folder_ids:
                raise ConflictError(f"Destination folder tree already exists: {row['path']}")
        if connection.execute(
            "SELECT 1 FROM documents WHERE path >= ? AND path < ? LIMIT 1",
            (destination_start, destination_end),
        ).fetchone():
            raise ConflictError("Destination folder contains documents")
        self._require_no_document_in_path(connection, destination_path)

    def _commit_folder_move(
        self,
        connection: sqlite3.Connection,
        *,
        folder_id: str,
        source_path: str,
        destination_path: str,
        actor_id: str,
        idempotency_key: str,
        fingerprint: str,
    ) -> Folder:
        source_start, source_end = self._path_range(source_path)
        folder_rows = connection.execute(
            "SELECT * FROM folders WHERE path = ? OR (path >= ? AND path < ?) "
            "ORDER BY length(path)",
            (source_path, source_start, source_end),
        ).fetchall()
        if not folder_rows or folder_rows[0]["folder_id"] != folder_id:
            raise ConflictError("Folder changed while it was being moved")
        document_rows = connection.execute(
            """
            SELECT d.document_id, d.path, d.current_revision_id,
                r.content, r.content_hash, r.size_bytes
            FROM documents d
            JOIN revisions r ON r.revision_id = d.current_revision_id
            WHERE d.path >= ? AND d.path < ?
            """,
            (source_start, source_end),
        ).fetchall()
        parent_dest = PurePosixPath(destination_path).parent
        if parent_dest != PurePosixPath("."):
            self.ensure_folder_path_hierarchy(connection, parent_dest.as_posix())
        now = utc_now()
        for row in folder_rows:
            old_path = row["path"]
            new_path = destination_path + old_path[len(source_path) :]
            connection.execute(
                "UPDATE folders SET path = ?, name = ?, updated_at = ? WHERE folder_id = ?",
                (new_path, PurePosixPath(new_path).name, now, row["folder_id"]),
            )
            before = self._folder_event_state(connection, row, path=old_path)
            after = {
                **before,
                "path": new_path,
                "name": PurePosixPath(new_path).name,
            }
            connection.execute(
                """
                INSERT INTO metadata_events(
                    event_id, entity_type, entity_id, actor_id,
                    operation, before_json, after_json, created_at
                ) VALUES (?, 'folder', ?, ?, 'move', ?, ?, ?)
                """,
                (
                    str(uuid.uuid4()),
                    row["folder_id"],
                    actor_id,
                    json.dumps(before),
                    json.dumps(after),
                    now,
                ),
            )
        for row in document_rows:
            new_path = destination_path + row["path"][len(source_path) :]
            revision_id = str(uuid.uuid4())
            connection.execute(
                """
                INSERT INTO revisions(
                    revision_id, document_id, parent_revision_id, content,
                    content_hash, size_bytes, actor_id, operation, summary, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, 'move', ?, ?)
                """,
                (
                    revision_id,
                    row["document_id"],
                    row["current_revision_id"],
                    row["content"],
                    row["content_hash"],
                    row["size_bytes"],
                    actor_id,
                    f"Moved with folder {source_path} to {destination_path}",
                    now,
                ),
            )
            connection.execute(
                """
                UPDATE documents
                SET path = ?, current_revision_id = ?, updated_at = ?
                WHERE document_id = ?
                """,
                (new_path, revision_id, now, row["document_id"]),
            )
            SearchIndex.replace(connection, row["document_id"])
        self._move_reconciliation_state(
            connection, source_path=source_path, destination_path=destination_path
        )
        self.idempotency.record_mutation(
            connection,
            actor_id=actor_id,
            key=idempotency_key,
            operation="rename_folder",
            request_hash=fingerprint,
            resource_type="folder",
            resource_id=folder_id,
        )
        self.database.set_audit_target(resource_id=folder_id, path=destination_path)
        updated = connection.execute(
            "SELECT * FROM folders WHERE folder_id = ?", (folder_id,)
        ).fetchone()
        if updated is None:
            raise RuntimeError("Moved folder could not be reloaded")
        return self._folder_from_row(connection, updated)

    @classmethod
    def _move_reconciliation_state(
        cls, connection: sqlite3.Connection, *, source_path: str, destination_path: str
    ) -> None:
        """Carry open conflicts and ignored files along with the files they describe.

        The destination directory did not exist before this move, so anything still
        recorded under it describes files that are already gone.
        """
        source = cls._path_range(source_path)
        destination = cls._path_range(destination_path)
        connection.execute(
            """
            UPDATE reconciliation_conflicts SET status = 'resolved', resolved_at = ?
            WHERE status = 'open' AND (
                (conflict_type = 'unknown_file' AND path >= ? AND path < ?)
                OR (candidate_path >= ? AND candidate_path < ?)
            )
            """,
            (utc_now(), *destination, *destination),
        )
        for column in ("path", "candidate_path"):
            connection.execute(
                f"""
                UPDATE reconciliation_conflicts SET {column} = ? || substr({column}, ?)
                WHERE status = 'open' AND {column} >= ? AND {column} < ?
                """,
                (destination_path, len(source_path) + 1, *source),
            )
        connection.execute(
            "DELETE FROM ignored_workspace_files WHERE path >= ? AND path < ?", destination
        )
        connection.execute(
            """
            UPDATE ignored_workspace_files SET path = ? || substr(path, ?)
            WHERE path >= ? AND path < ?
            """,
            (destination_path, len(source_path) + 1, *source),
        )

    @staticmethod
    def _folder_event_state(
        connection: sqlite3.Connection, row: sqlite3.Row, *, path: str
    ) -> dict[str, object]:
        tags = connection.execute(
            "SELECT tag_id FROM folder_tags WHERE folder_id = ? ORDER BY tag_id",
            (row["folder_id"],),
        ).fetchall()
        return {
            "path": path,
            "name": PurePosixPath(path).name,
            "category": row["category"],
            "tag_ids": [tag["tag_id"] for tag in tags],
            "metadata_version": row["metadata_version"],
        }

    @staticmethod
    def _folder_from_row(connection: sqlite3.Connection, row: sqlite3.Row) -> Folder:
        tag_rows = connection.execute(
            """
            SELECT t.* FROM tags t
            JOIN folder_tags ft ON ft.tag_id = t.tag_id
            WHERE ft.folder_id = ?
            ORDER BY t.name COLLATE NOCASE
            """,
            (row["folder_id"],),
        ).fetchall()
        start, end = WorkspaceOrganizationService._path_range(row["path"])
        count = connection.execute(
            """
            SELECT count(*) FROM documents
            WHERE deleted = 0 AND path >= ? AND path < ?
            """,
            (start, end),
        ).fetchone()[0]
        tags = [Tag.model_validate(dict(tag_row)) for tag_row in tag_rows]
        return WorkspaceOrganizationService._folder(row, tags, count)

    @staticmethod
    def _folder(row: sqlite3.Row, tags: list[Tag], document_count: int) -> Folder:
        return Folder(
            folder_id=row["folder_id"],
            path=row["path"],
            name=row["name"],
            category=row["category"],
            metadata_version=row["metadata_version"],
            tags=tags,
            document_count=document_count,
            created_at=row["created_at"],
            updated_at=row["updated_at"],
        )

    def _write_folder_metadata(
        self,
        connection: sqlite3.Connection,
        *,
        row: sqlite3.Row,
        category: str | None,
        tag_ids: list[str],
        actor_id: str,
        operation: str,
    ) -> None:
        folder_id = row["folder_id"]
        current_tags = connection.execute(
            "SELECT tag_id FROM folder_tags WHERE folder_id = ? ORDER BY tag_id", (folder_id,)
        ).fetchall()
        before = {
            "path": row["path"],
            "category": row["category"],
            "tag_ids": [tag["tag_id"] for tag in current_tags],
            "metadata_version": row["metadata_version"],
        }
        now = utc_now()
        connection.execute(
            """
            UPDATE folders
            SET category = ?, metadata_version = metadata_version + 1, updated_at = ?
            WHERE folder_id = ?
            """,
            (category, now, folder_id),
        )
        connection.execute("DELETE FROM folder_tags WHERE folder_id = ?", (folder_id,))
        connection.executemany(
            "INSERT INTO folder_tags(folder_id, tag_id) VALUES (?, ?)",
            [(folder_id, tag_id) for tag_id in tag_ids],
        )
        after = {
            "path": row["path"],
            "category": category,
            "tag_ids": tag_ids,
            "metadata_version": row["metadata_version"] + 1,
        }
        connection.execute(
            """
            INSERT INTO metadata_events(
                event_id, entity_type, entity_id, actor_id,
                operation, before_json, after_json, created_at
            ) VALUES (?, 'folder', ?, ?, ?, ?, ?, ?)
            """,
            (
                str(uuid.uuid4()),
                folder_id,
                actor_id,
                operation,
                json.dumps(before),
                json.dumps(after),
                now,
            ),
        )

    def _sync_folder_manifests(self, path: str, *, include_descendants: bool = False) -> None:
        """Write the manifests of one folder, or its whole tree, from committed rows.

        Call this after the transaction exits and while still owning the path or the
        exclusive generation. A replayed request calls it again, which repairs a
        manifest whose first write failed.
        """
        condition = "path = ?"
        parameters: tuple[str, ...] = (path,)
        if include_descendants:
            condition = "path = ? OR (path >= ? AND path < ?)"
            parameters = (path, *self._path_range(path))
        with self.database.connection() as connection:
            rows = connection.execute(
                f"SELECT * FROM folders WHERE {condition} ORDER BY length(path)", parameters
            ).fetchall()
            tag_ids: defaultdict[str, list[str]] = defaultdict(list)
            for tag_row in connection.execute(
                f"""
                SELECT folder_id, tag_id FROM folder_tags WHERE folder_id IN (
                    SELECT folder_id FROM folders WHERE {condition}
                ) ORDER BY tag_id
                """,
                parameters,
            ).fetchall():
                tag_ids[tag_row["folder_id"]].append(tag_row["tag_id"])
        for row in rows:
            self._sync_folder_manifest(
                folder_id=row["folder_id"],
                path=row["path"],
                category=row["category"],
                tag_ids=tag_ids[row["folder_id"]],
                metadata_version=row["metadata_version"],
                updated_at=row["updated_at"],
            )

    def _sync_folder_manifest(
        self,
        *,
        folder_id: str,
        path: str,
        category: str | None,
        tag_ids: list[str],
        metadata_version: int,
        updated_at: str,
    ) -> None:
        if hasattr(self.workspace, "root"):
            folder_dir = self.workspace.root.resolve() / path
            try:
                folder_dir.mkdir(parents=True, exist_ok=True)
            except FileExistsError:
                if not folder_dir.is_dir():
                    raise
            destination = folder_dir / ".sangam-folder.json"
            content_bytes = (
                json.dumps(
                    {
                        "folder_id": folder_id,
                        "path": path,
                        "category": category,
                        "tag_ids": tag_ids,
                        "metadata_version": metadata_version,
                        "updated_at": updated_at,
                    },
                    indent=2,
                )
                + "\n"
            ).encode("utf-8")

            descriptor, temporary_name = tempfile.mkstemp(prefix=".sangam-folder-", dir=folder_dir)
            temporary = Path(temporary_name)
            try:
                try:
                    output = os.fdopen(descriptor, "wb")
                except Exception:
                    os.close(descriptor)
                    raise
                with output:
                    output.write(content_bytes)
                    output.flush()
                    os.fsync(output.fileno())
                if (
                    hashlib.sha256(temporary.read_bytes()).digest()
                    != hashlib.sha256(content_bytes).digest()
                ):
                    raise OSError("Folder manifest hash does not match expected metadata")
                os.replace(temporary, destination)
                try:
                    descriptor_dir = os.open(folder_dir, os.O_RDONLY)
                    try:
                        os.fsync(descriptor_dir)
                    finally:
                        os.close(descriptor_dir)
                except OSError:
                    pass
            finally:
                temporary.unlink(missing_ok=True)
