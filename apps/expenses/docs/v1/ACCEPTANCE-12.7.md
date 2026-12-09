# Expenses V1 — Phase 12.7: real-data acceptance corrections

Traceability of the findings of the user's first acceptance campaign on real data (REAL-001 … REAL-047). No real figure, date, merchant or identifier here: the actual-data verification is in the protected folder. Statuses: **done** (implemented, tested), **partial** (see the limitation), **proposal** (needs the user's approval before any change to the real data or to the model), **kept** (approved limitation), **todo**.

Shared causes found so far:

- **C1 — a balance asked for a day before its first declaration.** The outstanding of a loan was « latest declaration + movements after it », and, when no declaration applied yet, the bare sum of the recorded movements — a negative number for a loan known only by some repayments. A past period asks for the period's last day (D-025), so the statistics showed it while the loan pages (today) did not. → REAL-006, REAL-008.
- **C2 — unknown shown as zero.** Several figures were computed with `?? 0` over information that is not there (a repayment's split, a rate, an allocation). → REAL-009, REAL-014, REAL-016, REAL-019, REAL-010, REAL-021.
- **C3 — the model records no repayment without its split.** A repayment is principal + interest + fees = payment (database rule). One whose split is unknown stays a pending statement line; nothing linked it to its loan. → REAL-009, REAL-014, REAL-036.

## Matrix

| ID | Class | Cause / conclusion | Status | Where | Regression test | Limit · approval |
|---|---|---|---|---|---|---|
| REAL-001 | defect | Local launcher started on an IP literal (see PROGRESS) | done | `scripts/legacy-migration/dev-real*.mjs` | `tests/unit/dev-real.test.ts` | — |
| REAL-006 | defect (blocking) | C1 | done | `domain/commitments.ts` `outstandingAt` (one rule for every screen, report and projection) | `tests/unit/commitments.test.ts`, `tests/integration/acceptance-finances.test.ts` | — |
| REAL-008 | defect | C1 + a fixed « today » wording on a screen that shows the period's last day | done | `server/stats.ts` `financesView.asOf`, Finance screen note, basis of each outstanding | `acceptance-finances.test.ts` | — |
| REAL-009, REAL-014 | defect + model limit | C2, C3 | partial | Finance tiles (« partial »), loan page (alert, link to the pending lines, partial totals) | `acceptance-finances.test.ts` | The pending debits of the loan's account are shown, not attributed: see proposal P-2 |
| REAL-011 | data gap + wording | No reference-rate history was recorded; duplicated wording fixed | proposal (data) · done (wording) | `rateIs` texts | — | P-1: record the documented reference rate |
| REAL-012 | defect (presentation) | The plan's count was the number of recorded instalments | done | `installmentEvidence`, list / detail / settings | `tests/unit/commitments.test.ts` | — |
| REAL-016 | defect | C2: unknown rate treated as no interest | done | `domain/projection/engine.ts` (`interestPart`, `loan-rate-unknown`) | `tests/unit/projection.test.ts` | — |
| REAL-003 | approved rule + config | Statements are required from the day each source was added (migration date); an imported statement never makes earlier days « required » (D-018 / D-021, kept). The months before stay undetermined until the user says whether statements were required then | done (explanation, one-click prefill) · proposal (config) | Imports › coverage: hint « imported before the requirement », prefilled past period | `tests/unit/acceptance-coverage.test.ts` | P-4: declare the past requirement per source — the user's decision |
| REAL-004 | defect | A source's cell and the month's total used two different orders (« pending x % » under an undetermined month) | done | `domain/imports/coverage.ts` `sourceStatus` | `acceptance-coverage.test.ts` | — |
| REAL-047 | defect | The closing's coverage step read « nothing to do » when no ratio existed, even with days of unknown requirement | done | `domain/closing.ts` step 3 (waits with the statement steps' warnings; no new warning, nothing acknowledged automatically) | `tests/unit/closing.test.ts` | — |
| REAL-033 | defect (wording) | The pending list reused the history's « import date » heading | done | Imports › pending lines | — (visual) | — |
| REAL-034 | UI | No filter on pending lines | done | `domain/imports/pending.ts` (source, dates, amount bounds, direction, description, nature read), filters in the URL, whole list loaded | `tests/unit/import-pending.test.ts` | The nature filter is the nature *read* from the statement, shown as such |
| REAL-035 | UI | Coverage limited to the last six months | done | Imports › coverage: previous / next six months (`?cov=`), bounded by the history | — (visual) | — |
| REAL-036 | defect (blocking) | The pending-line screen offered only the natures that need a category | done · proposal | `server/imports.ts` (`loan` nature: repayment with its split / proceeds; transfer; refund), `PendingLineView` | `tests/integration/acceptance-reconciliation.test.ts` | A repayment whose split is unknown stays pending (C3): P-2. Not in the import wizard itself (left « later » there). Card bills of other issuers: backlog |
| REAL-037 | UI | No way back to the list, no next line | done | Pending line: back to the (filtered) list, rank, previous / next; after a resolution the next line opens — never decided for the user | `import-pending.test.ts` (neighbours) | — |
| REAL-041 | UI | No count of matching rows | partial | Pending lines (« x of y »); shared `ex-listcount` | — | Other lists: see below |

| REAL-002 | defect | Only clicks on links showed progress; a selector navigates by program and showed nothing | done | `_ui/navigation.ts` `useAppRouter` (every V1 view), `NavigationProgress` (content marked as refreshing), `MonthNav` pending state | — (visual; see the checklist) | Performance measured on the real data: see the private report |
| REAL-005 | defect | « Upcoming » listed the planned operations only | done | `server/projections.ts` `upcomingFlows` (the projection's own flows), Overview widget | `tests/integration/projections.test.ts` | — |
| REAL-007 | UI | Forward-looking widgets do not follow the period, without saying so | done | Overview: « today · not the period » tag on upcoming / recent / projection | — (visual) | — |
| REAL-010, REAL-021 | defect | C2: null on some screens, 0 on others, a row of zeros on the chart | done | `domain/savings.ts` `allocatedAt` (null = no allocation recorded, its own wording), every screen | `tests/unit/savings.test.ts`, `acceptance-budgets.test.ts` | The closing snapshot and the reports keep their figure (frozen format) |
| REAL-015 | approved decision + UI | No income rule was created by the migration (approved); the screen showed zeros | done | `no-planned-income` notice, « not planned » rows, link to plan an income | `tests/unit/projection.test.ts` | No rule is created automatically |
| REAL-017 | data (representation) | The estimate is a card operation dated on the card's debit day: a deferred card debits it the month after | proposal | — | — | P-3 |
| REAL-018 | investigation | The average uses the months that are « usable » (D-020): shown one by one with their coverage. Expected debits of card purchases absent from the card's own statement were counted beside the documented bill | done (explanation, flag) · proposal | Projections: months and amounts used, composition, `unverified-card-debits` | `tests/unit/projection.test.ts` | P-5: whether such debits stay in the projection. The « immediate settlement » limitation of the variable estimate is unchanged (documented) |
| REAL-019 | defect | C2: an allocation never set shown as 0 with a full bar | done | `envelopeMonthView.unset` / `reason`, Budgets › envelopes | `acceptance-budgets.test.ts` | « Never set » = the envelope's only version holds no amount (no schema change) |
| REAL-020 | UI | — | done | Budgets › cash to return: total, count, per envelope, pending vs returned, confirmed bulk action | — (visual) | Marking still creates no movement |
| REAL-022 | defect | Two layout classes on one element stacked the header | done | `_ui/MonthNav.tsx` (Budgets, planned operations) | — (visual) | — |
| REAL-023 | defect | Spending without category was dropped from the « without budget » total | done | `server/budgets.ts` (`UNCATEGORISED`, three parts + net) | `acceptance-budgets.test.ts` | — |
| REAL-024 | defect | An envelope was invisible before its first version, even with operations filed under it | done | `envelopeMonthView.history`, Budgets › envelopes | `acceptance-budgets.test.ts` | No allocation is rebuilt for those months; nothing to close |
| REAL-025 | wording | — | done | Cash savings goal: « calculated », with what it is not | — | — |

(The other findings are added as they are investigated.)

## Proposals awaiting approval

- **P-1 (REAL-011)** — to be detailed privately.
- **P-2 (REAL-009 / REAL-014 / REAL-036)** — to be detailed.
