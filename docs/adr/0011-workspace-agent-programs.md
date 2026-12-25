# ADR 0011: Workspace agent programs over the app's own operations

## Status

Accepted as an optional mode that is off by default.

## Context

Chat had 28 tools, each written by hand for one job. An owner could do more in the
app than chat could: read the change history of the whole workspace, resolve a
comment, make a backup, or change a setting. Each gap needed a new tool, and each
tool added text to every model request. Work on many documents needed one model
turn for each step.

## Decision

Give the model one tool, `run_program`. It runs a Python program in the Monty
sandbox. The functions in the program are the operations in the app's OpenAPI
schema.

```mermaid
flowchart LR
    M["Model"] -->|"run_program"| P["Monty sandbox"]
    P -->|"await update_document(...)"| A["WorkspaceActions"]
    A -->|"in-process request as the owner"| R["FastAPI routes"]
    R --> S["Application services"]
    S --> DB[("SQLite and activity ledger")]
    M -->|"control_screen"| B["Owner's browser"]
```

The document tools stay unchanged for the other permission modes, for agent
tokens, and for MCP assistant requests.

## Invariants

- A program reaches the workspace only through `WorkspaceActions`. Do not pass
  services, repositories, or file handles into the sandbox.
- `PRINCIPAL_SCOPE_KEY` is an ASGI scope key. A network client cannot set it.
  Never read the principal from a header or a body.
- `resolve_principal` calls `reauthorize` for an in-process principal, so a revoked
  principal fails on the next call.
- An operation that returns a secret must be in `BLOCKED`. Check this list when you
  add an endpoint that returns a token, a key, or a signed link.
- An operation that can send a stored credential to another server, or widen an agent
  token, must be in `BLOCKED` too. Provider connection changes, tests, and model
  refreshes are there because a new base URL receives the key.
- An action that has started always finishes, and its change is reported, even when the
  program did not wait for it. Otherwise the model can repeat a change that was saved.
- Do not change the document tools' schemas for this mode. One extra value in the
  `search_workspace` filter made the model skip its inspection step more often.
- The mode requires YOLO, because a program has no point at which a person can
  approve one of its changes.
- `control_screen` opens a page after the answer ends. Opening the page earlier
  can close the chat that must return the tool result.
- `chat_agent_settings` version 1 means that the owner has never saved a choice.
  The server environment stays in force until then.

## Consequences

- A new endpoint is available to the agent at once. Its name, description, and
  field names become part of the prompt, so write them for a reader.
- The action list adds about 23,000 characters to each request. That is about half
  the size of the document tool definitions.
- A program that fails partway leaves its earlier changes in place. The result
  lists those changes. There is no rollback across documents.
- Prompt injection has a wider reach than with the document tools. The agent can
  publish or capture a URL, and each of these can send workspace data to another
  server. Per-action permissions are future work.

## Alternatives

- **More tools.** Each gap would still need code, and the prompt would keep growing.
- **Read-only SQL.** A prototype showed that a common table expression with the name
  of an allowed view could bypass the SQLite authorizer. SQL would also skip path
  scopes and the activity ledger.
- **A shell or a file tool.** Writes would skip revisions and reconciliation.
