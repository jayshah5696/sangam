from __future__ import annotations

import json
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from sangam.api import create_app
from sangam.config import Settings


def issue_token(
    client: TestClient,
    *,
    actor_id: str = "agent:researcher",
    display_name: str = "Researcher",
    scopes: list[dict[str, str | None]] | None = None,
    trusted_headers: dict[str, str] | None = None,
) -> dict[str, object]:
    response = client.post(
        "/api/v1/agent-tokens",
        headers=trusted_headers,
        json={
            "actor_id": actor_id,
            "display_name": display_name,
            "label": "Phase 3 test",
            "scopes": scopes
            or [
                {"capability": "read", "path_prefix": None},
                {"capability": "search", "path_prefix": None},
                {"capability": "create", "path_prefix": "/agents/**"},
                {"capability": "update", "path_prefix": "/agents/**"},
                {"capability": "move", "path_prefix": "/agents/**"},
                {"capability": "tag", "path_prefix": "/agents/**"},
                {"capability": "restore", "path_prefix": "/agents/**"},
                {"capability": "delete", "path_prefix": "/agents/**"},
            ],
        },
    )
    assert response.status_code == 201, response.text
    return response.json()


def bearer(token: object, key: str | None = None) -> dict[str, str]:
    headers = {"Authorization": f"Bearer {token}"}
    if key:
        headers["Idempotency-Key"] = key
    return headers


def create_human_document(
    client: TestClient, *, title: str, path: str | None, key: str
) -> dict[str, object]:
    response = client.post(
        "/api/v1/documents",
        headers={"Idempotency-Key": key},
        json={"title": title, "content": f"# {title}\n", "path": path},
    )
    assert response.status_code == 201
    return response.json()


def test_access_health_is_independent_of_activity_window(client: TestClient) -> None:
    def health() -> dict[str, object]:
        full = client.get("/api/v1/activity/summary")
        full.raise_for_status()
        expected = full.json()["access_health"]
        for days in (-36500, 0, 36500):
            instant = (datetime.now(UTC) + timedelta(days=days)).isoformat()
            bounded = client.get(
                "/api/v1/activity/summary", params={"since": instant, "until": instant}
            )
            bounded.raise_for_status()
            assert bounded.json()["access_health"] == expected
        return expected

    assert health()["attention_count"] == 0
    healthy = issue_token(client, actor_id="agent:healthy")
    warning = issue_token(client, actor_id="agent:warning")
    expired = issue_token(client, actor_id="agent:expired")
    revoked = issue_token(client, actor_id="agent:revoked")
    with client.app.state.services.identity.database.transaction() as connection:
        for token, days in ((warning, 2), (expired, -2), (revoked, 2)):
            expires = (datetime.now(UTC) + timedelta(days=days)).isoformat()
            created = (datetime.now(UTC) - timedelta(days=3)).isoformat()
            connection.execute(
                "UPDATE actor_tokens SET expires_at = ?, created_at = ? WHERE token_id = ?",
                (expires, created, token["token_id"]),
            )
    client.delete(f"/api/v1/agent-tokens/{revoked['token_id']}").raise_for_status()
    assert health()["attention_count"] == 1
    assert health()["expired_tokens"] == 1
    assert client.get("/api/v1/documents", headers=bearer(healthy["token"])).status_code == 200
    denied = client.post(
        "/api/v1/documents",
        headers=bearer(healthy["token"], "health-denied"),
        json={"title": "Denied", "content": "", "path": "outside/denied.md"},
    )
    assert denied.status_code == 403
    assert health()["attention_count"] == 2
    client.delete(f"/api/v1/agent-tokens/{warning['token_id']}").raise_for_status()
    assert health()["attention_count"] == 1


def test_token_secret_is_one_time_hashed_revocable_and_rotatable(
    client: TestClient,
) -> None:
    issued = issue_token(client)
    token = issued["token"]
    token_id = issued["token_id"]
    assert isinstance(token, str) and token.startswith("sgm_agt_")
    assert issued["scopes"][2]["path_prefix"] == "agents"

    services = client.app.state.services
    with services.documents.database.connection() as connection:
        stored = connection.execute(
            "SELECT secret_hash FROM actor_tokens WHERE token_id = ?", (token_id,)
        ).fetchone()["secret_hash"]
    assert stored != token
    assert token not in stored

    listed = client.get("/api/v1/agent-tokens").json()
    assert listed[0]["token_id"] == token_id
    assert "token" not in listed[0]

    authenticated = client.get("/api/v1/documents", headers=bearer(token))
    assert authenticated.status_code == 200
    assert authenticated.headers["X-Operation-ID"]
    refreshed = client.get("/api/v1/agent-tokens").json()[0]
    assert refreshed["last_used_at"] is not None
    assert client.get("/api/v1/documents", headers=bearer(token)).status_code == 200
    throttled = client.get("/api/v1/agent-tokens").json()[0]
    assert throttled["last_used_at"] == refreshed["last_used_at"]

    rotated = client.post(f"/api/v1/agent-tokens/{token_id}/rotate")
    assert rotated.status_code == 200
    replacement = rotated.json()
    assert replacement["token"] != token
    assert replacement["rotated_from_token_id"] == token_id
    assert client.get("/api/v1/documents", headers=bearer(token)).status_code == 401
    assert client.get("/api/v1/documents", headers=bearer(replacement["token"])).status_code == 200

    revoked = client.delete(f"/api/v1/agent-tokens/{replacement['token_id']}")
    assert revoked.status_code == 200
    assert revoked.json()["revoked_at"] is not None
    denied = client.get("/api/v1/documents", headers=bearer(replacement["token"]))
    assert denied.status_code == 401
    assert denied.json()["error"]["code"] == "authentication_required"
    repeated_rotation = client.post(f"/api/v1/agent-tokens/{replacement['token_id']}/rotate")
    assert repeated_rotation.status_code == 409
    assert repeated_rotation.json()["error"]["code"] == "credential_conflict"


def test_token_update_changes_authority_without_rotating_secret_and_records_history(
    client: TestClient,
) -> None:
    issued = issue_token(client, scopes=[{"capability": "read", "path_prefix": "agents"}])
    token_id = issued["token_id"]
    raw_token = issued["token"]
    expires_at = (datetime.now(UTC) + timedelta(days=2)).isoformat()

    updated = client.patch(
        f"/api/v1/agent-tokens/{token_id}",
        json={
            "expected_version": issued["version"],
            "label": "Incident reviewer",
            "scopes": [
                {"capability": "read", "path_prefix": "projects"},
                {"capability": "search", "path_prefix": "projects"},
            ],
            "expires_at": expires_at,
        },
    )
    assert updated.status_code == 200, updated.text
    payload = updated.json()
    assert payload["version"] == 2
    assert payload["label"] == "Incident reviewer"
    assert payload["scopes"] == [
        {"capability": "read", "path_prefix": "projects"},
        {"capability": "search", "path_prefix": "projects"},
    ]
    assert client.get("/api/v1/documents", headers=bearer(raw_token)).status_code == 200

    stale = client.patch(
        f"/api/v1/agent-tokens/{token_id}",
        json={
            "expected_version": issued["version"],
            "label": "Stale edit",
            "scopes": [{"capability": "read", "path_prefix": None}],
            "expires_at": None,
        },
    )
    assert stale.status_code == 409
    assert stale.json()["error"]["details"] == {"current_version": 2, "expected_version": 1}

    services = client.app.state.services
    with services.identity.database.connection() as connection:
        history = connection.execute(
            "SELECT * FROM actor_token_events WHERE token_id = ?", (token_id,)
        ).fetchall()
    assert len(history) == 1
    assert history[0]["version"] == 2
    assert json.loads(history[0]["before_json"])["label"] == "Phase 3 test"
    assert json.loads(history[0]["after_json"])["label"] == "Incident reviewer"

    activity = client.get("/api/v1/activity", params={"actor_kind": "human"}).json()
    token_events = [event for event in activity if event["resource_id"] == token_id]
    assert [(event["action"], event["outcome"]) for event in token_events[:2]] == [
        ("update", "conflict"),
        ("update", "accepted"),
    ]
    assert token_events[1]["details"] == {"current_metadata_version": 2}

    client.delete(f"/api/v1/agent-tokens/{token_id}")
    revoked_edit = client.patch(
        f"/api/v1/agent-tokens/{token_id}",
        json={
            "expected_version": 2,
            "label": "No longer active",
            "scopes": [{"capability": "read", "path_prefix": None}],
            "expires_at": None,
        },
    )
    assert revoked_edit.status_code == 409
    assert revoked_edit.json()["error"]["code"] == "credential_conflict"


def test_activity_date_range_filters_inclusive_utc_boundaries(client: TestClient) -> None:
    issue_token(client)
    rows = client.get("/api/v1/activity", params={"actor_kind": "human"}).json()
    issue_event = next(event for event in rows if event["action"] == "issue")
    created_at = datetime.fromisoformat(issue_event["created_at"])

    included = client.get(
        "/api/v1/activity",
        params={
            "actor_kind": "human",
            "since": (created_at - timedelta(seconds=1)).isoformat(),
            "until": (created_at + timedelta(seconds=1)).isoformat(),
        },
    )
    assert included.status_code == 200
    assert [event["event_id"] for event in included.json()] == [issue_event["event_id"]]

    excluded = client.get(
        "/api/v1/activity",
        params={"actor_kind": "human", "since": (created_at + timedelta(seconds=1)).isoformat()},
    )
    assert excluded.status_code == 200
    assert excluded.json() == []
    invalid = client.get(
        "/api/v1/activity",
        params={"since": "2026-01-03T00:00:00Z", "until": "2026-01-02T00:00:00Z"},
    )
    assert invalid.status_code == 422
    assert invalid.json()["error"]["message"] == "Activity start must not be after its end"


def test_activity_filters_and_server_summary_are_bounded_safe_and_enriched(
    client: TestClient,
) -> None:
    document = create_human_document(
        client, title="Agent field notes", path="agents/field-notes.md", key="field-notes"
    )
    issued = issue_token(
        client,
        scopes=[{"capability": "read", "path_prefix": "agents"}],
    )
    token = issued["token"]
    token_id = issued["token_id"]
    read = client.get(f"/api/v1/documents/{document['document_id']}", headers=bearer(token))
    assert read.status_code == 200
    denied = client.post(
        "/api/v1/documents",
        headers=bearer(token, "denied-summary-create"),
        json={"title": "Denied body", "content": "must stay private", "path": "outside.md"},
    )
    assert denied.status_code == 403

    activity = client.get(
        "/api/v1/activity",
        params={"token_id": token_id, "resource_type": "document"},
    )
    assert activity.status_code == 200
    rows = activity.json()
    assert {row["outcome"] for row in rows} == {"accepted", "denied"}
    denied_event = next(row for row in rows if row["outcome"] == "denied")

    exact = client.get(
        "/api/v1/activity",
        params={
            "token_id": token_id,
            "action": denied_event["action"],
            "resource_type": denied_event["resource_type"],
            "path": "outside",
            "error_code": denied_event["error_code"],
            "operation_id": denied_event["operation_id"],
        },
    )
    assert [row["event_id"] for row in exact.json()] == [denied_event["event_id"]]

    summary_response = client.get(
        "/api/v1/activity/summary",
        params={"token_id": token_id},
    )
    assert summary_response.status_code == 200, summary_response.text
    summary = summary_response.json()
    assert summary["counts"]["total"] == 2
    assert summary["counts"]["operations"] == 2
    assert summary["counts"]["accepted"] == 1
    assert summary["counts"]["denied"] == 1
    assert summary["actors"][0]["reads"] == 1
    assert summary["read_documents"][0]["title"] == "Agent field notes"
    assert summary["problems"][0]["category"] == "access"
    assert summary["problems"][0]["capability"] == "create"
    assert summary["problems"][0]["acknowledged_at"] is None
    assert summary["attention_count"] == 1
    assert summary["acknowledged_problems"] == []
    assert summary["access_health"]["active_tokens"] == 1
    assert summary["access_health"]["recent_denied"] == 1
    serialized = json.dumps(summary)
    assert token not in serialized
    assert "must stay private" not in serialized
    listed_token = next(
        item for item in client.get("/api/v1/agent-tokens").json() if item["token_id"] == token_id
    )
    assert listed_token["recent_denied_count"] == 1

    problem_event_id = summary["problems"][0]["latest_event_id"]
    acknowledged = client.post(f"/api/v1/activity/problems/{problem_event_id}/acknowledgement")
    assert acknowledged.status_code == 200, acknowledged.text
    assert acknowledged.json()["event_id"] == problem_event_id

    hidden_summary = client.get("/api/v1/activity/summary", params={"token_id": token_id}).json()
    assert hidden_summary["attention_count"] == 0
    assert hidden_summary["access_health"]["attention_count"] == 0
    assert hidden_summary["access_health"]["recent_denied"] == 1
    assert hidden_summary["problems"] == []
    assert hidden_summary["acknowledged_problems"][0]["latest_event_id"] == problem_event_id
    assert hidden_summary["acknowledged_problems"][0]["acknowledged_at"] is not None
    assert any(row["event_id"] == problem_event_id for row in client.get("/api/v1/activity").json())

    repeated_denial = client.post(
        "/api/v1/documents",
        headers=bearer(token, "reopened-summary-create"),
        json={"title": "Denied again", "content": "private", "path": "outside.md"},
    )
    assert repeated_denial.status_code == 403
    reopened_summary = client.get("/api/v1/activity/summary", params={"token_id": token_id}).json()
    reopened_event_id = reopened_summary["problems"][0]["latest_event_id"]
    assert reopened_event_id != problem_event_id
    assert reopened_summary["attention_count"] == 1
    assert reopened_summary["access_health"]["attention_count"] == 1
    assert reopened_summary["acknowledged_problems"] == []

    empty_window = client.get(
        "/api/v1/activity/summary", params={"since": datetime.now(UTC).isoformat()}
    ).json()
    assert empty_window["counts"]["total"] == 0
    assert empty_window["access_health"] == reopened_summary["access_health"]

    client.post(f"/api/v1/activity/problems/{reopened_event_id}/acknowledgement").raise_for_status()
    restored = client.delete(f"/api/v1/activity/problems/{reopened_event_id}/acknowledgement")
    assert restored.status_code == 204
    assert (
        client.get("/api/v1/activity/summary", params={"token_id": token_id}).json()[
            "attention_count"
        ]
        == 1
    )

    accepted_event_id = next(row["event_id"] for row in rows if row["outcome"] == "accepted")
    invalid_acknowledgement = client.post(
        f"/api/v1/activity/problems/{accepted_event_id}/acknowledgement"
    )
    assert invalid_acknowledgement.status_code == 422

    attention = client.get("/api/v1/activity", params={"token_id": token_id, "attention": True})
    assert [row["outcome"] for row in attention.json()] == ["denied", "denied"]
    assert client.get("/api/v1/activity", params={"limit": 201}).status_code == 422


def test_token_listing_bulk_loads_scopes_and_agent_names_are_immutable(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    issue_token(client)
    issue_token(client, actor_id="agent:planner", display_name="Planner")
    database = client.app.state.services.identity.database
    statements: list[str] = []
    original_connect = database.connect

    def traced_connect():
        connection = original_connect()
        connection.set_trace_callback(statements.append)
        return connection

    monkeypatch.setattr(database, "connect", traced_connect)
    tokens = client.app.state.services.identity.list_tokens()
    assert len(tokens) == 2
    assert sum("FROM token_scopes" in statement for statement in statements) == 1

    conflicting_name = client.post(
        "/api/v1/agent-tokens",
        json={
            "actor_id": "agent:researcher",
            "display_name": "Renamed by credential",
            "label": "Must fail",
            "scopes": [{"capability": "read", "path_prefix": None}],
        },
    )
    assert conflicting_name.status_code == 409
    assert conflicting_name.json()["error"] == {
        "code": "credential_conflict",
        "message": "That agent ID already has a different display name",
        "details": {"actor_id": "agent:researcher"},
    }
    actors = client.get("/api/v1/actors").json()
    researcher = next(actor for actor in actors if actor["actor_id"] == "agent:researcher")
    assert researcher["display_name"] == "Researcher"


def test_agent_scope_enforcement_conflict_and_reviewable_activity(client: TestClient) -> None:
    private = create_human_document(
        client, title="Private plan", path="projects/private.md", key="private"
    )
    issued = issue_token(client)
    token = issued["token"]

    report_response = client.post(
        "/api/v1/documents",
        headers=bearer(token, "agent-create"),
        json={
            "title": "Research report",
            "content": "# Research\n",
            "path": "agents/research-report.md",
        },
    )
    assert report_response.status_code == 201
    report = report_response.json()
    assert report["created_by"] == "agent:researcher"
    replay = client.post(
        "/api/v1/documents",
        headers=bearer(token, "agent-create"),
        json={
            "title": "Research report",
            "content": "# Research\n",
            "path": "agents/research-report.md",
        },
    )
    assert replay.status_code == 201
    assert replay.json()["document_id"] == report["document_id"]

    outside = client.post(
        "/api/v1/documents",
        headers=bearer(token, "outside-create"),
        json={
            "title": "Outside",
            "content": "not allowed",
            "path": "projects/outside.md",
        },
    )
    assert outside.status_code == 403
    assert outside.json()["error"]["details"] == {
        "capability": "create",
        "path": "projects/outside.md",
    }

    boundary = client.post(
        "/api/v1/documents",
        headers=bearer(token, "boundary-create"),
        json={
            "title": "Boundary",
            "content": "not allowed",
            "path": "agents-private/report.md",
        },
    )
    assert boundary.status_code == 403

    updated = client.patch(
        f"/api/v1/documents/{report['document_id']}",
        headers=bearer(token, "agent-update"),
        json={
            "expected_revision_id": report["current_revision_id"],
            "content": "# Research\n\nAgent revision.\n",
            "summary": "Agent research pass",
        },
    )
    assert updated.status_code == 200

    denied_private = client.patch(
        f"/api/v1/documents/{private['document_id']}",
        headers=bearer(token, "private-update"),
        json={
            "expected_revision_id": private["current_revision_id"],
            "content": "overwrite",
        },
    )
    assert denied_private.status_code == 403

    denied_move = client.post(
        f"/api/v1/documents/{report['document_id']}/move",
        headers=bearer(token, "outside-move"),
        json={
            "expected_revision_id": updated.json()["current_revision_id"],
            "path": "projects/escaped.md",
        },
    )
    assert denied_move.status_code == 403

    stale = client.patch(
        f"/api/v1/documents/{report['document_id']}",
        headers=bearer(token, "agent-stale"),
        json={
            "expected_revision_id": report["current_revision_id"],
            "content": "stale",
        },
    )
    assert stale.status_code == 409
    assert (
        stale.json()["error"]["details"]["current_revision_id"]
        == updated.json()["current_revision_id"]
    )
    current = client.get(f"/api/v1/documents/{report['document_id']}", headers=bearer(token)).json()
    retry = client.patch(
        f"/api/v1/documents/{report['document_id']}",
        headers=bearer(token, "agent-retry"),
        json={
            "expected_revision_id": current["current_revision_id"],
            "content": f"{current['content']}\nMerged after conflict.\n",
            "summary": "Rebased agent revision",
        },
    )
    assert retry.status_code == 200
    history = client.get(
        f"/api/v1/documents/{report['document_id']}/history", headers=bearer(token)
    ).json()
    assert history[0]["actor_id"] == "agent:researcher"
    assert history[0]["operation_id"]
    compared = client.get(
        f"/api/v1/documents/{report['document_id']}/diff",
        headers=bearer(token),
        params={
            "from_revision_id": report["current_revision_id"],
            "to_revision_id": retry.json()["current_revision_id"],
        },
    )
    assert compared.status_code == 200
    assert "Merged after conflict" in compared.json()["unified_diff"]

    activity = client.get("/api/v1/activity", params={"actor_id": "agent:researcher"}).json()
    outcomes = {(event["action"], event["outcome"]) for event in activity}
    assert ("create", "accepted") in outcomes
    assert ("create", "denied") in outcomes
    assert ("update", "denied") in outcomes
    assert ("move", "denied") in outcomes
    assert ("update", "conflict") in outcomes
    summary = client.get(
        "/api/v1/activity/summary",
        params={"actor_id": "agent:researcher"},
    ).json()
    conflict = next(problem for problem in summary["problems"] if problem["category"] == "conflict")
    assert conflict["expected_revision_id"] == report["current_revision_id"]
    assert conflict["current_revision_id"] == updated.json()["current_revision_id"]
    serialized = json.dumps(summary)
    assert token not in serialized
    assert "Agent revision" not in serialized
    assert token not in json.dumps(activity)


def test_destination_paths_are_validated_before_scoped_authorization(client: TestClient) -> None:
    issued = issue_token(client)
    token = issued["token"]

    normalized = client.post(
        "/api/v1/documents",
        headers=bearer(token, "normalized-create"),
        json={
            "title": "Normalized",
            "content": "# Normalized\n",
            "path": "  agents/normalized.md  ",
        },
    )
    assert normalized.status_code == 201
    assert normalized.json()["path"] == "agents/normalized.md"
    document = normalized.json()

    invalid_operation_ids: set[str] = set()
    for key, path in (
        ("absolute-create", "/agents/absolute.md"),
        ("duplicate-slash-create", "agents//duplicate.md"),
    ):
        invalid = client.post(
            "/api/v1/documents",
            headers=bearer(token, key),
            json={"title": "Invalid", "content": "no", "path": path},
        )
        assert invalid.status_code == 422
        assert invalid.json()["error"]["code"] == "invalid_path"
        invalid_operation_ids.add(invalid.headers["X-Operation-ID"])

    moved = client.post(
        f"/api/v1/documents/{document['document_id']}/move",
        headers=bearer(token, "normalized-move"),
        json={
            "expected_revision_id": document["current_revision_id"],
            "path": "  agents/moved.md  ",
        },
    )
    assert moved.status_code == 200
    assert moved.json()["path"] == "agents/moved.md"

    invalid_move = client.post(
        f"/api/v1/documents/{document['document_id']}/move",
        headers=bearer(token, "absolute-move"),
        json={
            "expected_revision_id": moved.json()["current_revision_id"],
            "path": "/agents/moved-again.md",
        },
    )
    assert invalid_move.status_code == 422
    assert invalid_move.json()["error"]["code"] == "invalid_path"

    invalid_duplicate = client.post(
        f"/api/v1/documents/{document['document_id']}/duplicate",
        headers=bearer(token, "absolute-duplicate"),
        json={
            "expected_revision_id": moved.json()["current_revision_id"],
            "path": "/agents/copy.md",
        },
    )
    assert invalid_duplicate.status_code == 422
    assert invalid_duplicate.json()["error"]["code"] == "invalid_path"

    outside = client.post(
        "/api/v1/documents",
        headers=bearer(token, "outside-after-validation"),
        json={"title": "Outside", "content": "no", "path": "projects/outside.md"},
    )
    assert outside.status_code == 403

    activity = client.get("/api/v1/activity", params={"actor_id": "agent:researcher"}).json()
    invalid_operation_ids.update(
        {
            invalid_move.headers["X-Operation-ID"],
            invalid_duplicate.headers["X-Operation-ID"],
        }
    )
    invalid_events = [event for event in activity if event["operation_id"] in invalid_operation_ids]
    assert len(invalid_events) == 4
    assert {(event["outcome"], event["error_code"]) for event in invalid_events} == {
        ("failed", "invalid_path")
    }


def test_destination_authorization_precedes_filesystem_containment(
    client: TestClient, settings: Settings, tmp_path: Path
) -> None:
    outside = tmp_path / "outside"
    outside.mkdir()
    for prefix in ("agents", "projects"):
        parent = settings.workspace_root / prefix
        parent.mkdir(parents=True, exist_ok=True)
        (parent / "linked").symlink_to(outside, target_is_directory=True)

    issued = issue_token(client)
    token = issued["token"]
    denied = client.post(
        "/api/v1/documents",
        headers=bearer(token, "out-of-scope-symlink"),
        json={
            "title": "Denied probe",
            "content": "no",
            "path": "projects/linked/probe.md",
        },
    )
    assert denied.status_code == 403
    assert denied.json()["error"]["code"] == "forbidden"

    invalid = client.post(
        "/api/v1/documents",
        headers=bearer(token, "in-scope-symlink"),
        json={
            "title": "Invalid destination",
            "content": "no",
            "path": "agents/linked/escape.md",
        },
    )
    assert invalid.status_code == 422
    assert invalid.json()["error"]["code"] == "invalid_path"
    assert not (outside / "escape.md").exists()

    operation_ids = {
        denied.headers["X-Operation-ID"],
        invalid.headers["X-Operation-ID"],
    }
    activity = client.get("/api/v1/activity", params={"actor_id": "agent:researcher"}).json()
    events = [event for event in activity if event["operation_id"] in operation_ids]
    assert {(event["outcome"], event["error_code"]) for event in events} == {
        ("denied", "forbidden"),
        ("failed", "invalid_path"),
    }


def test_path_scoped_reads_filter_lists_search_and_unmaterialized_documents(
    client: TestClient,
) -> None:
    visible = create_human_document(
        client, title="Visible", path="agents/visible.md", key="visible"
    )
    create_human_document(client, title="Private", path="projects/private.md", key="private")
    draft = create_human_document(client, title="Draft", path=None, key="draft")
    issued = issue_token(
        client,
        actor_id="agent:limited",
        scopes=[
            {"capability": "read", "path_prefix": "agents"},
            {"capability": "search", "path_prefix": "agents"},
        ],
    )
    token = issued["token"]

    listed = client.get("/api/v1/documents", headers=bearer(token)).json()
    assert [document["document_id"] for document in listed] == [visible["document_id"]]
    searched = client.get("/api/v1/search", headers=bearer(token), params={"q": "Private"})
    assert searched.status_code == 200
    assert searched.json() == []
    assert (
        client.get(f"/api/v1/documents/{draft['document_id']}", headers=bearer(token)).status_code
        == 403
    )
    assert client.get("/api/v1/tags", headers=bearer(token)).status_code == 403


def test_path_scoped_agent_cannot_access_tags_via_organization_snapshot(
    client: TestClient,
) -> None:
    tag_res = client.post(
        "/api/v1/tags",
        json={"name": "Confidential", "color": "#ff0000"},
        headers={"Idempotency-Key": "tag-create-admin"},
    )
    assert tag_res.status_code == 201

    scoped_token = issue_token(
        client,
        actor_id="agent:scopedtag",
        scopes=[
            {"capability": "read", "path_prefix": "agents"},
        ],
    )["token"]

    global_token = issue_token(
        client,
        actor_id="agent:globaltag",
        scopes=[
            {"capability": "read", "path_prefix": None},
        ],
    )["token"]

    assert client.get("/api/v1/tags", headers=bearer(scoped_token)).status_code == 403

    scoped_org = client.get(
        "/api/v1/organization",
        params={"item_type": "tag"},
        headers=bearer(scoped_token),
    )
    assert scoped_org.status_code == 200
    assert scoped_org.json()["items"] == []

    global_org = client.get(
        "/api/v1/organization",
        params={"item_type": "tag"},
        headers=bearer(global_token),
    )
    assert global_org.status_code == 200
    tag_items = global_org.json()["items"]
    assert any(item["name"] == "Confidential" for item in tag_items)


def test_scoped_filters_run_before_pagination_and_intersect_search_authority(
    client: TestClient,
) -> None:
    documents = {
        path: create_human_document(client, title="Needle", path=path, key=f"page-{index}")
        for index, path in enumerate(
            (
                "agents/one.md",
                "projects/private-one.md",
                "agents/research/two.md",
                "agents-private/not-visible.md",
                "agents/other/three.md",
                "projects/private-two.md",
            )
        )
    }
    issued = issue_token(
        client,
        actor_id="agent:paginator",
        display_name="Paginator",
        scopes=[
            {"capability": "read", "path_prefix": "agents"},
            {"capability": "search", "path_prefix": "agents/research"},
        ],
    )
    token_headers = bearer(issued["token"])

    first_page = client.get(
        "/api/v1/documents", headers=token_headers, params={"limit": 2, "offset": 0}
    ).json()
    second_page = client.get(
        "/api/v1/documents", headers=token_headers, params={"limit": 2, "offset": 2}
    ).json()
    listed_ids = {document["document_id"] for document in first_page + second_page}
    assert len(first_page) == 2
    assert listed_ids == {
        documents["agents/one.md"]["document_id"],
        documents["agents/research/two.md"]["document_id"],
        documents["agents/other/three.md"]["document_id"],
    }

    searched = client.get(
        "/api/v1/search",
        headers=token_headers,
        params={"q": "Needle", "limit": 1, "offset": 0},
    )
    assert searched.status_code == 200
    assert [document["document_id"] for document in searched.json()] == [
        documents["agents/research/two.md"]["document_id"]
    ]


def test_trusted_proxy_mode_rejects_spoofed_actor_and_agent_admin_access(
    tmp_path: Path,
) -> None:
    settings = Settings(
        database_path=tmp_path / "database" / "sangam.sqlite3",
        workspace_root=tmp_path / "workspace",
        backup_root=tmp_path / "backups",
        backups_enabled=False,
        frontend_dist=tmp_path / "missing",
        auth_mode="trusted_proxy",
        trusted_identity_header="X-Test-Identity",
        trusted_identity_value="jay@example.com",
        trusted_human_actor_id="human:proxy",
        trusted_human_display_name="Proxy Jay",
    )
    trusted = {"X-Test-Identity": "jay@example.com"}
    with TestClient(create_app(settings)) as client:
        assert client.get("/api/v1/documents").status_code == 401
        assert client.get("/api/v1/documents", headers={"X-Actor": "human:jay"}).status_code == 401
        assert client.get("/api/v1/documents", headers=trusted).status_code == 200
        created = client.post(
            "/api/v1/documents",
            headers={**trusted, "Idempotency-Key": "trusted-create"},
            json={"title": "Trusted", "content": "# Trusted\n"},
        )
        assert created.status_code == 201
        assert created.json()["created_by"] == "human:proxy"
        issued = issue_token(client, trusted_headers=trusted)
        agent_admin = client.get("/api/v1/agent-tokens", headers=bearer(issued["token"]))
        assert agent_admin.status_code == 403


def test_agent_token_metadata_sanitization_rejects_null_bytes_and_control_characters(
    client: TestClient,
) -> None:
    bad_name = client.post(
        "/api/v1/agent-tokens",
        json={
            "actor_id": "agent:badname",
            "display_name": "Agent\x00Bad",
            "label": "Valid label",
            "scopes": [{"capability": "read", "path_prefix": None}],
        },
    )
    assert bad_name.status_code == 422
    assert "Agent display name cannot contain null bytes" in bad_name.json()["error"]["message"]

    bad_label = client.post(
        "/api/v1/agent-tokens",
        json={
            "actor_id": "agent:badlabel",
            "display_name": "Agent Valid",
            "label": "Label\x07Bad",
            "scopes": [{"capability": "read", "path_prefix": None}],
        },
    )
    assert bad_label.status_code == 422
    assert "Token label cannot contain control characters" in bad_label.json()["error"]["message"]


def test_expired_and_malformed_tokens_fail_without_secret_disclosure(client: TestClient) -> None:
    issued = issue_token(client)
    services = client.app.state.services
    with services.documents.database.transaction() as connection:
        connection.execute(
            """
            UPDATE actor_tokens
            SET created_at = '2020-01-01T00:00:00+00:00',
                expires_at = '2021-01-01T00:00:00+00:00'
            WHERE token_id = ?
            """,
            (issued["token_id"],),
        )
    expired = client.get("/api/v1/documents", headers=bearer(issued["token"]))
    assert expired.status_code == 401
    assert "expired" in expired.json()["error"]["message"].lower()

    malformed = client.get(
        "/api/v1/documents", headers={"Authorization": "Bearer definitely-not-a-token"}
    )
    assert malformed.status_code == 401
    assert "definitely-not-a-token" not in malformed.text
    assert malformed.headers["X-Operation-ID"]


def test_extend_and_rotate_expired_agent_token(client: TestClient) -> None:
    issued = issue_token(client)
    raw_token = issued["token"]
    token_id = issued["token_id"]
    services = client.app.state.services
    with services.documents.database.transaction() as connection:
        connection.execute(
            """
            UPDATE actor_tokens
            SET created_at = '2020-01-01T00:00:00+00:00',
                expires_at = '2021-01-01T00:00:00+00:00'
            WHERE token_id = ?
            """,
            (token_id,),
        )
    expired_call = client.get("/api/v1/documents", headers=bearer(raw_token))
    assert expired_call.status_code == 401
    assert "expired" in expired_call.json()["error"]["message"].lower()

    future_expiry = (datetime.now(UTC) + timedelta(days=7)).isoformat()
    update_res = client.patch(
        f"/api/v1/agent-tokens/{token_id}",
        json={
            "expected_version": issued["version"],
            "label": "Extended token",
            "scopes": issued["scopes"],
            "expires_at": future_expiry,
        },
    )
    assert update_res.status_code == 200, update_res.text
    updated_data = update_res.json()
    assert updated_data["label"] == "Extended token"
    assert updated_data["version"] == issued["version"] + 1

    reactivated_call = client.get("/api/v1/documents", headers=bearer(raw_token))
    assert reactivated_call.status_code == 200

    with services.documents.database.transaction() as connection:
        connection.execute(
            """
            UPDATE actor_tokens
            SET expires_at = '2021-01-01T00:00:00+00:00'
            WHERE token_id = ?
            """,
            (token_id,),
        )
    rotated_res = client.post(f"/api/v1/agent-tokens/{token_id}/rotate")
    assert rotated_res.status_code == 200, rotated_res.text
    rotated_data = rotated_res.json()
    assert rotated_data["token_id"] != token_id
    assert rotated_data["rotated_from_token_id"] == token_id
    assert rotated_data["expires_at"] is not None
    assert datetime.fromisoformat(rotated_data["expires_at"]) > datetime.now(UTC)
    assert client.get("/api/v1/documents", headers=bearer(rotated_data["token"])).status_code == 200


def test_list_search_and_document_payloads_are_bounded(tmp_path: Path) -> None:
    settings = Settings(
        database_path=tmp_path / "database" / "sangam.sqlite3",
        workspace_root=tmp_path / "workspace",
        backup_root=tmp_path / "backups",
        backups_enabled=False,
        frontend_dist=tmp_path / "missing",
        max_document_bytes=1_024,
    )
    with TestClient(create_app(settings)) as client:
        created = [
            create_human_document(client, title=f"Document {index}", path=None, key=f"d-{index}")
            for index in range(3)
        ]
        page = client.get("/api/v1/documents", params={"limit": 2, "offset": 1})
        assert page.status_code == 200
        assert len(page.json()) == 2
        assert all("content" not in document for document in page.json())
        assert "content" in client.get(f"/api/v1/documents/{created[0]['document_id']}").json()
        assert client.get("/api/v1/documents", params={"limit": 201}).status_code == 422

        oversized = client.post(
            "/api/v1/documents",
            headers={"Idempotency-Key": "oversized"},
            json={"title": "Too large", "content": "x" * 1_025},
        )
        assert oversized.status_code == 422
        assert oversized.json()["error"]["details"] == {
            "size_bytes": 1_025,
            "max_document_bytes": 1_024,
        }
