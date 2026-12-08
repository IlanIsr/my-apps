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

## P13-3 Database credentials

Reviewed in Phase 12; the findings and the step-by-step rotation procedure are in the protected folder, not in this repository. Conclusion: the rotation should not wait for the cutover; it is independent of V1 and is run only on the user's explicit approval. Principles: each environment has its own database credential; a rotation in production runs with the user's approval and without interruption (new credential in place and verified before the previous one is invalidated); a newly created branch gets its own password at once (`scripts/legacy-migration/branch-credential.mjs`, done for `v1-real`).

## P13-4 The cutover dump

A fresh encrypted dump is taken under maintenance mode; the 2026-12-01 dump is never the cutover dataset. Lessons of Phase 12 for its format: dates as `YYYY-MM-DD` text and timestamps as text at full precision; the manifest written at creation; the dump compared with production's digests; a second copy of the dump and of its key off the machine.

## P13-5 Receipt photo reading (DEC-25)

The existing photo reading and its V1 integration must be verified before the cutover. `AI_PHOTO_ENABLED` is not enabled on the Preview without the user's approval.

## P13-6 After the validated cutover

Delete `scripts/legacy-migration/` (temporary migration tooling) and `app/api/reports/diagnostic/` (PROGRESS, Phase 13 checklist); remove the `real` target and the Neon working branches once the user confirms.
