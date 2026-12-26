# Projects and ongoing work

A project groups a Markdown purpose brief together with references to existing
documents, chat conversations, collected PDF passages, and a saved workbench
layout. One document can belong to several projects without copying files or
changing paths. Deleting a project keeps its underlying documents and
conversations.

Project Home also supports [persistent project reviews](project-assignments.md),
return briefings, and controls for server-owned review assignments.

## Work inside a project

Use the menu beside the title on Home to switch, open, or create a project. The
browser remembers your selection. **New project** creates a Markdown document
called the brief. It is separate from the working draft.

- **Documents and roles:** Creating or capturing a document on Home adds it to
  the selected project. On the project page, use **Add document** to add an
  existing document and choose its role (`Source`, `Draft`, `Note`, `Decision`,
  or `Output`). The menu on each row edits the role and notes, makes a draft the
  current draft, makes a document the brief, or removes it from the project.
- **Save and resume tabs:** Open the documents you want and arrange split
  groups. Then choose **Save open tabs for resuming** in the project menu. This
  saves the project's open documents, selected tabs, split ratios, active PDF
  pages, and current chat. **Resume project** restores them. Project document
  URLs carry the project ID so reloading a draft also restores its source pages.
  Passage URLs also carry the PDF page and annotation.
- **Chats:** **Add chat** adds one of your existing chats. **Make current chat**
  chooses the chat that **Resume project** opens. **Start chat** opens workspace
  chat; return to the project to add the new chat.
- **PDF passages:** Add a PDF as a `Source`, create an annotation in the PDF
  reader, and use **Add passage**. Opening a passage goes to the exact PDF page
  and annotation. Removing a source also removes its passages from the project.
  The annotations stay in the PDF.

## Home

Home leads with the current draft and lists the other project documents with
their roles. Without an explicit selection, Home chooses the project with the
most recent document work rather than the latest project metadata edit.

- **Suggested edits:** One row counts every suggested edit that waits for review
  in the workspace, and opens Review.
- **Since your last visit:** Lists changed documents and sources with newer
  versions.
- **Source updates:** Adding a source records its current version. When the
  source changes, Home and the project page show **Source updated**. After you
  check it, choose **Mark source reviewed** on the project page. The project page
  also lists the claims in project drafts that use the source.

## API contract

All routes under `/api/v1/projects` require the trusted human administrator.
Scoped access tokens cannot read or manage projects. Project membership does not
grant document access or override conversation ownership.

- `POST /api/v1/projects`: Creates a project and its optional purpose brief in
  one transaction. Briefs start as pathless Markdown documents so creation has
  no uncommitted filesystem side effects.
- `GET /api/v1/projects`: Returns project summaries including `version`,
  `active_document_id`, and `last_worked_at`.
- `GET /api/v1/projects/{project_id}`: Returns live references and a validated
  layout. Reads prune deleted or detached tabs and clear unavailable brief,
  draft, conversation, and trashed-PDF passage references.
- `PATCH /api/v1/projects/{project_id}` and document-membership updates: Accept
  `expected_version`. Mismatched versions return HTTP `409` so clients can
  refetch while keeping unsaved user input. Omitted fields stay unchanged;
  explicit `null` clears nullable fields.
- `GET /api/v1/projects/available-threads`: Lists the administrator's available
  conversations.
- Document memberships expose `source_revision_id`, `current_revision_id`,
  `source_updated`, `excerpt`, and `updated_at`.

### Idempotency and layout validation

Project mutations accept an optional `Idempotency-Key` in the actor-scoped
namespace. Send your own stable key for safe retries. The server generates a
key when the header is absent. Reusing a key with a different operation or payload returns HTTP
`409`. Identical retries return the committed response without repeating the
accepted audit event (deletion retries return `204`). Replay reads recheck reference availability. A removed document membership,
passage, or conversation returns `404` when it is the replayed resource.
Unavailable references are omitted from project response snapshots. Accepted audit rows,
replay records, and project changes commit atomically; if audit insertion fails,
project creation rolls back its brief too.

Layout JSON uses schema version `1` with the workbench's `root`,
`activeGroupId`, and `recentlyClosed` fields. Every group tab must be a live
project member, every group's selected tab must belong to that group, and splits
preserve direction and ratio. Invalid JSON or invalid tab selections return HTTP
`422`. Reads clear `recentlyClosed` and select the next available tab if the
saved selection has disappeared.

An old staging database that applied a different migration `024` needs a
fresh database or a backup from before that migration. The migrator identifies
applied migrations by version.

## Verification

- `just test-projects`: Failure-first API cases and scale checks.
- `just verify-projects`: Live HTTP proof against an isolated server with SQLite
  checks for audit atomicity and replay. Saves `projects.json` and `doctor.json`
  under `artifacts/verify-sangam/<run-id>/`.
- Browser suite on isolated per-worker servers (desktop Chromium, narrow Chromium, touch
  Chromium, and iPhone WebKit). The spec includes compact-dialog breakpoint
  and landscape checks. Physical devices and live inference need separate runs.

  ```sh
  just test-e2e 'e2e/projects.spec.ts'
  ```

Ordinary browser runs do not overwrite tracked PNG assets. To capture project
review screenshots into Playwright's artifact directory after formatting,
fast tests, and browser checks pass.

```sh
SANGAM_CAPTURE_PROJECTS=1 just test-e2e 'e2e/capture-projects-screenshots.spec.ts'
```
