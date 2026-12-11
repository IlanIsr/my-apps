# Expenses V1 — now

The continuation point: where the project stands, what is forbidden, what is open. Keep it under 60 lines and rewrite it at the end of each work block — history goes to `PROGRESS.md`, reasons to `DECISIONS.md`. Never a real financial figure here.

## State (2026-12-11)

- **Phase 12 accepted** (D-052, tag `expenses-v1-phase12-accepted` → `fbd0d84`, kept).
- **Phase 13 prepared, rehearsed and corrected. It stops at the production authorisation gate.**
  - The runbook is `CUTOVER.md`: path B, with the corrections B1 and R1–R5 (D-055) and the final QA findings (D-056: rollback by actual state, `cutover-state.mjs`).
  - The production candidate `v1-production-candidate` is built and verified. Its writes stay frozen until the user approves reopening (runbook step 15).
  - Candidate tags (all kept): `expenses-v1-phase13-candidate`, `-candidate-2` (D-055), **`-candidate-3` = `7975b427592c5b16a61cdd36560c4d170d2c0cc0` (D-056, the one to accept; `CUTOVER.md` step 11 checks it)**.
- **Production (2026-12-11):** the legacy application with its maintenance patch, maintenance off (`main` = `cd6752d`); Neon `main` (= the 2026-12-01 manifest) and the candidate are **protected**; the six other applications are unchanged (`358c262`).
- **Incident 2026-12-10** (`INCIDENT-2026-12-10.md`). Before any database-heavy work, follow `INFRASTRUCTURE_BUDGET.md`.
- Preview deployments of `expenses-v1` run on `preprod` (synthetic) through a restricted runtime role (D-3).
- No month is closed or reviewed; nothing was sent.

## Hard limits

- Stay in the current phase: each phase ends with a report and waits for the user's approval. **The cutover needs the user's explicit authorisation**, and so do each of its **[user]** / **[approval]** steps.
- Never touch production, `main` or the accepted synthetic `preprod` data. Never merge into `main`, and never deploy real data to Vercel. Never connect a Preview to `v1-real` or to the production candidate.
- No financial data change on `v1-real` or on the candidate without the user's approval. No month closing, email or report from the real data.
- The candidate's runtime role stays frozen until step 15 of the runbook (the user's explicit approval). Its credentials live only in `~/expenses-backups/phase13/`.
- A child of a protected branch (`main`, the candidate) gets new passwords: the tooling's `--from <parent>` isolation does not apply to it (`CUTOVER.md` step 7).
- On the local real-data application, look and navigate only. Interaction checks run on the synthetic `e2e` branch.
- Delete a Neon branch only on the user's explicit request naming it: the chain `backup-2026-12-01` → `v1-real-rollback-rehearsal` → `v1-real-checkpoint-12-5` → `v1-real`, `v1-production-candidate` and `main` stay. The authorisation for `p13-rehearsal-*` covers rehearsal branches only.
- The repository is public: no real value, private wording, identifier or profile of the data in code, docs, fixtures or commit messages (commit guard: `scripts/privacy/`; standard: `CODING_STANDARDS.md`). Reports with figures go to the protected folders only.
- Never sign in on the user's behalf. Never edit application files while a Playwright run is in progress.

## Where things are

| Need | Place |
|---|---|
| Cutover runbook, decisions, go / no-go | `CUTOVER.md` |
| Production deployments of the seven apps (rollback targets) | `scripts/cutover/deployments.mjs` (`record` / `check`) → `~/expenses-backups/phase13/deployments-*.json` |
| Independent QA and physical device checks | `QA-PHASE13.md` |
| Rehearsal records, candidate log, budget, credentials of the candidate | `~/expenses-backups/phase13/` (protected) |
| Real data, decisions and reports of Phase 12 | `~/expenses-backups/phase12/` (protected) |
| Environment credentials | `~/.config/my-apps/expenses/` (one file per environment) |
| Local real-data application | `node scripts/legacy-migration/dev-real.mjs` → http://localhost:3014 (loopback only) |
| Why something was decided | `DECISIONS.md` (grep the id; `D-053` … `D-056` cover Phase 13) |
| What was done | `PROGRESS.md` |
| Services from the terminal | `CLI.md` |

## Open items

- **User, before the cutover** (`CUTOVER.md` §3): the Neon spending notification; a look at the production site after the legacy patch; the window; the authorisation.
- **Independent QA:** done on `-candidate-2` (D-056); its findings are corrected in `-candidate-3`.
- **After the cutover:** delete the temporary tooling (`CUTOVER.md` §8) once production is accepted.
- **Backlog (Trello):** production / engineering isolation (https://trello.com/c/DDAkTzfM); the physical device checks (D-055); the non-blocking V1 items in `PROGRESS.md` § Open items.

## Checks

- `pnpm --filter expenses test` (unit + in-memory integration), `pnpm lint`, `pnpm check-types`.
- Real-database tests: `pnpm --filter expenses test:db`.
- Journeys: `pnpm --filter expenses test:e2e` (Neon `e2e` branch, port 3014 — the local real-data app's port: stop it first, or run from another worktree; one `next dev` per app directory).
- Maintenance journeys: `playwright.maintenance.config.ts` (on `e2e`, or a frozen disposable copy: `tests/e2e-maintenance/target.ts`).
- Budget first: `INFRASTRUCTURE_BUDGET.md`.
