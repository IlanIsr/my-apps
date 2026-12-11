# Expenses V1 — Phase 12.7: real-data acceptance corrections

Traceability of the findings of the user's first acceptance campaign on real data (REAL-001 … REAL-047). No real figure, date, merchant or identifier here: the actual-data verification is in the protected folder. Statuses: **done** (implemented, tested), **partial** (see the limitation), **proposal** (needs the user's approval before any change to the real data or to the model), **kept** (approved limitation), **todo**.

Shared causes:

- **C1 — a balance asked for a day before its first declaration.** The outstanding of a loan was « latest declaration + movements after it », and, when no declaration applied yet, the bare sum of the recorded movements — a negative number for a loan known only by some repayments. A past period asks for the period's last day (D-025), so the statistics showed it while the loan pages (today) did not. → REAL-006, REAL-008.
- **C2 — unknown shown as zero.** Several figures were computed with `?? 0` over information that is not there (a repayment's split, a rate, an allocation). → REAL-009, REAL-014, REAL-016, REAL-019, REAL-010, REAL-021.
- **C3 — the model records no repayment without its split.** A repayment is principal + interest + fees = payment (database rule). One whose split is unknown stays a pending statement line; nothing linked it to its loan. → REAL-009, REAL-014, REAL-036.
- **C4 — a control that navigates by program gave no sign of it, and independent reads were asked one after another.** → REAL-002.
- **C5 — one presentation rule written screen by screen** (inner spacing, toolbar heights, section heads, counts, text direction). → REAL-013, REAL-030, REAL-038, REAL-040, REAL-041.

## Matrix

Classes: **defect**, **investigation**, **approved limit**, **UI**, **extension** (of another finding). « Evidence »: *test* = automated regression test; *real* = checked on the local real-data application (figures and screenshots in the protected folder); *journey* = Playwright on the synthetic `e2e` branch. « Approval »: what waited for, or still waits for, the user (proposals P-1 … P-8 and their decisions below).

| ID | Class | Cause / conclusion | Status | Where | Regression test | Evidence | Limit · approval |
|---|---|---|---|---|---|---|---|
| REAL-001 | defect | Local launcher started on an IP literal | done | `scripts/legacy-migration/dev-real*.mjs` | `tests/unit/dev-real.test.ts` | test, real | — |
| REAL-002 | defect | C4 | done | `_ui/navigation.ts` `useAppRouter` (every V1 view), `NavigationProgress` (content marked as refreshing, duplicate navigation ignored), `MonthNav`; grouped reads in `server/stats.ts` and `server/projections.ts` | existing statistics / projection suites (same figures) | real (timings, private), journey | Timings are local development figures; no production measurement exists |
| REAL-003 | approved rule + config | Statements were required from the day each source was added; an imported statement never makes earlier days « required » (D-018 / D-021, kept) | done | Imports › coverage (explanation, prefill); requirement start set to the first day of the past year for the two sources with statements (D-045); accounts without statements named beside the coverage | `tests/unit/acceptance-coverage.test.ts`, `tests/integration/acceptance-history.test.ts` | test, real | Closing a past month that holds unresolvable pending lines: **P-8** |
| REAL-004 | defect | A source's cell and the month's total used two different status orders | done | `domain/imports/coverage.ts` `sourceStatus` | `acceptance-coverage.test.ts` | test, real | — |
| REAL-005 | defect | « Upcoming » listed the planned operations only | done | `server/projections.ts` `upcomingFlows`, Overview widget | `tests/integration/projections.test.ts` | test, real | — |
| REAL-006 | defect (blocking) | C1 | done | `domain/commitments.ts` `outstandingAt` — one rule for every screen, report and projection | `tests/unit/commitments.test.ts`, `tests/integration/acceptance-finances.test.ts` | test, real | — |
| REAL-007 | UI | Forward-looking widgets do not follow the period, without saying so | done | Overview: « today · not the period » tag | — | real | — |
| REAL-008 | defect | C1 + a fixed « today » wording on a screen that shows the period's last day | done | `financesView.asOf`, Finance screen note, basis of each outstanding | `acceptance-finances.test.ts` | test, real | — |
| REAL-009 | defect + model limit | C2, C3 | done (D-046, reassessed 2026-12-10) | A confirmed debit identified as the loan's payment is a real repayment with its split unknown: its cash moves once, nothing is an expense or leaves the outstanding (upper bound shown), the split is completed on the same operation; loan page, Finance tiles; closing: an acknowledged limitation | `tests/integration/acceptance-loan-payments.test.ts`, `acceptance-finances.test.ts`, `tests/unit/commitments.test.ts` | test, real (screens load; attaching is the user's action) | An attached payment enters the ledger's cash postings only once completed, and blocks its month's closing like any pending line (D-045) |
| REAL-010 | defect | C2: null on some screens, 0 on others | done | `domain/savings.ts` `allocatedAt`, every screen | `tests/unit/savings.test.ts`, `acceptance-budgets.test.ts` | test, real | Closing snapshot and reports keep their frozen figure |
| REAL-011 | data gap + wording | No reference-rate row was recorded by the migration; duplicated wording fixed | done (D-044, P-1) | Shared reference-rate history recorded from the earliest loan's start, each change on its official date with its source | — (data; `effectiveRate` already tested) | real (private cross-check with the lender's documented rates) | One documented date differs from the official one by two days: reported, not adjusted. Automatic synchronisation: backlog |
| REAL-012 | defect (presentation) | The plan's count was the number of recorded instalments | done | `installmentEvidence`, list / detail / settings | `tests/unit/commitments.test.ts` | test, real | — |
| REAL-013 | UI | C5: per-row inline paddings; rows of an edge-to-edge section touched its border | done | `v1.css` `.cm-flush` (rows, sentences, first / last table cells take the card's token spacing), `Section` | — | real, journey (visual) | Plain cards not converted to `Section` keep their own spacing |
| REAL-014 | extension of REAL-009 | Same cause | done (D-046) | as REAL-009 | as REAL-009 | test, real | as REAL-009 |
| REAL-015 | approved decision + UI | No income rule was created by the migration (approved); the screen showed zeros | done | `no-planned-income` notice, « not planned » rows | `tests/unit/projection.test.ts` | test, real | No rule is created automatically |
| REAL-016 | defect | C2: unknown rate treated as no interest | done | `domain/projection/engine.ts` | `tests/unit/projection.test.ts` | test, real | — |
| REAL-017 | investigation | Not a date, recurrence or time-zone defect: the estimate was a planned operation paid by a deferred card on its debit day, so its debit fell one cycle later | done (D-044, P-3) | The rule's payment means (data); projection unchanged in code | — (data) | real: the projected schedule month by month and its total, checked by the read-only verification | Provisional representation unchanged: still an estimate, never an operation |
| REAL-018 | investigation | The estimate averages the months that are « usable » (D-020), now listed with their coverage; debits of card purchases absent from the card's own statement were counted beside the documented bill | done (explanation, flag) | Projections: months used, `unverified-card-debits` | `tests/unit/projection.test.ts` | test, real | **P-5**; methodology unchanged |
| REAL-019 | defect | C2: an allocation never set shown as 0 with a full bar | done | `envelopeMonthView.unset` / `reason` | `acceptance-budgets.test.ts` | test, real | — |
| REAL-020 | UI | — | done | Budgets › cash to return: totals, per envelope, confirmed bulk action | — | real | Marking still creates no movement |
| REAL-021 | extension of REAL-010 | Same cause | done | as REAL-010 | as REAL-010 | test, real | — |
| REAL-022 | defect | Two layout classes on one element stacked the header | done | `_ui/MonthNav.tsx` | — | real, journey | — |
| REAL-023 | defect | Spending without category was dropped from the « without budget » total | done | `server/budgets.ts` | `acceptance-budgets.test.ts` | test, real | — |
| REAL-024 | defect | An envelope was invisible before its first version, even with operations filed under it | done | `envelopeMonthView.history` | `acceptance-budgets.test.ts` | test, real | No allocation is rebuilt for those months |
| REAL-025 | wording | — | done | Cash savings goal: « calculated » | — | real | — |
| REAL-026 | UI | Each alert took a card of its own | done | `ReviewView` `rv-item` (one compact row) | — | real | — |
| REAL-027 | UI | Alerts did not say which period or source; their order moved | done | `QualityItem.context`, `sortItems` | `tests/unit/acceptance-review.test.ts` | test, real | — |
| REAL-028 | investigation + UI | No genuine discrepancy and no duplicate was found: every unexplained part is either statement lines of the card still waiting (movements the application cannot record yet, lines to decide) or amounts the imported statement does not list (instalments of plans older than the history) | done (classification shown) | `domain/quality.ts` `residualParts`, `server/quality.ts`, pending-line « debit day » filter | `acceptance-review.test.ts`, `tests/integration/acceptance-residuals.test.ts`, `tests/unit/import-pending.test.ts` | test, real (private classification) | Card cash withdrawals and other issuers stay in the backlog (approved); no expense is created |
| REAL-029 | defect | Links used a parameter the register does not read; alerts opened an unfiltered register | done | `operationHref`, `server/quality.ts` links with context | `tests/unit/operation-links.test.ts` | test, real | — |
| REAL-030 | defect | C5: `dir="auto"` set the box's direction, pushing a Hebrew name to the other side | done | `v1.css`: the box follows the interface, the text keeps its own direction | — | real (measured), journey (visual, Hebrew) | — |
| REAL-031 | defect | Merchant and store names concatenated even when identical | done | `domain/format.ts` `merchantStoreLabel` | `tests/unit/merchant-store-label.test.ts` | test, real | Entities untouched |
| REAL-032 | investigation | Two causes: the issuer's own broad classification, and one confirmed ordering defect in the one-time migration's private category map (a combined issuer label matched the wrong pattern first). Learned rules are not involved; the V1 import itself does not translate issuer categories | reported | — (one-time private configuration) | — | real (private counts) | **P-6**; nothing reclassified |
| REAL-033 | defect (wording) | The pending list reused the history's « import date » heading | done | Imports › pending lines | — | real | — |
| REAL-034 | UI | No filter on pending lines | done | `domain/imports/pending.ts`, filters in the URL | `tests/unit/import-pending.test.ts` | test, real | — |
| REAL-035 | UI | Coverage limited to the last six months | done | Imports › coverage `?cov=` | — | real | — |
| REAL-036 | defect (blocking) | The pending-line screen offered only the natures that need a category | done | `server/imports.ts` (`loan` with or without its split, transfer — on a card line a cash withdrawal, D-047 — refund), `PendingLineView` | `tests/integration/acceptance-reconciliation.test.ts`, `acceptance-loan-payments.test.ts` | test, real | Card bills of other issuers: backlog |
| REAL-037 | UI | No way back to the list, no next line | done | Pending line: back, rank, previous / next | `import-pending.test.ts` | test, real | — |
| REAL-038 | UI | C5: sections written as plain cards (incl. the observation first numbered UI-046) | done | `_ui/Section.tsx` (whole head toggles, count, tools); 38 plain cards of the statistics, commerce and import-detail screens converted | — | real, journey | A few plain cards without a head stay as they are |
| REAL-039 | UI | The import detail was a bare list | done | `domain/imports/detail.ts`, `ImportDetail` (search, status, nature read, dates, count, link to a waiting line or to its operation) | `tests/unit/import-detail.test.ts` | test, real | — |
| REAL-040 | UI | C5: the search field and the segmented control had their own heights | done | `v1.css` `--toolbar-h` (buttons, selects, inputs, search, segmented) | — | real (measured: one height per toolbar), journey (visual) | Selected-option style unchanged |
| REAL-041 | UI | No count of matching rows | done | Pending lines, import detail, receipts, products, merchants (`shownOf`); the register already showed « shown of total » | `import-detail.test.ts` | real | — |
| REAL-042 | extension of REAL-024 | The drawer did not show the envelope of an operation | done | `transactionDetailAction.envelope`, `DetailPanel` | `tests/unit/i18n-client-props.test.ts` | real | — |
| REAL-043 | UI | Raw history keys, unclear recurrence wording, misaligned footer | done | `DetailPanel` | `i18n-client-props.test.ts` | real | — |
| REAL-044 | wording | The page lists merchants | done | commerce texts (three languages) | journey | journey | — |
| REAL-045 | investigation + defect | Alias, merge preview, merge and duplicate suggestions exist; a merge conserved operations, stores, receipts, price observations and provenance, but left import rules and recurring rules on the merged merchant | done | `server/merchants.ts` `mergeMerchants` | `tests/integration/acceptance-merchants.test.ts` | test | Never automatic; nothing merged in the real data |
| REAL-046 | investigation (approved limit) | The model has the purchase unit, the content of one piece (in litres or kilograms) and the comparable unit; it has no number of items per package. A multipack normalises once its total content is entered; countable packs compare per package | reported | — | — | real (private counts) | Backlog candidate; nothing inferred from names |
| REAL-047 | defect | The closing's coverage step read « nothing to do » under unknown coverage | done | `domain/closing.ts` step 3 | `tests/unit/closing.test.ts` | test, real | — |

## Proposals and the user's decisions (2026-12-09)

Details, values and evidence are in the protected folder (`phase-12.7/`).

| | Subject | Decision | State |
|---|---|---|---|
| P-1 | Reference-rate history | approved, extended to the whole history since the earliest loan | applied (D-044) |
| P-2 | A payment attached to its loan before its split is known | approved (additive schema change); reworked 2026-12-10 | a real repayment with its split unknown (D-046); the November payment recorded after its identity was checked against the statement |
| P-3 | Estimated financing adjustment in its month | approved | applied, schedule verified (D-044) |
| P-4 | Statements required for the past year | approved for the bank account and its card; « final » rejected 2026-12-10 | applied; « Relevés exigés couverts », the month's own status and lines waiting shown, projection limits stated (D-045, D-049) |
| P-5 | Card purchases absent from their card's statement | corrections approved 2026-12-10 | applied through services: two paid by another person, two in cash, one mixed (its card part confirmed by the statement and merged); the probable duplicate not established — kept, reported (D-049) |
| P-6 | Issuer-category map | reclassification approved 2026-12-10 | the reviewed operations only, audited bulk edit, no rule learned; household appliances created in three languages (D-049) |
| P-7 | Traces of the local runs | approved | applied (D-044) |
| P-8 | Marking a past month « reviewed as incomplete history » | option B approved 2026-12-10 | implemented (D-048); active tracking starts in November; no month marked reviewed automatically |

## Found by the read-only verification

- No financial table of the real-data branch was written since the migration ended. Two non-financial traces exist, both from running the application locally: display preferences changed by my own clicks during visual checks (period selector, a section toggle), and the previous application's default categories created for the local user by its home page, which this branch still serves at `/`. The launcher now redirects those pages when started on the real-data branch (`realDataRedirects`, tested), and interaction checks are done on the synthetic environment only. Both traces were removed with the user's approval (P-7, D-044).

## Verification of the campaign (2026-12-09)

- Lint, type check, unit and in-memory integration tests: 88 files, 814 tests, green. Real-database integration tests on the isolated Neon `test` branch: 17, green. Production build check (`npx next build`): compiles.
- Playwright journeys on the synthetic `e2e` branch, desktop and phone: a full run found five failures — three presentation defects introduced by this campaign and fixed (a long section title did not wrap inside its head on a phone; the shopping list's head lost its phone layout to the new section-tools rule; an amount written as words widened its tile), and two journeys that measured too early (a date typed before the page was interactive — the journey now waits; a dialog measured during its opening). The three files concerned and the visual captures were then run again in full: green. The files that had passed were not run a second time after those three style fixes.
- Visual captures (desktop, phone, French / English / Hebrew, light / dark, privacy levels) taken on synthetic data and kept outside the repository; real-data screens checked by loading and reading them only.
- Read-only verification of the real-data branch: see « Found by the read-only verification » above; figures in the protected folder.

## After the user's decisions (2026-12-09)

The approved changes were applied to the real-data branch through the application's own services by a temporary script reading a private plan (`scripts/legacy-migration/apply-acceptance.ts`), after a dry run; a second run changes nothing. The read-only verification then distinguishes the authorised writes (preferences, reference rates, statement requirements, the estimate's rule, a line's loan) from any other: none other was found, and no financial table of the migration was written. Regression results of the final candidate are in the campaign's final report.

## Final campaign (2026-12-10)

| Item | Decision | Status | Evidence |
|---|---|---|---|
| D-046 loan payment without its split | approved | done; November's payment recorded on the real data after its identity was checked; other historical payments left as candidates | `acceptance-loan-payments.test.ts`, `acceptance-reconciliation.test.ts`, `closing.test.ts` |
| D-047 cash withdrawn with a card | approved (Trello fYn7OR8m) | done; November's withdrawal recorded; wizard, pending line and journey | `acceptance-withdrawals.test.ts`, `accounting.test.ts`, `e2e/imports.spec.ts` |
| D-048 active tracking, history reviewed | approved (option B) | done; active tracking from November | `acceptance-history-review.test.ts`, `e2e/history-review.spec.ts` |
| D-049 P-4 wording, mixed payment, third party, appliances | approved | done | `acceptance-mixed-payments.test.ts`, `acceptance-history-review.test.ts` (P-4) |
| Issuer's December and January exports | import approved | imported through the standard services after a dry run and an idempotency check on a disposable copy; ambiguous lines left waiting; pending authorisations not imported | private import report |
| Reference baseline | approved state recorded beside the 12.6 one | `verify-real.ts --baseline`: 23 / 23; `verify-acceptance.ts --expected`: 19 / 19 | private reports |

Figures, private labels and the before/after reconciliation are in the protected folder only.

## Final independent QA (2026-12-10)

| Id | Severity | Root cause | Status | Implementation | Evidence |
|---|---|---|---|---|---|
| QA-FINAL-01 | high | Start = declared + confirmed only; flows read after the reference date only (projection, account projection), loan payments skipped their own day: an expected movement due today or overdue was counted nowhere | done (D-050) | `domain/balances.ts` (`pendingPosition`, `projectBalance`), `domain/projection/engine.ts` (`Flow.due`, carried flows, `carried`, `overdue-movements`, `possibly-included`), `server/projections.ts`, `server/balances.ts`, wording fr/en/he | `tests/unit/balances.test.ts`, `tests/unit/projection.test.ts`, `tests/integration/acceptance-projection-due.test.ts`, `e2e/qa-final.spec.ts`; read-only check on the real data |
| QA-FINAL-02 | medium | The detail panel offered reconciliation from the payment method alone; a third-party purchase keeps its method and has no settlement | done (D-050) | `domain/imports/plan.ts` `statementReconcilable`, `server/imports.ts` `canReconcileWithStatement`, detail action and panel | `tests/unit/reconcilable.test.ts`, `acceptance-mixed-payments.test.ts`, `e2e/qa-final.spec.ts` |
| QA-FINAL-03 | medium | The projection view rendered no page head | done (D-050) | `ProjectionsView` with `PageHeader` | `e2e/qa-final.spec.ts` |
| QA-FINAL-05 | medium | The net expenses KPI sums the shared facts (a loan payment: interest and fees only, nothing when its split is unknown); its register's footer summed gross line amounts | done (D-051) | `domain/register.ts` (`RegisterLine.expense`, `Subtotals.expense` / `expenseUnknown`), `server/register.ts` (contribution from `factsOf`, category-restricted), register footer fr/en/he | `tests/unit/register.test.ts`, `tests/integration/acceptance-kpi-drill.test.ts`, `e2e/statistics.spec.ts`; read-only check on the real data |
| QA-FINAL-04 | nit | « de {mois} » without elision; the historical page reused the closing title | done (D-050) | `i18n/v1/fr-grammar.ts`, French dictionaries, `ClosingView` (review title and badge) | `tests/unit/fr-grammar.test.ts`, `e2e/history-review.spec.ts`, `e2e/zz-closing.spec.ts` |

## Phase 12 acceptance (2026-12-10)

Accepted by the Product Owner on 2026-12-10 — candidate `fbd0d84`, tag `expenses-v1-phase12-accepted` (D-052). Independent QA: eight scenarios validated after corrections, QA-FINAL-01 … 05 passed. Automated verification: 881 / 881 unit + integration, 17 / 17 real-database, lint, types, build, Playwright (complete campaign and targeted journeys, 0 failed), GitHub Actions green. Financial integrity: approved-state baseline 23 / 23, acceptance verification 19 / 19 (private reports). Non-blocking limitations are tracked in the backlog (D-052); the production cutover is prepared in `CUTOVER.md` and needs its own authorisation.
