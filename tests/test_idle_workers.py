import asyncio
import threading
import time
from unittest.mock import AsyncMock

import pytest
from conftest import issue_agent_token
from mcp.server.context import ServerRequestContext
from mcp.types import SubscriptionFilter, SubscriptionsListenRequestParams
from starlette.requests import Request

from sangam.db import Database, DatabasePoll
from sangam.mcp_events import ResourceSubscriptions


def test_idle_workers_stay_under_two_percent_of_one_core_without_sqlite_reads(client, monkeypatch):
    """Measure CPU across all app threads after the initial queue scans finish."""
    database = client.app.state.services.documents.database
    connect = database.connect
    calls = []

    def counted_connect():
        calls.append(threading.current_thread().name)
        return connect()

    time.sleep(0.7)
    monkeypatch.setattr(database, "connect", counted_connect)
    wall_start = time.monotonic()
    cpu_start = time.process_time()
    time.sleep(3)
    cpu_seconds = time.process_time() - cpu_start
    elapsed = time.monotonic() - wall_start
    cpu_share = cpu_seconds / elapsed
    print(f"Idle CPU {cpu_share:.2%} of one core over {elapsed:.2f}s, SQLite opens {len(calls)}")
    assert not calls
    assert cpu_share < 0.02, f"Idle workers used {cpu_share:.2%} of one core"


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


def test_unchanged_skill_snapshot_does_not_trigger_another_poll(client):
    runtime = client.app.state.mcp_runtime
    token = issue_agent_token(client)
    uri = "sangam://skill/builtin:sangam"
    first = runtime.read_resource(token, uri)
    poll = DatabasePoll(runtime.state.database)
    assert poll.due()
    assert runtime.read_resource(token, uri) == first
    assert not poll.due()


def test_idle_subscription_skips_reads_and_releases_monitor_on_cancel(tmp_path):
    async def scenario():
        database = Database(tmp_path / "test.sqlite")
        read_count = 0

        def read(token, uri):
            nonlocal read_count
            read_count += 1
            return {"version": read_count}

        subscriptions = ResourceSubscriptions(read, database)
        sent = asyncio.Queue()
        session = AsyncMock()
        session.send_notification.side_effect = lambda *args, **kwargs: sent.put_nowait(args)
        params = SubscriptionsListenRequestParams(
            notifications=SubscriptionFilter(resource_subscriptions=["sangam://document/abc"])
        )
        ctx = ServerRequestContext(
            session=session,
            lifespan_context=None,
            protocol_version="2026-07-28",
            method="subscriptions/listen",
            request_id=1,
            params=params.model_dump(by_alias=True),
            request=Request({"type": "http", "headers": []}),
        )
        task = asyncio.create_task(subscriptions(ctx, AsyncMock()))
        try:
            await asyncio.wait_for(sent.get(), 3)
            await asyncio.sleep(1.1)
            assert read_count == 1
            with database.transaction() as conn:
                conn.execute("CREATE TABLE items (id INTEGER)")
                conn.execute("INSERT INTO items VALUES (1)")
            await asyncio.wait_for(sent.get(), 3)
            assert read_count == 2
        finally:
            task.cancel()
            with pytest.raises(asyncio.CancelledError):
                await task
        assert subscriptions.active == 0
        assert asyncio.all_tasks() == {asyncio.current_task()}

    asyncio.run(scenario())
