from __future__ import annotations

import sqlite3
from importlib import resources
from pathlib import Path

import pytest

from sangam.db import Database


def test_initialize_is_idempotent(tmp_path: Path) -> None:
    database = Database(tmp_path / "nested" / "sangam.sqlite3")

    database.initialize()
    database.initialize()

    with database.connection() as connection:
        versions = connection.execute(
            "SELECT version FROM schema_migrations ORDER BY version"
        ).fetchall()
        indexes = {
            row["name"]
            for row in connection.execute(
                "SELECT name FROM sqlite_master WHERE type = 'index'"
            ).fetchall()
        }
    assert [row["version"] for row in versions] == [
        "001",
        "002",
        "003",
        "004",
        "005",
        "006",
        "007",
        "008",
        "009",
        "010",
        "011",
        "012",
        "013",
        "014",
        "015",
        "016",
        "017",
        "018",
        "019",
        "020",
        "021",
        "022",
        "023",
        "024",
        "025",
        "026",
        "027",
        "028",
        "029",
        "030",
        "031",
        "032",
        "033",
        "034",
        "035",
        "036",
        "037",
        "038",
        "039",
        "040",
        "041",
        "042",
        "043",
        "044",
        "045",
        "046",
        "047",
        "048",
        "049",
        "050",
        "051",
    ]
    assert {
        "document_comments_document_idx",
        "document_comments_revision_idx",
        "projects_created_at_idx",
        "projects_updated_at_idx",
        "project_documents_doc_idx",
        "project_threads_thread_idx",
        "project_annotations_ann_idx",
        "chat_run_sources_run_idx",
        "chat_proposals_run_idx",
        "operation_events_revision_outcome_created_idx",
        "documents_deleted_updated_idx",
        "documents_category_idx",
        "document_trust_events_document_created_idx",
        "publication_events_publication_created_idx",
        "chat_proposals_apply_key_idx",
        "operation_events_operation_created_idx",
        "operation_events_created_idx",
        "actor_token_events_token_created_idx",
        "operation_events_token_created_idx",
        "operation_events_resource_created_idx",
        "operation_events_action_created_idx",
        "operation_events_error_created_idx",
        "chat_effects_thread_attention_idx",
        "activity_problem_acknowledgements_actor_created_idx",
        "chat_skills_actor_project_idx",
    } <= indexes


def test_migration_023_preserves_existing_proposals(tmp_path: Path) -> None:
    database = Database(tmp_path / "pre-023.sqlite3")
    migrations = [
        migration for migration in database._migration_inventory() if migration.version < "023"
    ]
    with database.connection() as connection:
        connection.execute(
            """
            CREATE TABLE schema_migrations (
                version TEXT PRIMARY KEY,
                name TEXT,
                checksum TEXT,
                applied_at TEXT NOT NULL
            )
            """
        )
        for migration in migrations:
            rebuilds_referenced_tables = migration.sql.startswith("-- sangam:foreign-keys-off")
            if rebuilds_referenced_tables:
                connection.execute("PRAGMA foreign_keys = OFF")
            connection.executescript("BEGIN IMMEDIATE;\n" + migration.sql)
            connection.execute(
                """
                INSERT INTO schema_migrations(version, name, checksum, applied_at)
                VALUES (?, ?, ?, ?)
                """,
                (
                    migration.version,
                    migration.name,
                    migration.checksum,
                    "2026-09-01T00:00:00+00:00",
                ),
            )
            connection.commit()
            if rebuilds_referenced_tables:
                connection.execute("PRAGMA foreign_keys = ON")
    with database.transaction() as connection:
        connection.execute(
            "INSERT INTO actors(actor_id, display_name, actor_type, created_at) "
            "VALUES (?, ?, ?, ?)",
            ("human:legacy", "Legacy", "human", "2026-09-01T00:00:00+00:00"),
        )
        connection.execute(
            """
            INSERT INTO documents(
                document_id, title, content_type, path, current_revision_id,
                content_hash, size_bytes, materialization_state, created_by, created_at, updated_at
            ) VALUES ('doc-legacy', 'Legacy', 'text/markdown', 'legacy.md', NULL,
                'hash', 7, 'none', 'human:legacy', '2026-09-01T00:00:00+00:00',
                '2026-09-01T00:00:00+00:00')
            """
        )
        connection.execute(
            """
            INSERT INTO revisions(
                revision_id, document_id, content, content_hash, size_bytes, actor_id,
                operation, created_at
            ) VALUES ('rev-legacy', 'doc-legacy', 'Legacy', 'hash', 7, 'human:legacy',
                'create', '2026-09-01T00:00:00+00:00')
            """
        )
        connection.execute(
            "UPDATE documents SET current_revision_id = 'rev-legacy' "
            "WHERE document_id = 'doc-legacy'"
        )
        connection.execute(
            """
            INSERT INTO chat_threads(
                thread_id, created_by, document_id, data_json, created_at, updated_at
            )
            VALUES ('thread-legacy', 'human:legacy', 'doc-legacy', '{}',
                '2026-09-01T00:00:00+00:00', '2026-09-01T00:00:00+00:00')
            """
        )
        connection.execute(
            """
            INSERT INTO chat_proposals(
                proposal_id, thread_id, document_id, expected_revision_id, content,
                summary, status, created_at
            ) VALUES ('proposal-legacy', 'thread-legacy', 'doc-legacy', 'rev-legacy',
                'Updated', 'Legacy proposal', 'pending', '2026-09-01T00:00:00+00:00')
            """
        )

    database.initialize()

    with database.connection() as connection:
        proposal = connection.execute(
            "SELECT content, context_id FROM chat_proposals WHERE proposal_id = 'proposal-legacy'"
        ).fetchone()
        assert proposal["content"] == "Updated"
        assert proposal["context_id"] is None


def test_activity_filter_query_plans_use_investigation_indexes(tmp_path: Path) -> None:
    database = Database(tmp_path / "activity-query-plan.sqlite3")
    database.initialize()
    with database.transaction() as connection:
        connection.execute(
            """
            INSERT INTO actors(actor_id, display_name, actor_type, created_at)
            VALUES ('agent:test', 'Test Agent', 'client', '2026-09-01T00:00:00+00:00')
            """
        )
        connection.executemany(
            """
            INSERT INTO operation_events(
                event_id, operation_id, actor_id, token_id, action, resource_type,
                resource_id, outcome, error_code, created_at
            ) VALUES (?, ?, 'agent:test', NULL, ?, 'document', ?, ?, ?, ?)
            """,
            [
                (
                    f"event-{index}",
                    f"operation-{index // 2}",
                    "update" if index % 3 else "read",
                    f"doc-{index % 40}",
                    "denied" if index % 11 == 0 else "accepted",
                    "authorization_denied" if index % 11 == 0 else None,
                    f"2026-09-01T00:{index // 60:02d}:{index % 60:02d}+00:00",
                )
                for index in range(1_000)
            ],
        )
        plans = {
            "token": connection.execute(
                """
                EXPLAIN QUERY PLAN SELECT * FROM operation_events
                WHERE token_id = ? ORDER BY created_at DESC LIMIT 50
                """,
                ("agt_test",),
            ).fetchall(),
            "resource": connection.execute(
                """
                EXPLAIN QUERY PLAN SELECT * FROM operation_events
                WHERE resource_type = ? AND resource_id = ?
                ORDER BY created_at DESC LIMIT 50
                """,
                ("document", "doc_test"),
            ).fetchall(),
            "error": connection.execute(
                """
                EXPLAIN QUERY PLAN SELECT * FROM operation_events
                WHERE error_code = ? ORDER BY created_at DESC LIMIT 50
                """,
                ("authorization_denied",),
            ).fetchall(),
        }
    descriptions = {}
    for name, rows in plans.items():
        descriptions[name] = " ".join(row["detail"] for row in rows)
    assert "operation_events_token_created_idx" in descriptions["token"]
    assert "operation_events_resource_created_idx" in descriptions["resource"]
    assert "operation_events_error_created_idx" in descriptions["error"]


def test_failing_migration_rolls_back_the_whole_file(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    migrations = tmp_path / "migrations"
    migrations.mkdir()
    (migrations / "001_failing.sql").write_text(
        "CREATE TABLE partial_state(value TEXT);\n"
        "INSERT INTO partial_state(value) VALUES ('should roll back');\n"
        "THIS IS NOT SQL;\n",
        encoding="utf-8",
    )
    monkeypatch.setattr("sangam.db.resources.files", lambda _package: migrations)
    database = Database(tmp_path / "sangam.sqlite3")

    with pytest.raises(sqlite3.OperationalError):
        database.initialize()

    with database.connection() as connection:
        partial_table = connection.execute(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'partial_state'"
        ).fetchone()
        applied = connection.execute("SELECT version FROM schema_migrations").fetchall()
    assert partial_table is None
    assert applied == []


def test_audit_event_identity_migration_preserves_events_and_allows_correlation(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    migration_source = resources.files("sangam.migrations")

    def stage_migrations(destination: Path, *, through: str) -> None:
        destination.mkdir()
        for migration in migration_source.iterdir():
            if migration.name.endswith(".sql") and migration.name.split("_", 1)[0] <= through:
                (destination / migration.name).write_text(
                    migration.read_text(encoding="utf-8"), encoding="utf-8"
                )

    previous_migrations = tmp_path / "previous-migrations"
    stage_migrations(previous_migrations, through="013")
    monkeypatch.setattr("sangam.db.resources.files", lambda _package: previous_migrations)
    database = Database(tmp_path / "audit-upgrade.sqlite3")
    database.initialize()
    created_at = "2026-07-22T12:00:00.000000+00:00"
    with database.transaction() as connection:
        connection.execute(
            """
            INSERT INTO actors(actor_id, display_name, actor_type, identity_kind, created_at)
            VALUES ('agent:test', 'Test Agent', 'client', 'agent', ?)
            """,
            (created_at,),
        )
        connection.execute(
            """
            INSERT INTO operation_events(
                operation_id, actor_id, action, resource_type, outcome, created_at
            ) VALUES ('request-1', 'agent:test', 'read', 'document', 'accepted', ?)
            """,
            (created_at,),
        )

    current_migrations = tmp_path / "current-migrations"
    stage_migrations(current_migrations, through="014")
    monkeypatch.setattr("sangam.db.resources.files", lambda _package: current_migrations)
    database.initialize()

    with database.transaction() as connection:
        preserved = connection.execute(
            "SELECT event_id, operation_id, action FROM operation_events"
        ).fetchone()
        connection.execute(
            """
            INSERT INTO operation_events(
                event_id, operation_id, actor_id, action, resource_type, outcome, created_at
            ) VALUES ('event-2', 'request-1', 'agent:test', 'search', 'document',
                'accepted', ?)
            """,
            (created_at,),
        )
        correlated_count = connection.execute(
            "SELECT count(*) AS count FROM operation_events WHERE operation_id = 'request-1'"
        ).fetchone()["count"]

    assert tuple(preserved) == ("request-1", "request-1", "read")
    assert correlated_count == 2


def test_publication_idempotency_migration_preserves_existing_keys(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    migration_source = resources.files("sangam.migrations")

    def stage_migrations(destination: Path, *, through: str) -> None:
        destination.mkdir()
        for migration in migration_source.iterdir():
            if migration.name.endswith(".sql") and migration.name.split("_", 1)[0] <= through:
                (destination / migration.name).write_text(
                    migration.read_text(encoding="utf-8"), encoding="utf-8"
                )

    phase_four_migrations = tmp_path / "phase-four-migrations"
    stage_migrations(phase_four_migrations, through="007")
    monkeypatch.setattr("sangam.db.resources.files", lambda _package: phase_four_migrations)
    database = Database(tmp_path / "sangam.sqlite3")
    database.initialize()
    created_at = "2026-07-18T12:00:00+00:00"
    with database.transaction() as connection:
        connection.execute(
            """
            INSERT INTO actors(actor_id, display_name, actor_type, identity_kind, created_at)
            VALUES ('human:test', 'Test Human', 'human', 'human', ?)
            """,
            (created_at,),
        )
        connection.execute(
            """
            INSERT INTO phase_four_idempotency_keys(
                actor_id, idempotency_key, operation, request_hash, resource_id, created_at
            ) VALUES ('human:test', 'existing-publication-key', 'publish', 'digest',
                'publication-id', ?)
            """,
            (created_at,),
        )

    current_migrations = tmp_path / "current-migrations"
    stage_migrations(current_migrations, through="008")
    monkeypatch.setattr("sangam.db.resources.files", lambda _package: current_migrations)
    database.initialize()

    with database.connection() as connection:
        migrated = connection.execute(
            """
            SELECT operation, request_hash, resource_type, resource_id, completed_at
            FROM mutation_idempotency_keys
            WHERE actor_id = 'human:test' AND idempotency_key = 'existing-publication-key'
            """
        ).fetchone()
        duplicate_table = connection.execute(
            """
            SELECT 1 FROM sqlite_master
            WHERE type = 'table' AND name = 'phase_four_idempotency_keys'
            """
        ).fetchone()
    assert tuple(migrated) == (
        "publish",
        "digest",
        "publication",
        "publication-id",
        created_at,
    )
    assert duplicate_table is None


def test_pdf_migration_preserves_phase_four_documents_and_publications(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    migration_source = resources.files("sangam.migrations")

    def staged(destination: Path, through: str) -> Path:
        destination.mkdir()
        for migration in migration_source.iterdir():
            version = migration.name.split("_", 1)[0]
            if migration.name.endswith(".sql") and version <= through:
                (destination / migration.name).write_text(
                    migration.read_text(encoding="utf-8"), encoding="utf-8"
                )
        return destination

    phase_four = staged(tmp_path / "phase-four", "008")
    monkeypatch.setattr("sangam.db.resources.files", lambda _package: phase_four)
    database = Database(tmp_path / "upgrade.sqlite3")
    database.initialize()
    now = "2026-07-18T12:00:00+00:00"
    with database.transaction() as connection:
        connection.execute(
            """
            INSERT INTO actors(actor_id, display_name, actor_type, identity_kind, created_at)
            VALUES ('human:test', 'Test Human', 'human', 'human', ?)
            """,
            (now,),
        )
        connection.execute(
            """
            INSERT INTO documents(
                document_id, title, content_type, path, current_revision_id,
                content_hash, size_bytes, materialization_state, file_hash,
                deleted, created_by, created_at, updated_at
            ) VALUES ('doc-1', 'Existing HTML', 'text/html', 'existing.html', NULL,
                'hash', 4, 'clean', 'hash', 0, 'human:test', ?, ?)
            """,
            (now, now),
        )
        connection.execute(
            """
            INSERT INTO revisions(
                revision_id, document_id, parent_revision_id, content, content_hash,
                size_bytes, actor_id, operation, summary, created_at
            ) VALUES ('rev-1', 'doc-1', NULL, 'test', 'hash', 4,
                'human:test', 'create', NULL, ?)
            """,
            (now,),
        )
        connection.execute(
            "UPDATE documents SET current_revision_id = 'rev-1' WHERE document_id = 'doc-1'"
        )
        connection.execute(
            """
            INSERT INTO publications(
                publication_id, document_id, slug, access_policy, version, active,
                created_by, updated_by, created_at, updated_at
            ) VALUES ('pub-1', 'doc-1', 'existing', 'public', 0, 1,
                'human:test', 'human:test', ?, ?)
            """,
            (now, now),
        )

    current = staged(tmp_path / "current", "009")
    monkeypatch.setattr("sangam.db.resources.files", lambda _package: current)
    database.initialize()

    with database.connection() as connection:
        document = connection.execute(
            "SELECT content_type, current_revision_id FROM documents WHERE document_id = 'doc-1'"
        ).fetchone()
        publication = connection.execute(
            "SELECT document_id FROM publications WHERE publication_id = 'pub-1'"
        ).fetchone()
        pdf_table = connection.execute(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'pdf_documents'"
        ).fetchone()
    assert tuple(document) == ("text/html", "rev-1")
    assert publication["document_id"] == "doc-1"
    assert pdf_table is not None


def test_migration_024_project_tables_and_indexes(tmp_path: Path) -> None:
    database = Database(tmp_path / "projects.sqlite3")
    database.initialize()
    with database.transaction() as connection:
        connection.execute(
            """
            INSERT INTO actors(actor_id, display_name, actor_type, created_at)
            VALUES ('human:test', 'Test Human', 'human', '2026-09-01T00:00:00+00:00')
            """
        )
        connection.execute(
            """
            INSERT INTO documents(
                document_id, title, content_type, path, current_revision_id,
                content_hash, size_bytes, materialization_state, created_by,
                created_at, updated_at
            ) VALUES (
                'doc-brief', 'Brief', 'text/markdown', 'brief.md', NULL,
                'hash', 5, 'none', 'human:test', '2026-09-01T00:00:00+00:00',
                '2026-09-01T00:00:00+00:00'
            )
            """
        )
        connection.execute(
            """
            INSERT INTO projects(
                project_id, name, description, brief_document_id, workbench_state_json,
                created_by, created_at, updated_at
            ) VALUES (
                'proj-1', 'Test Project', 'A test project', 'doc-brief', '{"tabs":[]}',
                'human:test', '2026-09-01T00:00:00+00:00', '2026-09-01T00:00:00+00:00'
            )
            """
        )
        connection.execute(
            """
            INSERT INTO project_documents(
                project_id, document_id, role, pinned_page, notes, created_at
            ) VALUES (
                'proj-1', 'doc-brief', 'draft', 1, 'Draft brief',
                '2026-09-01T00:00:00+00:00'
            )
            """
        )

    with database.connection() as connection:
        project = connection.execute(
            "SELECT name, brief_document_id FROM projects WHERE project_id = 'proj-1'"
        ).fetchone()
        doc = connection.execute(
            "SELECT role, pinned_page FROM project_documents WHERE project_id = 'proj-1'"
        ).fetchone()
        assert project["name"] == "Test Project"
        assert project["brief_document_id"] == "doc-brief"
        assert doc["role"] == "draft"
        assert doc["pinned_page"] == 1

        plan_created = connection.execute(
            "EXPLAIN QUERY PLAN SELECT * FROM projects ORDER BY created_at DESC"
        ).fetchall()
        detail_created = " ".join(row["detail"] for row in plan_created)
        assert "projects_created_at_idx" in detail_created

        plan_doc = connection.execute(
            "EXPLAIN QUERY PLAN SELECT * FROM project_documents WHERE document_id = ?",
            ("doc-brief",),
        ).fetchall()
        detail_doc = " ".join(row["detail"] for row in plan_doc)
        assert "project_documents_doc_idx" in detail_doc


def test_migration_051_keeps_the_existing_index_searchable(tmp_path: Path, monkeypatch) -> None:
    database = Database(tmp_path / "pre-051.sqlite3")
    migrations = database._migration_inventory()
    with monkeypatch.context() as legacy:
        legacy.setattr(
            Database,
            "_migration_inventory",
            staticmethod(lambda: [item for item in migrations if item.version < "051"]),
        )
        database.initialize()
    with database.transaction() as connection:
        for name in ("alpha", "beta"):
            connection.execute(
                "INSERT INTO document_search(document_id, title, content) VALUES (?, ?, ?)",
                (f"doc-{name}", name, f"{name} wording"),
            )
        connection.execute("DELETE FROM document_search WHERE document_id = 'doc-alpha'")

    database.initialize()

    query = (
        "SELECT s.document_id FROM document_search JOIN search_rows s "
        "ON s.search_id = document_search.rowid WHERE document_search MATCH ?"
    )
    with database.transaction() as connection:
        assert [row[0] for row in connection.execute(query, ("wording",))] == ["doc-beta"]
        connection.execute("DELETE FROM document_search WHERE rowid = 2")
        assert connection.execute(query, ("wording",)).fetchall() == []


def test_session_shares_one_connection_and_reports_only_real_changes(tmp_path: Path) -> None:
    database = Database(tmp_path / "session.sqlite3")
    database.initialize()
    commits: list[str] = []
    database.subscribe(lambda: commits.append("commit"))
    with database.session():
        with database.connection() as outer, database.transaction() as inner:
            assert inner is outer
            inner.execute("CREATE TABLE notes(value TEXT)")
            inner.execute("INSERT INTO notes VALUES ('kept')")
        assert commits == ["commit"]
        with database.transaction() as connection:
            connection.execute("SELECT * FROM notes").fetchall()
        assert commits == ["commit"]
        with pytest.raises(ValueError), database.transaction() as connection:
            connection.execute("INSERT INTO notes VALUES ('lost')")
            raise ValueError
        with database.connection() as connection:
            assert [row[0] for row in connection.execute("SELECT value FROM notes")] == ["kept"]
    with pytest.raises(sqlite3.ProgrammingError):
        outer.execute("SELECT 1")
