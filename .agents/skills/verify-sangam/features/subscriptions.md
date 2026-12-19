# MCP subscriptions

An agent receives changes to a document it can read. Closing the stream stops further reads.

## Sub-features

- `listen` checks idle reads and delivery after an edit.
- `disconnect` checks audit rows after the client closes.
- `reconnect` and `revoke` check a fresh subscription and withdrawn access.

## How to get to it (user POV)

Use an authenticated MCP client at `/mcp` to subscribe to a document.
Edit the document through the REST API, then disconnect and edit again.

## Driving it with just

Preconditions: Build the MCP App with `just build-frontend` before the full protocol check.

- **Edit and disconnect.** Run `just verify-idle`. Require the matching document
  URI in `idle.json`. Agent read counts must stay flat while idle, increase
  after the first PATCH and stay flat after the second PATCH.
- **Reconnect and revoke.** Run `just verify-mcp`. Require a passing
  `mcp-slice.json`, a restored draft after reconnect and closure after token revocation.

## Gotchas

The client read timeout must exceed the quiet interval. A stream lost before
the first edit fails the delivery check.
