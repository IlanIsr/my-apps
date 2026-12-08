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
