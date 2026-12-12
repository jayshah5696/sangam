"""Scoped publication operations and recoverable MCP write receipts."""

import sqlite3
from collections.abc import Callable
from functools import partial

from pydantic import JsonValue

from sangam.application import ApplicationServices
from sangam.capabilities import Capability
from sangam.errors import SangamError
from sangam.idempotency import IdempotencyStore, request_hash
from sangam.mcp_errors import McpMutationError
from sangam.mcp_models import (
    CreatePublication,
    GetPublication,
    PublicationOperation,
    PublicationState,
    UpdatePublication,
)
from sangam.mcp_state import McpState
from sangam.schemas import Publication
from sangam.security import Principal


class PublicationOperations:
    def __init__(self, services: ApplicationServices, state: McpState):
        self.services, self.state = services, state

    def invoke(
        self, principal: Principal, query: PublicationOperation, execution_key: str | None = None
    ) -> JsonValue:
        principal = self.services.identity.reauthorize(principal)
        access = self.services.workspace_access
        if isinstance(query, GetPublication):
            publication = access.document_publication(principal, query.document_id)
            if execution_key is not None:
                self.state.dependency(
                    principal, execution_key, query.document_id, Capability.PUBLISH
                )
            return (
                PublicationState.model_validate(publication).model_dump(mode="json")
                if publication
                else None
            )

        document_id = (
            query.document_id
            if isinstance(query, CreatePublication)
            else self.services.publications.get_publication(query.publication_id).document_id
        )
        document = self.services.documents.get_document(document_id)
        self.services.authorization.require(principal, Capability.PUBLISH, document.path)
        if execution_key is not None:
            self.state.dependency(principal, execution_key, document_id, Capability.PUBLISH)
            self.state.before_write(
                principal,
                execution_key,
                query.operation_key,
                document_id,
                resource_type="publication",
            )

        mutate: Callable[[], Publication]
        if isinstance(query, CreatePublication):
            kind = "publish"
            mutate = partial(
                access.create_publication,
                principal,
                document_id=query.document_id,
                revision_id=query.revision_id,
                slug=query.slug,
                access_policy=query.access_policy,
                idempotency_key=query.operation_key,
            )
        elif isinstance(query, UpdatePublication):
            kind = "publication_update"
            mutate = partial(
                access.update_publication,
                principal,
                publication_id=query.publication_id,
                expected_version=query.expected_version,
                revision_id=query.revision_id,
                slug=query.slug,
                access_policy=query.access_policy,
                idempotency_key=query.operation_key,
            )
        else:
            kind = "unpublish"
            mutate = partial(
                access.unpublish,
                principal,
                publication_id=query.publication_id,
                expected_version=query.expected_version,
                idempotency_key=query.operation_key,
            )
        digest = request_hash(query.model_dump(exclude={"operation_key"}))

        def committed_id(connection: sqlite3.Connection) -> str | None:
            record = IdempotencyStore.lookup(
                connection, actor_id=principal.actor_id, key=query.operation_key
            )
            if (
                record
                and record.completed
                and record.operation == kind
                and record.request_hash == digest
            ):
                return record.resource_id
            return None

        if execution_key is None:
            try:
                publication = mutate()
            except SangamError as error:
                with self.state.database.connection() as connection:
                    committed = committed_id(connection)
                raise McpMutationError(
                    error, query.operation_key, "committed" if committed else "rejected"
                ) from error
            return PublicationState.model_validate(publication).model_dump(mode="json")

        def record_commit(connection: sqlite3.Connection) -> None:
            if resource_id := committed_id(connection):
                connection.execute(
                    "UPDATE mcp_execution_writes SET outcome='committed', resource_id=? "
                    "WHERE actor_id=? AND execution_key=? AND operation_key=?",
                    (resource_id, principal.actor_id, execution_key, query.operation_key),
                )

        try:
            with self.state.database.commit_hook(record_commit):
                publication = mutate()
            with self.state.database.transaction() as connection:
                record_commit(connection)
        except SangamError:
            self.state.reject_write(principal, execution_key, query.operation_key)
            raise
        return PublicationState.model_validate(publication).model_dump(mode="json")
