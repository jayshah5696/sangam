from __future__ import annotations

import errno
import os

import pytest
from conftest import headers
from fastapi.testclient import TestClient


def create(client: TestClient, path: str | None = "source.md") -> dict:
    response = client.post(
        "/api/v1/documents",
        json={"title": "Source", "content": "database content", "path": path},
        headers=headers("source"),
    )
    assert response.status_code == 201, response.text
    return response.json()


@pytest.mark.parametrize("operation", ["create", "move", "duplicate", "materialize", "restore"])
def test_foreign_file_refuses_new_document_path(
    client: TestClient, settings, operation: str
) -> None:
    source = None
    if operation != "create":
        source = create(client, None if operation == "materialize" else "source.md")
    if operation == "restore":
        deleted = client.request(
            "DELETE",
            f"/api/v1/documents/{source['document_id']}",
            json={"expected_revision_id": source["current_revision_id"]},
            headers=headers("delete"),
        )
        assert deleted.status_code == 200
        source = deleted.json()
    target = settings.workspace_root / ("source.md" if operation == "restore" else "target.md")
    target.write_bytes(b"external bytes\x00")
    if operation == "create":
        response = client.post(
            "/api/v1/documents",
            json={"title": "Other", "content": "database content", "path": "target.md"},
            headers=headers("create-target"),
        )
    else:
        document_url = f"/api/v1/documents/{source['document_id']}"
        body = {"expected_revision_id": source["current_revision_id"]}
        if operation == "restore":
            body["revision_id"] = source["current_revision_id"]
        else:
            body["path"] = "target.md"
        response = client.post(
            f"{document_url}/{operation}", json=body, headers=headers(f"{operation}-target")
        )
    assert response.status_code == 409, response.text
    assert target.read_bytes() == b"external bytes\x00"
    if source is not None and operation != "restore":
        current = client.get(f"/api/v1/documents/{source['document_id']}").json()
        assert current["current_revision_id"] == source["current_revision_id"]
        assert current["path"] == source["path"]
        if operation != "materialize":
            assert (settings.workspace_root / "source.md").read_text() == "database content"


def test_create_and_move_when_hard_links_are_not_supported(
    client: TestClient, settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    def unsupported(*_args, **_kwargs) -> None:
        raise OSError(errno.EPERM, "hard links unsupported")

    monkeypatch.setattr(os, "link", unsupported)
    source = create(client)
    response = client.post(
        f"/api/v1/documents/{source['document_id']}/move",
        json={"expected_revision_id": source["current_revision_id"], "path": "moved.md"},
        headers=headers("unsupported-link-move"),
    )
    assert response.status_code == 200, response.text
    assert (settings.workspace_root / "moved.md").read_bytes() == b"database content"
    assert not (settings.workspace_root / "source.md").exists()


def test_create_adopts_an_identical_existing_file(client: TestClient, settings) -> None:
    target = settings.workspace_root / "source.md"
    target.write_bytes(b"database content")
    inode = target.stat().st_ino
    created = create(client)
    assert created["materialization_state"] == "clean"
    assert target.read_bytes() == b"database content"
    assert target.stat().st_ino == inode


def test_folder_move_refuses_foreign_file(client: TestClient, settings) -> None:
    folder = client.post(
        "/api/v1/folders", json={"path": "folder"}, headers=headers("folder")
    ).json()
    source = create(client, "folder/source.md")
    target = settings.workspace_root / "occupied"
    target.write_bytes(b"outside")
    response = client.post(
        f"/api/v1/folders/{folder['folder_id']}/move",
        json={"path": "occupied"},
        headers=headers("move-folder"),
    )
    assert response.status_code in (409, 422), response.text
    assert target.read_bytes() == b"outside"
    assert (settings.workspace_root / "folder/source.md").read_text() == "database content"
    assert client.get(f"/api/v1/documents/{source['document_id']}").json()["path"] == (
        "folder/source.md"
    )


@pytest.mark.parametrize("same_bytes", [False, True])
def test_late_file_and_recovery_replay(
    client: TestClient, settings, monkeypatch: pytest.MonkeyPatch, same_bytes: bool
) -> None:
    service = client.app.state.services.documents
    original_write = service.workspace.write_atomic_bytes
    target = settings.workspace_root / "late.md"
    foreign_bytes = b"database content" if same_bytes else b"external bytes"

    def arrive(path: str, content: bytes, *, overwrite: bool = False) -> str:
        target.write_bytes(foreign_bytes)
        return original_write(path, content, overwrite=overwrite)

    monkeypatch.setattr(service.workspace, "write_atomic_bytes", arrive)
    response = client.post(
        "/api/v1/documents",
        json={"title": "Late", "content": "database content", "path": "late.md"},
        headers=headers("late"),
    )
    assert target.read_bytes() == foreign_bytes
    if same_bytes:
        assert response.status_code == 201, response.text
        assert response.json()["materialization_state"] == "clean"
        return
    assert response.status_code == 503, response.text
    document_id = response.json()["error"]["details"]["document_id"]
    pending = service.get_document(document_id)
    assert pending.materialization_state == "pending"
    assert pending.file_hash is None
    monkeypatch.setattr(service.workspace, "write_atomic_bytes", original_write)
    retry = client.post(
        "/api/v1/documents",
        json={"title": "Late", "content": "database content", "path": "late.md"},
        headers=headers("late"),
    )
    assert retry.status_code == 503, retry.text
    assert target.read_bytes() == foreign_bytes
    report = client.post("/api/v1/reconciliation/scan")
    assert report.status_code == 200, report.text
    conflict = next(c for c in report.json()["conflicts"] if c["document_id"] == document_id)
    assert conflict["conflict_type"] == "unexpected_hash"
    assert target.read_bytes() == foreign_bytes
    resolved = client.post(f"/api/v1/reconciliation/{conflict['conflict_id']}/restore-database")
    assert resolved.status_code == 200, resolved.text
    assert target.read_bytes() == b"database content"


def test_edit_owned_file_and_case_only_move(client: TestClient, settings) -> None:
    source = create(client, "Name.md")
    case_insensitive = (settings.workspace_root / "name.md").exists()
    changed = client.patch(
        f"/api/v1/documents/{source['document_id']}",
        json={"expected_revision_id": source["current_revision_id"], "content": "edited"},
        headers=headers("edit"),
    )
    assert changed.status_code == 200, changed.text
    moved = client.post(
        f"/api/v1/documents/{source['document_id']}/move",
        json={"expected_revision_id": changed.json()["current_revision_id"], "path": "name.md"},
        headers=headers("case-move"),
    )
    assert moved.status_code == 200, moved.text
    assert (settings.workspace_root / "name.md").read_text() == "edited"
    names = {path.name for path in settings.workspace_root.iterdir()}
    if case_insensitive:
        assert len({"name.md", "Name.md"} & names) == 1
    else:
        assert "name.md" in names
        assert "Name.md" not in names


def test_case_only_move_of_hard_linked_target(client: TestClient, settings) -> None:
    source = create(client, "Name.md")
    original = settings.workspace_root / "Name.md"
    destination = settings.workspace_root / "name.md"
    if destination.exists():
        pytest.skip("Filesystem ignores case")
    os.link(original, destination)
    moved = client.post(
        f"/api/v1/documents/{source['document_id']}/move",
        json={"expected_revision_id": source["current_revision_id"], "path": "name.md"},
        headers=headers("case-link"),
    )
    assert moved.status_code == 200, moved.text
    assert destination.read_text() == "database content"
    assert not original.exists()
