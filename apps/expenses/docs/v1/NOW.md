# Expenses V1 — now

The continuation point: where the project stands, what is forbidden, what is open. Keep it under 60 lines and rewrite it at the end of each work block — history goes to `PROGRESS.md`, reasons to `DECISIONS.md`. Never a real financial figure here.

## State (2026-12-11)

- **Phase 12 accepted** (D-052, tag `expenses-v1-phase12-accepted` → `fbd0d84`, kept).
- **Phase 13 prepared and rehearsed. It stops at the production authorisation gate.**
  - The runbook is `CUTOVER.md`, path B (D-1, D-053).
  - Two rehearsals passed. The production candidate `v1-production-candidate` is built, verified, and its writes are frozen until the cutover.
  - The final regression is green on the Phase 13 candidate (tag `expenses-v1-phase13-candidate`).
- **Production unchanged.** The legacy application runs from `main` on Neon `main`, whose legacy data equals the 2026-12-01 manifest (checked 2026-12-10 after the incident).
- **Incident 2026-12-10** (`INCIDENT-2026-12-10.md`): the Neon quota shared with production was exhausted. The organization is now on Launch (pay-as-you-go) and recovery was verified. Before any database-heavy work, follow `INFRASTRUCTURE_BUDGET.md`.
- Preview deployments of `expenses-v1` run on `preprod` (synthetic) through a restricted runtime role (D-3).
- No month is closed or reviewed; nothing was sent.

## Hard limits

- Stay in the current phase: each phase ends with a report and waits for the user's approval. **The cutover needs the user's explicit authorisation**, and so do each of its **[user]** / **[approval]** steps.
- Never touch production, `main` or the accepted synthetic `preprod` data. Never merge into `main`, and never deploy real data to Vercel. Never connect a Preview to `v1-real` or to the production candidate.
- No financial data change on `v1-real` or on the candidate without the user's approval. No month closing, email or report from the real data.
- The candidate's runtime role stays frozen until step 9 of the runbook. Its credentials live only in `~/expenses-backups/phase13/`.
- On the local real-data application, look and navigate only. Interaction checks run on the synthetic `e2e` branch.
- These Neon branches stay as they are; delete one only on the user's explicit request naming it:
  - the chain `backup-2026-12-01` → `v1-real-rollback-rehearsal` → `v1-real-checkpoint-12-5` → `v1-real`;
  - `v1-production-candidate`;
  - `main`.

  The deletion authorised for `p13-rehearsal-*` covers rehearsal branches only.
- The repository is public: no real value, private wording, identifier or profile of the data in code, docs, fixtures or commit messages (commit guard: `scripts/privacy/`; standard: `CODING_STANDARDS.md`). Reports with figures go to the protected folders only.
- Never sign in on the user's behalf. Never edit application files while a Playwright run is in progress.

## Where things are

| Need | Place |
|---|---|
| Cutover runbook, decisions, go / no-go | `CUTOVER.md` |
| Independent QA and physical device checks | `QA-PHASE13.md` |
| Rehearsal records, candidate log, budget, credentials of the candidate | `~/expenses-backups/phase13/` (protected) |
| Real data, decisions and reports of Phase 12 | `~/expenses-backups/phase12/` (protected) |
| Environment credentials | `~/.config/my-apps/expenses/` (one file per environment) |
| Local real-data application | `node scripts/legacy-migration/dev-real.mjs` → http://localhost:3014 (loopback only) |
| Why something was decided | `DECISIONS.md` (grep the id; `D-053`, `D-054` cover Phase 13) |
| What was done | `PROGRESS.md` |
| Services from the terminal | `CLI.md` |

## Open items

- **User, before the cutover** (`CUTOVER.md` §3):
  - the Neon spending notification;
  - approval to deploy the legacy maintenance patch;
  - protection of the production branches;
  - the candidate's compute;
  - the window;
  - the physical device checks (`QA-PHASE13.md` §4) or their waiver;
  - the photo reading decision (D-5).
- **After the cutover:** delete the temporary tooling (`CUTOVER.md` §8) once production is accepted.
- **Backlog (Trello):** production / engineering isolation (https://trello.com/c/DDAkTzfM), and the non-blocking V1 items listed in `PROGRESS.md` § Open items.

## Checks

- `pnpm --filter expenses test` (unit + in-memory integration), `pnpm lint`, `pnpm check-types`.
- Real-database tests: `pnpm --filter expenses test:db`.
- Journeys: `pnpm --filter expenses test:e2e` (Neon `e2e` branch; one `next dev` per app directory).
- Maintenance journey: `playwright.maintenance.config.ts`.
- Budget first: `INFRASTRUCTURE_BUDGET.md`.
