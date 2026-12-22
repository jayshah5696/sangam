import asyncio
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from contextlib import asynccontextmanager, suppress
from unittest.mock import AsyncMock

import pytest
from conftest import headers, issue_agent_token
from mcp.server.context import ServerRequestContext
from mcp.types import SubscriptionFilter, SubscriptionsListenRequestParams
from starlette.requests import Request

from sangam.db import Database, DatabasePoll
from sangam.mcp_events import ResourceSubscriptions
from sangam.mcp_models import CreateProposal

URI = "sangam://document/abc"


def database_with_items(tmp_path):
    database = Database(tmp_path / "test.sqlite")
    with database.transaction() as conn:
        conn.execute("CREATE TABLE items (id INTEGER)")
    return database


def insert_item(database):
    with database.transaction() as conn:
        conn.execute("INSERT INTO items VALUES (1)")


@asynccontextmanager
async def listening(subscriptions, uri=URI, token=""):
    """Run one listen request and queue every notification after the acknowledgement."""
    sent = asyncio.Queue()
    session = AsyncMock()
    session.send_notification.side_effect = lambda *args, **kwargs: sent.put_nowait(args)
    params = SubscriptionsListenRequestParams(
        notifications=SubscriptionFilter(resource_subscriptions=[uri])
    )
    ctx = ServerRequestContext(
        session=session,
        lifespan_context=None,
        protocol_version="2026-07-28",
        method="subscriptions/listen",
        request_id=1,
        params=params.model_dump(by_alias=True),
        request=Request(
            {"type": "http", "headers": [(b"authorization", f"Bearer {token}".encode())]}
        ),
    )
    task = asyncio.create_task(subscriptions(ctx, AsyncMock()))
    try:
        await asyncio.wait_for(sent.get(), 3)
        yield task, sent
    finally:
        task.cancel()
        with suppress(asyncio.CancelledError):
            await task


def test_idle_workers_do_not_reopen_sqlite(client, monkeypatch):
    database = client.app.state.services.documents.database
    connect = database.connect
    calls = []

    def counted_connect():
        calls.append(threading.current_thread().name)
        return connect()

    time.sleep(0.7)
    monkeypatch.setattr(database, "connect", counted_connect)
    time.sleep(1.1)
    assert not calls


def test_poll_tracks_commits_during_reads_and_rechecks_external_changes(tmp_path):
    database = Database(tmp_path / "test.sqlite")
    poll = DatabasePoll(database)
    assert poll.due()
    with database.transaction() as conn:
        conn.execute("CREATE TABLE items (id INTEGER)")
        conn.execute("INSERT INTO items VALUES (1)")
        assert not poll.due()
    assert poll.due()
    with database.transaction() as conn:
        conn.execute("SELECT * FROM items").fetchall()
    assert not poll.due()
    poll.deadline = 0
    assert poll.due()


def test_commit_listeners_hear_only_committed_row_changes(tmp_path):
    database = database_with_items(tmp_path)
    heard = []
    unsubscribe = database.subscribe(lambda: heard.append(True))
    with database.transaction() as conn:
        conn.execute("INSERT INTO items VALUES (1)")
        with database.transaction():
            pass
        assert not heard
    assert len(heard) == 1
    with database.transaction() as conn:
        conn.execute("SELECT * FROM items").fetchall()
    with pytest.raises(RuntimeError, match="abort"), database.transaction() as conn:
        conn.execute("INSERT INTO items VALUES (2)")
        raise RuntimeError("abort")
    assert len(heard) == 1
    unsubscribe()
    unsubscribe()
    insert_item(database)
    assert len(heard) == 1


def test_failing_commit_listener_does_not_break_the_write_or_other_listeners(tmp_path):
    database = database_with_items(tmp_path)
    loop = asyncio.new_event_loop()
    loop.close()
    heard = []
    database.subscribe(lambda: loop.call_soon_threadsafe(heard.clear))
    database.subscribe(lambda: heard.append(True))
    insert_item(database)
    assert heard == [True]
    with database.connection() as conn:
        assert conn.execute("SELECT count(*) FROM items").fetchone()[0] == 1


def test_commit_listeners_can_change_while_another_thread_commits(tmp_path):
    database = database_with_items(tmp_path)
    stop = threading.Event()

    def churn():
        while not stop.is_set():
            database.subscribe(lambda: None)()

    with ThreadPoolExecutor(1) as pool:
        churning = pool.submit(churn)
        try:
            for _ in range(50):
                insert_item(database)
        finally:
            stop.set()
        churning.result(timeout=5)


def test_subscription_is_prompt_idle_and_unsubscribes_on_cancel(tmp_path):
    async def scenario():
        database = database_with_items(tmp_path)
        read_count = 0

        def read(token, uri):
            nonlocal read_count
            read_count += 1
            return {"version": read_count}

        subscriptions = ResourceSubscriptions(read, database)
        async with listening(subscriptions) as (_, sent):
            await asyncio.sleep(1.1)
            assert read_count == 1
            await asyncio.to_thread(insert_item, database)
            await asyncio.wait_for(sent.get(), 0.5)
            assert read_count == 2
        assert subscriptions.active == 0
        assert not database._listeners
        assert asyncio.all_tasks() == {asyncio.current_task()}

    asyncio.run(scenario())


@pytest.mark.parametrize("racing_read", [1, 2], ids=["initial snapshot", "later snapshot"])
def test_commit_during_a_snapshot_is_delivered(tmp_path, racing_read):
    async def scenario():
        database = database_with_items(tmp_path)
        version = 0
        read_count = 0

        def change():
            nonlocal version
            version += 1
            insert_item(database)

        def read(token, uri):
            nonlocal read_count
            read_count += 1
            seen = version
            if read_count == racing_read:
                change()
            return {"version": seen}

        async with listening(ResourceSubscriptions(read, database)) as (_, sent):
            if racing_read == 2:
                await asyncio.to_thread(change)
                await asyncio.wait_for(sent.get(), 1)
            await asyncio.wait_for(sent.get(), 1)
            assert version == racing_read

    asyncio.run(scenario())


def test_a_burst_of_commits_shares_snapshots(tmp_path):
    async def scenario():
        database = database_with_items(tmp_path)
        read_count = 0

        def read(token, uri):
            nonlocal read_count
            read_count += 1
            return {"version": read_count}

        def burst():
            for _ in range(200):
                insert_item(database)

        async with listening(ResourceSubscriptions(read, database)):
            started = time.monotonic()
            await asyncio.to_thread(burst)
            elapsed = time.monotonic() - started
            await asyncio.sleep(1)
            assert 1 < read_count <= 3 + elapsed * 4

    asyncio.run(scenario())


def test_revoked_token_closes_the_stream_and_unsubscribes(client):
    runtime = client.app.state.mcp_runtime
    database = runtime.state.database
    token = issue_agent_token(client)
    token_id = token.removeprefix("sgm_").partition(".")[0]
    subscriptions = ResourceSubscriptions(runtime.read_resource, database)
    listening_before = len(database._listeners)

    async def scenario():
        async with listening(subscriptions, "sangam://skill/builtin:sangam", token) as (task, _):
            response = await asyncio.to_thread(client.delete, f"/api/v1/agent-tokens/{token_id}")
            assert response.status_code == 200
            await asyncio.wait_for(asyncio.shield(task), 1)
            assert len(database._listeners) == listening_before
            assert subscriptions.active == 0

    asyncio.run(scenario())


def test_resource_snapshots_do_not_wake_their_own_listener(client):
    runtime = client.app.state.mcp_runtime
    token = issue_agent_token(client, capabilities=("read", "search", "update"))
    document = client.post(
        "/api/v1/documents",
        headers=headers("quiet-document"),
        json={"title": "Quiet", "path": "quiet.md", "content": "# Quiet"},
    ).json()
    principal = runtime.principal(token)
    runtime.state.begin(principal, "quiet", "hash", capacity=True)
    proposal = runtime.proposals.invoke(
        principal,
        CreateProposal(
            document_id=document["document_id"],
            expected_revision_id=document["current_revision_id"],
            content="# Suggested",
            summary="Quiet proof",
            operation_key="quiet-proposal",
        ),
        "quiet",
    )
    workspace = runtime.state.open(principal, document["document_id"])
    uris = [
        f"sangam://document/{document['document_id']}",
        f"sangam://workspace/{workspace['workspace_id']}",
        f"sangam://proposal/{proposal['proposal_id']}",
        "sangam://execution/quiet",
        "sangam://skill/builtin:sangam",
    ]
    for uri in uris:
        runtime.read_resource(token, uri)
    heard = []
    unsubscribe = runtime.state.database.subscribe(lambda: heard.append(True))
    try:
        for uri in uris:
            runtime.read_resource(token, uri)
            time.sleep(0.2)
            assert not heard, uri
    finally:
        unsubscribe()


def test_unchanged_skill_snapshot_does_not_trigger_another_poll(client):
    runtime = client.app.state.mcp_runtime
    token = issue_agent_token(client)
    uri = "sangam://skill/builtin:sangam"
    first = runtime.read_resource(token, uri)
    poll = DatabasePoll(runtime.state.database)
    assert poll.due()
    assert runtime.read_resource(token, uri) == first
    assert not poll.due()
