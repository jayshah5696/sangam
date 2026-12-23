-- NULL means the server's environment default still applies.
CREATE TABLE chat_agent_settings (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    workspace_agent INTEGER NOT NULL DEFAULT 0 CHECK (workspace_agent IN (0, 1)),
    reasoning_effort TEXT
        CHECK (reasoning_effort IN ('none', 'low', 'medium', 'high', 'xhigh', 'max')),
    max_steps INTEGER CHECK (max_steps BETWEEN 1 AND 200),
    web_research INTEGER CHECK (web_research IN (0, 1)),
    version INTEGER NOT NULL DEFAULT 1,
    updated_at TEXT
);

INSERT INTO chat_agent_settings(id) VALUES (1);
