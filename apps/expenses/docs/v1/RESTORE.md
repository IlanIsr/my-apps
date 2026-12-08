# Expenses V1: historical data reintegration (Phase 12)

This repository is **public**. This file holds procedures, safeguards and pass / fail results only — never a profile of the real dataset (no counts by month, merchant, category or method, no amounts, no owner id). Detailed inventories and reconciliation reports with real figures live in the protected folder `~/expenses-backups/` (D-008), outside Git.

Status: **12.1 inventory done (2026-12-08, read-only). Nothing restored, nothing written to any database. Waiting for the user's approval of the plan below before any sensitive write.**

## 1. Sources and their verification (12.1)

| Source | Verification (2026-12-08) | Result |
|---|---|---|
| Encrypted dump of production, 2026-12-01 (`~/expenses-backups/`, AES-256-CBC, PBKDF2, key file outside the folder) | Decrypted in memory only; JSON parsed; every production table present; one owner; row counts and per-table content digests compared with production read-only | Pass: identical to production as of 2026-12-08 for every data table |
| Production (Neon `main`) | Read-only aggregate queries (counts, last creation dates, content digests): no row, amount or name read | Unchanged since the dump: no row created, deleted or modified |
| Neon branch `backup-2026-12-01` | Metadata only (ready, child of `main`, no compute endpoint) | Not read yet: reading it needs a compute endpoint (rehearsal R2) |
| Original statement files kept by the user (one card statement, one bank statement) | Structure only (headers, row counts, date range, categorical columns) | Candidate evidence for debit dates, the card's identity, instalments and bank credits — use and safekeeping are the user's decision |

Known properties of the 2026-12-01 dump, handled by the procedure:

- No manifest was written with it; one is created before the rehearsal (counts and digests, no content).
- `date` columns were serialized as instants (local midnight in Asia/Jerusalem): they are decoded in that time zone — verified equal to production's `date::text` for every row.
- The plaintext is read as bytes and decoded once (a chunked string read corrupts a multi-byte character at a chunk boundary); every read is checked against the manifest digests.
- A dump is never the definitive dataset by itself: its digests are compared with production before each use, and a fresh encrypted dump is taken under maintenance mode at the cutover (PLAN, Phase 13).

## 2. Restoration rehearsal (12.2) — proposed, not run

- **R1, encrypted dump, local only.** Decrypt in memory → check the SHA-256 → in-memory PGlite → legacy migrations `0000`–`0011` → insert every table in dependency order → verify row counts, foreign keys, per-table content digests (equal to production's) and aggregates by month, method and category (compared, never printed) → run twice, identical. No network, no production connection, no file written.
- **R2, Neon backup branch.** A temporary child branch of `backup-2026-12-01` with a compute endpoint; the same digest queries; compare; delete the child. The backup branch itself is never written.

## 3. Destination (12.3) — proposed, not created

- A new Neon branch (working name `v1-real`), child of `backup-2026-12-01`: the legacy `public` tables exactly as in production. The approved V1 migrations `0012`–`0031` are applied by a guarded command (not by a Vercel build), which is the exact path of the future cutover; the reintegration then writes the `fin` schema.
- `preprod` keeps the accepted synthetic dataset, its November closing (versions 1–3) and the nine archived PDFs (digest in D-034): it is never a target. Neither are `main`, `e2e` and `test`.
- Guards: a dedicated CLI target with its endpoint id; refusal on any other endpoint; refusal when `fin` already holds data for the destination owner; refusal when the source digests differ from the manifest; no mailer given to the tool; no email recipient in the new database; the cron only exists in production.
- Owner mapping is explicit (`--source-owner`, `--owner`): production and Preview use different Clerk instances, so the same person has two ids. A dump with more than one owner is refused.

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

## 5. Reintegration tool (12.5) — proposed

An internal CLI command (`restore plan | apply | verify`), no user interface: a pure function (legacy dataset + the user's decisions file → ordered operations) developed test-first on synthetic fixtures; writes through the domain services with audit origin `restore`; dry run by default, `--apply` bound to the plan's hash; one transaction; stable identifiers (legacy UUIDs kept where an entity maps one to one, otherwise derived from the source id); re-runnable without duplicates; provenance in the audit log and in an encrypted ledger outside the repository; integer agorot throughout.

## 6. Verification (12.6) — proposed

A reconciliation matrix (source vs destination): counts by entity, monthly counts, gross and net expenses, category / merchant / method totals, receipt links, products and price observations, external receipts excluded, outstanding returns, unmapped and ambiguous records, intentional differences of the V1 model. The version with figures stays in the protected folder; the repository records pass / fail and digests.

## 7. Rollback

The sources are immutable (encrypted dump and Neon backup branch). Undoing the reintegration is deleting the destination branch and recreating it from `backup-2026-12-01`; the tool is deterministic, so a re-run gives the same result. A child branch is taken as a checkpoint before each write step. Production, `main` and `preprod` are never targets.

## 8. Open before the cutover (not Phase 12.1)

- Maintenance mode and the decoupling of production migrations from the build (PLAN, Phase 13 prerequisites) are not implemented yet: today any deployment's build runs `drizzle-kit migrate` on its own database.
- DEC-25: the existing photo reading and its V1 integration must be verified before the cutover; `AI_PHOTO_ENABLED` is not enabled on the Preview without the user's approval.
- Rotate the production database password at the cutover (a production change, with its own approval).
