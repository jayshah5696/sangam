from __future__ import annotations

import time
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import jwt
import pytest
from conftest import issue_agent_token
from cryptography.hazmat.primitives.asymmetric import rsa
from fastapi.testclient import TestClient

from sangam.api import create_app
from sangam.config import Settings
from sangam.errors import AuthenticationError
from sangam.security import CloudflareAccessVerifier


def mutation_headers(key: str, authorization: str | None = None) -> dict[str, str]:
    result = {"Idempotency-Key": key}
    if authorization:
        result["Authorization"] = authorization
    return result


def create_document(
    client: TestClient,
    *,
    title: str,
    content: str,
    key: str,
    path: str | None = None,
    content_type: str = "text/markdown",
) -> dict[str, object]:
    response = client.post(
        "/api/v1/documents",
        headers=mutation_headers(key),
        json={
            "title": title,
            "content": content,
            "path": path,
            "content_type": content_type,
        },
    )
    assert response.status_code == 201, response.text
    return response.json()


def test_html_document_uses_the_normal_revision_materialization_and_reindex_spine(
    client: TestClient, settings: Settings
) -> None:
    html = "<main><h1>Interactive report</h1><script>window.ran = true</script></main>"
    created = create_document(
        client,
        title="Interactive report",
        content=html,
        path="reports/interactive.html",
        content_type="text/html",
        key="create-html",
    )
    assert created["content_type"] == "text/html"
    assert created["trust_level"] == "untrusted"
    assert (settings.workspace_root / "reports" / "interactive.html").read_text() == html

    mismatch = client.post(
        "/api/v1/documents",
        headers=mutation_headers("html-mismatch"),
        json={
            "title": "Wrong suffix",
            "content": html,
            "path": "reports/wrong.md",
            "content_type": "text/html",
        },
    )
    assert mismatch.status_code == 422
    assert mismatch.json()["error"]["code"] == "validation_error"

    imported_path = settings.workspace_root / "imports" / "outside.html"
    imported_path.parent.mkdir(parents=True)
    imported_path.write_text("<p>Imported while stopped</p>", encoding="utf-8")
    report = client.post("/api/v1/reconciliation/scan").json()
    conflict = next(item for item in report["conflicts"] if item["path"] == "imports/outside.html")
    imported = client.post("/api/v1/reconciliation/reindex", json={"path": conflict["path"]}).json()
    assert imported["content_type"] == "text/html"


def test_raw_and_download_return_exact_authenticated_html(client: TestClient) -> None:
    html = "<!doctype html><title>Lesson</title><script>window.lesson = true</script>"
    document = create_document(
        client,
        title="Write-ahead log lesson",
        content=html,
        path="agents/wal-learning.html",
        content_type="text/html",
        key="raw-html-document",
    )

    raw = client.get(f"/api/v1/documents/{document['document_id']}/raw")
    assert raw.status_code == 200
    assert raw.content == html.encode()
    assert raw.headers["content-type"] == "text/html; charset=utf-8"
    assert raw.headers["cache-control"] == "private, no-store"

    downloaded = client.get(f"/api/v1/documents/{document['document_id']}/download")
    assert downloaded.status_code == 200
    assert downloaded.content == html.encode()
    assert downloaded.headers["content-disposition"] == (
        "attachment; filename*=UTF-8''wal-learning.html"
    )


def test_raw_document_obeys_read_scope(client: TestClient) -> None:
    private = create_document(
        client,
        title="Private",
        content="private",
        path="private/note.md",
        key="raw-private-document",
    )
    token = issue_agent_token(
        client,
        actor_id="agent:raw-reader",
        display_name="Raw reader",
        capabilities=("read",),
        path_prefix="public",
    )

    response = client.get(
        f"/api/v1/documents/{private['document_id']}/raw",
        headers={"Authorization": f"Bearer {token}"},
    )
    assert response.status_code == 403


def test_publication_and_trust_share_the_canonical_idempotency_namespace(
    client: TestClient,
) -> None:
    document = create_document(
        client,
        title="Canonical mutations",
        content="<h1>Canonical</h1>",
        content_type="text/html",
        key="canonical-source",
    )
    trusted = client.patch(
        f"/api/v1/documents/{document['document_id']}/trust",
        headers=mutation_headers("shared-phase-four-key"),
        json={"expected_trust_version": 0, "trust_level": "trusted_interactive"},
    )
    assert trusted.status_code == 200

    collision = client.post(
        "/api/v1/publications",
        headers=mutation_headers("shared-phase-four-key"),
        json={
            "document_id": document["document_id"],
            "slug": "canonical-collision",
            "access_policy": "public",
        },
    )
    assert collision.status_code == 409
    assert collision.json()["error"]["code"] == "idempotency_conflict"

    published = client.post(
        "/api/v1/publications",
        headers=mutation_headers("canonical-publication"),
        json={
            "document_id": document["document_id"],
            "slug": "canonical",
            "access_policy": "public",
        },
    )
    assert published.status_code == 201

    with client.app.state.services.documents.database.connection() as connection:
        phase_four_table = connection.execute(
            """
            SELECT 1 FROM sqlite_master
            WHERE type = 'table' AND name = 'phase_four_idempotency_keys'
            """
        ).fetchone()
        rows = connection.execute(
            """
            SELECT operation, resource_type FROM mutation_idempotency_keys
            WHERE idempotency_key IN ('shared-phase-four-key', 'canonical-publication')
            ORDER BY operation
            """
        ).fetchall()
    assert phase_four_table is None
    assert [tuple(row) for row in rows] == [
        ("document_trust", "document"),
        ("publish", "publication"),
    ]


def test_publication_latest_revision_and_explicit_exposure_are_non_enumerable(
    client: TestClient,
) -> None:
    document = create_document(
        client,
        title="Published notes",
        content="# First\n",
        path="published/notes.md",
        key="publish-source",
    )
    first_revision = str(document["current_revision_id"])
    created = client.post(
        "/api/v1/publications",
        headers=mutation_headers("publish-notes"),
        json={"document_id": document["document_id"], "slug": "notes", "access_policy": "public"},
    )
    assert created.status_code == 201, created.text
    publication = created.json()
    assert publication["active"] is True
    assert publication["document_path"] == "published/notes.md"
    listed = client.get("/api/v1/publications").json()
    assert listed[0]["document_path"] == "published/notes.md"

    latest = client.get("/api/v1/publications/notes/content")
    assert latest.status_code == 200
    assert latest.headers["Cache-Control"] == "no-store, max-age=0"
    assert latest.json()["revision_id"] == first_revision
    assert publication["revision_id"] == first_revision

    updated = client.patch(
        f"/api/v1/documents/{document['document_id']}",
        headers=mutation_headers("update-published"),
        json={
            "expected_revision_id": first_revision,
            "content": "# Second\n",
        },
    ).json()
    second_revision = str(updated["current_revision_id"])
    latest = client.get("/api/v1/publications/notes/content").json()
    assert latest["content"] == "# First\n"
    assert latest["revision_id"] == first_revision
    assert latest["is_latest"] is True
    unpublished_draft = client.get(
        "/api/v1/publications/notes/content", params={"revision": second_revision}
    )
    assert unpublished_draft.status_code == 404
    status = client.get(f"/api/v1/publications/by-document/{document['document_id']}").json()
    assert status["revision_id"] == first_revision
    assert status["document_revision_id"] == second_revision

    republished = client.patch(
        f"/api/v1/publications/{publication['publication_id']}",
        headers=mutation_headers("publish-second"),
        json={
            "expected_version": publication["version"],
            "slug": "notes",
            "access_policy": "public",
            "revision_id": second_revision,
        },
    )
    assert republished.status_code == 200, republished.text
    assert republished.json()["revision_id"] == second_revision
    publication = republished.json()
    latest = client.get("/api/v1/publications/notes/content").json()
    assert latest["content"] == "# Second\n"

    hidden = client.get("/api/v1/publications/notes/content", params={"revision": first_revision})
    assert hidden.status_code == 404
    assert hidden.json()["error"]["message"] == "Publication not found"

    exposed = client.post(
        f"/api/v1/publications/{publication['publication_id']}/revisions",
        headers=mutation_headers("expose-first"),
        json={"revision_id": first_revision},
    )
    assert exposed.status_code == 200
    historical = client.get(
        "/api/v1/publications/notes/content", params={"revision": first_revision}
    )
    assert historical.status_code == 200
    assert historical.json()["content"] == "# First\n"
    assert historical.json()["is_latest"] is False


def test_publication_update_keeps_the_pinned_revision_unless_one_is_chosen(
    client: TestClient,
) -> None:
    document = create_document(
        client, title="Pinned", content="# One\n", path="pinned/one.md", key="pin-source"
    )
    other = create_document(client, title="Other", content="# Other\n", key="pin-other")
    publication = client.post(
        "/api/v1/publications",
        headers=mutation_headers("pin-publish"),
        json={"document_id": document["document_id"], "slug": "pinned", "access_policy": "public"},
    ).json()
    client.patch(
        f"/api/v1/documents/{document['document_id']}",
        headers=mutation_headers("pin-edit"),
        json={"expected_revision_id": document["current_revision_id"], "content": "# Two\n"},
    )

    renamed = client.patch(
        f"/api/v1/publications/{publication['publication_id']}",
        headers=mutation_headers("pin-rename"),
        json={
            "expected_version": publication["version"],
            "slug": "pinned-2",
            "access_policy": "public",
        },
    )
    assert renamed.status_code == 200, renamed.text
    assert renamed.json()["revision_id"] == document["current_revision_id"]
    assert client.get("/api/v1/publications/pinned-2/content").json()["content"] == "# One\n"

    foreign = client.patch(
        f"/api/v1/publications/{publication['publication_id']}",
        headers=mutation_headers("pin-foreign"),
        json={
            "expected_version": renamed.json()["version"],
            "slug": "pinned-2",
            "access_policy": "public",
            "revision_id": other["current_revision_id"],
        },
    )
    assert foreign.status_code == 404
    assert client.get("/api/v1/publications/pinned-2/content").json()["content"] == "# One\n"


def test_unlisted_token_rotation_and_unpublish_revoke_access(client: TestClient) -> None:
    document = create_document(
        client,
        title="Quiet link",
        content="# Shared carefully\n",
        key="unlisted-source",
    )
    created = client.post(
        "/api/v1/publications",
        headers=mutation_headers("publish-unlisted"),
        json={
            "document_id": document["document_id"],
            "slug": "quiet-link",
            "access_policy": "unlisted",
        },
    ).json()
    token = created["token"]
    assert token.startswith("sgm_pub_")
    assert client.get("/api/v1/publications/quiet-link/content").status_code == 404
    assert (
        client.get(
            "/api/v1/publications/quiet-link/content",
            headers={"Authorization": f"Sangam-Publication {token}"},
        ).status_code
        == 200
    )

    rotated = client.post(
        f"/api/v1/publications/{created['publication_id']}/rotate-token",
        headers=mutation_headers("rotate-unlisted"),
    ).json()
    replacement = rotated["token"]
    assert replacement != token
    assert (
        client.get(
            "/api/v1/publications/quiet-link/content",
            headers={"Authorization": f"Sangam-Publication {token}"},
        ).status_code
        == 404
    )
    assert (
        client.get(
            "/api/v1/publications/quiet-link/content",
            headers={"Authorization": f"Sangam-Publication {replacement}"},
        ).status_code
        == 200
    )

    unpublished = client.delete(
        f"/api/v1/publications/{created['publication_id']}",
        params={"expected_version": rotated["version"]},
        headers=mutation_headers("unpublish-unlisted"),
    )
    assert unpublished.status_code == 200
    assert unpublished.json()["active"] is False
    assert (
        client.get(
            "/api/v1/publications/quiet-link/content",
            headers={"Authorization": f"Sangam-Publication {replacement}"},
        ).status_code
        == 404
    )


def test_publication_assets_require_policy_revision_and_exact_source_reference(
    client: TestClient, settings: Settings
) -> None:
    asset = settings.workspace_root / "published" / "images" / "chart.svg"
    asset.parent.mkdir(parents=True, exist_ok=True)
    asset.write_text('<svg xmlns="http://www.w3.org/2000/svg"><circle r="4"/></svg>')
    document = create_document(
        client,
        title="Report with chart",
        content="# Report\n\n![Chart](images/chart.svg)\n",
        path="published/report.md",
        key="asset-source",
    )
    publication = client.post(
        "/api/v1/publications",
        headers=mutation_headers("publish-assets"),
        json={
            "document_id": document["document_id"],
            "slug": "asset-report",
            "access_policy": "public",
        },
    )
    assert publication.status_code == 201
    served = client.get(
        "/api/v1/publications/asset-report/asset",
        params={"revision": document["current_revision_id"], "path": "images/chart.svg"},
    )
    assert served.status_code == 200
    assert served.headers["Content-Type"].startswith("image/svg+xml")
    assert b"<circle" in served.content
    assert (
        client.get(
            "/api/v1/publications/asset-report/asset",
            params={"revision": document["current_revision_id"], "path": "not-linked.svg"},
        ).status_code
        == 404
    )
    assert (
        client.get(
            "/api/v1/publications/asset-report/asset",
            params={"revision": document["current_revision_id"], "path": "../../.env"},
        ).status_code
        == 404
    )


def test_publication_asset_path_traversal_prevention(
    client: TestClient, settings: Settings
) -> None:
    secret_file = settings.workspace_root / "secret.txt"
    secret_file.write_text("SUPER_SECRET_TOKEN")

    subfolder_asset = settings.workspace_root / "docs" / "subfolder" / "valid.png"
    subfolder_asset.parent.mkdir(parents=True, exist_ok=True)
    subfolder_asset.write_bytes(b"VALID_IMAGE")

    doc = create_document(
        client,
        title="Subfolder Document",
        content=(
            "# Subfolder Doc\n\n"
            "![Valid](valid.png)\n"
            "![Secret](../../secret.txt)\n"
            "![RootSecret](../secret.txt)\n"
        ),
        path="docs/subfolder/doc.md",
        key="subfolder-doc-key",
    )
    pub = client.post(
        "/api/v1/publications",
        headers=mutation_headers("publish-subfolder-doc"),
        json={
            "document_id": doc["document_id"],
            "slug": "subfolder-doc",
            "access_policy": "public",
        },
    )
    assert pub.status_code == 201
    rev_id = doc["current_revision_id"]

    res_valid = client.get(
        "/api/v1/publications/subfolder-doc/asset",
        params={"revision": rev_id, "path": "valid.png"},
    )
    assert res_valid.status_code == 200
    assert res_valid.content == b"VALID_IMAGE"

    res_secret_1 = client.get(
        "/api/v1/publications/subfolder-doc/asset",
        params={"revision": rev_id, "path": "../../secret.txt"},
    )
    assert res_secret_1.status_code == 404

    res_secret_2 = client.get(
        "/api/v1/publications/subfolder-doc/asset",
        params={"revision": rev_id, "path": "../secret.txt"},
    )
    assert res_secret_2.status_code == 404


def test_linked_documents_stay_private_in_publications_and_previews(client: TestClient) -> None:
    create_document(
        client, title="Draft", content="PRIVATE DRAFT", path="notes/draft.md", key="linked-draft"
    )
    page = create_document(
        client,
        title="Page",
        content='<a href="draft.md">a</a><img src="draft.md?x=.png"><img src="draft.md%3Fx=.png">',
        path="notes/page.html",
        content_type="text/html",
        key="linking-page",
    )
    revision = page["current_revision_id"]
    published = client.post(
        "/api/v1/publications",
        headers=mutation_headers("publish-linking-page"),
        json={"document_id": page["document_id"], "slug": "linking", "access_policy": "public"},
    )
    assert published.status_code == 201
    embedded = client.get("/api/v1/publications/linking/content").json()["interactive_preview"]
    direct = client.post(
        f"/api/v1/documents/{page['document_id']}/trusted-preview",
        params={"revision_id": revision},
    ).json()
    for reference in ("draft.md", "draft.md?x=.png", "draft.md%3Fx=.png"):
        assert (
            client.get(
                "/api/v1/publications/linking/asset",
                params={"revision": revision, "path": reference},
            ).status_code
            == 404
        )
        for grant in (embedded, direct):
            assert (
                client.get(
                    "/api/v1/trusted-previews/asset",
                    params={"path": reference},
                    headers={"Authorization": f"Sangam-Preview {grant['token']}"},
                ).status_code
                == 404
            )


def test_agents_cannot_preview_or_publish_assets_they_cannot_read(
    client: TestClient, settings: Settings
) -> None:
    image = settings.workspace_root / "notes" / "chart.png"
    image.parent.mkdir(parents=True, exist_ok=True)
    image.write_bytes(b"chart")
    page = create_document(
        client,
        title="Page",
        content="<p>No assets</p>",
        path="notes/page.html",
        content_type="text/html",
        key="scoped-asset-page",
    )
    document_id = page["document_id"]
    plain_revision = page["current_revision_id"]

    def bearer(name: str, prefix: str) -> str:
        token = issue_agent_token(
            client,
            actor_id=f"agent:{name}",
            capabilities=("read", "update", "publish"),
            path_prefix=prefix,
        )
        return f"Bearer {token}"

    narrow = bearer("one-file", "notes/page.html")
    wide = bearer("folder", "notes")
    edited = client.patch(
        f"/api/v1/documents/{document_id}",
        headers=mutation_headers("scoped-asset-edit", narrow),
        json={"expected_revision_id": plain_revision, "content": '<img src="chart.png">'},
    )
    assert edited.status_code == 200
    revision = edited.json()["current_revision_id"]

    for authorization, expected in ((narrow, 404), (wide, 200)):
        grant = client.post(
            f"/api/v1/documents/{document_id}/trusted-preview",
            params={"revision_id": revision},
            headers={"Authorization": authorization},
        )
        assert grant.status_code == 200
        asset = client.get(
            "/api/v1/trusted-previews/asset",
            params={"path": "chart.png"},
            headers={"Authorization": f"Sangam-Preview {grant.json()['token']}"},
        )
        assert asset.status_code == expected

    def publish(key: str, authorization: str, revision_id: str) -> Any:
        return client.post(
            "/api/v1/publications",
            headers=mutation_headers(key, authorization),
            json={
                "document_id": document_id,
                "slug": "scoped",
                "access_policy": "public",
                "revision_id": revision_id,
            },
        )

    assert publish("narrow-asset", narrow, revision).status_code == 403
    created = publish("narrow-plain", narrow, plain_revision)
    assert created.status_code == 201
    publication = created.json()
    url = f"/api/v1/publications/{publication['publication_id']}"
    update = {
        "expected_version": publication["version"],
        "slug": "scoped",
        "access_policy": "public",
        "revision_id": revision,
    }
    exposure = {"revision_id": revision}
    assert (
        client.patch(url, headers=mutation_headers("n-update", narrow), json=update).status_code
        == 403
    )
    assert (
        client.post(
            f"{url}/revisions", headers=mutation_headers("n-expose", narrow), json=exposure
        ).status_code
        == 403
    )
    assert (
        client.patch(url, headers=mutation_headers("w-update", wide), json=update).status_code
        == 200
    )


def test_publish_capability_is_path_scoped_and_trust_remains_human_only(client: TestClient) -> None:
    allowed = create_document(
        client,
        title="Agent report",
        content="# Agent report\n",
        path="agents/report.md",
        key="agent-publish-allowed",
    )
    denied = create_document(
        client,
        title="Private report",
        content="# Private report\n",
        path="projects/private.md",
        key="agent-publish-denied",
    )
    issued = client.post(
        "/api/v1/agent-tokens",
        json={
            "actor_id": "agent:publisher",
            "display_name": "Publisher",
            "label": "Publication scope",
            "scopes": [{"capability": "publish", "path_prefix": "agents"}],
        },
    ).json()
    bearer = f"Bearer {issued['token']}"
    published = client.post(
        "/api/v1/publications",
        headers=mutation_headers("agent-publish", bearer),
        json={
            "document_id": allowed["document_id"],
            "slug": "agent-report",
            "access_policy": "public",
        },
    )
    assert published.status_code == 201
    outside = client.post(
        "/api/v1/publications",
        headers=mutation_headers("agent-publish-outside", bearer),
        json={
            "document_id": denied["document_id"],
            "slug": "private-report",
            "access_policy": "public",
        },
    )
    assert outside.status_code == 403

    html = create_document(
        client,
        title="Interactive",
        content="<script>window.ok = true</script>",
        content_type="text/html",
        key="trust-source",
    )
    trust = client.patch(
        f"/api/v1/documents/{html['document_id']}/trust",
        headers=mutation_headers("agent-trust", bearer),
        json={"expected_trust_version": 0, "trust_level": "trusted_interactive"},
    )
    assert trust.status_code == 403


def test_trusted_preview_obeys_read_scope(client: TestClient) -> None:
    allowed = create_document(
        client,
        title="Allowed HTML",
        content="<script>console.log('allowed')</script>",
        path="public/doc.html",
        content_type="text/html",
        key="trusted-preview-allowed-doc",
    )
    denied = create_document(
        client,
        title="Denied HTML",
        content="<script>console.log('denied')</script>",
        path="private/doc.html",
        content_type="text/html",
        key="trusted-preview-denied-doc",
    )
    token = issue_agent_token(
        client,
        actor_id="agent:preview-reader",
        display_name="Preview reader",
        capabilities=("read",),
        path_prefix="public",
    )

    accepted = client.post(
        f"/api/v1/documents/{allowed['document_id']}/trusted-preview",
        params={"revision_id": allowed["current_revision_id"]},
        headers={"Authorization": f"Bearer {token}"},
    )
    assert accepted.status_code == 200

    forbidden = client.post(
        f"/api/v1/documents/{denied['document_id']}/trusted-preview",
        params={"revision_id": denied["current_revision_id"]},
        headers={"Authorization": f"Bearer {token}"},
    )
    assert forbidden.status_code == 403


def test_trusted_preview_uses_message_grant_restrictive_csp_and_live_trust_check(
    client: TestClient, settings: Settings
) -> None:
    image = settings.workspace_root / "interactive" / "preview.png"
    image.parent.mkdir(parents=True, exist_ok=True)
    image.write_bytes(b"trusted-preview-image")
    document = create_document(
        client,
        title="Interactive visualization",
        content=(
            '<script>window.previewRan = true</script><h1>Trusted</h1><img src="preview.png">'
        ),
        path="interactive/visual.html",
        content_type="text/html",
        key="preview-source",
    )
    grant = client.post(
        f"/api/v1/documents/{document['document_id']}/trusted-preview",
        params={"revision_id": document["current_revision_id"]},
    ).json()
    assert grant["token"] not in grant["url"]
    assert "?" not in grant["url"]
    shell = client.get("/trusted-preview/")
    assert "location.hash" not in shell.text
    assert "sangam.preview/grant" in shell.text
    assert shell.headers["Referrer-Policy"] == "no-referrer"
    shell_csp = shell.headers["Content-Security-Policy"]
    assert "frame-ancestors" in shell_csp
    assert "img-src data: blob:" in shell_csp
    assert "script-src 'unsafe-inline' blob:" in shell_csp
    preview_api = "http://127.0.0.1:8000/api/v1/trusted-previews"
    assert f"connect-src {preview_api}/content {preview_api}/asset;" in shell_csp
    assert "'self'" not in shell_csp
    assert client.get("/api/v1/health").headers["X-Content-Type-Options"] == "nosniff"

    rendered = client.get(
        "/api/v1/trusted-previews/content",
        headers={"Authorization": f"Sangam-Preview {grant['token']}", "Origin": "null"},
    )
    assert rendered.status_code == 200
    assert "window.previewRan = true" in rendered.text
    assert "default-src 'none'" in rendered.text
    assert "connect-src 'none'" in rendered.text
    assert rendered.headers["Cache-Control"] == "no-store, max-age=0"
    assert rendered.headers["Access-Control-Allow-Origin"] == "null"
    preview_asset = client.get(
        "/api/v1/trusted-previews/asset",
        params={"path": "preview.png"},
        headers={"Authorization": f"Sangam-Preview {grant['token']}", "Origin": "null"},
    )
    assert preview_asset.status_code == 200
    assert preview_asset.content == b"trusted-preview-image"
    assert preview_asset.headers["Access-Control-Allow-Origin"] == "null"
    assert (
        client.get(
            "/api/v1/trusted-previews/asset",
            params={"path": "not-in-document.png"},
            headers={"Authorization": f"Sangam-Preview {grant['token']}"},
        ).status_code
        == 404
    )

    tampered = grant["token"][:-1] + ("a" if grant["token"][-1] != "a" else "b")
    assert (
        client.get(
            "/api/v1/trusted-previews/content",
            headers={"Authorization": f"Sangam-Preview {tampered}"},
        ).status_code
        == 404
    )

    disabled = client.put(
        "/api/v1/settings/html-javascript",
        json={"expected_version": 1, "enabled": False},
    )
    assert disabled.status_code == 200
    assert (
        client.get(
            "/api/v1/trusted-previews/content",
            headers={"Authorization": f"Sangam-Preview {grant['token']}"},
        ).status_code
        == 404
    )


def test_trusted_preview_cors_is_limited_to_opaque_preview_requests(client: TestClient) -> None:
    preflight = client.options(
        "/api/v1/trusted-previews/content",
        headers={
            "Origin": "null",
            "Access-Control-Request-Method": "GET",
            "Access-Control-Request-Headers": "authorization",
        },
    )
    assert preflight.status_code == 204
    assert preflight.headers["Access-Control-Allow-Origin"] == "null"
    assert preflight.headers["Access-Control-Allow-Methods"] == "GET"
    assert preflight.headers["Access-Control-Allow-Headers"] == "Authorization"

    foreign_origin = client.options(
        "/api/v1/trusted-previews/content",
        headers={
            "Origin": "https://attacker.example",
            "Access-Control-Request-Method": "GET",
            "Access-Control-Request-Headers": "authorization",
        },
    )
    assert foreign_origin.status_code == 400
    assert foreign_origin.headers.get("Access-Control-Allow-Origin") is None

    unsafe_method = client.options(
        "/api/v1/trusted-previews/content",
        headers={
            "Origin": "null",
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "authorization",
        },
    )
    assert unsafe_method.status_code == 400
    assert unsafe_method.headers.get("Access-Control-Allow-Origin") is None

    unrelated = client.options(
        "/api/v1/health",
        headers={
            "Origin": "null",
            "Access-Control-Request-Method": "GET",
            "Access-Control-Request-Headers": "authorization",
        },
    )
    assert unrelated.status_code == 400
    assert unrelated.headers.get("Access-Control-Allow-Origin") is None


def test_private_publication_requires_trusted_proxy_identity(tmp_path: Path) -> None:
    settings = Settings(
        database_path=tmp_path / "database" / "sangam.sqlite3",
        workspace_root=tmp_path / "workspace",
        backup_root=tmp_path / "backups",
        backups_enabled=False,
        frontend_dist=tmp_path / "missing",
        auth_mode="trusted_proxy",
        trusted_identity_header="X-Test-Identity",
        trusted_identity_value="jay@example.com",
    )
    trusted = {"X-Test-Identity": "jay@example.com"}
    with TestClient(create_app(settings)) as client:
        document_response = client.post(
            "/api/v1/documents",
            headers={**trusted, "Idempotency-Key": "private-source"},
            json={"title": "Private", "content": "# Private\n"},
        )
        assert document_response.status_code == 201
        document = document_response.json()
        publication = client.post(
            "/api/v1/publications",
            headers={**trusted, "Idempotency-Key": "private-publication"},
            json={
                "document_id": document["document_id"],
                "slug": "private",
                "access_policy": "private",
            },
        )
        assert publication.status_code == 201
        assert client.get("/api/v1/publications/private/content").status_code == 404
        assert (
            client.get("/api/v1/publications/private/content", headers=trusted).status_code == 200
        )


def test_expired_preview_grant_is_not_retrievable(client: TestClient, monkeypatch) -> None:
    document = create_document(
        client,
        title="Expiring",
        content="<script>window.expiring = true</script>",
        content_type="text/html",
        key="expiring-source",
    )
    client.patch(
        f"/api/v1/documents/{document['document_id']}/trust",
        headers=mutation_headers("trust-expiring"),
        json={"expected_trust_version": 0, "trust_level": "trusted_interactive"},
    )
    grant = client.post(
        f"/api/v1/documents/{document['document_id']}/trusted-preview",
        params={"revision_id": document["current_revision_id"]},
    ).json()
    monkeypatch.setattr(time, "time", lambda: 4_000_000_000)
    expired = client.get(
        "/api/v1/trusted-previews/content",
        headers={"Authorization": f"Sangam-Preview {grant['token']}"},
    )
    assert expired.status_code == 404


def test_cloudflare_access_verifier_checks_signature_issuer_audience_and_email(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    private_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    verifier = CloudflareAccessVerifier(
        team_domain="https://team.cloudflareaccess.com",
        audience="sangam-audience",
        allowed_email="jay@example.com",
    )

    class SigningKey:
        key = private_key.public_key()

    monkeypatch.setattr(verifier.jwks, "get_signing_key_from_jwt", lambda _token: SigningKey())
    now = datetime.now(UTC)

    def token(email: str, audience: str = "sangam-audience") -> str:
        return jwt.encode(
            {
                "iss": "https://team.cloudflareaccess.com",
                "aud": [audience],
                "email": email,
                "iat": now,
                "exp": now + timedelta(minutes=5),
            },
            private_key,
            algorithm="RS256",
        )

    assert verifier.verify(token("jay@example.com")) == "jay@example.com"
    with pytest.raises(AuthenticationError):
        verifier.verify(token("intruder@example.com"))
    with pytest.raises(AuthenticationError):
        verifier.verify(token("jay@example.com", audience="wrong-audience"))


def test_cloudflare_access_mode_maps_verified_assertion_to_local_human(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    verified: list[str] = []

    class FakeVerifier:
        def __init__(self, **_settings: str) -> None:
            pass

        def verify(self, raw_token: str) -> str:
            if raw_token != "verified-access-jwt":
                raise AuthenticationError("invalid")
            verified.append(raw_token)
            return "jay@example.com"

    monkeypatch.setattr("sangam.application.CloudflareAccessVerifier", FakeVerifier)
    settings = Settings(
        database_path=tmp_path / "database" / "sangam.sqlite3",
        workspace_root=tmp_path / "workspace",
        backup_root=tmp_path / "backups",
        backups_enabled=False,
        frontend_dist=tmp_path / "missing",
        auth_mode="cloudflare_access",
        cloudflare_access_team_domain="https://team.cloudflareaccess.com",
        cloudflare_access_audience="audience",
        cloudflare_access_email="jay@example.com",
    )
    with TestClient(create_app(settings)) as client:
        assert client.get("/api/v1/documents").status_code == 401
        accepted = client.get(
            "/api/v1/documents",
            headers={"Cf-Access-Jwt-Assertion": "verified-access-jwt"},
        )
        assert accepted.status_code == 200
        assert verified == ["verified-access-jwt"]


def test_published_evidence_drawer_lifecycle_and_privacy(client: TestClient) -> None:
    private_source = create_document(
        client,
        title="Internal Research Notes",
        content="# Internal Data\nFound experimental evidence in lab logs.\n",
        key="create-private-source",
    )
    public_source = create_document(
        client,
        title="Public Reference Document",
        content="# Reference Material\nStandard benchmark established in 2024.\n",
        key="create-public-source",
    )
    client.post(
        "/api/v1/publications",
        headers=mutation_headers("publish-public-source"),
        json={
            "document_id": public_source["document_id"],
            "slug": "benchmark-reference",
            "access_policy": "public",
        },
    )

    article = create_document(
        client,
        title="Comprehensive Analysis",
        content="# Findings\nThe experiments confirm our initial thesis.\n",
        key="create-analysis-article",
    )

    evidence = [
        {
            "id": "ev_1",
            "claim": "The experiment is reproducible",
            "selected_text": "Found experimental evidence in lab logs.",
            "note": "Laboratory run #42 verified with high precision.",
            "source_title": "Internal Research Notes",
            "source_document_id": private_source["document_id"],
            "pinned_revision_id": private_source["current_revision_id"],
        },
        {
            "id": "ev_2",
            "claim": "Follows standard benchmark protocols",
            "selected_text": "Standard benchmark established in 2024.",
            "note": "Reference baseline methodology.",
            "source_title": "Public Reference Document",
            "source_document_id": public_source["document_id"],
            "pinned_revision_id": public_source["current_revision_id"],
        },
    ]

    pub_response = client.post(
        "/api/v1/publications",
        headers=mutation_headers("publish-article-with-evidence"),
        json={
            "document_id": article["document_id"],
            "slug": "comprehensive-analysis",
            "access_policy": "public",
            "evidence": evidence,
        },
    )
    assert pub_response.status_code == 201
    pub_data = pub_response.json()
    assert len(pub_data["evidence"]) == 2

    ev1 = next(item for item in pub_data["evidence"] if item["id"] == "ev_1")
    assert ev1["source_is_public"] is False
    assert ev1["source_slug"] is None
    assert ev1["source_title"] == "Internal Research Notes"
    assert ev1["selected_text"] == "Found experimental evidence in lab logs."

    ev2 = next(item for item in pub_data["evidence"] if item["id"] == "ev_2")
    assert ev2["source_is_public"] is True
    assert ev2["source_slug"] == "benchmark-reference"

    content_resp = client.get("/api/v1/publications/comprehensive-analysis/content")
    assert content_resp.status_code == 200
    content_data = content_resp.json()
    assert len(content_data["evidence"]) == 2
    assert content_data["evidence"][0]["claim"] == "The experiment is reproducible"

    updated_evidence = [
        {
            "id": "ev_1",
            "claim": "The experiment is reproducible across 3 trials",
            "selected_text": "Found experimental evidence in lab logs.",
            "note": "Updated after multi-trial replication.",
            "source_title": "Internal Research Notes",
            "source_document_id": private_source["document_id"],
            "pinned_revision_id": private_source["current_revision_id"],
        }
    ]
    update_resp = client.patch(
        f"/api/v1/publications/{pub_data['publication_id']}",
        headers=mutation_headers("update-article-evidence"),
        json={
            "expected_version": pub_data["version"],
            "slug": "comprehensive-analysis",
            "access_policy": "public",
            "evidence": updated_evidence,
        },
    )
    assert update_resp.status_code == 200
    updated_pub = update_resp.json()
    assert len(updated_pub["evidence"]) == 1
    assert updated_pub["evidence"][0]["claim"] == "The experiment is reproducible across 3 trials"

    refetched = client.get("/api/v1/publications/comprehensive-analysis/content").json()
    assert len(refetched["evidence"]) == 1
    assert refetched["evidence"][0]["claim"] == "The experiment is reproducible across 3 trials"
