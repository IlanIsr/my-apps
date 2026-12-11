# Legacy → V1 migration tooling (temporary)

One-time tooling for the single migration of the legacy Expenses data to V1 (DECISIONS D-035, D-036; procedure in `docs/v1/RESTORE.md`). It is **not** part of the application: nothing here is imported by the app, and the whole folder is deleted once the production cutover is completed and validated.

- No real data lives here. Every script reads the encrypted dump and writes its results (manifest, reports) in the protected folder `~/expenses-backups/` only. Outputs on the terminal are pass / fail and counts of checks — never a row, an amount, a name or a record id.
- `source.mjs` — reads the encrypted dump as bytes (in memory), decodes it, and computes the fingerprint of the source.
- `verify-sql.mjs` — the one verification statement run on every restored copy (PGlite, Neon), and the comparison with the manifest.
- `manifest.mjs` — writes the manifest of a dump next to it (refuses to overwrite).
- `rehearse-r1.mjs` — R1: restores the dump into an in-memory PGlite and verifies it; no network.
- `target.mjs` — the only databases a script may reach: the one of a protected credential file, never an endpoint of production, preprod, e2e or test.
- `branch-credential.mjs` — gives a newly created non-production branch its own password (never printed).
- `check-copy.mjs` — R2: verifies a Neon copy against the manifest, in one READ ONLY transaction.
- `restore-to-neon.mjs` — R2b: an actual restoration of the dump into a disposable Neon branch.
- `migrate-real.mjs` — applies the V1 migrations to the dedicated real-data branch, behind endpoint guards.
- `owner-map.mjs` — writes the explicit owner mapping (production id → development id for local consultation; identity at the cutover).
- `preserve-statements.mjs` — keeps verified encrypted copies of the user's original statement files, originals untouched.
- `reconstruct.ts` — the reconstruction itself, through the application's services; every private value comes from a protected local configuration file.
- `dry-run.ts` — runs the reconstruction twice in an in-memory PGlite (no Neon database opened), verifies it and writes the private report; `--verify <result.json>` only compares the result digest with a preserved dry run. Every date-dependent rule uses the fixed migration reference date of the private configuration, never the system clock.
- `report.ts`, `register.ts` — the private dry-run report and the migration decision register.
- `annual.ts` — the annual statements the user obtained afterwards, through the **standard V1 import** (draft, period, plan, decisions, apply). It is not an import system: it plays the user's review of each line with a written policy, so the result can be simulated and approved first (DECISIONS D-040).
- `consolidated.ts` — the consolidated verification (statements = recorded + pending, card bills, instalments, loans, balances, coverage, duplicate prevention) and its private report.
- `simulate.ts` — the reconstruction, then the annual imports, twice in an in-memory PGlite; writes a new private folder each run; `--verify <result.json>` compares the digest with a preserved simulation.
- `pipeline.ts` — the approved sequence as one function, run on any database: the simulation and the real application are the same code.
- `persisted.ts` — what a database holds for the owner, read back from the persisted rows only (an id-free summary): the reference and the real-data branch must give the same one.
- `apply-real.ts` — Phase 12.5: applies the sequence to the dedicated real-data branch behind its guards (exact endpoint, named recovery checkpoint, empty destination, no email / job / AI credential, the approved result recomputed in memory first); a failure is never retried — restore from the checkpoint first (`docs/v1/RESTORE.md` §7).
- `verify-real.ts` — Phase 12.6: read-only verification of the persisted data against the sources and the reference; the re-import check runs on a disposable copy of the branch.
- `apply-final.ts` — Phase 12.7 final campaign: applies the changes the user approved on 2026-12-10 (private plan) through the application's services; idempotent, dry run by default.
- `import-statements.ts` — Phase 12.7: imports the issuer's statements through the standard V1 import services with the approved conservative decisions (dry run by default; private report).
- `figures.ts` — Phase 12.7: the before/after figures, read through the services in a READ ONLY transaction, to a private file.
- `dev-real.mjs` — starts the application locally against the real-data branch for the user's acceptance: loopback only, email / job / AI credentials blanked. It is started on the host name `localhost` (never an IP literal: see REAL-001 in PROGRESS) and checks itself once up — sign-in page renders, a page without a session redirects to it, no non-loopback address of the machine accepts the port — stopping the server if a check fails (`dev-real-options.mjs`, `tests/unit/dev-real.test.ts`).
