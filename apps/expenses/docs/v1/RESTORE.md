# Expenses V1: historical data reintegration (Phase 12)

This repository is **public**. This file holds procedures, safeguards and pass / fail results only — never a profile of the real dataset (no counts by month, merchant, category or method, no amounts, no owner id). Detailed inventories and reconciliation reports with real figures live in the protected folder `~/expenses-backups/` (D-008), outside Git.

Status (2026-12-09): **12.1 – 12.3 are done; the 12.4 mapping was revised with the user's decisions of 2026-12-09 and simulated again: 31 / 31 checks, deterministic.** Nothing has been written to `v1-real`. The reconstruction is applied only after the user approves the revised result **and** the credential rotation is completed (CUTOVER.md P13-3). Both dry runs (the first one and the revised one) are preserved in the protected folder.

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

## 4. Mapping (12.4) — revised 2026-12-09, simulated, not applied

Every private value (account, card and loan identities and figures, record names, statement files and the wording of their columns and lines, the confirmed instalment purchases, the corrections and the figures the user expects) lives in a protected local configuration file, never in this repository. The complete register — one entry per decision, with source records, original and V1 representation, reason, evidence, alternatives, financial effect, confidence, remaining uncertainty, approval and reversal — is private (`registre-decisions.md`, 51 entries).

| Legacy / statement | V1 | Basis |
|---|---|---|
| Category (default key) | V1 default category of the same key | Deterministic |
| — | One bank account, one cash wallet, one card on that account (deferred; debit day from two consecutive months of evidence), one Cibus account (type `cibus`, not liquid) | User decisions |
| — | The loans the user declared from the lender's figures: commitment, variable rate margin, and the outstanding as declared by the lender at its own date (nothing reconstructed is subtracted from it) | User decision |
| Transaction | Personal expense: same purchase date, amount (D-012), category, merchant text, method | Source fact |
| An amount the user corrected from the statement | The corrected amount, with a note on the operation; the original value stays in the ledger and in the audit trail | User decision |
| No category | Left uncategorised (listed by « À vérifier ») | User decision |
| Detail lines, litres | Allocation detail lines; litres and price per litre | Deterministic |
| Cash | Settled on the day on the cash wallet; no balance, no withdrawal invented | User decision |
| Card purchase not on the statement | Kept; debit estimated by the card's rule (D-010), never confirmed, attached to no card settlement; reconciliation deferred | User decision |
| Statement-import key | `legacy_import_key` (provenance); no statement line is fabricated | User decision |
| Personal receipt + its transaction | One final personal receipt carrying its single transaction; the legacy id is the receipt's client key | Source fact |
| Friend's receipt | External receipt: price evidence only, structurally without transaction (D-006) | Source fact |
| Printed total of a cash receipt | Kept only when it equals the lines; otherwise the amount paid stays on the transaction and the original printed total is preserved as provenance (ledger and audit) | User decision |
| Products, barcodes, store labels | One product per product; labels re-learnt by V1 from the receipt lines | Deterministic |
| Store | A merchant and a store of the same name; address to complete | Deterministic |
| Instalment line « k of n » of the card statement | An instalment purchase recognised once, on its date, for the original amount the user confirmed (P14). A schedule is complete only when every instalment is known (equal instalments): its dates follow the card's monthly debit and are estimates. Otherwise only the statement's instalment is recorded. **No instalment is marked confirmed**: only a statement can do that | User decision |
| An instalment purchase financed by a credit plan | Recognised for its original amount; no interest is recorded without evidence | User decision |
| Loan proceeds on the bank statement | A borrowing on the loan — never income | User decision |
| A loan repayment whose principal / interest split the lender has not stated | Neither an expense (principal is not one) nor a repayment (V1 needs the exact split): the bank line stays pending, nothing is invented | Open |
| Category goals; cash goal | Budgets, and a cash spending cap, for the legacy month only; the cap is never an envelope allocation | User decision |
| Cash category flag, « à remettre » | One envelope per category the user funds in cash, attached to its category; allocation not configured (V1 stores an amount: 0 with a reason saying so); the outstanding returns the user confirmed are kept, none settled; the ones the user declared wrong are removed, their expenses kept | User decisions |
| Learned category rules | Import rules of origin `legacy` | Deterministic |
| Card statement lines | Matched through the V1 import to the operation they are — legacy import key, else date and amount, and in every case the merchant's identity; never a second expense. The expected card settlement carries the whole statement total | User decision |
| Coverage | Only the period the bank statement prints is declared. No coverage is derived from the dates observed on the card statement (the import needs a period; the coverage it would claim is withdrawn, audited) | User decision |
| Debits by the card issuer on the bank statement | Confirmed bank movements recorded as card settlements without content: no expense, nothing attached, the whole amount left explicitly unreconciled | User decision |
| Bank credits the user confirmed | Income, at the statement's dates; no recurring rule | User decision |
| Printed bank balances | Declared end-of-day balances at their exact dates, each proved by exact arithmetic | Source fact |

Never created: closings, reports, coverage or reconciliation beyond the evidence, opening balances, cash withdrawals, Cibus allowances, loan repayments without their split, financing interest without evidence, recurring operations, adjustment transactions.

**Cibus.** Accepted as a non-liquid account for this migration; the monthly allowance and its effect on potential savings are a backlog item (Trello https://trello.com/c/EvjGQmDv), not part of the migration.

## 5. Reconstruction tooling (12.5) — written, run as a dry run only

Part of the temporary `scripts/legacy-migration/` (no framework, no interface, removed after the cutover):

- `reconstruct.ts` — the reconstruction itself, in dependency order, through the application's services (validation, triggers, audit origin `restore`; statement imports keep origin `import`). Three narrow direct writes only, all audited: the legacy import key and the legacy import rules (columns meant for the restore), and the withdrawal of the coverage the card import would claim.
- `dry-run.ts` — runs it twice in an in-memory PGlite holding the real V1 schema, reads the result back and verifies it; no Neon database is opened; each run writes a new folder and never touches an earlier one.
- `report.ts`, `register.ts` — the private report and the decision register.

**Fixed reference date.** Every rule that depends on a date (expected or confirmed settlements, the month the envelopes start, statement requirements) uses the migration reference date of the private configuration — the date of the dry run under review — never the system clock. Proved by re-running the reconstruction with the process clock shifted by 45 and by 400 days: the result digest is the preserved dry run's (`dry-run.ts --verify`, which writes nothing).

Idempotency and duplicate prevention: the destination must be empty for the owner; receipts carry their legacy id as client key; each legacy transaction maps to exactly one V1 operation (checked); a statement line can be matched once. The apply step (not written yet) will run the same code on `v1-real` behind the existing guards and must reproduce the approved result digest.

## 6. Verification (12.6) — revised dry run of 2026-12-09: 31 / 31

- **Source integrity:** the dump is the manifest's; the decrypted statements equal their originals.
- **Owner isolation:** every V1 row belongs to the destination owner; audit origins are `restore` and `import` only; no closing, report, email recipient, job or recurring rule exists.
- **Duplicate prevention:** every legacy transaction has exactly one destination (a V1 operation, or the pending bank line of the unsplit loan repayment); no operation is matched to two statement lines; every matched card line also agrees on the merchant.
- **Fidelity:** outside the rebuilt instalment purchases, amount (after the approved correction), purchase date, method and category are identical; receipts, lines, price observations, products and barcodes one to one; printed totals preserved as provenance.
- **Accounting invariants:** each instalment purchase is recognised once for its original amount, and no instalment is confirmed; income is exactly the credits the user confirmed and holds no loan proceeds; no loan principal is an expense and no repayment is invented; the loans' outstanding is the lender's declaration; the card settlements carry no expense; the expected card settlement equals the statement total; the confirmed bank flows of the ledger are exactly the statement lines taken in.
- **Totals:** monthly totals and totals by category, method and merchant differ from the legacy ones only by the identified accounting corrections, to the agora; the V1 accounting engine gives the same gross expenses as a direct read. The legacy totals are not a target where the approved rules change them.
- **The figures the user expects** (outstanding returns, unmatched card purchases, statement total, issuer debits, income) are verified independently against the reconstruction.
- **Determinism:** two independent runs give the same result; the result does not depend on the execution date (verified with a shifted clock).

The first dry run listed 20 checks in its report table and counted the determinism check apart (21 announced): it is now in the table, so the number is the same everywhere.

The reports with figures and the source → destination ledgers of both dry runs are in the protected folder only.

## 7. Rollback and restart

- **Sources are immutable**: the encrypted dump, the Neon backup branch and production are only ever read.
- **Restart the destination from zero** (a few minutes, deterministic): reset `v1-real` from its parent `backup-2026-12-01` (the branch and endpoint ids are kept, so the guards stay valid) — or, on explicit approval, delete it and create it again (then update the `real` endpoint id in `scripts/cli-targets.json` and in the test guards). Then: `branch-credential.mjs` (a reset branch needs its own credential again) → `check-copy.mjs` (legacy data equals the manifest) → `migrate-real.mjs --apply` → `check-copy.mjs --migrated`.
- **Before any reconstruction write**: a child branch of `v1-real` is taken as a checkpoint; undoing a step is resetting to it.
- **Repeat a rehearsal**: `rehearse-r1.mjs` at any time (local); R2 needs a new temporary child branch (approval to create and delete it).
- Production, `main`, `preprod`, `e2e` and `test` are never targets: the scripts refuse their endpoints whatever the credential file says.

## 8. Open before the cutover

See CUTOVER.md: build-time migrations, maintenance mode, credential rotation, the cutover dump format, DEC-25, removal of the temporary tooling.
