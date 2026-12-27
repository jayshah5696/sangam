from __future__ import annotations

import pytest
from conftest import headers, issue_agent_token
from fastapi.testclient import TestClient
from test_pdf_research import import_pdf, text_pdf

from sangam.errors import ValidationError


def create_document(client: TestClient, *, title: str, path: str, key: str) -> dict[str, object]:
    response = client.post(
        "/api/v1/documents",
        headers=headers(key),
        json={"title": title, "path": path, "content": f"# {title}"},
    )
    assert response.status_code == 201
    return response.json()


def move_operation(document: dict[str, object], destination: str) -> dict[str, object]:
    return {
        "kind": "move_document",
        "document_id": document["document_id"],
        "expected_revision_id": document["current_revision_id"],
        "expected_source_path": document["path"],
        "destination_path": destination,
    }


def test_bounded_organization_snapshot_includes_stable_state(client: TestClient) -> None:
    document = create_document(client, title="Plan", path="projects/plan.md", key="document")

    response = client.get("/api/v1/organization", params={"limit": 2})

    assert response.status_code == 200
    payload = response.json()
    assert payload["limit"] == 2
    matching = next(
        item for item in payload["items"] if item.get("document_id") == document["document_id"]
    )
    assert matching["current_revision_id"] == document["current_revision_id"]
    assert matching["metadata_version"] == document["metadata_version"]
    assert "content" not in matching


def test_trash_listing_shows_only_trashed_documents_the_reader_may_see(client: TestClient) -> None:
    kept = create_document(client, title="Kept", path="team/kept.md", key="kept")
    gone = create_document(client, title="Gone", path="team/gone.md", key="gone")
    hidden = create_document(client, title="Hidden", path="private/hidden.md", key="hidden")
    for document in (gone, hidden):
        response = client.request(
            "DELETE",
            f"/api/v1/documents/{document['document_id']}",
            headers=headers(f"trash-{document['title']}"),
            json={"expected_revision_id": document["current_revision_id"]},
        )
        assert response.status_code == 200, response.text
    services = client.app.state.services
    token = issue_agent_token(client, capabilities=("read",), path_prefix="team")
    reader = services.identity.authenticate(token, operation_id="trash-listing")

    def listed(*, trashed: bool) -> list[tuple[str, bool]]:
        page = services.workspace_access.inspect_workspace_organization(
            reader, item_type="document", path_prefix=None, offset=0, limit=50, trashed=trashed
        )
        return [(item.document_id, item.deleted) for item in page.items]

    assert listed(trashed=True) == [(gone["document_id"], True)]
    assert listed(trashed=False) == [(kept["document_id"], False)]
    with pytest.raises(ValidationError):
        services.workspace_access.inspect_workspace_organization(
            reader, item_type="folder", path_prefix=None, offset=0, limit=50, trashed=True
        )


def test_plan_moves_documents_and_duplicate_delivery_returns_original_result(
    client: TestClient,
) -> None:
    first = create_document(client, title="First", path="inbox/first.md", key="first")
    second = create_document(client, title="Second", path="inbox/second.md", key="second")
    created_folder = client.post(
        "/api/v1/folders", headers=headers("folder"), json={"path": "archive"}
    )
    assert created_folder.status_code == 201
    body = {
        "operations": [
            move_operation(first, "archive/first.md"),
            move_operation(second, "archive/second.md"),
        ]
    }

    applied = client.post("/api/v1/organization/plans", headers=headers("move-both"), json=body)
    replayed = client.post("/api/v1/organization/plans", headers=headers("move-both"), json=body)

    assert applied.status_code == 200
    assert applied.json()["status"] == "completed"
    assert applied.json()["completed"] == 2
    assert replayed.json() == applied.json()
    assert (
        client.get(f"/api/v1/documents/{first['document_id']}").json()["path"] == "archive/first.md"
    )
    assert (
        client.get(f"/api/v1/documents/{second['document_id']}").json()["path"]
        == "archive/second.md"
    )


def test_plan_materializes_an_unmaterialized_document(client: TestClient) -> None:
    draft_response = client.post(
        "/api/v1/documents",
        headers=headers("draft-document"),
        json={"title": "Sample 2", "content": "# Sample 2", "path": None},
    )
    assert draft_response.status_code == 201
    draft = draft_response.json()

    response = client.post(
        "/api/v1/organization/plans",
        headers=headers("materialize-draft-plan"),
        json={
            "operations": [
                {
                    "kind": "materialize_document",
                    "document_id": draft["document_id"],
                    "expected_revision_id": draft["current_revision_id"],
                    "destination_path": "projects/sample-2.md",
                }
            ]
        },
    )

    assert response.status_code == 200, response.text
    assert response.json()["status"] == "completed"
    current = client.get(f"/api/v1/documents/{draft['document_id']}").json()
    assert current["path"] == "projects/sample-2.md"


def test_plan_preflight_rejects_stale_revision_before_any_write(client: TestClient) -> None:
    first = create_document(client, title="First", path="inbox/first.md", key="stale-first")
    second = create_document(client, title="Second", path="inbox/second.md", key="stale-second")
    body = {
        "operations": [
            move_operation(first, "first.md"),
            {
                **move_operation(second, "second.md"),
                "expected_revision_id": "rev_stale",
            },
        ]
    }

    response = client.post("/api/v1/organization/plans", headers=headers("stale"), json=body)

    assert response.status_code == 409
    assert (
        client.get(f"/api/v1/documents/{first['document_id']}").json()["path"] == "inbox/first.md"
    )


def test_plan_refuses_unindexed_destination_without_partial_moves(
    client: TestClient, settings
) -> None:
    first = create_document(client, title="First", path="inbox/first.md", key="unsafe-first")
    second = create_document(client, title="Second", path="inbox/second.md", key="unsafe-second")
    target = settings.workspace_root / "occupied.md"
    target.write_bytes(b"external bytes\x00")

    response = client.post(
        "/api/v1/organization/plans",
        headers=headers("unsafe-plan"),
        json={
            "operations": [move_operation(first, "free.md"), move_operation(second, "occupied.md")]
        },
    )

    assert response.status_code == 409
    assert target.read_bytes() == b"external bytes\x00"
    for document in (first, second):
        assert (
            client.get(f"/api/v1/documents/{document['document_id']}").json()["path"]
            == document["path"]
        )
        assert (settings.workspace_root / str(document["path"])).exists()


@pytest.mark.parametrize(
    "kind", ["duplicate_document", "materialize_document", "restore_document", "create_folder"]
)
def test_plan_checks_each_foreign_destination_before_any_moves(
    client: TestClient, settings, kind: str
) -> None:
    first = create_document(client, title="First", path="first.md", key="plan-first")
    if kind == "materialize_document":
        source = client.post(
            "/api/v1/documents",
            json={"title": "Draft", "content": "draft", "path": None},
            headers=headers("plan-draft"),
        ).json()
    else:
        source = create_document(client, title="Second", path="second.md", key="plan-second")
    if kind == "restore_document":
        response = client.request(
            "DELETE",
            f"/api/v1/documents/{source['document_id']}",
            json={"expected_revision_id": source["current_revision_id"]},
            headers=headers("plan-trash"),
        )
        assert response.status_code == 200
        source = response.json()
        target = "second.md"
    else:
        target = "occupied" if kind == "create_folder" else "occupied.md"
    (settings.workspace_root / target).write_bytes(b"foreign")
    if kind == "create_folder":
        operation = {"kind": kind, "path": target, "category": None, "tag_ids": []}
    else:
        operation = {
            "kind": kind,
            "document_id": source["document_id"],
            "expected_revision_id": source["current_revision_id"],
        }
        if kind == "restore_document":
            operation["revision_id"] = source["current_revision_id"]
        else:
            operation["destination_path"] = target
    response = client.post(
        "/api/v1/organization/plans",
        headers=headers("plan-target"),
        json={"operations": [move_operation(first, "moved.md"), operation]},
    )
    assert response.status_code == 409, response.text
    assert (settings.workspace_root / target).read_bytes() == b"foreign"
    assert (settings.workspace_root / "first.md").read_text() == "# First"
    assert not (settings.workspace_root / "moved.md").exists()


def test_plan_refuses_foreign_folder_destination_before_any_moves(
    client: TestClient, settings
) -> None:
    document = create_document(client, title="First", path="first.md", key="folder-preflight-doc")
    folder = client.post(
        "/api/v1/folders", json={"path": "source"}, headers=headers("folder-preflight-source")
    ).json()
    target = settings.workspace_root / "occupied"
    target.write_bytes(b"foreign")
    response = client.post(
        "/api/v1/organization/plans",
        headers=headers("folder-preflight-plan"),
        json={
            "operations": [
                move_operation(document, "moved.md"),
                {
                    "kind": "move_folder",
                    "folder_id": folder["folder_id"],
                    "expected_source_path": "source",
                    "expected_descendant_documents": 0,
                    "destination_path": "occupied",
                },
            ]
        },
    )
    assert response.status_code == 409, response.text
    assert target.read_bytes() == b"foreign"
    assert (settings.workspace_root / "first.md").read_text() == "# First"
    assert (settings.workspace_root / "source").is_dir()


def test_plan_retry_recovers_commit_before_progress_record(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    document = create_document(
        client, title="Interrupted", path="inbox/interrupted.md", key="interrupted"
    )
    workspace = client.app.state.services.workspace_access
    original = workspace._execute_organization_operation
    interrupted = False

    def commit_then_interrupt(*args, **kwargs):
        nonlocal interrupted
        result = original(*args, **kwargs)
        if not interrupted:
            interrupted = True
            raise RuntimeError("response interrupted after domain commit")
        return result

    monkeypatch.setattr(workspace, "_execute_organization_operation", commit_then_interrupt)
    body = {"operations": [move_operation(document, "archive/interrupted.md")]}
    with pytest.raises(RuntimeError, match="response interrupted"):
        client.post(
            "/api/v1/organization/plans",
            headers=headers("interrupted-plan"),
            json=body,
        )

    monkeypatch.setattr(workspace, "_execute_organization_operation", original)
    recovered = client.post(
        "/api/v1/organization/plans",
        headers=headers("interrupted-plan"),
        json=body,
    )

    assert recovered.status_code == 200
    assert recovered.json()["status"] == "completed"
    assert recovered.json()["completed"] == 1
    current = client.get(f"/api/v1/documents/{document['document_id']}").json()
    assert current["path"] == "archive/interrupted.md"


def test_plan_authorizes_source_and_destination_for_scoped_agent(client: TestClient) -> None:
    document = create_document(client, title="Scoped", path="allowed/scoped.md", key="scoped")
    token = issue_agent_token(
        client,
        actor_id="agent:organizer",
        capabilities=("read", "move"),
        path_prefix="allowed",
    )
    response = client.post(
        "/api/v1/organization/plans",
        headers={"Authorization": f"Bearer {token}", "Idempotency-Key": "cross-scope"},
        json={"operations": [move_operation(document, "private/scoped.md")]},
    )

    assert response.status_code == 403
    assert (
        client.get(f"/api/v1/documents/{document['document_id']}").json()["path"]
        == "allowed/scoped.md"
    )


def test_plan_schema_rejects_unknown_operations_and_extra_fields(client: TestClient) -> None:
    unknown = client.post(
        "/api/v1/organization/plans",
        headers=headers("unknown"),
        json={"operations": [{"kind": "shell", "command": "rm -rf workspace"}]},
    )
    extra = client.post(
        "/api/v1/organization/plans",
        headers=headers("extra"),
        json={
            "operations": [
                {
                    "kind": "create_folder",
                    "path": "safe",
                    "category": None,
                    "tag_ids": [],
                    "publish": True,
                }
            ]
        },
    )

    assert unknown.status_code == 422
    assert extra.status_code == 422


def test_plan_applies_exact_tags_and_trashes_documents_with_preconditions(
    client: TestClient,
) -> None:
    first = create_document(client, title="First", path="inbox/first.md", key="tag-first")
    second = create_document(client, title="Second", path="inbox/second.md", key="tag-second")
    tag_response = client.post(
        "/api/v1/tags",
        headers=headers("tag-create"),
        json={"name": "Reviewed", "color": "#2457d6"},
    )
    assert tag_response.status_code == 201
    tag_id = tag_response.json()["tag_id"]
    tag_plan = {
        "operations": [
            {
                "kind": "update_document_metadata",
                "document_id": document["document_id"],
                "expected_metadata_version": document["metadata_version"],
                "expected_category": document["category"],
                "expected_tag_ids": [],
                "category": document["category"],
                "tag_ids": [tag_id],
            }
            for document in (first, second)
        ]
    }

    tagged = client.post("/api/v1/organization/plans", headers=headers("tag-both"), json=tag_plan)
    trashed = client.post(
        "/api/v1/organization/plans",
        headers=headers("trash-both"),
        json={
            "operations": [
                {
                    "kind": "trash_document",
                    "document_id": document["document_id"],
                    "expected_revision_id": document["current_revision_id"],
                    "expected_source_path": document["path"],
                }
                for document in (first, second)
            ]
        },
    )

    assert tagged.status_code == 200
    assert tagged.json()["completed"] == 2
    assert trashed.status_code == 200
    assert trashed.json()["completed"] == 2
    deleted_ids = {
        document["document_id"]
        for document in client.get("/api/v1/documents", params={"include_deleted": True}).json()
        if document["deleted"]
    }
    assert deleted_ids.issuperset({first["document_id"], second["document_id"]})


def test_mixed_content_organization_plan_with_pdf(client: TestClient, settings) -> None:
    md_doc = create_document(client, title="Markdown Note", path="incoming/note.md", key="plan-md")
    html_resp = client.post(
        "/api/v1/documents",
        headers=headers("plan-html"),
        json={
            "title": "HTML Page",
            "path": "incoming/page.html",
            "content": "<p>hello</p>",
            "content_type": "text/html",
        },
    )
    assert html_resp.status_code == 201
    html_doc = html_resp.json()

    pdf_source = text_pdf("Mixed plan test")
    pdf_resp = import_pdf(
        client, content=pdf_source, key="plan-pdf", path="incoming/research.pdf", title="PDF Report"
    )
    assert pdf_resp.status_code == 201
    pdf_doc = pdf_resp.json()

    tag_resp = client.post(
        "/api/v1/tags", headers=headers("tag-mixed"), json={"name": "Organized", "color": "#123456"}
    )
    assert tag_resp.status_code == 201
    tag_id = tag_resp.json()["tag_id"]

    plan = {
        "operations": [
            move_operation(md_doc, "organized/note.md"),
            move_operation(html_doc, "organized/page.html"),
            move_operation(pdf_doc, "organized/research.pdf"),
            {
                "kind": "update_document_metadata",
                "document_id": pdf_doc["document_id"],
                "expected_metadata_version": pdf_doc["metadata_version"],
                "expected_category": None,
                "expected_tag_ids": [],
                "category": "Reports",
                "tag_ids": [tag_id],
            },
        ]
    }
    applied = client.post("/api/v1/organization/plans", headers=headers("mixed-plan"), json=plan)
    assert applied.status_code == 200, applied.text
    assert applied.json()["status"] == "completed"
    assert applied.json()["completed"] == 4

    assert (
        client.get(f"/api/v1/documents/{md_doc['document_id']}").json()["path"]
        == "organized/note.md"
    )
    assert (
        client.get(f"/api/v1/documents/{html_doc['document_id']}").json()["path"]
        == "organized/page.html"
    )
    pdf_current = client.get(f"/api/v1/documents/{pdf_doc['document_id']}").json()
    assert pdf_current["path"] == "organized/research.pdf"
    assert pdf_current["category"] == "Reports"
    assert [t["tag_id"] for t in pdf_current["tags"]] == [tag_id]
    assert (settings.workspace_root / "organized/research.pdf").read_bytes() == pdf_source

    trash_plan = {
        "operations": [
            {
                "kind": "trash_document",
                "document_id": doc["document_id"],
                "expected_revision_id": client.get(
                    f"/api/v1/documents/{doc['document_id']}"
                ).json()["current_revision_id"],
                "expected_source_path": expected_path,
            }
            for doc, expected_path in [
                (md_doc, "organized/note.md"),
                (html_doc, "organized/page.html"),
                (pdf_doc, "organized/research.pdf"),
            ]
        ]
    }
    trashed = client.post(
        "/api/v1/organization/plans", headers=headers("trash-all"), json=trash_plan
    )
    assert trashed.status_code == 200, trashed.text
    assert trashed.json()["completed"] == 3

    assert not (settings.workspace_root / "organized/research.pdf").exists()
    assert (settings.workspace_root / ".sangam-trash" / f"{pdf_doc['document_id']}.pdf").exists()
