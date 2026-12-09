# Database credential rotation (operational scripts)

Used for the rotation decided in DECISIONS D-038 (plan: docs/v1/CUTOVER.md P13-3). Not part of the application.

Rules every script follows:

- **No secret is ever printed, logged or passed as a command-line argument.** Passwords are generated here, sent to the database in the statement that installs them, written to a protected local file (`~/.config/my-apps/expenses/`, directory 700, files 600 — outside any synchronised folder) and, for Vercel, sent through the standard input of its CLI. Outputs are pass / fail lines.
- A script names the environment **and** the Neon endpoint it expects; it refuses when they disagree with `scripts/cli-targets.json`, and it refuses production unless explicitly told (`--production`, never used without the user's approval of that phase).
- The new connection file is written (as pending) before the password changes, so a failure can never leave a database with a password nobody has.

Scripts:

- `lib.mjs` — shared helpers (protected files, endpoint guards, connection probes).
- `rotate-owner.mjs` — gives one environment's owner role a new, independent password; checks that the new one works and the previous one is refused; optionally replaces the repository's env file by a link to the protected file.
- `runtime-role.mjs` — creates, checks or drops a restricted runtime role (reads and writes data, cannot change the structure).
- `vercel-env.mjs` — sets a Vercel environment variable from a protected file (value through standard input).
- `scan.mjs` — searches the repository, the tool histories and the temporary folders for any secret currently held in the protected files (counts only).
- `verify-build-migrate.mjs` — runs a build's migration step (`drizzle-kit migrate`) as a given Git revision would, with a protected credential: tells whether a role is enough for that build.
- `verify-independence.mjs` — checks that each environment's credential opens that environment only, and that a previous shared credential is refused where it must be.
- `with-env.mjs` — runs a command with a protected connection in its environment (never in its arguments).
- `locate-previous.mjs` — finds, in the local tool histories, a connection that still opens a named endpoint and stores it in a protected file (counts only): how a credential kept in no file is replaced.
- `verify-data.mjs` — fingerprints the application's data in one READ ONLY transaction (digests and counts computed in the database) and compares it with a fingerprint saved before an operation.

Found during the rehearsal: Postgres keeps the text of `ALTER ROLE … PASSWORD` / `CREATE ROLE … PASSWORD` in the compute's statement statistics until the compute restarts. After a rotation the endpoint is restarted (or left to suspend) so that no statement text holding a password remains.
