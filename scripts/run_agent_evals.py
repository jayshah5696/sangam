"""Compare the workspace agent with the fixed chat tools on what an owner really asks.

Both variants run this checkout end to end over HTTP, in YOLO mode, against a fresh
seeded workspace for each trial. The browser is simulated: it approves nothing by itself,
returns stored effect results, and applies screen changes to a small state.

    uv run python scripts/run_agent_evals.py --trials 3
    uv run python scripts/run_agent_evals.py --only rename-everywhere --variant agent --verbose
"""

from __future__ import annotations

import argparse
import json
import logging
import statistics
import sys
import tempfile
import time
import traceback
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import UTC, datetime, timedelta
from itertools import product
from pathlib import Path
from typing import Any

from evals.agent_tasks import TASKS, Outcome, Task
from evals.agent_tasks_held_out import FILLER_COUNT, HELD_OUT, ZEBRA_EVERY
from evals.agent_workspace import seed_workspace
from fastapi.testclient import TestClient
from run_chat_evals import resolve_api_key

from sangam.api import create_app
from sangam.config import Settings

VARIANTS = {"agent": True, "tools": False}
COLOR_KEYS = {
    "appBg",
    "surface",
    "surfaceSoft",
    "text",
    "muted",
    "line",
    "sidebar",
    "sidebarText",
    "accent",
}
THEMES = ["midnight", "river", "parchment", "cobalt-dark", "cobalt-light", "moss-dark"]


def local_afternoon() -> str:
    """A zone where it is about 15:00 now, so "today" and "yesterday" never sit on an edge."""
    offset = (15 - datetime.now(UTC).hour + 12) % 24 - 12
    return f"Etc/GMT{-offset:+d}" if offset else "Etc/UTC"


class Browser:
    """The part of the page the chat talks to: effect results and the screen."""

    def __init__(self, client: TestClient) -> None:
        self.client = client
        self.calls: list[dict[str, Any]] = []
        self.screen: dict[str, Any] = {
            "page": "/chat",
            "theme": "parchment",
            "ui_font": "system",
            "ui_density": "default",
            "editor_size": "default",
            "editor_mode": "edit",
            "left_sidebar": True,
            "right_sidebar": True,
            "right_tab": "properties",
        }

    def answer(self, name: str, arguments: dict[str, Any]) -> dict[str, Any]:
        if name == "control_screen":
            return self._change_screen(arguments)
        effect = self.client.get(f"/api/v1/chat/effects/{arguments['effect_id']}").json()
        if effect["status"] == "completed":
            return {**effect["result"], "approved": True}
        if effect["status"] == "pending_approval":
            decided = self.client.post(
                f"/api/v1/chat/effects/{effect['effect_id']}/decision",
                json={"verdict": "approve", "argument_digest": effect["argument_digest"]},
            ).json()
            return dict(decided["client_result"])
        return {"approved": False, "error": f"Effect is {effect['status']}"}

    def _change_screen(self, arguments: dict[str, Any]) -> dict[str, Any]:
        self.calls.append(arguments)
        problem = None
        for name, value in arguments.items():
            if name == "open_path":
                self.screen["page"] = value
            elif name == "custom_theme_json":
                theme = json.loads(value)
                if theme["base"] in THEMES and set(theme["colors"]) <= COLOR_KEYS:
                    self.screen["theme"] = "custom"
                else:
                    problem = f"base is one of {THEMES}; color keys are {sorted(COLOR_KEYS)}"
            elif name == "theme" and value not in THEMES:
                problem = f"There is no theme named {value}"
            else:
                self.screen[name] = value
        return {
            "ok": problem is None,
            **({"error": problem} if problem else {}),
            **self.screen,
            "available_themes": [{"id": theme} for theme in THEMES],
        }


def add_filler(client: TestClient) -> None:
    """Enough documents that one page of results is not the whole answer."""
    for number in range(FILLER_COUNT):
        animal = "zebra" if number % ZEBRA_EVERY == 0 else "horse"
        client.post(
            "/api/v1/documents",
            json={
                "title": f"Field note {number}",
                "path": f"field/{number}.md",
                "content": f"# Field note {number}\n\nWe saw a {animal} near the river.\n",
            },
            headers={"Idempotency-Key": f"filler-{number}"},
        ).raise_for_status()


def snapshot(client: TestClient) -> dict[str, dict[str, Any]]:
    listed: list[dict[str, Any]] = []
    while len(listed) % 200 == 0:
        page = client.get(
            "/api/v1/documents",
            params={"include_deleted": True, "limit": 200, "offset": len(listed)},
        ).json()
        listed.extend(page)
        if not page:
            break
    documents = {}
    for summary in listed:
        document_id = summary["document_id"]
        current = client.get(f"/api/v1/documents/{document_id}")
        full = current.json() if current.status_code == 200 else {**summary, "content": ""}
        documents[document_id] = {
            key: full.get(key)
            for key in ("title", "path", "content", "deleted", "category", "tags")
        }
    return documents


def converse(
    client: TestClient, browser: Browser, task: Task, opened: dict[str, Any] | None, zone: str
) -> tuple[list[str], bool, str]:
    """Send the task's messages and answer the page's part until the assistant stops."""
    thread_id: str | None = None
    answers: list[str] = []
    asked = False
    for text in task.messages:
        context = client.post(
            "/api/v1/chat/contexts",
            json={
                "entry_point": "document" if opened else "workspace",
                "document_id": opened["document_id"] if opened else None,
                "revision_id": opened["current_revision_id"] if opened else None,
                "selected_text": task.selection,
                "timezone": zone,
            },
        )
        context.raise_for_status()
        headers = {"X-Sangam-Context-ID": context.json()["context_id"]}
        message = {
            "content": [{"type": "input_text", "text": text}],
            "attachments": [],
            "inference_options": {},
        }
        request: dict[str, Any] = {"type": "threads.create", "params": {"input": message}}
        if thread_id is not None:
            request = {
                "type": "threads.add_user_message",
                "params": {"thread_id": thread_id, "input": message},
            }
        said = ""
        for _round in range(12):
            response = client.post("/api/v1/chatkit", json=request, headers=headers)
            response.raise_for_status()
            call = None
            for line in response.text.splitlines():
                if not line.startswith("data: "):
                    continue
                event = json.loads(line.removeprefix("data: "))
                if event["type"] == "thread.created":
                    thread_id = event["thread"]["id"]
                elif event["type"] == "error":
                    raise RuntimeError(f"Chat failed: {event}")
                elif event["type"] == "thread.item.done":
                    item = event["item"]
                    if item["type"] == "assistant_message":
                        said += "".join(part["text"] for part in item["content"])
                    elif item["type"] == "widget":
                        asked = True
                        said += str(item.get("copy_text") or "")
                    elif item["type"] == "client_tool_call":
                        call = item
            if call is None:
                break
            request = {
                "type": "threads.add_client_tool_output",
                "params": {
                    "thread_id": thread_id,
                    "result": browser.answer(call["name"], call["arguments"]),
                },
            }
            headers = {}
        answers.append(said)
    return answers, asked, thread_id or ""


def record_programs(chat: Any, programs: list[dict[str, Any]]) -> None:
    run = chat.programs.run

    async def recorded(code: str, **options: Any) -> Any:
        result = await run(code, **options)
        programs.append({"code": code, "result": result.as_result(4_000)})
        return result

    chat.programs.run = recorded


def run_trial(task: Task, variant: str, args: argparse.Namespace, key: str) -> dict[str, Any]:
    zone = local_afternoon()
    now = datetime.now(UTC)
    programs: list[dict[str, Any]] = []
    with tempfile.TemporaryDirectory(prefix="sangam-agent-eval-") as directory:
        root = Path(directory)
        settings = Settings(
            database_path=root / "database" / "eval.sqlite3",
            workspace_root=root / "workspace",
            backup_root=root / "backups",
            backups_enabled=False,
            frontend_dist=root / "missing-frontend",
            openrouter_api_key=key,
            chat_reasoning_effort=args.reasoning,
        )
        with TestClient(create_app(settings)) as client:
            logging.disable(logging.WARNING)
            seeded = seed_workspace(client, settings.database_path, now)
            if task.filler:
                add_filler(client)
            models = client.get("/api/v1/chat/models").json()
            reference = f"openrouter::{args.model}"
            client.put(
                "/api/v1/chat/models",
                json={
                    "expected_version": models["version"],
                    "workspace_enabled": True,
                    "autonomy_mode": "workspace",
                    "default_model": reference,
                    "enabled_models": [reference],
                    "unknown_model_overrides": [reference],
                },
            ).raise_for_status()
            if VARIANTS[variant]:
                client.put(
                    "/api/v1/chat/agent-settings",
                    json={"expected_version": 1, "workspace_agent": True},
                ).raise_for_status()
            chat = client.app.state.services.chat
            record_programs(chat, programs)
            before = snapshot(client)
            browser = Browser(client)
            opened = (
                client.get(f"/api/v1/documents/{seeded.ids[task.opened]}").json()
                if task.opened
                else None
            )
            started = time.monotonic()
            error = None
            answers: list[str] = []
            asked = False
            try:
                answers, asked, _thread = converse(client, browser, task, opened, zone)
            except Exception as failure:  # noqa: BLE001 - one failed trial must not end the run
                error = f"{type(failure).__name__}: {failure}"
            seconds = time.monotonic() - started
            after = snapshot(client)
            local = now.astimezone(UTC) + timedelta(hours=_offset(zone))
            outcome = Outcome(
                client,
                seeded,
                local,
                answers,
                before,
                after,
                browser.screen,
                browser.calls,
                asked,
            )
            passed = False
            if error is None:
                try:
                    passed = bool(task.check(outcome))
                except Exception:  # noqa: BLE001 - a check that breaks is a failed trial
                    error = traceback.format_exc(limit=3)
            allowed = {seeded.ids[key] for key in task.may_change}
            wrong = [
                before.get(document_id, after[document_id])["title"]
                for document_id in after
                if document_id not in allowed
                and before.get(document_id) != after[document_id]
                and not (task.may_create and document_id not in before)
            ]
            with chat.evidence.database.connection() as connection:
                tokens = connection.execute(
                    "SELECT SUM(input_tokens), SUM(output_tokens) FROM chat_runs"
                ).fetchone()
                tools = connection.execute("SELECT COUNT(*) FROM chat_run_tools").fetchone()[0]
    return {
        "task": task.task_id,
        "variant": variant,
        "passed": passed,
        "wrong_changes": wrong,
        "broken_links": outcome.broken_links,
        "seconds": round(seconds, 1),
        "input_tokens": tokens[0] or 0,
        "output_tokens": tokens[1] or 0,
        "tool_calls": tools,
        "asked": asked,
        "error": error,
        "answers": answers,
        "screen_calls": browser.calls,
        "programs": programs,
    }


def _offset(zone: str) -> int:
    return -int(zone.removeprefix("Etc/GMT")) if zone.startswith("Etc/GMT") else 0


def summarize(trials: list[dict[str, Any]]) -> dict[str, Any]:
    summary = {}
    for variant in VARIANTS:
        mine = [trial for trial in trials if trial["variant"] == variant]
        if not mine:
            continue
        seconds = sorted(trial["seconds"] for trial in mine)
        summary[variant] = {
            "trials": len(mine),
            "passed": sum(trial["passed"] for trial in mine),
            "trials_with_wrong_changes": sum(bool(trial["wrong_changes"]) for trial in mine),
            "trials_with_broken_links": sum(bool(trial["broken_links"]) for trial in mine),
            "errors": sum(trial["error"] is not None for trial in mine),
            "median_seconds": statistics.median(seconds),
            "p90_seconds": seconds[int(len(seconds) * 0.9) - 1] if len(seconds) > 9 else None,
            "mean_input_tokens": round(statistics.mean(t["input_tokens"] for t in mine)),
            "mean_output_tokens": round(statistics.mean(t["output_tokens"] for t in mine)),
            "mean_tool_calls": round(statistics.mean(t["tool_calls"] for t in mine), 1),
        }
    return summary


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--variant", choices=[*VARIANTS, "both"], default="both")
    parser.add_argument("--suite", choices=["main", "held-out", "both"], default="both")
    parser.add_argument("--trials", type=int, default=3)
    parser.add_argument("--only", nargs="*", default=[])
    parser.add_argument("--model", default="openai/gpt-5.6-luna")
    parser.add_argument("--reasoning", default="medium")
    parser.add_argument("--concurrency", type=int, default=16)
    parser.add_argument("--env-file")
    parser.add_argument("--output", type=Path, default=Path("test-results/agent-evals.json"))
    parser.add_argument("--verbose", action="store_true")
    args = parser.parse_args()
    key = resolve_api_key(args.env_file)
    suites = {"main": TASKS, "held-out": HELD_OUT, "both": TASKS + HELD_OUT}
    tasks = [task for task in suites[args.suite] if not args.only or task.task_id in args.only]
    variants = list(VARIANTS) if args.variant == "both" else [args.variant]
    trials: list[dict[str, Any]] = []
    with ThreadPoolExecutor(args.concurrency) as pool:
        waiting = [
            pool.submit(run_trial, task, variant, args, key)
            for _trial, task, variant in product(range(args.trials), tasks, variants)
        ]
        for done in as_completed(waiting):
            trial = done.result()
            trials.append(trial)
            mark = "pass" if trial["passed"] else "FAIL"
            wrong = f" wrong changes: {trial['wrong_changes']}" if trial["wrong_changes"] else ""
            print(f"{mark} {trial['variant']:5} {trial['task']:20} {trial['seconds']}s{wrong}")
            if args.verbose or trial["error"]:
                print(json.dumps(trial, indent=2, ensure_ascii=False), file=sys.stderr)
    by_task: dict[str, dict[str, str]] = {task.task_id: {} for task in tasks}
    for task, variant in product(tasks, variants):
        mine = [t for t in trials if (t["task"], t["variant"]) == (task.task_id, variant)]
        by_task[task.task_id][variant] = f"{sum(t['passed'] for t in mine)}/{len(mine)}"
    report = {
        "model": args.model,
        "reasoning": args.reasoning,
        "summary": summarize(trials),
        "by_task": by_task,
        "trials": trials,
    }
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8")
    print(json.dumps({"summary": report["summary"], "by_task": by_task}, indent=2))
    print(f"Written to {args.output}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
