from conftest import issue_agent_token
from test_mcp_slice import execute, rpc


def test_html_document_and_publication_lifecycle(client):
    token = issue_agent_token(
        client, capabilities=("read", "search", "create", "update", "publish"), path_prefix="pages"
    )

    def run(code):
        response = execute(client, token, code)
        assert not response.get("isError"), response
        return response["structuredContent"]["output"]

    created = run(
        "await documents_create(title='Lantern proof', content='<h1>Lantern proof</h1>', "
        "content_type='text/html', path='pages/lantern.html', operation_key='create-html')"
    )
    document_id = created["document_id"]
    original = created["created_revision_id"]
    found = run("await documents_search(query='Lantern proof')")
    assert found["items"][0]["content_type"] == "text/html"
    source = run(f"await documents_read(document_id={document_id!r})")
    assert source["content"] == "<h1>Lantern proof</h1>"
    scope_limited = issue_agent_token(client, actor_id="agent:reader", capabilities=("read",))
    publication_code = (
        f"await publications_create(document_id={document_id!r}, revision_id={original!r}, "
        "slug='lantern-proof', access_policy='public', operation_key='publish-html')"
    )
    denied = execute(client, scope_limited, publication_code)
    assert denied["structuredContent"]["error"]["code"] == "forbidden"
    failed = execute(client, token, publication_code + "\n1 / 0", "publish-then-fail")
    assert failed["isError"]
    published = run(f"await publications_get(document_id={document_id!r})")
    evidence = failed["structuredContent"]["writes"][0]
    assert (evidence["outcome"], evidence["resource_type"], evidence["resource_id"]) == (
        "committed",
        "publication",
        published["publication_id"],
    )
    assert run(publication_code) == published
    updated = run(
        f"await documents_update(document_id={document_id!r}, expected_revision_id={original!r}, "
        "content='<h1>Lantern revised</h1>', operation_key='edit-html')"
    )
    revision = updated["current_revision_id"]
    assert revision != original
    assert (
        client.get("/api/v1/publications/lantern-proof/content").json()["revision_id"] == original
    )
    publication_id = published["publication_id"]
    app = rpc(client, token, "present", {"document_id": document_id})
    assert not app.get("isError"), app
    updated_publication = run(
        f"await publications_update(publication_id={publication_id!r}, expected_version=0, "
        f"revision_id={revision!r}, slug='lantern-proof', access_policy='public', "
        "operation_key='update-publication')"
    )
    assert updated_publication["revision_id"] == revision
    stale = execute(
        client,
        token,
        f"await publications_unpublish(publication_id={publication_id!r}, "
        "expected_version=0, operation_key='stale')",
    )
    assert stale["structuredContent"]["error"]["code"] == "revision_conflict"
    withdrawn = run(
        f"await publications_unpublish(publication_id={publication_id!r}, expected_version=1, "
        "operation_key='withdraw')"
    )
    assert not withdrawn["active"]
    assert client.get("/api/v1/publications/lantern-proof/content").status_code == 404
