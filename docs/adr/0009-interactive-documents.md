# ADR 0009: Isolated interactive documents and host-mediated capabilities

## Status

Accepted. The workspace capabilities below are proposals.

## Context

A research report can plot results locally. Opening a cited PDF requires
workspace access. A reader should be able to follow a citation without giving
the report a copy of the PDF.

Sangam already isolates interactive HTML and gives
[publication mini-apps](../architecture.md#publication-mini-apps) a narrow
bridge for inference. We adopt the separation between generated code and host
actions described in [OpenAI's Intelligent UI article](https://openai.com/index/how-we-built-intelligent-ui/).

## Decision

Keep interactive documents as ordinary, revisioned HTML files. Treat document
scripts as untrusted regardless of who wrote them. Permission to run JavaScript
grants no workspace access.

```mermaid
flowchart TD
    D["Sandboxed HTML revision"] --> L["Render, compute, and keep local state"]
    D -->|Typed request| H["Sangam host validates the frame and message"]
    H -->|Existing publication action| P["Check publication access and pinned manifest"]
    H -.->|Proposed workspace action| W["WorkspaceAccessService checks current access and scope"]
    P --> I["Run the allowed inference"]
    W --> C["Open a citation in Sangam"]
    W --> R["Return an allowed excerpt"]
    W --> E["Submit a proposal for review"]
```

The dashed line marks the proposed workspace bridge. Today, only a publication
with a bound mini-app can use the bridge to invoke inference.

## Invariants

- Keep scripts inside the isolated preview described in [ADR 0002](0002-security-boundaries-and-redaction.md).
  Block direct network connections by default. Require explicit policy for exceptions.
- The host checks the sending frame and message schema. It keeps credentials
  outside the document and exposes only named actions. Publications never
  inherit the owner's workspace permissions.
- Bind each workspace grant to the requesting document revision, action, and
  allowed targets. A new revision cannot reuse the previous revision's grant.
- The server checks the grant and the caller's current authority on every
  request. Use the existing workspace access and audit path. Deny requests
  outside either scope, even if the host accepted the message.
- Return only the data the action requires. Opening a citation returns no source
  text. A proposal grants no authority to apply the edit.

## Proposed vertical phases

Each phase delivers a complete reader workflow. Stop after any phase if it meets
the need.

| Phase | Reader workflow | Permission and acceptance check |
| --- | --- | --- |
| 1. Follow a citation | Select a reference in a report. Sangam opens the cited page at the pinned revision. | Navigation only. The frame gets no PDF text. If access expires, the page stays closed. |
| 2. Compare excerpts | Select two approved passages and compare them inside the report. | Read only the granted passages at their pinned revisions. Reject a request for a neighboring passage. |
| 3. Propose a correction | Select a correction in the report and review the diff in Sangam. Approval saves a new revision. | Allow proposal submission only. Recheck authority and the expected revision on approval. Reject stale edits. |

## Consequences

The browser handles rendering and local interaction. Sangam needs no custom
compiler or document format. Outside Sangam, a self-contained report can still
plot its data, but actions that need the host are unavailable.

Phase 2 lets document code read private text. Before enabling it, verify that
the frame cannot send that text to external destinations, including through
navigation. Keep citation navigation available independently of excerpt access.
