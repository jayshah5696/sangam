from __future__ import annotations

import uuid

import pytest
from conftest import headers, issue_agent_token
from fastapi.testclient import TestClient


def create(client: TestClient, title: str, path: str | None = None) -> None:
    response = client.post(
        "/api/v1/documents",
        headers=headers(str(uuid.uuid4())),
        json={"title": title, "content": "Body\n", "path": path},
    )
    assert response.status_code == 201, response.text


def titles(
    client: TestClient, name: str, token: str | None = None, **parameters: int | bool
) -> list[str]:
    response = client.get(
        "/api/v1/documents",
        params={"name": name, **parameters},
        headers={"Authorization": f"Bearer {token}"} if token else {},
    )
    assert response.status_code == 200, response.text
    return [document["title"] for document in response.json()]


@pytest.mark.parametrize(
    ("name", "expected"),
    [
        ("budget", ["Budget 100%"]),
        ("  BUDGET  ", ["Budget 100%"]),
        ("finance/", ["Budget 100%"]),
        ("budget 100% finance", ["Budget 100%"]),
        ("%", ["Budget 100%"]),
        ("_", ["snake_case"]),
        ("\\", ["back\\slash"]),
        ("éTUDE", ["Étude"]),
        ("жУРНАЛ", ["Журнал"]),
        ("etude", []),
        ("body", []),
    ],
)
def test_name_filter_matches_literal_text_in_any_case(
    client: TestClient, name: str, expected: list[str]
) -> None:
    create(client, "Budget 100%", "finance/plan.md")
    for title in ("snake_case", "back\\slash", "Étude", "Журнал"):
        create(client, title)

    assert titles(client, name) == expected


def test_name_filter_applies_before_the_page_limit(client: TestClient) -> None:
    create(client, "Wanted old note")
    for index in range(3):
        create(client, f"Recent {index}")

    assert titles(client, "wanted", limit=1) == ["Wanted old note"]
    assert titles(client, "recent", limit=1, offset=1) == ["Recent 1"]
    assert len(titles(client, "")) == 4


def test_name_filter_matches_existing_palette_order(client: TestClient) -> None:
    for index in range(12):
        create(client, f"Note {index}", f"team/{index}.md")
    create(client, "Other", "team/note.md")
    response = client.get("/api/v1/documents", params={"limit": 200})
    assert response.status_code == 200
    documents = response.json()
    for name in ("note", "team/", "other team/"):
        expected = [
            document["title"]
            for document in documents
            if name in f"{document['title']} {document['path'] or ''}".lower()
        ][:8]
        assert titles(client, name, limit=8) == expected


def test_name_filter_keeps_token_path_scope_and_audit(client: TestClient) -> None:
    create(client, "Secret shared name", "private/secret.md")
    create(client, "Secret draft name")
    create(client, "Allowed shared name", "team/allowed.md")
    scoped = issue_agent_token(client, capabilities=("read",), path_prefix="/team/**")
    unreadable = issue_agent_token(
        client, actor_id="agent:writer", capabilities=("create",), path_prefix="/team/**"
    )

    assert titles(client, "name", scoped) == ["Allowed shared name"]
    assert titles(client, "secret", scoped) == []
    assert titles(client, "private/", scoped) == []
    assert titles(client, "name", unreadable) == []

    events = client.get("/api/v1/activity", params={"actor_id": "agent:cli"}).json()
    assert [event["action"] for event in events].count("list") == 3
    refused = client.get(
        "/api/v1/documents",
        params={"name": "secret"},
        headers={"Authorization": "Bearer invalid"},
    )
    assert refused.status_code == 401
