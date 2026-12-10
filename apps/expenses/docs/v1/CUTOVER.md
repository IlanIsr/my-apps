# Expenses V1 — production cutover (Phase 13): plan of record

Phase 12 is accepted (D-052, tag `expenses-v1-phase12-accepted` → `fbd0d84`). Phase 13 is **not started**: every step below that writes to production, migrates a shared database, merges, deploys or deletes needs the user's explicit authorisation. This file is the plan; nothing in it is activated. Figures and private details live in the protected folder only.

## 1. Inventory (read-only, 2026-12-10)

| Resource | State |
|---|---|
| Production app | Legacy application, `main` at `358c262`; Vercel project `expenses`, production deployment of 2026-12-09 (same commit, redeployed after the credential rotation); domain `expenses.myappshub.dev` (+ `groceries.myappshub.dev` redirect, `groceries-iota-one.vercel.app`, `expenses-git-main-…` aliases) |
| Production database | Neon `main` (`ep-mute-waterfall-b9kkr2sz`): 12 legacy migrations, legacy schema only (no `fin` schema), one owner. Restricted runtime role in the production variable; owner role kept for migrations (P13-3). Its legacy data is **identical** to the 2026-12-01 manifest (every count and content digest; read-only check of 2026-12-10). It must be checked again at the cutover: the legacy application stays writable until maintenance |
| `preprod` (`ep-icy-scene-b92ms1av`) | Journal 33: V1 up to `0032` (applied by a Preview build — D-049); `0033` **not** applied; accepted synthetic data |
| `e2e`, `test` | Journal 34 (rebuilt by their test runs) |
| `v1-real` (`ep-green-surf-b97yg8zg`) | Journal 34; the accepted real data (reconstruction + every approved change, audited) — the source of the production V1 data |
| Recovery chain | `backup-2026-12-01` → `v1-real-rollback-rehearsal` → `v1-real-checkpoint-12-5` → `v1-real`; encrypted dump and manifests in the protected folder. Kept untouched |
| Vercel Preview | Disabled for `expenses-v1` (`git.deploymentEnabled`, P13-7); Vercel Authentication on every deployment except custom domains |
| Environment variables (names only) | Production: `DATABASE_URL`, `CLERK_SECRET_KEY`, `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`, `AI_PHOTO_ENABLED`. Preview: `DATABASE_URL`, Clerk keys, `RESEND_API_KEY`. **Not set anywhere:** `CRON_SECRET`, `EXPENSES_MAIL_FROM`; `RESEND_API_KEY` not set for production |
| Scheduled jobs | No cron registered today; V1's `vercel.json` declares `/api/cron/jobs` daily — the route refuses (503) until `CRON_SECRET` is set; due jobs also run when the closings screen opens |
| Clerk | Production instance of myappshub (production keys); development instance `concise-terrapin-5021` for Preview, local and `v1-real`. The real owner has one identity per instance (private owner map) |

## 2. Prerequisites in code (V1 branch, before any merge)

- **P13-1 — no migration inside an ordinary build.** Today `build` = `drizzle-kit migrate && next build && …`: the first production build of V1 would migrate production by itself. Change: when `VERCEL_ENV=production` the build only *checks*, read-only, that the database journal holds every migration of the code, and fails otherwise; Preview keeps migrating `preprod`; a unit-tested decision function. Production migrations run only through the guarded command (`cli db migrate --env prod --confirm-prod`, owner credential, dry run by default, all-or-nothing).
- **P13-2 — maintenance mode.** One flag read by the proxy (503 page), the server actions (writes refused), the CLI (refused without `--maintenance-override`) and the job routes (no-op). The legacy production deployment needs the same flag: a small legacy change, deployed to production beforehand with its own approval.
- **Runtime grants.** After the V1 migration the restricted runtime role is granted the `fin` schema (read / write data, no DDL); the owner role stays for migrations.
- **Diagnostic route.** `app/api/reports/diagnostic` answers on Preview and locally only (`diagnosticEnabled`); it is deleted with the migration tooling after acceptance (§8). Until then it stays unreachable in production by its own guard.
- **Email and jobs.** Production needs `RESEND_API_KEY`, `EXPENSES_MAIL_FROM` (a verified sending domain) and `CRON_SECRET`; without them reports are generated but never sent, and the cron sweep refuses. Report emails are off until the recipient is verified in the application.

## P13-3 Credentials (done, 2026-12-09 — D-038, D-039)

Five environments, five independent credentials; production uses a restricted runtime role (data only: no create, alter, drop, truncate or role creation) and keeps an owner role for migrations only; the previous shared credential is revoked everywhere. Rollback of the rotation: point the production variable at the owner credential and redeploy the same commit. A branch created from another inherits its roles and gets its own password at once (`branch-credential.mjs`). The full record of that rotation is in git history (`CUTOVER.md` before 2026-12-10) and the protected folder.

## 3. Production data

- **Source of the V1 data:** `v1-real` — the reconstruction of the 2026-12-01 production data plus every approved change (Phase 12.7 decisions, the issuer's December and January statements, the final adjustments). Those changes were made through the services and are not replayable by identifier on another reconstruction: **the V1 data is carried from `v1-real`, not rebuilt.**
- **Condition:** production's legacy data, frozen under maintenance, must still equal the 2026-12-01 manifest (same check as on 2026-12-10). If it does not, the cutover stops before any write: the new or changed legacy records are listed (privately), and the user decides record by record (re-enter in V1 after the cutover, or extend the reconstruction). Nothing is merged automatically; nothing is lost because the legacy tables stay in place (§6).
- **Owner identity:** every owner column of the V1 data is rewritten, in the same transaction as the copy, from the development identity of `v1-real` to the production identity of the private owner map; the copy is refused if any other owner appears. The legacy tables already carry the production identity.
- **Two ways to put it in production** (decision D-1, §9):
  - **A — copy into the existing production database (recommended).** Guarded migration `0012`–`0033` on `main` (creates the empty `fin` schema; legacy tables untouched), then a one-time copy of the `fin` rows from `v1-real` (owner rewritten, one transaction, row counts and the approved-state digests checked afterwards). Keeps the production endpoint, its rotated credentials and roles, its history; rollback = restore `main` (Neon) to the pre-cutover point.
  - **B — promote a branch of `v1-real`.** A new branch from `v1-real`, owner rewritten, its own production credentials and restricted role; the production variable points at it. Rollback = point back at `main`, untouched. Simpler copy, but a new production endpoint, roles and recovery settings to rebuild and verify.
- **No duplicates, no lost update:** the copy runs only into an empty `fin` schema (A) or a fresh branch (B); a second run refuses; the approved-state verification (`verify-real.ts --baseline`) runs against the result with the production owner.

## 4. Final acceptance before the cutover

1. **Production-like rehearsal** on isolated infrastructure: a disposable branch of production `main` (protected procedure, own credential) + a disposable copy of `v1-real`; the full sequence of §5 (migration, copy, owner rewrite, grants, verification, rollback) twice — the second time from scratch, timed.
2. **Full regression on the final candidate:** unit + integration, real-database tests, lint, types, build (production mode with the build check), complete Playwright suite, GitHub Actions.
3. **Preview reactivated in a controlled way** (P13-7): accepting that `0033` reaches `preprod`; then the PDF diagnostic on the Preview (generation, download, fonts, Hebrew), the synthetic acceptance data intact.
4. **Physical devices:** mobile journeys on a phone; camera scanning and receipt photo reading (DEC-25, `AI_PHOTO_ENABLED` only with approval); the remaining accessibility checks (Trello A11Y-001).
5. **Receipt photo reading in production:** same gateway (OIDC on Vercel), off unless `AI_PHOTO_ENABLED`; verified on the Preview with synthetic receipts, then once in production by the user with a real receipt, never stored.

## 5. Ordered execution (after authorisation)

1. Announce the window; verify the backups (encrypted dump readable, manifest present, a copy off the machine).
2. Deploy the legacy maintenance flag (P13-2, legacy part) — separate approval; check writes are refused.
3. Maintenance on (legacy production). Wait until no request writes.
4. Fresh Neon backup branch of `main`; fresh encrypted dump + manifest (P13-4); compare production with the 2026-12-01 manifest. **Stop** if it differs (§3).
5. Freeze `v1-real` (no local server, read-only check of its approved-state baseline).
6. Guarded migration of production (owner credential); journal = code.
7. Copy of the V1 data with the owner rewrite (A or B); grants for the runtime role.
8. Verification on production: approved-state baseline (owner mapped), legacy tables = manifest, isolation, no write since the copy except the copy's own.
9. Merge `expenses-v1` into `main` (V1 build check passes against the migrated database); production deployment, not yet promoted if the platform allows it; set `CRON_SECRET`, mail variables when approved.
10. Smoke tests with the user's production session: sign-in, statistics of the active month, register, a receipt, the projection, a PDF; no email unless approved.
11. Maintenance off. Watch errors and jobs for a day.

## 6. Rollback

- **Application:** promote the previous production deployment (legacy, commit `358c262`) — never alone: the database must match it.
- **Database:** A — restore `main` to the backup branch / point in time taken at step 4 (legacy tables were never modified; the `fin` schema disappears with the restore); B — point the production variable back at `main`, untouched.
- **Safe** while no user write happened in V1 after step 11 (or the writes are expendable). **After real use**, V1 writes are exported first (audit log + the operations created since), and re-entered after a corrected cutover; never discarded silently.
- **Recovery check:** legacy fingerprint = manifest, legacy application usable, the V1 branch / schema state recorded for a later attempt.

## 7. Risks and dependencies

- Legacy data changing before maintenance (the legacy application stays in use): handled by the stop-check of §3.
- The copy tool (A or B) does not exist yet: one-time tooling, rehearsed twice, temporary.
- The build still migrates (P13-1) and maintenance mode does not exist (P13-2): blockers for any merge.
- Sending domain and Resend production key: external dependency (DNS at Cloudflare).
- `0033` on `preprod` when Preview is re-enabled: a known, accepted side effect once approved.

## 8. After a validated cutover — temporary tooling

Delete, once the user confirms production acceptance: `scripts/legacy-migration/` (reconstruction, approved-change, import, figures and verification tooling, its tests and its import in `next.config.js`), `app/api/reports/diagnostic/`, the `real` CLI target, the `v1-real`-only launcher options. **Keep:** the protected folder (encrypted dumps, manifests, owner map, decision registers, reports, approved-state baselines), `RESTORE.md`, this file, the Neon recovery chain until the user decides otherwise. Neon working branches (`v1-real` and its chain) are deleted only on the user's explicit request naming them.

## 9. Decisions requiring the user

- **D-1** Data path: A (copy into production `main`, recommended) or B (promote a branch of `v1-real`).
- **D-2** Approve the code prerequisites P13-1 and P13-2 (and the legacy maintenance deployment).
- **D-3** Re-enable Preview (`0033` reaches `preprod`) for the PDF and device checks.
- **D-4** Production email: sending domain, `RESEND_API_KEY`, `EXPENSES_MAIL_FROM`, `CRON_SECRET`; or launch with email off.
- **D-5** Receipt photo reading in production (`AI_PHOTO_ENABLED`).
- **D-6** The cutover window, and the rule for legacy records created after 2026-12-01 if any appear.

## 10. Go / no-go

**Go** only if all hold: production legacy data = manifest (or the user decided each difference) · backups verified (branch, encrypted dump, off-machine copy) · rehearsal passed twice from scratch, rollback included · final-candidate regression green (complete Playwright included) and CI green · P13-1 and P13-2 in place and tested · runtime role granted, owner role only for migrations · approved-state baseline verified on the rehearsal with the production owner · PDF verified on the Preview · physical mobile and camera checks done or explicitly waived · email decision taken · user present for the smoke tests.

**No-go** on any failed check, any unexplained difference, any write to production outside the plan, or the user's absence.
