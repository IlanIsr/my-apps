# Expenses V1 — now

The continuation point: where the project stands, what is forbidden, what is open. Keep it under 60 lines and rewrite it at the end of each work block — history goes to `PROGRESS.md`, reasons to `DECISIONS.md`. Never a real financial figure here.

## State (2026-12-10)

- **Phase 12.7 — the user's manual acceptance of the real data.** Phases 0–11 approved; 12.1–12.6 done and accepted at the technical level (D-041, D-042). Phase 12 is **not** formally approved; Phase 13 (production cutover) is **not** started.
- **Final correction campaign done (D-046 … D-049):** loan payments without their split, card cash withdrawals, active tracking from November with history reviewed (never closed), « final » replaced by what coverage really says, mixed payments and purchases paid by another person, household appliances. Applied to `v1-real` through the services (private plan, dry run first, idempotent); the issuer's December and January exports imported after a dry run and an idempotency check on a disposable copy. Verified against the private approved-state baseline (the 12.6 reference kept). The user's final adjustments of 2026-12-10 are applied the same way; November has no blocking statement line left (not closed); the two disposable verification copies are deleted. The final independent QA's four findings are corrected (D-050: expected movements due today or overdue carried in projections, reconciliation offered only for a personal movement, the projection page's heading, French month elision); a targeted independent retest is next.
- No month is closed or reviewed; nothing was sent. Production runs the legacy application from `main`; nothing of V1 is deployed there. Preview deployments of `expenses-v1` are disabled (migration 0033 must not reach preprod uncoordinated).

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
| Cutover prerequisites | `CUTOVER.md` (P13-1 … P13-6) |
| Why something was decided | `DECISIONS.md` — grep the id (`D-035` … `D-050` cover Phase 12) |
| What was done, phase by phase | `PROGRESS.md` |
| Services from the terminal | `CLI.md` (`pnpm --filter expenses cli … --env real`) |

## Open items

- **User:** targeted acceptance on the local application; the November lines and operations still needing a decision (list in the protected folder: the remaining card line, the probable duplicate not established, the card attribution of a small purchase, the payment-app transfer); the remaining historical lines and operations are handled progressively through normal use (no campaign).
- **Provisional:** the financed purchase's representation — accepted for cash-flow projections only; its estimated financing adjustment is a planned estimate, never a confirmed expense.
- **Later, with the checkpoint:** the rehearsal branch (parent of the checkpoint) can only go when the checkpoint does.
- **Phase 13:** re-enable Preview deployments of `expenses-v1` (`CUTOVER.md` P13-7).
- **Before the cutover:** delete the temporary tooling (`scripts/legacy-migration/`, its tests, and its import in `next.config.js`) and `app/api/reports/diagnostic/`; DEC-25 (photo reading) stays the user's decision; re-enable Preview deployments.
- **Backlog, non-blocking:** Trello cards for the Cibus allowance, several card issuers, accessibility and the automatic synchronisation of the reference rate — links in `PROGRESS.md` § Open items.

## Checks

`pnpm --filter expenses test` (unit + in-memory integration), `pnpm lint`, `pnpm check-types`; real-database tests `pnpm --filter expenses test:db`; journeys `pnpm --filter expenses test:e2e` (Neon `e2e` branch — not while the local real-data server runs: one `next dev` per app directory).
