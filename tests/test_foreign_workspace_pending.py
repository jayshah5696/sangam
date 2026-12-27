from __future__ import annotations

import pytest
from conftest import headers
from fastapi.testclient import TestClient


@pytest.mark.parametrize("action", ["trash", "move"])
def test_cleanup_of_pending_document_preserves_foreign_file(
    client: TestClient, settings, monkeypatch: pytest.MonkeyPatch, action: str
) -> None:
    service = client.app.state.services.documents
    workspace = service.workspace
    original_write = workspace.write_atomic_bytes
    target = settings.workspace_root / "pending.md"

    def arrive(path: str, content: bytes, *, overwrite: bool = False) -> str:
        target.write_bytes(b"foreign bytes")
        return original_write(path, content, overwrite=overwrite)

    monkeypatch.setattr(workspace, "write_atomic_bytes", arrive)
    created = client.post(
        "/api/v1/documents",
        json={"title": "Pending", "content": "original", "path": "pending.md"},
        headers=headers("pending-create"),
    )
    assert created.status_code == 503
    document_id = created.json()["error"]["details"]["document_id"]
    pending = service.get_document(document_id)
    assert pending.file_hash is None
    monkeypatch.setattr(workspace, "write_atomic_bytes", original_write)
    body = {"expected_revision_id": pending.current_revision_id}

    def submit():
        if action == "move":
            body["path"] = "moved.md"
            return client.post(
                f"/api/v1/documents/{document_id}/move", json=body, headers=headers("action")
            )
        return client.request(
            "DELETE", f"/api/v1/documents/{document_id}", json=body, headers=headers("action")
        )

    response = submit()
    assert response.status_code == 200, response.text
    assert target.read_bytes() == b"foreign bytes"
    replay = submit()
    assert replay.status_code == 200, replay.text
    assert target.read_bytes() == b"foreign bytes"
    if action == "move":
        assert (settings.workspace_root / "moved.md").read_bytes() == b"original"


@pytest.mark.parametrize("action", ["trash", "move"])
def test_cleanup_removes_matching_pending_file_after_interrupted_write(
    client: TestClient, settings, monkeypatch: pytest.MonkeyPatch, action: str
) -> None:
    service = client.app.state.services.documents
    original_write = service.workspace.write_atomic_bytes

    def write_then_fail(path: str, content: bytes, *, overwrite: bool = False) -> str:
        original_write(path, content, overwrite=overwrite)
        raise OSError("interrupted after write")

    monkeypatch.setattr(service.workspace, "write_atomic_bytes", write_then_fail)
    created = client.post(
        "/api/v1/documents",
        json={"title": "Pending", "content": "original", "path": "pending.md"},
        headers=headers("crash-create"),
    )
    assert created.status_code == 503
    document_id = created.json()["error"]["details"]["document_id"]
    pending = service.get_document(document_id)
    assert pending.file_hash is None
    target = settings.workspace_root / "pending.md"
    assert target.read_bytes() == b"original"
    monkeypatch.setattr(service.workspace, "write_atomic_bytes", original_write)
    body = {"expected_revision_id": pending.current_revision_id}
    if action == "move":
        body["path"] = "moved.md"
        response = client.post(
            f"/api/v1/documents/{document_id}/move", json=body, headers=headers("crash-move")
        )
        assert (settings.workspace_root / "moved.md").read_bytes() == b"original"
    else:
        response = client.request(
            "DELETE", f"/api/v1/documents/{document_id}", json=body, headers=headers("crash-trash")
        )
    assert response.status_code == 200, response.text
    assert not target.exists()


@pytest.mark.parametrize("replacement", [b"original", b"foreign bytes"])
def test_trash_retry_after_interrupted_cleanup_checks_previous_content(
    client: TestClient, settings, monkeypatch: pytest.MonkeyPatch, replacement: bytes
) -> None:
    created = client.post(
        "/api/v1/documents",
        json={"title": "Owned", "content": "original", "path": "owned.md"},
        headers=headers("owned-create"),
    ).json()
    workspace = client.app.state.services.documents.workspace
    original_delete = workspace.delete_document

    def fail_delete(_path: str) -> None:
        raise OSError("interrupted cleanup")

    monkeypatch.setattr(workspace, "delete_document", fail_delete)
    url = f"/api/v1/documents/{created['document_id']}"
    body = {"expected_revision_id": created["current_revision_id"]}
    with pytest.raises(OSError, match="interrupted cleanup"):
        client.request("DELETE", url, json=body, headers=headers("owned-trash"))
    target = settings.workspace_root / "owned.md"
    target.write_bytes(replacement)
    monkeypatch.setattr(workspace, "delete_document", original_delete)
    retried = client.request("DELETE", url, json=body, headers=headers("owned-trash"))
    assert retried.status_code == 200, retried.text
    if replacement == b"original":
        assert not target.exists()
    else:
        assert target.read_bytes() == replacement


def test_pending_edit_cannot_overwrite_foreign_file_and_can_accept_disk(
    client: TestClient, settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    workspace = client.app.state.services.documents.workspace
    original_write = workspace.write_atomic_bytes
    target = settings.workspace_root / "pending.md"

    def arrive(path: str, content: bytes, *, overwrite: bool = False) -> str:
        target.write_bytes(b"foreign")
        return original_write(path, content, overwrite=overwrite)

    monkeypatch.setattr(workspace, "write_atomic_bytes", arrive)
    created = client.post(
        "/api/v1/documents",
        json={"title": "Pending", "content": "first", "path": "pending.md"},
        headers=headers("pending-create"),
    )
    assert created.status_code == 503
    document_id = created.json()["error"]["details"]["document_id"]
    service = client.app.state.services.documents
    pending = service.get_document(document_id)
    assert pending.file_hash is None
    monkeypatch.setattr(workspace, "write_atomic_bytes", original_write)
    edited = client.patch(
        f"/api/v1/documents/{document_id}",
        json={"expected_revision_id": pending.current_revision_id, "content": "second"},
        headers=headers("pending-edit"),
    )
    assert edited.status_code == 503, edited.text
    pending = service.get_document(document_id)
    assert pending.file_hash is None
    assert pending.content == "second"
    assert target.read_bytes() == b"foreign"
    scan = client.post("/api/v1/reconciliation/scan")
    assert scan.status_code == 200, scan.text
    conflict = next(c for c in scan.json()["conflicts"] if c["document_id"] == document_id)
    assert conflict["conflict_type"] == "unexpected_hash"
    accepted = client.post(f"/api/v1/reconciliation/{conflict['conflict_id']}/accept-disk")
    assert accepted.status_code == 200, accepted.text
    assert accepted.json()["content"] == "foreign"
    assert accepted.json()["materialization_state"] == "clean"
    assert target.read_bytes() == b"foreign"
