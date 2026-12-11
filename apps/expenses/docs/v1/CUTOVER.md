# Expenses V1 — production cutover (Phase 13): runbook

**Status (2026-12-11):**
- Phase 13 preparation is complete up to the authorisation gate. That covers:
  - data path B (D-1);
  - two full rehearsals;
  - the production candidate, built and frozen;
  - the final regression;
  - the readiness corrections B1 and R1–R5 (D-055), each verified in isolation (§6).
- **The production cutover is not authorised.** Every step marked **[user]** or **[approval]** waits for the user.
- Figures, credentials and private details stay in the protected folder (`~/expenses-backups/phase13/`). The incident of 2026-12-10 is recorded in `INCIDENT-2026-12-10.md`.

## 1. Resources

| Resource | Identity | State |
|---|---|---|
| Production app | Vercel project `expenses`, Hobby plan, domain `expenses.myappshub.dev` | Legacy application **with its maintenance patch, maintenance off**: `dpl_63oq8Z5uj25aXhVTsPbfejLbUvZD` (`cd6752d`, 2026-12-11). Before it: `dpl_btuQ4BFHuAGbykVJKoonx8SHR6nw` (`358c262`) |
| Production database today | Neon `main` (`br-little-truth-b9dhsduw`, `ep-mute-waterfall-b9kkr2sz`), journal 12, legacy schema only, **protected** | Untouched, and **it is the rollback target**. Legacy data = the 2026-12-01 manifest (checked again 2026-12-11 after protection) |
| **Production candidate** | Neon `v1-production-candidate` (`br-damp-snow-b975yweb`, `ep-wispy-rain-b93p80ui`, 0.25–2 CU, scale to zero), child of `v1-real`, **protected** | Owner rewritten to the production identity. It has its own owner and runtime credentials (protected `prod-candidate-*.env`). Runtime role **frozen** (no write) until step 15 |
| `v1-real` and its recovery chain | `backup-2026-12-01` → `v1-real-rollback-rehearsal` → `v1-real-checkpoint-12-5` → `v1-real` | Kept untouched; the candidate's source |
| Legacy maintenance patch | branch `expenses-legacy-maintenance` (`cd6752d`, based on `358c262`) | **Deployed** to production 2026-12-11 (`main` = `cd6752d`), maintenance off (§3) |
| V1 code | branch `expenses-v1`; Phase 13 candidate tags | `expenses-v1-phase12-accepted` and `expenses-v1-phase13-candidate` kept; the corrected candidate is `expenses-v1-phase13-candidate-2` |
| The six other applications | Vercel projects `anniversaries` (app-1), `myappshub` (landing), `panini`, `sournois`, `training`, `translation` | All deploy `main`, with unaffected projects skipped (the legacy patch skipped all six). Latest record of every production deployment: `$R/deployments-after-legacy-patch-2026-12-11.json` (six at `358c262`, `expenses` at `cd6752d`) |
| Preview | Preview deployments of `expenses-v1` on `preprod`, through a restricted runtime role; builds only check | Reactivated (D-3) |
| Neon plan | Organization on Launch since 2026-12-10. Non-production computes capped at 2 CU. Protected branches: 2 per project on Launch | Spending notification **[user]** |

## 2. Decisions (D-1 … D-6)

- **D-1: option B.** Production moves to a new branch made from `v1-real`. `main` is never modified, and the rollback goes back to it.
- **D-2: code prerequisites.**
  - P13-1: a build never migrates; it checks the journal, read-only (`scripts/db/build-check.mjs`).
  - P13-2: maintenance mode (`EXPENSES_MAINTENANCE` = `closed` | `read-only`), in V1 and in the legacy patch. `read-only` serves GET pages and sign-in, and refuses every other request and every GET with a persistent effect:
    - the job routes;
    - since R2, the exports, because each download writes its audit entry.
- **D-3: Preview reactivated in a controlled way.**
- **D-4: email off at launch.**
  - Production has no `RESEND_API_KEY` and no `CRON_SECRET`; checked by name at step 10.
  - The report settings say so, and reports stay available as PDF.
  - Enabling email later is a separate step.
- **D-5: receipt photo reading off at launch.**
  - Production currently carries `AI_PHOTO_ENABLED`, used by the legacy application. Step 10 sets it to `0`, and V1 reads anything but `1` as off.
  - Enabling it later needs its production-specific check (`QA-PHASE13.md` §4). It does not delay the opening.
- **D-6: source of truth and window.**
  - Until the cutover, production's legacy tables are the truth.
  - From the moment V1 serves production, the candidate is the only source of truth. `main` stays frozen until the user accepts production.
  - **Stop rule:** if production's legacy data differs from the manifest after the freeze, the cutover stops before any switch.

## 3. Before the window

| # | Who | Item | State |
|---|---|---|---|
| 1 | **user** | Neon spending notification: Console → organization → **Billing** → **Spending notifications** → **Enable**, with a whole-dollar threshold | open |
| 2 | approved (D-055) | Deploy the legacy maintenance patch with maintenance **off**: fast-forward `main` to `cd6752d`; Vercel builds `expenses` only (the other projects are unaffected). Check `http-check.mjs --base https://expenses.myappshub.dev --expect off`, and that the site works for the user. Rollback: `vercel rollback` (the previous production deployment, `358c262`) | **done 2026-12-11**: 6/6 off; sign-in 200; the six others skipped (`deployments.mjs check`: unchanged). The user's own check of the site is open |
| 3 | approved (D-055) | Protect `main` and `v1-production-candidate` in Neon (the Launch limit: 2). A protected branch cannot be deleted or reset, and its child branches receive new passwords | **done 2026-12-11**; production and candidate credentials checked afterwards |
| 4 | decided (D-055) | Candidate compute for production: 0.25–2 CU with scale-to-zero | done |
| 5 | Claude | Other applications: `next build` of each one on the candidate commit; the production deployment baseline (`scripts/cutover/deployments.mjs record`) | done 2026-12-11 |
| 6 | backlog (D-055) | Physical device checks, except the user's smoke tests at step 14 (`QA-PHASE13.md` §4) | deferred |
| 7 | **user** | The window, and presence at steps 4, 10, 11, 14, 15 and 16 | open |

## 4. The window (ordered; ~35 minutes)

Notation:
- `$K = ~/.config/my-apps/expenses` and `$R = ~/expenses-backups/phase13`; commands run from `apps/expenses`.
- **Stop** means no further step: identify the state with `cutover-state.mjs state`, then go to §5.
- `<T…>` marks a time recorded in `$R/window-<date>.md`.

| # | Who | Step | Command / action | Pass condition |
|---|---|---|---|---|
| 1 | Claude | Resource preflight | `INFRASTRUCTURE_BUDGET.md` (meter, estimate ~1 CU-h) | headroom |
| 2 | Claude | Backup usable | `node scripts/cutover/backup-check.mjs` | 3/3 |
| 3 | Claude | Preliminary backup branch of `main`, no compute (kept; not the recovery point) | Neon: branch `backup-cutover-<date>` from `main` | created |
| 4 | **user** + Claude | Maintenance on (legacy), then **record the rollback targets** | user: Vercel Production `EXPENSES_MAINTENANCE=closed`, redeploy the current production commit. Claude: `http-check.mjs --base https://expenses.myappshub.dev --expect closed`, then `deployments.mjs record --out $R/deployments-before-merge.json` | 6/6. The record names the **maintenance-closed legacy deployment** (the expenses rollback target: the immediately previous production deployment once V1 is promoted) and the six other applications' production deployments, with automatic domain assignment on |
| 5 | Claude | Database freeze of production (legacy runtime) | `freeze.mjs on --credential $K/prod-owner.env:EXPENSES_PROD_OWNER_DATABASE_URL --runtime $K/prod-runtime.env:DATABASE_URL --state $R/prod-legacy-freeze.json --production`, then `status … --expect frozen --wait 30 --production` | exit 0: frozen, write refused, no session in flight, no row written in 30 s |
| 6 | Claude | Production legacy data = manifest | `legacy-check.mjs --credential $K/prod-runtime.env:DATABASE_URL --production --lsn` → `<L1>` | 0 differences — **otherwise stop** (D-6) |
| 7 | Claude | **Final recovery point**, taken after maintenance, freeze, draining and the manifest check | Neon: branch `recovery-cutover-<date>` from `main`, no compute; read its `parent_lsn` (Neon API). Then `legacy-check.mjs … --production --lsn` → `<L2>`, and `freeze.mjs status … --expect frozen --wait 10 --production` | `L1 ≤ parent_lsn ≤ L2`, both checks 0 differences, write counters unchanged: the branch holds exactly the checked data. A child of protected `main` gets new passwords, so it is verified by this bracket, not by a connection; the method was checked directly on a copy (§6). Recorded in `$R/recovery-point-<date>.json` |
| 8 | Claude | Candidate unchanged since its creation | `compare.mjs --source <v1-real> --candidate $R/prod-candidate-neondb_owner.env:DATABASE_URL --endpoint ep-wispy-rain-b93p80ui`; `changes-since.mjs export --credential $R/prod-candidate-neondb_owner.env:DATABASE_URL --since 2026-12-10T22:16:35Z --baseline $R/candidate-digests-2026-12-11.json --out $R/window-<date>-candidate-unchanged.json` | identical with identity mapped; 0 audit entries, 0 changed tables |
| 9 | Claude | Approved state on the candidate | `verify-real.ts --baseline <approved state> --target p13-prod-candidate-runtime ep-wispy-rain-b93p80ui --production-owner` | 23/23 |
| 10 | Claude + **user** | Production variables. **The candidate stays frozen.** | `DATABASE_URL` = the candidate's runtime credential (`scripts/credentials/vercel-env.mjs --production`, never printed); `EXPENSES_MAINTENANCE=read-only`; **`AI_PHOTO_ENABLED=0`** (D-5); check by name that `RESEND_API_KEY` and `CRON_SECRET` are absent from Production (D-4) | set; recorded in the window file (names and targets only) |
| 11 | **approval** | Merge and deploy V1 — **the exact accepted candidate** | immediately before: `cutover-state.mjs merge-preflight --tag <accepted tag> --sha <accepted SHA> --expected-main cd6752d0d36ce3bb397392ca4624ec3e0c041bc6`, which must exit 0. It checks that the local tag and GitHub's tag point to the accepted SHA, that `origin/main` and the local `main` are exactly `cd6752d`, and that the tree is clean; on any difference, **stop**. Then on `main`: `git merge --no-ff <accepted SHA>`, never the movable branch, → merge commit `<M>` (a merge commit, so §5 can revert it); push. The accepted tag and SHA are those named in the user's authorisation (today: `NOW.md`) | `expenses` build log: « database current (34 / 34) — the build migrates nothing » (checked by the frozen runtime role, rehearsed); deployment ready and serving |
| 12 | Claude | Every application's deployment, and probes | `deployments.mjs check --before $R/deployments-before-merge.json --commit <M>`; `http-check.mjs --base https://expenses.myappshub.dev --expect read-only --v1`; legacy addresses → V1 | every project `updated` or `unchanged`, none `failed`; 8/8; 9/9 |
| 13 | Claude | The six other applications | for each: its production URL answers, and its Vercel errors since `<M>` | as before the merge — otherwise §5.3 |
| 14 | **user** | Smoke tests (production session, read-only, **candidate still frozen**) | sign-in; statistics of the active month; register; a receipt; projection; closings; a stored report's PDF; settings › reports (email notice). Claude then: `freeze.mjs status … --expect frozen --wait 10` on the candidate | as expected; exit 0: the candidate still refuses writes and nothing was written |
| 15 | **approval** (user, explicit) | Restore the candidate's writes, **immediately before reopening** | first, while still frozen: `changes-since.mjs digests --credential $R/prod-candidate-neondb_owner.env:DATABASE_URL --out $R/pre-open-digests.json` (the reference of §5.2); then `freeze.mjs off --credential $R/prod-candidate-neondb_owner.env:DATABASE_URL --runtime $R/prod-candidate-expenses_app.env:DATABASE_URL --state $R/prod-candidate-freeze.json`; `freeze.mjs status … --expect open`; `runtime-role.mjs check … --legacy-frozen` → `<T-open>` | digests written; 171 privileges restored; 11/11 |
| 16 | **user** | Maintenance off | remove `EXPENSES_MAINTENANCE` in Production; `vercel redeploy` of the V1 production deployment | `http-check.mjs … --expect off --v1` 8/8; one real entry by the user if wished |
| 17 | Claude | Recorded state | `changes-since.mjs export … --since <T-open> --baseline $R/pre-open-digests.json` (counts only on screen); Vercel errors of all seven projects; jobs | no unexpected write, no error |

After the window:
- Keep `main` frozen and protected.
- Watch errors and jobs of all seven projects for a day.
- Ask the user for production acceptance. The temporary tooling is deleted only after it (§8).

## 5. Rollback — by the cutover's actual state

**Rules:**
- The application, the Git state, the Production variables and the database move together. A Vercel rollback alone is never a rollback.
- **No unconditional `vercel rollback`.** It is used only as `vercel rollback <recorded legacy deployment>`, and only when `cutover-state` says it is allowed: on Hobby it reaches only the immediately previous production deployment, which must be the maintenance-closed legacy deployment recorded at step 4.
- **No revert of a merge commit that was not pushed:** an unpushed local merge is discarded locally. `main`'s shared history is never rewritten: a pushed merge is reverted by a new commit.
- **A legacy deployment is served open only after its database is unfrozen and checked** (the « reopen the legacy application » steps below). Until then it serves `closed`. `cutover-state` reports `UNSAFE` otherwise.
- During a rollback, the only push to `main` is the revert.

**Identify the state** before anything else, and again after each action. Everything here is read-only:

```
node scripts/cutover/cutover-state.mjs state --candidate-sha <accepted SHA> --legacy-deployment <id recorded at step 4> \
  --legacy-owner $K/prod-owner.env:EXPENSES_PROD_OWNER_DATABASE_URL --legacy-runtime $K/prod-runtime.env:DATABASE_URL \
  --candidate-owner $R/prod-candidate-neondb_owner.env:DATABASE_URL --candidate-runtime $R/prod-candidate-expenses_app.env:DATABASE_URL
```

It prints the facts and the state, and whether `vercel rollback` is allowed:
- the facts:
  - the merge: none, local or pushed;
  - the V1 production build's state;
  - the deployment serving the domain;
  - what production answers: `closed`, `read-only` or `off`;
  - the write privileges of both runtime roles;
- the state: **1–6**, `inconsistent` (stop: a human decides) or `UNSAFE`.

| State | How it is identified | Git | Vercel | Serves the domain until reopening |
|---|---|---|---|---|
| **1** Before the merge (steps 1–10) | merge `none` | nothing | nothing | the maintenance-closed legacy deployment (from step 4), else the open legacy one (§3) |
| **2** Merged locally, not pushed | merge `local` | on the local `main` only: `git reset --hard origin/main` (never a revert) | nothing | as 1 |
| **3** Pushed, V1 production build not ready | merge `pushed`, build `QUEUED` / `BUILDING` / `ERROR` / `CANCELED` / none | `git revert -m 1 <M>`, push | a running V1 build is cancelled first: `vercel api -X PATCH /v12/deployments/<V1 id>/cancel`. Then the reverted tree builds `closed` (variables already restored) and takes the domain | the closed legacy one (recorded), then the closed revert build |
| **4** V1 build ready, not serving | merge `pushed`, build `READY`, not serving | as 3 | V1 is **never** promoted; the revert build takes the domain | as 3 |
| **5** V1 serves, candidate still frozen | serving = V1, candidate not writable | as 3 | if allowed, `vercel rollback <recorded legacy id>`: the closed legacy deployment returns at once, and assignment pauses. Otherwise V1 keeps serving read-only until the closed revert build takes the domain | the closed legacy one, or the closed revert build |
| **6** After real V1 writes | candidate writable | as 3, after the preservation of the writes (5.2) | as 5. On Hobby, after step 16 the previous deployment is V1, so `cutover-state` normally refuses `vercel rollback` and the revert build takes the domain | V1 read-only, then the closed revert build |

**Production variables to restore, in every state from 3 on, and in 1 / 2 if step 10 was done.** Restore them **before** pushing the revert, so the reverted tree builds closed against `main`:
- `DATABASE_URL` = the legacy runtime credential (`vercel-env.mjs --production --from $K/prod-runtime.env:DATABASE_URL`);
- `EXPENSES_MAINTENANCE=closed`;
- `AI_PHOTO_ENABLED` as recorded before step 10.

**Databases:**
- the candidate stays frozen, or is frozen (state 6); it is kept and protected;
- the legacy database (`main`) stays frozen until « reopen the legacy application ».

**Reopen the legacy application (every state):**
1. Database: `freeze.mjs off --production --state $R/prod-legacy-freeze.json` (if step 5 was done), then `freeze.mjs status … --expect open --production`, then `legacy-check` = the manifest.
2. Application: unset `EXPENSES_MAINTENANCE`, then `vercel redeploy` of the closed legacy deployment serving the domain (the recorded one, or the revert build). A redeploy rebuilds that deployment's own commit with the current variables. If assignment is paused (after a `vercel rollback`), run `vercel promote <new deployment>`.
3. Check:
   - `http-check --expect off`;
   - `cutover-state` gives no `UNSAFE` and shows the serving deployment;
   - `deployments.mjs check --before $R/deployments-before-merge.json --commit <revert or main>`: all seven projects are settled; in states 3–6 the six others serve the revert's build of their pre-merge code;
   - the user checks the site.

**Later cutover:** first `git revert <revert commit>`. The candidate stays frozen and protected.

### 5.1 Verification of the matrix

The state classification, the Vercel rollback guard and the merge preflight are pinned by `tests/unit/cutover-rollback-state.test.ts`. Each of the six states is covered, plus inconsistent facts and the « open legacy on a frozen database » alarm.

Also verified in isolation:
- `cutover-state` read-only against today's production: state 1; it correctly refuses `vercel rollback`, because the previous production deployment is not a recorded one;
- the revert in a clone (§6);
- the redeploy and rollback behaviour of Vercel Hobby, from its documentation (§6).

### 5.2 State 6 — preserving the post-cutover writes (R4)

The frozen candidate database itself is the **authoritative recovery source**. It is kept, frozen and protected. The export is its readable extract.
1. **Maintenance:** `EXPENSES_MAINTENANCE=read-only` in Production, then `vercel redeploy` the serving V1 deployment. Wait until the read-only deployment serves: `http-check --expect read-only --v1`.
2. **Freeze the candidate:** `freeze.mjs on --credential $R/prod-candidate-neondb_owner.env:DATABASE_URL --runtime $R/prod-candidate-expenses_app.env:DATABASE_URL --state $R/prod-candidate-freeze-2.json`.
3. **Writes revoked:** `freeze.mjs status … --expect frozen` (exit 0).
4. **Drained, stable:** `freeze.mjs status … --expect frozen --wait 30`. There must be no session of the runtime role inside a statement or a transaction, and the write counters must be unchanged over 30 s. A non-zero exit means: wait, then repeat.
5. **Recovery export:**

   ```
   changes-since.mjs export --credential $R/prod-candidate-neondb_owner.env:DATABASE_URL --since <T-open> \
     --baseline $R/pre-open-digests.json --out $R/post-cutover-<date>-1.json
   ```

   It contains:
   - the audit entries since the reopening, with their before / after (creations, updates, deletions);
   - the operations created;
   - every row of every table whose content digest moved since step 15 (operations, allocations, settlements, links, and any other table).
6. **Verification export:** the same command, into `…-2.json`.
7. **Compare:** `changes-since.mjs compare $R/post-cutover-<date>-1.json $R/post-cutover-<date>-2.json --out $R/post-cutover-<date>-compare.json`. It compares the business content only (`exportedAt` excluded), keyed and in deterministic order, and names every added, changed or missing record. It also gives the completeness verdict: every changed table exported in full, and data changes backed by audit entries. Exit 0 is required.
8. **Keep** both exports and the comparison result in the protected folder; record the result in the window file.
9. Continue with the matrix (state 6), from the variables on.

**What the comparison proves, and its limits:**
- Two identical exports alone do not prove completeness. That rests on the freeze and the drained state (steps 3–4), and on the digests: any table that changed is exported in full, whether or not an audit entry names the change.
- A change with no audit entry (a write outside the application) is reported by the verdict.
- Not in the export: PDFs generated after the reopening (they are generated again from the closings) and anything outside the database (email is off, and no file is stored).
- **The replay has not been rehearsed.** Each change is re-entered manually after a corrected cutover, by the user, or by Claude only on the user's explicit confirmation, record by record. No financial replay or reconciliation is done without it.

### 5.3 One of the six other applications regresses (V1 itself fine)

1. `vercel rollback <its id recorded at step 4>`, only if that is its immediately previous production deployment (`deployments.mjs check`). Otherwise fix forward.
2. Fix forward on `main` in a separate change, check its Preview, then `vercel promote` its fixed deployment.

If the shared packages make several applications fail, or V1 too, take the matrix from state 3–6: the revert returns every application to its pre-merge code at once.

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
| Database freeze, draining, exact restore | pass | pass | frozen until step 15 |
| Post-cutover write, export, freeze, rollback | pass | pass | — (never written) |
| Duration | — | **8 min 46 s** | — |

**Readiness corrections, verified in isolation (2026-12-11; D-055).** The two full rehearsals were not repeated.

| Correction | How it was verified | Result |
|---|---|---|
| R1: final recovery point | A disposable copy of `main` was frozen and drained, then checked with `--lsn`. A branch was taken from it and the copy checked again. The branch was then opened directly (possible on an unprotected copy) and checked | write refused; 0 differences before and after; WAL position before = Neon's `parent_lsn` = after; **the recovery branch = the manifest, 0 differences**; database unfreeze restored the exact 36 privileges, manifest again |
| R2: frozen candidate through deployment and smoke tests | A disposable synthetic copy of `preprod` went through the candidate's steps: isolated, owner rewritten to the Clerk development test user (77 keys re-validated), runtime role frozen (171 privileges, as on the candidate). Then: a production build against the frozen role, started with `read-only` maintenance; the maintenance journeys signed in | build check 34/34 with the frozen role, nothing migrated; **2/2**: 13 essential pages render, the email notice, a stored report's PDF, 6 write attempts (actions, API writes, jobs, an export) refused with 503, nothing changed; unfreeze restored the 171 privileges and a write is accepted again |
| R2: the export during maintenance | unit tests; maintenance journeys on `e2e`; the export journey outside maintenance asserts its audit entry | refused during maintenance without reaching the session or database; audited outside it |
| R3: Git rollback | a local clone: `main` (`358c262`) → fast-forward to `cd6752d` → `merge --no-ff expenses-v1` (no conflict) → `revert -m 1` | the reverted tree = `cd6752d`'s exactly; the merge stays in history |
| R3: no V1 against the legacy database | `tests/unit/db-migrations.test.ts` | the legacy journal is refused by the V1 build |
| R3: the platform | Vercel documentation | Hobby `vercel rollback` reaches only the immediately previous production deployment; after a rollback, automatic assignment stays off until `vercel promote` |
| R5: deployment record | `deployments.mjs record` / `check`, on the real deployment of the legacy patch (`cd6752d`) | `expenses` `updated`, the six others `unchanged` (Vercel skipped them). A first version read the latest production deployment instead of the serving one, and counted a skipped build as failed; both were corrected, with tests, before this result |

**Final independent QA findings (2026-12-11; D-056)**, each verified in isolation:

| Finding | How it was verified | Result |
|---|---|---|
| R3: state-aware rollback | `tests/unit/cutover-rollback-state.test.ts` (states 1–6, inconsistent facts, the unsafe alarm, the rollback guard, the merge preflight); `cutover-state.mjs state`, read-only, against today's production | 12 tests pass; live: state 1, `vercel rollback` correctly refused (the previous production deployment is not a recorded one) |
| R4: recovery export | `tests/unit/cutover-recovery-export.test.ts`: different `exportedAt`, other order, added / changed / missing records, a late write, the script's format, completeness. Then a disposable synthetic copy of `preprod` went through §5.2: frozen, digests, reopened, then a create, an update and a delete made through the application's services, then frozen again. A runtime-role transaction was held open during `status`; afterwards, two exports and a comparison; then one more write and a third export | tests pass. Live: `status` exited **1** while the transaction was open and 0 once drained; the two exports were identical on business content (`exportedAt` differed); complete: 4 changed tables exported in full (operations, allocations, settlements, audit), audit create 2 / update 1 / delete 1. The late write made the comparison exit **1** and named each added record |
| Freeze status exit code | `tests/unit/cutover-freeze-status.test.ts` and the live run above | every failed check exits 1 |
| Immutable candidate | `mergePreflight` tests; step 11 merges the accepted SHA, never the branch | a moved tag, a differing GitHub tag, a moved `main`, a local `main` ahead or a dirty tree stop the merge |

Findings that shaped the runbook:
- A new Neon branch opens with its parent's credentials, except under a protected parent, where the child gets new ones.
- `ALTER ROLE … SET` is not applied through Neon's proxy, so the freeze works through privileges.
- Read-only maintenance must let the sign-in server action through.
- A first visit during maintenance must not create the default categories.
- One Neon quota covered production and every test branch (the 2026-12-10 incident).
- An export writes its audit entry, so read-only maintenance refuses it.
- Hobby can roll back only one deployment, so the V1 merge is a merge commit and the rollback is its revert, chosen by the cutover's actual state (§5).
- Two identical exports do not prove completeness alone: the freeze, the draining and the digests do.

## 7. Go / no-go

**Go** only if all of these hold:
- production legacy data = manifest at step 6, and the final recovery point is verified at step 7;
- the candidate is unchanged and verified, 23/23;
- the final regression is green: the complete Playwright suite of the Phase 13 candidate, the targeted journeys of the corrections, the real-database tests and CI;
- the legacy maintenance patch is deployed and verified, and both production branches are protected;
- the Neon spending notification is set;
- the email and photo decisions are applied at step 10;
- the user is present for steps 4, 10, 11, 14, 15 and 16.

**No-go** on any of these:
- a `merge-preflight` that does not exit 0;
- a failed check or an unexplained difference;
- a write to production outside the plan;
- a failed build of any of the seven projects at step 12;
- a quota or billing refusal;
- the user's absence.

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
- `main`, the final recovery point and the Neon recovery chain.

`v1-real`, its chain, the recovery points and `main` are deleted only on the user's explicit request naming each one. A protected branch must be unprotected first.
