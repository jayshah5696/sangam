# ADR 0001: Lock ordering, audit admission backpressure, and shutdown draining

## Status

Accepted

## Context

Sangam coordinates a single SQLite database, a materialized workspace file tree, paired backups, background PDF extraction, chat runs, MCP execution threads, and an append-only activity audit ledger inside one process. Deadlocks, unbounded memory growth, or premature thread cancellation during shutdown can corrupt paired state or drop committed audit records.

## Decision

1. **Canonical document and generation lock ordering (`access.py`, `access_base.py`, `mutations.py`)**
   - Never hold a document lock while waiting for a mutation generation; an active pipeline may need that document lock to finish before a queued backup starts.
   - Re-entrant nested storage calls inside a thread that already owns a mutation generation reuse that generation rather than waiting again and deadlocking against a queued backup.
   - A thread holds at most one generation role. Mutations nest inside mutations, but nesting that involves `exclusive()` (a backup or a folder move) would wait on its own thread, so `MutationCoordinator` raises `RuntimeError` instead of deadlocking.
   - Authorize a change against the path read after its lock or generation is held. A path read earlier can belong to another scope by the time the change runs. Folder metadata changes and folder moves therefore take an `authorize` callback that runs inside the generation (`access_folders.py`, `organization.py`).
   - Never acquire an arbitrary idempotency replay target lock while holding the source document lock. Instead, unwind all locks, release any unused admission ticket, and re-enter with all required document locks acquired in one canonical order.
   - Never expand an audit byte reservation inside a committing transaction or wait for audit capacity while holding document locks. Retry from the outer boundary with the larger reservation bound.
   - Evaluate idempotency replay before HTTP precondition checks, but never before authorization.
   - Validate HTTP conditional mutation guards before any filesystem side effect, then validate again inside the committing storage transaction through the replay lookup.

2. **Audit ledger admission, backpressure, and failure propagation (`activity.py`, `access_base.py`)**
   - Any audit worker startup failure marks audit admission unhealthy immediately.
   - Every commit failure in the audit worker is delivered back to producers through their futures.
   - When a producer cannot expand its byte reservation immediately, it releases its provisional byte credits to break circular wait and waits fairly in FIFO order at the head of the expansion queue.
   - When an operation fails and recording the failure audit event also raises, chain the audit error onto the original operation error instead of masking it.

3. **Separate-connection read audits vs. SQLite writer locks (`chat_profiles.py`, `chat_skills.py`, `mcp_skills.py`)**
   - Agent document reads enqueue an audit record on another SQLite connection. Complete audited reads before taking a SQLite writer lock (such as pinning a profile, registering a skill, or exporting a skill bundle).
   - Skill manifest builds use `BEGIN IMMEDIATE` transactions so source revisions and the published manifest come from one consistent snapshot.

4. **Backup snapshot and shared connections (`backup.py`, `db.py`)**
   - The backup barrier covers only two steps: opening a read transaction that pins the database, and hard linking the workspace files. The database copy and the archive run after writes resume. Never move slow work back inside the barrier.
   - Hard links are safe because every workspace write replaces a file by rename and never edits it in place. A new writer must keep that rule, or the archive can hold bytes from a later generation. A file system without hard links falls back to a copy inside the barrier.
   - `Database.session()` gives one thread one connection for one audited operation. Each `transaction()` inside it still commits on its own. A session must not cross threads.

5. **Storage ownership locks (`storage_ownership.py`)**
   - Combine path locks (which cover first boot before files exist) with an inode lock on the opened SQLite file descriptor so hard-link aliases under different workspace roots cannot bypass single-owner enforcement.

6. **Ordered shutdown draining (`api.py`, `chat.py`, `chat_runtime.py`, `chat_store.py`, `pdf_runtime.py`, `mcp_server.py`, `mcp_skills.py`, `assistant_requests.py`)**
   - A cancelled `asyncio` await cannot cancel a committing SQLite or parser thread. Request slots and transactions remain owned by the worker until the thread completes.
   - Shutdown drains owned in-flight writes (assignments, backups, PDF scheduler, chat admission/store, MCP pending commits, and activity worker) within their bounded deadlines instead of cancelling committed work.
   - `api.py` defers individual shutdown errors until every writer has stopped, retains storage ownership lock on any unsafe shutdown, and then raises the first captured failure.
   - Spooled PDF uploads wait for in-flight disk writes to finish before closing temporary files on cancellation.
   - MCP execution callbacks left finishing on a thread after a cancelled host wait stay counted against the same admission bound and are drained before `api.py` closes services or releases storage ownership.
   - `SangamMcp` moves through `init`, `running`, `draining`, and `closed`. Only `running` admits new work. `draining` still accepts settlements, which record how running executions ended.
   - Every MCP storage thread starts through `SangamMcp.submit` or `SangamMcp.blocking`, and every assistant request thread starts through `AssistantRequests.storage`. Both keep the thread registered when its caller is cancelled. `SangamMcp.close` returns only when both sets are empty, and raises `TimeoutError` after 10 seconds so `api.py` retains storage ownership. Do not call `asyncio.to_thread` directly on these surfaces.

## Consequences

- Every new write surface must obey the lock hierarchy: generation lock before document locks, audited reads before SQLite writer locks, and outer-boundary retries for expanded audit budgets.
- Shutdown handlers must bound draining without abruptly cancelling thread-pool commits.
