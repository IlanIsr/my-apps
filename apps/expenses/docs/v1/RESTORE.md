# Expenses V1: historical data reintegration (Phase 12)

This repository is **public**. This file holds procedures, safeguards and pass / fail results only — never a profile of the real dataset (no counts by month, merchant, category or method, no amounts, no owner id). Detailed inventories and reconciliation reports with real figures live in the protected folder `~/expenses-backups/` (D-008), outside Git.

Status (2026-12-08): **12.1 inventory, 12.2 rehearsals, 12.3 destination and the 12.4 mapping with its dry run are done.** The dry run rebuilt everything in an in-memory database through the application's own services and passed its 21 checks. **Nothing has been written to `v1-real`. The reconstruction is not approved: the user reviews the dry-run report and the 48 decisions independently before authorising anything** (both documents are in the protected folder and are preserved as generated).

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

### 3b. Original statements: identified and preserved (2026-12-08)

The user confirmed the two files as their personal statements provided they were the ones downloaded on 2026-11-30. Established from the files themselves: creation time and download origin (the card issuer's and the bank's own sites, that evening, minutes before the legacy import), the declared card's last four digits on every card line, and every statement-imported legacy transaction found again in the files.

`preserve-statements.mjs` then kept an encrypted copy of each next to the dump (same key, mode 600, refuses to overwrite), decrypted each copy in memory and compared it with its original (SHA-256), and recorded sizes and digests in a local manifest. The originals are unchanged. The reconstruction reads the encrypted copies only, and only through the application's import services.

Expected structure (from the headers only): the card statement has a few title rows, then one row per transaction with the purchase date, merchant, issuer category, last four digits of the card, transaction type (regular / instalments / credit), debited amount and currency, original amount and currency, debit date, notes (instalment k of n, standing order) and technical columns; the bank statement has a few title rows, then one row per movement with date, value date, description, reference, operation type, debit, credit and running balance.

## 4. Mapping (12.4) — decided, simulated, not applied

Every private value (account and card identities, record names, statement files and the wording of their columns and lines, the per-line decisions on bank lines) lives in a protected local configuration file, never in this repository. The complete register — one entry per decision, with source records, original and V1 representation, reason, evidence, alternatives, financial effect, confidence, remaining uncertainty, approval and reversal — is private (`registre-decisions.md`).

| Legacy | V1 | Basis |
|---|---|---|
| Category (default key) | V1 default category of the same key | Deterministic |
| — | One bank account, one cash wallet, one card on that account (deferred; debit day from two consecutive months of evidence), one Cibus account (type `cibus`, not liquid) | User decisions |
| Transaction | Personal expense: same purchase date, amount (D-012), category, merchant text, method | Source fact |
| No category | Left uncategorised (listed by « À vérifier »), never filed under an invented category | Source fact |
| Detail lines, litres | Allocation detail lines; litres and price per litre | Deterministic |
| Cash | Settled on the day on the cash wallet; no balance, no withdrawal invented | User decision |
| Card purchase not on the statement | Expected debit by the card's rule (D-010), never confirmed | V1 rule |
| Statement-import key | `legacy_import_key` (provenance) | Deterministic |
| Personal receipt + its transaction | One final personal receipt carrying its single transaction; the legacy id is the receipt's client key, so it can never be created twice | Source fact |
| Friend's receipt | External receipt: price evidence only, structurally without transaction (D-006) | Source fact |
| Printed total of a cash receipt | Kept only when it equals the lines; otherwise the amount paid stays on the transaction (D-012) | Deterministic |
| Products, barcodes | One product per product, same barcode and unit | Deterministic |
| Store labels of products | Re-learnt by V1 from the receipt lines themselves | Deterministic |
| Store | A merchant and a store of the same name; address to complete (V1 requires one) | Deterministic |
| Instalment line « k of n » of the card statement | An instalment purchase recognised once, on its date, for its original amount (P14); issuer-consistent monthly schedule; earlier instalments confirmed, the statement's one reconciled, later ones expected | User decision + proposed interpretation |
| Instalment line of a credit plan (interest not stated) | Kept in its legacy form, flagged unresolved | Open |
| Category goals | Budgets for the legacy month only | User decision |
| Cash goal | Cash spending cap for that month only | Proposed |
| Cash category flag, « à remettre » | One envelope per category concerned, allocation 0 from the migration month; every outstanding return kept, none marked settled; an envelope needed only for obligations has no category attached | User decisions |
| Learned category rules | Import rules of origin `legacy` | Deterministic |
| Statement lines | Kept through the V1 import: matched to the operation they are (legacy import key, else date and amount), never a second expense; lines without established nature stay pending | Source fact / open |
| Printed bank balances | Declared end-of-day balances, each proved by exact arithmetic on the day's movements | Source fact |

Never created: closings, reports, reconciliation or coverage beyond the files' own periods, opening balances, cash withdrawals, Cibus allowances, loans, recurring operations, adjustment transactions.

**Cibus.** V1 supports a Cibus account (not liquid, apart from savings) and a Cibus payment method; purchases count in consumption. It does not model a monthly allowance that expires. The migration needs none of it; the gap and the smallest possible evolution are described in the private report for the user's decision — nothing was developed.

## 5. Reconstruction tooling (12.5) — written, run as a dry run only

Part of the temporary `scripts/legacy-migration/` (no framework, no interface, removed after the cutover):

- `reconstruct.ts` — the reconstruction itself, in dependency order, through the application's services (validation, triggers, audit origin `restore`; statement imports keep origin `import`). Two narrow direct writes only, both audited and on columns meant for the restore: the legacy import key and the legacy import rules.
- `dry-run.ts` — runs it twice in an in-memory PGlite holding the real V1 schema, reads the result back and verifies it; no Neon database is opened.
- `report.ts`, `register.ts` — the private report and the decision register.

**Fixed reference date.** Every rule that depends on a date (expected or confirmed settlements, the month the envelopes start, statement requirements) uses the migration reference date of the private configuration — the date of the dry run under review — never the system clock. Proved by re-running the reconstruction with the process clock shifted by 45 and by 400 days: the result digest is the preserved dry run's (`dry-run.ts --verify`, which writes nothing).

Idempotency and duplicate prevention: the destination must be empty for the owner; receipts carry their legacy id as client key; each legacy transaction maps to exactly one V1 operation (checked); a statement line can be matched once. The apply step (not written yet) will run the same code on `v1-real` behind the existing guards and must reproduce the approved result digest.

## 6. Verification (12.6) — dry run of 2026-12-08: 21 / 21

- Every legacy transaction has exactly one V1 operation; outside the rebuilt instalment purchases, amount, purchase date, method and category are identical.
- Receipts one to one: a personal receipt has one transaction of the legacy amount, an external one none; every receipt line has the same paid amount; one price observation per line; products and barcodes one to one.
- Monthly totals, and totals by category, method and merchant: V1 minus legacy equals the instalment correction to the agora — no unexplained difference; the V1 accounting engine gives the same monthly gross expenses as a direct read.
- Instalment schedules add up to the purchase amount, with the statement's instalment in its place.
- Every statement line of both files is kept; no operation is matched to two lines.
- Every outstanding cash return of the legacy application is present and unsettled.
- One declared balance per day with movements on the bank statement.
- Every V1 row belongs to the destination owner; audit origins are `restore` and `import` only; no closing, report, email recipient or job exists.
- Two independent runs give the same result.

The report with figures (counts, monthly, category and merchant totals, instalment details, statement matching, obligations, missing information, expected differences) and the source → destination ledger are in the protected folder only.

## 7. Rollback and restart

- **Sources are immutable**: the encrypted dump, the Neon backup branch and production are only ever read.
- **Restart the destination from zero** (a few minutes, deterministic): reset `v1-real` from its parent `backup-2026-12-01` (the branch and endpoint ids are kept, so the guards stay valid) — or, on explicit approval, delete it and create it again (then update the `real` endpoint id in `scripts/cli-targets.json` and in the test guards). Then: `branch-credential.mjs` (a reset branch needs its own credential again) → `check-copy.mjs` (legacy data equals the manifest) → `migrate-real.mjs --apply` → `check-copy.mjs --migrated`.
- **Before any reconstruction write**: a child branch of `v1-real` is taken as a checkpoint; undoing a step is resetting to it.
- **Repeat a rehearsal**: `rehearse-r1.mjs` at any time (local); R2 needs a new temporary child branch (approval to create and delete it).
- Production, `main`, `preprod`, `e2e` and `test` are never targets: the scripts refuse their endpoints whatever the credential file says.

## 8. Open before the cutover

See CUTOVER.md: build-time migrations, maintenance mode, credential rotation, the cutover dump format, DEC-25, removal of the temporary tooling.
