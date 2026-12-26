from __future__ import annotations

import json
import time
from concurrent.futures import ThreadPoolExecutor

from sangam.application import (
    build_application_services,
    initialize_application_state,
)
from sangam.config import Settings
from sangam.schemas import (
    AddProjectDocument,
    CreateProject,
    UpdateProject,
)
from sangam.security import Principal


def test_project_query_plan_uses_indexes(settings: Settings) -> None:
    """Verify that SQLite EXPLAIN QUERY PLAN confirms indexes are utilized."""
    database = initialize_application_state(settings)
    with database.connection() as conn:
        plan = conn.execute(
            "EXPLAIN QUERY PLAN SELECT project_id, name, updated_at "
            "FROM projects ORDER BY updated_at DESC"
        ).fetchall()
        plan_text = " ".join(row["detail"] for row in plan)
        assert "projects_updated_at_idx" in plan_text, (
            f"Expected projects_updated_at_idx: {plan_text}"
        )

        plan_created = conn.execute(
            "EXPLAIN QUERY PLAN SELECT project_id, name, created_at "
            "FROM projects ORDER BY created_at DESC"
        ).fetchall()
        plan_created_text = " ".join(row["detail"] for row in plan_created)
        assert "projects_created_at_idx" in plan_created_text, (
            f"Expected projects_created_at_idx: {plan_created_text}"
        )

        plan_doc_lookup = conn.execute(
            "EXPLAIN QUERY PLAN SELECT project_id, role "
            "FROM project_documents WHERE document_id = ?",
            ("doc-123",),
        ).fetchall()
        plan_doc_text = " ".join(row["detail"] for row in plan_doc_lookup)
        assert "project_documents_doc_idx" in plan_doc_text, (
            f"Expected project_documents_doc_idx: {plan_doc_text}"
        )

        plan_thread_lookup = conn.execute(
            "EXPLAIN QUERY PLAN SELECT project_id FROM project_threads WHERE thread_id = ?",
            ("thread-123",),
        ).fetchall()
        plan_thread_text = " ".join(row["detail"] for row in plan_thread_lookup)
        assert "project_threads_thread_idx" in plan_thread_text, (
            f"Expected project_threads_thread_idx: {plan_thread_text}"
        )


def test_list_projects_reads_documents_only_through_memberships(settings: Settings) -> None:
    """Documents are looked up by ID from each project's memberships, never listed."""
    services = build_application_services(settings)
    with services.projects.database.session(), services.projects.database.connection() as conn:
        statements: list[str] = []
        conn.set_trace_callback(statements.append)
        services.projects.list_projects()
        conn.set_trace_callback(None)
        [listing] = [sql for sql in statements if "last_worked_at" in sql]
        plan = [row["detail"] for row in conn.execute(f"EXPLAIN QUERY PLAN {listing}")]

    memberships = [step for step in plan if step.split()[1] == "pd"]
    documents = [step for step in plan if step.split()[1] == "d"]
    assert len(memberships) == 2, plan
    assert all("(project_id=?)" in step for step in memberships), plan
    assert len(documents) == 4, plan
    assert all("(document_id=?)" in step for step in documents), plan


def test_list_projects_counts_live_documents_only(settings: Settings) -> None:
    """Deleted documents and the brief are left out, and empty projects are kept."""
    services = build_application_services(settings)
    principal = Principal.trusted_human(
        actor_id=settings.trusted_human_actor_id,
        display_name=settings.trusted_human_display_name,
        operation_id="list-live-documents",
    )
    live, deleted = (
        services.documents.create_document(
            title=name,
            path=f"{name}.md",
            content=name,
            actor_id=principal.actor_id,
            idempotency_key=f"create-{name}",
        )
        for name in ("live", "deleted")
    )
    projects = {
        name: services.projects.create_project(
            principal, CreateProject(name=name, create_brief=name == "brief only")
        ).project_id
        for name in ("mixed", "all deleted", "empty", "brief only")
    }
    for name, document in (("mixed", live), ("mixed", deleted), ("all deleted", deleted)):
        services.projects.add_document(
            principal,
            projects[name],
            AddProjectDocument(document_id=document.document_id, role="source"),
        )
    services.documents.delete_document(
        document_id=deleted.document_id,
        expected_revision_id=deleted.current_revision_id,
        summary=None,
        actor_id=principal.actor_id,
        idempotency_key="delete-deleted",
    )

    listed = {
        project.name: (project.document_count, project.last_worked_at)
        for project in services.projects.list_projects(principal)
    }

    assert listed == {
        "mixed": (1, live.updated_at),
        "all deleted": (0, None),
        "empty": (0, None),
        "brief only": (1, None),
    }


def test_project_scale_and_latency_benchmarks(settings: Settings) -> None:
    """Benchmark high-cardinality project operations for sub-millisecond response times."""
    services = build_application_services(settings)
    principal = Principal.trusted_human(
        actor_id=settings.trusted_human_actor_id,
        display_name=settings.trusted_human_display_name,
        operation_id="perf-scale",
    )

    doc_ids: list[str] = []
    for i in range(50):
        doc = services.documents.create_document(
            title=f"Research Subject {i}",
            path=f"research/doc_{i:03d}.md",
            content=f"# Research Subject {i}\nContent for document {i}.",
            actor_id=principal.actor_id,
            idempotency_key=f"perf-seed-doc-{i}",
        )
        doc_ids.append(doc.document_id)

    project_ids: list[str] = []
    for p_idx in range(200):
        proj = services.projects.create_project(
            principal,
            CreateProject(
                name=f"Project Initiative {p_idx:03d}",
                description=f"Automated benchmark project number {p_idx}",
                create_brief=False,
            ),
        )
        project_ids.append(proj.project_id)

        for d_offset in range(5):
            target_doc_id = doc_ids[(p_idx + d_offset) % len(doc_ids)]
            services.projects.add_document(
                principal,
                proj.project_id,
                AddProjectDocument(
                    document_id=target_doc_id,
                    role="source" if d_offset > 0 else "draft",
                    notes=f"Reference note {d_offset}",
                ),
            )

    list_latencies: list[float] = []
    for _ in range(100):
        t0 = time.perf_counter()
        projects = services.projects.list_projects()
        t1 = time.perf_counter()
        list_latencies.append((t1 - t0) * 1000.0)

    list_latencies.sort()
    p95_list = list_latencies[95]
    avg_list = sum(list_latencies) / len(list_latencies)

    assert len(projects) == 200
    assert avg_list < 25.0, f"Average list_projects latency too high: {avg_list:.2f}ms"
    assert p95_list < 40.0, f"p95 list_projects latency too high: {p95_list:.2f}ms"

    get_latencies: list[float] = []
    for p_id in project_ids:
        t0 = time.perf_counter()
        detail = services.projects.get_project(p_id)
        t1 = time.perf_counter()
        assert detail is not None
        assert len(detail.documents) == 5
        get_latencies.append((t1 - t0) * 1000.0)

    get_latencies.sort()
    p95_get = get_latencies[190]
    avg_get = sum(get_latencies) / len(get_latencies)

    assert avg_get < 10.0, f"Average get_project latency too high: {avg_get:.2f}ms"
    assert p95_get < 25.0, f"p95 get_project latency too high: {p95_get:.2f}ms"


def test_concurrent_project_mutations(settings: Settings) -> None:
    """Validate project layout snapshots and document memberships under concurrent access."""
    services = build_application_services(settings)
    principal = Principal.trusted_human(
        actor_id=settings.trusted_human_actor_id,
        display_name=settings.trusted_human_display_name,
        operation_id="perf-concurrency",
    )

    proj = services.projects.create_project(
        principal,
        CreateProject(
            name="Concurrent Project",
            description="Testing concurrency",
            create_brief=False,
        ),
    )

    docs = [
        services.documents.create_document(
            title=f"Concurrent doc {i}",
            path=f"concurrent/doc_{i}.md",
            content=f"Concurrent doc {i}",
            actor_id=principal.actor_id,
            idempotency_key=f"concurrent-doc-{i}",
        )
        for i in range(20)
    ]

    errors: list[Exception] = []

    def add_doc_worker(doc_id: str, idx: int) -> None:
        try:
            services.projects.add_document(
                principal,
                proj.project_id,
                AddProjectDocument(
                    document_id=doc_id,
                    role="source",
                    pinned_page=idx + 1,
                ),
            )
        except Exception as e:  # noqa: BLE001
            errors.append(e)

    def update_layout_worker(worker_idx: int) -> None:
        try:
            services.projects.update_project(
                principal,
                proj.project_id,
                UpdateProject(
                    workbench_state_json=json.dumps(
                        {
                            "schemaVersion": 1,
                            "activeGroupId": f"worker-{worker_idx}",
                            "recentlyClosed": [],
                            "root": {
                                "kind": "group",
                                "id": f"worker-{worker_idx}",
                                "tabs": [],
                                "activeTabId": None,
                            },
                        }
                    ),
                ),
            )
        except Exception as e:  # noqa: BLE001
            errors.append(e)

    with ThreadPoolExecutor(max_workers=8) as executor:
        futures = []
        for i, doc in enumerate(docs):
            futures.append(executor.submit(add_doc_worker, doc.document_id, i))
            futures.append(executor.submit(update_layout_worker, i))
        for f in futures:
            f.result()

    assert not errors, f"Errors during concurrent mutations: {errors}"

    detail = services.projects.get_project(proj.project_id)
    assert detail is not None
    assert len(detail.documents) == 20
