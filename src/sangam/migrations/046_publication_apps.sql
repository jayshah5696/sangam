CREATE TABLE publication_apps (
    publication_id TEXT PRIMARY KEY REFERENCES publications(publication_id) ON DELETE CASCADE,
    manifest_document_id TEXT NOT NULL REFERENCES documents(document_id),
    manifest_revision_id TEXT NOT NULL REFERENCES revisions(revision_id),
    created_by TEXT NOT NULL REFERENCES actors(actor_id),
    created_at TEXT NOT NULL,
    updated_by TEXT NOT NULL REFERENCES actors(actor_id),
    updated_at TEXT NOT NULL
);

CREATE TABLE app_invocation_windows (
    publication_id TEXT NOT NULL REFERENCES publications(publication_id) ON DELETE CASCADE,
    scope_key TEXT NOT NULL,
    window_kind TEXT NOT NULL CHECK (window_kind IN ('minute', 'day', 'publication_day')),
    window_start INTEGER NOT NULL,
    count INTEGER NOT NULL CHECK (count >= 0),
    updated_at TEXT NOT NULL,
    PRIMARY KEY (publication_id, scope_key, window_kind, window_start)
);

CREATE INDEX app_invocation_windows_start_idx
    ON app_invocation_windows(window_start);
