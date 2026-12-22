# ADR 0010: MCP resource updates and agent events

## Status

Proposed. Sangam supports resource updates today. The SDK upgrade alone
does not enable [MCP Events](https://github.com/modelcontextprotocol/ext-events/blob/main/specification/beta/events/events.mdx).

## Context

The [workspace App](0005-mcp-workspace-bridge-and-app.md) needs the latest
document state. An agent waiting for a proposal needs to know whether a person
applied that specific edit, even if the agent disconnected in the meantime.
A resource update carries only a URI and can skip intermediate changes.

## Decision

Keep the workspace subscription. Add an optional event for a single proposal
when a host can consume it. Solid arrows show today's system. Dashed arrows
show the proposed path and the two alternative delivery modes.

```mermaid
flowchart TD
    U["Workspace, REST or MCP"] --> S["Sangam services check access and commit a change"]
    S --> DB[("SQLite documents and proposals")]
    DB -->|"commit wakes"| R["Python resource monitor reads subscribed URIs"]
    R -->|"subscriptions/listen"| H["Workspace host receives the changed URI"]
    H -->|"resources/read"| A["App refreshes clean views and keeps drafts"]
    DB -.-> E["Python Events extension checks access and reads applied revision"]
    E -.->|"events/poll · preferred"| C["Agent host saves cursor and deduplicates event IDs"]
    E -.->|"events/stream"| C
    E -.->|"events/subscribe"| W["Webhook receiver"]
    W -.-> C
    C -.-> T["Host decides whether to resume the waiting task"]
```

The host checks for `io.modelcontextprotocol/events` and calls `events/list`
to discover event names, arguments and delivery modes. Hosts without support
continue to use [resource subscriptions](../mcp.md) or read current state.

## Options

| Delivery | Best use | Cost and recovery |
| --- | --- | --- |
| Resource updates today | Refresh an open view | Each stream reads after a commit and every 30 seconds when idle. Reconnect and read again. |
| Poll, preferred | Wait for one proposal on stateless HTTP | The SDK makes periodic requests. Resume with a cursor. Latency depends on the interval. |
| Push | React quickly while connected | Keep a stream per subscription. Resume with a cursor after disconnect. Commit notifications give timely change detection. |
| Webhook | Reach a host without an open stream | Register and renew a callback. Validate destinations, sign deliveries and handle retries. |

[TypeScript client and core 2.6.0](https://github.com/modelcontextprotocol/typescript-sdk/releases/tag/v2.6.0)
provide experimental Events support. MCP Apps 2.2.0 handles the embedded UI.
An external agent uses its own client. Upgrading Sangam's host cannot enable
Events in another host.

[Python MCP 2.4.0](https://github.com/modelcontextprotocol/python-sdk/releases/tag/v2.4.0)
provides custom methods. Prefer native server support when available. If a
workflow needs Events sooner, implement discovery and polling through those
methods. A separate TypeScript server would duplicate access and lifecycle
checks across processes.

## Change detection

`Database.transaction()` calls each subscriber after a commit that changed rows.
The call runs on the committing thread. A subscriber that fails is logged and
does not affect the write. Each listen stream passes the wakeup to its event
loop, then reads its URIs with the connected token.

- Subscribe before the first read, and clear the wakeup before each read. A
  commit during a read then causes another read. Unsubscribe when the stream
  ends.
- Wait 50 ms after a wakeup, and start reads at least 250 ms apart. One write
  operation commits 3 to 7 times within 50 ms (REST update: 3, MCP proposal
  apply: 7), so it usually costs one read. A stream reads at most four times a
  second under constant writes. The earlier 1 s poll allowed one. Each agent
  read adds an audit row for each URI.
- Recheck an idle stream every 30 seconds. This finds token expiry and writes
  that do not notify: another process, or a statement outside `transaction()`.
- A read of a resource should not commit rows through `transaction()`, or the
  stream wakes itself. Audit rows for reads normally use the audit worker's own
  connection. If audit falls back to a direct write, the 250 ms spacing limits
  the loop.

## Catalog changes

Sangam sends no list-changed notifications.

- Tools (`search`, `execute`, `present`, `mcp_app`), resources (the App HTML
  only) and resource templates are registered once when the server starts. No
  code adds or removes them, and there are no prompts. These lists are the same
  for every token.
- `skills/list` does change at runtime, with registered skills and the token's
  read grants. [SEP-2640](https://modelcontextprotocol.io/seps/2640-skills-extension)
  defines no list-changed notification for it, and Python MCP 2.4.0 has none for
  skills. `resources/list_changed` would announce a list that did not change.
  Clients list skills again, or subscribe to `sangam://skill/{skill_id}` to
  follow one skill. Revisit this if the extension defines a notification or a
  target host relies on `resources/list_changed` for skills.
- The SDK advertises `listChanged: true` for tools, prompts and resources. The
  listen acknowledgement does not include those filters.

## Invariants and consequences

- Start with `proposal.applied` filtered by proposal ID. Use the committed
  applied revision and time in `chat_proposals`. Approval alone does not
  establish that the edit committed.
- Check current access on every delivery. Return IDs and time only. An event
  never grants permission to edit or publish.
- Establish a cursor before waiting and reconcile current state to catch an
  edit that already committed. Persist progress after handling the event.
  Repeated delivery of one event ID must not repeat a side effect.
- A single applied result supports recovery while the record exists. If a
  cursor expires, read current state again. A history of every document edit
  would require retained revisions or a durable event log.
- Consider execution completion, assistant completion and publication next.
  Verify each has a durable result and a waiting consumer before adding it.
