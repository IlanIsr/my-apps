# Expenses V1 — now

The continuation point: where the project stands, what is forbidden, what is open. Keep it under 60 lines and rewrite it at the end of each work block — history goes to `PROGRESS.md`, reasons to `DECISIONS.md`. Never a real financial figure here.

## State (2026-12-13)

- **V1 is in production since 2026-12-11** (`CUTOVER.md`, path B; D-057). `main` carries the merge of `expenses-v1-phase13-candidate-3` (`7975b42`); the production database is Neon `v1-production-candidate` (protected); writes open since T-open (protected folder); maintenance off.
- **Phase 13 formally accepted on 2026-12-12** (D-058). Recoverability proven (D-057): Neon history window 7 days; a complete encrypted V1 backup restored identically in isolation (every table, every schema section, the financial invariants).
- **Accepted residual risk:** the encrypted backups are on this Mac only; off-machine copies are deferred by the user (D-057).
- The legacy database `main` stays frozen and protected; the recovery chain, the superseded encrypted artifacts and the `CUTOVER.md` tooling are kept; cleanup (§8) is a separate, deferred decision.
- First real monthly review (November 2026) in progress; **November stays open** until the V1.1 accounting corrections (restricted funding, accounting period, reallocation) are delivered.
- **V1.1 approved as incremental releases** (D-058; roadmap in the protected folder `v1.1/`). **L1 (register and monthly review)** on branch `expenses-v1.1-l1` (from `main`; D-059): the independent acceptance failed on saved views (2026-12-13, https://trello.com/c/ttZLIJ1Y, an existing defect); **corrected and ready for re-review** (D-060). Not merged, not deployed to production; its Trello tickets stay open until acceptance. Later batches start only on explicit approval. `expenses-v1` is historical; new work branches from `main`.

## Hard limits

- Production holds real user operations: no data change outside the application's audited services and the user's explicit approval; no test against production.
- Every push to `main` redeploys production (and any affected app): ask first.
- Migrations: additive only, through `pnpm --filter expenses db:migrate --env prod` after a recovery point (Neon branch or snapshot, and a verified encrypted backup) — never in a build.
- Never restore into production over live data, nor into the frozen legacy database.
- Delete a Neon branch only on the user's explicit request naming it.
- The repository is public: no real value, identifier or private wording in code, docs, fixtures or commit messages (`scripts/privacy/`). Reports with figures go to the protected folders only.
- Never sign in on the user's behalf. Budget rules before any database-heavy campaign: `INFRASTRUCTURE_BUDGET.md`.

## Where things are

| Need | Place |
|---|---|
| Cutover record, rollback by state, cleanup list | `CUTOVER.md` |
| Acceptance evidence (exports, digests, deployments) | `~/expenses-backups/phase13/` (protected) |
| V1 backups, recovery procedure, verification tooling | `~/expenses-backups/v1-backups/` (`RECOVERY.md`) |
| V1.1 audit, roadmap, ADR proposals | `~/expenses-backups/v1.1/` |
| Why something was decided | `DECISIONS.md` (grep the id; `D-053` … `D-057` cover Phase 13, `D-058` its acceptance and V1.1) |
| What was done | `PROGRESS.md` |
| Services from the terminal (production needs `--confirm-prod`) | `CLI.md` |
| Environment credentials | `~/.config/my-apps/expenses/` and the protected folder |

## Open items

- **User:** the L1 acceptance (Preview and checklist); the I-1 provisioning approval before L2; the cleanup decision (§8, deferred).
- **User decision pending:** the L1 worktree holds copies (not links) of the development credentials on the synchronised Desktop; proposed: replace them by links to `~/.config/my-apps/expenses/` as in the main clone.
- **Deferred by the user:** off-machine copies of both encrypted backups (accepted risk); the recurring automated backup (V1.1 backlog).
- **Evidence for November:** loan payment splits and balances (bank); the card statement detail for the missing instalment line; the cash opening balance.
- **Backlog:** Trello board « My Apps » — Expenses V1 tickets (dispositions in the V1.1 roadmap).

## Checks

- `pnpm --filter expenses test`, `pnpm lint`, `pnpm check-types`; `test:db` (guarded `test` branch); `test:e2e` (`e2e` branch, port 3014).
- Backup proof (local, isolated, RAM disk): `python3 ~/expenses-backups/v1-backups/tools/run_backup.py` (PostgreSQL 17 tools, Homebrew; no service).
