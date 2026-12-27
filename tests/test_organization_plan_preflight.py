from __future__ import annotations

from collections.abc import Callable

import pytest
from conftest import headers, issue_agent_token
from fastapi.testclient import TestClient
from test_organization_plans import create_document, move_operation
from test_pdf_research import import_pdf, text_pdf

from sangam.errors import SangamError
from sangam.schemas import ApplyOrganizationPlan
from sangam.security import Principal

type Operation = dict[str, object]
type Preflight = Callable[..., tuple[str, str, object] | None]


def create_folder(client: TestClient, path: str) -> dict[str, object]:
    response = client.post("/api/v1/folders", headers=headers(f"f-{path}"), json={"path": path})
    assert response.status_code == 201, response.text
    return response.json()


def trash(client: TestClient, document: dict[str, object]) -> None:
    response = client.request(
        "DELETE",
        f"/api/v1/documents/{document['document_id']}",
        headers=headers(f"trash-{document['document_id']}"),
        json={"expected_revision_id": document["current_revision_id"]},
    )
    assert response.status_code == 200, response.text


def create_folder_operation(path: str) -> Operation:
    return {"kind": "create_folder", "path": path, "category": None, "tag_ids": []}


def move_folder_operation(folder: dict[str, object], path: str, documents: int) -> Operation:
    return {
        "kind": "move_folder",
        "folder_id": folder["folder_id"],
        "expected_source_path": folder["path"],
        "expected_descendant_documents": documents,
        "destination_path": path,
    }


def duplicate_operation(document: dict[str, object], path: str | None = None) -> Operation:
    return {
        "kind": "duplicate_document",
        "document_id": document["document_id"],
        "expected_revision_id": document["current_revision_id"],
        "title": "Copy",
        "destination_path": path,
    }


def tag_operation(kind: str, target: dict[str, object], **changes: object) -> Operation:
    id_key = "document_id" if kind == "update_document_metadata" else "folder_id"
    return {
        "kind": kind,
        id_key: target[id_key],
        "expected_metadata_version": target["metadata_version"],
        "expected_category": target["category"],
        "expected_tag_ids": [],
        "category": "new",
        "tag_ids": [],
        **changes,
    }


@pytest.fixture
def preflight(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> Preflight:
    """Preflight with indexed lookups and with full scans, and require one same outcome."""
    services = client.app.state.services
    access = services.workspace_access
    documents, organization = access.documents, access.organization

    def outcome(principal: Principal, plan: ApplyOrganizationPlan):
        try:
            access.preflight_organization_plan(principal, plan)
        except SangamError as error:
            return type(error).__name__, error.message, error.details
        return None

    def first(items, attribute: str, value: str):
        return next((item for item in items if getattr(item, attribute) == value), None)

    def folder_id_by_scan(path: str) -> str | None:
        folder = first(organization.list_folders(), "path", path)
        return folder and folder.folder_id

    def run(*operations: Operation, principal: Principal | None = None):
        principal = principal or Principal.trusted_human(
            actor_id="local-user", display_name="Local", operation_id="preflight"
        )
        plan = ApplyOrganizationPlan.model_validate({"operations": list(operations)})
        indexed = outcome(principal, plan)
        with monkeypatch.context() as patch:
            patch.setattr(
                documents,
                "find_document_summary",
                lambda value: first(
                    documents.list_documents(include_deleted=True), "document_id", value
                ),
            )
            patch.setattr(
                documents,
                "find_path_holder",
                lambda value: first(documents.list_documents(include_deleted=True), "path", value),
            )
            patch.setattr(
                organization,
                "find_folder",
                lambda value: first(organization.list_folders(), "folder_id", value),
            )
            patch.setattr(organization, "find_folder_id", folder_id_by_scan)
            scanned = outcome(principal, plan)
        assert indexed == scanned
        return indexed

    return run


def refused(result: tuple[str, str, object] | None, message: str) -> bool:
    return result is not None and result[0] == "ConflictError" and message in result[1]


def test_preflight_refuses_every_held_destination(client: TestClient, preflight: Preflight) -> None:
    source = create_document(client, title="Source", path="in/source.md", key="source")
    create_document(client, title="Live", path="out/live.md", key="live")
    gone = create_document(client, title="Gone", path="out/gone.md", key="gone")
    trash(client, gone)
    create_folder(client, "out/folder.md")
    folder = create_folder(client, "team")

    for build in (move_operation, duplicate_operation):
        assert refused(preflight(build(source, "out/live.md")), "Destination document already")
        assert refused(preflight(build(source, "out/gone.md")), "A document in Trash")
        assert refused(preflight(build(source, "out/folder.md")), "Destination folder already")
        assert refused(preflight(build(source, " out/live.md ")), "Destination document already")
        assert preflight(build(source, "out/LIVE.md")) is None
        assert preflight(build(source, "out/free.md")) is None

    assert refused(preflight(create_folder_operation("team")), "Destination folder already")
    assert refused(preflight(create_folder_operation("out/live.md")), "Destination document")
    assert preflight(create_folder_operation("out/gone.md")) is None
    assert preflight(create_folder_operation("Team")) is None
    assert refused(preflight(move_folder_operation(folder, "in", 0)), "Destination folder already")
    assert refused(
        preflight(move_folder_operation(folder, "out/live.md", 0)), "Destination document"
    )
    assert preflight(move_folder_operation(folder, "Team", 0)) is None


def test_preflight_refuses_two_operations_with_one_target(
    client: TestClient, preflight: Preflight
) -> None:
    first = create_document(client, title="First", path="in/first.md", key="first")
    second = create_document(client, title="Second", path="in/second.md", key="second")

    assert refused(
        preflight(move_operation(first, "out/same.md"), move_operation(second, "out/same.md")),
        "Two operations target the same path",
    )
    folder = create_folder(client, "team")
    assert refused(
        preflight(create_folder_operation("out"), move_folder_operation(folder, "out", 0)),
        "Two operations target the same path",
    )
    assert (
        preflight(move_operation(first, "out/same.md"), move_operation(second, "out/Same.md"))
        is None
    )
    assert refused(
        preflight(move_operation(first, "in/new.md"), move_operation(second, "in/first.md")),
        "Destination document already",
    )


def test_preflight_checks_the_default_path_of_a_pdf_copy(
    client: TestClient, preflight: Preflight
) -> None:
    pdf = import_pdf(client, content=text_pdf(), key="pdf", path="papers/a.pdf").json()
    markdown = create_document(client, title="Text", path="papers/a.md", key="text")

    assert preflight(duplicate_operation(pdf)) is None
    assert preflight(duplicate_operation(markdown), duplicate_operation(markdown)) is None
    assert refused(
        preflight(duplicate_operation(pdf), duplicate_operation(pdf)),
        "Two operations target the same path",
    )
    held = import_pdf(client, content=text_pdf("two"), key="held", path="papers/a copy.pdf").json()
    assert refused(preflight(duplicate_operation(pdf)), "Destination document already")
    trash(client, held)
    assert refused(preflight(duplicate_operation(pdf)), "A document in Trash")


def test_preflight_refuses_stale_and_unknown_targets(
    client: TestClient, preflight: Preflight
) -> None:
    document = create_document(client, title="Doc", path="in/doc.md", key="doc")
    gone = create_document(client, title="Gone", path="in/gone.md", key="gone")
    trash(client, gone)
    folder = next(item for item in client.get("/api/v1/folders").json() if item["path"] == "in")
    move = move_operation(document, "out/doc.md")
    trash_document = {key: value for key, value in move.items() if key != "destination_path"}
    trash_document["kind"] = "trash_document"
    tag = tag_operation("update_document_metadata", document)
    tag_folder = tag_operation("update_folder_metadata", folder)

    for operation in (move, trash_document, duplicate_operation(document), tag):
        assert preflight(operation) is None
        for missing in ("doc_unknown", gone["document_id"]):
            assert refused(
                preflight({**operation, "document_id": missing}), "Document no longer exists"
            )
    for operation in (move, trash_document, duplicate_operation(document)):
        assert refused(
            preflight({**operation, "expected_revision_id": "rev_stale"}),
            "Document revision changed",
        )
    assert refused(
        preflight({**move, "expected_source_path": "in/DOC.md"}), "Document source path changed"
    )
    assert refused(preflight({**tag, "expected_metadata_version": 9}), "Document metadata changed")

    move_folder = move_folder_operation(folder, "elsewhere", 1)
    assert preflight(move_folder) is None
    assert preflight(tag_folder) is None
    assert refused(preflight({**move_folder, "folder_id": "nope"}), "Folder no longer exists")
    assert refused(preflight({**tag_folder, "folder_id": "nope"}), "Folder no longer exists")
    assert refused(
        preflight({**move_folder, "expected_descendant_documents": 2}), "Folder contents changed"
    )


def test_preflight_keeps_a_scoped_agent_inside_its_path(
    client: TestClient, preflight: Preflight
) -> None:
    inside = create_document(client, title="Inside", path="team/a.md", key="inside")
    outside = create_document(client, title="Outside", path="private/b.md", key="outside")
    token = issue_agent_token(
        client, capabilities=("read", "move", "delete", "tag"), path_prefix="team"
    )
    agent = client.app.state.services.identity.authenticate(token, operation_id="scoped")

    assert preflight(move_operation(inside, "team/c.md"), principal=agent) is None
    for operation in (
        move_operation(inside, "private/b.md"),
        move_operation(inside, "private/free.md"),
        move_operation(outside, "team/b.md"),
        tag_operation("update_document_metadata", outside),
    ):
        result = preflight(operation, principal=agent)
        assert result is not None
        assert result[0] == "AuthorizationError"


def test_plan_uses_folders_created_and_moved_earlier_without_a_full_load(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    documents = [
        create_document(client, title=f"Doc {index}", path=f"in/{index}.md", key=f"d{index}")
        for index in range(2)
    ]
    folder = create_folder(client, "old")
    access = client.app.state.services.workspace_access

    def refuse_full_load(*args: object, **kwargs: object) -> None:
        raise AssertionError("a plan must not load the whole workspace")

    monkeypatch.setattr(access.documents, "list_documents", refuse_full_load)
    monkeypatch.setattr(access.organization, "list_folders", refuse_full_load)
    response = client.post(
        "/api/v1/organization/plans",
        headers=headers("chain"),
        json={
            "operations": [
                create_folder_operation("made"),
                move_operation(documents[0], "made/0.md"),
                move_folder_operation(folder, "renamed", 0),
                move_operation(documents[1], "renamed/1.md"),
                tag_operation("update_folder_metadata", folder),
            ]
        },
    )

    assert response.status_code == 200, response.text
    assert response.json()["status"] == "completed", response.text
    paths = [
        client.get(f"/api/v1/documents/{document['document_id']}").json()["path"]
        for document in documents
    ]
    assert paths == ["made/0.md", "renamed/1.md"]


def test_preflight_refuses_unindexed_file_with_different_content(
    client: TestClient, preflight: Preflight
) -> None:
    document = create_document(client, title="Doc", path="in/doc.md", key="doc")
    root = client.app.state.services.workspace_access.documents.workspace.root
    (root / "in" / "stray.md").write_text("not indexed")

    assert refused(preflight(move_operation(document, "in/stray.md")), "workspace file")
