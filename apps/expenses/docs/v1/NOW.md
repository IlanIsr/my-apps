# Expenses V1 — now

The continuation point: where the project stands, what is forbidden, what is open. Keep it under 60 lines and rewrite it at the end of each work block — history goes to `PROGRESS.md`, reasons to `DECISIONS.md`. Never a real financial figure here.

## State (2026-12-10)

- **Phase 12 accepted** by the user on 2026-12-10 (D-052): candidate `fbd0d84`, tag `expenses-v1-phase12-accepted`. Phases 0–12 approved. **Phase 13 (production cutover) is being prepared, not started**: its plan of record is `CUTOVER.md`; every production write, migration of a shared database, merge, deployment or deletion needs its own explicit authorisation.
- The accepted real data lives on `v1-real` (reconstruction + every approved change, audited), verified against the private approved-state baseline. Production still runs the legacy application from `main`; its legacy data equals the 2026-12-01 manifest (read-only check, 2026-12-10). Preview deployments of `expenses-v1` stay disabled (P13-7).
- No month is closed or reviewed; nothing was sent.

## Hard limits

- Stay in the current phase: each phase ends with a report and waits for the user's approval.
- Never touch production, `main` or the accepted synthetic `preprod` data; never merge into `main`; never deploy real data to Vercel.
- No financial data change on `v1-real` without the user's approval. No month closing, email or report from the real data.
- On the local real-data application, look and navigate only: a selector, a section toggle or a language switch writes a preference. Interaction checks run on the synthetic `e2e` branch.
- The Neon branch chain `backup-2026-12-01` → `v1-real-rollback-rehearsal` → `v1-real-checkpoint-12-5` → `v1-real` stays as it is; delete a branch only on the user's explicit request naming it.
- The repository is public: no real value, private wording, identifier or profile of the data in code, docs, fixtures or commit messages (commit guard: `scripts/privacy/`; standard: `CODING_STANDARDS.md`). Reports with figures go to the protected folder only.
- Never sign in on the user's behalf; never edit application files while a Playwright run is in progress.

## Where things are

| Need | Place |
|---|---|
| Real data, decisions, reports, incident notes | `~/expenses-backups/phase12/` (protected, never in Git) — final deliverables in its `final-…/` folder; Phase 12.7 in `phase-12.7/` (proposals, verification, follow-up) |
| Credentials | `~/.config/my-apps/expenses/` (one file per environment); the real-data branch: `~/expenses-backups/phase12/v1-real.env` |
| Local real-data application | `node scripts/legacy-migration/dev-real.mjs` → http://localhost:3014 (loopback only; checks its own sign-in page; the previous application's pages are redirected there) |
| Findings of the acceptance, their status and tests | `ACCEPTANCE-12.7.md` |
| Reintegration plan, tooling, rollback | `RESTORE.md` (§7 rollback from the checkpoint) |
| Production cutover plan (inventory, data path, order, rollback, go / no-go, decisions) | `CUTOVER.md` |
| Why something was decided | `DECISIONS.md` — grep the id (`D-035` … `D-052` cover Phase 12) |
| What was done, phase by phase | `PROGRESS.md` |
| Services from the terminal | `CLI.md` (`pnpm --filter expenses cli … --env real`) |

## Open items

- **User — Phase 13 decisions** (`CUTOVER.md` §9): data path A or B, the code prerequisites P13-1 / P13-2 and the legacy maintenance deployment, Preview reactivation, production email, receipt photo reading, the window.
- **Before the cutover:** P13-1 (no migration in a production build), P13-2 (maintenance mode), the one-time V1 data copy (rehearsed), runtime grants on `fin`, the final regression, the physical device and PDF checks.
- **After the cutover:** delete the temporary tooling (`scripts/legacy-migration/`, `app/api/reports/diagnostic/`, the `real` target) — keep the protected evidence (`CUTOVER.md` §8).
- **Provisional:** the financed purchase's representation (projections only; its adjustment is an estimate).
- **Backlog, non-blocking (Trello):** historical unresolved operations, historical loan allocation, card cash withdrawals from quick entry, automatic Prime synchronisation, loan fees in category details with non-budget operations hidden, Cibus allowance, several card issuers, the remaining mobile / accessibility checks — links in `PROGRESS.md` § Open items.

## Checks

`pnpm --filter expenses test` (unit + in-memory integration), `pnpm lint`, `pnpm check-types`; real-database tests `pnpm --filter expenses test:db`; journeys `pnpm --filter expenses test:e2e` (Neon `e2e` branch — not while the local real-data server runs: one `next dev` per app directory).
