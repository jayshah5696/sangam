#!/usr/bin/env python3
"""Measure the isolated Uvicorn process and verify the effects of an MCP disconnect."""

import asyncio
import os
import re
import sqlite3
import time
from contextlib import asynccontextmanager, closing
from pathlib import Path

import httpx2
from mcp.client.client import Client
from mcp.client.streamable_http import streamable_http_client
from verify_common import api_client, api_url, call, database_path, write_evidence


def cpu_seconds(pid: int) -> float:
    """Read Linux process user and system ticks, including all server threads."""
    fields = Path(f"/proc/{pid}/stat").read_text().rsplit(")", 1)[1].split()
    assert int(os.environ["SANGAM_VERIFY_PID"]) in (pid, int(fields[1]))
    return (int(fields[11]) + int(fields[12])) / os.sysconf("SC_CLK_TCK")


async def measure(pid: int) -> dict[str, float]:
    start = time.monotonic()
    before = cpu_seconds(pid)
    await asyncio.sleep(5)
    used = cpu_seconds(pid) - before
    elapsed = time.monotonic() - start
    return {"seconds": elapsed, "cpu_seconds": used, "percent_of_one_core": 100 * used / elapsed}


def reads(document_id: str) -> int:
    with closing(sqlite3.connect(f"{database_path().as_uri()}?mode=ro", uri=True)) as db:
        return db.execute(
            "SELECT count(*) FROM operation_events "
            "WHERE actor_id = 'agent:idle' AND resource_id = ?",
            (document_id,),
        ).fetchone()[0]


async def main() -> None:
    log = Path(os.environ["SANGAM_VERIFY_RUN_DIR"]) / "sangam.log"
    server = re.search(r"Started server process \[(\d+)\]", log.read_text())
    assert server, "Cannot identify Uvicorn from its startup log"
    pid = int(server[1])
    with api_client() as rest:
        probe = rest.get("/readiness?token=idle-probe-canary")
        assert probe.status_code == 200 and probe.json()["status"] == "ready"
        idle = await measure(pid)
        doc = call(
            rest, "POST", "/documents", {"title": "Idle proof", "content": "one"}, expected=201
        ).json()
        key = call(
            rest,
            "POST",
            "/agent-tokens",
            {
                "actor_id": "agent:idle",
                "display_name": "Idle proof",
                "label": "Disposable",
                "scopes": [{"capability": "read"}],
            },
            expected=201,
        ).json()
        document_id = doc["document_id"]
        uri = f"sangam://document/{document_id}"
        async with httpx2.AsyncClient(
            headers={"Authorization": f"Bearer {key['token']}"}, timeout=20
        ) as http:

            @asynccontextmanager
            async def transport():
                async with streamable_http_client(api_url() + "/mcp", http_client=http) as streams:
                    yield streams[0], streams[1]

            async with (
                Client(transport(), cache=None) as client,
                client.listen(resource_subscriptions=[uri]) as listener,
            ):
                assert listener.honored.resource_subscriptions == [uri]
                initial = reads(document_id)
                subscribed = await measure(pid)
                quiet = reads(document_id)
                updated = call(
                    rest,
                    "PATCH",
                    f"/documents/{document_id}",
                    {
                        "expected_revision_id": doc["current_revision_id"],
                        "content": "two",
                    },
                ).json()
                assert (await asyncio.wait_for(anext(listener), 5)).uri == uri
        notified = reads(document_id)
        final = call(
            rest,
            "PATCH",
            f"/documents/{document_id}",
            {
                "expected_revision_id": updated["current_revision_id"],
                "content": "three",
            },
        ).json()
        await asyncio.sleep(2)
        disconnected = reads(document_id)
    output = log.read_text()
    request = "GET /api/v1/readiness?token=[REDACTED] HTTP/1.1"
    redacted = f'"{request}" 200' in output and "idle-probe-canary" not in output
    clean = "--- Logging error ---" not in output
    report = write_evidence(
        "idle.json",
        {
            "server_pid": pid,
            "idle": idle,
            "subscribed": subscribed,
            "probe_status": probe.status_code,
            "access_request": request if redacted else None,
            "revision_ids": [item["current_revision_id"] for item in (doc, updated, final)],
            "redacted": redacted,
            "logging_ok": clean,
            "notified_uri": uri,
            "agent_reads": {
                "initial": initial,
                "quiet": quiet,
                "notified": notified,
                "after_disconnect": disconnected,
            },
        },
    )
    print(report, report.read_text())
    assert clean and redacted
    assert initial > 0 and initial == quiet < notified == disconnected
    assert max(idle["percent_of_one_core"], subscribed["percent_of_one_core"]) < 2


if __name__ == "__main__":
    asyncio.run(main())
