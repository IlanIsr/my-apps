# Expenses V1: historical data reintegration (Phase 12)

This repository is **public**. This file holds procedures, safeguards and pass / fail results only — never a profile of the real dataset (no counts by month, merchant, category or method, no amounts, no owner id). Detailed inventories and reconciliation reports with real figures live in the protected folder `~/expenses-backups/` (D-008), outside Git.

Status (2026-12-09): **12.1 – 12.6 are done.** The approved sequence — the one-time reconstruction, then the statements through the standard V1 import — was applied to the dedicated real-data branch `v1-real` (D-041): 63 / 63 checks during the application, the persisted state identical to the approved result recomputed in memory, and 24 / 24 checks of the independent read-only verification. Phase 12.7 is the user's manual acceptance on the local application; production, `main` and preprod are untouched, no month is closed, Phase 13 is not started. Every earlier simulation is preserved in the protected folder.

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

### 3c. Annual statements (2026-12-09)

The user obtained two annual statements — the bank account and the card, the year so far. They are verified (structure, sheets, printed periods, dates; every card line carries the declared card, the bank statement names the same account as the confirmed one) and preserved as verified encrypted copies with their own manifest (`preserve-statements.mjs --set`); the originals and the earlier manifest are untouched. They overlap the confirmed November statements and the legacy transactions.

They are **not** part of the reconstruction: they are imported afterwards by the standard V1 import (§4b). The reconstruction only reads the card one as evidence of the instalments of the legacy instalment purchases.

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
| Instalment line « k of n » of a card statement | An instalment purchase recognised once, on its date, for the original amount the user confirmed (P14). One settlement per instalment the card statements list, on the statement's own charge date and amount. The schedule is complete only when the statements list the instalments from the first one and the remaining ones, at the issuer's regular instalment, bring the total exactly to the purchase; otherwise only the listed instalments exist and the rest is unscheduled. **The reconstruction confirms nothing**: an instalment is confirmed when the standard import reconciles the bank debit of its charge date (D-040) | User decision |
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

## 4b. Annual statements: standard V1 import and reconciliation (D-040) — simulated, not applied

After the reconstruction, each annual statement goes through the application's import: draft, the period the statement prints, the plan, a decision per line, application (with the standard rollback). `annual.ts` only plays the user's review with a written policy:

| Line | Decision | Basis |
|---|---|---|
| Already imported from a confirmed statement (same identity: bank reference, or date + amount + description + instalment and rank among identical lines) | Not applied again | Import identity |
| Card purchase | A new expense on the purchase date, paid by the card bill of its charge date; category from a learned rule, else the issuer's own category translated as the legacy application did | Statement |
| Card instalment of a reconstructed purchase | Reconciled with that purchase's instalment of the same charge date | Statement |
| Card credit | A refund of its original purchase when exactly one fits; else pending | D-001 |
| Cash withdrawal by card; money transfer to a person by card | Pending — never an expense | User decision |
| Debit by the declared card's issuer | Reconciled with the bill of that very day (equal, or with a visible residual); a confirmed movement without expense when nothing is recorded for that day | User decision |
| Debit by another card issuer | Pending: no card is declared for it | User decision |
| Credit carrying exactly the wording whose nature the user confirmed | Income of that nature; no recurring rule | User decision |
| Direct debit or transfer with an explicit purpose; fees and interest charged by the bank | Expense; a rebate of interest is a refund of the interest line of the same date and rate | Statement |
| Loan line the bank names principal or interest | A repayment of that part alone; a single-amount instalment stays pending; a month whose loan lines are not plain instalments stays pending entirely | User decision |
| Transfer, cheque or credit whose nature the statement does not state | Pending, grouped | User decision |
| Printed balances | End of the last day with movements of each month, once the whole chain is proved | Statement |

Coverage: each import declares the period its own statement prints, per account and per card; nothing for cash or Cibus; the current month is not complete; no month is closed.

## 5. Reconstruction tooling (12.5) — applied to `v1-real` on 2026-12-09

Part of the temporary `scripts/legacy-migration/` (no framework, no interface, removed after the cutover):

- `reconstruct.ts` — the reconstruction itself, in dependency order, through the application's services (validation, triggers, audit origin `restore`; statement imports keep origin `import`). Three narrow direct writes only, all audited: the legacy import key and the legacy import rules (columns meant for the restore), and the withdrawal of the coverage the card import would claim.
- `dry-run.ts` — runs it twice in an in-memory PGlite holding the real V1 schema, reads the result back and verifies it; no Neon database is opened; each run writes a new folder and never touches an earlier one.
- `report.ts`, `register.ts` — the private report and the decision register.
- `annual.ts`, `consolidated.ts`, `simulate.ts` — the annual statements through the standard V1 import (§4b), the consolidated verification, the in-memory simulation.
- `pipeline.ts` — the approved sequence as one function: the simulation and the real application are the same code.
- `apply-real.ts` — the guarded application: exact endpoint, named recovery checkpoint, empty destination, no email / scheduled-job / AI credential in the environment, the approved result recomputed in memory first (every check must pass), then the writes, then the read-back compared with the reference. A failure is never retried (§7).
- `persisted.ts`, `verify-real.ts` — what the database holds, read back from the persisted rows only, and the read-only verification of Phase 12.6.
- `dev-real.mjs` — the application started locally on the real-data branch for the user's acceptance: loopback only, email / job / AI credentials blanked. It is started on the host name `localhost` (never an IP literal: see REAL-001 in PROGRESS) and checks itself once up — sign-in page renders, a page without a session redirects to it, no non-loopback address of the machine accepts the port — stopping the server if a check fails (`dev-real-options.mjs`, `tests/unit/dev-real.test.ts`).

**Fixed reference date.** Every rule that depends on a date (expected or confirmed settlements, the month the envelopes start, statement requirements) uses the migration reference date of the private configuration — the date of the dry run under review — never the system clock. Proved by re-running the reconstruction with the process clock shifted by 45 and by 400 days: the result digest is the preserved dry run's (`dry-run.ts --verify`, which writes nothing).

Idempotency and duplicate prevention: the destination must be empty for the owner; receipts carry their legacy id as client key; each legacy transaction maps to exactly one V1 operation (checked); a statement line can be matched once. The apply step (not written yet) will run the same code on `v1-real` behind the existing guards and must reproduce the approved result digest.

## 6. Verification (12.6) — done on the persisted data, 2026-12-09

**After the application (read-only on `v1-real`, 24 checks):** the legacy tables in the branch still equal the manifest; the four imported files are the preserved originals (the SHA-256 the import recorded); the persisted state — every V1 table, every total, without identifiers — equals the approved result recomputed in memory; receipts, lines, products, barcodes and price observations equal the source; the outstanding returns and the remaining instalment payments are the figures the user expects; budgets exist for the legacy month only; income and expenses of the last two months are recalculated by the V1 engine on the persisted rows; bank movements = confirmed ledger + pending lines, month by month, to the agora; every issuer debit is one confirmed card settlement; the loans' outstanding is the lender's declaration; balances are declared for the bank account only; one owner; no duplicate line, settlement or operation; no email, report, closing, job, synthetic data; audit origins `restore` and `import`. Importing the four files again, on a disposable copy of the branch, creates nothing.

The checks of the sequence itself (run in memory before the writes, then on the real database during the application):

**Reconstruction (30 checks)** — as before: source integrity; owner isolation; every legacy transaction has exactly one destination; amounts, dates, methods, categories, receipts, lines, products identical outside the identified accounting corrections; instalment purchases recognised once, schedules built from statement evidence, nothing confirmed by the reconstruction; loans, income, obligations, envelopes, balances, coverage; the figures the user expects verified independently.

**Annual statements and reconciliation (31 checks):**

- **Sources:** decrypted copies equal the originals; every card line is of the declared card; the bank statement names the same account; both sheets of the card workbook are read; no dated line is dropped; printed periods hold every line.
- **Duplicate prevention:** every line of the confirmed statements present in the annual exports is recognised and not applied again; an operation is reconciled with one line per statement (an instalment purchase: one line per instalment); identical lines of the same day keep one operation each; no legacy transaction is created a second time; importing the four files again creates nothing.
- **Card settlements:** every debit of the issuer is one confirmed bill on its date for its amount, never an expense; every card operation is on the bill of the charge date its statement states; immediate debits are explained to the agora by that day's statement lines (recorded operations and pending lines); nothing is expected on a date the bank statement already covers.
- **Bank cash flows, month by month:** statement lines = recorded movements + pending lines, to the agora; the confirmed movements of the V1 ledger on the account are exactly the recorded statement lines.
- **Accounting:** the V1 engine reads the whole period; its monthly gross expenses and income equal a direct read; income holds only the credits of the confirmed natures; a repayment exists only for a line the bank names principal or interest; the loans' outstanding stays the lender's declaration; no past instalment is shown as due; the instalment debt is what is not debited yet.
- **Balances, coverage, state:** the end-of-day balance chain is proved for every day with movements and agrees with the balances already declared; coverage is the printed period of each statement only; no month closed, no report, no email recipient, no recurring rule; audit origins `restore` and `import`.
- **Determinism:** two independent runs give the same result; the result does not depend on the execution date.

The reports with figures, the decision register and the ledgers of every simulation are in the protected folder only.

## 7. Rollback and restart

- **Sources are immutable**: the encrypted dump, the encrypted statements, the Neon backup branch and production are only ever read.
- **Recovery checkpoint (taken before Phase 12.5):** a Neon branch `v1-real-checkpoint-12-5`, without endpoint, holding `v1-real` exactly as it was before the first write (legacy data identical to the manifest, empty V1 schema, complete journal). The procedure was rehearsed on `v1-real` itself before any financial write: a marker was written, the branch was restored from the checkpoint, the marker was gone and the copy checks passed. Since that rehearsal `v1-real` is a child of the checkpoint. The state `v1-real` had before the rehearsal is preserved by Neon as the branch `v1-real-rollback-rehearsal`, which is the **parent** of the checkpoint (chain: backup → rehearsal → checkpoint → `v1-real`): it has no endpoint and cannot be deleted while the checkpoint exists (D-042).
- **Undo the reconstruction (any time):** restore `v1-real` from the checkpoint (Neon « restore branch » with the checkpoint as source; the branch and endpoint ids, and the credential, are kept). When `v1-real` has child branches, Neon asks for a name under which the current state is preserved — give one, the failed or abandoned state then stays available for diagnosis. Then run `check-copy.mjs v1-real <endpoint> --migrated` (legacy data = manifest, V1 schema empty), and only then `apply-real.ts` again.
- **A failed application is never simply run again**: `apply-real.ts` refuses a destination whose V1 schema is not empty; restore first.
- **Repeat a rehearsal**: `rehearse-r1.mjs` and `simulate.ts` at any time (local, in memory).
- Production, `main`, `preprod`, `e2e` and `test` are never targets: the scripts refuse their endpoints whatever the credential file says.

## 8. Open before the cutover

See CUTOVER.md: build-time migrations, maintenance mode, credential rotation, the cutover dump format, DEC-25, removal of the temporary tooling.
