# ADR 0008: Generated API schema layer and the frontend overlay rules

## Status

Accepted

## Context

`frontend/src/api.ts` used to hand-copy every response schema from the backend models. The copies drifted from the reviewed OpenAPI contract in `docs/api/openapi-baseline.json`: length and range limits were missing, names differed, and new response fields went unnoticed. The backend already keeps that baseline in step with the running application through `scripts/verify_openapi_contract.py`.

The baseline describes each model in validation mode. A field with a default is listed as optional there, although FastAPI serializes every field of a response model. The contract is therefore looser than the wire format for presence, and the workbench is written against fields that are always present.

## Decision

1. **The contract owns the schema and type layer.**
   - `frontend/scripts/generate-api.mjs` runs `@hey-api/openapi-ts` with its Zod plugin over the baseline and writes `frontend/src/generated/zod.gen.ts`, one Zod schema and one inferred type per component schema. The file is formatted with the repository Prettier configuration and contains no comments, so every lint rule applies to it unchanged.
   - `just generate-api-schemas` regenerates the file. `pnpm run lint` starts with `check:api`, which regenerates in memory and fails when the committed file differs, so `just lint-frontend` and `just test-frontend` reject a stale or hand-edited file.
   - Generated output is never edited by hand. A contract change is made in the backend, accepted with `just update-openapi-baseline`, and followed by `just generate-api-schemas`.

2. **`api.ts` holds only what the contract cannot express.** Each exported schema is the generated schema, or a thin overlay on it, in one of these forms:
   - `.required({...})` for response fields that the contract lists as optional because the model has a default. The field stays present and non-`undefined` for the workbench.
   - `.extend({...})` with `.default(...)` where the workbench tolerates an absent collection and reads an empty one.
   - `.extend({...})` with a narrower type where the contract is untyped: activity event details, reconciliation conflict kinds, task-state effects, the JSON value type of chat effect payloads, and error details.
   - A `discriminatedUnion` over the generated organization operation members, because the contract inlines that union.
   - A transform for saved-view filters, which the workbench reads in its own camelCase form.
   - Frontend-only schemas with no contract counterpart: chat effect preview payloads, publication mini-app input, the project role display order, and the three responses that the contract leaves untyped (`health`, `cancel`, `search/reindex`).

3. **Value constraints follow the contract in both directions.** Lengths, ranges, patterns, and integer types come from the generated schemas. Frontend-only lower bounds that the contract does not state were dropped instead of being kept as a second source.

4. **Unknown keys are stripped, not rejected.** Generated objects use `z.object`, so a field added by a newer server does not fail an older client.

## Consequences

- An overlay in `api.ts` is a recorded gap between the contract and the wire format. When the backend states the constraint, the overlay is deleted.
- A response field that the contract newly requires fails type checking in fixtures that omit it, which is the intended signal.
- Upgrading `@hey-api/openapi-ts` can change the generated text; regenerate and review the diff in the same change.
