from __future__ import annotations

import pytest
from conftest import headers
from fastapi.testclient import TestClient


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
