# Expenses V1 — requirements traceability (implementation)

Source: the 213 rows of the approved design `traceability.md` (Claude Design artifact "Expenses", Phase 7). Columns *Requirement* and *Production need* are copied from it; *Phase* is the implementation phase in PLAN.md; *Status* and *Evidence* are filled as work lands (status: ⬜ todo · 🟡 in progress · ✅ done with tests · ⛔ excluded from V1 · 🔒 externally unverified). Evidence names files and tests, never real financial data.

**Count: 212 requirements, not 213.** The design's `traceability.md` has 213 numbered rows. One of them, `FD-01` ("Distinction | Where shown"), is the column header of the *Financial distinctions* table in `deliverables.md` §13, turned into a row by mistake when the file was generated. It carries no requirement: the distinctions themselves are FD-02 … FD-10. It is therefore left out here, and this matrix holds all 212 real requirements (DECISIONS C-10).

| ID | Requirement | Production need | Phase | Status | Evidence |
|---|---|---|---|---|---|
| DEC-01 | Visual direction and design system approved | Implement as designed | 11 | ⬜ |  |
| DEC-02 | Day-for-day comparison of incomplete periods | Implement as designed | 11 | ⬜ |  |
| DEC-03 | Persistent À vérifier counter | Implement as designed | 11 | ⬜ |  |
| DEC-04 | Side panel for context and quick edit, pages for analyses and workflows, sheet or full screen on mobile | Implement as designed | 11 | ⬜ |  |
| DEC-05 | Strict privacy level | Implement as designed | 11 | 🟡 | Strict level: `Percent`/`Sensitive` masked in strict (`_ui/privacy.tsx`); charts/progress come with their components |
| DEC-06 | *Autres* always expandable and drillable | Implement as designed | 11 | ⬜ |  |
| DEC-07 | Single-key shortcuts disabled while typing, in forms, dialogs or sheets, during IME composition, with modifiers | Implement as designed | 11 | 🟡 | Shortcuts `h` and `g`→`t` ignore typing targets, forms, open dialogs, IME composition and modifier keys, desktop only, and can be turned off (`_ui/Shell.tsx`); E2E « h toggles it / never while typing »; `n` and `/` with the register (Phase 3) |
| DEC-08 | KPI count is not limited; adaptive grid | Implement as designed | 11 | ⬜ |  |
| DEC-09 | Privacy level persists across navigation, refresh and reopening; no flash at start-up | Implement as designed | 11 | 🟡 | Level and eye level stored in preferences and rendered by the server on `<html data-privacy>` (fixed: the constant now lives in a server-safe module — the E2E caught it missing from the server HTML); start-up behaviour last / hidden / visible; E2E asserts the server HTML |
| DEC-10 | Plain-text figures are covered by the privacy safety net | Implement as designed | 11 | 🟡 | Masked figures render no digits (no DOM text replacement needed); every figure must go through Amount/Percent/Sensitive — enforced by review, audit in Phase 11 |
| DEC-11 | Pace tick only on linear budgets; scheduled budgets project from bills; irregular budgets project from history when sufficient; each method labelled | Implement as designed | 11 | ⬜ |  |
| DEC-12 | Prototype shortcuts tracked as unfinished | Implement as designed | 11 | ⬜ |  |
| DEC-13 | Year-over-year availability depends on data coverage (≥ 90 % of days of the comparison period), not on elapsed time | Remaining period options (P1) | 11 | ⬜ |  |
| DEC-14 | Projections show the reference date of each declared balance; stale balances (> 7 days) reduce reliability, > 30 days flagged as unreliable | Implement as designed | 11 | ⬜ |  |
| DEC-15 | Shared prototype code split by concern (no oversized shared file) | Implement as designed | 11 | ⬜ |  |
| DEC-16 | P14: an instalment purchase is one expense on the purchase date; each instalment is a settlement that reduces the commitment; by debit date the actual instalment debits appear on their own dates; financing interest and fees are separate expenses; nothing is counted twice | Implement as designed | 11 | 🟡 | Domain + DB done: `domain/accounting.ts` (expense with settlements + `installment_debt`, cancellation), `tests/unit/accounting.test.ts` « P14 »; UI pending |
| DEC-17 | Data coverage comes from imported statements, reconciliation, closed and validated months — never from days with transactions | Implement as designed | 11 | ⬜ |  |
| DEC-18 | Balance freshness thresholds (7 / 30 days) configurable | Implement as designed | 11 | ✅ | Freshness thresholds configurable with order validation (`preferences` schema refine + UI) |
| DEC-19 | Several allocation lines may share a category; they can be merged | Implement as designed | 11 | 🟡 | Domain + DB done: allocations aggregate per category (`accounting.test.ts` « several lines »), DB total check; editor UI Phase 3 |
| DEC-20 | Live loading of shared prototype files stays tracked until verified in the real artifact page | Implement as designed | 11 | ⬜ |  |
| DEC-21 | Personal → external receipt with a transaction: explicit choice (detach and keep, or delete), never preselected; recommendation shown only from evidence; impact on expenses, budgets, envelopes, reconciliation and closing for both options; a finalised external receipt is never linked to a personal transaction | Implement as designed | 11 | ⬜ |  |
| DEC-22 | Unknown branch: save the receipt as a draft (nothing discarded, no fictitious store); a draft creates no transaction and no price until finalised | Implement as designed | 11 | ⬜ |  |
| DEC-23 | Shared discount and rounding: deterministic largest-remainder allocation in agorot; allocated total always equals the receipt total | Implement as designed | 11 | 🟡 | Algorithm done: `domain/allocation.ts` + property tests; receipt use Phase 6 |
| DEC-24 | Shopping baskets: each mode shows whole-basket coverage and completeness; complete baskets are ranked by cost, an incomplete basket is never ranked ahead of a complete one | Implement as designed | 11 | ⬜ |  |
| DEC-25 | P15 and P16 stay open (live loading unverified; camera and photo recognition simulated) | Real camera barcode scanning and receipt photo recognition (P16) | 11 | ⬜ |  |
| DEC-26 | Estimated balance is a derived indicator; the declared balance stays authoritative. Unknown accounts, missing debit dates and incomplete statement coverage make the estimate *partial* or *unreliable*, each gap explained; missing movements never counted as zero; a declaration is never overwritten by an estimate | Implement as designed | 11 | ⬜ |  |
| DEC-27 | Import rollback preserves later work: created vs enriched transactions, reconciliation links, later user edits (history or audit after the import), receipts and links attached later, closings affected; every conflict needs an explicit resolution; nothing independent deleted or overwritten | Implement as designed | 11 | ⬜ |  |
| DEC-28 | A month can close with explicitly acknowledged non-blocking warnings; acknowledgements kept in the closing snapshot and report; three states shown: *Clôturé et entièrement rapproché*, *Clôturé avec limites acquittées*, *À revalider*; critical accounting inconsistencies still block | Implement as designed | 11 | ⬜ |  |
| DEC-29 | Email delivery kinds: automatic initial, retry after failure (same idempotency key), explicit manual resend (new key, confirmation if already received), automatic delivery of a revised version; accidental duplicates (pending send, second automatic send) blocked and logged; explicit resend never prevented | Real email sending and recipient verification (P19, P27) | 11 | ⬜ |  |
| DEC-30 | P15, P16, P18–P22 stay documented; simulated or unverified functions are not presented as production-ready; P22 needs no UI | Implement as designed | 11 | ⬜ |  |
| DLV-01 | Information architecture and navigation map | Implement as designed | 11 | ⬜ |  |
| DLV-02 | Visual direction and design system | Implement as designed | 11 | ⬜ |  |
| DLV-03 | High-fidelity desktop designs | Implement as designed | 11 | ⬜ |  |
| DLV-04 | High-fidelity mobile designs | Complete string catalogue (P24) | 11 | ⬜ |  |
| DLV-05 | Responsive behaviour | Implement as designed | 11 | ⬜ |  |
| DLV-06 | Representative Hebrew RTL designs | Complete string catalogue (P24) | 11 | ⬜ |  |
| DLV-07 | Interactive prototypes of key journeys | Real email sending and recipient verification (P19, P27) | 11 | ⬜ |  |
| DLV-08 | Reusable components | Implement as designed | 11 | ⬜ |  |
| DLV-09 | Empty, loading, error and incomplete-data states | Implement as designed | 11 | ⬜ |  |
| DLV-10 | Printable monthly report | Real email sending and recipient verification (P19, P27) | 11 | ⬜ |  |
| ST-G-01 | Period selector | Remaining period options (P1) | 8 | ⬜ |  |
| ST-G-02 | Comparison with previous equivalent period and with same period last year | Implement as designed | 8 | ⬜ |  |
| ST-G-03 | Incomplete periods understandable | Implement as designed | 8 | ⬜ |  |
| ST-G-04 | Period kept across sub-tabs | Implement as designed | 8 | ⬜ |  |
| ST-G-05 | Purchase vs settlement perspective, always visible, including on mobile | Implement as designed | 8 | ⬜ |  |
| ST-G-06 | Unknown settlement dates shown separately, never as zero | Implement as designed | 8 | ⬜ |  |
| ST-G-07 | Budgets on calendar months | Implement as designed | 8 | ⬜ |  |
| ST-EX-01 | Gross and net | Implement as designed | 8 | ⬜ |  |
| ST-EX-02 | By category and subcategory | Implement as designed | 8 | ⬜ |  |
| ST-EX-03 | By merchant, store, payment method, account or card | Implement as designed | 8 | ⬜ |  |
| ST-EX-04 | Fixed vs variable, recurring vs one-off | Implement as designed | 8 | ⬜ |  |
| ST-EX-05 | Daily average, average purchase, transaction count | Implement as designed | 8 | ⬜ |  |
| ST-EX-06 | Evolution and comparisons | Implement as designed | 8 | ⬜ |  |
| ST-EX-07 | Personal consumption vs personally funded | Implement as designed | 8 | ⬜ |  |
| ST-EX-08 | Refunds and reimbursements | Implement as designed | 8 | ⬜ |  |
| ST-EX-09 | Heatmap | Implement as designed | 8 | ⬜ |  |
| ST-EX-10 | Drill-down from every KPI and segment | Implement as designed | 8 | ⬜ |  |
| ST-BU-01 | Budgets: budgeted, spent, remaining, %, daily allowance, end-of-month projection, overspend warnings, history | Implement as designed | 8 | ⬜ |  |
| ST-BU-02 | Category and subcategory levels | Implement as designed | 8 | ⬜ |  |
| ST-BU-03 | Envelopes: allocation, consumption, remaining, to return to the bank, carried forward, to savings at closing, three policies (savings by default) | Implement as designed | 8 | ⬜ |  |
| ST-BU-04 | Goals separate from budgets and envelopes | Implement as designed | 8 | ⬜ |  |
| ST-BU-05 | Concepts explained visually | Implement as designed | 8 | ⬜ |  |
| ST-BU-06 | Edit with date of application, kept history | Implement as designed | 8 | ⬜ |  |
| ST-FI-01 | Accounts: declared balance, date, history, outdated warning, easy update, no implied synchronisation | Implement as designed | 8 | ⬜ |  |
| ST-FI-02 | Declared vs projected balances | Implement as designed | 8 | ⬜ |  |
| ST-FI-03 | Cards: name, last digits, immediate or deferred, debit day, upcoming estimated debit, confirmed vs pending, linked account | Implement as designed | 8 | 🟡 | Card model (account, last4, immediate/deferred, debit day, history); upcoming debit estimate Phase 4 |
| ST-FI-04 | Loans: all 14 listed fields | Implement as designed | 8 | ⬜ |  |
| ST-FI-05 | Personal debts and receivables: amount, counterparty, outstanding, history | Implement as designed | 8 | ⬜ |  |
| ST-FI-06 | Instalment purchases | Implement as designed | 8 | ⬜ |  |
| ST-FI-07 | Savings: potential, allocated, actual, never interchangeable | Implement as designed | 8 | ⬜ |  |
| ST-FI-08 | KPIs: liquidity, debt, receivables, net position, monthly commitments, effort ratio, principal repaid, interest paid, savings evolution | Implement as designed | 8 | ⬜ |  |
| ST-TR-01 | Income, expenses, budget performance, savings, balances, debt, habits | Implement as designed | 8 | ⬜ |  |
| ST-TR-02 | Product prices | Implement as designed | 8 | ⬜ |  |
| ST-TR-03 | Personal inflation | Implement as designed | 8 | ⬜ |  |
| ST-TR-04 | Monthly and yearly comparisons | Implement as designed | 8 | ⬜ |  |
| ST-TR-05 | Missing or incomplete data distinguished | Implement as designed | 8 | ⬜ |  |
| ST-PR-01 | 3 / 6 / 12 months; optimistic, realistic and conservative scenarios | Implement as designed | 9 | ⬜ |  |
| ST-PR-02 | All listed inputs | Implement as designed | 9 | ⬜ |  |
| ST-PR-03 | All listed outputs, including the negative-balance period and payments freed when commitments end | Implement as designed | 9 | ⬜ |  |
| ST-PR-04 | Confirmed, known, estimated and missing distinguished | Implement as designed | 9 | ⬜ |  |
| ST-PR-05 | Assumptions inspectable | Implement as designed | 9 | ⬜ |  |
| ST-PR-06 | Works with one month of data | Implement as designed | 9 | ⬜ |  |
| ST-PR-07 | Not presented as guaranteed; no what-if simulator | Implement as designed | 9 | ⬜ |  |
| ST-CA-01 | Date range (relative or absolute), perspective, filters, dimension (12), metric (5), visualisation | Implement as designed | 8 | ⬜ |  |
| ST-CA-02 | Save, edit, duplicate, delete | Implement as designed | 8 | ⬜ |  |
| ST-CA-03 | Pin to the Overview | Implement as designed | 8 | ⬜ |  |
| ST-CA-04 | No SQL, formulas or BI platform | Implement as designed | 8 | ⬜ |  |
| FD-02 | Income vs incoming | Implement as designed | 8 | 🟡 | Model done: `income` ≠ incoming cash measures (`accounting.ts`); UI pending |
| FD-03 | Expense vs outgoing | Implement as designed | 8 | 🟡 | Model done: `gross_expense` ≠ `external_cash`; UI pending |
| FD-04 | Gross vs net | Implement as designed | 8 | 🟡 | Model done: `totals().netExpense` = gross − refunds − reimbursements; UI pending |
| FD-05 | Consumption vs personally funded | Implement as designed | 8 | 🟡 | Model done: `consumption` vs `budget`/`gross_expense`, third-party funding; UI pending |
| FD-06 | Principal vs interest | Implement as designed | 8 | 🟡 | Model done: repayment components, CHECK `transactions_repayment_ck`; UI pending |
| FD-07 | Potential, allocated and actual savings | Implement as designed | 8 | ⬜ |  |
| FD-08 | Declared vs projected balances | Implement as designed | 8 | ⬜ |  |
| FD-09 | Confirmed, known, estimated and missing | Implement as designed | 8 | 🟡 | Model done: posting `certainty` confirmed/expected/unknown, confirmed-only totals; UI pending |
| FD-10 | Missing vs zero | Implement as designed | 8 | 🟡 | Model done: unknown dates stay null, unscheduled amounts explicit (`accounting.test.ts`); UI pending |
| TX-01 | Date ↓, group by day, expenses only by default; *Afficher les entrées* checkbox; separate toggle for transfers and non-budgetary operations | Implement as designed | 3 | ⬜ |  |
| TX-02 | All 15 filters (dates, amount, categories and subcategories, merchant, store, payment, account, card, type, nature, recurrence, settlement, reconciliation, text) | Implement as designed | 3 | ⬜ |  |
| TX-03 | Sorting by date, amount or category, both directions | Implement as designed | 3 | ⬜ |  |
| TX-04 | Grouping by day, week, month, category, merchant or none; collapsible groups; subtotals split by direction | Implement as designed | 3 | ⬜ |  |
| TX-05 | Saved views | Implement as designed | 3 | ⬜ |  |
| TX-06 | Bulk selection and editing with impact preview (budgets, closed month, skipped operations) | Implement as designed | 3 | ⬜ |  |
| TX-07 | Direction vs accounting nature | Implement as designed | 3 | 🟡 | Model done: kind vs direction (`accounting.ts`); UI Phase 3 |
| TX-08 | Detail panel: type and direction, amounts and dates, allocations, merchant and store, payment, account, card, receipt, refunds, loan/debt, reconciliation, recurrence, notes, history | Implement as designed | 3 | ⬜ |  |
| TX-09 | Actions: edit, duplicate, delete with impact, create favourite, link receipt, link refund, reconcile (entry point), change allocations | Implement as designed | 3 | ⬜ |  |
| TX-10 | Quick add: 14 operation types with contextual fields, configurable defaults, account and card, transaction and settlement dates, advanced fields folded (fixed/variable, recurrence, notes, instalments, allocations, envelope, loan link), litres × price, cash rounding, detail lines, receipt entry points | Implement as designed | 3 | ⬜ |  |
| TX-11 | Accounting flows: expense, income, transfer, refund, reimbursement (received or expected), loan disbursement, loan repayment (principal/interest/fees validated), personal debt, receivable, instalment purchase, third-party purchase, envelope purchase by card → *À remettre sur le compte* | Implement as designed | 3 | 🟡 | Model + service done for all kinds (`server/transactions.ts`, tests); quick-add forms Phase 3 |
| TX-12 | Category allocation editor: total, allocated, remaining, add/edit/remove, invalid states, confirmation blocked when inconsistent, still one operation | Implement as designed | 3 | ⬜ |  |
| TX-13 | Favourites: created from a transaction, during entry or in Settings; fields chosen; edit, duplicate, reorder, delete; shown in quick add; prefill only, always confirmed; never reuse date, settlement, receipt or reconciliation | Implement as designed | 3 | ⬜ |  |
| TX-14 | Recurring operations: upcoming, awaiting, confirmed, ignored; list and calendar; confirm (with adjustment, this time or the rule), adjust, ignore, match with similarity reasons; forecasts never mixed with transactions | Implement as designed | 3 | ⬜ |  |
| TX-15 | Cross-module navigation: period, perspective and filters preserved, context explained, return restores the origin (sub-tab, period, panel, scroll) | Implement as designed | 3 | ⬜ |  |
| TX-16 | States: empty, no match, loading, error, incomplete (unknown settlement, missing category, expected reimbursement) | Implement as designed | 3 | ⬜ |  |
| CM-01 | Three sub-tabs: Magasins, Produits, Liste de courses | Implement as designed | 6 | ⬜ |  |
| CM-02 | Merchant ≠ store; consolidated merchant analysis and branch analysis | Implement as designed | 6 | 🟡 | Merchant ≠ store in the model (DB FK store→merchant, transaction store⇒merchant); analyses Phase 6/8 |
| CM-03 | Merchant search and filters (name, alias, store, type, physical/online), sort | Implement as designed | 6 | 🟡 | Settings search over merchant name, aliases, stores and addresses (`MerchantsView.tsx`); Commerce filters and sort in Phase 6 |
| CM-04 | Aliases (statement labels, Hebrew included) | Complete string catalogue (P24) | 6 | 🟡 | Aliases, Hebrew included (`findMerchantByName`, unique alias key); statement matching Phase 7 |
| CM-05 | Physical and online stores | Implement as designed | 6 | 🟡 | Physical / online stores (+ address); store pages Phase 6 |
| CM-06 | Personal spending, transaction history, purchase frequency, average purchase, stores, products observed, receipt history, spending evolution, links to transactions | Implement as designed | 6 | ⬜ |  |
| CM-07 | Transaction attached to the merchant only; no fictitious store for an unknown branch | Implement as designed | 6 | 🟡 | No fictitious store: service and editor refuse « inconnu / unknown / לא ידוע » names; transactions may reference the merchant only; E2E |
| CM-08 | A receipt always identifies a store | Implement as designed | 6 | ⬜ |  |
| CM-09 | Catalogue: name, barcode, aisle, product category, default expense category, merchant and store filters, size, unit price per kg / L / unit, freshness, equivalence groups, saved views | Implement as designed | 6 | ⬜ |  |
| CM-10 | Products independent of stores; one identity and history across stores | Implement as designed | 6 | ⬜ |  |
| CM-11 | Product detail: info, latest price by store, merchant comparison, best comparable recent price, last non-promotional price, latest paid price, historical minimum, weighted average, price chart, observations, receipt sources, quantities bought, personal spending | Implement as designed | 6 | ⬜ |  |
| CM-12 | Each observation shows store, date, promotion; historical ≠ current; no availability claim | Implement as designed | 6 | ⬜ |  |
| CM-13 | Receipts: list, create, edit, detail; manual, barcode (simulated camera), photo recognition (simulated) with manual review; store selection, product identification or creation, quantity, unit price, discounts, totals, allocations | Real camera barcode scanning and receipt photo recognition (P16) | 6 | ⬜ |  |
| CM-14 | Three receipt types, personal by default, consequences shown at creation and in the detail | Implement as designed | 6 | ⬜ |  |
| CM-15 | External receipts: prices only, no transaction, nothing personal; their prices have the same weight | Implement as designed | 6 | ⬜ |  |
| CM-16 | Changing a receipt type: impact preview + explicit confirmation | Implement as designed | 6 | ⬜ |  |
| CM-17 | Allocation from product categories, unknown products take the receipt default, manual override, discounts, rounding, remaining amount, validation errors | Implement as designed | 6 | ⬜ |  |
| CM-18 | Global discount and rounding spread consistently | Implement as designed | 6 | ⬜ |  |
| CM-19 | One receipt = one transaction; historical allocations frozen when a product's default changes | Implement as designed | 6 | ⬜ |  |
| CM-20 | Receipt ↔ existing transaction matching (no duplicate) | Implement as designed | 6 | ⬜ |  |
| CM-21 | Equivalence groups: create, select, edit, remove, compare, add to list; not duplicates | Implement as designed | 6 | ⬜ |  |
| CM-22 | Duplicates: side by side, barcode and details, receipt counts, price history, merge preview, confirmation, rejection, rejected list with reset | Implement as designed | 6 | ⬜ |  |
| CM-23 | Price freshness thresholds configurable (30 / 90 days) | Implement as designed | 6 | ⬜ |  |
| CM-24 | Original vs effective unit price, discount, promotion conditions and validity (never invented) | Implement as designed | 6 | ⬜ |  |
| CM-25 | Shopping list: products and groups, quantities, check/uncheck, group by store or aisle, edit, estimated totals, missing price indicators | Implement as designed | 6 | ⬜ |  |
| CM-26 | Three modes (single store, balanced by default, lowest price); max stores, favourite and excluded stores, minimum saving, maximum price age; three price references (non-promotional by default) | Implement as designed | 6 | ⬜ |  |
| CM-27 | Valid promotions only when confirmed (known end date) and conditions met | Implement as designed | 6 | ⬜ |  |
| CM-28 | Basket cost, savings, store distribution, coverage; a missing price never counts as 0; incomplete plans flagged; modes compared on common items | Implement as designed | 6 | ⬜ |  |
| CM-29 | No route, distance or transport cost | Implement as designed | 6 | ⬜ |  |
| CM-30 | Cross-module links: merchant ↔ transactions, store ↔ receipts, receipt ↔ transaction, line → product, observation → receipt, list item → product, product spending → personal purchases; filters, dates, scroll and origin restored | Implement as designed | 6 | ⬜ |  |
| CM-31 | External receipts never in personal drill-downs | Implement as designed | 6 | ⬜ |  |
| CM-32 | States: empty, no match, loading, error, incomplete (unidentified lines, total mismatch, missing prices) | Implement as designed | 6 | ⬜ |  |
| FW-01 | Accounts: create, configure (liquidity inclusion), deactivate; declared balance with effective date; history kept; correction without erasing the old value; last update; stale or missing balances; several cards per account | Implement as designed | 4/7/10 | ⬜ |  |
| FW-02 | Declared vs estimated vs projected balances, clearly labelled; no bank sync, no computed balance replaces a declaration | Implement as designed | 4/7/10 | ⬜ |  |
| FW-03 | Bank loan: initial and outstanding principal, lender, dates, monthly payment, fixed or variable rate, Prime + margin, effective rate, rate history, repayment history with principal / interest / fees, outstanding reconciliation, last update | Implement as designed | 4/7/10 | ⬜ |  |
| FW-04 | Record a repayment with impact preview (split validated against the debited amount); reconcile the outstanding balance with a documented gap; no authoritative amortisation schedule; projection estimates labelled | Implement as designed | 4/7/10 | ⬜ |  |
| FW-05 | Personal debts and receivables: create, record repayments, confirm the balance (documented adjustment) | Implement as designed | 4/7/10 | ⬜ |  |
| FW-06 | Instalment purchases (P14 preserved): purchase counted once, instalments settle on their debit dates, commitment reduced, fees separate, no double counting | Implement as designed | 4/7/10 | 🟡 | Domain + DB done (see DEC-16); commitment screens Phase 4 |
| FW-07 | Statement import, CSV and XLSX, 11 stages (file, account, period, columns, preview, classification, existing matches, reconciliation results, impact, confirmation, summary) | Real CSV / XLSX parsing, encodings, bank formats (P18), keep source lines (P20) | 4/7/10 | ⬜ |  |
| FW-08 | Existing, new, ambiguous, duplicate lines, internal transfers, card settlements, loan repayments, refunds, ignored lines distinguished; source kept on each transaction; re-import creates no duplicate (fingerprints) | Implement as designed | 4/7/10 | ⬜ |  |
| FW-09 | Side-by-side reconciliation: line, original source, transaction, criteria, differences, proposed enrichments, alternatives; confirm, reject (remembered), choose another, create, ignore, later; same date and amount never assumed duplicate; verified information never overwritten silently; receipts and allocations preserved | Implement as designed | 4/7/10 | ⬜ |  |
| FW-10 | One purchase matched to several instalment settlements; card statement total reconciled with the bank debit without recounting purchases | Implement as designed | 4/7/10 | ⬜ |  |
| FW-11 | Import history: date, account, period, original file, lines, matched, created, ignored, unresolved, status, corrections; inspect; rollback with impact preview | Implement as designed | 4/7/10 | ⬜ |  |
| FW-12 | À vérifier: all listed issue types with severity, explanation, affected records, suggested resolution, direct navigation, resolve or acknowledge; critical items always visible; no global score | Implement as designed | 4/7/10 | ⬜ |  |
| FW-13 | Deterministic learning: confirmed aliases, accepted rules, rejected matches, rejected product duplicates; inspectable, editable, disableable, reversible; single corrections never generalised | Implement as designed | 4/7/10 | ⬜ |  |
| FW-14 | Monthly closing: 16 steps, progress, direct links, blocking vs acknowledgeable, envelope closing (policies, virtual allocation, idempotent), summary, notes, confirmation, report, email | Real email sending and recipient verification (P19, P27) | 4/7/10 | ⬜ |  |
| FW-15 | Closing states (open, in progress, closed, requires revalidation); closed month editable; changes listed with their source; revalidation workflow; earlier reports kept | Implement as designed | 4/7/10 | ⬜ |  |
| FW-16 | Reports: month, version, date, closing status, current or superseded, download, email status, resend; revised closing = new version; delivery states; failure never invalidates the closing; duplicates prevented; verified recipient, automatic and revised delivery, secure link by default, attachment only with explicit opt-in | Real email sending and recipient verification (P19, P27) | 4/7/10 | ⬜ |  |
| FW-17 | External Claude-assisted corrections: origin visible in history, what changed, resulting anomalies, revalidation, closing notes; no chatbot | Production CLI for Claude-assisted reviews (P22) | 4/7/10 | ⬜ |  |
| FW-18 | Financial modification history: date and time, source, record, before → after, reason, affected closing periods; privacy levels respected | Implement as designed | 4/7/10 | ⬜ |  |
| SET-01 | Navigation: nine groups, collapsible, searchable (titles, descriptions, keywords), breadcrumbs, contextual explanations, consistent *Annuler / Enregistrer* bar, unsaved-change warning on navigation, inline validation, desktop sidebar and mobile list | Implement as designed | 2+ | ✅ | Nine-group registry (`registry.ts`, groups listed as their pages land — S-05), collapsible groups, search on titles/descriptions/keywords/group names (`SettingsNav.tsx`), breadcrumbs + icon + kind tag (`StHead.tsx`), sticky Annuler/Enregistrer bar + unsaved-change dialog on in-app navigation and tab close (`common.tsx` `SaveBar`/`useUnsavedGuard`), inline validation, desktop sidebar / mobile list-first with back link (`SettingsFrame.tsx`); E2E `tests/e2e/settings.spec.ts` (desktop + mobile, DB asserted) (unsaved dialog, mobile list); remaining groups arrive with their phases |
| SET-02 | Change kinds distinguished: configuration, derived calculation setting, reference data correction, sensitive operation (tag with definition on every page) | Implement as designed | 2+ | ✅ | Change-kind tag with icon and definition tooltip on every page and in the hub (`StHead.tsx` `KindTag`), FR/EN/HE definitions from design `SKINDS` |
| SET-03 | General: language FR (default) / EN / HE, light / dark / system theme, density, decimals, default and persisted privacy level, entry defaults (type, payment method, account, category), register grouping, sorting, financial perspective (transaction date by default), collapsible sections, keyboard shortcuts, balance and price freshness, reset per section and globally | Complete string catalogue (P24) | 2+ | ✅ | `domain/preferences.ts` v2 (design GEN_DEF: eye level + start-up behaviour, decimals auto/always, shortcuts on/off, sections mode, freshness with order rules), upgrade from v1, deep-merged updates, per-section and global reset (`replacePreferenceSections`); `GeneralView.tsx` auto-saves each change with a toast; tests `references.test.ts` « preferences »; E2E `tests/e2e/settings.spec.ts` (desktop + mobile, DB asserted) |
| SET-04 | Dashboard: widget catalogue, visibility, order, KPI selection (6 by default, no maximum), pinned analyses (pin, edit, unpin), reset; critical alerts always shown; same preferences as the Overview *Personnaliser* mode | Implement as designed | 2+ | ⬜ |  |
| SET-05 | Categories: create categories and subcategories (2 levels max), income and expense, names, icons, reorder, archive, reactivate, usage and related transactions, default fixed / variable and recurring proposal; no essential / non-essential in V1 | Implement as designed | 2+ | ✅ | 2 levels, income/expense, the design's 24 icons, reorder, archive (cascades to sub-categories) / reactivate (not under an archived parent), usage (transactions + total, parent includes children), default nature (sub-category may inherit) + recurring; editor pages `/settings/categories/new|[id]` (type and level fixed after creation); E2E `tests/e2e/settings.spec.ts` (desktop + mobile, DB asserted); links from usage to the register come in Phase 3 (S-07) |
| SET-06 | Category merge: preview of transactions, allocation lines, product defaults, merchant defaults, rules, favourites, recurring rules, budgets (sum or keep, effective month), envelopes, goals, saved views, subcategories, closed months; explicit confirmation; totals verified unchanged (no double counting) | Implement as designed | 2+ | 🟡 | Merge dialog with impact table (transactions, allocation lines, shared splits, months, merchant defaults, sub-categories moved or joined, closed months), reason, explicit checkbox; same kind and level only; stale check; totals verified — `mergeCategories`, E2E `tests/e2e/settings.spec.ts` (desktop + mobile, DB asserted); preview rows for rules/favourites/recurring/budgets/envelopes/goals/views are added as those entities land (Phases 3–8) |
| SET-07 | Merchants and stores: create, edit, aliases (unique), default category, physical and online stores, addresses, archive, merge merchants, merge stores, move a store to another merchant, duplicate review; receipts, observations, products and history preserved; no fictitious store for an unknown branch | Implement as designed | 2+ | ✅ | Merchant editor (name, type, online, default category, aliases unique per owner, saved in one transaction — `saveMerchant`; rename keeps the old name as alias), store editor (physical needs address; no fictitious store), archive (stores follow, restored together), merge merchants (clashing stores renamed), merge stores (same merchant only), move store (name clash refused), duplicate review with remembered dismissals (`domain/duplicates.ts`), search over names/aliases/stores/addresses — `server/merchants.ts`, `MerchantsView.tsx`, `MerchantEditor.tsx`, unit + PGlite tests, E2E `tests/e2e/settings.spec.ts` (desktop + mobile, DB asserted); receipts/observations rows join the impact previews in Phase 6 |
| SET-08 | Accounts, cards, payment methods: current, cash, savings, Cibus, joint; cards with account, immediate or deferred debit and day; other payment methods; default payment method and account; archive without losing history (blocked while active cards remain); last four digits only, no credentials | Implement as designed | 2+ | ✅ | Accounts (type, institution, last 4 digits only, liquidity), cards (account, required last 4, immediate/deferred with day 1–28, versioned by effective month — S-02), other payment methods (Bit, PayBox; no full number), default payment method and account, archive (account blocked while active cards remain; defaults fall back to cash / none) — `server/accounts.ts`, `AccountsView.tsx`, tests, E2E `tests/e2e/settings.spec.ts` (desktop + mobile, DB asserted); declared balances Phase 4 (S-06) |
| SET-09 | Budgets, envelopes, goals: versions with effective month (current default, next, custom), history, retroactive change on a closed month shows impact and triggers revalidation; envelope allocation and three closing policies (savings default); virtual allocation vs real transfer; goals; single general savings | Implement as designed | 2+ | ⬜ |  |
| SET-10 | Commitments: loans, debts, receivables, instalments, counterparties, fixed or variable rates, Prime history and margin, repayment settings, expected end dates, edit and archive (history kept), Phase 5 pages reused; no amortisation engine or simulator | Implement as designed | 2+ | ⬜ |  |
| SET-11 | Recurring rules (P13): create, edit (version from an effective date), enable / disable, archive, duplicate, fixed or variable amount, weekly / monthly / every 2 months / quarterly / annual / custom interval, start and end, next occurrence, account or card, category, merchant; preview before saving; four distinct actions (edit rule, adjust one occurrence, confirm, match); forecasts only | Implement as designed | 2+ | ⬜ |  |
| SET-12 | Favourites: create, edit, duplicate, reorder, delete, retained fields, preview of the prefilled transaction; amount off by default; dates, receipts, reconciliation never retained; confirmation always required; same list as quick add | Implement as designed | 2+ | ⬜ |  |
| SET-13 | Automation: aliases, categorisation rules, rejected product duplicates, rejected reconciliation matches, rejected suggestions; type, criteria, behaviour, date, origin, state, history; edit, enable, disable, delete, reset remembered decisions, suspend categories; disable vs delete explained; broad criteria need an impact check and explicit confirmation; history never modified; no autonomous AI | Implement as designed | 2+ | ⬜ |  |
| SET-14 | Products and shopping: product categories, aisles, product default expense categories, groups and duplicates (Phase 4 flows), price freshness, favourite and excluded stores, maximum stores, minimum saving, maximum price age, default mode (balanced) and price reference (non-promotional); personal and external observations equal (fixed rule) | Implement as designed | 2+ | ⬜ |  |
| SET-15 | Saved views: transactions, custom analyses, products, Commerce receipts; open, rename, edit period, duplicate, delete, pin / unpin analyses; relative vs absolute ranges; archived or merged references explained | Implement as designed | 2+ | ⬜ |  |
| SET-16 | Projections: horizon, default scenario, optimistic / realistic / conservative assumptions with their effect, variable expense base, partial months, one-off exclusion, balance freshness link; actual data verified unchanged; no what-if simulator | Implement as designed | 2+ | ⬜ |  |
| SET-17 | Data administration hub: import, history, coverage, reconciliation, unresolved items, duplicates, bulk edits, merges, closings, history, quality | Implement as designed | 2+ | ⬜ |  |
| SET-18 | Bulk recategorisation: selection, target, preview (records, amounts by month and category, history, closed months, operations left untouched with reasons), confirmation, audit | Implement as designed | 2+ | ⬜ |  |
| SET-19 | Modification history: filters by date, record type, financial period, operation, source (manual, import, reconciliation, script, Claude-assisted); before → after; reason; closing state of affected months; privacy respected (amounts in text masked too); links to records that exist; deleted records remain understandable | Production CLI for Claude-assisted reviews (P22) | 2+ | ⬜ |  |
| SET-20 | Exports: full JSON (financial, commercial, configuration, history, imports, reconciliation, audit, closing and report metadata), filtered CSV / XLSX (transactions, analyses, products, price observations); exact contents, columns, row count, filters, period, perspective; excludes other users, secrets and credentials; sensitivity warning and confirmation; CSV and JSON generated, XLSX simulated | Real CSV / XLSX parsing, encodings, bank formats (P18), keep source lines (P20) | 2+ | ⬜ |  |
| SET-21 | Reports and email: archive with current and superseded versions, download, recipient change with verification states, automatic sending after closing, revised versions, secure link or explicit attachment opt-in with confidentiality explanation, delivery history, retry, explicit resend; settings never modify existing reports | Real email sending and recipient verification (P19, P27) | 2+ | ⬜ |  |
| OTH-01 | Deterministic learning administration (§10) | Implement as designed | 11 | ⬜ |  |
| OTH-02 | Monthly PDF report template (§9) | Implement as designed | 11 | ⬜ |  |
| OTH-03 | Settings (§11) | Implement as designed | 11 | ⬜ |  |
| EXC-01 | Automatic bank synchronization | Do not implement in V1 | — | ⛔ |  |
| EXC-02 | Direct bank authentication | Do not implement in V1 | — | ⛔ |  |
| EXC-03 | Automatically maintained authoritative bank balances | Do not implement in V1 | — | ⛔ |  |
| EXC-04 | Autonomous financial AI | Do not implement in V1 | — | ⛔ |  |
| EXC-05 | Shared household accounts | Do not implement in V1 | — | ⛔ |  |
| EXC-06 | Essential versus non-essential expense classification | Do not implement in V1 | — | ⛔ |  |
| EXC-07 | Individual savings projects | Do not implement in V1 | — | ⛔ |  |
| EXC-08 | Full automatic loan amortization engine | Do not implement in V1 | — | ⛔ |  |
| EXC-09 | What-if financial simulator | Do not implement in V1 | — | ⛔ |  |
| EXC-10 | Custom SQL queries | Do not implement in V1 | — | ⛔ |  |
| EXC-11 | Custom KPI formula builder | Do not implement in V1 | — | ⛔ |  |
| EXC-12 | Free-form dashboard builder | Do not implement in V1 | — | ⛔ |  |
| EXC-13 | Geographic shopping route optimization | Do not implement in V1 | — | ⛔ |  |
| EXC-14 | Transportation cost optimization | Do not implement in V1 | — | ⛔ |  |
| P7-01 | Final corrections: explicit receipt type-change decision test | Implement as designed | 11 | ⬜ |  |
| P7-02 | Historical budget configurations in charts, comparisons, indicators, envelopes (P26) | Persist budget versions; compute per month | 11 | ⬜ |  |
| P7-03 | Mobile Save / Cancel bar: above tab bar, safe areas, keyboard, small screens, RTL | Use visualViewport for the keyboard edge on real devices | 11 | ⬜ |  |
| P7-04 | Saved receipt views as an explicit reusable component | Implement as designed | 11 | ⬜ |  |
| P7-05 | French default, English, Hebrew RTL switching | Complete string catalogue (P24) | 11 | 🟡 | FR (default) / EN / HE for every V1 string, prototype FR-only strings translated (design U6) — `i18n/v1/*`; RTL via `dir` on `<html>`, checked in E2E and screenshots; full audit Phase 11 |
| P7-06 | Responsive 320 / 375 / 390 / 768 / 1024 / 1440 | Live breakpoints (P29) | 11 | ⬜ |  |
| P7-07 | Light and dark themes, contrast ≥ 4.5:1 for text tokens | Implement tokens as given | 11 | 🟡 | Light / dark / system themes from the design tokens, checked on Settings screenshots; contrast audit Phase 11 |
| P7-08 | Privacy (visible, standard, strict) incl. chart tooltips, accessible names, toasts, persistence, no boot flash | Privacy is visual only, not authorization | 11 | ⬜ |  |
| P7-09 | Accessibility: names, labels, dialog focus, errors, reduced motion, shortcuts guard | Declare attributes in components; manual screen-reader testing | 11 | ⬜ |  |
| P7-10 | Empty, loading, error, incomplete states (27) | Implement each state | 11 | ⬜ |  |
| P7-11 | Printable monthly report A4 FR / EN / HE, two representative reports | Server-side PDF generation from the stored snapshot | 11 | ⬜ |  |
| P7-12 | Report emails: initial, revised, secure link, attachment; no amount in subject | Real email delivery (P19) | 11 | ⬜ |  |
