"""Every action the owner can take in the app, callable by name from chat.

The catalog is read from the app's own OpenAPI schema, so a new endpoint is an agent
action without a second registration. Calls run through the app itself, in process, as
the signed-in principal: validation, authority, revisions, and the activity ledger are
the ones the browser gets.

`PRINCIPAL_SCOPE_KEY` is an ASGI scope key, which only in-process callers can set, so no
request can forge it. `_RENAMED` covers operation names that say nothing without their
path. `BLOCKED` names what programs cannot call and what to do instead.
"""

from __future__ import annotations

import json
import re
import uuid
from collections.abc import Callable
from dataclasses import dataclass, replace
from functools import cached_property
from typing import Any
from urllib.parse import quote

import httpx
from fastapi import FastAPI
from starlette.types import Receive, Scope, Send

from sangam.errors import NotFoundError, ValidationError
from sangam.security import Principal

PRINCIPAL_SCOPE_KEY = "sangam.principal"

_METHODS = ("get", "post", "put", "patch", "delete")

_RENAMED = {
    "apply_refresh": "apply_import_refresh",
    "assignments": "list_project_assignments",
    "briefing": "get_project_briefing",
    "control": "control_assignment",
    "create": "create_project_assignment",
    "document_assignments": "list_document_assignments",
    "document_import": "get_document_import",
    "get": "get_assignment",
    "get_memory": "list_chat_memory",
    "change_memory": "change_chat_memory",
    "get_models": "get_chat_models",
    "update_models": "update_chat_models",
    "refresh_models": "refresh_chat_models",
    "get_profile": "get_chat_profile",
    "update_profile": "update_chat_profile",
    "get_task": "get_chat_task",
    "correct_task": "correct_chat_task",
    "import_detail": "get_import",
    "list_effects": "list_chat_effects",
    "get_effect": "get_chat_effect",
    "get_effects_summary": "get_chat_effects_summary",
    "acknowledge_effects": "acknowledge_chat_effects",
    "read_history": "read_chat_message",
    "refresh": "refresh_proposal",
    "refresh_history": "list_proposal_refreshes",
    "revision_diff": "get_revision_diff",
    "revision_page": "list_revisions",
    "search_history": "search_chat_history",
    "visit": "record_project_visit",
    "available_threads": "list_available_threads",
}

_SECRET = (
    "It returns a secret, which must reach only the owner's screen. "
    "Open the page for them with control_screen instead."
)
_BYTES = "It moves raw file bytes, which a program cannot hold. "
_PROVIDER = "It can send a provider key to another server. Page: /settings?category=models"

BLOCKED = {
    "issue_agent_token": _SECRET + " Page: /settings?category=agents",
    "update_agent_token": "It can widen an agent's access. Page: /settings?category=agents",
    "rotate_agent_token": _SECRET + " Page: /settings?category=agents",
    "rotate_publication_token": _SECRET + " Page: /publications",
    "issue_trusted_preview": _SECRET,
    "create_connection": _PROVIDER,
    "update_connection": _PROVIDER,
    "test_connection": _PROVIDER,
    "refresh_chat_models": _PROVIDER,
    "refresh_connection_models": _PROVIDER,
    "import_pdf": _BYTES + "Ask the owner to drop the PDF in the app.",
    "import_spreadsheet": _BYTES + "Ask the owner to drop the workbook in the app.",
    "attach_document_asset": _BYTES + "Ask the owner to paste the image in the editor.",
    "read_document_asset": _BYTES,
    "raw_document": _BYTES + "Use get_document.",
    "download_document": _BYTES + "Give the owner a link to the document.",
    "export_spreadsheet": _BYTES + "A table's page has a Download Excel button.",
    "pdf_content": _BYTES + "Use pdf_pages for the text.",
    "history": "It is deprecated. Use list_revisions.",
    "export_activity_jsonl": "Use list_activity.",
    "chatkit_endpoint": "It is this conversation's own transport.",
    "create_turn_context": "It is this conversation's own transport.",
    "cancel_active_run": "It is this conversation's own transport.",
    "decide_effect": "Only the owner answers approval requests.",
    "invoke_app": "Only a published mini-app calls it.",
}


@dataclass(frozen=True)
class Parameter:
    """One argument. `in_body` with a path location fills both places from one value."""

    name: str
    location: str
    type: str
    required: bool
    in_body: bool = False


@dataclass(frozen=True)
class Action:
    name: str
    method: str
    path: str
    description: str
    parameters: tuple[Parameter, ...]
    returns: str
    schema: dict[str, Any]

    @property
    def writes(self) -> bool:
        return self.method != "GET"

    @property
    def signature(self) -> str:
        required = [f"{item.name}: {item.type}" for item in self.parameters if item.required]
        optional = [f"{item.name}?: {item.type}" for item in self.parameters if not item.required]
        returns = f" -> {self.returns}" if self.returns else ""
        return f"{self.name}({', '.join([*required, *optional])}){returns}"


class ActionError(Exception):
    """A refused or failed action, worded so the calling program can correct itself."""


class WorkspaceActions:
    """Names, documents, and runs the app's own operations for one principal."""

    def __init__(self, app: FastAPI) -> None:
        self.app = app

    @cached_property
    def by_name(self) -> dict[str, Action]:
        document = self.app.openapi()
        actions: dict[str, Action] = {}
        for path, operations in document["paths"].items():
            for method in _METHODS:
                operation = operations.get(method)
                if operation is None:
                    continue
                name = action_name(operation["operationId"])
                if name in BLOCKED or "/publications/{slug}" in path:
                    continue
                if name in actions:
                    raise ValueError(f"Two operations share the action name {name}")
                actions[name] = self._action(name, method.upper(), path, operation)
        return actions

    @cached_property
    def _models(self) -> dict[str, Any]:
        models: dict[str, Any] = self.app.openapi().get("components", {}).get("schemas", {})
        return models

    @cached_property
    def index(self) -> str:
        """One line per action, then the fields of every record they return."""
        lines = []
        for action in sorted(self.by_name.values(), key=lambda item: (item.path, item.name)):
            note = f"  # {action.description}" if action.description else ""
            lines.append(action.signature + note)
        returned: set[str] = set()
        for action in self.by_name.values():
            returned.update(re.findall(r"[A-Z]\w+", action.returns))
        fields = [
            f"{name}: {', '.join(self._models[name].get('properties', {}))}"
            for name in sorted(returned)
            if name in self._models
        ]
        blocked = [f"{name}: {reason}" for name, reason in BLOCKED.items()]
        return "\n".join(
            [
                "ACTIONS",
                *lines,
                "",
                "ONLY THE OWNER CAN DO THESE, IN THE APP",
                *blocked,
                "",
                "RECORD FIELDS",
                *fields,
            ]
        )

    def describe(self, name: str) -> dict[str, Any]:
        """The full contract of one action, with every nested type and limit."""
        action = self._get(name)
        return {
            "signature": action.signature,
            "description": action.description,
            "writes": action.writes,
            "schema": action.schema,
        }

    def find(self, words: str) -> list[str]:
        terms = [term for term in re.split(r"\W+|_", words.lower()) if term]
        scored = []
        for action in self.by_name.values():
            text = f"{action.name} {action.path} {action.description}".lower()
            score = sum(term.rstrip("s") in text for term in terms)
            if score:
                scored.append((-score, action.signature))
        for name, reason in BLOCKED.items():
            score = sum(term.rstrip("s") in name for term in terms)
            if score:
                scored.append((-score, f"{name}: only the owner can do this. {reason}"))
        return [line for _, line in sorted(scored)[:15]]

    async def call(
        self, principal: Principal, name: str, args: tuple[Any, ...], kwargs: dict[str, Any]
    ) -> Any:
        action = self._get(name)
        values = self._bind(action, args, kwargs)
        path = action.path
        query: dict[str, Any] = {}
        body: dict[str, Any] = {}
        for parameter in action.parameters:
            if parameter.name not in values:
                continue
            value = values[parameter.name]
            if parameter.location == "path":
                path = path.replace("{" + parameter.name + "}", quote(str(value), safe=""))
            elif parameter.location == "query" and value is not None:
                query[parameter.name] = value
            if parameter.in_body:
                body[parameter.name] = value
        has_body = any(parameter.in_body for parameter in action.parameters)
        transport = httpx.ASGITransport(app=self._as(principal), raise_app_exceptions=False)
        async with httpx.AsyncClient(
            transport=transport, base_url="http://localhost", timeout=None
        ) as client:
            response = await client.request(
                action.method,
                path,
                params=query,
                json=body if has_body else None,
                headers={"Idempotency-Key": f"agent-{uuid.uuid4().hex}"} if action.writes else {},
            )
        if response.status_code >= 400:
            raise ActionError(self._failure(action, response))
        if not response.content:
            return None
        if "json" in response.headers.get("content-type", ""):
            return response.json()
        return response.text

    def _get(self, name: str) -> Action:
        action = self.by_name.get(name)
        if action is None:
            if name in BLOCKED:
                raise ValidationError(f"{name} is not available to a program. {BLOCKED[name]}")
            raise NotFoundError(f"There is no action named {name}. Try find_actions('...').")
        return action

    @staticmethod
    def _bind(action: Action, args: tuple[Any, ...], kwargs: dict[str, Any]) -> dict[str, Any]:
        required = [item.name for item in action.parameters if item.required]
        names = [item.name for item in action.parameters]
        if len(args) > len(required):
            raise ActionError(f"Pass optional arguments by name. {action.signature}")
        values = dict(zip(required, args, strict=False))
        for name, value in kwargs.items():
            if name not in names:
                raise ActionError(f"{name} is not an argument. {action.signature}")
            values[name] = value
        missing = [name for name in required if name not in values]
        if missing:
            raise ActionError(f"Missing {', '.join(missing)}. {action.signature}")
        return values

    def _as(self, principal: Principal) -> Callable[..., Any]:
        async def app(scope: Scope, receive: Receive, send: Send) -> None:
            scope[PRINCIPAL_SCOPE_KEY] = principal
            await self.app(scope, receive, send)

        return app

    @staticmethod
    def _failure(action: Action, response: httpx.Response) -> str:
        try:
            error = response.json()["error"]
        except (ValueError, KeyError, TypeError):
            return f"{action.name} failed with status {response.status_code}"
        text = f"{action.name}: {error.get('message', 'failed')} ({error.get('code')})"
        problems = (error.get("details") or {}).get("errors")
        if isinstance(problems, list):
            for problem in problems[:5]:
                where = ".".join(str(part) for part in problem.get("location", [])[1:])
                text += f"; {where}: {problem.get('message')}"
            text += f". Expected {action.signature}"
        elif error.get("details"):
            text += f" {json.dumps(error['details'], default=str)[:600]}"
        return text

    def _action(self, name: str, method: str, path: str, operation: dict[str, Any]) -> Action:
        parameters = [
            Parameter(
                name=item["name"],
                location=item["in"],
                type=self._type(item["schema"]),
                required=bool(item.get("required")),
            )
            for item in operation.get("parameters", [])
            if item["in"] in {"path", "query"}
        ]
        taken = {item.name for item in parameters}
        content = operation.get("requestBody", {}).get("content", {})
        body = self._resolve(content.get("application/json", {}).get("schema", {}))
        wanted = set(body.get("required", []))
        for field, schema in body.get("properties", {}).items():
            if field in taken:
                parameters = [
                    replace(item, in_body=True) if item.name == field else item
                    for item in parameters
                ]
                continue
            parameters.append(
                Parameter(field, "body", self._type(schema), field in wanted, in_body=True)
            )
        success: dict[str, Any] = next(
            (value for status, value in operation["responses"].items() if status.startswith("2")),
            {},
        )
        returned = success.get("content", {}).get("application/json", {}).get("schema", {})
        description = " ".join((operation.get("description") or "").split())
        return Action(
            name=name,
            method=method,
            path=path,
            description=re.split(r"(?<=\.)\s", description)[0],
            parameters=tuple(parameters),
            returns=self._type(returned) if returned else "",
            schema=self._inline(body),
        )

    def _resolve(self, schema: dict[str, Any]) -> dict[str, Any]:
        reference = schema.get("$ref")
        if reference is None:
            return schema
        resolved: dict[str, Any] = self._models[reference.rsplit("/", 1)[-1]]
        return resolved

    def _type(self, schema: dict[str, Any], depth: int = 0) -> str:
        """A short readable type: str, int, list[str], 'a'|'b', or a record name."""
        if "$ref" in schema:
            name = schema["$ref"].rsplit("/", 1)[-1]
            target = self._models[name]
            return self._type(target, depth) if "enum" in target else name
        choices = schema.get("anyOf") or schema.get("oneOf")
        if choices:
            return "|".join(dict.fromkeys(self._type(choice, depth + 1) for choice in choices))
        if "enum" in schema:
            return "|".join(json.dumps(value) for value in schema["enum"])
        if "const" in schema:
            return json.dumps(schema["const"])
        kind = schema.get("type")
        if kind == "array":
            return f"list[{self._type(schema.get('items', {}), depth + 1)}]"
        names = {"string": "str", "integer": "int", "number": "float", "boolean": "bool"}
        return names.get(str(kind), {"null": "None", "object": "dict"}.get(str(kind), "any"))

    def _inline(self, value: Any, seen: tuple[str, ...] = ()) -> Any:
        """Replace references with their definitions so one answer holds the contract."""
        if isinstance(value, list):
            return [self._inline(item, seen) for item in value]
        if not isinstance(value, dict):
            return value
        reference = value.get("$ref")
        if reference is not None:
            name = reference.rsplit("/", 1)[-1]
            if name in seen:
                return {"type": name}
            return self._inline(self._models[name], (*seen, name))
        return {
            key: self._inline(item, seen)
            for key, item in value.items()
            if key not in {"title", "discriminator"} or isinstance(item, dict)
        }


def action_name(operation_id: str) -> str:
    """ListDocuments and list_documents_api_v1_documents_get both become list_documents."""
    name = operation_id.split("_api_v1", maxsplit=1)[0]
    name = re.sub(r"(?<=[a-z0-9])([A-Z])", r"_\1", name).lower()
    return _RENAMED.get(name, name)


def acting_principal(scope: Scope, operation_id: str) -> Principal | None:
    """The principal an in-process action runs as, or None for a network request."""
    principal = scope.get(PRINCIPAL_SCOPE_KEY)
    if not isinstance(principal, Principal):
        return None
    return replace(principal, operation_id=operation_id)
