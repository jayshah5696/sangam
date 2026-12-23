-- sangam:foreign-keys-off

CREATE TABLE documents_with_csv (
    document_id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    content_type TEXT NOT NULL
        CHECK (content_type IN ('text/markdown', 'text/html', 'text/csv', 'application/pdf')),
    path TEXT UNIQUE,
    current_revision_id TEXT,
    content_hash TEXT NOT NULL,
    size_bytes INTEGER NOT NULL,
    materialization_state TEXT NOT NULL
        CHECK (materialization_state IN ('none', 'pending', 'clean', 'conflict')),
    file_hash TEXT,
    deleted INTEGER NOT NULL DEFAULT 0 CHECK (deleted IN (0, 1)),
    created_by TEXT NOT NULL REFERENCES actors(actor_id),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    category TEXT,
    metadata_version INTEGER NOT NULL DEFAULT 0,
    trust_level TEXT NOT NULL DEFAULT 'untrusted'
        CHECK (trust_level IN ('untrusted', 'trusted_interactive')),
    trust_version INTEGER NOT NULL DEFAULT 0,
    FOREIGN KEY (current_revision_id) REFERENCES revisions(revision_id)
);

INSERT INTO documents_with_csv(
    document_id, title, content_type, path, current_revision_id, content_hash, size_bytes,
    materialization_state, file_hash, deleted, created_by, created_at, updated_at, category,
    metadata_version, trust_level, trust_version
)
SELECT
    document_id, title, content_type, path, current_revision_id, content_hash, size_bytes,
    materialization_state, file_hash, deleted, created_by, created_at, updated_at, category,
    metadata_version, trust_level, trust_version
FROM documents;

DROP TABLE documents;
ALTER TABLE documents_with_csv RENAME TO documents;

CREATE INDEX documents_deleted_updated_idx
    ON documents(deleted, updated_at DESC, document_id);
CREATE INDEX documents_category_idx
    ON documents(category COLLATE NOCASE);

CREATE TRIGGER search_dirty_documents_insert
AFTER INSERT ON documents
BEGIN
    INSERT OR IGNORE INTO search_dirty_documents VALUES (NEW.document_id);
END;

CREATE TRIGGER search_dirty_documents_update
AFTER UPDATE OF title, path, current_revision_id, deleted, category ON documents
BEGIN
    INSERT OR IGNORE INTO search_dirty_documents VALUES (OLD.document_id);
    INSERT OR IGNORE INTO search_dirty_documents VALUES (NEW.document_id);
END;

CREATE TRIGGER search_dirty_documents_delete
AFTER DELETE ON documents
BEGIN
    INSERT OR IGNORE INTO search_dirty_documents VALUES (OLD.document_id);
END;

-- The workspace change feed reads revisions newest first across every document.
CREATE INDEX revisions_created_idx ON revisions(created_at DESC, revision_id DESC);
