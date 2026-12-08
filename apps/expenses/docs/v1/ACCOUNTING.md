# Expenses V1: accounting model

The source of truth is `domain/accounting.ts`; this document explains it, and the tests are in `tests/unit/accounting.test.ts`. If this document and the code ever disagree, the code and its tests win: fix the doc.

## Postings

Every operation becomes a list of **postings**. A posting is `{ measure, amount (signed agorot), date | null, certainty, sourceId, categoryId?, accountId?, commitmentId?, unscheduled?, unreconciled? }`.

**One source for every figure.** All KPIs, budgets, reports, exports and CLI outputs are sums of postings, filtered by date, category, account or commitment. No other code decides what an operation "counts as".

**Certainty.** `confirmed` is an actual movement. `expected` is a forecast or schedule. `unknown` means the amount is known but the date is not. Actual totals (`totals()`) count confirmed postings only. Pending refunds and reimbursements, expected cash and unknown cash each have their own indicators.

**Arithmetic.** All money sums use `MoneySum`: BigInt accumulation, converted once with a guard that throws on overflow.

## Measures

| Measure | Meaning | Sign |
|---|---|---|
| `income` | recognised income | + |
| `gross_expense` | personally funded expense (incl. interest and fees) | + |
| `refund`, `reimbursement` | received refunds / expense reimbursements | + |
| `pending_refund`, `pending_reimbursement` | expected, not received | + |
| `budget` | consumption of a category budget | ± (a refund is −) |
| `consumption` | value of purchases belonging to the user, incl. third-party-funded | ± |
| `external_cash` | consolidated cash flow with the outside world | + in / − out |
| `account_cash` | movement on one of the user's accounts | + in / − out |
| `debt`, `receivable`, `installment_debt` | change in what the user owes / is owed / owes on instalments | + increase |

**Net expense** = gross − refunds − reimbursements. It may be negative.

## Operation kinds

| Kind | income | gross expense | budget / consumption | external cash | accounts | commitments |
|---|---|---|---|---|---|---|
| `income` | + | — | — | in, per settlement | in | — |
| `expense` (personal) | — | + on the purchase date | + per allocation | out, per settlement | out (unless paid through a card bill) | instalment purchase: `installment_debt` +amount, − each confirmed instalment |
| `expense` (`funding: third_party`) | — | — | consumption only | — | — | — |
| `refund` | — | refund + (net −) | − per inherited allocation, on the refund date | in, per settlement | in | `cancelsInstallments`: `installment_debt` −amount, **no cash** |
| `reimbursement` | — | reimbursement + (net −) | — | in | in | — |
| `transfer` | — | — | — | — | out leg / in leg, each on its own settlement | — |
| `borrowing` | — | — | — | in | in | `debt` + |
| `repayment` | — | interest + fees | interest + fees allocations | out (total, once) | out | `debt` −principal |
| `lending` | — | — | — | out | out | `receivable` + |
| `collection` | — | — | — | in | in | `receivable` − |
| `card_settlement` | — | — | — | only the **unreconciled** residual | bank out, on the debit's settlement | — |
| `adjustment` | — | — | — | — | ± on the account | — |

Checks enforced by validation:
- **Repayment.** `principal + interest + fees = total`.
- **Allocations.** Their sum equals the categorisable amount: the amount itself, or interest + fees for a repayment. An expense with no allocation is posted as uncategorised (`categoryId: null`), never dropped.
- **Third-party funding.** Only a purchase can have `funding: third_party`.

## Settlements and dates

**Two dates.** The recognition date is when income or expense counts (purchase date, refund received date). Each settlement has its own date, and that is when cash moves.

**Unknown date.** A settlement date can be `null`. It is never replaced by the recognition date.

**Shortfall.** A shortfall between settlements and the amount is posted as cash with `unscheduled: true`, `certainty: "unknown"`. If `scheduleComplete: true`, the settlements must add up exactly, so an inconsistent complete schedule is an error. Over-scheduling is always an error.

**Transfers.** Each leg is dated by its own settlement, identified by its account. A leg with no settlement is unknown.

## P14 instalment purchases

A refrigerator at ₪3 600, paid in 6 × ₪600.

**On the purchase date**
- `gross_expense` ₪3 600, counted once.
- The budget takes the full amount on the purchase date.
- `installment_debt` +₪3 600.

**Instalments**
- Each instalment is a settlement: cash out on its own date, and `installment_debt` −₪600 once confirmed.
- Expected instalments are forecasts only.
- Financing interest and fees are a separate expense.

**Refund that cancels future instalments (`cancelsInstallments`)**
- It still reduces net expense and budget in the refund month, but returns no cash.
- `installment_debt` is reduced by the refund's own posting.
- The purchase records `cancelledInstallments`, which only shortens its schedule, so the debt is reduced exactly once.
- `installmentCancellationDifference` checks the two agree.

## Deferred card bills

**Purchases and credits.** Purchases and refunds on a deferred-debit card carry settlements with `viaCardBill = <bill id>`. They post consolidated `external_cash` on the debit date and no account movement.

**The bill.** The bank debit is a `card_settlement`:
- It posts the bank `account_cash` once, on its own settlement date.
- Its consolidated posting is only `debit − linked net`, flagged `unreconciled`. The known debit is never understated and never counted twice.
- The linked net is computed from the bill's linked operations (`postingsOf(bill, { cardBillOps })`). Those come from stored reconciliation relationships loaded by the service, never from a client value.

**Which linked settlements count**
- A confirmed bill counts confirmed linked settlements only, and each must be dated on the debit date (otherwise `AccountingError`).
- A linked settlement still marked expected does not reduce the unreconciled part.
- An expected bill counts expected linked settlements only.

**Reconciliation status (`cardBillDifference`)**
- 0 means reconciled.
- More than 0 means operations are missing from the bill.
- Less than 0 means more is linked than was debited, an inconsistency to review.

## Refunds (DECISIONS D-001)

A refund is recognised on the date it is received. It inherits the original allocations: per item, or proportionally with manual adjustment, done in the service using `largestRemainder`. A pending refund only feeds `pending_refund`.

A refund dated in a closed month invalidates that month. It does not invalidate the purchase's month.

## Rounding

**`mulDiv`.** Every computation like `quantity × price` or a proportion goes through `mulDiv`: exact BigInt arithmetic, rounded once, half away from zero.

**`cashRound`.** Cash payments round to 10 agorot, half away from zero. For non-negative amounts this is identical to the legacy `Math.round(sum / 10) * 10`.

**Cash expenses (DECISIONS D-012).** The paid (rounded) amount is the transaction amount: it is the expense, the budget consumption and the cash settlement. `cash_rounding` keeps the signed difference (paid − exact, −5…5 agorot) so the exact amount stays known (`amount − cash_rounding`); no posting is ever made for the rounding itself. The allocation lines absorb the difference by `largestRemainder` (weights = the typed lines, ties to the first line). Receipt lines and price observations keep their printed prices (Phase 6), untouched by the payment rounding.

**`largestRemainder`.** Discount and rounding allocation: exact agorot, largest fractional remainders first, ties to the lowest index, symmetric for negative totals.


## Balances (Phase 4, DECISIONS D-013)

- **Declared** balances (`fin.balance_snapshots`) are authoritative and never overwritten; corrections supersede.
- **Estimated** = declared + `account_cash` postings with certainty `confirmed`, dated after the declaration and up to today. Postings with an unknown date, expected past-due postings and postings without account are *gaps* (count and amount shown), never added and never assumed zero.
- **Projected** = estimated + `account_cash` postings dated after today up to the horizon (expected card debits, instalments) + the account movement of each unresolved upcoming recurring occurrence (`occurrenceMovement`: the card's debit date for a deferred card). Resolved occurrences are excluded: their transaction already contributes its own postings, so nothing is counted twice.
- **Historical** balance at a date = the snapshot in force then + confirmed movements after it; no snapshot → unknown.

## Commitments (Phase 4)

- Outstanding of a loan / debt / receivable = latest active declared figure (`fin.commitment_balances`) + the `debt` / `receivable` postings dated after it; with no declaration, the postings alone; with neither, unknown.
- A repayment's principal reduces the debt; interest and fees are expenses (budget « Intérêts & frais financiers »); the total is the cash movement.
- A reconciliation or confirmation records the declared figure, the estimate at that date and the gap (reason mandatory when ≠ 0); it creates no transaction and no expense.
- Rates: percent × 10 000 integers; effective rate at a date = fixed rate, or the Prime in force + margin; monthly interest estimate = outstanding × rate / 12 (projections only, labelled as an estimate).


## Budgets, envelopes and savings (Phase 5, DECISIONS D-014)

- Budget consumption is the `budget` measure: purchases on their purchase date, refunds (negative) in the month received, third-party purchases never. A parent budget reads its own and its children's postings; totals never add a child under a budgeted parent.
- Envelope funding (`transactions.envelope_id`) changes no posting: an envelope purchase is an ordinary expense. « À remettre sur le compte » is a flag on card / bank purchases from an envelope (`returned_on`), never a movement.
- Envelope closings and general-savings allocations are **virtual**: no posting, no transaction, no account movement, no income or expense. `rest = allocation + carried_in − spent`; a surplus goes to exactly one of savings / carry-over / release; a deficit is exactly split between deducted from savings, recorded only and carried (database CHECK).
- Allocated savings at a month = Σ effective closings (`to_savings − deducted`) + manual allocations up to that month; never negative. Potential savings = income − net expenses; actual savings = declared savings-account balances. The three are never added together.


## Receipts (Phase 6, DECISIONS D-016)

| Receipt | Transaction | Budget / envelopes | Account flow | Consumption statistics | Price observations |
|---|---|---|---|---|---|
| Draft (any kind) | none | — | — | — | none |
| Personal, final | one `expense`, funding personal, amount = paid (cash rounded) | yes (purchase date) | yes (settlement of the payment method) | yes | yes |
| Third party, final | one `expense`, funding third_party, payer as counterparty | no | no | yes | yes |
| External, final | **none** (structural) | no | no | no | yes, same weight |

- Receipt total = Σ item lines + Σ adjustment lines − global discount (exact integers); allocations = the total (or the cash amount paid) spread over the item lines by largest remainder, summed per frozen category.
- Effective price of a line = (line total − its share of the global discount) × 1000 / quantity, rounded once (half away from zero); adjustment lines and cash rounding never enter a price.
- A refund of a receipt purchase follows D-001 (linked refund transaction); the receipt itself is unchanged.


## Statement imports and reconciliation (Phase 7, DECISIONS D-018)

| Statement line | Decision | Effect |
|---|---|---|
| Card purchase / credit | match | the purchase (or refund) is reconciled; its settlement is linked to the bill of its charge date |
| Card purchase / credit | create | an expense (refund linked to its original) through the quick-add rules; settlement linked to the bill |
| Card instalment k/n | match | the k-th expected instalment settlement of the instalment purchase is reconciled — never a new expense |
| Bank debit paying a card | bill | the expected bill (card statement total) is confirmed with its linked settlements, on the debit date |
| Bank debit paying a card | bill-new | a confirmed bill; pending card purchases attached; the unexplained rest is unreconciled consolidated cash |
| Bank debit / credit | match | the existing settlement on this account is confirmed (expected → confirmed; a confirmed date is kept) |
| Bank debit / credit | create | expense / fee / income / refund / reimbursement / transfer (counter account required) |
| Any | occurrence | the planned occurrence is confirmed (one transaction), settlement on the statement date |
| Any | ignore / later | recorded on the line only; no money |

- **Counted once:** a card purchase is an expense on its purchase date (budget, consumption); the bank account moves once, through the bill. The card statement's total and the bank debit are reconciled (`cardBillDifference`), never added.
- **Recognition ≠ settlement:** an imported purchase keeps its purchase date as recognition date; its settlement is dated by the bill (card) or the value / charge date (bank). An unknown settlement date stays unknown.
- **Rollback** restores settlement dates, statuses, accounts and bill links exactly as they were, and deletes only what the import created and nobody changed since.
- **A debit of another amount** (D-019): once confirmed, the bill takes the debited amount (cash flow), the purchases keep their recognised amounts, and `cardBillDifference` posts the residual as `external_cash` marked `unreconciled` until it is resolved.
- **Three distinct notions** (D-019): statement coverage (verified periods of the required sources, per day: covered / missing / unknown / not applicable), reconciliation completeness (applied lines still « later »), financial validation (closing). None of them is derived from transactions, and a rolled-back import supports none.

## Statistics (Phase 8, DECISIONS D-020)

Every statistic is a sum of **facts** (`domain/stats/facts.ts`), derived from the same operations as the postings and tested against them:

| Operation | Expense facts | Income facts | Consumption |
|---|---|---|---|
| Purchase (personal) | + allocations | — | + |
| Purchase paid by a third party | consumption only (`personal: false`) | — | + |
| Refund (received, its month) | − allocations, original categories | — | − |
| Reimbursement (received) | − amount, no category | — | — |
| Loan / debt repayment | + interest and fees (principal = debt) | — | — |
| Income | — | + allocations | — |
| Pending refund / reimbursement | — (own indicator) | — | — |
| Transfer, loan received / given, collection, card bill, adjustment | — | — | — |

- **Net expenses** = Σ personal expense facts = gross − refunds − reimbursements (= `totals().netExpense`). Category breakdowns = the budget measure, plus a « reimbursements » group, so they add up to net.
- **Debit-date perspective:** each fact is split over its operation's settlements in proportion (exact agorot); the part without a known debit date is reported apart, never dated.
- **Flow** = confirmed `external_cash` dated in the period; expected and undated cash apart. **Potential savings** = income − net. The two are never substituted.
- **Budget KPI** per calendar month with the version in force; **liquidity / savings / debt** from declared balances and outstanding (unknown never 0).

## Projections (Phase 9, DECISIONS D-022)

| Projected item | Cash (liquidity) | Accounting (potential savings) |
|---|---|---|
| Start | latest declaration + confirmed movements since, per liquid account | — |
| Expected settlement of a recorded purchase / card bill / instalment | on its debit date, once | — (recognised at purchase) |
| Future-dated recorded entry | its settlement date | its recognition month |
| Recurring income / expense not entered yet | its account and debit date | its month (income / expense) |
| Loan / debt payment | payment on its date | interest + fees only |
| Variable expenses (estimate) | spread over the month's days | the month |
| Probable match, awaiting occurrence, undated settlement | never placed (listed) | — |

Scenarios move estimates only (variable, estimated recurring, estimated income); known and recorded amounts never move. Unknown start or variable estimate → unknown projected liquidity, never 0; a month that cannot be computed leaves every later month unknown, and its negative periods are unknown, never « none » (D-027).


## Monthly closing and reports (Phase 10, DECISIONS D-024, D-025)

- A closing **never creates a transaction**. Envelope allocations to general savings are virtual (`envelope_closings`, one effective row per month and envelope, recomputed — never added — by a new revision).
- The **snapshot** is computed once, at confirmation, by the canonical engines (statistics facts, budgets, envelopes, savings, balances, commitments, projection) and stored with its SHA-256; reports are rendered from it only. Later data changes never alter it; they make the month « à revalider ».
- Report figures: income, gross expenses, refunds, net expenses (= gross − refunds − reimbursements), potential savings = income − net expenses, **net flow = income − net expenses − loan principal** (interest and fees are already in net expenses), budget balance = Σ (budget − spent) of the top-level budgets in force (none → « aucun budget », never 0), categories with their sub-categories (+ uncategorised and reimbursements groups, so they add up to net), top 8 merchants + others (= net), payment methods (= net), nature (fixed / variable = net − fixed, recurring / one-off = net − recurring, paid by a third party apart).
- **Month-end balances (D-025):** the balance of the month's last day, by its *effective* date, not the day it was typed in. Declared (exact) = a declaration effective that day, possibly entered later; estimated = the latest earlier declaration + the account's confirmed movements after it up to the month end, reliability `complete` / `partial` / `unreliable` from its gaps (unknown-date or unconfirmed movements, operations on no account, days without an imported statement, an old declaration); unknown = nothing on or before the last day (never 0; a later declaration never counts). A declaration a few days before the end is an estimate, never presented as declared; the 5-day threshold only says it is recent.
- Position (schema 2): liquidity / cash / savings = Σ month-end values of those accounts, with the counts of estimated and unknown accounts beside; net position = liquidity + savings + receivables − debts (unknown when an input is unknown). Schema-1 versions (before D-025) keep « the latest declaration on or before the month end ».
- Loans, debts, receivables: outstanding as of the month end (also in the statistics of a past period), principal / interest / fees repaid in the month from the recorded repayments; the last confirmed outstanding is qualified by the configurable freshness thresholds — stale stays shown, as « à confirmer ».
- **Archiving never rewrites a past month (D-025):** a plan (budget, envelope, goal) archived in month X applies to the months before X; a real object (account, card, commitment) archived in X still counts in X and before.
- Projection (page 6): the Phase 9 engine as of the confirmation day; estimates marked « ≈ », missing inputs listed item by item (D-027), never zero. Negative periods per horizon: none / some / partly unknown / unknown — never « none » when not computable (D-027).
- Coverage, reconciliation completeness and financial validation are three separate indicators. **Wording of a closed month (D-027):** « entièrement rapproché » only when statements were required and all reconciled; « aucun relevé requis » when none was required (nothing imported or reconciled is claimed; missing balances stay unknown); acknowledged limitations → « avec limites acquittées ». The statement requirement comes from the user's settings only; a cash-only month closes without inventing an account.
- **Potential savings (D-027):** amount = income − net expenses, always known once both are (negative allowed); rate = amount ÷ income, only with positive income — otherwise not applicable, never making the amount unknown (`potentialSavings`, used by KPI, snapshot, report, CLI).
- **Invalidation scope (D-025):** every field that changes a validated figure invalidates its month (amounts, dates, categories, accounts, cards, methods, the merchant of a transaction, commitments, versions…); a note, a store within the same merchant, a counterparty or fuel details do not (no validated figure depends on them); labels are frozen with each version. Later closed months are marked « dependent » at once, then the closing check recomputes them and restores « closed » only when the validated content is identical (content hash).

## Phase 11 additions (DECISIONS D-029)

- **Resolving a pending statement line** posts exactly what the import would have posted for that line on its own (same `applyLine`, same impacts as the table above), dated by the line; the line moves from « later » to « superseded » and its resolution belongs to the same import. A bill the same import estimated (no bank debit reconciled yet) includes the purchase; a bill already reconciled with a bank debit keeps the debited amount, and the residual of `cardBillDifference` stays visible. Undoing the import undoes the resolution too. Reconciliation completeness counts the line as reconciled once resolved.
- **Category merge** moves every allocation and every reference to the target category; totals by month are preserved (the merged category's amounts add to the target's in every month, closed months included — invalidated as for any retroactive change). Budgets from the merge month follow the explicit decision of D-030 (combine / keep the target's / custom; the single budget kept when only one exists); earlier budget versions stay as they were; parent / child budgets are never counted twice.
- **Next debit of a card** (Finances › Comptes): sum of the purchases' settlements on the earliest future debit date; « ≈ » until each settlement is confirmed. Read-only, never stored.

## Phase 11 final acceptance (DECISIONS D-031)

- **Litres:** amount = `round(quantity_milli × price_per_litre / 1000)` agorot (half away from zero), from the two fields only; paid in cash, the expense is that amount rounded to 10 agorot and `cash_rounding` keeps the difference (32.5 L × 7.05 ₪ = 229.125 → 229.13 ₪; in cash 229.10 ₪, −0.03 ₪).
- **Reconciled operation:** every debit is paid by a reconciled card bill or matched by an applied statement line (a line naming the operation counts for its single debit); superseded lines never count. Register, detail and exports use this one rule.
- **Debit date while entering:** the debit date shown before saving comes from the date and the payment method only — estimated for a deferred card (its debit day of the next month), the purchase day for an immediate payment, the typed date when overridden, none for a purchase paid by someone else.
- **Instalment debits by debit date:** each line of the register is one settlement and shows its own date; by purchase date the purchase shows its next expected debit.
- **Successive merges:** merging a category (merchant, store, product) that received earlier merges re-points them to the final target; totals are conserved as for any merge. A category's merged pointer alone changes no closed month (D-031 / migration 0031).

## Phase 11 acceptance follow-up (DECISIONS D-032)

- **Instalment purchase while entering:** the summary of the advanced options states the schedule (number of instalments and first instalment date); a card's ordinary debit estimate never applies to an instalment purchase — its settlements are the schedule (unchanged), counted once (P14).
- **System commitment names:** a display rule only — stored names and frozen snapshots are unchanged; no figure, no total and no closing is affected.
