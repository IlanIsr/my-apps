# Expenses V1: progress

The continuation point for every session; update it at the end of each work block. Never put real financial figures here.

- **Branch:** `expenses-v1`. Vercel Preview deploys it against Neon `preprod`; its build applies the migrations to `preprod` (additive: the V1 model lives in the Postgres schema `fin`, the legacy `public` tables are untouched).
- **Production:** untouched until Phase 13 is approved.

## Status by phase

| Phase | Status |
|---|---|
| 0: Audit and preparation | ✅ done, except the prototype download (D-009) |
| 1: Financial foundations | 🟡 core done; remaining work is listed below |
| 2–13 | ⬜ |

## Phase 0: audit and preparation (done)

**Audit**
- Existing app: about 12.2k LOC, 12 tables and 12 migrations, no tests, client-side parsing, every list loaded in full.
- Design handoff: read in full, except `project/prototype/*` (D-009).

**Production backup (2026-12-01)**
- Neon branch `backup-2026-12-01` (`br-snowy-cherry-b95t720x`).
- Encrypted dump in `~/expenses-backups/`; it decrypts correctly and its row counts match `main`.

**Repository and tooling**
- Git branch `expenses-v1` created from `main`.
- Vitest (projects `unit`, `integration-fast`, `integration-db`), fast-check, PGlite and tsx.
- Turbo `test` task.
- Docs: PLAN, DECISIONS, TRACEABILITY (212 requirements), ACCOUNTING.

**Neon `test` branch**
- Branch `br-bitter-pond-b939b4o1`, endpoint `ep-restless-dust-b9xm02l9`. Created schema-only, so no personal data was copied.
- It is used only by `test:db`, and is guarded by `tests/db/target.json` plus `EXPENSES_TEST_DATABASE_URL` in the git-ignored `.env.test.local`.

## Phase 1: financial foundations

**Done (TDD)**

Domain modules:
- `domain/money.ts`: integer agorot, `MoneySum` (BigInt, guarded), `mulDiv`, `cashRound` (identical to the legacy rule on non-negative amounts), strict shekel parsing.
- `domain/dates.ts`: date-only strings, Asia/Jerusalem "today", month maths, clamped monthly recurrence.
- `domain/allocation.ts`: largest remainder, with property tests.
- `domain/accounting.ts`: the posting model.
  - Actual totals count confirmed postings only.
  - Postings carry their commitment id; transfer legs are dated by their own settlements.
  - Instalments follow P14, including incomplete schedules and refunds that cancel instalments.
  - Card bills: `linkedNet` is derived from linked operations; the unreconciled residual is posted by the bill; debit dates are checked.
  - Documented in `ACCOUNTING.md`.

Schema `fin` (migration `0012_fin_schema`):
- Tables: categories, accounts, cards, merchants and aliases, stores, commitments, transactions, allocations, settlements, links, audit log.
- Every table has a composite FK on `owner_id`; CHECKs handle NULLs explicitly; money columns are kept to the safe-integer range; business dates are DATE columns.
- The FKs also enforce store↔merchant, card↔account and commitment↔kind consistency, and that a card bill is a `card_settlement`.

Triggers (migration `0013_fin_triggers`):
- `updated_at` on every update. The transaction revision is bumped by any change to its allocations, settlements or links.
- Category tree: two levels at most, same kind as the parent, no cycles. Merges: no chains, no self-merge.
- Deferred aggregate checks, taken under `NO KEY UPDATE` locks: allocations total, settlements total (per leg for transfers), card-bill dates, refund/reimbursement totals and the commitment match.
- Delete guards: a card-reconciled transaction, a purchase that has refunds, or a commitment still in use cannot be deleted.
- The audit log is append-only.

Services:
- `server/core.ts`: context, `ServiceError` with stable codes, the Postgres-error mapping, `inTransaction`, audit.
- `server/validate.ts`: zod input validation.
- `server/transactions.ts`: create, get, delete (with a stale-revision check), list, and `toOperation`.

**Tests:** 158 green. Unit: money, dates, allocation, accounting. PGlite: migrations, about 37 database invariants, the services and cross-tenant isolation. Real Neon: migrations from scratch, neon-http batch atomicity, concurrent settlements, refunds, category moves, revision bumps, isolation on the production driver.

**Remaining in Phase 1**
- The production DB client: a `neon-serverless` Pool for services (`db/fin-client.ts`), while the legacy `db/client.ts` keeps serving the legacy UI.
- An update-transaction service (with revisions); posting extraction for a period (`postingsForRange`).
- Reference services: categories, accounts, cards, merchants and stores. These start Phase 2.

## Phase 2 — settings and references

**Done**
- Domain: `config-history.ts` (versions by effective month, change modes current/next/custom, retroactive months), `references.ts` (name keys, default categories incl. income + financial fees), `format.ts` (money/percent/dates per locale, exact, no bidi marks), `preferences.ts` (schema + defaults, client-safe).
- Schema `0014_fin_references`, `0015_fin_references_more`: card debit config only in `card_config_versions`; `user_preferences`; one active merchant per name, one active store per name per merchant; store address; joint accounts; transactions follow a moved store (FK `ON UPDATE CASCADE`).
- Services (all owner-scoped, audited, previews + stale checks for merges/moves): categories, merchants/aliases/stores, accounts/cards, preferences.
- UI foundation (T-008…T-013): route groups `(legacy)` / `(v1)`, design tokens + approved component CSS scoped to `html.ex-app`, IBM Plex fonts, server-rendered theme/language/direction/privacy, privacy-aware `Amount`/`Percent`/`Sensitive`, shell (3 tabs, À vérifier, privacy eye + level menu, settings, mobile tab bar), HeroUI controls in `ex-*` dress, ConfirmDialog with impact rows, Collapsible, Alert, EmptyState.
- Settings pages: Général, Catégories, Commerçants et magasins, Comptes et cartes — FR/EN/HE.
- Tests: 209 green (unit, PGlite, real Neon).

**E2E infrastructure (user approval 2026-12-01)**
- Neon branch `e2e` (`br-round-bread-b9qm7pvx`, endpoint `ep-plain-breeze-b9ukqsty`, created schema-only), guarded by `tests/e2e/target.json` (exact endpoint match; main, preprod and test endpoints forbidden) and refusing anything but Clerk `sk_test_`/`pk_test_` keys. URL in git-ignored `.env.e2e.local`.
- `playwright.config.ts`: dedicated `next dev` on :3014 with `DATABASE_URL` = e2e branch; projects desktop + mobile (Pixel 7). `pnpm --filter expenses test:e2e`.
- `tests/e2e/global.setup.ts`: resets the e2e branch (drop schemas, apply every migration) and gets-or-creates the Clerk dev test user by `external_id` (`expenses-e2e-playwright`) — idempotent; `clerkSetup()` testing token. No change to application auth.
- `tests/e2e/settings.spec.ts`: privacy level saved + server-rendered, language switch FR→EN→HE→FR, sub-category stored under its parent, merchant + Hebrew alias + store, account + deferred card with its debit configuration, mobile tab bar — each asserts the stored rows.
- **Blocked:** the Clerk development instance is social-only (Google/Apple), so a test user can have no email/username, and Clerk refuses a sign-in ticket for a user without an identifier ("The given token doesn't have an associated identification"). Needs the user to enable one identifier (email, or username) in the **development** instance only — then the setup attaches it to the test user and the journeys run.

**Remaining before Phase 2 is closed**
- Visual check of the four settings pages by the user (sign-in is Google-only; I cannot sign in for them) — or an E2E test user (needs the user's OK to create a Clerk test user in the dev instance).
- Duplicate merchant review shares the Phase 6 detector; « usage and related transactions » per category comes with the register (Phase 3).

## Open items for the user

- **D-009:** download the design's `project/` folder (artifact Files pane) to a folder outside the repo. That unblocks O-001..O-006.

## Commands

```
pnpm --filter expenses test        # unit + PGlite integration
pnpm --filter expenses test:db     # real Neon test branch (guarded)
pnpm --filter expenses lint && pnpm --filter expenses check-types
```
