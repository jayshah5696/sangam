---
name: verify-sangam
description: Verify Sangam server changes over live HTTP and MCP. Use for idle CPU, readiness access logs, subscription cleanup, and PDF worker regressions.
---

# Verify Sangam

## Launch

Read the [feature map](features/README.md). From the repository root on Linux,
run `just setup` in a fresh checkout. Run `just verify-idle` for the idle and
logging checks. It starts Uvicorn on loopback port 8902 with access logs and MCP
enabled. It creates a private temporary database, workspace and backup directory,
runs migrations, disables scheduled backups and waits for readiness. The probe
creates its own document and read token. No production credentials are needed.

Use `just verify-idle 8912` for a concurrent run on a different free port.
Each run has its own control file. Never target a running user instance.

## Doctor

Require `Doctor PASS` before driving the server. The wrapper runs the read-only
doctor automatically. Check the PID, URL, schema, SQLite integrity and readiness
checks in `doctor.json`. For a manually launched `just verify-control launch 8902`
session, use `just verify-doctor` in the same shell with the same TMPDIR. Do not
use that command to inspect another wrapper's private session.

## Drive

Follow each relevant feature recipe. `just verify-idle` runs
`scripts/verify_idle.py` against the real API and MCP transport. Use
`just verify-mcp` for revocation and reconnect and `just verify-api-reliability`
for PDF processing. Run `just build-frontend` before the full MCP check.

## Evidence

Keep the command, commit, exit status and printed run directory under
`artifacts/verify-sangam/`. Require a successful exit and the mapped evidence.
Compare the requests and notifications with the persisted audit counts or PDF
rows. Report missing paths and failures separately. Never save bearer keys or raw
logs containing credentials. Local results do not establish production CPU use.

## Cleanup

The recipes stop their own process and remove scratch data on exit, including
failures. Confirm the printed cleanup message and that the JSON files remain.
For a manual session only, run `just verify-control cleanup` in its original
environment. Never kill processes by name or remove evidence.
