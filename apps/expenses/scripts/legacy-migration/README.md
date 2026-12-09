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
