"""Private mode runs private changes and still asks before readers see a difference."""

from __future__ import annotations

import pytest
from conftest import headers, issue_agent_token
from fastapi.testclient import TestClient
from test_chat_capability_lifecycle import (
    prepare_effect,
    prepare_proposal,
    prepare_run,
    set_chat_autonomy,
)

from sangam.chat_actions import ActionDigest
from sangam.chat_capabilities import CreateDocumentInput
from sangam.db import Database
from sangam.errors import AuthenticationError, AuthorizationError, ConflictError

NOTE = {"title": "Private note", "content": "# Private", "content_type": "text/markdown"}


def create(client: TestClient, path: str, content: str = "# Source") -> dict:
    response = client.post(
        "/api/v1/documents",
        headers=headers(f"create-{path}"),
        json={
            "title": path,
            "path": path,
            "content": content,
            "content_type": "text/html" if path.endswith(".html") else "text/markdown",
        },
    )
    assert response.status_code == 201, response.text
    return response.json()


def publish(client: TestClient, document: dict, slug: str, access_policy: str = "public") -> dict:
    response = client.post(
        "/api/v1/publications",
        headers=headers(f"publish-{slug}"),
        json={
            "document_id": document["document_id"],
            "slug": slug,
            "access_policy": access_policy,
        },
    )
    assert response.status_code == 201, response.text
    return response.json()


def plan(client: TestClient, *operations: dict, tool_call_id: str = "call_plan"):
    return prepare_effect(
        client,
        capability_id="apply_workspace_organization_plan",
        arguments={"operations": list(operations)},
        tool_call_id=tool_call_id,
    ).effect


def trash(document: dict) -> dict:
    return {
        "kind": "trash_document",
        "document_id": document["document_id"],
        "expected_revision_id": document["current_revision_id"],
        "expected_source_path": document["path"],
    }


def move(document: dict, destination: str) -> dict:
    return {
        "kind": "move_document",
        "document_id": document["document_id"],
        "expected_revision_id": document["current_revision_id"],
        "expected_source_path": document["path"],
        "destination_path": destination,
    }


def decision_record(client: TestClient, effect) -> tuple[str, str]:
    with client.app.state.services.documents.database.connection() as connection:
        row = connection.execute(
            "SELECT reason FROM chat_effect_decisions WHERE effect_id = ?", (effect.effect_id,)
        ).fetchone()
    events = client.get(
        "/api/v1/activity", params={"actor_kind": "human", "resource_id": effect.resource_id}
    ).json()
    [event] = [event for event in events if event["action"] == "create"]
    assert event["details"]["via"] == f"chat-effect:{effect.effect_id}"
    return event["details"]["approved_by"], row["reason"]


def test_private_mode_creates_without_a_prompt_and_records_the_policy(client: TestClient) -> None:
    set_chat_autonomy(client, "private")

    created = prepare_effect(
        client,
        capability_id="create_document",
        arguments={**NOTE, "path": "private.md"},
        tool_call_id="call_private_create",
    ).effect

    assert created.status == "completed"
    assert created.effect_class == "write"
    assert decision_record(client, created) == ("policy:private", "Private autonomy mode")


def test_private_mode_organizes_private_documents_without_a_prompt(client: TestClient) -> None:
    document = create(client, "inbox/loose.md", "![shot](/attachments/shot.png)")
    hidden = create(client, "hidden.md")
    publish(client, hidden, slug="hidden", access_policy="private")
    linked = create(client, "linked/page.md", "![shot](/attachments/shot.png)")
    publish(client, linked, slug="linked")
    set_chat_autonomy(client, "private")

    organized = plan(
        client,
        {"kind": "create_folder", "path": "filed", "category": None, "tag_ids": []},
        move(document, "filed/loose.md"),
        trash(hidden),
        move(linked, "filed/page.md"),
    )

    assert organized.status == "completed", organized.failure
    assert client.get("/api/v1/publications/linked/content").status_code == 200


@pytest.mark.parametrize("access_policy", ["public", "unlisted", "private"])
def test_private_mode_holds_publication_for_the_exact_digest(
    client: TestClient, access_policy: str
) -> None:
    document = create(client, "source.md")
    set_chat_autonomy(client, "private")
    arguments = {
        "document_id": document["document_id"],
        "revision_id": document["current_revision_id"],
        "slug": "source",
        "access_policy": access_policy,
    }

    run = prepare_effect(
        client,
        capability_id="publish_document",
        arguments=arguments,
        tool_call_id="call_publish",
    )

    assert run.effect.status == "pending_approval"
    assert run.effect.argument_digest == ActionDigest.compute(
        run.capability.input_schema.model_validate(arguments).model_dump(mode="json")
    )
    lookup = f"/api/v1/publications/by-document/{document['document_id']}"
    assert client.get(lookup).json() is None
    with pytest.raises(ConflictError):
        run.chat.effects.decide(
            run.principal,
            effect_id=run.effect.effect_id,
            verdict="approve",
            argument_digest="0" * 64,
            reason=None,
        )
    assert client.get(lookup).json() is None


def test_private_mode_holds_publication_changes(client: TestClient) -> None:
    document = create(client, "live.md")
    publication = publish(client, document, slug="live")
    set_chat_autonomy(client, "private")

    withdrawn = prepare_effect(
        client,
        capability_id="update_publication",
        arguments={
            "change": {
                "kind": "unpublish",
                "publication_id": publication["publication_id"],
                "expected_version": publication["version"],
            }
        },
        tool_call_id="call_unpublish",
    ).effect

    assert withdrawn.status == "pending_approval"
    assert client.get("/api/v1/publications/live/content").status_code == 200


def test_private_mode_holds_trashing_and_restoring_a_published_document(
    client: TestClient,
) -> None:
    document = create(client, "live.md")
    publish(client, document, slug="live", access_policy="unlisted")
    set_chat_autonomy(client, "private")

    trashed = plan(client, trash(document), tool_call_id="call_trash")

    assert trashed.status == "pending_approval"
    assert trashed.effect_class == "external"
    assert trashed.risk == "external"

    removed = client.request(
        "DELETE",
        f"/api/v1/documents/{document['document_id']}",
        headers=headers("trash-live"),
        json={"expected_revision_id": document["current_revision_id"]},
    )
    assert removed.status_code == 200, removed.text
    restored = plan(
        client,
        {
            "kind": "restore_document",
            "document_id": document["document_id"],
            "expected_revision_id": removed.json()["current_revision_id"],
            "revision_id": document["current_revision_id"],
        },
        tool_call_id="call_restore",
    )

    assert restored.status == "pending_approval"


def test_private_mode_holds_a_move_that_breaks_published_relative_assets(
    client: TestClient,
) -> None:
    document = create(client, "site/page.md", "![diagram](diagram.png)")
    publish(client, document, slug="page")
    set_chat_autonomy(client, "private")

    moved = plan(client, move(document, "elsewhere/page.md"))

    assert moved.status == "pending_approval"


@pytest.mark.parametrize("folder", ["attachments", "site/img"])
def test_private_mode_holds_a_folder_move_that_carries_published_assets(
    client: TestClient, folder: str
) -> None:
    document = create(client, "site/page.md", "![a](img/a.png) ![b](/attachments/b.png)")
    publish(client, document, slug="page")
    created = client.post("/api/v1/folders", headers=headers("asset-folder"), json={"path": folder})
    assert created.status_code == 201, created.text
    set_chat_autonomy(client, "private")

    moved = plan(
        client,
        {
            "kind": "move_folder",
            "folder_id": created.json()["folder_id"],
            "expected_source_path": folder,
            "destination_path": "archive",
            "expected_descendant_documents": 0,
        },
    )

    assert moved.status == "pending_approval"


def test_private_mode_holds_a_new_file_that_a_publication_would_serve(
    client: TestClient,
) -> None:
    document = create(client, "site/page.html", '<a href="appendix.md">Appendix</a>')
    publish(client, document, slug="page")
    set_chat_autonomy(client, "private")

    created = prepare_effect(
        client,
        capability_id="create_document",
        arguments={**NOTE, "path": "site/appendix.md"},
        tool_call_id="call_served_path",
    ).effect

    assert created.status == "pending_approval"
    assert created.effect_class == "external"


def test_yolo_still_runs_a_change_that_readers_see(client: TestClient) -> None:
    document = create(client, "live.md")
    publish(client, document, slug="live")
    set_chat_autonomy(client, "workspace")

    trashed = plan(client, trash(document))

    assert trashed.status == "completed"
    assert client.get("/api/v1/publications/live/content").status_code == 404


def test_private_mode_applies_a_proposal_without_changing_what_readers_see(
    client: TestClient,
) -> None:
    set_chat_autonomy(client, "private")
    run = prepare_proposal(client, tool_call_id="call_private_proposal")
    assert run.proposal.status == "applied"

    publish(client, client.get(f"/api/v1/documents/{run.document['document_id']}").json(), slug="p")
    current = client.get(f"/api/v1/documents/{run.document['document_id']}").json()
    edited = run.chat.proposals.create(
        run.principal,
        thread_id=run.thread_id,
        context_id=run.context_id,
        run_id=run.run_id,
        document_id=current["document_id"],
        expected_revision_id=current["current_revision_id"],
        content="# Draft only",
        summary="Second edit",
    )

    assert edited.status == "applied"
    assert client.get("/api/v1/publications/p/content").json()["content"] == run.content


def test_private_mode_holds_a_proposal_for_a_file_that_a_publication_serves(
    client: TestClient,
) -> None:
    page = create(client, "page.html", '<a href="proposal.md">Appendix</a>')
    publish(client, page, slug="page")
    set_chat_autonomy(client, "private")

    run = prepare_proposal(client, tool_call_id="call_served_proposal")

    assert run.proposal.status == "pending"
    current = client.get(f"/api/v1/documents/{run.document['document_id']}").json()
    assert current["content"] == "# Original content"


@pytest.mark.parametrize("capability_id", ["create_document", "publish_document"])
def test_switching_to_private_leaves_a_pending_effect_pending(
    client: TestClient, capability_id: str
) -> None:
    document = create(client, "source.md")
    arguments = (
        NOTE
        if capability_id == "create_document"
        else {
            "document_id": document["document_id"],
            "revision_id": document["current_revision_id"],
            "slug": "source",
            "access_policy": "public",
        }
    )
    run = prepare_effect(
        client, capability_id=capability_id, arguments=arguments, tool_call_id="call_switch"
    )
    assert run.effect.status == "pending_approval"
    set_chat_autonomy(client, "private")

    repeated = run.chat.effects.propose(
        run.principal,
        run_id=run.run_id,
        thread_id=run.thread_id,
        tool_call_id="call_switch",
        capability=run.capability,
        arguments=arguments,
        preview=run.effect.preview,
    )

    assert repeated.effect_id == run.effect.effect_id
    assert repeated.status == "pending_approval"


@pytest.mark.parametrize("denial", ["revoked", "out_of_scope"])
def test_private_mode_does_not_widen_an_agents_authority(client: TestClient, denial: str) -> None:
    set_chat_autonomy(client, "private")
    token = issue_agent_token(
        client, actor_id="agent:private", capabilities=("read", "create"), path_prefix="agent"
    )
    agent = client.app.state.services.identity.authenticate(token, operation_id="private-agent")
    run = prepare_run(client, capability_id="create_document", tool_call_id="call_denied")
    if denial == "revoked":
        assert client.delete(f"/api/v1/agent-tokens/{agent.token_id}").status_code == 200
    arguments = {**NOTE, "path": "elsewhere/note.md" if denial == "out_of_scope" else "agent/n.md"}

    with pytest.raises(AuthenticationError if denial == "revoked" else AuthorizationError):
        run.chat.effects.propose(
            agent,
            run_id=run.run_id,
            thread_id=run.thread_id,
            tool_call_id="call_denied",
            capability=run.capability,
            arguments=arguments,
            preview=CreateDocumentInput.model_validate(arguments).model_dump(mode="json"),
        )
    assert client.get("/api/v1/documents").json() == []


def test_migration_keeps_saved_chat_settings_and_accepts_private(
    tmp_path, monkeypatch: pytest.MonkeyPatch
) -> None:
    inventory = Database._migration_inventory()
    database = Database(tmp_path / "sangam.sqlite3")
    monkeypatch.setattr(
        Database,
        "_migration_inventory",
        staticmethod(lambda: [item for item in inventory if item.version < "047"]),
    )
    database.initialize()
    saved = {
        "id": 1,
        "openrouter_enabled": 0,
        "default_model": "openrouter::kept/model",
        "enabled_models_json": '["openrouter::kept/model"]',
        "catalog_json": "[]",
        "catalog_fetched_at": "2026-12-01T00:00:00+00:00",
        "updated_at": "2026-12-02T00:00:00+00:00",
        "version": 7,
        "autonomy_mode": "workspace",
    }
    with database.transaction() as connection:
        connection.execute("DELETE FROM chat_model_settings")
        connection.execute(
            f"INSERT INTO chat_model_settings ({', '.join(saved)}) "
            f"VALUES ({', '.join('?' for _ in saved)})",
            tuple(saved.values()),
        )

    monkeypatch.setattr(Database, "_migration_inventory", staticmethod(lambda: inventory))
    database.initialize()

    with database.transaction() as connection:
        assert dict(connection.execute("SELECT * FROM chat_model_settings").fetchone()) == saved
        connection.execute("UPDATE chat_model_settings SET autonomy_mode = 'private'")
    with (
        pytest.raises(Exception, match="CHECK constraint failed"),
        database.transaction() as connection,
    ):
        connection.execute("UPDATE chat_model_settings SET autonomy_mode = 'everything'")


def test_private_mode_holds_trashing_a_live_mini_app_manifest(client: TestClient) -> None:
    app = create(client, "app.html", "<p>App</p>")
    manifest = create(client, "manifest.md")
    publication = publish(client, app, slug="app")
    with client.app.state.services.documents.database.transaction() as connection:
        connection.execute(
            "INSERT INTO publication_apps VALUES (?, ?, ?, 'human:jay', '', 'human:jay', '')",
            (
                publication["publication_id"],
                manifest["document_id"],
                manifest["current_revision_id"],
            ),
        )
    set_chat_autonomy(client, "private")

    assert plan(client, trash(manifest)).status == "pending_approval"


def test_private_mode_holds_a_duplicate_that_a_publication_would_serve(
    client: TestClient,
) -> None:
    source = create(client, "source.md")
    page = create(client, "site/page.html", '<a href="appendix.md">Appendix</a>')
    publish(client, page, slug="page")
    set_chat_autonomy(client, "private")

    duplicated = plan(
        client,
        {
            "kind": "duplicate_document",
            "document_id": source["document_id"],
            "expected_revision_id": source["current_revision_id"],
            "title": None,
            "destination_path": "site/appendix.md",
        },
    )

    assert duplicated.status == "pending_approval"
