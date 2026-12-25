from __future__ import annotations

import re
import sqlite3

from sangam.db import Database
from sangam.schemas import Document


def metadata_fields(connection: sqlite3.Connection, document_id: str) -> dict[str, str]:
    """Return the indexed text that is neither title, path, nor document content."""
    row = connection.execute(
        """
        SELECT
            (SELECT group_concat(t.name, ' ') FROM document_tags dt
             JOIN tags t ON t.tag_id = dt.tag_id WHERE dt.document_id = d.document_id) AS tags,
            d.category,
            group_concat(DISTINCT r.actor_id || ' ' || a.display_name) AS authors,
            group_concat(r.summary, ' ') AS revision_summaries
        FROM documents d
        LEFT JOIN revisions r ON r.document_id = d.document_id
        LEFT JOIN actors a ON a.actor_id = r.actor_id
        WHERE d.document_id = ?
        """,
        (document_id,),
    ).fetchone()
    return {field: value or "" for field, value in dict(row).items()}


class SearchIndex:
    def __init__(self, database: Database) -> None:
        self.database = database

    def rebuild(self) -> int:
        """Re-index every live document and return how many there are."""
        with self.database.transaction() as connection:
            connection.execute("INSERT INTO document_search(document_search) VALUES ('delete-all')")
            connection.execute("DELETE FROM search_rows")
            connection.execute("DELETE FROM search_dirty_documents")
            rows = connection.execute(
                "SELECT document_id FROM documents WHERE deleted = 0"
            ).fetchall()
            for row in rows:
                self.replace(connection, row["document_id"])
        return len(rows)

    def sync(self, document: Document) -> None:
        """Index canonical state under the writer lock, never a caller's stale snapshot."""
        with self.database.transaction() as connection:
            self.replace(connection, document.document_id)

    def repair_pending(self) -> int:
        """Repair only committed source changes whose index update was interrupted."""
        repaired = 0
        while True:
            with self.database.transaction() as connection:
                rows = connection.execute(
                    "SELECT document_id FROM search_dirty_documents ORDER BY document_id LIMIT 100"
                ).fetchall()
                if not rows:
                    return repaired
                for row in rows:
                    self.replace(connection, row["document_id"])
                repaired += len(rows)

    @staticmethod
    def compile_expression(query: str, *, match_any: bool = False) -> str | None:
        terms = re.findall(r"[\w-]+", query, flags=re.UNICODE)
        if not terms:
            return None
        return (" OR " if match_any else " AND ").join(f'"{term}"*' for term in terms)

    @staticmethod
    def replace(connection: sqlite3.Connection, document_id: str) -> None:
        """Index one document's committed state on ``connection`` and clear its dirty marker.

        Writers that change many documents in one transaction call this per document
        so the index commits with them.
        """
        indexed = connection.execute(
            "SELECT search_id FROM search_rows WHERE document_id = ?", (document_id,)
        ).fetchone()
        if indexed is not None:
            connection.execute(
                "DELETE FROM document_search WHERE rowid = ?", (indexed["search_id"],)
            )
        connection.execute(
            "DELETE FROM search_dirty_documents WHERE document_id = ?", (document_id,)
        )
        document = connection.execute(
            """
            SELECT d.title, d.path, r.content
            FROM documents d LEFT JOIN revisions r ON r.revision_id = d.current_revision_id
            WHERE d.document_id = ? AND d.deleted = 0
            """,
            (document_id,),
        ).fetchone()
        if document is None:
            connection.execute("DELETE FROM search_rows WHERE document_id = ?", (document_id,))
            return
        if indexed is None:
            indexed = connection.execute(
                "INSERT INTO search_rows(document_id) VALUES (?) RETURNING search_id",
                (document_id,),
            ).fetchone()
        metadata = metadata_fields(connection, document_id)
        pdf_search = connection.execute(
            """
            SELECT
                (SELECT group_concat('Page ' || page_number || ' ' || text, ' ')
                    FROM pdf_pages WHERE document_id = ?) AS pages,
                (SELECT group_concat(
                    COALESCE(selected_text, '') || ' ' || COALESCE(note, '') || ' ' || tags_json,
                    ' '
                ) FROM annotations WHERE document_id = ? AND deleted = 0) AS annotations
            """,
            (document_id, document_id),
        ).fetchone()
        connection.execute(
            """
            INSERT INTO document_search(
                rowid, title, path, content, tags, category, authors, revision_summaries
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                indexed["search_id"],
                document["title"],
                document["path"] or "",
                " ".join(
                    value
                    for value in (
                        document["content"],
                        pdf_search["pages"],
                        pdf_search["annotations"],
                    )
                    if value
                ),
                metadata["tags"],
                metadata["category"],
                metadata["authors"],
                metadata["revision_summaries"],
            ),
        )
