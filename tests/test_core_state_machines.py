"""Failure modes of document, publication, folder, plan, comment, audit, and lock states."""

from __future__ import annotations

import errno
import json
import os
import sqlite3
import threading
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any

import pytest
from conftest import headers, issue_agent_token
from fastapi.testclient import TestClient
from test_app_invocations import create_manifest_document, manifest_content, publish_app
from test_pdf_research import import_pdf, text_pdf

from sangam import access as workspace_access
from sangam.access_base import writes
from sangam.config import Settings
from sangam.errors import AuthorizationError, ConflictError, NotFoundError, ValidationError
from sangam.mutations import MutationCoordinator
from sangam.schemas import ApplyOrganizationPlan, UpdateDocument
from sangam.security import Principal
from sangam.storage_ownership import StorageOwnership

ACTOR = "human:jay"
Json = dict[str, Any]


def principal(**overrides: Any) -> Principal:
    values = {
        "actor_id": ACTOR,
        "display_name": "Jay",
        "identity_kind": "human",
        "operation_id": "op-core-state",
        "administrator": True,
    }
    return Principal(**{**values, **overrides})


def create(client: TestClient, path: str | None, content: str = "text", key: str = "") -> Json:
    content_type = "text/html" if path and path.endswith(".html") else "text/markdown"
    response = client.post(
        "/api/v1/documents",
        headers=headers(key or f"create-{path}"),
        json={
            "title": "State",
            "content": content,
            "path": path,
            "content_type": content_type,
        },
    )
    assert response.status_code == 201, response.text
    return response.json()


def change(client: TestClient, document: Json, action: str, key: str = "", **body: Any) -> Any:
    return client.post(
        f"/api/v1/documents/{document['document_id']}/{action}",
        headers=headers(key or f"{action}-{document['document_id']}"),
        json={"expected_revision_id": document["current_revision_id"], **body},
    )


def trash(client: TestClient, document: Json, key: str = "") -> Any:
    return client.request(
        "DELETE",
        f"/api/v1/documents/{document['document_id']}",
        headers=headers(key or f"trash-{document['document_id']}"),
        json={"expected_revision_id": document["current_revision_id"]},
    )


def restore(client: TestClient, trashed: Json) -> Json:
    response = change(client, trashed, "restore", revision_id=trashed["current_revision_id"])
    assert response.status_code == 200, response.text
    return response.json()


def scan(client: TestClient) -> list[Json]:
    response = client.post("/api/v1/reconciliation/scan")
    assert response.status_code == 200, response.text
    return response.json()["conflicts"]


def open_conflicts(client: TestClient) -> list[Json]:
    return client.get("/api/v1/reconciliation").json()["conflicts"]


def read(client: TestClient, document: Json) -> Json:
    return client.get(f"/api/v1/documents/{document['document_id']}").json()


def publish(client: TestClient, document: Json, slug: str, policy: str = "public") -> Json:
    response = client.post(
        "/api/v1/publications",
        headers=headers(f"publish-{slug}"),
        json={"document_id": document["document_id"], "slug": slug, "access_policy": policy},
    )
    assert response.status_code == 201, response.text
    return response.json()


def unpublish(client: TestClient, publication: Json, version: int, key: str) -> Any:
    return client.delete(
        f"/api/v1/publications/{publication['publication_id']}",
        headers=headers(key),
        params={"expected_version": version},
    )


def open_link(client: TestClient, slug: str, token: str) -> int:
    response = client.get(
        f"/api/v1/publications/{slug}/content",
        headers={"Authorization": f"Sangam-Publication {token}"},
    )
    return response.status_code


def ledger(client: TestClient, action: str) -> list[Json]:
    services = client.app.state.services
    with services.documents.database.connection() as connection:
        rows = connection.execute(
            "SELECT outcome, resource_id, detail_json FROM operation_events "
            "WHERE action = ? ORDER BY created_at, rowid",
            (action,),
        ).fetchall()
    return [
        {
            "outcome": row["outcome"],
            "resource_id": row["resource_id"],
            "details": json.loads(row["detail_json"] or "{}"),
        }
        for row in rows
    ]


def fail_unlink(monkeypatch: pytest.MonkeyPatch, refused: Callable[[Path], bool]) -> None:
    original = Path.unlink

    def unlink(self: Path, missing_ok: bool = False) -> None:
        if refused(self):
            raise PermissionError(errno.EACCES, "simulated unlink refusal", str(self))
        original(self, missing_ok=missing_ok)

    monkeypatch.setattr(Path, "unlink", unlink)


class TestDocumentLifecycle:
    def test_materializing_twice_is_refused_but_its_retry_replays(self, client: TestClient) -> None:
        draft = create(client, None, key="draft")
        first = change(client, draft, "materialize", key="place", path="a.md")
        replayed = change(client, draft, "materialize", key="place", path="a.md")
        second = change(client, first.json(), "materialize", key="place-again", path="b.md")

        assert first.status_code == replayed.status_code == 200
        assert replayed.json()["current_revision_id"] == first.json()["current_revision_id"]
        assert second.status_code == 409
        assert "already materialized" in second.json()["error"]["message"]
        assert read(client, draft)["path"] == "a.md"

    def test_text_self_move_adds_no_revision(self, client: TestClient) -> None:
        document = create(client, "same.md")

        response = change(client, document, "move", path="same.md")

        assert response.status_code == 422
        assert read(client, document)["current_revision_id"] == document["current_revision_id"]

    def test_draft_cannot_move(self, client: TestClient) -> None:
        response = change(client, create(client, None, key="draft"), "move", path="a.md")

        assert response.status_code == 422

    def test_trash_retry_replays_and_a_new_trash_is_missing(self, client: TestClient) -> None:
        document = create(client, "gone.md")
        first = trash(client, document, key="trash")

        assert first.status_code == 200
        assert trash(client, document, key="trash").json() == first.json()
        assert trash(client, first.json(), key="trash-again").status_code == 404

    def test_trust_cannot_change_in_trash(self, client: TestClient) -> None:
        document = create(client, "page.html", "<p>page</p>")
        services = client.app.state.services
        trash(client, document)

        with pytest.raises(NotFoundError):
            services.documents.update_trust(
                document_id=document["document_id"],
                expected_trust_version=document["trust_version"],
                trust_level="trusted_interactive",
                actor_id=ACTOR,
                idempotency_key="trust-trashed",
            )

        stored = services.documents.get_document(document["document_id"], include_deleted=True)
        assert stored.trust_level == "untrusted"

    @pytest.mark.parametrize("operation", ["create", "move", "materialize"])
    def test_a_path_held_by_trash_is_named(self, client: TestClient, operation: str) -> None:
        trash(client, create(client, "held.md"))

        if operation == "create":
            response = client.post(
                "/api/v1/documents",
                headers=headers("claim"),
                json={"title": "New", "content": "new", "path": "held.md"},
            )
        else:
            source = create(client, "other.md" if operation == "move" else None, key="source")
            response = change(client, source, operation, path="held.md")

        assert response.status_code == 422
        assert "Trash still holds that path: held.md" in response.json()["error"]["message"]

    def test_pdf_move_onto_a_trashed_path_is_a_conflict(self, client: TestClient) -> None:
        trash(client, import_pdf(client, content=text_pdf(), key="one", path="one.pdf").json())
        second = import_pdf(client, content=text_pdf("Second"), key="two", path="two.pdf").json()

        response = change(client, second, "move", path="one.pdf")

        assert response.status_code == 409
        assert "Trash" in response.json()["error"]["message"]

    def test_document_cannot_take_a_folder_path(self, client: TestClient) -> None:
        folder = client.post("/api/v1/folders", headers=headers("dir"), json={"path": "notes.md"})

        response = client.post(
            "/api/v1/documents",
            headers=headers("doc"),
            json={"title": "Notes", "content": "x", "path": "notes.md"},
        )

        assert folder.status_code == 201
        assert response.status_code == 422
        assert "folder" in response.json()["error"]["message"]

    @pytest.mark.parametrize("operation", ["move", "delete", "restore"])
    def test_pdf_file_step_that_cannot_remove_the_original_leaves_one_copy(
        self,
        client: TestClient,
        settings: Settings,
        monkeypatch: pytest.MonkeyPatch,
        operation: str,
    ) -> None:
        document = import_pdf(client, content=text_pdf(), key="pdf", path="paper.pdf").json()
        filesystem = client.app.state.services.documents.workspace
        live = settings.workspace_root / "paper.pdf"
        if operation == "restore":
            document = trash(client, document).json()
        original = live
        if operation == "restore":
            original = next((settings.workspace_root / ".sangam-trash").rglob("*.pdf"))
        fail_unlink(monkeypatch, lambda path: path.name == original.name and path == original)

        call = {
            "move": lambda: change(client, document, "move", path="moved.pdf"),
            "delete": lambda: trash(client, document),
            "restore": lambda: restore(client, document),
        }[operation]
        with pytest.raises(PermissionError):
            call()

        assert original.is_file()
        assert live.is_file() is (operation != "restore")
        assert filesystem.has_trashed_document(document["document_id"]) is (operation == "restore")
        assert not (settings.workspace_root / "moved.pdf").exists()


class TestReconciliation:
    @pytest.mark.parametrize("save_first", [True, False])
    def test_scan_beside_a_save_does_not_mark_the_saved_document(
        self, client: TestClient, monkeypatch: pytest.MonkeyPatch, save_first: bool
    ) -> None:
        document = create(client, "live.md", "before")
        filesystem = client.app.state.services.documents.workspace
        original = filesystem.scan_documents

        def save() -> None:
            saved = client.patch(
                f"/api/v1/documents/{document['document_id']}",
                headers=headers("save-during-scan"),
                json={
                    "content": "after",
                    "expected_revision_id": document["current_revision_id"],
                },
            )
            assert saved.status_code == 200

        def scan_beside_save() -> dict[str, str]:
            if save_first:
                save()
                return original()
            observed = original()
            save()
            return observed

        monkeypatch.setattr(filesystem, "scan_documents", scan_beside_save)

        assert scan(client) == []
        assert read(client, document)["materialization_state"] == "clean"

    def test_scan_waits_for_a_running_mutation(self, client: TestClient) -> None:
        create(client, "live.md")
        services = client.app.state.services
        finished = threading.Event()

        def run_scan() -> None:
            services.reconciliation.scan()
            finished.set()

        with services.documents.mutations.mutation():
            worker = threading.Thread(target=run_scan)
            worker.start()
            assert not finished.wait(0.3)
        worker.join(timeout=10)
        assert finished.is_set()

    def test_scan_clears_a_conflict_state_that_nothing_explains(self, client: TestClient) -> None:
        document = create(client, "stuck.md")
        with client.app.state.services.documents.database.transaction() as connection:
            connection.execute("UPDATE documents SET materialization_state = 'conflict'")

        assert scan(client) == []
        assert read(client, document)["materialization_state"] == "clean"

    def test_scan_survives_a_file_that_vanishes_before_it_is_hashed(
        self, client: TestClient, settings: Settings, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        create(client, "kept.md")
        vanishing = settings.workspace_root / "vanishing.md"
        vanishing.write_text("brief", encoding="utf-8")
        original = Path.open

        def open_after_removal(self: Path, *arguments: Any, **options: Any) -> Any:
            if self.name == "vanishing.md":
                self.unlink(missing_ok=True)
            return original(self, *arguments, **options)

        monkeypatch.setattr(Path, "open", open_after_removal)

        assert scan(client) == []

    def test_accepting_content_that_already_matches_settles_the_document(
        self, client: TestClient, settings: Settings
    ) -> None:
        document = create(client, "match.md", "stored")
        file = settings.workspace_root / "match.md"
        file.write_text("edited", encoding="utf-8")
        (conflict,) = scan(client)
        file.write_text("stored", encoding="utf-8")

        response = client.post(f"/api/v1/reconciliation/{conflict['conflict_id']}/accept-disk")

        assert response.status_code == 200
        assert response.json()["materialization_state"] == "clean"
        assert response.json()["current_revision_id"] == document["current_revision_id"]
        assert open_conflicts(client) == []

    def test_accept_refuses_bytes_the_user_did_not_review(
        self, client: TestClient, settings: Settings
    ) -> None:
        document = create(client, "review.md", "stored")
        file = settings.workspace_root / "review.md"
        file.write_text("reviewed", encoding="utf-8")
        (conflict,) = scan(client)
        file.write_text("changed after review", encoding="utf-8")

        response = client.post(f"/api/v1/reconciliation/{conflict['conflict_id']}/accept-disk")

        assert response.status_code == 409
        assert read(client, document)["content"] == "stored"
        assert file.read_text(encoding="utf-8") == "changed after review"
        assert len(open_conflicts(client)) == 1

    def test_accept_keeps_windows_line_endings(
        self, client: TestClient, settings: Settings
    ) -> None:
        document = create(client, "crlf.md", "stored")
        file = settings.workspace_root / "crlf.md"
        file.write_bytes(b"one\r\ntwo\r\n")
        (conflict,) = scan(client)

        response = client.post(f"/api/v1/reconciliation/{conflict['conflict_id']}/accept-disk")

        assert response.status_code == 200
        assert read(client, document)["content"] == "one\r\ntwo\r\n"
        assert file.read_bytes() == b"one\r\ntwo\r\n"
        assert scan(client) == []

    def test_accept_refuses_a_file_that_is_not_text(
        self, client: TestClient, settings: Settings
    ) -> None:
        create(client, "binary.md", "stored")
        (settings.workspace_root / "binary.md").write_bytes(b"\xff\xfe\x00")
        (conflict,) = scan(client)

        response = client.post(f"/api/v1/reconciliation/{conflict['conflict_id']}/accept-disk")

        assert response.status_code == 422

    def test_recognize_move_refuses_a_changed_file(
        self, client: TestClient, settings: Settings
    ) -> None:
        document = create(client, "old.md", "stored")
        moved = settings.workspace_root / "new.md"
        (settings.workspace_root / "old.md").rename(moved)
        (conflict,) = scan(client)
        moved.write_text("someone else's text", encoding="utf-8")

        response = client.post(f"/api/v1/reconciliation/{conflict['conflict_id']}/recognize-move")

        assert response.status_code == 409
        assert moved.read_text(encoding="utf-8") == "someone else's text"
        assert read(client, document)["path"] == "old.md"

    @pytest.mark.parametrize("operation", ["save", "trash", "move"])
    def test_a_document_change_closes_the_conflict_it_makes_obsolete(
        self, client: TestClient, settings: Settings, operation: str
    ) -> None:
        document = create(client, "conflicted.md", "stored")
        (settings.workspace_root / "conflicted.md").write_text("edited", encoding="utf-8")
        assert len(scan(client)) == 1

        if operation == "save":
            response = client.patch(
                f"/api/v1/documents/{document['document_id']}",
                headers=headers("save"),
                json={
                    "content": "chosen",
                    "expected_revision_id": document["current_revision_id"],
                },
            )
        elif operation == "trash":
            response = trash(client, document)
        else:
            response = change(client, document, "move", path="elsewhere.md")

        assert response.status_code == 200, response.text
        assert open_conflicts(client) == []

    def test_moving_a_pdf_whose_bytes_changed_keeps_its_conflict(
        self, client: TestClient, settings: Settings
    ) -> None:
        document = import_pdf(client, content=text_pdf(), key="pdf", path="paper.pdf").json()
        (settings.workspace_root / "paper.pdf").write_bytes(b"%PDF-1.4 replaced")
        assert len(scan(client)) == 1

        moved = change(client, document, "move", path="moved.pdf")

        assert moved.status_code == 200, moved.text
        assert moved.json()["materialization_state"] == "conflict"
        (conflict,) = open_conflicts(client)
        assert conflict["path"] == "moved.pdf"


class TestPublications:
    def test_trashed_document_hides_its_publication_everywhere(self, client: TestClient) -> None:
        document = create(client, "public.md")
        publication = publish(client, document, "hidden")
        trash(client, document)
        service = client.app.state.services.publications

        assert client.get("/api/v1/publications").json() == []
        assert service.get_document_publication(document["document_id"]) is None
        assert client.get("/api/v1/publications/hidden/content").status_code == 404
        exposure = service.reader_exposure()
        assert document["document_id"] in exposure.documents
        assert exposure.files == frozenset()
        for action in (
            lambda: service.unpublish(
                publication_id=publication["publication_id"],
                expected_version=publication["version"],
                actor_id=ACTOR,
                idempotency_key="unpublish-trashed",
            ),
            lambda: service.expose_revision(
                publication_id=publication["publication_id"],
                revision_id=document["current_revision_id"],
                actor_id=ACTOR,
                idempotency_key="expose-trashed",
                require_read=lambda _path: None,
            ),
            lambda: service.create(
                document_id=document["document_id"],
                slug="again",
                access_policy="public",
                actor_id=ACTOR,
                idempotency_key="create-trashed",
                require_read=lambda _path: None,
            ),
        ):
            with pytest.raises(NotFoundError):
                action()

    def test_restore_does_not_revive_an_unlisted_link(self, client: TestClient) -> None:
        document = create(client, "secret.md")
        publication = publish(client, document, "secret", "unlisted")
        opened = open_link(client, "secret", publication["token"])

        restore(client, trash(client, document).json())

        assert opened == 200
        assert open_link(client, "secret", publication["token"]) == 404
        rotated = client.post(
            f"/api/v1/publications/{publication['publication_id']}/rotate-token",
            headers=headers("rotate-after-restore"),
        )
        assert rotated.status_code == 200, rotated.text
        assert open_link(client, "secret", rotated.json()["token"]) == 200

    def test_rotation_checks_the_publication_inside_its_transaction(
        self, client: TestClient, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        publication = publish(client, create(client, "race.md"), "race", "unlisted")
        service = client.app.state.services.publications
        original = service._idempotent_resource
        identity = {"publication_id": publication["publication_id"]}

        def withdraw_first(connection: sqlite3.Connection, **arguments: Any) -> Any:
            connection.execute("UPDATE publications SET active = 0")
            return original(connection, **arguments)

        monkeypatch.setattr(service, "_idempotent_resource", withdraw_first)

        with pytest.raises(ValidationError):
            service.rotate_token(**identity, actor_id=ACTOR, idempotency_key="rotate")

    def test_unpublishing_twice_changes_nothing(self, client: TestClient) -> None:
        publication = publish(client, create(client, "once.md"), "once")
        first = unpublish(client, publication, publication["version"], "first")
        second = unpublish(client, publication, first.json()["version"], "second")

        assert second.status_code == 200
        assert second.json() == first.json()

    def test_an_inactive_publication_cannot_expose_a_revision(self, client: TestClient) -> None:
        document = create(client, "inactive.md")
        publication = publish(client, document, "inactive")
        unpublish(client, publication, publication["version"], "withdraw")

        response = client.post(
            f"/api/v1/publications/{publication['publication_id']}/revisions",
            headers=headers("expose"),
            json={"revision_id": document["current_revision_id"]},
        )

        assert response.status_code == 422

    def test_update_checks_the_app_manifest_it_keeps(self, client: TestClient) -> None:
        manifest = create_manifest_document(client, content=manifest_content())
        status, publication = publish_app(client, manifest=manifest)
        assert status == 201, publication
        trash(client, manifest)

        with pytest.raises(ValidationError, match="manifest must be an active"):
            client.app.state.services.publications.update(
                publication_id=publication["publication_id"],
                expected_version=publication["version"],
                slug=publication["slug"],
                access_policy=publication["access_policy"],
                actor_id=ACTOR,
                idempotency_key="keep-manifest",
                require_read=lambda _path: None,
            )

    def test_evidence_does_not_link_to_a_trashed_source(self, client: TestClient) -> None:
        source = create(client, "source.md")
        publish(client, source, "source")
        trash(client, source)
        article = create(client, "article.md")

        response = client.post(
            "/api/v1/publications",
            headers=headers("publish-article"),
            json={
                "document_id": article["document_id"],
                "slug": "article",
                "access_policy": "public",
                "evidence": [
                    {
                        "id": "ev_1",
                        "claim": "Claim",
                        "selected_text": "text",
                        "note": "",
                        "source_title": "Source",
                        "source_document_id": source["document_id"],
                        "pinned_revision_id": source["current_revision_id"],
                    }
                ],
            },
        )

        assert response.status_code == 201, response.text
        (evidence,) = response.json()["evidence"]
        assert evidence["source_is_public"] is False
        assert evidence["source_slug"] is None

    def test_publishing_is_authorized_for_the_path_held_under_the_lock(
        self, client: TestClient, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        document = create(client, "team/plan.md")
        services = client.app.state.services
        access = services.workspace_access
        original = services.documents.mutations.document
        authorized: list[str | None] = []
        moved = False

        def move_before_lock(document_id: str) -> Any:
            nonlocal moved
            if not moved:
                moved = True
                response = change(client, document, "move", path="private/plan.md")
                assert response.status_code == 200, response.text
            return original(document_id)

        original_require = access.policy.require

        def record(who: Principal, capability: Any, path: str | None) -> None:
            if capability.value == "publish":
                authorized.append(path)
            original_require(who, capability, path)

        monkeypatch.setattr(services.documents.mutations, "document", move_before_lock)
        monkeypatch.setattr(access.policy, "require", record)
        access.create_publication(
            principal(),
            document_id=document["document_id"],
            slug="plan",
            access_policy="public",
            idempotency_key="publish-moved",
        )

        assert authorized == ["private/plan.md"]


class TestFoldersAndPlans:
    @pytest.mark.parametrize("path", ["taken.md", "taken.md/child"])
    def test_folder_cannot_take_a_document_path(self, client: TestClient, path: str) -> None:
        create(client, "taken.md")

        response = client.post("/api/v1/folders", headers=headers("dir"), json={"path": path})

        assert response.status_code == 409
        assert "taken.md" not in [f["path"] for f in client.get("/api/v1/folders").json()]

    def test_failed_folder_move_leaves_the_original_manifest(
        self, client: TestClient, settings: Settings, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        folder = client.post("/api/v1/folders", headers=headers("dir"), json={"path": "src"}).json()
        manifest = settings.workspace_root / "src" / ".sangam-folder.json"
        before = json.loads(manifest.read_text(encoding="utf-8"))
        organization = client.app.state.services.organization

        def refuse(*_arguments: Any, **_options: Any) -> None:
            raise sqlite3.OperationalError("simulated failure before commit")

        monkeypatch.setattr(organization.idempotency, "record_mutation", refuse)
        with pytest.raises(sqlite3.OperationalError):
            client.post(
                f"/api/v1/folders/{folder['folder_id']}/move",
                headers=headers("move"),
                json={"path": "dst"},
            )

        assert json.loads(manifest.read_text(encoding="utf-8")) == before
        assert not (settings.workspace_root / "dst").exists()

    def test_folder_retry_repairs_a_manifest_that_was_not_written(
        self, client: TestClient, settings: Settings
    ) -> None:
        request = {"path": "repair", "category": "Research"}
        client.post("/api/v1/folders", headers=headers("dir"), json=request)
        manifest = settings.workspace_root / "repair" / ".sangam-folder.json"
        manifest.unlink()

        response = client.post("/api/v1/folders", headers=headers("dir"), json=request)

        assert response.status_code == 201
        assert json.loads(manifest.read_text(encoding="utf-8"))["category"] == "Research"

    def test_retry_of_an_unmoved_folder_never_moves_it_later(self, client: TestClient) -> None:
        folder = client.post("/api/v1/folders", headers=headers("dir"), json={"path": "one"}).json()

        def move(path: str, key: str) -> Any:
            return client.post(
                f"/api/v1/folders/{folder['folder_id']}/move",
                headers=headers(key),
                json={"path": path},
            )

        assert move("one", "stay").status_code == 200
        assert move("two", "go").status_code == 200
        assert move("one", "stay").json()["path"] == "two"

    @pytest.mark.parametrize("change_kind", ["organize", "move"])
    def test_folder_changes_are_authorized_for_the_path_that_cannot_move(
        self, client: TestClient, monkeypatch: pytest.MonkeyPatch, change_kind: str
    ) -> None:
        folder = client.post("/api/v1/folders", headers=headers("dir"), json={"path": "team"})
        folder_id = folder.json()["folder_id"]
        token = issue_agent_token(client, capabilities=("tag", "move"), path_prefix="team")
        services = client.app.state.services
        access = services.workspace_access
        agent = services.identity.authenticate(token, operation_id="folder-race")
        barrier = "mutation" if change_kind == "organize" else "exclusive"
        original = getattr(services.organization.mutations, barrier)
        moved = False

        def move_before_barrier() -> Any:
            nonlocal moved
            if not moved:
                moved = True
                access.move_folder(
                    principal(), folder_id=folder_id, path="private", idempotency_key="rename"
                )
            return original()

        monkeypatch.setattr(services.organization.mutations, barrier, move_before_barrier)
        with pytest.raises(AuthorizationError):
            if change_kind == "organize":
                access.update_folder_metadata(
                    agent,
                    folder_id=folder_id,
                    expected_metadata_version=1,
                    category="Taken",
                    tag_ids=[],
                    idempotency_key="race",
                )
            else:
                access.move_folder(
                    agent, folder_id=folder_id, path="team/taken", idempotency_key="race"
                )

        assert moved
        (current,) = client.get("/api/v1/folders").json()
        assert (current["path"], current["category"]) == ("private", None)

    def test_folder_move_carries_conflicts_and_ignored_files(
        self, client: TestClient, settings: Settings
    ) -> None:
        document = create(client, "src/doc.md", "stored")
        root = settings.workspace_root
        (root / "src" / "ignored.md").write_text("leave me", encoding="utf-8")
        (unknown,) = scan(client)
        client.post(f"/api/v1/reconciliation/{unknown['conflict_id']}/ignore")
        (root / "src" / "doc.md").write_text("edited", encoding="utf-8")
        (conflict,) = scan(client)
        folder = next(f for f in client.get("/api/v1/folders").json() if f["path"] == "src")

        moved = client.post(
            f"/api/v1/folders/{folder['folder_id']}/move",
            headers=headers("move"),
            json={"path": "dst"},
        )

        assert moved.status_code == 200, moved.text
        (carried,) = open_conflicts(client)
        assert (carried["conflict_id"], carried["path"]) == (conflict["conflict_id"], "dst/doc.md")
        accepted = client.post(f"/api/v1/reconciliation/{conflict['conflict_id']}/accept-disk")
        assert accepted.status_code == 200, accepted.text
        assert read(client, document)["content"] == "edited"
        assert scan(client) == []

    def test_concurrent_plan_retries_run_each_operation_once(
        self, client: TestClient, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        access = client.app.state.services.workspace_access
        original = access._execute_organization_operation
        entered = threading.Event()
        release = threading.Event()
        runs: list[str] = []

        def slow(*arguments: Any, **options: Any) -> Any:
            runs.append(options["idempotency_key"])
            entered.set()
            assert release.wait(10)
            return original(*arguments, **options)

        monkeypatch.setattr(access, "_execute_organization_operation", slow)
        plan = ApplyOrganizationPlan.model_validate(
            {"operations": [{"kind": "create_folder", "path": "planned"}]}
        )

        def apply() -> Any:
            return access.apply_workspace_organization_plan(
                principal(), plan=plan, idempotency_key="plan"
            )

        with ThreadPoolExecutor(max_workers=2) as executor:
            first = executor.submit(apply)
            assert entered.wait(10)
            second = executor.submit(apply)
            with pytest.raises(TimeoutError):
                second.result(timeout=0.3)
            release.set()
            assert first.result(10) == second.result(10)
        assert runs == ["plan:0"]

    def test_unexpected_plan_error_is_not_left_running_and_resumes(
        self, client: TestClient, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        services = client.app.state.services
        access = services.workspace_access
        original = access._execute_organization_operation

        def crash_on_second(*arguments: Any, **options: Any) -> Any:
            if options["idempotency_key"].endswith(":1"):
                raise RuntimeError("simulated crash")
            return original(*arguments, **options)

        body = {
            "operations": [
                {"kind": "create_folder", "path": "first"},
                {"kind": "create_folder", "path": "second"},
            ]
        }
        url = "/api/v1/organization/plans"
        monkeypatch.setattr(access, "_execute_organization_operation", crash_on_second)
        with pytest.raises(RuntimeError, match="simulated crash"):
            client.post(url, headers=headers("plan"), json=body)
        with services.documents.database.connection() as connection:
            row = connection.execute(
                "SELECT status, next_operation FROM organization_plan_executions"
            ).fetchone()
        assert (row["status"], row["next_operation"]) == ("partial", 1)

        monkeypatch.setattr(access, "_execute_organization_operation", original)
        resumed = client.post(url, headers=headers("plan"), json=body)

        assert resumed.status_code == 200, resumed.text
        assert (resumed.json()["status"], resumed.json()["completed"]) == ("completed", 2)

    def test_plan_preflight_sees_a_path_held_by_trash(self, client: TestClient) -> None:
        trash(client, create(client, "held.md"))
        source = create(client, "source.md")

        response = client.post(
            "/api/v1/organization/plans",
            headers=headers("plan"),
            json={
                "operations": [
                    {"kind": "create_folder", "path": "must-not-exist"},
                    {
                        "kind": "move_document",
                        "document_id": source["document_id"],
                        "expected_revision_id": source["current_revision_id"],
                        "expected_source_path": "source.md",
                        "destination_path": "held.md",
                    },
                ]
            },
        )

        assert response.status_code == 409
        assert client.get("/api/v1/folders").json() == []


class TestComments:
    @staticmethod
    def comment(client: TestClient, document: Json, key: str = "comment") -> Any:
        return client.post(
            f"/api/v1/documents/{document['document_id']}/comments",
            headers=headers(key),
            json={
                "revision_id": document["current_revision_id"],
                "exact": "text",
                "start": 0,
                "end": 4,
                "body": "A note",
            },
        )

    def test_comments_need_a_live_text_document(self, client: TestClient) -> None:
        document = create(client, "noted.md")
        created = self.comment(client, document)
        pdf = import_pdf(client, content=text_pdf(), key="pdf").json()
        trash(client, document)
        comments = client.app.state.services.workspace_access.comments

        assert created.status_code == 201
        assert self.comment(client, pdf, "pdf-comment").status_code == 422
        assert self.comment(client, document, "late").status_code == 404
        with pytest.raises(NotFoundError):
            comments.resolve_comment(
                comment_id=created.json()["comment_id"],
                resolved=True,
                expected_version=1,
                actor_id=ACTOR,
            )

    def test_resolving_a_resolved_comment_keeps_its_first_resolution(
        self, client: TestClient
    ) -> None:
        document = create(client, "noted.md")
        comment = self.comment(client, document).json()
        url = f"/api/v1/documents/{document['document_id']}/comments/{comment['comment_id']}"

        first = client.post(f"{url}/resolve", json={"resolved": True, "expected_version": 1})
        second = client.post(f"{url}/resolve", json={"resolved": True, "expected_version": 2})

        assert first.status_code == second.status_code == 200
        assert second.json() == first.json()


class TestAuditBoundary:
    def test_a_rolled_back_commit_does_not_lose_the_accepted_row(
        self, client: TestClient, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        services = client.app.state.services
        database = services.documents.database
        connect = database.connect
        failures = [sqlite3.OperationalError("simulated commit failure")]

        class FailsOnce:
            def __init__(self, target: sqlite3.Connection) -> None:
                self._target = target

            def commit(self) -> None:
                if failures:
                    raise failures.pop()
                self._target.commit()

            def __getattr__(self, name: str) -> Any:
                return getattr(self._target, name)

        def write() -> None:
            with database.transaction() as connection:
                connection.execute("UPDATE actors SET display_name = display_name")
                database.set_audit_target(resource_id="probe")

        def retried_write() -> str:
            with pytest.raises(sqlite3.OperationalError):
                write()
            write()
            return "done"

        monkeypatch.setattr(database, "connect", lambda: FailsOnce(connect()))
        result = services.workspace_access.audited(
            principal(), writes("probe", "document"), retried_write
        )

        assert result == "done"
        assert [(row["outcome"], row["resource_id"]) for row in ledger(client, "probe")] == [
            ("accepted", "probe")
        ]

    def test_a_swallowed_rollback_is_recorded_once(self, client: TestClient) -> None:
        services = client.app.state.services
        database = services.documents.database

        def abandoned() -> str:
            with pytest.raises(LookupError), database.transaction():
                raise LookupError("abandoned")
            return "nothing changed"

        services.workspace_access.audited(principal(), writes("probe", "document"), abandoned)

        assert [row["outcome"] for row in ledger(client, "probe")] == ["accepted"]

    def test_provenance_keeps_details_filled_in_during_the_operation(
        self, client: TestClient
    ) -> None:
        document = create(client, "via.md", "before")

        client.app.state.services.workspace_access.write_document(
            principal(via="chat"),
            document_id=document["document_id"],
            action="update",
            body=UpdateDocument(
                content="after", expected_revision_id=document["current_revision_id"]
            ),
            idempotency_key="update-via",
        )

        (row,) = ledger(client, "update")
        assert row["details"]["via"] == "chat"
        assert row["details"]["target_file"] == "via.md"
        assert "+after" in row["details"]["diff"]

    def test_each_retried_write_starts_from_the_request_details(
        self, client: TestClient, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        document = create(client, "large.md", "line\n" * 2000)
        access = client.app.state.services.workspace_access
        original = access.audited
        starts: list[set[str]] = []

        def record(*arguments: Any, **options: Any) -> Any:
            starts.append(set(options["details"]))
            return original(*arguments, **options)

        monkeypatch.setattr(access, "audited", record)
        response = client.patch(
            f"/api/v1/documents/{document['document_id']}",
            headers=headers("shrink"),
            json={"content": "x", "expected_revision_id": document["current_revision_id"]},
        )

        assert response.status_code == 200, response.text
        assert len(starts) == 2
        assert starts[0] == starts[1]
        assert "diff" not in starts[1]

    @pytest.mark.parametrize("concurrent_edit", [False, True])
    def test_a_retried_write_recomputes_its_diff_only_for_a_new_revision(
        self, client: TestClient, monkeypatch: pytest.MonkeyPatch, concurrent_edit: bool
    ) -> None:
        document = create(client, "retried.md", "line\n" * 2000)
        access = client.app.state.services.workspace_access
        original_audited = access.audited
        original_diff = workspace_access.compute_document_diff
        attempts = 0
        diffed: list[tuple[str, str]] = []

        def record_diff(old: str, new: str, fromfile: str, tofile: str) -> Any:
            diffed.append((old, fromfile))
            return original_diff(old, new, fromfile, tofile)

        def record_attempt(*arguments: Any, **options: Any) -> Any:
            nonlocal attempts
            attempts += 1
            if attempts == 2 and concurrent_edit:
                access.documents.update_document(
                    document_id=document["document_id"],
                    expected_revision_id=document["current_revision_id"],
                    content="other\n",
                    title=None,
                    summary=None,
                    actor_id=ACTOR,
                    idempotency_key="concurrent",
                )
            return original_audited(*arguments, **options)

        monkeypatch.setattr(workspace_access, "compute_document_diff", record_diff)
        monkeypatch.setattr(access, "audited", record_attempt)
        response = client.patch(
            f"/api/v1/documents/{document['document_id']}",
            headers=headers("retried"),
            json={"content": "x", "expected_revision_id": document["current_revision_id"]},
        )

        assert attempts == 2
        first = ("line\n" * 2000, document["current_revision_id"])
        assert diffed[0] == first
        if concurrent_edit:
            assert response.status_code == 409, response.text
            assert [old for old, _ in diffed] == [first[0], "other\n"]
            assert diffed[1][1] != first[1]
        else:
            assert response.status_code == 200, response.text
            assert diffed == [first]

    def test_a_change_to_a_missing_document_is_a_recorded_failure(self, client: TestClient) -> None:
        with pytest.raises(NotFoundError):
            client.app.state.services.workspace_access.create_publication(
                principal(),
                document_id="missing",
                slug="missing",
                access_policy="public",
                idempotency_key="publish-missing",
            )

        assert [row["outcome"] for row in ledger(client, "publish")] == ["failed"]


class TestLocks:
    @pytest.mark.parametrize("outer", ["mutation", "exclusive"])
    def test_nesting_that_would_wait_on_its_own_thread_raises(self, outer: str) -> None:
        mutations = MutationCoordinator()
        roles = {"mutation": mutations.mutation, "exclusive": mutations.exclusive}

        def nest() -> None:
            inner = ["exclusive"] if outer == "mutation" else ["exclusive", "mutation"]
            with roles[outer]():
                for name in inner:
                    with pytest.raises(RuntimeError), roles[name]():
                        pass

        worker = ThreadPoolExecutor(max_workers=1)
        worker.submit(nest).result(timeout=5)
        worker.submit(lambda: mutations.exclusive().__enter__()).result(timeout=5)
        worker.shutdown()

    def test_an_abandoned_exclusive_wait_releases_waiting_mutations(
        self, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        mutations = MutationCoordinator()
        condition = mutations._condition
        original = condition.wait
        abandon = threading.Event()
        waiting = threading.Event()
        exclusive_tid: list[int] = []

        def wait(timeout: float | None = None) -> bool:
            if threading.get_ident() in exclusive_tid:
                waiting.set()
                while not abandon.is_set():
                    original(0.01)
                raise KeyboardInterrupt
            return original(timeout)

        monkeypatch.setattr(condition, "wait", wait)

        def exclusive() -> None:
            exclusive_tid.append(threading.get_ident())
            with pytest.raises(KeyboardInterrupt), mutations.exclusive():
                pass

        def mutate() -> str:
            with mutations.mutation():
                return "ran"

        with ThreadPoolExecutor(max_workers=2) as executor, mutations.mutation():
            blocked = executor.submit(exclusive)
            assert waiting.wait(5)
            late = executor.submit(mutate)
            with pytest.raises(TimeoutError):
                late.result(timeout=0.2)
            abandon.set()
            blocked.result(timeout=5)
            assert late.result(timeout=5) == "ran"

    def test_retained_ownership_ignores_close(
        self, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        monkeypatch.setattr("sangam.storage_ownership._process_lifetime_ownerships", [])
        ownership = StorageOwnership((tmp_path / "root",))
        ownership.retain_until_process_exit()
        ownership.retain_until_process_exit()

        ownership.close()

        assert ownership._descriptors
        for descriptor in ownership._descriptors:
            os.fstat(descriptor)
            os.close(descriptor)

    def test_one_failed_close_does_not_keep_the_other_locks(self, tmp_path: Path) -> None:
        ownership = StorageOwnership((tmp_path / "one", tmp_path / "two"))
        os.close(ownership._descriptors[-1])

        ownership.close()

        StorageOwnership((tmp_path / "one", tmp_path / "two")).close()


def test_conflict_error_names_the_revision_a_stale_materialize_lost_to(client: TestClient) -> None:
    draft = create(client, None, key="draft")
    change(client, draft, "materialize", key="first", path="a.md")

    with pytest.raises(ConflictError) as refused:
        client.app.state.services.documents.materialize_document(
            document_id=draft["document_id"],
            expected_revision_id=draft["current_revision_id"],
            path="b.md",
            summary=None,
            actor_id=ACTOR,
            idempotency_key="second",
        )

    assert refused.value.details["current_path"] == "a.md"
