# ADR 0004: Search passage extraction, PDF durability, and revision-pinned publishing

## Status

Accepted

## Context

Sangam indexes Markdown, HTML, PDF pages, and annotations in SQLite FTS5, stores immutable PDFs on disk, and publishes pinned document revisions over HTTP. These subsystems balance latency on large corpora with strict consistency and idempotency guarantees.

## Decision

1. **Post-`LIMIT` passage location (`service.py`, `search_passages.py`, `chat_tools.py`, `schemas.py`)**
   - Running SQLite FTS `snippet()` inside the query executes on every matching document before `LIMIT`. Instead, FTS ranks and pages matching documents, and Sangam locates up to `MAX_MATCHES = 3` passages afterward for only the returned page (`search_matches` is populated on search results and `null` elsewhere).
   - `document_search` is a contentless FTS5 table, so `snippet()` and column reads return nothing. `search_rows` maps each `document_id` to its FTS rowid. Metadata excerpts come from canonical rows through `metadata_fields`, and SQLite 3.43 or newer is required for `contentless_delete`.
   - Passage scanning folds accents the same way the FTS tokenizer does, while it keeps the original offsets, so every document that ranks can also show its passage.
   - `_commit` indexes the new head inside the committing transaction. A failed index update therefore fails the write instead of leaving a stale index.
   - Passage scanning caps hits at `MAX_HITS_PER_SOURCE = 200` so repetitive documents stop early while still finding the densest window.
   - PDF page queries prefilter using SQLite `instr(lower(text), prefix) > 0`; because SQLite `lower()` folds ASCII only, the SQL filter is purely a prefilter and the Python regex makes the exact match decision.
   - Snippets stay within paragraph boundaries (headings are reported separately in `heading`), escape literal `[[` and `]]` to `[ [` and `] ]` so clients do not misinterpret them as highlight markers, and use a stable sort to preserve source priority (`text`, then `pages`, then `annotations`) within equal scores.
   - Chat search results include `page_number` when a hit comes from a PDF so responses can cite the exact page.

2. **PDF import reconciliation and background extraction (`pdf_research.py`, `pdf_runtime.py`)**
   - If a PDF import was interrupted after the durable file rename on disk but before SQLite committed, retry adopts the existing file only when its SHA-256 matches the caller's exact bytes; a different file remains a validation conflict.
   - For text documents, a null `file_hash` means the current path has no confirmed Sangam write. New paths use no-overwrite materialization and adopt an existing file only when its hash matches the intended revision. A different file leaves the committed revision pending for reconciliation. Cleanup of an unconfirmed old path removes it only if its hash matches the previous revision. Explicitly restoring database content may overwrite it.
   - When hard links are unavailable, no-overwrite materialization reserves the destination with exclusive creation before replacing it. A crash can leave an empty reservation, and an external replacement between the reservation check and the rename can be overwritten.
   - Background extraction atomically claims a pending PDF row in SQLite before spawning the parser subprocess so concurrent workers never double-parse the same document.
   - Parser subprocess stderr/stdout diagnostics are redirected to a temporary file (`parser.log`) rather than an in-memory pipe so noisy corrupt PDFs cannot exhaust memory.
   - Every parser failure (including plugin errors) is persisted in SQLite so the UI can surface status and offer retry.
   - Only a `failed` extraction can be retried. The retry moves the row to `pending` and deletes earlier pages and their search text in one transaction. Page reads return rows only while the status is `ready`, so stale pages are never served.
   - PDFium is not thread-safe (`pdf_page_image.py`, `pdf_page_renderer.py`). The server process never imports it. Each page image render runs in its own child process, which serializes PDFium use without a lock and lets a deadline kill a stuck render. Keep `pypdfium2` imports inside the child module.

3. **Revision-pinned publications, conditional headers, and metadata idempotency (`publication.py`, `conditions.py`, `service.py`, `schemas.py`, `activity.py`, `security.py`, `projects.py`)**
   - Publications pin an immutable `revision_id` that readers see until deliberately updated, while also returning `document_revision_id` (current head) so clients can detect draft drift. Creating a publication defaults `revision_id` to the current head; patching omits `revision_id` to keep the published revision unchanged.
   - Publication changes read the publication, document, and revision inside the transaction that writes them. Document state, active state, version, app manifest, and read access to linked page assets (`require_read`) are all checked there, so the commit cannot publish a state that no check saw.
   - Trashing a document hides its publication and revokes its unlisted tokens in the same transaction. Restoring the document makes a public page available again, but an unlisted page needs a newly issued link.
   - Publication idempotency fingerprints include `revision_id` only when explicitly supplied so retries from clients that did not specify a revision continue to match.
   - Metadata-only document updates bind their idempotency key to the unchanged head revision (`revision_id` is `None` for non-document resource mutations in `idempotency.py`).
   - HTTP `If-Match` / `If-None-Match` parsing follows RFC list syntax: empty list members between commas are skipped, while a wholly empty header value is rejected.
   - Cross-surface changes (such as chat effects) record `via` (for example `"chat-effect:<id>"`) and `approved_by` on `Principal` and in `operation_events.detail_json`, allowing activity queries to filter by surface prefix (`LIKE '{via}-%'`).
   - Project creation clears any prior audit target set by an auto-created brief document in the same transaction so the outer project operation records the project ID as its target.
   - Choosing a project draft updates active tab selection while preserving saved sources and split groups.

4. **Verify before publish for backups (`backup.py`)**
   - A backup set is built and verified in a staging directory, then published by one rename. Only verified sets are listed, count as fresh for the daily schedule, or count toward retention.
   - One lock covers create, verify, restore, delete, and retention, so no call can delete a set that another call is reading. Retention never prunes the set that was just created.

## Consequences

- Search, PDF extraction, and publication changes must preserve bounded scan budgets, SHA-256 adoption checks, and revision-pinning semantics.
