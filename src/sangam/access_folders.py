from __future__ import annotations

from sangam.access_base import (
    AccessBoundary,
    reads,
    writes,
)
from sangam.authorization import add_document_path_filter
from sangam.capabilities import Capability
from sangam.errors import (
    ConflictError,
)
from sangam.schemas import (
    Folder,
    Tag,
)
from sangam.security import Principal, path_matches


class FolderAccess(AccessBoundary):
    """Folder and tag operations of the workspace boundary."""

    def list_tags(self, principal: Principal) -> list[Tag]:
        def operation() -> list[Tag]:
            self._require_global_read(principal)
            return self.organization.list_tags()

        return self.audited(principal, reads("list_tags", "tag"), operation)

    def list_folders(self, principal: Principal) -> list[Folder]:
        return self.audited(
            principal, reads("list_folders", "folder"), lambda: self._visible_folders(principal)
        )

    def _visible_folders(self, principal: Principal) -> list[Folder]:
        allowed = self.policy.allowed_prefixes(principal, Capability.READ)
        if allowed == ():
            return []
        folders = self.organization.list_folders()
        if allowed is None:
            return folders
        visible: list[Folder] = []
        with self.documents.database.connection() as connection:
            for folder in folders:
                if any(path_matches(prefix, folder.path) for prefix in allowed):
                    visible.append(folder)
                elif any(path_matches(folder.path, prefix) for prefix in allowed):
                    clauses = ["d.deleted = 0"]
                    parameters: list[object] = []
                    add_document_path_filter(
                        clauses,
                        parameters,
                        tuple(prefix for prefix in allowed if path_matches(folder.path, prefix)),
                    )
                    count = connection.execute(
                        "SELECT COUNT(*) FROM documents d WHERE " + " AND ".join(clauses),
                        parameters,
                    ).fetchone()[0]
                    visible.append(
                        folder.model_copy(
                            update={
                                "category": None,
                                "tags": [],
                                "metadata_version": 0,
                                "document_count": count,
                                "created_at": "",
                                "updated_at": "",
                            }
                        )
                    )
        return visible

    def create_tag(
        self, principal: Principal, *, name: str, color: str, idempotency_key: str
    ) -> Tag:
        def operation() -> Tag:
            self.policy.require_administrator(principal)
            return self.organization.create_tag(
                name=name,
                color=color,
                actor_id=principal.actor_id,
                idempotency_key=idempotency_key,
            )

        return self.audited(principal, writes("create", "tag"), operation)

    def create_folder(
        self,
        principal: Principal,
        *,
        path: str,
        category: str | None,
        tag_ids: list[str],
        idempotency_key: str,
    ) -> Folder:
        def operation() -> Folder:
            normalized_path = self.organization.normalize_folder_path(path)
            self.policy.require(principal, Capability.CREATE, normalized_path)
            return self.organization.create_folder(
                path=normalized_path,
                category=category,
                tag_ids=tag_ids,
                actor_id=principal.actor_id,
                idempotency_key=idempotency_key,
            )

        details: dict[str, object] = {
            "action_type": "create",
            "target_file": path,
            "tag_ids": tag_ids,
        }
        if category:
            details["category"] = category
        return self.audited(
            principal, writes("create", "folder"), operation, path=path, details=details
        )

    def _require_folder(self, folder_id: str) -> None:
        """Report a missing folder as a conflict, because the caller's plan is stale."""
        if all(item.folder_id != folder_id for item in self.organization.list_folders()):
            raise ConflictError(f"Folder no longer exists: {folder_id}")

    def update_folder_metadata(
        self,
        principal: Principal,
        *,
        folder_id: str,
        expected_metadata_version: int,
        category: str | None,
        tag_ids: list[str],
        idempotency_key: str,
    ) -> Folder:
        """Change a folder's category and tags, authorized for the path it has right now."""

        def authorize(folder_path: str) -> None:
            details["target_file"] = folder_path
            self.policy.require(principal, Capability.TAG, folder_path)

        def operation() -> Folder:
            self._require_folder(folder_id)
            return self.organization.update_folder_metadata(
                folder_id=folder_id,
                expected_metadata_version=expected_metadata_version,
                category=category,
                tag_ids=tag_ids,
                actor_id=principal.actor_id,
                idempotency_key=idempotency_key,
                authorize=authorize,
            )

        details: dict[str, object] = {
            "action_type": "tag",
            "expected_metadata_version": expected_metadata_version,
            "tag_ids": tag_ids,
        }
        if category:
            details["category"] = category
        return self.audited(
            principal,
            writes("tag", "folder"),
            operation,
            resource_id=folder_id,
            details=details,
        )

    def move_folder(
        self,
        principal: Principal,
        *,
        folder_id: str,
        path: str,
        idempotency_key: str,
    ) -> Folder:
        """Move a folder, authorized for its destination and the path it has right now."""

        def operation() -> Folder:
            self._require_folder(folder_id)
            destination = self.organization.normalize_folder_path(path)
            self.policy.require(principal, Capability.MOVE, destination)
            return self.organization.rename_folder(
                folder_id=folder_id,
                destination_path=destination,
                actor_id=principal.actor_id,
                idempotency_key=idempotency_key,
                authorize=lambda source: self.policy.require(principal, Capability.MOVE, source),
            )

        details: dict[str, object] = {
            "action_type": "move",
            "target_file": path,
        }
        return self.audited(
            principal,
            writes("move", "folder"),
            operation,
            resource_id=folder_id,
            path=path,
            details=details,
        )
