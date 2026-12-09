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

(The other findings are added as they are investigated.)

## Proposals awaiting approval

- **P-1 (REAL-011)** — to be detailed privately.
- **P-2 (REAL-009 / REAL-014 / REAL-036)** — to be detailed.
