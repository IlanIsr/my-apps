# Expenses V1: historical data reintegration (Phase 12)

This repository is **public**. This file holds procedures, safeguards and pass / fail results only — never a profile of the real dataset (no counts by month, merchant, category or method, no amounts, no owner id). Detailed inventories and reconciliation reports with real figures live in the protected folder `~/expenses-backups/` (D-008), outside Git.

Status (2026-12-08): **12.1 inventory, 12.2 restoration rehearsals and 12.3 destination preparation are done.** The dedicated branch holds the legacy data and an empty V1 schema. **No financial record has been reconstructed and no statement imported**: the mapping decisions and the reintegration wait for the user.

This is a one-time migration (D-036): the rehearsals and the preproduction reconstruction only validate the single production migration. The tooling is `scripts/legacy-migration/` — temporary, outside the application's runtime, deleted after the validated cutover. No migration framework, no synchronisation, no interface.

## 1. Sources and their verification (12.1)

| Source | Verification | Result |
|---|---|---|
| Encrypted dump of production, 2026-12-01 (`~/expenses-backups/`, AES-256-CBC, PBKDF2, key file outside the folder) | Decrypted in memory only; every production table present; one owner; fingerprint compared with production read-only | Pass: identical to production |
| Production (Neon `main`) | Read-only aggregate queries only (digests computed inside the database) | Unchanged since the dump, before and after this step |
| Neon branch `backup-2026-12-01` | Never read directly: verified through a temporary child branch (R2) | Pass; no endpoint, no write, same state before and after |
| Original statement files kept by the user (one card statement, one bank statement) | Structure only; fingerprinted (size, date, SHA-256) in the protected folder | Untouched; not copied, not imported (§3b) |

A manifest of the dump (file and plaintext SHA-256, counts, identity / content / aggregate digests, relationship counts) is kept next to it in the protected folder; every script checks the dump against it first.

Known properties of the 2026-12-01 dump:

- `date` columns were serialized as instants (local midnight in Asia/Jerusalem): decoded in that zone, refused otherwise.
- The plaintext is read as bytes and decoded once.
- **Timestamps are stored at millisecond precision** (JSON): a restoration from the dump loses the microseconds of the technical `created_at` / `updated_at` columns. No business value depends on them; the Neon branch copy keeps full precision, which is why the destination is built from the branch. The cutover dump will write timestamps as text (CUTOVER.md).

## 2. Restoration rehearsals (12.2) — done 2026-12-08

**R1 — the encrypted dump restored into an in-memory PGlite** (`rehearse-r1.mjs`; no network, no database connection): 20 / 20 checks, twice with identical results.

- The dump is the manifest's (SHA-256 of the file and of the plaintext); its 12 journal entries are exactly the repository's migration files `0000`–`0011` (hash and timestamp).
- Restored with foreign keys enforced; counts, record identities, contents, financial aggregates (by month and method, by category, flags, receipts, receipt lines, goals), receipt ↔ transaction links (one transaction per personal receipt, same date, method and owner) and external receipts (none carries a transaction) equal the source; no orphan; one owner.
- The restored legacy schema has production's signature (columns, types, nullability, defaults, keys, indexes).
- The V1 migrations `0012`–`0031` then apply on top of the restored data, leave every legacy row and the legacy schema untouched, and create an empty V1 schema.
- The dump is unchanged afterwards (size, modification time, SHA-256).
- Limit: PGlite is Postgres 19 compiled to WebAssembly, not Neon's Postgres 17 — R1 proves the dump restores into Postgres, not into Neon. That is R2b.

**R2 — the Neon backup branch, through a temporary child branch** (created from `backup-2026-12-01`, then deleted; the backup branch was never written):

- **R2a, verification of the branch copy** (`check-copy.mjs`, one READ ONLY transaction): the copy equals the manifest (same checks as R1) and its schema signature equals production's; a whole-row digest of every table, computed inside the database, is identical to production's at full timestamp precision. This proves the Neon branch is an exact copy of production — **it does not prove that the encrypted dump can be restored into Neon**.
- **R2b, an actual restoration of the encrypted dump into Neon** (`restore-to-neon.mjs`, on that disposable branch only): its schemas dropped, rebuilt from the legacy migration files and the dump in one transaction, then verified with the same checks — pass. Whole-row digests equal production's for every table without timestamps and differ only where millisecond precision applies (above).

## 3. Destination (12.3) — created 2026-12-08

| | |
|---|---|
| Branch | `v1-real` (`br-odd-butterfly-b91mejik`), child of `backup-2026-12-01` (`br-snowy-cherry-b95t720x`), Neon project `long-cherry-36568461`, Frankfurt, Postgres 17 |
| Endpoint | `ep-green-surf-b97yg8zg` — the `real` target of `scripts/cli-targets.json`; forbidden to the test and E2E resets |
| Credential | Its own password, set on that branch only (`branch-credential.mjs`) and written only to the protected folder |
| Before the migrations | Legacy data equal to the manifest, schema signature equal to production's, 12 journal entries, no `fin` schema |
| Migrations | `migrate-real.mjs` (dry run, then `--apply`): the 20 pending migrations `0012`–`0031` applied by the migrator in one transaction; the migration files are those of the accepted tag `expenses-v1-phase11-accepted`; journal hashes identical to accepted `preprod`'s; a second run does nothing |
| After | Journal 32 / 32; V1 schema `fin`: 55 tables, 2 views, 94 triggers, 33 functions, signature (columns, constraints, indexes, triggers, functions, views) identical to accepted `preprod`'s; **0 row in every V1 table, audit log included**; legacy tables identical to production row for row |
| Use | Local consultation only. No Vercel Preview points at it; no Preview or Production variable was changed |

Unchanged and verified after this step: production (`main`: same whole-row digests, 12 journal entries, no `fin` schema), the backup branch (no endpoint, no write), the encrypted dump (SHA-256), `preprod` (its legacy rows, the synthetic V1 data, the November closing and the nine archived PDFs — same digest as D-034).

### 3a. Owner mapping

The same person has one Clerk id per Clerk instance. The mapping is explicit, per environment, kept in the protected folder (`owner-map.mjs`), and never rewrites the source:

| Environment | Clerk instance | Owner of the V1 records |
|---|---|---|
| Legacy source (dump, `public` tables of `v1-real` and of production) | production | The production id, exactly as stored — never modified |
| `v1-real`, local consultation | development | The development id: the one that owns the accepted `preprod` data, checked against the Clerk development instance (it exists and carries the user's address) |
| Production cutover | production | Identity: the source id is kept, no mapping |

Guards: the source must have exactly one owner (verified); the reintegration takes the source owner and the destination owner as explicit arguments, must find them in the mapping file for its environment, refuses a destination that already holds V1 data for another owner, and ends by checking that every V1 row belongs to the destination owner. Cross-owner links are impossible in the V1 schema itself: every V1 table carries `owner_id` and each of its 77 foreign keys is composite on `(owner_id, …)` (checked on `v1-real`).

### 3b. Original statements: preservation procedure (prepared, not executed)

The two files stay where they are, unmodified; their size, modification time and SHA-256 are recorded in the protected folder. Once the user confirms what they are:

1. Encrypt a copy next to the dump with the same key (`openssl enc -aes-256-cbc -pbkdf2 -salt -pass file:<key file> -in <original> -out ~/expenses-backups/statements/<name>.enc`), mode 600, never overwriting.
2. Decrypt the copy in memory and compare its SHA-256 with the original's; record both in a manifest.
3. Leave the originals untouched. Nothing is imported before their ownership and financial interpretation are confirmed.

Expected structure (from the headers only): the card statement has a few title rows, then one row per transaction with the purchase date, merchant, issuer category, last four digits of the card, transaction type (regular / instalments / credit), debited amount and currency, original amount and currency, debit date, notes (instalment k of n, standing order) and technical columns; the bank statement has a few title rows, then one row per movement with date, value date, description, reference, operation type, debit, credit and running balance.

## 4. Mapping principles (12.4)

Source facts are restored as they are; anything the legacy application never recorded stays unknown.

| Legacy | V1 | Basis |
|---|---|---|
| Category (default key) | V1 category of the same key | Fact |
| Transaction | Personal expense; stored amount and purchase date unchanged (D-012) | Fact |
| Its category | One allocation line; none → an allocation without category, listed in « À vérifier » | Fact |
| Detail lines, litres | Allocation detail lines; litres and price per litre | Fact |
| Cash | Settled on the day; cash rounding kept when a receipt proves it | Fact |
| Card, bank, Cibus | A card / account the user declares; the debit date stays unknown unless a statement proves it | User decision |
| Statement-import key | `legacy_import_key`; no statement line is fabricated (P20) | Fact |
| « À remettre sur le compte » | A purchase funded by an envelope, not returned | User decision (envelope structure) |
| Personal receipt | Final personal receipt, source `legacy`, linked to its one transaction (never a second expense) | Fact |
| Friend's receipt | External receipt: price evidence only, structurally without transaction (D-006) | Fact (legacy flag) |
| Receipt lines, products, barcodes, store labels | Lines, products, barcodes, price observations, learnt labels | Fact |
| Stores and merchant texts | Merchants, stores, aliases | User decision (groupings) |
| Category goals | Budgets by effective month (D-014) | User decision (effective period) |
| Cash goal | Cash spending cap | Fact |
| Learned category rules | Import rules of origin `legacy`, to confirm | Fact |

Never created by the reintegration: income, balances, statement coverage, reconciliations, month closings, recurring operations, loans. No adjustment transaction is ever added to make totals match.

## 5. Reintegration tool (12.5) — proposed, not written

One script of the temporary tooling, no user interface, no framework: a pure function (legacy dataset + the user's decisions file → ordered operations) developed test-first on synthetic fixtures; writes through the domain services with audit origin `restore`; dry run by default, `--apply` bound to the plan's hash; one transaction; stable identifiers (legacy UUIDs kept where an entity maps one to one, otherwise derived from the source id); re-runnable without duplicates; provenance in the audit log and in an encrypted ledger outside the repository; integer agorot throughout.

## 6. Verification (12.6) — proposed

A reconciliation matrix (source vs destination): counts by entity, monthly counts, gross and net expenses, category / merchant / method totals, receipt links, products and price observations, external receipts excluded, outstanding returns, unmapped and ambiguous records, intentional differences of the V1 model. The version with figures stays in the protected folder; the repository records pass / fail and digests.

## 7. Rollback and restart

- **Sources are immutable**: the encrypted dump, the Neon backup branch and production are only ever read.
- **Restart the destination from zero** (a few minutes, deterministic): reset `v1-real` from its parent `backup-2026-12-01` (the branch and endpoint ids are kept, so the guards stay valid) — or, on explicit approval, delete it and create it again (then update the `real` endpoint id in `scripts/cli-targets.json` and in the test guards). Then: `branch-credential.mjs` (a reset branch needs its own credential again) → `check-copy.mjs` (legacy data equals the manifest) → `migrate-real.mjs --apply` → `check-copy.mjs --migrated`.
- **Before any reconstruction write**: a child branch of `v1-real` is taken as a checkpoint; undoing a step is resetting to it.
- **Repeat a rehearsal**: `rehearse-r1.mjs` at any time (local); R2 needs a new temporary child branch (approval to create and delete it).
- Production, `main`, `preprod`, `e2e` and `test` are never targets: the scripts refuse their endpoints whatever the credential file says.

## 8. Open before the cutover

See CUTOVER.md: build-time migrations, maintenance mode, credential rotation, the cutover dump format, DEC-25, removal of the temporary tooling.
