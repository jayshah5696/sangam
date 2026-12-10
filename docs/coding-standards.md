# Coding standards

Automated checks (`just lint`, `just typecheck`, `just test`, `just test-docs`) enforce Python/TypeScript types, Ruff/Oxlint/ESLint rules, implementation comment bans, CSS design tokens, chat capability parity, and OpenAPI compatibility. Reviewers check the remaining judgment calls:

- Keep functions focused on one clear responsibility; reconsider functions above ~40 lines when splitting improves clarity.
- Use context managers for resource cleanup and locks for shared mutable state; verify thread safety and avoid hiding blocking I/O inside async helpers.
- Use `is not None` when zero or an empty value is valid; validate external I/O payloads with Pydantic or Zod at the boundary.
- Review error paths for retry safety, rollback/cleanup, and preserved failure evidence; never swallow errors or substitute fake fallback data.
- Use a local lint suppression only with the exact rule code when necessary, and record non-obvious invariants in [docs/adr/README.md](adr/README.md).
- For new custom lint or invariant checks, write failure cases first and prove valid code still passes.
