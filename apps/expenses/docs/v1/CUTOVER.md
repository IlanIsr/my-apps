# Expenses V1: production cutover (Phase 13) — draft of the safety prerequisites

Phase 13 is **not started** and needs its own explicit approval. This file records what must be true before it, learned in Phase 12. Nothing here is implemented or activated yet; nothing in production was changed.

## P13-1 Production migrations must not run inside ordinary builds

**Current behaviour (fact).** The app's `build` script is `drizzle-kit migrate && next build && node scripts/check-pdf-trace.mjs`. On Vercel every build — Production and Preview alike — therefore applies the pending migrations to the database of its own `DATABASE_URL` before building. The legacy code on `main` has no pending migration, so production is not affected today. The first build of V1 for production would apply `0012`–`0031` to the production database on its own: before the backup and the maintenance window, outside any guarded command, and with no way to keep the application version and the database state together (D-004) if a later build step fails.

**Proposal (not implemented).**

1. The build no longer migrates when `VERCEL_ENV` is `production`. It only **checks**, read-only, that the database's journal already holds every migration of the code, and fails otherwise. An accidental merge to `main` before the cutover then fails at build time: nothing is deployed, nothing is migrated.
2. Production migrations run only through a guarded command (`cli db migrate --env prod --confirm-prod`): endpoint check, dry run by default, all pending migrations in one transaction — the path rehearsed on `v1-real` in Phase 12 (20 migrations, all or nothing, second run a no-op).
3. Preview builds keep migrating `preprod` as today.
4. The decision (migrate / check / skip) is one small function with unit tests; the guard is part of the V1 branch before it is ever merged, so no change to the current production is needed for it.

Cutover order with it: maintenance on → fresh backup → guarded migration → reintegration → verification → build and promote V1 (its build check passes) → smoke tests → maintenance off.

## P13-2 Maintenance mode

Not implemented yet (PLAN, Phase 13 prerequisites): a flag read by the proxy, the server actions, the CLI and the job routes, and a way to stop writes of the legacy production deployment during the cutover. The legacy part is a small production change with its own approval.

## P13-3 Database credentials — rotation before Phase 13 (user decision, 2026-12-08)

The user decided that the database credentials are rotated **before** Phase 13. A plan is prepared in the protected folder (no value is ever written in this repository, a report, a log or a conversation) and waits for the user's approval; nothing has been executed.

- **Scope:** production, preprod, e2e, test and the real-data branch; one independent credential per environment (the real-data branch already has its own).
- **Least privilege where applicable:** in production the application gets a runtime role limited to reading and writing data; the owner role is kept for migrations only (P13-1). The other environments keep an owner role, because Preview builds apply migrations and the tests rebuild their schemas. The restricted role is rehearsed first on a disposable branch — including today's build, which runs the migration command even with nothing pending.
- **Overlap:** possible and used in production (a second role is created while the first stays valid, so there is no downtime); not possible when a single role's password is reset, which is acceptable outside production.
- **Order:** rehearsal → non-production environments → production (new role, variable, redeployment of the same commit, verification) → revocation of the previous credential → cleanup. Each phase has its checks and its rollback.
- **Progress (2026-12-09):** the rehearsal on a disposable branch and the non-production environments (preprod, e2e, test) are done and verified — four independent credentials, the previous shared one refused by all of them, Preview build and tests green, acceptance data and archived PDFs intact. **Production is not rotated**: its procedure and rollback wait for a separate approval, and its previous credential stays valid until that transition is verified.
- **Production (phase C, authorised and completed 2026-12-09):** a restricted runtime role was created and verified (reads and writes every table; cannot create, alter, drop or truncate one, nor create a role); the build's migration step passes with it; the production variable uses it; production was redeployed on the same commit and serves it (no downtime; V1 is not deployed, `main` is unchanged); the user checked the application with a real session; the previous credential was then revoked — it is refused as the owner and as the runtime role; no session of the previous role was left open; the data fingerprint is identical before and after; five environments, five independent credentials, none opens another; no credential in force is found in the repository, its history, the tool histories or the temporary folders. The backup branch has no endpoint and was not modified. Rollback now: point the production variable at the owner credential and redeploy the same commit.
- **Restricted runtime role:** rehearsed against today's production build — it passes once the role may also re-declare the migration journal; it still cannot create, alter, drop or truncate an application table. An owner-level role is only the fallback; separating migration and runtime credentials stays mandatory for Phase 13 (P13-1).
- **Statement statistics:** Postgres keeps the text of a password-changing statement in memory until the compute restarts; endpoints are restarted (or left to suspend) after a rotation.
- **Storage:** local connection files move to a directory outside any synchronised folder; the repository keeps links only. Secrets are generated and installed by a local script that never prints them.
- **After the V1 cutover:** the runtime role is granted the V1 schema; migrations stay with the owner role through the guarded command.
- A branch created from another inherits its roles: it gets its own password at once (`scripts/legacy-migration/branch-credential.mjs`).

## P13-4 The cutover dump

A fresh encrypted dump is taken under maintenance mode; the 2026-12-01 dump is never the cutover dataset. Lessons of Phase 12 for its format: dates as `YYYY-MM-DD` text and timestamps as text at full precision; the manifest written at creation; the dump compared with production's digests; a second copy of the dump and of its key off the machine.

## P13-5 Receipt photo reading (DEC-25)

The existing photo reading and its V1 integration must be verified before the cutover. `AI_PHOTO_ENABLED` is not enabled on the Preview without the user's approval.

## P13-7 Preview deployments of `expenses-v1` (user decision, 2026-12-10)

Disabled since migration 0033 (`git.deploymentEnabled` in `apps/expenses/vercel.json`): a Preview build migrates `preprod`, and 0033 must not reach it uncoordinated. Reactivation is postponed to Phase 13: remove the setting deliberately, knowing the next Preview build applies 0033 (and any later migration) to `preprod`, then check the Preview and the synthetic acceptance data.

## P13-6 After the validated cutover

Delete `scripts/legacy-migration/` (temporary migration tooling) and `app/api/reports/diagnostic/` (PROGRESS, Phase 13 checklist); remove the `real` target and the Neon working branches once the user confirms.
