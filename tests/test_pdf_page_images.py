"""The page-image tool: rendering bounds, authority, model gating, and the request it causes."""

from __future__ import annotations

import asyncio
import base64
import io
import json
import random
import sqlite3
import struct
import subprocess
import sys
import threading
import zlib
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any

import pytest
from agents.tool import ToolOutputImage, ToolOutputText
from agents.tool_context import ToolContext as AgentsToolContext
from chatkit.agents import AgentContext
from conftest import issue_agent_token, run_in_app
from fastapi.testclient import TestClient
from pypdf import PdfWriter
from pypdf.generic import DecodedStreamObject, NameObject
from test_chat import chatkit_request, create_thread
from test_pdf_research import import_pdf

from sangam.chat_context import ChatRequestContext
from sangam.chat_models import Call, Say, ScriptedModel, Step
from sangam.errors import NotFoundError, ValidationError
from sangam.pdf_page_image import render_pdf_page
from sangam.security import Principal

TOOL = "inspect_pdf_page_image"
MODEL = "openai/gpt-5.6-luna"
RED_FIGURE = "1 0 0 rg 100 500 200 100 re f"
BLUE_FIGURE = "0 0 1 rg 100 500 200 100 re f"
NOISE_SEED = 7


def figure_pdf(*drawings: str, size: tuple[float, float] = (612, 792)) -> bytes:
    """A real PDF with one page per content stream."""
    writer = PdfWriter()
    for drawing in drawings or (RED_FIGURE,):
        page = writer.add_blank_page(width=size[0], height=size[1])
        stream = DecodedStreamObject()
        stream.set_data(drawing.encode("ascii"))
        page[NameObject("/Contents")] = writer._add_object(stream)
    output = io.BytesIO()
    writer.write(output)
    return output.getvalue()


def noisy_drawing() -> str:
    source = random.Random(NOISE_SEED)
    return "\n".join(
        f"{source.random():.3f} {source.random():.3f} {source.random():.3f} rg "
        f"{source.uniform(0, 600):.1f} {source.uniform(0, 780):.1f} 9 9 re f"
        for _ in range(12_000)
    )


def decode_png(data: bytes) -> tuple[int, int, list[bytes]]:
    """Decode the unfiltered 8-bit RGB PNG the renderer writes, checking every chunk."""
    assert data[:8] == b"\x89PNG\r\n\x1a\n"
    offset, compressed, header = 8, b"", b""
    while offset < len(data):
        length = struct.unpack(">I", data[offset : offset + 4])[0]
        kind, body = data[offset + 4 : offset + 8], data[offset + 8 : offset + 8 + length]
        crc = struct.unpack(">I", data[offset + 8 + length : offset + 12 + length])[0]
        assert crc == zlib.crc32(kind + body)
        if kind == b"IHDR":
            header = body
        elif kind == b"IDAT":
            compressed += body
        offset += 12 + length
    width, height, depth, color_type = struct.unpack(">IIBB", header[:10])
    assert (depth, color_type) == (8, 2)
    raw = zlib.decompress(compressed)
    stride = width * 3 + 1
    assert len(raw) == stride * height
    rows = [raw[y * stride : (y + 1) * stride] for y in range(height)]
    assert all(row[0] == 0 for row in rows)
    return width, height, [row[1:] for row in rows]


def pixel(rows: list[bytes], x: int, y: int) -> tuple[int, ...]:
    return tuple(rows[y][x * 3 : x * 3 + 3])


def render(content: bytes, page_number: int = 1, *, max_bytes: int = 2_000_000):
    return render_pdf_page(content, page_number, max_bytes=max_bytes, timeout_seconds=20)


def test_a_drawn_figure_renders_in_color_with_a_bounded_longest_side() -> None:
    image = render(figure_pdf())
    width, height, rows = decode_png(image.png)

    assert (width, height) == (image.width, image.height)
    assert 1500 <= max(width, height) <= 1600
    scale = height / 792
    assert pixel(rows, int(200 * scale), int((792 - 550) * scale)) == (255, 0, 0)
    assert pixel(rows, 5, 5) == (255, 255, 255)


def test_a_page_that_does_not_fit_the_byte_cap_is_rendered_smaller() -> None:
    content = figure_pdf(noisy_drawing())
    full = render(content, max_bytes=20_000_000)
    capped = render(content, max_bytes=len(full.png) - 1)

    assert len(capped.png) < len(full.png)
    assert max(capped.width, capped.height) < max(full.width, full.height)
    decode_png(capped.png)
    with pytest.raises(ValidationError, match="too large"):
        render(content, max_bytes=100)


def test_page_out_of_range_is_not_found() -> None:
    with pytest.raises(NotFoundError, match="PDF page not found: 2"):
        render(figure_pdf(), 2)


def test_encrypted_damaged_and_huge_pages_fail_with_a_safe_error() -> None:
    writer = PdfWriter()
    writer.add_blank_page(width=612, height=792)
    writer.encrypt("secret")
    encrypted = io.BytesIO()
    writer.write(encrypted)

    with pytest.raises(ValidationError, match="password"):
        render(encrypted.getvalue())
    with pytest.raises(ValidationError, match="damaged"):
        render(b"%PDF-1.7\nthis is deliberately damaged")
    with pytest.raises(ValidationError, match="dimensions"):
        render(figure_pdf(size=(200_000, 200_000)))


def test_a_render_past_its_deadline_is_killed() -> None:
    with pytest.raises(ValidationError, match="deadline"):
        render_pdf_page(figure_pdf(), 1, max_bytes=2_000_000, timeout_seconds=0.001)


def test_concurrent_renders_return_their_own_page() -> None:
    content = figure_pdf(RED_FIGURE, BLUE_FIGURE)
    expected = {1: (255, 0, 0), 2: (0, 0, 255)}
    pages = [1, 2] * 6

    with ThreadPoolExecutor(max_workers=6) as pool:
        images = list(pool.map(lambda page: render(content, page), pages))

    for page, image in zip(pages, images, strict=True):
        _width, height, rows = decode_png(image.png)
        scale = height / 792
        assert pixel(rows, int(200 * scale), int(242 * scale)) == expected[page]


def test_the_server_process_never_loads_pdfium() -> None:
    probe = "import sys, sangam.application; print('pypdfium2' in sys.modules)"
    loaded = subprocess.run(
        [sys.executable, "-c", probe], capture_output=True, text=True, check=True
    )

    assert loaded.stdout.strip() == "False"


def invoke(client: TestClient, principal: Principal, arguments: dict[str, Any], run_id=None) -> Any:
    chat = client.app.state.services.chat
    thread_id = create_thread(client)
    request_context = ChatRequestContext(principal=principal, run_id=run_id)
    thread = run_in_app(
        client, chat.store_adapter.load_thread(thread_id, ChatRequestContext(principal=human()))
    )
    agent_context = AgentContext(
        thread=thread, store=chat.store_adapter, request_context=request_context
    )
    tool = next(tool for tool in chat.tools if tool.name == TOOL)
    encoded = json.dumps(arguments)
    context = AgentsToolContext(
        context=agent_context, tool_name=TOOL, tool_call_id="call-image", tool_arguments=encoded
    )
    return run_in_app(client, tool.on_invoke_tool(context, encoded))


def human() -> Principal:
    return Principal.trusted_human(actor_id="human:jay", display_name="Jay", operation_id="images")


def test_the_tool_returns_the_image_and_a_revision_and_page_citation(client: TestClient) -> None:
    pdf = import_pdf(client, content=figure_pdf(), key="image-pdf", path="a/figure.pdf").json()

    output = invoke(client, human(), {"document_id": pdf["document_id"], "page_number": 1})

    text, image = output
    assert isinstance(text, ToolOutputText)
    assert isinstance(image, ToolOutputImage)
    payload = json.loads(text.text)
    assert payload["source"]["revision_id"] == pdf["current_revision_id"]
    assert payload["source"]["page_number"] == 1
    assert f"revision_id={pdf['current_revision_id']}" in payload["source"]["citation"]
    assert "base64" not in text.text
    assert image.image_url.startswith("data:image/png;base64,")
    width, height, _rows = decode_png(base64.b64decode(image.image_url.partition(",")[2]))
    assert (width, height) == (payload["width"], payload["height"])


def test_the_tool_reports_a_bad_page_without_an_image(client: TestClient) -> None:
    pdf = import_pdf(client, content=figure_pdf(), key="range-pdf", path="a/range.pdf").json()

    output = invoke(client, human(), {"document_id": pdf["document_id"], "page_number": 9})

    assert json.loads(output)["error"]["code"] == "not_found"


def test_a_path_scoped_token_cannot_inspect_a_page_outside_its_prefix(client: TestClient) -> None:
    pdf = import_pdf(client, content=figure_pdf(), key="scope-pdf", path="private/a.pdf").json()
    token = issue_agent_token(
        client, actor_id="agent:elsewhere", capabilities=("read",), path_prefix="agent"
    )
    agent = client.app.state.services.identity.authenticate(token, operation_id="image-scope")

    output = invoke(client, agent, {"document_id": pdf["document_id"], "page_number": 1})

    assert isinstance(output, str)
    assert json.loads(output)["error"]["code"] in {"authorization_error", "forbidden"}
    assert "base64" not in output


class _Provider:
    """A loopback OpenAI-compatible endpoint that records every request it receives."""

    def __init__(self, modalities: list[str]) -> None:
        self.steps: list[Step] = []
        self.requests: list[dict[str, Any]] = []
        provider = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args: Any) -> None:
                return

            def do_GET(self) -> None:
                model = {
                    "id": MODEL,
                    "supported_parameters": ["tools"],
                    "architecture": {"input_modalities": modalities},
                }
                self._send("application/json", json.dumps({"data": [model]}).encode())

            def do_POST(self) -> None:
                length = int(self.headers["Content-Length"])
                provider.requests.append(json.loads(self.rfile.read(length)))
                self._send("text/event-stream", provider.next_events())

            def _send(self, content_type: str, body: bytes) -> None:
                self.send_response(200)
                self.send_header("Content-Type", content_type)
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def next_events(self) -> bytes:
        async def collect() -> list[str]:
            model = ScriptedModel(self.steps, [])
            return [
                f"event: {event.type}\ndata: {event.model_dump_json()}\n\n"
                async for event in model.stream_response(None, [])
            ]

        return "".join(asyncio.run(collect())).encode()


@pytest.fixture
def provider(client: TestClient, request: pytest.FixtureRequest) -> Iterator[_Provider]:
    fake = _Provider(getattr(request, "param", ["text", "image"]))
    connections = client.app.state.services.provider_connections
    connections._credential_overrides["openrouter"] = "sk-test"
    current = connections.get("openrouter")
    connections.update(
        "openrouter",
        expected_version=current.version,
        name=current.name,
        protocol=current.protocol,
        base_url=f"http://127.0.0.1:{fake.server.server_port}/v1",
        credential_env=current.credential_env,
        enabled=True,
    )
    yield fake
    fake.server.shutdown()
    fake.server.server_close()


def ask(client: TestClient, document_id: str) -> None:
    response = chatkit_request(
        client,
        {
            "type": "threads.create",
            "params": {
                "input": {
                    "content": [{"type": "input_text", "text": "What does the figure show?"}],
                    "attachments": [],
                    "inference_options": {"model": MODEL},
                }
            },
        },
        **{"X-Sangam-Document-ID": document_id},
    )
    assert response.status_code == 200, response.text


def offered_tools(request: dict[str, Any]) -> set[str]:
    return {tool.get("name") or tool["function"]["name"] for tool in request["tools"]}


def refresh_catalog(client: TestClient) -> dict[str, Any]:
    response = client.post("/api/v1/chat/models/refresh")
    assert response.status_code == 200, response.text
    return next(item for item in response.json()["catalog"] if item["model_id"] == MODEL)


def test_the_image_reaches_the_provider_in_the_tool_output(
    client: TestClient, settings, provider: _Provider
) -> None:
    assert refresh_catalog(client)["supports_images"] is True
    pdf = import_pdf(client, content=figure_pdf(), key="wire-pdf", path="a/wire.pdf").json()
    provider.steps[:] = [
        Call(TOOL, {"document_id": pdf["document_id"], "page_number": 1}),
        Say("A red rectangle."),
    ]

    ask(client, pdf["document_id"])

    first, second = provider.requests
    assert TOOL in offered_tools(first)
    assert "cannot see figures" not in json.dumps(first["input"])
    [output] = [item for item in second["input"] if item.get("type") == "function_call_output"]
    assert [part["type"] for part in output["output"]] == ["input_text", "input_image"]
    url = output["output"][1]["image_url"]
    decode_png(base64.b64decode(url.removeprefix("data:image/png;base64,")))

    with sqlite3.connect(settings.database_path) as connection:
        dump = "\n".join(connection.iterdump())
    assert url.partition(",")[2][:64] not in dump
    connection = sqlite3.connect(settings.database_path)
    [result_bytes] = connection.execute(
        "SELECT result_bytes FROM chat_run_tools WHERE capability_id = ?", (TOOL,)
    ).fetchone()
    pages = connection.execute(
        "SELECT page_number FROM chat_run_sources WHERE document_id = ?", (pdf["document_id"],)
    ).fetchall()
    connection.close()
    assert result_bytes > len(url) // 2
    assert (1,) in pages


@pytest.mark.parametrize("provider", [["text"]], indirect=True)
def test_a_text_only_model_gets_no_image_tool_and_is_told_why(
    client: TestClient, provider: _Provider
) -> None:
    assert refresh_catalog(client)["supports_images"] is False
    pdf = import_pdf(client, content=figure_pdf(), key="text-pdf", path="a/text.pdf").json()
    provider.steps[:] = [Say("I read text only.")]

    ask(client, pdf["document_id"])

    [first] = provider.requests
    assert TOOL not in offered_tools(first)
    assert "read_pdf_page" in offered_tools(first)
    assert "cannot see figures or scanned pages" in json.dumps(first["input"])


def test_a_model_with_unknown_image_support_gets_no_image_tool(
    client: TestClient, provider: _Provider
) -> None:
    pdf = import_pdf(client, content=figure_pdf(), key="unknown-pdf", path="a/u.pdf").json()
    catalog = client.app.state.services.chat.model_catalog
    models = [
        replace(model, supports_images=None)
        for model in catalog.state().catalog
        if model.connection_id == "openrouter"
    ]
    catalog.repository.replace_connection_catalog("openrouter", tuple(models))
    provider.steps[:] = [Say("I read text only.")]

    ask(client, pdf["document_id"])

    [first] = provider.requests
    assert TOOL not in offered_tools(first)


def test_chat_completions_cannot_carry_a_tool_image_so_the_tool_is_absent(
    client: TestClient,
) -> None:
    services = client.app.state.services
    model = services.chat.model_catalog.get_model(MODEL)
    connection = services.provider_connections.get("openrouter")
    seeing = replace(model, supports_images=True)
    completions = replace(connection, protocol="openai_chat_completions")

    assert services.chat.accepts_tool_images(seeing, connection)
    assert not services.chat.accepts_tool_images(seeing, completions)
    unknown = replace(model, supports_images=None)
    assert not services.chat.accepts_tool_images(unknown, connection)


def test_a_catalog_stored_without_the_field_loads_as_unknown(client: TestClient, settings) -> None:
    catalog = client.app.state.services.chat.model_catalog
    catalog.state()
    with sqlite3.connect(settings.database_path) as connection:
        [raw] = connection.execute("SELECT catalog_json FROM chat_model_settings").fetchone()
        entries = json.loads(raw)
        for entry in entries:
            entry.pop("supports_images", None)
        connection.execute(
            "UPDATE chat_model_settings SET catalog_json = ?", (json.dumps(entries),)
        )
    connection.close()

    assert {model.supports_images for model in catalog.state().catalog} == {None}
