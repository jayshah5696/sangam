# Repository rules

- Always use `just` recipes (`just --list`) for setup, formatting, linting, building, testing, and verification. Do not bypass `justfile`.
- Merge through a PR only after required checks pass for its head commit. Never push directly to protected `main`.
- Start from [docs/architecture.md](docs/architecture.md); [docs/adr/README.md](docs/adr/README.md) maps the architectural invariants.
- Fast inner loop: backend `just lint-python` then `just test-backend tests/test_x.py`; frontend `just test-frontend-unit src/x.test.ts` then `just lint-frontend`; run `just test` before finishing.
- Prefer live verification against an isolated instance (`just verify-behavior` or targeted `just verify-*`) over mocks for backend, CLI, API, data-integrity, or performance changes.
- For user-visible browser changes, run `just test-e2e` across affected desktop, narrow, and touch-mobile surfaces before calling the work verified. Run `just format`, `just test`, and `just test-e2e` before `just update-screenshots`.
- Report the tested commit, any uncommitted changes, exact check results, and any checks not run.
- For UI changes, read [DESIGN.md](DESIGN.md) and reuse existing component anatomy and `StateMessage` for loading, empty, error, success, and offline states. Keep editor and preview surfaces owning their overflow cleanly.
- Move non-obvious architectural invariants to [docs/adr/README.md](docs/adr/README.md) rather than inline implementation comments; track workarounds as issues.
