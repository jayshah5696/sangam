from __future__ import annotations

from sangam.db import Database, utc_now
from sangam.errors import ConflictError
from sangam.schemas import SavedChatAgentSettings, UpdateChatAgentSettings


class ChatAgentSettingsRepository:
    """Runtime choices for chat that override the server's environment defaults."""

    def __init__(self, database: Database) -> None:
        self.database = database

    def get(self) -> SavedChatAgentSettings:
        with self.database.connection() as connection:
            row = connection.execute(
                "SELECT workspace_agent, reasoning_effort, max_steps, web_research, version "
                "FROM chat_agent_settings WHERE id = 1"
            ).fetchone()
        return SavedChatAgentSettings(**dict(row))

    def update(self, change: UpdateChatAgentSettings) -> SavedChatAgentSettings:
        with self.database.transaction() as connection:
            cursor = connection.execute(
                """
                UPDATE chat_agent_settings SET
                    workspace_agent = ?, reasoning_effort = ?, max_steps = ?, web_research = ?,
                    version = version + 1, updated_at = ?
                WHERE id = 1 AND version = ?
                """,
                (
                    change.workspace_agent,
                    change.reasoning_effort,
                    change.max_steps,
                    change.web_research,
                    utc_now(),
                    change.expected_version,
                ),
            )
            if cursor.rowcount != 1:
                raise ConflictError(
                    "Chat agent settings changed in another session",
                    details={"expected_version": change.expected_version},
                )
        return self.get()
