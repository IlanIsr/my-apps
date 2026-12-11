# Expenses V1 — redesign and production implementation plan

## Context

`apps/expenses` today is a ~12k-LOC tracker for expenses and grocery receipts. Its main pieces:
- **Transactions**: one `category_id` each, plus methods, cash rounding, `to_repay`, goals and a derived savings goal.
- **Grocery data**: receipts, products, the shopping list, duplicate detection and merging.
- **Capture and import**: CSV/XLSX import, a barcode scanner, and photo reading through the AI Gateway.
- **Platform**: i18n in fr/en/he, Neon `expenses` (`long-cherry-36568461`) through `neon-http`, Clerk, no tests.

The approved Claude Design artifact "Expenses" (https://claude.ai/artifact/Qw7ivxJZgLFNGjxWV6mCsp) defines:
- a full personal-finance V1: 213 requirements (DEC/DLV/ST/FD/TX/CM/FW/SET/OTH/P7/EXC), 72 screens and limitations P1–P30;
- tokens and 28 components;
- a prototype in `project/prototype/*.js`.

The user's specification (pasted 2026-12-01, §0–§50) is the top source of truth. This plan covers building all of V1 on preprod, restoring existing data, and doing **one** final production cutover, which needs explicit approval.

This is a long project spread over many sessions. Its continuation point is `apps/expenses/docs/v1/PROGRESS.md`.

**This work overrides the "push to prod by default" memory.** Nothing related to Expenses V1 reaches `main` or prod before Phase 13 approval. Update that memory note once implementation starts.

## Decisions already made

### By the user (2026-12-01)

- **Prototype source.** The Artifact tool refuses any path containing "prototype". Read `project/prototype/*` through Claude in Chrome in Phase 0. From it, extract the 6 default KPIs, the 12 dimensions and 5 metrics of custom analysis, the content of the 6 report pages, projection scenario defaults and units, the third price reference, and the labels of the closing steps.
- **Overspent envelopes.** Each envelope has a *deficit policy*, separate from its surplus policy (`savings` default / `carry_over` / `reset`):
  - `carry_deficit`;
  - `deduct_from_savings`;
  - `record_only` (DEFAULT).

  Constraints:
  - Overspending always stays visible in statistics and reports.
  - The policy only moves virtual allocations: no expense, no bank transfer.
  - If allocated savings can't cover a deficit, closing requires an explicit resolution; savings never go negative.
  - Policies are versioned by effective month.
  - Closing shows the impact preview, stays idempotent, and propagates to later months.
- **PDF engine.** `puppeteer-core` + `@sparticuz/chromium`, or `-min` if the bundle is too big, with pinned versions, in a Node (not Edge) route.
  - Input: the immutable snapshot rendered as HTML/CSS with bundled IBM Plex fonts.
  - Readiness: wait for fonts and charts before printing.
  - Layout: A4 print CSS, page breaks, repeated table headers, page numbers.
  - Safety: Chromium is blocked from all external requests through request interception, and the browser is closed in `finally`.
  - Output: generated once per version and stored privately.
  - Validation happens on a Vercel preprod deployment.

### Refunds (approved by the user, 2026-12-01)

Record this as an approved decision in `DECISIONS.md`.
- A refund is recognised in the month it is **received**. It reduces that month's net expenses and budget consumption.
- The original purchase is kept, and the refund is linked to it.
- The refund inherits the original category allocations. A partial refund is allocated per item, or proportionally with manual adjustment.
- Full, partial and multiple refunds are all supported.
- A refund is never income.
- A pending refund doesn't reduce confirmed net expenses.
- Negative net expenses for a month, or for a category's budget, are valid.
- A refund never generates extra envelope funding or savings allocations.
- **Closings:**
  - A refund doesn't invalidate the closing of the purchase's month.
  - A refund dated in an already-closed month invalidates *that* month when appropriate.
  - Correcting an erroneous historical transaction is a retroactive correction, so it invalidates the affected closing.

### Data protection (approved; the last amendment was cut off and is completed here in its evident sense)

- Backups, the extracted production dataset and `restore-decisions.json` live **outside the repo**, in `~/expenses-backups/`:
  - the directory is `chmod 700`;
  - dumps are encrypted at rest with `age` or `openssl` (key kept outside the folder);
  - nothing in that folder is ever `git add`-ed.
- Personal financial figures never appear in `PROGRESS.md`, `DECISIONS.md`, `TRACEABILITY.md`, commit messages, ordinary logs or test fixtures. Validation reports in the repo carry only counts, pass/fail and hashes; reports with real amounts stay in the protected folder.
- Test fixtures are synthetic.

### Conflicts between design documents, resolved per spec §1.3

Record each one in `DECISIONS.md`.

| Conflict | Resolution |
|---|---|
| Mobile breakpoint | 720 px (DLV-04 says 760) |
| Discount/rounding residuals | Largest remainder (spec §10.3, DEC-23), not CM-18's "main category" |
| Receipt type change | Nothing is ever preselected (spec §17.6, DEC-21), against architecture §9's "kept by default" |
| Receipts location | Under Commerce › Magasins › Tickets |
| Privacy level names | visible / standard / strict |
| Sorting and grouping | Spec §24 wins: sort by date/amount/category; group by day/week/month/category/merchant/none |
| Import | Spec §20.2: 12 steps |
| Closing | Spec §34.1: 18 steps (the design's 16, plus report and email) |
| Regression journey count | 76 are present, not the 81 handoff.md claims; journeys are behaviour references only |

## Architecture

Everything lives in `apps/expenses`. Only this app uses it, so per CLAUDE.md it gets no new package. The exception: new HeroUI wrappers go into `packages/ui`.

```
apps/expenses/
  domain/      pure TS, no I/O, client-safe where marked; every financial rule; TDD
    money.ts dates.ts (Asia/Jerusalem, date-only "YYYY-MM-DD", month math, recurrence clamping)
    allocation.ts (largest remainder, stable tie-break)  accounting/ (operation kinds → impact vector)
    installments.ts loans.ts balances.ts (declared/estimated/projected + freshness)
    budgets.ts (versions by effective month, pace: linear/scheduled/irregular/none)
    envelopes.ts (surplus + deficit policies, idempotent closing calc, downstream propagation)
    savings.ts recurrence.ts prices.ts (normalisation, freshness, promo eligibility, weighted avg)
    shopping/optimizer.ts  imports/ (parse, classify, fingerprint+occurrence, match, rollback plan)
    rules.ts (precedence)  kpi/ (versioned definitions + calculators)  projection/ (engine)
    quality.ts closing.ts (steps, states, revision) report-model.ts
  server/      "server-only" services, one per domain; take ctx {ownerId, origin, reason, now}
    db access, transactions, audit writes, ownership checks; the only mutation path
    (server actions, route handlers, CLI, jobs all call these)
  db/          schema split by domain (schema/*.ts), client.ts: neon-http for reads + neon-serverless Pool
               (WebSocket) for interactive transactions (closing, import, rollback, merges)
  app/         routes + views (presentation only); actions.ts thin wrappers → server/*
  scripts/expenses.ts   CLI (tsx), same services
  docs/v1/     PLAN, PROGRESS, DECISIONS, ACCOUNTING, KPI (versioned), TRACEABILITY (213 rows + evidence),
               CLI, RESTORE, CUTOVER
  tests/       unit (vitest), integration-fast (vitest + PGlite), integration-db (vitest against a real
               Neon `test` branch, production driver), e2e (Playwright)
```

### Reuse rather than rewrite

- `normalizeName`, `merchantKey`, `parseCsv`, `findHeaderRow`, `guessColumn`, `COLUMN_HINTS`, `parseStatementDate` / `parseStatementAmount` and `isCardBill` from `lib/expense-logic.ts`.
- `payable` (cash rounding), `lineTotal`, `attachDeposits`, `combineLines`, `parseReceiptText`, `nameSimilarity` / `duplicateSuggestions` and `planShopping`'s quote logic from `lib/grocery-logic.ts`.
- `lib/receipt-reader.ts` stays as is, with its AI Gateway call, guard rails and the `ai_calls` table.
- `BarcodeScanner.tsx`.
- The `run()` / `{ok, data|error}` pattern from `app/actions.ts`.
- The i18n architecture: component-owned `XxxTexts`, `satisfies Messages`.
- `@repo/ui` controls, `AppHeader`, `SimpleModal`, `Combo`.

These move into `domain/` / `server/` with tests written first, then the old `lib/` files go away.

### Data model principles (spec §6)

- **Owner isolation.** `owner_id` is on every table. Parents carry `UNIQUE(owner_id, id)`, and children use composite FKs `(owner_id, parent_id)`, so cross-owner links are impossible in the database itself.
  - Transaction ↔ store ↔ merchant consistency uses the FK `(owner_id, store_id, merchant_id) → stores(owner_id, id, merchant_id)`.
  - Card ↔ account consistency works the same way.
- **Money.** Integer agorot in `bigint` columns, mapped to TS `number` with a safe-integer guard. Quantities are in milli-units; rates are in basis points ×100, i.e. 1e-4 %.
- **Category truth.** `transaction_allocations` is the single source of category truth; an unsplit transaction has exactly one row. `transactions.category_id` is removed after the restore.
- **Transactions table.** Main columns:
  - `kind`, the accounting nature (income, expense, refund, reimbursement, transfer, loan_disbursement, loan_repayment, debt_*, receivable_*, installment_purchase, adjustment);
  - `funding` (`personal` | `third_party`);
  - date, amount, merchant/store, account/card, method;
  - `receipt_id` + `receipt_kind`, with a `CHECK (receipt_kind IN ('personal','third_party'))` and a composite FK to `receipts(id, kind)`.

  The composite FK on `receipt_kind` **structurally** prevents an external receipt from ever linking to a transaction.
- **The external and draft receipt invariants are enforced in both the database and the domain services.**
  - Changing a receipt's `kind` to external with a transaction still linked fails at the composite FK (`ON UPDATE RESTRICT`).
  - A draft receipt can't carry a linked transaction: a deferred constraint trigger rejects it.
  - Price observations come only from `status = 'final'`.
  - The services refuse the same cases with typed errors before reaching the database.
  - Integration tests on the real Neon test database deliberately attempt each invalid relationship and assert the rejection.
- **Settlements and relationships.**
  - `transaction_settlements`: expected or confirmed, date nullable (unknown stays unknown), amount, statement line.
  - `transaction_links`: refund_of, reimbursement_of, transfer_pair, installment_of, repayment_of, card_bill_of.
- **Commitments.** `commitments` (loan / debt / receivable / installment), `commitment_rates`, `commitment_snapshots`, and `repayments` (principal + interest + fees = total, enforced by CHECK).
- **Accounts and cards.** `accounts` (with `balance_snapshots`, keeping history and correction reason) and `cards` (last4 only, debit type, debit day).
- **Versioned configuration by effective month.** `budget_versions` and `envelope_versions` (allocation, surplus policy, deficit policy).
- **Envelope closing allocations.**
  - `envelope_closing_allocations` keeps one row per closing **revision**, with `UNIQUE(owner, month, envelope, revision)`. Rows are never deleted.
  - An `effective` flag, made unique per `(owner, month, envelope)` with a partial unique index, marks the single row that later calculations and the savings ledger read.
  - Revalidation flips which row is effective inside one transaction and writes an audit entry.
  - Each report snapshot embeds the allocations of its own revision, so historical reports stay as they were validated.
- **Commerce.** `merchants` + `merchant_aliases`, `stores` (`merchant_id`), `products` + `product_barcodes`, `equivalence_groups`, and `receipts` with `kind` and `status` (draft/final). A CHECK requires a store unless the receipt is a draft.
  - `receipt_items` are the canonical price observations, read through a `price_observations` view over final receipts of every kind.
  - Personal statistics read only through a `personal_receipt_items` view (kind ≠ external).
- **Imports.**
  - `import_batches`;
  - `statement_lines` (raw jsonb + normalised fields + fingerprint + occurrence index, `UNIQUE(owner, source, fingerprint, occurrence)`);
  - `line_matches`, `rejected_matches`, `coverage_periods`;
  - `import_effects` (what each import created or enriched, used for rollback).
- **Recurrence.** `recurring_rules` + `recurring_rule_versions` + `expected_occurrences`, with `UNIQUE(rule, due_date)` for idempotent generation.
- **Learning.** `rules` (category/alias/product default, specificity, enabled) and `rule_decisions` (rejections).
- **Closing and reporting.**
  - `month_closings` (month, revision, state, snapshot jsonb, acknowledgements; `UNIQUE(owner, month, revision)`);
  - `report_versions` (closing revision, locale, snapshot hash, `pdf bytea`, status, `UNIQUE(closing, revision, locale)`). PDFs live in Postgres: they are small, private, served by an authenticated route, and need no new infrastructure.
- **Email.**
  - `email_recipients` (only the token hash is stored, with expiry and verified_at);
  - `email_deliveries` (kind, idempotency key UNIQUE, status, attempts, provider id).
- **Jobs.** A `jobs` outbox (report generation, delivery) processed by `after()` from `next/server`, plus a Vercel cron sweep route protected by `CRON_SECRET` and added to `createClerkProxy` public paths.
- **Audit.** `audit_log`: entity, id, action, before/after jsonb, origin (`user` | `import` | `reconciliation` | `script` | `claude_cli` | `closing`), reason, affected months.
- **Preferences.**
  - `user_prefs` (validated jsonb: theme, locale, privacy level, dashboard, collapsed sections, shortcuts, freshness thresholds, projection assumptions, shopping prefs, defaults);
  - `saved_views` (versioned config);
  - `favorites`.

**New environment variables** go into `turbo.json` `globalEnv`: `RESEND_API_KEY`, `EXPENSES_MAIL_FROM`, `CRON_SECRET`, `AI_GATEWAY_API_KEY`.

### Key engines (pure, test-first)

- **Impact vector.** `impactOf(transaction, links, settlements)` returns a vector with income, grossExpense, refund, netExpense, consumption, budget[category], envelope, externalCashFlow[date], accountFlow[account], debtDelta and receivableDelta.
  - Every KPI, report, export and CLI output aggregates these vectors through `domain/kpi`; nothing else computes money.
  - The spec §8.2 table becomes table-driven tests.
- **Projection engine.** Input: `(state, assumptions) → result`, with no database access. Order of preference: known amounts → contractual → user-expected → history (when coverage allows) → budget. Deduplicates against occurrences, settlements and installments, and reports missing assumptions.
- **Shopping optimizer.** Exact search for small baskets (stores ≤ ~12, items ≤ ~60 with pruning), with deterministic tie-break. Tests compare it against brute force.
- **Closing.** Steps → state machine. Each revision is computed fresh and replaces the previous effective allocations. Steps run in one interactive transaction under an advisory lock per `(owner, month)`.

### UI (spec §24–§30, the design system)

- **Tokens.** `tokens.css` goes into `app/globals.css`, replacing the "till receipt" palette.
  - HeroUI variables are mapped onto the tokens.
  - Themes use `data-theme` (light / dark / system), set by the inline boot script.
  - Fonts: IBM Plex Sans, IBM Plex Sans Hebrew and IBM Plex Mono through `next/font/google`.
  - Icons: `lucide-react`.
  - Charts: hand-built SVG components, each with a table alternative.
- **Primitives.** `app/components/ex/` holds the 28 design components: Amount, KpiWidget, Collapsible, SidePanel, DataTable, ProgressBar, StatusBadge, Chart, PeriodSelector, FilterBar, ConfirmDialog with impact rows, QuickAddSheet, and the rest.
  - New HeroUI pieces get their own files in `packages/ui`: drawer, popover, tooltip, tabs, date-field.
- **Shell.** `AppHeader` with 3 main tabs plus slots for Add / À vérifier / privacy eye / gear. Below 720 px, a bottom tab bar is added in the app. Sub-tabs are pills.
- **Privacy.** The level lives in a cookie and is mirrored in prefs, so the server renders masked output from the first byte. `<Amount>` and the chart, percent and progress primitives are privacy-aware. There is no DOM text replacement.
- **Routes** (URL state in searchParams; server-side pagination and aggregation):
  - `/` → Statistics with 7 sub-tabs;
  - `/transactions` (register, planned, imports);
  - `/commerce/{stores,products,shopping}`;
  - `/workflows/*` (import, reconcile, review, closing, revalidation, accounts, commitments, reports, audit, learning);
  - `/settings/*` (9 groups).
- **i18n.** FR, EN and HE are complete, with long explanatory sentences and server-side `getDictionary` for reports and emails. This resolves P24.

## Phases (spec §46). Each closes with: tests green, `pnpm lint`, `check-types`, `build`, PROGRESS.md and TRACEABILITY.md updated, commit on `expenses-v1`, preprod preview checked.

**Phase 0: audit and safety.**
- Read the prototype through Chrome. Record the missing defaults in `DECISIONS.md` and the per-screen requirements in `TRACEABILITY.md`.
- Git: fast-forward `preprod` to `main` (4 commits behind), then create branch `expenses-v1`. Its Vercel Preview deployments use the Neon `preprod` branch.
- **Back up production.**
  - Create a Neon branch `backup-2026-12-01` from `main` (not destructive).
  - Make a JSON dump to `~/expenses-backups/`, outside git, with read-only queries.
- Add Vitest, fast-check, PGlite and Playwright; add a `test` task in turbo.json; write `docs/v1/*`.
- **Checkpoint with the user:** extracted defaults, plan of record.

**Phase 1: financial foundations.**
- TDD for money, dates, allocation, accounting impacts, settlements, installments (P14) and loan decomposition.
- Schema v2 migrations are additive. Legacy tables are renamed to `legacy_*` only in the restore migration.
- Services skeleton, ownership guards, audit, a Pool-based transaction helper.
- Integration tests on PGlite for isolation and constraints.

**Phase 2: references.** Category hierarchy (2 levels, income/expense), merchants and aliases, stores, accounts, cards, preferences, effective-month configuration. Settings shell with search and change-kind tags.

**Phase 3: transactions.**
- Register with filters, sort, grouping, server-side subtotals, saved views, bulk with preview.
- Quick add for every operation type, including litres, splits, instalments and cash rounding.
- Detail panel, allocation editor, refunds and reimbursements, favourites.
- **User checkpoint:** daily flow and the refund rule.

**Phase 4: commitments and recurrence.** Balances (three indicators plus freshness), loans with rate history, repayments, debts, receivables, the instalment schedule, recurring rules, versions and occurrences (confirm / match / ignore, idempotent generation).

**Phase 5: budgeting.** Budget versions and pace types, envelopes with both policies, cash-to-bank returns (the old `to_repay` flow), goals including the derived cash savings goal, general savings in three kinds.

**Phase 6: commerce.**
- Merchant/store hierarchy, products and barcodes, equivalence groups.
- Receipts in 3 kinds plus drafts, atomic save, type conversion dialog, match to an existing transaction.
- Price observations and metrics, promotions.
- Camera scanner and photo reading (reused), real duplicate detector with rejections.
- Shopping list and optimizer in 3 modes with coverage.

**Phase 7: imports and reconciliation.**
- The 12-step workflow; credit lines are classified, not dropped.
- Encodings: UTF-8 and Windows-1255 through `TextDecoder`. XLSX through `read-excel-file`, with size and row limits.
- Fingerprints and occurrence counts; matching evidence; card-bill aggregation; coverage; rollback with conflicts; deterministic learning with precedence.

**Phase 8: statistics.** KPI engine and `KPI.md` v1, the 7 sub-tabs, all periods (P1), comparisons gated by coverage (≥90 % for year-over-year), custom analysis on real data (P10), saved and pinned analyses, dashboard customisation, drill-down that keeps context.

**Phase 9: projections.** Engine, scenarios and assumptions settings, 3/6/12-month views, missing-assumption surfacing, risk of negative liquidity by month.

**Phase 10: closing, reports, CLI.**
- À vérifier (quality service) and its header count.
- The 18-step closing with states, revisions, revalidation and downstream invalidation.
- Snapshots; Chromium PDF in a route with `runtime = "nodejs"` and `maxDuration = 300`, stored as bytea.
- Jobs outbox and cron.
- Resend delivery: 4 kinds, idempotency keys, recipient verification (hashed, expiring tokens, rate-limited).
- Exports: JSON v1 schema, CSV/XLSX through `write-excel-file`, with formula-injection escaping.
- **CLI.** `pnpm --filter expenses cli <cmd> --owner <id> --env preprod|prod [--json] [--plan file] [--apply]`:
  - `--env` defaults to preprod;
  - prod needs `--env prod --confirm-prod`;
  - `--apply` checks the plan hash against current record revisions.
- CLI section added to CLAUDE.md.
- **External prerequisite (user):** verify `myappshub.dev` as a sending domain in Resend (DNS at Cloudflare) and set `RESEND_API_KEY` / `CRON_SECRET` in Vercel Preview.

**Phase 11: full UI validation.**
- Every screen against the design cards.
- Responsive at 320 / 375 / 390 / 768 / 1024 / 1440 px.
- Themes, privacy audit, RTL, accessibility (keyboard edge through `visualViewport`, P7-03; ARIA in components, P30), live breakpoints (P29).
- Playwright production journeys modelled on the 76 design journeys. Each asserts database state, not only the UI.

**Phase 12: restore and preprod acceptance.**
- `cli restore-legacy --dry-run|--commit` maps legacy tables to v2:
  - `items` → detail lines;
  - `to_repay` → envelope returns;
  - `from_friend` → third-party receipts;
  - budgets → versions effective from the first month with data;
  - `cash_envelope` → envelopes;
  - learned `category_rules` → rules marked "legacy, to confirm";
  - `import_key` kept, with no invented source lines (P20).
- A `restore-decisions.json`, written with the user, answers the ambiguous points: which receipts are external, accounts and cards, salaries, balances. Missing data stays unknown.
- Reset Neon `preprod` from `main` to get real data. **Destructive for preprod, so ask first.** Then run the restore and produce a validation report: counts, totals, receipt totals, orphans, external exclusion, cash rounding, budget history.
- Write `CUTOVER.md` and run a rehearsal.
- **User acceptance.**

**Phase 13: controlled production cutover, only after explicit approval. Rehearse the whole sequence on preprod in Phase 12 first.**

**Prerequisites, added in Phase 10–12.**
- **Maintenance mode.** An env/Edge Config flag `EXPENSES_MAINTENANCE=1` is read:
  - in `proxy.ts`: every route except a static maintenance page returns 503;
  - in `run()` for server actions: mutations are refused;
  - in the CLI: it refuses except under `--maintenance-override` for the cutover itself;
  - in the cron/job routes: no-op.
- **The flag also has to stop the *current* legacy production deployment.** Ship a tiny maintenance-aware patch to the legacy app and promote it to prod before the cutover day.
  - This is the one small prod change before Phase 13. Ask for approval separately.
- **Migrations decoupled from the build.**
  - The `expenses` `build` script stops running `drizzle-kit migrate` when `VERCEL_ENV=production` and `EXPENSES_ALLOW_BUILD_MIGRATE` is unset. Preview builds still migrate preprod.
  - Production migrations run only through `cli db migrate --env prod --confirm-prod` during the cutover.
  - The guard ships to prod together with the maintenance patch, so merging to `main` can never apply the v2 schema by accident.

**Sequence.**
1. Turn maintenance on. Verify that writes are refused via UI, actions, CLI and jobs, and that no mutation is in flight (the `jobs` table is idle, plus a short wait).
2. Create a fresh Neon backup branch, verify its row counts against `main`, then take an encrypted dump to `~/expenses-backups/`.
3. Extract the final legacy dataset.
4. Apply the migrations to prod via the CLI.
5. `restore-legacy --env prod --commit --maintenance-override`.
6. Run validation: totals, relationships, ownership, receipts, the §42.4 invariants. **Stop and roll back on any failure.**
7. Promote the V1 deployment. It is pre-built from `main` with build-migrate disabled and sits unpromoted until now.
8. Smoke tests on production: auth, KPIs, receipts, reports, email configuration.
9. Turn maintenance off.

**Rollback.** Turn maintenance on, restore the Neon `main` branch from the backup branch (Neon restore), promote the previous legacy deployment, turn maintenance off. The application version and database state always move together. A Vercel rollback alone is never treated as sufficient. The procedure is documented in `CUTOVER.md` and rehearsed on preprod.

## Verification

- **Unit and property tests (Vitest + fast-check):** every domain module, the 25 invariants of spec §42.4 as named tests, and the spec §8.2 impact table.
- **Fast integration tests (PGlite with real migrations):** service logic, isolation, merges conserving totals, import idempotence on the happy path.
- **Real-database integration tests (Neon `test` branch, `neon-serverless` + `neon-http` drivers):**
  - Coverage:
    - the real drizzle migrations applied from scratch;
    - transaction atomicity and rollback;
    - concurrent closing (two parallel calls give one revision);
    - concurrent imports;
    - concurrent mutations;
    - unique constraints, composite FKs and the invalid external/draft receipt relationships;
    - isolation and locking (advisory locks);
    - idempotence;
    - import rollback;
    - CLI vs service parity.
  - **Safeguards:**
    - the runner requires `EXPENSES_TEST_DATABASE_URL`, never `DATABASE_URL`;
    - it refuses unless the Neon endpoint is the known `test` branch id and differs from both the `main` and `preprod` endpoints;
    - it resets the branch only after those checks.
- **E2E (Playwright, `next dev` on :3004):** Clerk testing tokens with the dev instance, against a dedicated Neon `e2e` branch reset before each run. Journeys from spec §42.3, with database assertions.
- **Every phase:** `pnpm --filter expenses test`, `pnpm lint`, `pnpm check-types`, `pnpm build`; the preprod preview is checked in the browser (Chrome) in FR/EN/HE, light and dark, mobile and desktop.
- **PDF:** generate on the preprod deployment, then check page count, text extraction (Hebrew, mixed text, negative amounts) and grayscale rendering.
- `TRACEABILITY.md`: each of the 213 rows carries implementation evidence (file and test). Externally unverified items (real devices, screen readers, physical printers) are listed as such.
