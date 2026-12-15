# Expenses V1: progress

The history of the work, phase by phase. **The continuation point is `NOW.md`** (state, limits, open items — rewritten at the end of each work block); add here what was done, and never read this file whole: grep the phase or the decision id. Never put real financial figures here.

- **Branch:** `expenses-v1`. Vercel Preview deploys it against Neon `preprod`; its build applies the migrations to `preprod` (additive: the V1 model lives in the Postgres schema `fin`, the legacy `public` tables are untouched).
- **Production:** untouched until Phase 13 is approved.

## Status by phase

| Phase | Status |
|---|---|
| 0: Audit and preparation | ✅ done (design source received 2026-12-02, D-009 closed) |
| 1: Financial foundations | ✅ approved and closed by the user |
| 2: Settings and references | ✅ approved by the user (2026-12-02) |
| 3: Transactions | ✅ approved by the user (2026-12-02), with D-012 (cash rounding) |
| 4: Accounts, commitments, recurring operations | ✅ approved by the user (2026-12-02), with D-013 clarifications |
| 5: Budgets, envelopes, goals, savings | ✅ approved by the user (2026-12-02), with D-014 decisions and D-015 clarifications |
| 6: Commerce, receipts, products, shopping | ✅ approved by the user (2026-12-02), with the D-017 corrections |
| 7: Statement imports and reconciliation | ✅ approved (2026-12-03), with the D-019 corrections |
| 8: Statistics, dashboard, custom analysis | ✅ approved (2026-12-03), with the D-021 clarifications |
| 9: Financial projections | ✅ approved (2026-12-04), with the D-023 clarifications |
| 10: Closing, reports, delivery, CLI, exports | ✅ accepted: infrastructure checks passed on the Preview (user, 2026-12-07); final corrections D-027 (FIN-001/002/003) done |
| 11: Integration, UI quality, final audit | ✅ approved by the user (2026-12-08, D-034); acceptance baseline `bab4979` |
| 12: Historical data reintegration (preprod) | 🚧 12.1 – 12.6 done (D-041): the approved reconstruction and the statement imports are applied to the real-data branch `v1-real` and verified on the persisted data (63 / 63 during the application, 24 / 24 read-only afterwards) — accepted at the technical level (D-042) — **waits for the user's manual acceptance (12.7) on the local application and the review of the decision register; Phase 12 not formally approved; Phase 13 not started** |
| 13: Production cutover | ⬜ needs its own explicit approval |

## Phase 0: audit and preparation (done)

**Audit**
- Existing app: about 12.2k LOC, 12 tables and 12 migrations, no tests, client-side parsing, every list loaded in full.
- Design handoff: read in full, except `project/prototype/*` (D-009).

**Production backup (2026-12-01)**
- Neon branch `backup-2026-12-01` (`br-snowy-cherry-b95t720x`).
- Encrypted dump in `~/expenses-backups/`; it decrypts correctly and its row counts match `main`.

**Repository and tooling**
- Git branch `expenses-v1` created from `main`.
- Vitest (projects `unit`, `integration-fast`, `integration-db`), fast-check, PGlite and tsx.
- Turbo `test` task.
- Docs: PLAN, DECISIONS, TRACEABILITY (212 requirements), ACCOUNTING.

**Neon `test` branch**
- Branch `br-bitter-pond-b939b4o1`, endpoint `ep-restless-dust-b9xm02l9`. Created schema-only, so no personal data was copied.
- It is used only by `test:db`, and is guarded by `tests/db/target.json` plus `EXPENSES_TEST_DATABASE_URL` in the git-ignored `.env.test.local`.

## Phase 1: financial foundations

**Done (TDD)**

Domain modules:
- `domain/money.ts`: integer agorot, `MoneySum` (BigInt, guarded), `mulDiv`, `cashRound` (identical to the legacy rule on non-negative amounts), strict shekel parsing.
- `domain/dates.ts`: date-only strings, Asia/Jerusalem "today", month maths, clamped monthly recurrence.
- `domain/allocation.ts`: largest remainder, with property tests.
- `domain/accounting.ts`: the posting model.
  - Actual totals count confirmed postings only.
  - Postings carry their commitment id; transfer legs are dated by their own settlements.
  - Instalments follow P14, including incomplete schedules and refunds that cancel instalments.
  - Card bills: `linkedNet` is derived from linked operations; the unreconciled residual is posted by the bill; debit dates are checked.
  - Documented in `ACCOUNTING.md`.

Schema `fin` (migration `0012_fin_schema`):
- Tables: categories, accounts, cards, merchants and aliases, stores, commitments, transactions, allocations, settlements, links, audit log.
- Every table has a composite FK on `owner_id`; CHECKs handle NULLs explicitly; money columns are kept to the safe-integer range; business dates are DATE columns.
- The FKs also enforce store↔merchant, card↔account and commitment↔kind consistency, and that a card bill is a `card_settlement`.

Triggers (migration `0013_fin_triggers`):
- `updated_at` on every update. The transaction revision is bumped by any change to its allocations, settlements or links.
- Category tree: two levels at most, same kind as the parent, no cycles. Merges: no chains, no self-merge.
- Deferred aggregate checks, taken under `NO KEY UPDATE` locks: allocations total, settlements total (per leg for transfers), card-bill dates, refund/reimbursement totals and the commitment match.
- Delete guards: a card-reconciled transaction, a purchase that has refunds, or a commitment still in use cannot be deleted.
- The audit log is append-only.

Services:
- `server/core.ts`: context, `ServiceError` with stable codes, the Postgres-error mapping, `inTransaction`, audit.
- `server/validate.ts`: zod input validation.
- `server/transactions.ts`: create, get, delete (with a stale-revision check), list, and `toOperation`.

**Tests:** 158 green. Unit: money, dates, allocation, accounting. PGlite: migrations, about 37 database invariants, the services and cross-tenant isolation. Real Neon: migrations from scratch, neon-http batch atomicity, concurrent settlements, refunds, category moves, revision bumps, isolation on the production driver.

**Closed (approved by the user):** production fin client (`db/fin-client.ts`, Pool), atomic update service with stale-revision protection, period postings (`postingsForRange`).

## Phase 2 — settings and references (approved 2026-12-02)

**Foundations (first cut, commits 8458481 / e5611d5)**
- Domain: `config-history.ts`, `references.ts`, `format.ts`, `preferences.ts`; schema `0014`, `0015`; owner-scoped, audited services with previews and stale checks; route groups `(legacy)` / `(v1)`, design tokens and component CSS, server-rendered theme / language / direction / privacy.

**Prototype parity (2026-12-02, commit 81a1065)** — audit of the Settings screens against `project/prototype` (desktop, mobile, RTL, themes, privacy, interactions); decisions S-01…S-09 in DECISIONS.md
- O-001…O-006 resolved from the design source (DECISIONS.md); U4/U5 (one projection engine for screen and report, net-flow definition) to be confirmed at the Phase 9 checkpoint.
- Design screen CSS generated from the prototype (`scripts/build-design-css.ts` → `app/(v1)/ex/screens.css`, real breakpoints instead of the prototype frame); real-page overrides in `v1.css` (fixed mobile tab bar, mobile top bar, inline icons, toggle-group selected state, HeroUI switch row).
- Shell: desktop header and the design's mobile top bar; eye toggles at the eye level, its menu switches the level; shortcuts `h` and `g`→`t` (guarded); `is-typing` hides the tab bar.
- Settings frame: nine-group registry, searchable collapsible nav, breadcrumbs + icon + change-kind tag with definition, mobile list-first with back link.
- General: auto-save with toasts, eye level + start-up behaviour, decimals auto/always, entry defaults (type, payment chips, category, account), register defaults, sections mode + reset, shortcuts on/off with the key table, freshness with order rules, « Tout réinitialiser ».
- Categories: list + editor pages; archive cascade; merge dialog with impact table, reason and explicit checkbox; usage counts; the design's 24 icons.
- Merchants: duplicates review (`domain/duplicates.ts`, dismissals remembered — table `dismissed_duplicates`), search, tree, merchant editor (aliases saved in one transaction — `saveMerchant`), store editor (address rule, no fictitious store), merge / move / archive dialogs.
- Accounts: institution, last 4 digits, liquidity; cards with required last 4, debit day 1–28, versioned config with effective month; payment methods (`payment_methods`); default sources.
- Preferences v2 (upgrade from v1), deep merge fix, section reset. Migration `0016_fin_settings`.
- Accessibility: field labels tied to their inputs (`Field` → `TextInput` id + `aria-describedby`).
- **Bug found by the E2E and fixed:** `data-privacy` was missing from the server HTML (a constant imported from a client module into the server layout); it now lives in `domain/preferences.ts`.

**Validation (2026-12-02)**
- Unit + PGlite: 219 tests green (12 files). Real Neon `test` branch: 8 green.
- Playwright (Clerk development test user, email + code `+clerk_test`; Neon `e2e` branch reset each run, synthetic data only): 8 journeys green — 6 desktop (privacy + shortcut + server render, General auto-save / theme / language FR→EN→HE→FR / freshness validation / section memory, global reset, categories create / merge / archive cascade, merchants editor / store rules / unsaved dialog / rename alias / duplicate dismissal / search, accounts / card validation / payment method default / archive guard) and 2 mobile (list-first navigation, Hebrew RTL + eye). Each asserts the stored rows.
- Screenshots compared with the prototype render (desktop light / dark, Hebrew RTL, strict masking, mobile): `tests/e2e/visual.spec.ts`, opt-in with `VISUAL_DIR`.
- `pnpm lint`, `pnpm check-types` (11/11 packages), `next build`: green.
- Vercel preview of 81a1065: Ready; preprod has 17 migrations, 16 `fin` tables, the 12 legacy tables untouched. Production untouched (`main` unchanged).

**Remaining limitations (by design of the phase plan)**
- Dashboard settings page (SET-04) → Phase 8; the other seven settings groups appear with their phases.
- Bulk recategorisation, quick-add test, links from usage counts to the register, shortcuts `n` and `/` → Phase 3.
- Declared balances in Accounts → Phase 4. Receipts / price observations rows in merge previews → Phase 6.
- Category merge preview grows with rules, favourites, recurring rules, budgets, envelopes, goals and views as they land (SET-06 stays 🟡).
- Real-device checks (iOS keyboard, screen readers), contrast audit and 320–1440 px sweep → Phase 11.

## Phase 3 — transactions (approved 2026-12-02)

**Phase 2 follow-ups (D-010, commit d672322):** card debit day 1–31 clamped with its anchor (`domain/cards.ts`), joint account = classification only (isolation test), pure shortcut resolver (`domain/shortcuts.ts`), projection defaults centralised (`domain/projection-settings.ts`, stored in preferences).

**Domain (TDD):** `domain/entry.ts` — the 14 quick-add types → one transaction input (cash rounding, litres, detail lines, split, deferred / immediate debit, refunds inheriting categories, expected reimbursements, loans and debts, instalments with fees, third-party purchases, adjustments), back to the form (edit / duplicate round-trip) and favourites; `domain/register.ts` — visibility, 15 filters, sort, groups, whole-group subtotals by direction, pagination; `domain/views.ts` — relative / fixed ranges.

**Data:** migration `0017_fin_entry` — `transactions.payment_method_id` (composite FK with its account), `recurring`, `cash_rounding` (CHECK: −5…5, cash expenses only), `counterparty`; tables `favorites`, `saved_views` (owner-scoped JSON, unique names).

**Services:** `server/entry.ts` (merchant / commitment / transaction / fees in one transaction), `server/register.ts`, `server/bulk.ts` (preview + stale-checked apply: category, nature, note, delete, recurring), `server/favorites.ts`, `server/views.ts`; `insertTransaction` reusable inside a caller's transaction.

**UI:** global quick add (header « Ajouter », mobile button, `n`; favourites, type menu, tools, advanced fields, « Ce que cette opération change »); `/transactions` register with sub-tabs (Opérations prévues and Imports are honest placeholders until Phases 4 and 7), filters with chips, groups, perspectives, mobile selection mode, bulk dialog, saved views; detail panel (side panel / bottom sheet) with edit, duplicate, refund, favourite, delete; Settings › Favoris de saisie, Vues et analyses enregistrées, Recatégorisation en masse. FR / EN / HE. Compared with the prototype cards (TransactionsDesktop / Mobile, QuickAddDesktop / Sheet, TransactionDetailDesktop, FavoritesSettings) on desktop, mobile, Hebrew RTL, dark and strict masking.

**Bugs found and fixed:** quick add showed (and let the user type into) the previous form while loading, then overwrote it; the register reloaded at mount in development (double effects) and cleared a selection; the bulk dialog now freezes the selection.

**Validation (2026-12-02):** unit + PGlite 287 green; real Neon `test` branch 8 green; Playwright 15 journeys green (8 settings + 7 transactions: shortcut quick add with cash rounding, card / litres / split with validation, instalments + debit-date perspective, register toggles / filter chips / detail refund / edit / delete, bulk with split skipped, favourites + saved views, mobile quick add + bottom sheet), each asserting stored rows; `pnpm lint` and `pnpm check-types` 11/11, `next build` green; Vercel preview Ready; preprod 18 migrations, 18 `fin` tables, 12 legacy tables untouched; production untouched (`main` = 358c262).

**Remaining limitations (by phase plan):** recurring rules and occurrences, loan creation with terms (Phase 4); envelope funding and « À remettre sur le compte » (Phase 5); receipt entry points and links (Phase 6); reconciliation and imports (Phase 7); cross-module navigation banners (Phase 8); closing and revalidation in bulk previews (Phase 10); real-device keyboard checks (Phase 11).

## Phase 4 — accounts, commitments, recurring operations (approved 2026-12-02)

**Phase 3 follow-up (D-012, approved):** cash rounding regression tests (paid amount everywhere, no rounding posting, deterministic residual, nothing paid refused); ACCOUNTING.md.

**Domain (TDD):** `domain/recurrence.ts` (frequencies incl. custom, day of the month kept apart from the start, effective-dated versions, states; property test), `domain/occurrences.ts` (computed occurrences merged with decisions, matching score and reasons, account movement for projections), `domain/balances.ts` (snapshots, freshness, estimate with gaps and reliability, projection, historical balance), `domain/commitments.ts` (rates ×10 000, effective rate with Prime history, preview, outstanding from declarations, reconciliation, repayment check, instalment schedule); quick-add checks: split = amount debited, repayment ≤ outstanding, payment `bank:<account>`.

**Data:** migration `0018_fin_planning` — `balance_snapshots`, `reference_rates`, `commitment_rate_terms`, `commitment_balances`, `recurring_rules`, `recurring_rule_versions`, `recurring_occurrences` (composite owner FKs, decision unique per due date and per transaction, CHECKs), commitment loan columns; revision triggers.

**Services:** `server/balances.ts`, `server/commitments.ts`, `server/recurring.ts` (confirm in one transaction with the entry, match, ignore, reopen, adjust, versions, quick add with recurrence), all owner-scoped, locked and audited.

**UI:** Statistiques › Finances hub; Comptes et cartes and account page (three balances, gaps, declare, correct, history); Prêts, dettes et créances with loan (repayments, statements, terms, Prime, assumptions), debt / receivable and instalment pages and their dialogs; Transactions › Opérations prévues (KPIs, list and calendar, confirm / match side panel, ignore, adjust, restore, count on the tab); Settings › Opérations récurrentes (list, detail, editor with preview) and › Prêts, dettes… (with Prime history); quick add « Prélèvement · compte » and « Récurrence »; transaction detail links to its rule. FR / EN / HE. Screens compared with the prototype (fin-accounts, fin-commit, txn-recurring, set-auto, set-commit) on desktop, mobile, Hebrew RTL, dark and strict masking.

**Bugs found and fixed:** texts with functions and icon components passed from server pages to client components (T-016); a rule without category could not be confirmed (category now required for expense / income rules); E2E specs made independent of their order.

**Validation (2026-12-02):** unit + PGlite 344 green; real Neon `test` branch 9 green (incl. three concurrent confirmations → one transaction); Playwright 20 journeys green (8 settings + 7 transactions + 5 Phase 4: declared balance and correction, loan with Prime / repayment split / reconciliation, debt never over-repaid and confirmed, recurring rule confirmed / matched / ignored / restored with nothing created automatically, mobile bottom sheet), each asserting stored rows; screenshots of every new screen; `pnpm lint` and `pnpm check-types` 11/11, `next build` green.

**Remaining limitations (by phase plan):** statement coverage, imported declarations and reconciliation of instalments / recurring occurrences with statement lines (Phase 7); Statistics › Finances KPIs and widgets (Phase 8); projections engine and scenarios (Phase 9); month-end balances in closing and revalidation (Phase 10); envelopes (Phase 5).

## Phase 5 — budgets, envelopes, goals, savings (approved 2026-12-02)

**Phase 4 follow-ups (D-013 clarifications):** end-of-day declarations (same-day movements shown as an uncertainty, explained in the form); regression tests for credits and transfers in the estimate; an occurrence already entered never projected twice (« à associer »); repayment rules bound to a commitment of their kind.

**Domain (TDD):** `domain/budgets.ts` (versions, parent/child without double counting, linear / scheduled / irregular / none, state), `domain/envelopes.ts` (month state, surplus and deficit policies, savings never negative with resolutions, idempotent closing, drift), `domain/savings.ts` (three indicators, legacy cash savings goal, goal progress).

**Data:** migration `0019_fin_budgeting` — `budgets`, `budget_versions`, `envelopes`, `envelope_versions`, `envelope_categories`, `envelope_closings` (revisions, one effective, consistency CHECK), `savings_allocations`, `goals`, `goal_versions`; `transactions.envelope_id`, `returned_on`.

**Services:** `server/budgets.ts`, `server/envelopes.ts` (closing serialized per owner), `server/savings.ts` (allocations under the same lock, goals); quick add funds a purchase from an envelope (proposed from the category, refunds inherit it).

**UI:** Statistiques › Budgets (concepts, KPIs, budgets table with pace marker, projection and history, envelopes with closing and resolutions, « À remettre sur le compte », goals incl. the derived cash savings goal, general savings in three indicators with allocation history and manual allocation); Settings › Budgets mensuels / Enveloppes / Objectifs et épargne générale with the effective-month picker and impact preview; quick add « Enveloppe » field and « à remettre » effect. FR / EN / HE; screenshots desktop, mobile, Hebrew RTL, dark, strict.

**Bugs found and fixed:** Settings › Budgets did not create the default categories on a first visit; E2E specs made independent of other specs' accounts.

**Validation (2026-12-02):** unit + PGlite 386 green; real Neon `test` branch 10 green (incl. concurrent closings → one revision, concurrent releases never below zero); Playwright 25 journeys green (8 settings + 7 transactions + 5 Phase 4 + 5 Phase 5), each asserting stored rows; lint and check-types 11/11, build green; preview and preprod checked (see the report).

**Remaining limitations (by phase plan):** receipts and products (Phase 6); statement imports (Phase 7); Statistics sub-tabs, KPIs and comparisons (Phase 8); projections engine using budgets (Phase 9); the full monthly closing (budgets revalidation, envelope step inside the 18 steps, reports) (Phase 10).

## Phase 6 — commerce, receipts, products, shopping (approved 2026-12-02)

**Phase 5 follow-ups (D-015):** carry from an unclosed month pending (never guessed), late closing → later month to revalidate, re-closing without duplicate; usable history by coverage (`usableHistoryMonths`, thresholds in the domain); « remis » undone and audited; stale closings flagged in the savings history; probable recurring matches shown as uncertain.

**Domain (TDD):** `domain/receipts.ts` (kinds, drafts, totals, finalisation rules, allocations, transaction of a receipt, observations, legacy deposit / repeated-line helpers), `domain/prices.ts` (freshness, normalised prices, promotion eligibility, three references, metrics), `domain/shopping.ts` (item quotes with packages and equivalents, exact optimiser in three modes, baskets, common-item comparison), `domain/products.ts` (duplicates, aisles).

**Data:** migration `0020_fin_commerce` — `products`, `product_barcodes`, `product_labels`, `equivalence_groups`, `receipts`, `receipt_items`, `shopping_items`; `transactions.receipt_id / receipt_kind` (composite FK to receipts by kind); trigger `fin.assert_receipt`; views `fin.price_observations`, `fin.personal_receipt_items`; preferences `shopping`.

**Services:** `server/receipts.ts` (atomic save / finalise, duplicate submission, possible duplicate transaction, conversion with explicit decisions, deletion), `server/products.ts` (CRUD, barcodes, matching, learnt labels, duplicates, merges, groups), `server/prices.ts`, `server/shopping.ts`, `server/commerce.ts`; store / merchant merges move receipts and labels; quick add and register refuse to edit / delete a receipt's transaction.

**UI:** Commerce › Magasins (merchants with stores and personal figures, merchant page, receipts list), receipt editor (types and effects, store, payment / payer, lines with product matching or creation, barcode scanner, photo reading reviewed line by line, promotions, totals vs printed total with adjustment, allocation preview, duplicate prompt), receipt detail (lines with paid / effective prices, split, transaction link, type change and deletion dialogs), Produits (catalogue, product page with metrics, stores, merchants, evolution and observations by provenance, groups, duplicates with merge preview), Liste de courses (list by aisle / store, three plans with coverage and missing reasons, mode comparison), Settings › Courses et prix. FR / EN / HE.

**Validation (2026-12-02):** unit + PGlite 433 green; real Neon 11 green (incl. three identical receipt submissions at once → one receipt and one transaction; external / draft / kind-change relationships refused by the database); Playwright journeys green (see the report); lint and check-types 11/11; build green.

**Remaining limitations (by phase plan):** statement imports and matching receipts to imported card lines (Phase 7); merchant / product analytics, saved product views, personal quantities, cross-module drill-downs (Phase 8); dedicated loading / error states (Phase 11); restore of the legacy receipts, products, shopping list and friend receipts (→ external) (Phase 12).

## Phase 7 — statement imports and reconciliation (approved 2026-12-03 with the D-019 corrections)

**Phase 6 corrections (D-017):** personal ↔ third-party conversion keeps the transaction (same id, history; refunds / occurrence / envelope resolved explicitly; reconciled payments block); ambiguous learnt labels never chosen; label learning listed, disableable and switchable off.

**Domain (TDD):** `domain/imports/parse.ts` (decoding, CSV, exact amounts and dates, instalments, header and mapping), `plan.ts` (fingerprints and occurrences, classification with explicit rules, evidence-based matching, identical-line pairing, rejections, occurrences, refunds' originals, card bills), `impact.ts` (decisions, creatable kinds, monthly impact), `coverage.ts` (monthly coverage from verified periods).

**Data:** migration `0022_fin_imports` — `import_batches`, `statement_lines` (unique applied identity, one line per settlement), `import_effects`, `import_rejections`, `coverage_periods`, `import_rules`; (the `statements_required` / `statements_from` columns, replaced by `statement_requirements` in 0023 — D-019); trigger `fin.check_statement_line` (source consistency, personal funding only). Migration `0021_fin_labels` (D-017).

**Services:** `server/imports.ts` (draft, preview token, atomic apply under a per-owner lock, card-bill linking, conflict-aware rollback, coverage inputs, rules, rejections); reconciled settlements locked in `updateTransaction`, reconciled transactions not deletable.

**UI:** Transactions › Imports (coverage by required source over 6 months with effective-dated requirements since D-019, history), the 12-step wizard (file, source, period, header row, columns, lines, classification, existing transactions, results, impact, confirmation, summary) with per-line decisions and criteria, the import detail with rollback; the transaction detail shows its statement line; Settings › Règles d'import. FR / EN / HE.

**Bugs found and fixed:** effect revisions recorded before the bill linking (settlement changes touch the purchase's revision) made a clean rollback look conflicted; rolled-back lines kept a link to the transactions the rollback deletes.

**Validation (2026-12-03):** unit + PGlite 471 green; real Neon 12 green (three identical imports at once → one applied, the others refused); Playwright journeys green (see the report); lint and check-types; build; preview and preprod checked.

**Remaining limitations (by phase plan):** resolving « later » lines one by one after an import, a full side-by-side reconciliation panel (Phase 11); coverage combined with closing states and acknowledged limitations (Phase 10); statistics using coverage (Phase 8); legacy `import_key` restore without invented source lines (Phase 12).

## Phase 7 corrections (D-019, done 2026-12-03)

Effective-dated statement requirements (`statement_requirements`, migration 0023 with the existing requirements kept) and day / month coverage states (covered / missing / unknown / not applicable; complete / incomplete / pending / unknown); reconciliation completeness shown apart (« lines to process »); manual reconciliation outside the suggestion criteria; evidence for operations without merchant; possible duplicates on boundary days of partial statements (`duplicate`, `skip`, `file_rank`); « later » lines processed again by the next import (`superseded`), pending again on rollback; XLSX decompression limits measured by streaming inflation. Tests: unit (coverage, identity, manual rule, ZIP), PGlite (requirements, rollback × coverage × completeness, deferred lines, duplicates, manual match, bill residual, XLSX), real Neon, Playwright (requirement journey).

## Phase 8 — statistics, dashboard and custom analysis (approved 2026-12-03 with the D-021 clarifications)

**Domain (TDD):** `domain/stats/periods.ts` (9 periods, day-for-day comparisons), `quality.ts` (comparison quality, figure state, tracking), `facts.ts` (facts reconciled with postings, both perspectives, `figures()`), `analysis.ts` (12 dimensions, 5 measures, 4 visuals, breakdowns, daily series), `kpis.ts` (13 KPIs), `dashboard.ts` (layout), `drill.ts` (register links), `products.ts` (paid prices, personal inflation), `query.ts`; `imports/coverage.ts` gains `rangeCoverage`.

**Data:** migration `0024_fin_analyses` (saved views scope `analysis`); preferences `dashboard` and `statistics` sections.

**Services:** `server/stats.ts` (frame, overview with KPIs / alerts / widgets, Expenses, Trends, Finances, products, analysis, labels) on `rangeLedger` (now shared with `postingsForRange`); `server/analyses.ts` (saved analyses, atomic pin + layout); preference writes serialised per owner.

**UI:** Statistics sub-tabs and period bar (URL + remembered); Vue d'ensemble (alerts, KPI row, 11 widgets + pinned analyses, customise mode, reset); Dépenses (summary, 9 breakdowns, heatmap, 6-month evolution, refunds); Finances (ST-FI-08 tiles, accounts declared / estimated / projected, commitments, allocated savings); Tendances (12 months with coverage, comparable deltas, habits, prices and personal inflation); Projections (Phase 9 notice); Analyse (saved list, editor, chart / table, save dialog). The register accepts drill-down filters. FR / EN / HE.

**Validation (2026-12-03):** see the Phase 8 report (unit + PGlite incl. cross-module consistency, real Neon incl. concurrent pins, Playwright journeys, lint, check-types, build, preview).

**Remaining limitations (by phase plan):** projections (Phase 9); closing states and the « À vérifier » / closing widgets, report pages (Phase 10); illustrated concept explainers and full visual audit (Phase 11).

## Phase 8 clarifications (D-021, done 2026-12-03)

Comparison quality on both periods with reconciliation gaps (`limited`) and `unverified` never validated; historical liquidity as of the period's end, estimate apart from declarations; debt-service ratio on three reliable months; inflation basket share and representativeness; privacy regression suite; unconfirmed requirement starts (`undetermined` days, confirm / declare earlier periods, migration 0025).

## Phase 9 — financial projections (approved 2026-12-04 with the D-023 clarifications)

**Gate:** the complete Playwright suite passed on the Phase 8 + D-021 code (commit 1dd6b34: 46 journeys, 0 failure) before Phase 9 was wired.

**Domain (TDD):** `domain/projection/engine.ts` (`project`, `projectionMonths`: deterministic, cash and accounting apart, scenarios on estimates only, day-by-day balance, low point, negative periods, endings, debt path, reliability, missing inputs), `history.ts` (`variableBase`: avg3 / avg6 / med3 on usable months, one-offs, budget fallback, prorata).

**Services:** `server/projections.ts` (input assembly: start from the liquid accounts' estimates, expected settlements, recurring occurrences without probable matches, commitments without rule, history; read-only).

**UI:** Statistiques › Projections (horizon, scenario, banner and reliability, chart of the three scenarios, monthly table with the accounting view, month detail with linked sources, savings and liquidity, starting point, endings, debt evolution, assumptions, missing information); Settings › Projections; dashboard projection widget. FR / EN / HE.

**Remaining limitations (by phase plan):** report page 6 (Phase 10, same engine); visual audit (Phase 11).

## Phase 9 clarifications (D-023, done 2026-12-05)

Known vs complete starting liquidity; « point bas estimé du mois » and the disclosed V1 simplifications (uniform daily spending, same-day settlement, irregular income and future envelope allocations excluded); loan payments on the configured payment day (migration 0026) with the start's anniversary as an identified assumption, interest on the projected remaining principal; one-off exclusion off by default and listed when on; budget fallback per month net of planned and spent amounts; overdue planned operations as unresolved exposure. Commit bc42428.

## Phase 10 — monthly closing, reports, delivery, CLI and exports (functionally approved 2026-12-06)

**Data:** migrations `0027_fin_closing` (month closings, immutable closing versions, report versions, job queue, email recipient and deliveries, « À vérifier » acknowledgements) and `0028_fin_closing_triggers` (closing invalidation from every financial table, direct / dependent; immutability of versions and ready reports).

**Domain (TDD):** `domain/closing.ts` (18 steps, states, blocks, warnings with fingerprints, progress, five month states), `domain/closing-snapshot.ts` (versioned snapshot, canonical JSON, content hash, diff), `domain/quality.ts` (points, severities, acknowledgements), `domain/report/html.ts` (six A4 sections, FR / EN / HE, print CSS), `domain/report/email.ts` (templates without amounts), `domain/exports.ts` (formula-safe cells, exact shekels, CSV).

**Services:** `server/month-facts.ts`, `server/quality.ts`, `server/closing.ts` (facts, snapshot from the canonical engines, atomic idempotent confirmation reusing the envelope engine, revalidation), `server/reports.ts`, `server/pdf.ts` (puppeteer-core + @sparticuz/chromium), `server/report-fonts.ts`, `server/jobs.ts`, `server/email.ts` (Resend, verification, deliveries), `server/exports.ts`; `updateTransaction` no longer rewrites identical allocations / settlements.

**Routes:** `/api/reports/[id]/pdf`, `/api/reports/[id]/html`, `/api/jobs/run`, `/api/cron/jobs` (CRON_SECRET), `/api/exports`, `/api/review/count`; `vercel.json` daily cron.

**UI:** À vérifier (`/review`) and the header count; Statistiques › Clôtures mensuelles (list, the 18-step closing, closed view, revalidation with differences and changes); Archive des rapports and report detail (download, preview, other languages, deliveries, resend / retry); `/r/<delivery>` (secure 7-day link); Settings › Rapports et e-mail (+ verification page) and Données et exports. FR / EN / HE.

**CLI:** `scripts/cli.ts`, `scripts/expenses.ts`, docs/v1/CLI.md, CLAUDE.md section.

**Validation (2026-12-06):** see the Phase 10 report.

**Remaining limitations (by phase plan):** modification history screen (SET-19) and data administration hub (SET-17), exports of analyses / products / price observations, full visual audit (Phase 11); live email sending once the sending domain and keys are configured (user).

## Phase 10 acceptance corrections (D-025, done 2026-12-06)

- **Decisions answered:** note / store-within-merchant never invalidate, merchant reassignment does (migration 0029); month-end balance by effective date (declared exact / estimated with reliability / unknown; retrospective declaration from the closing, date pre-filled), snapshot schema 2 and report page 5; debt freshness with the configurable thresholds; previous month open allowed unless a carry or a deduction from savings depends on it.
- **Dependencies:** later closed months marked « dependent », then verified by the closing check job (restored only when the content hash is identical, audited); envelope membership no longer invalidates.
- **History:** archiving a budget / envelope / goal / account / card / commitment never alters a past month (plans until their archive month, objects through it); past-period positions read commitments as of the period end.
- **CLI:** `--amounts --json` financial output (month, confirmation impact, register, review items, validated figures), audited without figures; errors on stderr.
- **Reports / email:** 23 h idempotency window, key-conflict → unknown, expired-lease recovery test, owner-only secure link test, symbols drawn as SVG (only IBM Plex fonts embedded), preview-only PDF diagnostic route (to delete before cutover), due jobs run when the closing screens open (Preview has no cron).
- **Tests added:** unit (archive rules, month-end balances, coverage contiguity, estimated-balance warnings, report page 5 and symbols), PGlite `closing-acceptance.test.ts` (6), `reports.test.ts` (+4), `cli.test.ts` (+2), `report-pdf.test.ts` (+1, fonts).

- **Deployed PDF fix (D-026):** the Chromium archives are read from the app root, where the trace ships them (the package's default pointed at its pnpm-store path, not shipped); build check `check-pdf-trace.mjs`; PDF failures keep their stage and cause.

### Environment variables (Expenses, Vercel)

| Variable | Preview | Production | Notes |
|---|---|---|---|
| `RESEND_API_KEY` | needed to test emails | needed at cutover | without it every send is `failed: not-configured`, the closing is unaffected |
| `EXPENSES_MAIL_FROM` | optional | optional | default `Expenses <rapports@expenses.myappshub.dev>`; set only to send from another verified address |
| `EXPENSES_APP_URL` | optional (leave unset) | optional | link base of the emails; defaults: production `https://expenses.myappshub.dev`, preview the branch URL (`VERCEL_BRANCH_URL`, stable per branch). Outside production a value pointing at the production domain is ignored (`appUrl`, unit-tested), so a Preview email always opens the Preview |
| `CRON_SECRET` | not needed (no cron on Preview; set it only to call `/api/cron/jobs` by hand) | needed at cutover | random string; Vercel sends it as `Authorization: Bearer …` to the daily cron |
| `EXPENSES_CHROME_PATH` | never | never | local runs only (tests, CLI); Vercel uses @sparticuz/chromium |
| `VERCEL_*` | system | system | provided by Vercel |

### Manual checks of the Phase 10 gate (done 2026-12-07, see « Phase 10 final acceptance »)

1. Resend: verify `expenses.myappshub.dev` (DNS at Cloudflare), create an API key, set `RESEND_API_KEY` in Vercel **Preview**, redeploy the preview.
2. On the preview: Réglages › Rapports et e-mail → an address you own → verify by the link → close a synthetic month → « Renvoyer » → email received, link opens the report only when signed in.
3. Deployed Chromium: open `/api/reports/diagnostic` on the preview while signed in (JSON: Chromium version, times, pages, size, fonts; `?locale=he&format=pdf` for the PDF).
4. ~~Region~~ — approved and applied 2026-12-06: `"regions": ["fra1"]` in `apps/expenses/vercel.json` on `expenses-v1` (colocated with Neon Frankfurt). Reaches production only with the cutover; the current production keeps the project's region until then.

### E2E: why tests are skipped (exact, 2026-12-08, D-033)

Playwright runs every spec in two projects (`desktop` 1280×900, `mobile` Pixel 7): 96 tests × 2 = 192. Counted from each spec's syntax tree (the `test.skip` that governs each test: file, enclosing describe or test body) joined to Playwright's own list, and matched by the run's totals:

| Skipped | Count |
|---|---|
| Desktop journeys in the mobile project (the geometry audits included: they set phone widths themselves) | 67 |
| Touch journeys in the desktop project (UI-049 included since D-033) | 15 |
| Screenshot captures without assertion, run only with `VISUAL_DIR` (4 tests × 2 projects) | 8 |
| **Total** | **90** |

Every functional journey runs once, in its own viewport; none is skipped for missing configuration; only the 4 screenshot captures never run by default (they assert nothing). The geometry audits emulate phone widths in desktop Chrome (no touch); touch is covered by the mobile project's journeys.

### Before the production cutover (Phase 13 checklist additions)

- Delete `app/api/reports/diagnostic/` (and its `outputFileTracingIncludes` entry in `next.config.js`). Until then it answers 404 on any Vercel environment other than Preview (`diagnosticEnabled`, unit-tested), requires the signed-in owner, prints only the synthetic sample report, and returns only runtime facts (Node, region, environment, memory, the email link base) and PDF facts (pages, size, hash, Chromium version, times, fonts, blocked requests) — no owner data, no secret, errors as codes.

## Phase 10 final acceptance (2026-12-07)

**Verified by the user on the deployed Preview:** Resend domain and DNS, `RESEND_API_KEY` (Preview only), redeployment, region `fra1`, Chromium PDF in FR / EN / HE, recipient verification, a real transaction, a real monthly closing, report generation and download, automatic report email received, report opened from the email link, anonymous access blocked by Vercel authentication.

**Findings corrected (D-027):** FIN-001 closing status wording (statement applicability, reconciliation and validation apart), FIN-002 potential savings amount vs rate, FIN-003 unknown negative periods (and the engine's stale balance after an uncomputable month); with them PDF-001 / PDF-002 / PDF-004. Version 1 of the acceptance month stays archived as it was.

## Phase 11 — integration, UI quality, final audit (2026-12-07; final acceptance corrections D-031, follow-up D-032 and targeted re-check D-033 2026-12-08; approved by the user 2026-12-08, D-034)

**Done:** D-027 (FIN-001/002/003, PDF-001/002/004); shared @repo/ui primitives (D-028) and every app's wrappers on them; UI-001…UI-014 (UI-008 withdrawn); I18N-001; PDF-003 high-volume test; D-029: pending statement lines (list + side-by-side resolution), modification history, data centre, analysis / product / price exports, saved product and receipt views, category merge moving every reference, receipt entered from an operation, origin banner, merchant filters and sorts, product « my purchases », shopping item → product, next card debit, error / not-found states per module, mobile save bar following the keyboard (`visualViewport`).

**Traceability audit:** the 73 rows that were 🟡 / ⬜ were reviewed one by one (legend in TRACEABILITY.md): ✅ 191 verified by tests, 🔒 7 manual acceptance (visual approval, real devices, screen readers, camera / photo), ⛔ 14 excluded from V1 (design decisions); nothing left ⬜ / 🟡 / ❓ / deferred. SET-06 resolved by D-030 (2026-12-07). Since D-033 (2026-12-08): P7-09 deferred to a later release with the user's explicit approval (⏸, not passed) — 212 = ✅ 191 · 🔒 6 · ⏸ 1 · ⛔ 14. After the Phase 11 approval (D-034), the six 🔒 rows reconciled with the manual evidence: 212 = ✅ 194 · ◑ 2 · 🔒 1 · ⏸ 1 · ⛔ 14.

**Audits:** contrast (unit `contrast.test.ts`, both themes), names and labels + dialog focus (E2E `a11y.spec.ts`), widths 320–1440 px (E2E `responsive.spec.ts`), click-only navigation desktop / phone / RTL (E2E `navigation.spec.ts`), privacy on the Phase 11 screens (E2E `privacy.spec.ts`).

**Final validation (commit 1cce50b, 2026-12-07):** unit + PGlite 685 / 685 (+ contrast non-text pair); real Neon `test` branch 17 / 17; `pnpm lint` and `pnpm check-types` across the monorepo; `next build` of the seven apps; Playwright full suite 154 = 87 passed, 67 skipped, 0 failed (each journey is written for one viewport and skips itself in the other — none for missing configuration; `VISUAL_DIR` set, 173 screenshots; Mac sleep prevented with `caffeinate`). Preview deployed and checked (pages, tooltips, not-found, timings < 1 s on fra1). The acceptance month revalidated through the CLI kept version 1 (unchanged content, no new version by design); its English report, generated from the frozen snapshot, shows the D-027 wording (FIN-001/002/003); version 1 FR untouched. Before / after: https://claude.ai/artifact/5qLobigdvx66VyR7cx22Tp (synthetic data).

## Phase 11 final acceptance corrections (D-031, 2026-12-08)

**Input:** the independent acceptance campaign on Preview `15e466c` (manual desktop, a second browser, real CSV / XLSX / JSON downloads, PDF generation and binary comparison, physical Android, partial TalkBack, comparison with the approved prototype). Phase 11 not approved yet; Phase 12 not started; production, `main` and production variables untouched; no real data restored; no archived report touched; no email sent by the tests (mocked provider).

**Fixed and verified (each reproduced by a failing test first):** security QA11-01 (history typed at any depth, nothing raw), QA11-10 (merge fingerprint: not a credential, no longer audited / shown / exported; JSON export allowlist), QA11-11; financial FIN-005, QA11-02, QA11-03, QA11-07 (migration 0031), QA11-04, FIN-004, FIN-006; the report-delivery race found by the intermittent Neon test; shared UI UI-015/021/024/029 and the new `SegmentedLinks`, `MenuPopover`, modal `xl`, `ModalActions.cancel`; quick entry UI-019/022/023/025/026/027/028/030/031/032/033/034/035/036/037/042/043; navigation UI-010/016/017/018/020, QA11-05, QA11-06; responsive UI-039/040/041/044 and every defect the new geometry audit found (receipt editor on a phone); i18n I18N-001/002, QA11-08, QA11-09. Not reproduced (kept as is): FIN-004's double count, UI-038's missing preview; UI-026's cause found (empty name silently skipped). Details: DECISIONS D-031, TRACEABILITY « Phase 11 final acceptance ».

**Validation (final commit, see the report):** code commit `ddcff62` (the final commit adds only this documentation) — unit + PGlite 732 / 732 (74 files); real Neon `test` branch 17 / 17 on `f6bf591` (server code unchanged since), the delivery-concurrency test re-run 3 / 3; `pnpm lint` and `pnpm check-types` 11 / 11; `next build` of the seven apps, 0 warning, PDF trace check passed; Playwright full suite 180 = 93 passed, 87 skipped (79 journeys written for one viewport skip themselves in the other project; 8 opt-in screenshot tests need `VISUAL_DIR`), 0 failed, 0 retried; new geometry audit (25 screens, 320–1440 px, FR / HE / dark) 0 problem. The after-screenshots (synthetic data) revealed the invisible privacy mask, fixed before this run. Vercel build warning of `15e466c`: drizzle-kit's websocket notice for the Neon driver, informational (D-031).

## Phase 11 acceptance follow-up (D-032, 2026-12-08)

**Input:** the user's re-check of D-031 on Preview `99a0179` (physical Android, partial TalkBack). Fixed, each red first: QA11-08 (system instalment label localised in every report section and screen; archives untouched), QA11-12 (instalment summary = its schedule), UI-045 (counters centred), UI-046 (shared segmented: labels wrap inside their option; glyph-level tests, red against the previous component), UI-021 RTL residual (shared `ComboField`: chevron room on the page's side), UI-047 (shopping rows on a phone). A11Y-001 investigated (the dialog took the focus before its form; a redundant live region) and corrected on that evidence — P7-09 stays 🔒 until the user's TalkBack re-check. Withdrawn by the user: UI-048, UI-008. Details: DECISIONS D-032.

**Validation:** code commit `4cbce18`, plus `12c2076` (E2E data naming only) — unit + PGlite 735 / 735 (74 files); real Neon `test` branch 17 / 17; `pnpm lint` and `pnpm check-types` 11 / 11; Playwright full suite on `12c2076`: 190 = 101 passed, 89 skipped (exact breakdown above), 0 failed, 0 retried. The first full run on `4cbce18` had one failure caused by the tests themselves: the new QA11-12 journey's synthetic bank was named outside the E2E convention and appeared in the settings journey's exact account list — renamed `P11 …` (`12c2076`), the two specs re-run in the same order, then the whole suite. `next build` of the seven apps 7 / 7 on `12c2076` (only drizzle-kit's informational websocket notice in the migration step, see D-031); PDF routes still trace Chromium and the report fonts. Locally, the first build failed in `next/font/google` resolution: a stale Turbopack build cache (`.next/cache/turbopack` from an earlier build), moved aside — not a code issue. Glyph-level geometry audit (25 screens + the quick-entry dialog, 320–1440 px, FR / HE / dark) 0 problem.

## Phase 11 targeted re-check (D-033, 2026-12-08)

**Input:** the user's targeted Android campaign on Preview `8d0b3c4`. Validated by the user, not reopened: QA11-08, QA11-12, UI-045, UI-046, UI-047, UI-021. Fixed, red first: UI-049 (the collapsed « more options » summary widened the entry dialog into a horizontal scroll; it now wraps, below its heading on a phone) and, found in the same dialog while checking the equivalent summaries, the effects heading's direction badge squeezed to one letter per line at 320–412 px. A11Y-001 / P7-09: the TalkBack re-check failed; **deferred to a later release with the user's explicit approval**, not passed (TRACEABILITY ⏸), improvements kept, Trello https://trello.com/c/nFx87loU. Details: DECISIONS D-033.

**Validation:** code commit `f74c3f1` — unit + PGlite 735 / 735 (74 files); real Neon `test` branch 17 / 17; `pnpm lint` and `pnpm check-types` 11 / 11; Playwright full suite on `f74c3f1`: 192 = 102 passed, 90 skipped (67 / 15 / 8, see above), 0 failed, 0 flaky, 0 retried; the UI-049 test red against the previous CSS for each part, then green; `next build` of the seven apps 7 / 7 (PDF routes still trace Chromium and the report fonts). Traceability: 212 = ✅ 191 · 🔒 6 · ⏸ 1 · ⛔ 14.

## Phase 11 approval (D-034, 2026-12-08)

**Approved by the user** after verifying the final acceptance candidate: branch `expenses-v1`, commit `bab4979`, Preview Ready on that exact SHA, UI-049 validated on a physical Android phone, no remaining identified blocking defect.

**Acceptance baseline** (details: DECISIONS D-034): commit `bab4979` (code `f74c3f1`); Preview `expenses-hdf4pma4i-ilanisrs-projects.vercel.app` (fra1); Neon `preprod` at migration `0031`, synthetic data only; archived reports preserved — November 2026 closed at revision 3, 9 report versions (1–3 × FR / EN / HE) with their PDFs, digest of their hashes recorded in D-034; validation on `f74c3f1` as in « Phase 11 targeted re-check » above; production untouched (`main` = `358c262`, latest production deployment from it on 2026-11-30, production variables unchanged).

**Traceability reconciled** with the manual evidence: DEC-01, DLV-02, DLV-03 → ✅; DLV-04, P7-03 → ◑ (accepted on physical Android; iOS unverified, not passed); DEC-25 stays 🔒 (camera specifics and photo reading never verified). P7-09 stays ⏸. Safari iOS and VoiceOver remain documented limitations, not passed tests. Count: 212 = ✅ 194 · ◑ 2 · 🔒 1 · ⏸ 1 · ⛔ 14.

## Phase 12 — historical data reintegration (authorised 2026-12-08, D-035)

**12.1 inventory (read-only, done 2026-12-08).** Tag `expenses-v1-phase11-accepted` → `bab4979` pushed. The 2026-12-01 encrypted dump is readable, complete and identical to production as of today (counts and content digests); production unchanged since; the Neon backup branch exists, not read yet. Environments, sources, the proposed rehearsal (local PGlite for the dump, a temporary child branch for the Neon backup), the destination (a new branch from the backup, never `preprod`), the mapping principles, the tool, the verification matrix and the rollback are in RESTORE.md. The repository being public, the detailed inventory (real counts) is only in `~/expenses-backups/phase12/`.

**12.2 rehearsals and 12.3 destination (done 2026-12-08, D-036).** Manifest written; R1 (encrypted dump → in-memory PGlite) 20 / 20, repeatable; R2a (Neon backup branch, through a temporary child) exact copy of production; R2b (encrypted dump actually restored into Neon on that disposable branch) verified; temporary branch deleted. `v1-real` (`br-odd-butterfly-b91mejik`, endpoint `ep-green-surf-b97yg8zg`, target `real`) created from the backup branch with its own credential; migrations `0012`–`0031` applied in one transaction; V1 schema identical to accepted `preprod`'s and empty; legacy rows identical to production. Sources (dump, backup branch, production) and `preprod` (nine PDFs, digest of D-034) unchanged. Owner mapping, statement preservation procedure, rollback and restart: RESTORE.md. Phase 13 prerequisites (build-time migrations, maintenance mode, credentials, dump format): CUTOVER.md. Temporary tooling: `scripts/legacy-migration/` (deleted after the cutover). Checks: lint, types, unit + PGlite 735 / 735.

**12.4 mapping and dry run (done 2026-12-08, D-037).** The user's financial decisions are recorded (D-037); the two statements are identified and kept as encrypted copies; `reconstruct.ts` rebuilds the legacy data through the application's services and imports both statements through the V1 import workflow; `dry-run.ts` ran it twice in an in-memory PGlite: 21 / 21 checks, same result digest. Private deliverables in `~/expenses-backups/phase12/dry-run-…/`: `rapport.md` (counts, mapping, monthly / category / merchant totals, instalments, statement matching, obligations, missing information, expected differences, Cibus), `registre-decisions.md` (48 decisions), `ledger.json`. Checks of the repository: lint, types, unit + PGlite.

**After the dry run (D-038, 2026-12-08).** The reconstruction is not approved at that date (approved on 2026-12-09, D-041): the user reviews the report and the 48 decisions; the generated files are preserved (their SHA-256 are recorded next to them). The migration reference date is fixed in the private configuration and the result no longer depends on the execution date (`dry-run.ts --verify` with a shifted clock: same digest). Credential rotation is decided for before Phase 13: plan in the protected folder (CUTOVER.md P13-3), not executed. Cibus allowances: Trello https://trello.com/c/EvjGQmDv (backlog, non-blocking).

**Revised dry run and rotation phases A / B (D-039, 2026-12-09).** The user's review decisions are implemented in `reconstruct.ts` (loans, the six instalment purchases, removed and corrected obligations, the corrected amount, issuer debits as confirmed movements without expense, whole-statement card settlement, no inferred coverage, merchant-aware matching, provenance of printed totals); revised simulation 31 / 31, same digest on two runs and with a shifted clock; new private folder with `rapport.md`, `registre-decisions.md` (51 entries), `ledger.json`; the first dry run is untouched. Credential rotation: rehearsal on a disposable branch (deleted), then preprod, e2e and test rotated to independent credentials stored outside synchronised folders (repository env files are links), Vercel Preview / Development updated, Preview build, CLI guards, real-database tests (17 / 17) and an E2E journey verified; acceptance data and the nine PDFs intact; the previous shared credential is refused by the rotated environments and still valid for production, which is not rotated. Scripts: `scripts/credentials/`.

**Annual statements, instalments from evidence, import engine corrections (D-040, 2026-12-09).** The two annual statements are preserved (verified encrypted copies, their own manifest; the earlier manifest untouched) and imported in the simulation by the standard V1 import, after the reconstruction: `scripts/legacy-migration/annual.ts` (the written review policy), `consolidated.ts` (verification and private report), `simulate.ts` (entry point; new private folder each run). `reconstruct.ts` builds the instalment schedules from the card statements' own lines. Five corrections of the import engine with their tests (`domain/imports/parse.ts`, `domain/imports/plan.ts`, `server/imports.ts`, `tests/integration/imports.test.ts`): multi-sheet workbooks, one bill per charge date, expected bills raised by later statements, several instalments of a purchase in one statement, bank-created movements confirmed. Unit and integration tests, real-database tests, the import E2E journeys, lint and types are green. Credential rotation phase C, completed: restricted production role created and verified, production variable switched, production redeployed on the same commit, application checked by the user, previous credential revoked and refused, data unchanged, five independent credentials; scripts `locate-previous.mjs`, `verify-data.mjs`.

**Application to the real-data branch and verification (D-041, 2026-12-09).** Final decisions implemented (a confirmed salary credit as income by a one-movement rule; the approved future payments of the financed purchase in its schedule, the estimated financing cost as a planned operation, never an expense). Pre-application checks: credentials, manifests and encrypted copies, exact endpoint, empty destination, owner mapping, an isolated recovery checkpoint with a rehearsed rollback, no email / job / AI credential. `pipeline.ts` (one sequence for the simulation and the real run), `apply-real.ts` (12.5), `persisted.ts` and `verify-real.ts` (12.6), `dev-real.mjs` (local application, loopback only). Results: application 63 / 63, persisted state identical to the reference, verification 24 / 24, re-import on a disposable copy creates nothing; unit / integration and real-database tests green. Private deliverables in the protected folder: reconstruction report, reconciliation report, decision register (70 entries), source → destination ledger, verification results, pending operations by type, rollback instructions. Fixture incident handled (branch history rewritten with force-with-lease; mapping and residual exposure documented privately). Backlog tickets created for card cash withdrawals and several card issuers.

**Acceptance period (D-042, 2026-12-09).** 12.5 / 12.6 accepted at the technical level. Authorised clean-up done after checking each identity: verification copy of the real-data branch (with its endpoint and credential file) and the three previews of the rewritten commits deleted; the rollback-rehearsal branch kept because it is the parent of the recovery checkpoint. Support request for the unreachable commits prepared privately. Read-only check: the estimated financing adjustment is still a planned estimate with no operation linked to it.

**REAL-001 — the local real-data application answered 500 on its sign-in page (2026-12-09, fixed).** Found by the user at the start of the manual acceptance. Root cause: the launcher started `next dev` on the IP literal `127.0.0.1`. Next.js shows its proxy the host `localhost` for any loopback address, but decides whether a proxy rewrite stays on the site by comparing it with the host the server was started on; the same-page rewrite Clerk returns for a visitor without a session was therefore taken for another site and forwarded to `localhost:<port>` — the server itself — in a loop until the socket hung up, after which the page rendered without the proxy's context and failed. Redirects were unaffected, which is why the earlier check (a page without a session answers a redirect) saw nothing: it never loaded the sign-in page itself. Nothing in the application, the Clerk configuration (development keys of the shared instance, default sign-in route and return to the requested page) or the environment loading was wrong; production, the Preview and the usual `pnpm dev` are not started on an IP literal and were never affected. Fix: the launcher starts on the host name `localhost` (still a loopback address only) and checks the running server before declaring it usable — the sign-in page renders, a page without a session redirects to it, no non-loopback address of the machine accepts the port — stopping it otherwise. Regression test on how the server is started (`tests/unit/dev-real.test.ts`). Verified: sign-in page 200 and rendered in the browser with the development sign-in form and no error, redirect with the return address, connection refused on the machine's other address, the server's database is the real-data branch (the app's own `.env` names preprod; the launcher's value wins), no server error in the log. Signing in stays the user's own action.

**Working environment (retrospective of 2026-12-09).** Commit guard against private data (T-019) and its hooks; CI on every push (lint, types, tests — green on GitHub; the report tests need the browser Playwright ships, installed by the workflow); the root `CLAUDE.md` reduced to pointers, one `CLAUDE.md` per app and for the packages; `NOW.md` as the short continuation point; `CODING_STANDARDS.md` for review; review screenshots as compact JPEG. No application code changed.

**Phase 12.7 correction campaign (D-043, 2026-12-09).** The 47 findings of the user's first acceptance on real data are traced in `ACCEPTANCE-12.7.md` (class, cause, status, test, evidence, approval). Done, each with a regression test on invented fixtures where a rule was at stake: the financial position (outstanding before a first declaration, reference dates, partial repayments, unknown rates, instalment counts); coverage and reconciliation (status order, the closing's coverage step, pending-line filters, navigation and natures — loan repayment with its split, proceeds, transfer, refund); projections and budgets (upcoming from the projection's flows, no planned income stated, unverified card debits flagged, budget decomposition, envelopes never set or used before they existed, cash to return); navigation feedback and grouped reads; review alerts (compact, with context, exact links) and the classification of card-debit residuals; the shared presentation (collapsible sections, inner spacing, toolbar heights, counts, text direction, merchant / store label, operation drawer, import detail). Investigations concluded without a product change: imported categories (issuer classification and one ordering defect in the private one-time map), package normalisation (approved model limit), the financing adjustment's month (representation, not dates). Merchant merge: verified, one gap fixed (rules follow the merged merchant). Read-only verification of the real-data branch: no financial table written since the migration; two non-financial traces of the local runs found and reported (display preferences changed by verification clicks; the previous application's default categories created by its home page) — the launcher now redirects those pages, and seven proposals (P-1 … P-7) wait for the user in the protected folder. Nothing was applied to the real data.

**The user's decisions on the campaign's proposals (D-044, D-045, 2026-12-09).** Implemented and tested on invented fixtures: a confirmed bank debit is attached to its loan before its split is known (additive migration `0032`, the line stays the movement and stays pending, the outstanding is flagged an upper bound, the split is completed on the same line, the link survives a re-import, everything audited); the statistics header and the imports page name the accounts no statement vouches for beside the coverage. Applied to the real-data branch by a temporary script through the application's services, from a private plan, after a dry run (a second run changes nothing): the reference-rate history since the earliest loan (official source, cross-checked with the lender's documented rates), statements required from the start of the past year for the bank account and its card, the estimated financing adjustment paid from the account on its day (schedule verified month by month), the clean-up of the local runs' traces. The private issuer-category map is corrected; no operation is reclassified. Not changed, waiting for the user: the card purchases absent from their card's statement (P-5), the reclassification (P-6), and a way to mark a past month « reviewed as incomplete history » (P-8) — the approved closing model blocks on a line still waiting, and was left as it is. The read-only verification now separates authorised writes from any other.

**Phase 12.7 final correction campaign (D-046 … D-049, 2026-12-10).** Test-first, on invented fixtures: a loan payment whose split is unknown is a real repayment (cash once, no expense, outstanding untouched, split completed on the same operation; a closing limitation, no longer a block); cash withdrawn with a card is a transfer to the wallet through the card's debit (wizard, pending line, journey); active tracking starts in a chosen month — earlier months are reviewed as an immutable « incomplete history » record, outdated when the month changes, never closed; the first active month carries nothing in; « final » replaced by « required statements covered » with the month's own status, lines waiting and the projection's limits; a purchase paid partly in cash beside its card (receipt, settlements, cash to return, card line), a receipt's payment corrected alone, a card line taken first as a purchase of its own merged into the purchase it belongs to; household appliances in three languages. One migration (0033). Applied to `v1-real` through the services after dry runs (private plan; idempotent): active tracking from November, November's loan payment and cash withdrawal, the P-5 corrections, the P-6 reclassification; the issuer's December and January exports imported (dry run and idempotency on a disposable copy first; ambiguous lines and pending authorisations left out). Verification: `verify-real.ts --baseline` against a private approved-state baseline (12.6 reference kept) 23 / 23; `verify-acceptance.ts --expected` 19 / 19. Preview deployments of `expenses-v1` disabled; the earlier migration 0032 had reached preprod through a Preview build (recorded, D-049).

**Final independent QA and Phase 12 acceptance (D-050 … D-052, 2026-12-10).** The independent read-only QA found four anomalies (expected movements disappearing from the projection on their due date, reconciliation offered for a purchase paid by another person, the projection page's missing heading, French month elision), then a fifth (the net expenses KPI and its register): all corrected test-first, retested and passed. The two preference entries written during the QA are recorded by name in a new approved-state baseline. **Phase 12 accepted** on 2026-12-10 (candidate `fbd0d84`, tag `expenses-v1-phase12-accepted`). Phase 13 prepared: `CUTOVER.md` rewritten from the actual infrastructure (read-only inventory; production's legacy data equals the 2026-12-01 manifest).

**Not done, by instruction:** any V1 deployment to production or to a Preview with real data, any merge into `main`, any month closing, email or report; Phase 13.

## Phase 13 — production readiness and cutover rehearsal (2026-12-10, D-053, D-054; stopped at the authorisation gate)

**Code (TDD), commits `99dc08e` … `975adef`.**
- **P13-1:** the build never migrates. It checks the journal read-only, and schema changes go through the guarded `db:migrate`.
- **P13-2:** maintenance mode (`closed` | `read-only`) in the proxy, server actions, jobs and CLI. Read-only lets the sign-in through, and a first visit writes nothing. The legacy application's patch is on branch `expenses-legacy-maintenance` and is not deployed.
- **Previous application's pages:** redirected to V1.
- **D-4:** email off, stated in the report settings.
- **D-5:** photo reading guarded.
- **Temporary tooling:** `scripts/cutover/`.

**Preview (D-3).**
- `preprod` was migrated to 34 by the guarded command, and its synthetic data stayed intact.
- Preview uses a restricted runtime role, and its build only checks.
- PDF diagnostic: three locales, fonts embedded.

**Incident (D-054, `INCIDENT-2026-12-10.md`).**
- The Neon Free quota, shared with production, was exhausted by the campaign. Production's database was unavailable about four hours, with no data lost or changed.
- The organization is now on Launch, and recovery was verified.
- Non-production computes are capped at 2 CU.
- `INFRASTRUCTURE_BUDGET.md` sets rules for every app.
- Isolation evaluation: Trello https://trello.com/c/DDAkTzfM.
- Campaign consumption after the upgrade, as metered: about 0.9 CU-hour and 0.2 GB.

**Rehearsals (option B), private records in `~/expenses-backups/phase13/`.**
- Rehearsal 1, then rehearsal 2 from scratch, timed at 8 min 46 s. Each covered:
  - isolation;
  - source = candidate;
  - one-transaction owner rewrite (65–67 s);
  - runtime role 11/11;
  - approved state 23/23 as the production identity;
  - isolation matrix;
  - legacy and V1 maintenance probes;
  - database freeze with draining and exact restore;
  - post-cutover write, export and rollback.
- Rehearsal branches were deleted under the user's authorisation.

**Production candidate.**
- Branch `v1-production-candidate`, from `v1-real`.
- Isolated, owner rewritten in 69 s, second run refused, identical to `v1-real` with the identity mapped.
- Runtime role 11/11, approved state 23/23, isolation 19/19.
- Its runtime role is frozen until the cutover.

**Final regression (code of `d985d73`).**
- Unit + in-memory integration: 101 files, 902 / 902.
- Real-database tests: 17 / 17.
- Lint and types clean.
- Production build of V1 on the candidate: journal check 34 / 34, no migration, PDF trace check.
- `next build` of the six other apps.
- **Complete Playwright suite:**
  - The first run gave 104 passed, 2 failed, 3 did not run, 93 skipped. The two failures were test defects:
    - the final-QA journey seeded « today » in UTC, whereas the application uses Asia/Jerusalem; it failed between midnight and 2 a.m.;
    - its account lacked the `E2E` prefix and broke the accounts journey's assertion in every complete run.
  - Fixed in `d985d73`; the two specs passed inside the same midnight window.
  - The complete rerun gave **107 passed, 0 failed, 0 did not run, 95 skipped**. The skips are by design: each journey runs in its own project, and 8 screenshot captures run only with `VISUAL_DIR`.
- Maintenance journey 1 / 1.
- GitHub Actions on the final commit: see the report.

**Not done, by instruction:**
- any production deployment, variable or endpoint change;
- any merge into `main`;
- any production maintenance;
- any financial data change;
- any month closing, email or report.

## Phase 13 — readiness corrections B1, R1–R5 (2026-12-11, D-055; stopped at the authorisation gate)

The independent review's blocker and five reservations were accepted and corrected. Each correction was verified in isolation; the two full rehearsals were not repeated.
- **B1:** step 10 sets `AI_PHOTO_ENABLED=0` (photo reading off at launch).
- **R1:** a final recovery point after maintenance, the freeze, draining and the manifest check, verified by a WAL bracket.
  - Checked on a disposable copy of `main`: the WAL position before equalled Neon's `parent_lsn` and the position after.
  - The recovery branch, opened directly, equalled the manifest (0 differences).
  - The database unfreeze restored the exact 36 privileges.
- **R2:** GET `/api/exports` is refused during maintenance, by the proxy and by the route, because it writes an audit entry; outside maintenance it is audited as before (TDD). No other GET route or page writes.
  - The candidate now stays frozen until the user approves reopening (step 15).
  - Verified on a disposable synthetic copy put through the candidate's steps: owner rewritten to the test user, runtime role frozen (171 privileges). On it:
    - the production build passed the journal check with the frozen role (34/34, nothing migrated);
    - the maintenance journeys passed 2/2: 13 essential pages, the email notice, a stored PDF, 6 writes refused, nothing changed;
    - the unfreeze restored the 171 privileges.
- **R3:** the merge becomes a merge commit, and the rollback is its revert.
  - Trial in a local clone: no conflict, and the reverted tree equals `cd6752d`'s exactly.
  - Vercel Hobby: `vercel rollback` reaches the previous production deployment only, then pauses automatic assignment until a promote.
  - A test pins that a V1 build refuses the legacy journal.
- **R4:** the post-cutover export, its completeness check and the manual replay are documented. The replay needs the user's confirmation and has not been rehearsed.
- **R5:** `scripts/cutover/deployments.mjs` records and checks the production deployments of the seven projects.
  - Its first real use (the legacy patch) exposed two defects: it read the latest production deployment rather than the serving one, and counted a skipped build as failed. Both were corrected with tests.
  - The patch's result: `expenses` updated, the six others unchanged.
- **Approved actions, done:**
  - The legacy maintenance patch is deployed (`main` = `cd6752d`, `dpl_63oq8Z5uj25aXhVTsPbfejLbUvZD`), maintenance off. Probes 6/6 off, sign-in 200; the six other projects were skipped.
  - `main` and the candidate are protected in Neon. Afterwards, production still equalled the manifest and the candidate still refused writes.
- **Disposable branches:** four `p13-rehearsal-*` branches were created for these checks, then deleted after their identity was verified, together with their credential files.
- **Tests:**
  - unit + integration 103 files, 911 / 911, before the last additions;
  - targeted tests 7 / 7 (migrations) and 8 / 8 (deployment rules);
  - lint and types 11 / 11 tasks across the monorepo;
  - maintenance journeys: 2 / 2 on `e2e`, 2 / 2 on the frozen copy;
  - closing + privacy journeys (exports): 11 passed, 11 skipped (the other viewport), 0 failed;
  - CI green on `5df09ad`.
  - The complete Playwright suite was not rerun; the reason is in D-055.
- **Neon:** metered so far (it lags) about 1,340 CU-s (0.37 CU-h) and 10 MB of transfer between 08:00 and 09:00 UTC, against a budget of 1 CU-h and 300 MB: a few cents. No stop threshold reached.

## Phase 13 — final independent QA findings (2026-12-11, D-056; stopped at the authorisation gate)

ChatGPT Work's QA of `expenses-v1-phase13-candidate-2` passed every application check. Its four findings were corrected, and nothing else:
- **R3:** `CUTOVER.md` §5 is a decision matrix by actual state (1–6), identified by `scripts/cutover/cutover-state.mjs`, read-only.
  - The rules: no unconditional Vercel rollback; no revert of an unpushed merge; variables restored before the revert; the legacy application reopens only on an unfrozen, checked database.
  - Tests 12 / 12.
  - Live read-only run on production: state 1, rollback correctly refused.
- **R4:** `changes-since.mjs` now has three commands: `digests` before reopening, `export` (audit, operations, and every changed table in full), and `compare`, on business content with volatile metadata excluded and a completeness verdict.
  - Tests 8 / 8.
  - Simulation on a disposable synthetic copy of `preprod`:
    - create, update and delete made through the services;
    - an open transaction made `status` exit 1, and exit 0 once drained;
    - two exports were identical, 4 tables exported in full (operations, allocations, settlements, audit), audit create 2 / update 1 / delete 1;
    - a late write made `compare` exit 1 and named the records.
  - The branch and its credentials were deleted.
- **Freeze status:** a failed check exits 1; `--expect frozen|open`. Tests 7 / 7.
- **Immutable candidate:** `merge-preflight` before merging the accepted SHA (tag locally and on GitHub, `main`, clean tree). Covered by the 12 tests above.
- The candidate is unchanged since its creation (0 audit entries, 0 changed tables) and still frozen. Its reference digests are in the protected folder.
- Not repeated, by instruction: the complete application regression and the two full rehearsals.

## Phase 13 — production cutover, observation and recoverability (2026-12-11 → 2026-12-12, D-057; formal acceptance pending)

- **Cutover executed** per `CUTOVER.md` steps 1–17 on the user's authorisations: legacy maintenance and freeze, manifest check, final recovery point verified by its WAL bracket, candidate unchanged and verified, merge of the accepted SHA after `merge-preflight`, every application's deployment checked (7/7), smoke tests with the candidate frozen.
- The two smoke-test failures (statistics period change, operation detail) were read-only Server Actions refused by the read-only maintenance gate (503); accepted as a maintenance-only limitation (Trello eaBkPmTq); passed after reopening.
- **Writes reopened** at T-open after the pre-open digests; maintenance removed; recorded state: no unexpected write, no error.
- **Observation (>24 h):** no error or 5xx in the available logs of the seven applications; the legacy database frozen and equal to its manifest; the legacy encrypted backup usable (3/3); the spending notification set.
- **Completeness export (2026-12-12):** two exports identical and complete; every audit entry since T-open is the user's own (operations created and updated, balances declared, preferences, one export); 6 tables changed, the other 63 equal to their pre-open digests.
- **Recoverability (2026-12-12):**
  - the Neon history window raised from 6 hours to 7 days (Launch; production is a child branch, so its history is not billed as instant-restore storage);
  - a complete V1 backup: pg_dump (custom format) of one exported REPEATABLE READ snapshot, streamed into AES-256-GCM, never written unencrypted;
  - restored with 0 errors on a throw-away local PostgreSQL 17 on a RAM disk (socket only, removed afterwards): every table equal by row count and content digest, every schema section equal, the financial invariants and aggregate digests equal;
  - comparison method: JSON row text (the record text output quotes bytes such as 0xA0 differently on macOS and Linux); column order compared logically (dropped-column gaps); CHECK expressions compared without parentheses.
  - Tooling, manifest and procedure in the protected folder.
- **Accepted residual risk:** the encrypted backups stay on this Mac only; off-machine copies are deferred by the user.
- **Documentation:** this entry, `NOW.md` and D-057, committed to `main` with the user's authorisation; the redeployment and production-data checks that follow it are recorded with the acceptance evidence (protected folder `phase13/finalization-2026-12-12/`).

## Phase 13 accepted; V1.1 L1 started (2026-12-12, D-058)

- **Phase 13 formally accepted** by the user (D1). Cleanup deferred (D2); infrastructure option I-0 applied (D3); the V1.1 direction approved (D5–D10).
- **Documentation:** the root `CLAUDE.md` and `apps/expenses/CLAUDE.md` now describe V1 in production with real data, the rules for production changes and deployments, protected resources, November open, the accepted backup risk and the public-repository rule.
- **V1.1 L1** (register and monthly review) on branch `expenses-v1.1-l1` from `main` (`34350d3`): see its own entry.

## V1.1 L1 — register and monthly review (2026-12-12 → 2026-12-13, D-059; at its acceptance gate)

- **SY1Utrof** (cause: the operation service refuses any change to a receipt-linked operation, and the interface showed the generic message): a narrow service changes only the receipt lines' categories and moves the operation's split by the difference; edited from the operation's detail; nothing else moves.
- **zG0aiFZ7**: « none » in the register's category filter (URL, panel, chip, saved views); the statistics drill-down uses it.
- **6U0gbsud**: the server's grouping was correct; the register client now discards out-of-order responses and groups the loaded lines by key, under the grouping they were loaded with.
- **FUgEGtBb**: a category's drill-down lists every kind its figure sums (purchases, instalment purchases, refunds, loan and debt payments).
- **No schema migration.** Invented data only in the tests and the repository.
- **Tests:**
  - unit and in-memory integration: 108 files, 994 tests, all passed (45 unit + 8 integration for L1);
  - Playwright: the 3 L1 journeys passed; the complete suite ran (109 passed, 1 failed, 96 skipped by device, 2 not run). The failure was the new L1 journey's seed polluting the settings journey (an account not prefixed « E2E »); fixed, then L1 + settings re-run together: 11 passed, 0 failed;
  - lint and types of the whole monorepo; GitHub CI green on the branch.
- **Financial regression on an isolated copy of the real data** (the verified encrypted backup restored on a RAM-disk PostgreSQL, loaded into an in-process PGlite; old code = `main`, new code = L1; every month, both perspectives; protected folder `v1.1/l1-regression/`):
  - expenses figures, category and sub-category breakdowns and dashboard KPIs identical;
  - category drill-downs whose register contribution differed from the figure: before L1, a few dozen of several hundred; after L1, none;
  - no repeated category group for any sort;
  - receipt recategorisation on real receipt-linked operations: amount, payment, settlements, lines, statement links and price history unchanged; the split still equals the amount.
- **Preview:** a Vercel Preview of the branch (synthetic `preprod` data; the build checks the journal and migrates nothing). Production, `main` and the production data are unchanged.

### L1 acceptance correction — saved register views (2026-12-13, D-060)

- **Independent acceptance:** L1_ACCEPTANCE_FAIL — five scenarios of six passed; reopening a saved view from the register's « Vues » menu failed (Trello https://trello.com/c/ttZLIJ1Y, high priority).
- **Cause:** the stored configuration's version reached the register's strict query. An existing defect since Phase 3 (the same sequence fails at `main` `34350d3`), not an L1 regression.
- **Correction:** `openView` / `viewOf` / `stateOf` (domain, pure); the register sends exactly its state's fields; a failed request shows the register's error state with no stale count, and « Réessayer » runs the current query. The commit a deployment serves is in `<meta name="expenses-build">`. No schema migration.
- **Tests (TDD: the reproduction failed first, at the integration level and in Playwright against the previous code):**
  - unit and in-memory integration: 110 files, 1 063 tests, all passed (L1 saved views: 15 unit, 54 integration — ordinary, uncategorised, mixed, multiple and no categories × the five periods × both perspectives; every grouping × sort; pagination; configurations stored before L1);
  - real-database integration (`test:db`, guarded `test` branch): 17 passed;
  - Playwright: 4 saved-view journeys (the reviewer's exact sequence with pagination; a fixed-date category view, switching between views and manual filters, Settings and reload; out-of-order responses with a delayed answer; a failed request and « Réessayer »);
  - complete Playwright suite (216 tests, desktop and mobile): 113 passed, 102 skipped (each journey runs in its own project only), 1 failed — the first mobile test (`a11y.spec.ts` « every control has a name ») timed out while Playwright created the browser context, before any page or sign-in (trace: « Create context » never returned); rerun alone: passed. An earlier full run had 5 failures, all from this correction's own e2e fixtures (a seed month in the future pushed other journeys' rows off the first page; an exact-count assumption); fixed (past month, relative counts, cleanup after the file) and the affected journeys rerun: 27 passed, 0 failed;
  - lint and types of the whole monorepo; privacy guard on the staged lines and the whole tree.
- **Financial regression on the isolated copy of the real data** (protected folder `v1.1/l1-regression-2026-12-13-saved-views/`): figures, breakdowns and KPIs identical; category drill-downs that differ from their figure: before L1 a few dozen of 792, after L1 none; no repeated group; receipt recategorisation invariants hold. The copy holds no saved view.

### L1 accepted; credential storage, multi-user audit, release preflight (2026-12-15, D-061)

- **Independent acceptance: L1_ACCEPTANCE_PASS** on `e572ca0` (`dpl_8KVeHgDc4zmaYNLQ8jZH9dEB1T3Y`, served commit verified).
  - Throttling and forced errors are covered by the automated journeys only (accepted).
  - Two P2 follow-ups outside L1: https://trello.com/c/b8se68mE, https://trello.com/c/WVlvWDM4.
  - **Not deployed**; the L1 tickets stay open.
- **Credentials:** the shared Clerk development keys moved to `~/.config/my-apps/shared-dev.env`; the L1 worktree's copies became links; the other apps' env files are 600.
  - Checks: secret scan 0 (before: 2); Git exclusion checked; `test:db` 17/17 and the saved-view journeys 4/4 through the links.
  - The first journey run timed out starting the dev server: Turbopack's Google-font resolution failed, independent of the env files. The rerun passed.
  - Rotation proposed, not done.
- **Multi-user audit:** cross-owner tests on branch `expenses-v1.1-multiuser-audit` (tests only; not part of the release):
  - `tests/integration/multi-user-security.test.ts` (7 tests);
  - `tests/e2e/zz-multi-user-security.spec.ts` (3 journeys).

  All passed. Findings: https://trello.com/c/2mOApgkU (P1), https://trello.com/c/i0F2VtPp (P1), https://trello.com/c/tDwkSJNZ (P3), all pre-existing.
- **Release preflight:**
  - fast-forward from `main` `34350d3`; no migration; CI green;
  - production branch protected; 7-day history;
  - backup of 2026-12-12 intact but stale (a fresh one before the release);
  - every app's production deployment recorded (protected folder).

## Open items for the user

- Phase 12: accepted on 2026-12-10 (D-052). Phase 13: cutover done on 2026-12-11; recoverability proven on 2026-12-12; **formally accepted on 2026-12-12** (D-058). Cleanup (`CUTOVER.md` §8) is a separate, deferred decision. Deferred by the user: off-machine backup copies (accepted risk) and the recurring automated backup (V1.1 backlog). Physical device checks are in the backlog.
- To send (the owner does it): the GitHub Support request for the purge of the unreachable commits (prepared in the protected folder). The Vercel records and the local Git objects of those commits are removed (D-042).
- Later, with the checkpoint: the branch kept from the rollback rehearsal (parent of the checkpoint, cannot be deleted before it — D-042).
- No financial data change on `v1-real` during the acceptance without the user's approval; the financed purchase's representation is provisional (projections only).
- Pending items to qualify in V1 at the user's pace (credits, transfers, cheques, other issuers; historical loan payments and cash withdrawals can now be recorded — D-046, D-047) — none blocks.
- Backlog (non-blocking): historical unresolved operations https://trello.com/c/geag4DhP; historical loan allocation https://trello.com/c/ptvCixeN; card cash withdrawals from quick entry https://trello.com/c/fYn7OR8m; automatic synchronisation of the reference rate https://trello.com/c/1JXyt2Vs; loan fees in category details with non-budget operations hidden https://trello.com/c/FUgEGtBb; Cibus restricted monthly allowances https://trello.com/c/EvjGQmDv; several card issuers https://trello.com/c/9UnxAQSv; remaining mobile and accessibility checks (A11Y-001 / P7-09, camera, VoiceOver) https://trello.com/c/nFx87loU.
- Not passed, non-blocking: DEC-25 (an Android camera check: permission denial, a real scan, cancellation, nothing stored; enabling photo reading on the Preview is the user's decision); A11Y-001 / P7-09 (Trello https://trello.com/c/nFx87loU); Safari iOS / VoiceOver (no device).

## Commands

```
pnpm --filter expenses test        # unit + PGlite integration
pnpm --filter expenses test:db     # real Neon test branch (guarded)
pnpm --filter expenses test:e2e    # Playwright, guarded e2e branch + Clerk dev test user
VISUAL_DIR=<folder> pnpm --filter expenses test:e2e   # + design-review screenshots
pnpm --filter expenses lint && pnpm --filter expenses check-types
(cd apps/expenses && npx next build && npx playwright test -c tests/perf/playwright.perf.config.ts)   # page timings, production build, e2e data kept
```
