# Expenses V1: progress

Continuation point for every session. Update it at the end of each work block. Never put real financial figures here.

- **Branch:** `expenses-v1`. Its Vercel Preview deployments use Neon `preprod`.
- **Production:** untouched until Phase 13 is approved.

## Status by phase

| Phase | Status |
|---|---|
| 0: Audit and preparation | 🟡 in progress |
| 1: Financial foundations | 🟡 started (domain primitives) |
| 2–13 | ⬜ |

## Phase 0: audit and preparation

**Done**
- Audited the existing app: about 12.2k LOC; 12 tables and 12 migrations; no tests; parsing is client-side; every list loads in full. The reusable parts are listed in PLAN.md ("Reuse rather than rewrite").
- Read the design handoff: README, handoff, architecture, deliverables, traceability, handoff-screens, regression-results, tokens, bundle.css.
- **Production backup (2026-12-01):**
  - Neon branch `backup-2026-12-01` (`br-snowy-cherry-b95t720x`, no compute), copied from `main` before any change.
  - Encrypted JSON dump in `~/expenses-backups/expenses-prod-2026-12-01.json.enc`, decryption verified.
  - The dump's row counts match `main`: 13 tables including the drizzle journal, and one owner.
- Created git branch `expenses-v1` from `main` (`preprod` = `main` = `358c262`).
- Installed the test tooling: Vitest (projects `unit`, `integration-fast`, `integration-db`), fast-check, PGlite and tsx. Added a turbo `test` task and the root `pnpm test`.
- Wrote `docs/v1/`: PLAN (the approved plan), DECISIONS, TRACEABILITY (212 requirements, plus a phase/status/evidence column), and this file.

**Remaining**
- The prototype source (`project/prototype/*`) is blocked; see DECISIONS D-009. The user downloads `project/` locally. This blocks O-001..O-006, not the earlier phases.
- Playwright is installed in Phase 3, when the first UI journeys exist.
- A Neon `test` branch is needed for `integration-db`: create it from `preprod`, schema only, before the first real-database test.

## Phase 1: financial foundations

**Done**
- (in progress) `domain/money.ts`, `domain/dates.ts`, `domain/allocation.ts`, with their unit and property tests.

## Commands

```
pnpm --filter expenses test        # unit + PGlite integration
pnpm --filter expenses test:db     # real Neon test branch (guarded, needs EXPENSES_TEST_DATABASE_URL)
pnpm --filter expenses lint && pnpm --filter expenses check-types
```
