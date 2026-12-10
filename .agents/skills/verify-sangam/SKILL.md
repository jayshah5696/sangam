---
name: verify-sangam
description: Empirically verify Sangam backend, API, CLI, data-integrity, and performance changes against an isolated live instance using just verify-behavior and targeted just verify-* recipes.
disable-model-invocation: true
---

# Verify Sangam

Use an isolated live Sangam instance rather than mocks whenever verifying backend, CLI, API, security, MCP, backup, or performance behavior.

## Principles

- Run `just verify-behavior` or the targeted `just verify-*` recipe (`just --list` for current recipes).
- Use a private `TMPDIR` when another verification instance may be running, and clear inherited `SANGAM_TOKEN` for owner-mode CLI checks.
- Confirm mutations with a subsequent independent read-only view (API, CLI, or SQLite check), not just the mutation response.
- Never report skipped live LLM evals (missing credentials) as passing model verification; report observed passes out of actual cases run.
- Always clean up ephemeral server processes while preserving evidence artifacts under `artifacts/verify-sangam/`.
