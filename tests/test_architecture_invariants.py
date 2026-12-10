"""Verify executable architectural, chat-parity, and lint-hygiene invariants."""

from __future__ import annotations

import ast
import inspect
import re
from pathlib import Path

from sangam.access import WorkspaceAccessService
from sangam.chat_capabilities import (
    CAPABILITIES,
    WORKSPACE_CHAT_PARITY,
    ChatCapabilityRegistry,
    EffectClass,
)
from sangam.chat_effects import ChatEffectService
from sangam.chat_tools import ChatToolset

ROOT = Path(__file__).resolve().parents[1]
FILE_WIDE_RUFF_NOQA = re.compile(r"^\s*#\s*ruff:\s*noqa\b")
ALLOWED_FILE_WIDE_NOQA = {"src/sangam/agent_docs.py"}
FORBIDDEN_CHAT_TOOL_IMPORTS = {
    "sqlite3",
    "sangam.db",
    "sangam.service",
    "sangam.workspace",
}


def test_workspace_access_chat_parity_is_exhaustive() -> None:
    """Every public WorkspaceAccessService method must map to chat or declare an exclusion."""
    public_methods = {
        name
        for name, _ in inspect.getmembers(WorkspaceAccessService, predicate=inspect.isfunction)
        if not name.startswith("_")
    }
    declared = set(WORKSPACE_CHAT_PARITY)
    missing = sorted(public_methods - declared)
    stale = sorted(declared - public_methods)
    assert not missing, (
        f"New WorkspaceAccessService methods missing from WORKSPACE_CHAT_PARITY: {missing}"
    )
    assert not stale, f"Stale entries in WORKSPACE_CHAT_PARITY: {stale}"

    registry = ChatCapabilityRegistry(web_enabled=True)
    for method_name, entry in WORKSPACE_CHAT_PARITY.items():
        modes = sum(
            (
                entry.capability_id is not None,
                entry.excluded_reason is not None,
                entry.internal_helper,
            )
        )
        assert modes == 1, f"{method_name} must specify exactly one parity mode"
        if entry.capability_id is not None:
            assert entry.capability_id in registry.by_id, (
                f"{method_name} references unknown chat capability {entry.capability_id!r}"
            )


def test_chat_capabilities_follow_strict_contract() -> None:
    """Every chat capability must use strict models, bounds, tool handlers, and durable effects."""
    toolset_methods = {
        name
        for name, _ in inspect.getmembers(ChatToolset, predicate=inspect.isfunction)
        if not name.startswith("_")
    }
    effects_source = (ROOT / "src" / "sangam" / "chat_effects.py").read_text(encoding="utf-8")
    tree = ast.parse(effects_source)
    durable_keys: set[str] = set()
    for node in ast.walk(tree):
        if (
            isinstance(node, ast.AnnAssign)
            and isinstance(node.target, ast.Attribute)
            and node.target.attr == "durable"
            and isinstance(node.value, ast.Dict)
        ):
            for key in node.value.keys:
                if isinstance(key, ast.Constant) and isinstance(key.value, str):
                    durable_keys.add(key.value)

    assert durable_keys, "Expected ChatEffectService.durable registry keys"

    for capability in CAPABILITIES:
        assert capability.input_schema.model_config.get("extra") == "forbid", (
            f"{capability.capability_id} input_schema must forbid extra fields"
        )
        assert capability.result_schema.model_config.get("extra") == "forbid", (
            f"{capability.capability_id} result_schema must forbid extra fields"
        )
        assert capability.max_result_bytes > 0
        assert capability.timeout_seconds > 0
        assert capability.capability_id in toolset_methods, (
            f"ChatToolset is missing handler method for {capability.capability_id!r}"
        )
        expects_durable = capability.effect_class in {EffectClass.WRITE, EffectClass.EXTERNAL}
        if expects_durable:
            assert capability.capability_id in durable_keys, (
                f"{capability.capability_id} must register a DurableEffect in ChatEffectService"
            )
        else:
            assert capability.capability_id not in durable_keys, (
                f"Non-durable capability {capability.capability_id} should not be in durable map"
            )

    unknown_durable = durable_keys - {cap.capability_id for cap in CAPABILITIES}
    assert not unknown_durable, f"Unknown durable effect keys: {sorted(unknown_durable)}"
    assert ChatEffectService is not None


def test_chat_tools_do_not_bypass_workspace_access_service() -> None:
    """ChatToolset must not import low-level DB or workspace storage modules directly."""
    source = (ROOT / "src" / "sangam" / "chat_tools.py").read_text(encoding="utf-8")
    tree = ast.parse(source)
    imported: set[str] = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                imported.add(alias.name)
        elif isinstance(node, ast.ImportFrom) and node.module:
            imported.add(node.module)
    forbidden = sorted(imported & FORBIDDEN_CHAT_TOOL_IMPORTS)
    assert not forbidden, f"chat_tools.py must route through WorkspaceAccessService: {forbidden}"


def test_no_unapproved_file_wide_ruff_noqa() -> None:
    """Reject new file-wide ruff: noqa suppressions outside the explicit allowlist."""
    violations: list[str] = []
    for folder in ("src", "scripts", "tests"):
        for path in sorted((ROOT / folder).rglob("*.py")):
            rel = path.relative_to(ROOT).as_posix()
            if rel in ALLOWED_FILE_WIDE_NOQA:
                continue
            for line_no, line in enumerate(path.read_text(encoding="utf-8").splitlines(), start=1):
                if FILE_WIDE_RUFF_NOQA.match(line):
                    violations.append(f"{rel}:{line_no}: {line.strip()}")
    assert not violations, "Disallowed file-wide ruff suppressions:\n" + "\n".join(violations)
