# Expenses V1 — now

The continuation point: where the project stands, what is forbidden, what is open. Keep it under 60 lines and rewrite it at the end of each work block — history goes to `PROGRESS.md`, reasons to `DECISIONS.md`. Never a real financial figure here.

## State (2026-12-09)

- **Phase 12.7 — the user's manual acceptance of the real data.** Phases 0–11 approved; 12.1–12.6 done and accepted at the technical level (D-041, D-042). Phase 12 is **not** formally approved; Phase 13 (production cutover) is **not** started.
- **Correction campaign done (D-043):** the 47 findings of the first acceptance are traced in `ACCEPTANCE-12.7.md`; it waits for the user's targeted acceptance and for their decisions on the proposals P-1 … P-7. Nothing was applied to the real data.
- The reconstruction and the statement imports are applied to the Neon branch `v1-real` and verified on the persisted data. The user reviews the application locally and the decision register (70 entries, protected folder).
- Production runs the legacy application from `main`; nothing of V1 is deployed there.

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
| Why something was decided | `DECISIONS.md` — grep the id (`D-035` … `D-043` cover Phase 12) |
| What was done, phase by phase | `PROGRESS.md` |
| Services from the terminal | `CLI.md` (`pnpm --filter expenses cli … --env real`) |

## Open items

- **User:** targeted acceptance of the corrections on the local application; decisions on P-1 … P-7 (reference rate, pending line → loan link, financing adjustment's payment means, past statement requirement, card purchases absent from their statement, issuer-category map, clean-up of two non-financial traces); review of the decision register; sending the GitHub Support request prepared in the protected folder.
- **Provisional:** the financed purchase's representation — accepted for cash-flow projections only; its estimated financing adjustment is a planned estimate, never a confirmed expense.
- **Later, with the checkpoint:** the rehearsal branch (parent of the checkpoint) can only go when the checkpoint does.
- **Before the cutover:** delete the temporary tooling (`scripts/legacy-migration/`, its tests, and its import in `next.config.js`) and `app/api/reports/diagnostic/`; DEC-25 (photo reading) stays the user's decision.
- **Backlog, non-blocking:** Trello cards for the Cibus allowance, card cash withdrawals, several card issuers and accessibility — links in `PROGRESS.md` § Open items.

## Checks

`pnpm --filter expenses test` (unit + in-memory integration), `pnpm lint`, `pnpm check-types`; real-database tests `pnpm --filter expenses test:db`; journeys `pnpm --filter expenses test:e2e` (Neon `e2e` branch — not while the local real-data server runs: one `next dev` per app directory).
