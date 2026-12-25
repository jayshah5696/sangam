-- Address each search row by integer rowid, because FTS5 cannot index document_id.
-- The index keeps no second copy of the text: it is always rebuilt from its sources.
CREATE TABLE search_rows (
    search_id INTEGER PRIMARY KEY,
    document_id TEXT NOT NULL UNIQUE
);

INSERT INTO search_rows(search_id, document_id)
SELECT MAX(rowid), document_id FROM document_search GROUP BY document_id;

CREATE VIRTUAL TABLE document_search_contentless USING fts5(
    title,
    path,
    content,
    tags,
    category,
    authors,
    revision_summaries,
    content = '',
    contentless_delete = 1,
    tokenize = 'unicode61 remove_diacritics 2'
);

INSERT INTO document_search_contentless(
    rowid, title, path, content, tags, category, authors, revision_summaries
)
SELECT s.search_id, f.title, f.path, f.content, f.tags, f.category, f.authors, f.revision_summaries
FROM search_rows s JOIN document_search f ON f.rowid = s.search_id;

DROP TABLE document_search;
ALTER TABLE document_search_contentless RENAME TO document_search;
