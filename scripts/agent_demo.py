"""Seed an isolated instance with the eval workspace and turn the workspace agent on."""

from __future__ import annotations

import os
from datetime import UTC, datetime
from pathlib import Path

import httpx
from evals.agent_workspace import seed_workspace


def main() -> None:
    url = os.environ["SANGAM_API_URL"]
    with httpx.Client(base_url=url, timeout=30) as client:
        seed_workspace(client, Path(os.environ["SANGAM_DATABASE_PATH"]), datetime.now(UTC))
        models = client.get("/api/v1/chat/models").json()
        client.put(
            "/api/v1/chat/models",
            json={
                "expected_version": models["version"],
                "workspace_enabled": True,
                "autonomy_mode": "workspace",
                "default_model": models["default_model"],
                "enabled_models": models["enabled_models"],
            },
        ).raise_for_status()
        settings = client.put(
            "/api/v1/chat/agent-settings", json={"expected_version": 1, "workspace_agent": True}
        )
        settings.raise_for_status()
        config = client.get("/api/v1/chat/config").json()
    print(f"\nWorkspace agent demo: {url}/chat")
    print(f"Model: {config['default_model']}, status: {config['status']}")
    print("Press Ctrl+C to stop it and delete its data.")


if __name__ == "__main__":
    main()
