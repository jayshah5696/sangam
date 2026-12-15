import asyncio
import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from threading import Thread

import pytest

from sangam.assignment_baml import review_assignment
from sangam.assignments import ReviewResult
from sangam.config import Settings


def test_assignment_baml_defaults_on_and_can_be_disabled(monkeypatch):
    monkeypatch.delenv("SANGAM_ASSIGNMENT_BAML_ENABLED", raising=False)
    assert Settings(_env_file=None).chat_server_config().assignment_baml_enabled

    monkeypatch.setenv("SANGAM_ASSIGNMENT_BAML_ENABLED", "false")
    assert not Settings(_env_file=None).chat_server_config().assignment_baml_enabled


@pytest.mark.parametrize(
    ("protocol", "endpoint", "token_field"),
    [
        ("openai_responses", "/v1/responses", "max_output_tokens"),
        ("openai_chat_completions", "/v1/chat/completions", "max_tokens"),
    ],
)
def test_native_assignment_uses_selected_provider(protocol, endpoint, token_field):
    quote = {"source_number": 1, "snippet": "Original text."}
    review = {
        "findings": [
            {
                "kind": "weak_claim",
                "explanation": "The wording needs support.",
                "missing_evidence": None,
                "citations": [quote],
            }
        ],
        "proposed_content": "Revised text.",
        "rationale": "Exact wording.",
    }
    locator = {"document_id": "doc-1", "revision_id": "rev-4", "page_number": 2}
    text = json.dumps(review)
    if protocol == "openai_responses":
        reply = {
            "id": "resp_fixture",
            "object": "response",
            "model": "fixture-model",
            "status": "completed",
            "output": [
                {
                    "type": "message",
                    "role": "assistant",
                    "status": "completed",
                    "id": "msg_fixture",
                    "content": [{"type": "output_text", "text": text}],
                }
            ],
            "usage": {"input_tokens": 12, "output_tokens": 32, "total_tokens": 44},
        }
    else:
        reply = {
            "id": "chatcmpl_fixture",
            "object": "chat.completion",
            "model": "fixture-model",
            "created": 1,
            "choices": [
                {
                    "index": 0,
                    "finish_reason": "stop",
                    "message": {"role": "assistant", "content": text},
                }
            ],
            "usage": {"prompt_tokens": 12, "completion_tokens": 32, "total_tokens": 44},
        }
    requests = []

    class Provider(BaseHTTPRequestHandler):
        def do_POST(self):
            raw = self.rfile.read(int(self.headers["Content-Length"]))
            requests.append((self.path, self.headers, json.loads(raw)))
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(json.dumps(reply).encode())

    with ThreadingHTTPServer(("127.0.0.1", 0), Provider) as server:
        thread = Thread(target=server.serve_forever)
        thread.start()
        try:
            result = asyncio.run(
                review_assignment(
                    request_json='{"request":"Refresh this proposal"}',
                    source_locators_json=json.dumps([locator]),
                    instructions="Preserve the human edit.",
                    protocol=protocol,
                    model="fixture-model",
                    base_url=f"http://127.0.0.1:{server.server_port}/v1",
                    api_key="fixture-key",
                    timeout_seconds=5.0,
                    max_output_tokens=512,
                    headers={"X-Title": "Sangam fixture"},
                )
            )
        finally:
            server.shutdown()
            thread.join()

    [(path, headers, body)] = requests
    assert path == endpoint
    assert headers["Authorization"] == "Bearer fixture-key"
    assert headers["X-Title"] == "Sangam fixture"
    assert body["model"] == "fixture-model"
    assert body[token_field] == 512
    assert body["store"] is False
    assert not body.get("tools")
    turns = body["input"] if protocol == "openai_responses" else body["messages"]
    assert [turn["role"] for turn in turns] == ["system", "user"]
    decoded = ReviewResult.model_validate(result.review)
    assert decoded.proposed_content == review["proposed_content"]
    assert decoded.findings[0].citations[0].model_dump() == {**locator, "snippet": quote["snippet"]}
    assert (result.input_tokens, result.output_tokens) == (12, 32)
