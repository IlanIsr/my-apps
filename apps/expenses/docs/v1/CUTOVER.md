# Expenses V1 — production cutover (Phase 13): runbook

**Status (2026-12-10):**
- Phase 13 preparation is complete up to the authorisation gate: data path B (D-1), two rehearsals passed, the production candidate is built and frozen, and the final regression has run.
- **Nothing in production has changed.** Every step marked **[user]** or **[approval]** waits for the user.
- Figures, credentials and private details stay in the protected folder (`~/expenses-backups/phase13/`); the incident of 2026-12-10 is recorded in `INCIDENT-2026-12-10.md`.

## 1. Resources

| Resource | Identity | State |
|---|---|---|
| Production app | Vercel project `expenses`, `main` at `358c262` (legacy application), domain `expenses.myappshub.dev` | Unchanged |
| Production database today | Neon `main` (`br-little-truth-b9dhsduw`, `ep-mute-waterfall-b9kkr2sz`), journal 12, legacy schema only | Unchanged; legacy data = the 2026-12-01 manifest (checked 2026-12-10 22:07 UTC). **Stays untouched: it is the rollback target** |
| **Production candidate** | Neon `v1-production-candidate` (`br-damp-snow-b975yweb`, `ep-wispy-rain-b93p80ui`), child of `v1-real` | Owner rewritten to the production identity; its own owner and runtime credentials (protected folder `prod-candidate-*.env`); runtime role **frozen** (no write) until the cutover |
| `v1-real` and its recovery chain | `backup-2026-12-01` → `v1-real-rollback-rehearsal` → `v1-real-checkpoint-12-5` → `v1-real` | Kept untouched; the candidate's source |
| Legacy maintenance patch | branch `expenses-legacy-maintenance` (`cd6752d`, based on `358c262`) | Pushed, **not deployed** |
| V1 code | branch `expenses-v1`; Phase 13 candidate tag `expenses-v1-phase13-candidate` | Phase 12 tag `expenses-v1-phase12-accepted` kept |
| Preview | Preview deployments of `expenses-v1` on `preprod` through a restricted runtime role; builds only check | Reactivated (D-3) |
| Neon plan | Organization on Launch since 2026-12-10; non-production computes capped at 2 CU | Spending-notification threshold not set **[user]** |

## 2. Decisions (D-1 … D-6)

- **D-1 — option B.** Production moves to a new branch made from `v1-real`. `main` is never modified, and the rollback goes back to it. Rehearsed twice (§6).
- **D-2 — code prerequisites in place.**
  - P13-1: a build never migrates. It checks, read-only, that the database journal equals the code's (`scripts/db/build-check.mjs`), and schema changes go through `db:migrate`.
  - P13-2: maintenance mode (`EXPENSES_MAINTENANCE` = `closed` | `read-only`), in V1 and in the legacy patch.
- **D-3 — Preview reactivated in a controlled way:** `preprod` was migrated to 34 by the guarded command first, and its synthetic data stayed intact.
- **D-4 — email off at launch.**
  - Without `RESEND_API_KEY` the report settings say so, and reports stay available as PDF in the application.
  - The cron sweep refuses without `CRON_SECRET`.
  - Enabling email later is a separate step: sending domain, key, `EXPENSES_MAIL_FROM`, `CRON_SECRET`.
- **D-5 — receipt photo reading.**
  - It stays off unless `AI_PHOTO_ENABLED=1`, and is refused without a session, for non-images, and during maintenance.
  - Production enablement is the user's decision **[user]**.
- **D-6 — source of truth and window.**
  - Until the cutover, production's legacy tables are the truth and V1 data is `v1-real`.
  - From the moment V1 serves production, the candidate is the only source of truth:
    - its legacy tables are read-only for the runtime role (`--legacy-frozen`);
    - `main` stays frozen, read-only, until the user accepts production;
    - `v1-real` becomes a historical reference.
  - **Stop rule:** if production's legacy data differs from the manifest when maintenance starts, the cutover stops before any switch. The new or changed records are listed privately, and the user decides record by record. The window is the user's choice **[user]**.

## 3. Before the window (separate approvals, days before)

1. **[user]** Set the Neon spending notification: Console → organization → Billing → Spending notifications → Enable, with a whole-dollar threshold.
2. **[approval]** Deploy the legacy maintenance patch to production, with maintenance **off**. Fast-forward `main` to `cd6752d` and let Vercel build it. Then:
   - check `http-check.mjs --base https://expenses.myappshub.dev --expect off`;
   - check that the site works for the user.

   Rollback: promote the previous production deployment.
3. **[approval]** Protect the production branches in Neon (Launch): `main` now, and the candidate at the cutover. A protected branch cannot be deleted or reset, and its child branches receive new passwords. That closes the inheritance found in rehearsal 1, where production credentials opened any new copy of `main`.
4. **[approval]** Decide the candidate's compute for production. Today it is 0.25–2 CU with scale-to-zero; production `main` has 0.25–8 CU.
5. **Other apps.** Merging `expenses-v1` changes `packages/ui`, components of the other apps, `turbo.json` and the lockfile. Every app's production deploys on the merge, and their builds run their own migrations, none pending.
   - Before the window: `next build` of each app locally, on the candidate commit.
   - After the merge: watch their deployments.

## 4. The window (ordered; ~30 minutes, ~9 of them database work as timed in rehearsal 2)

Notation: `$K = ~/.config/my-apps/expenses`, `$R = ~/expenses-backups/phase13`; commands run from `apps/expenses`. **Stop** means no further step: go to §5.

| # | Who | Step | Command / action | Pass condition |
|---|---|---|---|---|
| 1 | Claude | Resource preflight | `INFRASTRUCTURE_BUDGET.md` (meter, estimate ~1 CU-h) | headroom |
| 2 | Claude | Backup usable | `node scripts/cutover/backup-check.mjs` | 3/3 |
| 3 | Claude | Fresh backup branch of `main`, no compute | Neon: branch `backup-cutover-<date>` from `main` | created |
| 4 | **user** | Maintenance on (legacy) | Vercel Production `EXPENSES_MAINTENANCE=closed` (or `read-only`), redeploy the current production commit | `http-check.mjs --base https://expenses.myappshub.dev --expect closed` 6/6 |
| 5 | Claude | Database freeze of production (legacy runtime) | `freeze.mjs on --credential $K/prod-owner.env:EXPENSES_PROD_OWNER_DATABASE_URL --runtime $K/prod-runtime.env:DATABASE_URL --state $R/prod-legacy-freeze.json --production`, then `status … --wait 30 --production` | write refused; draining 0; no row written in 30 s |
| 6 | Claude | Production legacy data = manifest | `legacy-check.mjs --credential $K/prod-runtime.env:DATABASE_URL --production` | 0 differences — **otherwise stop** (D-6) |
| 7 | Claude | Candidate unchanged since its creation | `compare.mjs --source <v1-real> --candidate $R/prod-candidate-neondb_owner.env:DATABASE_URL --endpoint ep-wispy-rain-b93p80ui`; `changes-since.mjs --credential $R/prod-candidate-expenses_app.env:DATABASE_URL --since 2026-12-10T22:16:35Z --out …` | identical with identity mapped; 0 audit entries |
| 8 | Claude | Approved state on the candidate | `verify-real.ts --baseline <approved state> --target p13-prod-candidate-runtime ep-wispy-rain-b93p80ui --production-owner` | 23/23 |
| 9 | Claude | Unfreeze the candidate | `freeze.mjs off --credential $R/prod-candidate-neondb_owner.env:DATABASE_URL --runtime $R/prod-candidate-expenses_app.env:DATABASE_URL --state $R/prod-candidate-freeze.json`; `runtime-role.mjs check … --legacy-frozen` | 171 privileges restored; 11/11 |
| 10 | Claude + **user** | Production variables | Vercel Production `DATABASE_URL` = the candidate's runtime credential (`scripts/credentials/vercel-env.mjs`, never printed); `EXPENSES_MAINTENANCE=read-only` | set |
| 11 | **approval** | Merge and deploy V1 | merge `expenses-v1` into `main` (tag `expenses-v1-phase13-candidate`), push; Vercel production build | build log: « database current (34 / 34) — the build migrates nothing »; deployment ready |
| 12 | Claude | Probes | `http-check.mjs --base https://expenses.myappshub.dev --expect read-only --v1`; legacy addresses → V1 (307) | 8/8; 9/9 |
| 13 | **user** | Smoke tests (production session, read-only) | sign-in; statistics of the active month; register; a receipt; projection; a stored report's PDF; settings (email notice) | as expected |
| 14 | **user** | Maintenance off | remove `EXPENSES_MAINTENANCE`, redeploy | `--expect off --v1` 8/8; one real entry by the user if wished |
| 15 | Claude | Recorded state | `changes-since` from step 14 (counts only), Vercel errors, jobs | no unexpected write, no error |

After the window:
- Keep `main` frozen.
- Watch errors and jobs for a day.
- Ask the user for production acceptance. The temporary tooling is deleted only after it (§8).

## 5. Rollback

**Rule:** the application and its database move together, so a Vercel rollback alone is never a rollback.

**Before any real V1 write** (up to step 14):
1. Maintenance stays on, or is set again.
2. Promote the legacy maintenance deployment. It carries its own `DATABASE_URL` on `main`, because a deployment keeps the variables of its build. If the platform refuses the promotion, redeploy `cd6752d` with the variables restored.
3. Run `freeze.mjs off --production --state $R/prod-legacy-freeze.json`. The exact privileges come back.
4. `legacy-check` = manifest.
5. `http-check --expect off`.
6. Set the Production variables back: `DATABASE_URL` = legacy runtime credential, `EXPENSES_MAINTENANCE` unset.

**After real V1 use:**
1. Maintenance on.
2. Freeze the candidate (`freeze.mjs on`).
3. Export with `changes-since.mjs --since <step 14 time> --out $R/…`, then run it a second time after the freeze: the two exports must be identical.
4. Carry out the rollback above.

The exported writes are re-entered after a corrected cutover; nothing is discarded silently. The candidate is kept, never deleted, until the user decides.

**Rehearsed:** twice (§6), including a post-cutover write, its export, the candidate's freeze and the return to the legacy copy.

## 6. Evidence

| Check | Rehearsal 1 | Rehearsal 2 (from scratch, timed) | Production candidate |
|---|---|---|---|
| Isolation: own credentials, inherited ones refused | pass | pass | pass |
| Source = candidate before the rewrite (780 columns, 424 constraints, 210 indexes, 95 triggers, 34 functions, 2 views, 3 sequences; 69 tables / 16,999 rows) | identical | identical | identical |
| Owner rewrite in one transaction (14,642 rows + 1,995 audit entries; 77 keys re-validated; a second run is refused) | 67 s | 65 s | 69 s |
| Same comparison after the rewrite, identity mapped | identical | identical | identical |
| Runtime role (`--legacy-frozen`) | 11/11 | 11/11 | 11/11 |
| Approved state, read as the production identity | 23/23 | 23/23 | 23/23 |
| Credential isolation matrix | 22/22 | 23/23 | 19/19 |
| Legacy maintenance: closed / read-only / off | 6/6 ×3 | 6/6 ×3 | — |
| V1 build on the candidate: journal check 34/34, no migration; maintenance closed / read-only / off | 8/8 ×3 | 8/8 ×3 | (step 11) |
| Database freeze, draining, exact restore | pass | pass | frozen until step 9 |
| Post-cutover write, export, freeze, rollback | pass | pass | — (never written) |
| Duration | — | **8 min 46 s** | — |

Findings that shaped the runbook:
- A new Neon branch opens with its parent's credentials (§3.3).
- `ALTER ROLE … SET` is not applied to sessions opened through Neon's proxy, so the database freeze works through privileges.
- Read-only maintenance must let the sign-in server action through.
- A first visit during maintenance must not create the default categories.
- One Neon quota covered production and every test branch, which caused the 2026-12-10 incident.

## 7. Go / no-go

**Go** only if all of these hold:
- production legacy data = manifest at step 6;
- the backup is verified;
- both rehearsals passed (done);
- the candidate is unchanged and verified, 23/23;
- the final regression is green: complete Playwright, real-database tests and CI;
- the physical device checks are done or explicitly waived (`QA-PHASE13.md`);
- the email and photo decisions are taken;
- the legacy maintenance patch is deployed and verified;
- the user is present for steps 4, 10, 11, 13 and 14.

**No-go** on any failed check, any unexplained difference, any write to production outside the plan, a quota or billing refusal, or the user's absence.

## 8. After a validated cutover

**Delete**, once the user confirms production acceptance:
- `scripts/legacy-migration/`, with its tests and its import in `next.config.js`;
- `scripts/cutover/`;
- `app/api/reports/diagnostic/`;
- the `real` CLI target;
- the options that only run on `v1-real`.

**Keep:**
- the protected folders;
- `RESTORE.md`;
- this file;
- `INCIDENT-2026-12-10.md`;
- `main` and the Neon recovery chain.

`v1-real`, its chain and `main` are deleted only on the user's explicit request naming each one.
