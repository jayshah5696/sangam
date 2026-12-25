from __future__ import annotations

import gzip
from collections.abc import Iterator

import pytest
from conftest import headers
from fastapi.testclient import TestClient
from test_pdf_research import import_pdf, text_pdf

from sangam.api import create_app
from sangam.config import Settings

SCRIPT = "export const value = 1;\n" * 200


@pytest.fixture
def web(settings: Settings, tmp_path) -> Iterator[TestClient]:
    dist = tmp_path / "frontend"
    (dist / "assets").mkdir(parents=True)
    (dist / "index.html").write_text("<!doctype html><title>Sangam</title>")
    (dist / "bootstrap.js").write_text(SCRIPT)
    (dist / "assets" / "main-abc12345.js").write_text(SCRIPT)
    settings.frontend_dist = dist
    with TestClient(create_app(settings)) as client:
        yield client


def raw(client: TestClient, path: str, **request_headers: str):
    with client.stream("GET", path, headers=request_headers) as response:
        return response, b"".join(response.iter_raw())


def test_assets_are_compressed_and_cached_forever(web: TestClient) -> None:
    path = "/assets/main-abc12345.js"
    response, body = raw(web, path, **{"Accept-Encoding": "gzip"})
    assert response.headers["content-encoding"] == "gzip"
    assert response.headers["cache-control"] == "public, max-age=31536000, immutable"
    assert "Accept-Encoding" in response.headers["vary"]
    assert gzip.decompress(body).decode() == SCRIPT
    revalidated, _ = raw(web, path, **{"If-None-Match": response.headers["etag"]})
    assert revalidated.status_code == 304

    plain, body = raw(web, path, **{"Accept-Encoding": "identity"})
    assert "content-encoding" not in plain.headers
    assert body.decode() == SCRIPT


def test_only_pages_revalidate_so_a_reload_does_not_wait_for_root_scripts(web: TestClient) -> None:
    assert web.get("/documents/any").headers["cache-control"] == "no-cache"
    assert "cache-control" not in web.get("/bootstrap.js").headers
    assert "immutable" not in web.get("/assets/missing.js").headers.get("cache-control", "")


def test_api_lists_compress_but_validated_documents_and_pdf_ranges_do_not(web: TestClient) -> None:
    created = web.post(
        "/api/v1/documents",
        json={"title": "Large", "content": "wording " * 1000},
        headers=headers("delivery-large"),
    ).json()
    for index in range(3):
        web.post(
            "/api/v1/documents",
            json={"title": f"Small {index}", "content": "x"},
            headers=headers(f"delivery-{index}"),
        )
    accept = {"Accept-Encoding": "gzip"}
    listing, body = raw(web, "/api/v1/documents", **accept)
    assert listing.headers["content-encoding"] == "gzip"
    assert b"Small 2" in gzip.decompress(body)

    document, body = raw(web, f"/api/v1/documents/{created['document_id']}", **accept)
    assert "content-encoding" not in document.headers
    assert not document.headers["etag"].startswith("W/")
    assert len(body) == int(document.headers["content-length"])

    pdf = import_pdf(web, content=text_pdf("range bytes"), key="delivery-pdf").json()
    part, body = raw(web, f"/api/v1/pdfs/{pdf['document_id']}/content", Range="bytes=0-4", **accept)
    assert (part.status_code, body) == (206, b"%PDF-")
    assert "content-encoding" not in part.headers
