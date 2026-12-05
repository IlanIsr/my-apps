# Expenses V1: decisions

The sources of truth, in priority order:
1. The user's implementation specification (2026-12-01).
2. The functional decisions in the design handoff.
3. The approved designs.
4. Existing app behaviour.

Every decision is dated. "Approved" means the user decided it explicitly. "Technical" means it falls within the delegated implementation autonomy.

## Approved by the user

### D-001 Refund recognition (2026-12-01)

**When a refund counts**
- A refund is recognised in the month it is **received**. It reduces that month's net expenses and budget consumption.
- A pending refund doesn't reduce confirmed net expenses.

**Link to the purchase**
- The original purchase is kept, and the refund links to it (`transaction_links.refund_of`).
- It inherits the original category allocations.
- A partial refund is allocated per item, or proportionally with manual adjustment.
- Full, partial and multiple refunds are all supported.

**What a refund never does**
- It is never income.
- It never generates extra envelope funding or savings allocations.
- A month's or a category's net figure can go below zero; that is valid.

**Effect on closings**
- A refund does **not** invalidate the closing of the purchase's month.
- A refund whose own date falls in an already-closed month does invalidate that month's closing, when appropriate.
- Correcting an erroneous historical transaction is a retroactive correction, so it invalidates the closing of the affected month.

### D-002 Envelope deficit policy (2026-12-01)

**Policies**
- The deficit policy is set per envelope, independently of the surplus policy (`savings` by default, `carry_over`, `reset`). The deficit policies are:
  - `carry_deficit`: the next month's available allocation is reduced by the deficit.
  - `deduct_from_savings`: the deficit is taken from allocated general savings.
  - `record_only` (**default**): overspending is recorded and nothing else changes.

**Constraints**
- Overspending is always visible in statistics and reports, whatever the policy.
- Policies move virtual allocations only. They never create an accounting expense or a bank transfer.
- If allocated savings are insufficient, closing requires an explicit resolution. Savings never silently go negative.
- Policy versions are historised by effective month.
- Closing shows the impact before confirmation, and closing and revalidation stay idempotent.
- Historical corrections propagate to the months that depend on them.

### D-003 PDF engine (2026-12-01)

**Engine**
- `puppeteer-core` + `@sparticuz/chromium`, or `-min` if the full package exceeds Vercel limits. Versions are pinned and compatible.
- It runs in a Node runtime route, not Edge, and is validated on a Vercel preprod deployment.

**Rendering**
- The report reuses the approved HTML/CSS design, with IBM Plex fonts (Latin and Hebrew) bundled.
- Fonts and charts must finish rendering before printing.
- A4 print CSS, page breaks, repeated table headers and page numbers.
- French, English and Hebrew (RTL).

**Generation**
- Reports are generated only from immutable closing snapshots, once per report version, and stored privately. They are never regenerated for a download or a resend.
- Chromium may not load any external or untrusted resource; request interception allows only inline content.
- The browser is always closed, including on failure.
- Generation is independent from closing validity and from email delivery.

**Tests**
- Long tables, mixed Hebrew and Latin text, negative amounts, multiple pages, grayscale printing.

### D-004 Production cutover (2026-12-01)

The cutover is controlled and runs under maintenance mode. Production migrations are decoupled from the Vercel build. The application version and the database state roll back together. The full procedure is rehearsed on preprod. See PLAN.md, Phase 13.

### D-005 Testing environments (2026-12-01)

**Tools**
- Vitest, fast-check, PGlite (fast integration) and Playwright.

**Real-Postgres tests**
- Critical tests also run on a real, isolated Neon `test` branch:
  - migrations and driver behaviour
  - atomicity
  - concurrency (closing, imports, mutations)
  - constraints and composite foreign keys
  - locking
  - idempotence
  - rollback
  - CLI ↔ service parity
- Environment selection is guarded. Tests never run against production.

### D-006 Receipt invariants (2026-12-01)

**External receipts**
- An external receipt can never create, or keep, a link to a personal transaction.
- This is enforced in the database (composite foreign key on `receipt_kind`, plus a CHECK) and in the domain services.

**Draft receipts**
- A draft receipt has no confirmed financial effect and produces no confirmed price observation.

**Tests**
- Integration tests attempt each invalid relationship.

### D-007 Envelope closing history (2026-12-01)

- There is one *effective* allocation per envelope and month. Every revision's allocation rows are kept.
- Reports show the allocation of the revision they validated.
- Only the effective allocation feeds later calculations.

### D-008 Sensitive data handling (2026-12-01)

**Where real data lives**
- Backups, extracted datasets and `restore-decisions.json` live outside the repo, in `~/expenses-backups/`. The folder is `chmod 700` and its dumps are encrypted with AES-256 (`openssl enc -pbkdf2`). The key is `~/.expenses-backup-key` (mode 600), outside that folder.

**Where it never appears**
- No real financial data in git, in docs, in commit messages, in logs or in test fixtures.
- Repo validation reports carry counts, pass/fail and hashes only.

### D-009 Prototype source access (2026-12-01)

**Problem**
- The Artifact read tool refuses any path containing "prototype".
- The design is rendered in a cross-origin iframe, so the files can't be fetched from the artifact page in Chrome either.

**Decision**
- The user downloads `project/` from the artifact's Files pane to a local folder outside the repo.
- Until then, the values that only the prototype defines stay **open** (O-001..O-006) and are implemented last within their phase.
- **Closed 2026-12-02:** the user provided the full design source; O-001..O-006 are resolved below.

### D-010 Phase 2 approval and follow-ups (2026-12-02)

- **O-001…O-006 approved** as recorded below.
- **U4 approved:** one shared, pure projection engine feeds the UI, reports, CLI and relevant exports. Archived reports keep the projection results and assumptions of their snapshot; they are never recomputed from current data.
- **U5 approved:** net flow follows spec §22.1 and the canonical accounting model; the accounting surplus (income − net expenses) and the net external cash flow stay strictly distinct measures, never substituted for each other.
- **Card debit day 1–31** (correction of the Phase 2 cut, which had copied the prototype's 1–28): purchases on a deferred card are debited on the configured day of the following month, clamped to that month's last day; the configured day stays the anchor (31 → 28 Feb → 31 Mar). `domain/cards.ts` `deferredDebitDate`, unit tests; service, UI and texts accept 1–31; the DB CHECK already allowed 1–31.
- **Joint account = classification only.** `type = 'joint'` changes labels and nothing else: the account belongs to one owner like every record; no shared ownership, cross-user access or household sharing exists or is implied. Isolation test `references.test.ts` « a joint account is a classification only ».
- **Shortcuts:** the design's table (`n`, `/`, `h`, `g` then `t`) as a pure, tested resolver (`domain/shortcuts.ts`); disabled while typing (fields, editable content, forms), with an open dialog / sheet / menu / listbox, during IME composition, with Ctrl/Meta/Alt, on mobile, or when turned off.
- **Projection defaults centralised:** `domain/projection-settings.ts` (schema + defaults) is the only source; stored per user in preferences (`projection`) and edited in Settings › Projections (Phase 9); presentation components only read them.

### D-011 Phase 3 — transactions (2026-12-02, approved with Phase 3)

- **Cash rounding (approved, see D-012):** a cash expense is rounded to 10 agorot; the **transaction amount is what was paid** (the legacy behaviour), `cash_rounding` keeps the difference (−5…5 agorot, cash expenses only, DB CHECK) for display, and allocation lines absorb it by largest remainder (C-02). The prototype's wording « la dépense reste le montant exact » is replaced by « c’est le montant de la dépense ». Why: the settlement then equals the amount (no 1–5 agorot left unsettled forever) and the legacy data restores unchanged.
- **Refund rule in quick add (D-001 applied):** a refund is always linked to its purchase, inherits its allocation categories in proportion (largest remainder), is recognised on its own date, is never income, and never exceeds the purchase (form + DB trigger for the total of several refunds). A reimbursement may be « attendu » (pending, no cash — never reduces confirmed net expense).
- **Deferred card debit** in quick add: the configured day of the following month, clamped (D-010), *expected* until a statement confirms it; a typed debit date replaces the estimate (still expected). Immediate card, cash, Cibus and custom methods settle on the day (expected when the date is in the future).
- **Instalment purchase:** one expense, a new instalment commitment named after the merchant (else « Achat en plusieurs fois · date »), N expected debits keeping the first debit's day (P14), financing fees a separate « Intérêts & frais financiers » expense.
- **Loans and personal debts in quick add:** a loan movement picks an existing loan (loans are created with their terms in Phase 4); borrowing from / lending to a person creates the debt / receivable named after them when none is chosen.
- **Recurring flag:** quick add records `recurring` on the transaction (filter « Récurrence »); recurring rules and expected occurrences arrive in Phase 4 (TX-14 stays a Phase 4 deliverable, per the approved plan).
- **Reconciliation status** in the register is derived: *reconciled* when every settlement is carried by a card bill, *unreconciled* for card and bank-account operations otherwise, none for cash / Cibus; statement lines join in Phase 7.
- **Bulk edits:** category, fixed / variable, note, delete (and recurring), always previewed; a split transaction is never recategorised by a simple bulk edit (skipped with its reason); a refunded purchase or a card-reconciled operation is never bulk-deleted; amounts never change; applying is refused as stale when the preview no longer matches; the selection is frozen when the dialog opens.
- **Receipt entry points** (« Photo du ticket », « Code-barres ») and the link to a receipt are shown with receipts (Phase 6); envelope funding and loan links in the advanced fields with envelopes (Phase 5) and commitments (Phase 4).

### D-012 Cash rounding and refunds — approved (2026-12-02)

**Cash rounding.** The amount actually paid in cash is the recognised expense, as in the legacy application.
- Kept for every cash expense: the paid amount (`amount`), the signed difference (`cash_rounding` = paid − exact, −5…5 agorot) and therefore the exact pre-rounding amount (`amount − cash_rounding`), all three exact integers.
- Expenses, budgets, consumption and the cash settlement use the paid amount; the rounding is never a second expense, income or cash movement (`entry.test.ts` « cash rounding »).
- The difference is spread over the allocation lines by `largestRemainder` (ties to the first line, deterministic); an amount that rounds to nothing paid is refused.
- Receipts (Phase 6) keep their printed line prices: product price observations come from receipt lines, never from the rounded payment, so rounding never distorts prices or their history.
- The legacy restore (Phase 12) keeps the legacy stored amounts (already the paid amounts): totals are unchanged.

**Refunds (D-001).** The implementation is approved; the validated rules stay: partial and multiple refunds (their total never exceeds the purchase, DB trigger), pending reimbursements never counted before receipt, categories inherited in proportion, instalment cancellations (`cancelsInstallments`) never counted twice, and closing invalidation of the month that receives the refund (Phase 10).

### D-013 Phase 4 — accounts, commitments, recurring operations (2026-12-02, approved with clarifications)

- **Balances.** Declared snapshots are the only authoritative balance; a correction is a new row (same date, mandatory reason) that supersedes the old one, never erased. Estimated = declared + confirmed account movements dated *after* the declaration up to today (a movement on the declaration's own date is considered included in it). Gaps listed, never zero: unknown debit dates, past-due unconfirmed debits, operations without account, no statement imported (always the case until Phase 7, so estimates are « Partiel » at best), old declaration. Never declared → no estimate. Projected (month end by default) = estimated + expected debits + unresolved upcoming occurrences; overdue « à confirmer » occurrences and unknown dates are counted and shown, not added.
- **Loans.** The outstanding of reference is declared when the loan is added (lender's figure and date) and by later statements; the estimate = latest active declaration − principal repaid after it. A statement stores the estimate, the gap and a mandatory reason when the gap is not zero; no transaction is ever created by it. Rate terms are effective-dated (fixed, or Prime + margin, margins may be negative); the Prime history is entered by the user, previewed (each variable loan's effective rate before → after) and confirmed — never fetched. Unknown rate = « taux inconnu », never 0. A repayment's split must equal the amount debited when it is typed.
- **Debts and receivables.** Created through the quick-add kinds (disbursement = no income / no expense) with an optional plan and expected end; outstanding = last confirmation + movements after it (or the movements alone); a repayment above what is owed is refused; a confirmation with a gap needs a reason.
- **Instalments (P14).** Schedule = the purchase's settlements; a due instalment can be marked debited by hand until statements are imported (Phase 7).
- **Recurring rules.** Rule → effective-dated versions (template: kind expense / income / loan / debt / receivable repayment, amount fixed or variable, category — required for expense and income —, merchant, how it is paid, commitment). Month-based rules keep their day of the month (31 → 30 / 28 → 31). Confirming creates the transaction through the quick-add builder in the same database transaction as the decision; « also next time » adds a version from the next occurrence; matching creates nothing; ignoring / restoring / unmatching / adjusting one occurrence never changes the rule. Quick add « Récurrence » creates the rule with its first occurrence confirmed by the new transaction. A rule never creates a transaction by itself (no job, no automatic confirmation).
- **Payment « Prélèvement · compte » (`bank:<account>`).** Spec §11.4 lists Bank among the payment methods: an expense paid by direct debit or transfer is debited on its account the same day. Added to quick add (Phase 3 offered card, cash, Cibus and custom methods only).

### D-013 clarifications (approved 2026-12-02)

- **Direct debit in quick add** approved; payment method (`bank`), account and accounting nature stay separate fields.
- **End-of-day declarations.** A declared balance is the balance at the end of its date; only movements strictly after it are added to the estimate. Movements dated on the declaration's day are taken as included *and* listed as a « same-day » gap (the estimate is then « Partiel », never « Complet »); the declaration form explains the convention.
- **Recurring rule from quick add** approved: transaction, rule and first occurrence (confirmed by that transaction) in one database transaction; no second transaction.
- **Checks added:** the estimate counts every signed confirmed account movement (credits, incoming and outgoing transfers, debits — regression test); an unresolved occurrence that an unlinked existing transaction very probably is (amount + date, or amount + merchant: score ≥ 80) is left out of the projection and shown « peut-être déjà saisie, à associer », so one obligation is never counted twice; a repayment rule must point at a commitment of its kind.

### D-014 Phase 5 — budgets, envelopes, goals, savings (2026-12-02, approved with clarifications)

- **Budgets.** One budget per expense category (parent or child), versions by effective month (current by default, next, chosen); a version without amount ends the budget; earlier months keep theirs. Spending = the ledger's `budget` measure (purchase date; refunds in the month received; third-party purchases excluded). A parent budget covers its own and its children's spending; totals count a child budget only when its parent has none (no double counting); children above their parent are flagged. Pace: linear (needs 3 days of the month; per-day allowance rounded down), scheduled (spent + the month's remaining recurring occurrences of the category, variable ones as estimates), irregular (spent + average spent after the same day in the 3 previous months that have data; fewer → « Insuffisant »), none. Past months show the final amount; budget changes affecting closed months are listed (monthly closing revalidation arrives in Phase 10).
- **Envelopes.** Allocation and two independent policies by effective month: surplus `savings` (default) / `carry_over` / `reset`; deficit `record_only` (default) / `carry_deficit` / `deduct_from_savings`. Available = allocation + carry from the previous month's *effective* closing (unknown previous closing = 0, shown « mois précédent non clôturé »). Funding: a purchase (or refund) carries `envelope_id`, proposed from the envelope's categories; a refund inherits its purchase's envelope. Card / bank purchases from an envelope are the legacy « À remettre sur le compte »: marking them returned is a flag (no movement); depositing the cash is a transfer the user records.
- **Envelope closing.** Past months only, serialized per owner (advisory lock). This month's surpluses reach savings before deficits are deducted, in envelope order. A deduction never makes allocated savings negative: an uncovered one needs a resolution (deduct what is available and record the rest / carry the deficit / record only). Identical results → no new revision; otherwise a new revision becomes the only effective one (partial unique index), earlier ones kept (D-007). Later closed months whose carried-in amount, allocation, spending, policies or available savings changed are returned and shown « à revalider ». A version change from a closed month marks those months to revalidate.
- **General savings.** Potential = income − net expenses (month); allocated = effective closings (surplus − deduction) + manual allocations / releases, never below zero at any month (checked under the same lock); actual = declared balances of savings accounts at the month end (unknown when none). Shown side by side, never added.
- **Goals.** Monthly spending cap (total or one payment method, versioned by effective month — the legacy goals), savings target (vs actual savings), debt to reduce (vs the commitment's outstanding, from its value when the goal was set), free goal. The legacy derived cash savings goal is kept unchanged (cash cap − month's budgets; saved = cash cap − cash spent − what budgets still leave − cash to return) and labelled as a goal, not an allocation. Legacy category goals map to budgets at the restore (Phase 12).

### D-015 Phase 5 clarifications (approved 2026-12-02)

- **Carry from an unclosed month:** no provisional rollover; applied as 0 and shown « en attente : mois précédent non clôturé » (`carryPending`). Closing the earlier month later marks the later closed month to revalidate; re-closing it replaces its revision (no duplicate allocation) — integration test.
- **Projection thresholds** live in `domain/budgets.ts` (`LINEAR_MIN_DAYS = 3`, `IRREGULAR_MONTHS = 3`); usable history months are those the tracked period covers *entirely* (`usableHistoryMonths`, from the first recorded operation), not merely months containing a transaction. Statement coverage (Phase 7) will refine the tracked period.
- **« Remis »** creates no operation; a real deposit is an internal transfer the user records; an incorrect mark is undone from « Marqués comme remis récemment » (audited).
- **Closing revisions until Phase 10:** a closing whose data changed is shown « à revalider » on the envelope view and in the savings history, never as final.
- **Probable recurring matches** (`likelyEntered`) are an uncertainty: excluded from projections to avoid double counting, labelled « peut-être déjà saisie · à associer » on the planned operations and the account projection; never a confirmed link, never created automatically.

### D-016 Phase 6 — commerce, receipts, products and shopping (2026-12-02, approved with the corrections of D-017)

- **Receipt kinds, structurally:** `transactions (owner_id, receipt_id, receipt_kind) → receipts (owner_id, id, kind)` with `receipt_kind IN ('personal','third_party')` and ON UPDATE RESTRICT: an external receipt can never carry a transaction, and a linked receipt cannot become external. Deferred trigger `fin.assert_receipt`: a draft has no transaction; a final personal / third-party receipt has exactly one; a final receipt's items are identified, confirmed and priced. Personal purchase statistics read the view `fin.personal_receipt_items` (external excluded by construction).
- **Price observations = items of final receipts** (view `fin.price_observations`), every kind with the same weight; no separate price table. A printed price without a promotion is the regular price; a promotional one never is (regular price unknown unless printed or typed).
- **Totals:** line = round(q × price / 1000) − discount + deposit; the global discount is spread by largest remainder over item lines; explicit `adjustment` lines (till rounding, printed correction) reconcile the printed total and are never prices. A total that does not match the printed one blocks finalisation (draft allowed).
- **Cash:** a personal cash receipt's transaction is the amount paid (cash rounding, D-012), spread on the category allocations by largest remainder; observations keep the exact prices (effective price = paid line incl. its global-discount share, never the cash rounding). The legacy per-receipt rounding toggle is not kept: cash is always rounded, as in the legacy `payable`.
- **Third party:** the transaction is `expense` with `funding = third_party` and the payer as counterparty — consumption only (no settlement, no budget, no envelope).
- **Categories frozen at finalisation:** each item stores its resolved category (line → product default → receipt default); the transaction's allocations come from them. A product's default category only applies to later receipts.
- **Duplicate submission:** a client key per editor session (`receipts.client_key`, unique per owner): the same submission returns the first receipt, also when two arrive at the same instant (retry after the unique violation) — real Neon test. **Duplicate transaction:** finalising a personal / third-party receipt when a purchase of the same funding and amount exists within ±3 days (same or no merchant) and has no receipt returns « possible duplicate »; the user links it or explicitly creates a new one.
- **Type conversion:** an explicit decision is required, none preselected: personal / third party → external: *detach* (the transaction stays, unlinked) or *delete* (refused for a transaction paid through a reconciled card bill); external → personal / third party: *new* or *link* (candidates shown); personal ↔ third party: the transaction is rebuilt (*new*), the funding changes. Products and observations are always kept. A receipt's transaction cannot be edited from quick add nor deleted from the register (`receipt-linked`): it changes from the receipt.
- **Products:** identity independent of stores; barcodes unique per owner (several per product); printed labels learnt per merchant (`product_labels`) to match the next receipts (barcode → learnt label → exact name). Duplicate detection keeps the legacy name rule (threshold 0.7) plus « same barcode »; two different barcodes and products of one equivalence group are never suggested. Merge = one transaction moving receipt items, barcodes, labels, list rows and dismissed pairs; the merged product stays as `merged_into` (history). Store merges now move receipts too; merchant merges move learnt labels.
- **Equivalence groups:** a measure (piece / kg / L) and member products comparable in it; a group is priced by whole packages covering the quantity (cheapest basket, not cheapest per litre).
- **Reference prices:** `regular` (default) = latest regular price; `latest` = latest non-promotional effective price; `avg` = Σ paid / Σ quantity of the fresh non-promotional observations. A promotion is used only when its end date is known and not passed and its condition is known and met for the intended quantity (else the reason is shown). Older than `maxAgeDays` (90) → unknown, never 0.
- **Optimiser:** `single` = one store; `balanced` (default) = minimise, lexicographically, items not covered, then cost + `minSaving` × (stores − 1) (≤ `maxStores`, default 2; minimum saving 15 ₪), then fewer stores, favourites, store order; `lowest` = each item at its cheapest store, no store limit (design: « sans limite »). Exact enumeration of store subsets (bounded at 20 000 subsets, least useful stores left out and flagged); checked against a brute force over every item → store assignment (fast-check). The prototype's greedy balanced mode is replaced by this exact, equivalent-intent rule.
- **Settings › Courses et prix** (calculation): mode, max stores, minimum saving, max price age, reference, promotions on/off, favourite and excluded stores, price freshness thresholds (30 / 90).

### D-017 Phase 6 corrections and clarifications (approved 2026-12-02)

- **Compromise mode:** the exact optimiser stays; max stores (2) and minimum saving (15 ₪) are user settings; an incomplete basket is never ranked cheaper than a complete one (coverage is the first criterion).
- **Prices — history vs estimates:** historical analytics (latest paid, historical minimum, weighted average paid price, evolution, per store / merchant) keep promotional prices, also after the promotion ended. Future purchase estimates use references: `regular` excludes promotions; `latest` / `avg` use non-promotional observations; a promotion is used only when its validity and condition are confirmed for the requested quantity.
- **Cash rounding** mandatory (D-012); original product prices preserved.
- **Personal ↔ third-party conversion keeps the transaction:** same id, audit history and compatible links; funding, counterparty, settlements and accounting effects change in one database transaction (`funding-changed` audit with before / after). Incompatible links are listed in the preview and must be resolved explicitly (`resolutions`): refunds / reimbursements → detached (they stay, unlinked); a confirmed recurring occurrence → unlinked (to confirm again); an envelope → cleared (with its « remis » mark). A payment already reconciled through a card bill (and, from Phase 7, a transaction matched to a statement line) blocks the conversion until it is unreconciled. Third-party → personal needs the payment method. Regression tests (PGlite) cover id preservation, settlements, refunds, envelope and audit.
- **Merchant-scoped printed labels:** a label may be learnt for several products (`product_labels` keyed by merchant, label and product, with a confirmation count). A label that designates several enabled products — or a name shared by several products — is ambiguous: the editor shows the candidates and never picks one. Learning is deterministic, listed in Settings › Courses et prix (merchant, label, product, confirmations, ambiguous), each entry can be disabled or forgotten, and label learning can be switched off (`preferences.learning.productLabels`).
- **Coverage (for Phase 7):** a fully elapsed calendar month is not a month with complete data; coverage comes from verified statement periods of the required sources.

### D-018 Phase 7 — statement imports and reconciliation (2026-12-03, approved with the corrections of D-019)

- **Reading:** files are read on the server (CSV / XLSX, ≤ 5 MB, ≤ 5 000 rows, ≤ 60 columns, cells ≤ 500 characters; nothing logged). CSV: UTF-8 (BOM or valid) else Windows-1255. XLSX: numbers kept as their text. Amounts are parsed from text into exact agorot (« 1,234.50 », « 1.234,50 », « 12.30- », « (12.30) »); a lone « 12.345 » is ambiguous and refused, never rounded. Dates are validated calendar dates. Rows without a valid date, amount or description are listed as skipped, never dropped silently. Headers: Hebrew, French and English hints (legacy list extended: charge / value date, debit, credit, reference, details).
- **Sign convention:** + = money into the statement's account or card, − = out. A card export's single amount column is a charge (negated); a bank export's single amount is already signed; debit / credit columns give credit − debit. Credits are classified, never skipped.
- **Identity and idempotence:** a line is `(source, fingerprint, occurrence)`. Fingerprint = the statement reference when given, else date + amount + normalised description + instalment k/n; occurrence = its rank among identical lines of the file. The database refuses a second applied line with the same identity (partial unique index); identical re-imports and overlapping statements find « already » lines; two genuinely identical purchases stay two lines. A rolled-back import releases its lines.
- **Classification:** explicit rules first (source-specific, then the longest pattern), else card: purchase / refund / instalment (« תשלום k מתוך n », « k/n »); bank: card bill (legacy issuer list), bank fee, other debit = expense; **a bank credit's nature is never guessed** (« to identify »: income, refund, reimbursement, transfer chosen by the user). Transfers need the counter account; loan repayments match a planned occurrence (with an explicit principal / interest / fees split) or an existing repayment.
- **Matching:** candidates = same source, not already reconciled, exact amount, date within 3 days (bank: settlement / value date), compatible direction and kind; personal funding only (third-party purchases and external receipts never reconcile; a trigger also refuses it). Equal date and amount are not proof: a match is *proposed* only with merchant evidence (alias or name); otherwise the line is ambiguous and the user chooses. Identical lines take identical candidates in a stable order when there are not more strong candidates than lines. A rejected (line, transaction) pair is never proposed again (reset in Settings › Règles d'import). An expected recurring occurrence is proposed for confirmation (no duplicate transaction).
- **Refunds** (D-001): always linked to their original purchase — another line of the same statement (same description, before it, large enough), else an existing purchase of the same merchant on the same card / account; otherwise the line is to review.
- **Deferred cards, the full lifecycle without double counting:** a card statement links each purchase / credit settlement to one bill (`card_settlement`) per charge date — the one the bank debit already created, else a new *expected* bill for the statement's net total; linked settlements take the bill's date and certainty. The bank debit matches the expected bill (same amount, ±5 days) and confirms it and every linked settlement on the debit date (database rule); a different amount is shown with its difference and, once confirmed, the bill takes the debited amount. A debit with no bill yet becomes a new confirmed bill with the card's pending purchases (expected, ±7 days) proposed for attachment; the unexplained rest stays visible as unreconciled consolidated cash, never a second expense. Purchases count as expenses once (purchase date); the bank account moves once (the bill).
- **Verified information is not overwritten:** a match confirms an expected settlement (date from the statement); a confirmed date is kept. A settlement reconciled with a statement line is locked: an edit that would change it is refused (`reconciled-settlement`) and a reconciled transaction cannot be deleted — rollback / unreconcile first. Personal → third-party receipt conversion is blocked for a reconciled transaction (D-017).
- **Preview, stale protection, atomic apply:** the preview returns a token (SHA-256 of the batch revision, every proposal and candidate revision, and every settlement read); apply recomputes the plan under a per-owner advisory lock and refuses a different token (`stale` → the screen recomputes the preview). Every line needs a decision (nothing ambiguous applied by default). One database transaction: lines, transactions (through the quick-add services), settlements, bills, effects, coverage, rules, audit (origin `import`, affected months).
- **Rollback, conflict-aware:** each effect records the values before and the transaction's revision right after the whole import. A rollback deletes what the import created and restores what it changed; an item edited later, linked to a receipt / refund / occurrence, or reconciled by another import is a conflict that needs an explicit « keep as is ». Lines stay as `rolled_back` history; coverage is withdrawn; the same statement can be imported again.
- **Coverage:** per required source (superseded by the effective-dated requirements of D-019; bank / joint accounts and cards by default, adjustable from Transactions › Imports), a day is covered by an active verified statement period; a month is complete only when every required source is covered on each active day. Days without transactions and elapsed months say nothing (D-017).
- **Learning (spec §21):** import rules are created only when the user ticks « Remember for next imports »; listed, enabled / disabled and deleted in Settings › Règles d'import; the whole category can be switched off (`preferences.learning.importRules`) without deleting anything; rules never change past transactions; each use is counted.
- **Not in V1 Phase 7:** bank connections (never), automatic matching without confirmation, PDF statements, and resolving « later » lines one by one after the apply (they are re-imported or reconciled with the next import; a later phase may add a per-line resolution screen).

### D-019 Phase 7 corrections (approved 2026-12-03, implemented before Phase 8)

- **Matching criteria are suggestion criteria, not restrictions.** Merchant evidence, the 3-day window (purchases), ±5 days (bills) and ±7 days (pending purchases) only decide what is *proposed*. « Find another transaction… » lists every transaction the manual rule accepts within ~13 months (`manualMatchAllowed`: same source, compatible direction and nature, exact amount — any amount for a card bill —, personal funding, not reconciled) and the user may reconcile with it explicitly (`manual: true`, re-checked under the import lock). **Operations without a merchant** get evidence fitting their nature: the counterparty named in the description (income, reimbursements, debts), or — own-account transfers, loan and debt payments — their nature with the same or next day.
- **Card bills:** the confirmed bank debit is authoritative for cash flow (the bill takes the debited amount); the recognised purchase expenses are never changed; any unexplained difference stays an unreconciled residual (`external_cash`, `unreconciled`) until explicitly resolved — tested.
- **Statement requirements are explicit, effective-dated periods** (`statement_requirements`: source, from, optional to; one open period per source; history kept; never overlapping an ended period). Bank / joint accounts and cards are required by default **from the day they are added**, never earlier; the start of the open period can be moved, and it can be ended, from Transactions › Imports (audited). Account opening / closing dates are never inferred. Migration 0023 keeps existing requirements (from their explicit start, else the day the record was added).
- **Day states:** `not_applicable` (no requirement), `covered` (inside an active verified statement period), `missing` (required, elapsed, not covered), `unknown` (required, not elapsed yet). **Month states:** `complete`, `incomplete` (a missing day), `pending` (no missing day, some unknown), `unknown` (nothing required — coverage cannot be asserted, never « complete »). A source added later never lowers earlier months.
- **Coverage ≠ reconciliation completeness ≠ financial validation.** Coverage = verified statement periods. Reconciliation completeness = lines of applied imports still « later » (`pendingLines`, per month and source, shown as its own row). Financial validation = closing (Phase 10). Rolled-back imports count for none of them; coverage supported by another active import stays.
- **Identity across partial statements:** a statement reference is the identity when present (preferred). Otherwise the rank among identical lines is reliable only on a day both statements cover in full (inside both periods, or the very same period); on a boundary day of either statement, a line whose identity was imported before is a **possible duplicate** (`duplicate`): never suppressed, never proposed, decided by the user — « It is the line already imported » (`skip`, nothing applied) or another transaction (stored with the next free rank; `file_rank` keeps its rank in its file so re-importing that same statement stays « already »). Possible duplicates are planned last, so they never take a match from a reliable line.
- **Deferred lines:** « later » lines stay pending (not « already ») and come back in the next import of their source (`deferredBefore`); processing one replaces the pending line (`superseded`, kept as history) — never applied twice; undoing that import makes it pending again. Their per-line resolution screen and the data-quality workflow stay in Phase 11 / Phase 10.
- **XLSX safety:** before any spreadsheet parsing, the archive's real decompressed size is measured by streaming inflation (`domain/imports/zip.ts`) and stopped at ≤ 300 entries, ≤ 25 MB per entry, ≤ 40 MB in all, ratio ≤ 200 for entries over 1 MB; ZIP64, encrypted, unknown compression and malformed archives are refused (« file-expanded » / « file-unreadable », worded in the wizard). Declared sizes are never trusted.

### D-020 Phase 8 — statistics, dashboard and custom analysis (2026-12-03, approved with the clarifications of D-021)

- **One canonical computation layer.** `domain/stats/facts.ts` turns every operation into *facts* (one per allocation line, signed for income or expense, both dates) that follow the accounting model exactly — tested against `postingsOf` / `totals` (example, property test). `figures()` is the one place where gross, refunds, reimbursements, net, consumption, third-party and averages are computed; `buildKpis()` (domain) composes KPIs from figures, cash postings, budgets, balances, savings and commitments; `analyse()` groups facts for every breakdown and custom analysis. `server/stats.ts` only loads (`rangeLedger`, the same loader as postings) and composes; UI components never compute a formula. The same functions will serve reports, exports and the CLI.
- **Net expenses** = personal purchases + loan interest and fees − refunds (month received, D-001) − reimbursements; never transfers, loan principal, loans given or collected, card bills or third-party-paid purchases. A reimbursement reduces net expenses only (its own « Remboursements de frais » group in breakdowns, no category, no budget, no consumption). **Consumption** = purchases whoever paid, net of refunds (interest excluded). External receipts never produce a transaction, so never a fact.
- **Perspectives.** Purchase date = recognition date. Debit date = each fact split over its settlements in proportion (largest remainder, exact agorot); the unscheduled part has an unknown debit date and is shown apart (amount + count), never spread or placed on a date; facts without money (third-party purchase, refund cancelling instalments) keep their recognition date. Both perspectives give the same total once every date is known (property test).
- **Periods (P1):** current month, previous month, a chosen month, last 3 / 6 / 12 calendar months, current year, all history, custom range. A running period stops at today (`through`). **Comparisons** with the previous equivalent period or the same period last year, always day for day while the period runs (1–18 Nov ↔ 1–18 Oct; a month-end maps to the compared month's end).
- **Comparison quality (DEC-13, D-019):** `comparable` when the compared range is ≥ 90 % covered by the required statements; `unverified` when no statement is required there (manual tracking — shown with a mark); `unavailable` when coverage is lower or the range starts before the first recorded day — the delta is then absent, never 0.
- **Figure state:** `final` (complete, covered), `provisional` (running), `incomplete` (missing statement days, or the period starts before the first recorded day), `unverified` (nothing required). A period that ends before the first recorded day has **unknown** ledger KPIs (null), and a user with no data at all gets the empty state — never « 0 ₪ ».
- **KPIs:** the six defaults (`net`, `income`, `budget`, `savings`, `flow`, `liquidity`, O-001) and seven optional (`gross`, `daily`, `cash`, `actual`, `allocated`, `debt`, `commit`). `flow` = confirmed net external cash of the period (internal transfers excluded, loan principal included, expected and undated cash shown apart — spec §22.1, U5); `savings` = income − net (accounting surplus); `allocated` = envelopes + manual allocations; `actual` = declared savings balances. `liquidity` = Σ latest declared balances of liquid accounts (the projected month-end balance as an estimate; an undeclared account makes it incomplete, never 0). `debt` = Σ outstanding of loans, debts and instalment plans (unknown ones counted apart); `commit` = Σ monthly payments ÷ regular income (average of the last three complete months).
- **Budget KPI:** Σ over the period's calendar months of (top-level budgets in force that month − spent in their categories), each month with its own version (P26); parent budgets cover their children (no double counting).
- **Dashboard layout (SET-04)** lives in the user's preferences (`dashboard`: KPIs, widget order, hidden widgets — same on every device); `statistics` remembers the last period, comparison and perspective; folded widgets use the existing per-section memory. Preference writes are serialised per owner (`pg_advisory_xact_lock`) — the real-Neon test found lost updates with concurrent pins. Widgets of later phases (`projection` 9, `quality` and `closing` 10) are in the catalogue but never shown as fake widgets (T-013). **Critical alerts** (projected negative liquid balance, envelope closing to revalidate, missing required statements in the period) are always shown above the KPIs.
- **Custom analysis (O-002):** 12 dimensions, 5 measures, 4 visuals with `vizOK` (`evo` groups by week and switches to a line; an invalid visual falls back to bars and says so; the stored visual is always valid). Ranges `cur` / `last30` / `w12` (relative, updated daily) and `fixed`. Saved analyses are `saved_views` with scope `analysis` (migration 0024); saving offers « Épingler au tableau de bord » (checked); pinning puts the widget at the top, atomically with the layout; deleting removes the widget and changes no transaction.
- **Drill-down (ST-EX-10):** every KPI, breakdown row, analysis group, heatmap day and month bar opens the register with the period, the perspective and the segment's filter (category, merchant, store, payment, account, card, kinds, nature, recurrence, settlement) — the register reads them from the URL. The register filtered like a segment adds up to it (test).
- **Products (ST-TR-02/03):** personal quantities and average paid prices (Σ paid ÷ Σ quantity, one unit) from personal and third-party-paid receipts — never external ones; personal inflation = the current basket priced at both periods' average prices, on the products common to both (others counted and left out; none in common → unknown).
- **Privacy:** amounts through `Amount`; chart values `ex-chart-values` (hidden as soon as privacy is on); in strict mode plots are hidden by CSS, SVG `<title>`s and value-bearing tooltips are not rendered, percentages and counts masked; masked HTML is rendered by the server. The RSC payload still carries the figures the screen needs (privacy is a display feature, IMPL_REF §6.9).
- **Not in Phase 8:** projections (Phase 9 — the tab says so); report pages and closing states in the quality notes (Phase 10); the dashboard « À vérifier » and closing widgets (Phase 10).

### D-021 Phase 8 clarifications and the statement-start check (approved 2026-12-03, implemented before Phase 9)

- **Comparisons:** the 90 % threshold (`COMPARABLE_COVERAGE`, domain) applies to **both** periods, on their elapsed required days (`elapsedRatio`: days not elapsed yet never count). States: `comparable`; `limited` when either period has reconciliation gaps (statement lines still « later », unreconciled card-bill residual) — shown with the gaps; `unverified` when either period has no requirement or undetermined applicability — never presented as financially validated; `unavailable` (current or compared coverage too low, or before the history) — no delta. The period note shows both coverages; equivalent elapsed-period comparisons unchanged.
- **Liquidity:** the KPI is the sum of the latest *declared* balances; the current *estimate* (declared + known movements) and its reliability are shown apart. For a past period the balances are those declared on or before the period's end (`asOf`) — a later declaration never represents an earlier period; per-account dates, freshness and undeclared accounts stay visible. Projected negative balances (critical alert) only for the running period.
- **Debt-service ratio:** monthly debt payments ÷ average income of the last three complete months, each fully tracked and covered enough (`regularIncome`); income facts only (never loans received, transfers or refunds); unknown when a month is not reliable or the average is ≤ 0.
- **Reimbursements:** their own analytic group; linked to the original purchase; deducted once, in the month received.
- **Personal inflation:** the common basket at current quantities and actual paid prices per unit; shows the number of comparable products and the share of the current basket's spending they represent; below 3 products or 50 % of the basket (`INFLATION_MIN_PRODUCTS`, `INFLATION_MIN_SHARE`) it is labelled « partial basket — not representative ». External receipts excluded here, kept in product price analysis (Commerce).
- **Critical alerts:** temporary until the Phase 10 data-quality service absorbs them.
- **Privacy vs authentication:** privacy modes are visual disclosure controls, not access control — owner isolation comes from authentication and the services' owner scoping. The authenticated owner's figures may be in the client payload where a screen needs them; standard and strict masking hold during the server's first render, hydration, client navigation, theme and language changes; strict also removes percentages, plots (axes, bar lengths, curves, progress tracks), SVG titles and value-bearing tooltips and accessible names. Regression tests: `tests/e2e/privacy.spec.ts` (server HTML, hydrated DOM, five client navigations, theme and language changes, plus a visible-mode control).
- **Statement requirement starts:** the day an account or card is added to Expenses is recorded as an *unconfirmed* start (`statement_requirements.start_confirmed = false`, migration 0025 marks existing ones that start on their creation day). Days before it are `undetermined` — neither « not applicable » nor « missing »; a month with such days is « undetermined », never complete. The user may confirm that nothing was required before (« Confirmer : non exigé avant… ») or declare an earlier required period (closed, non-overlapping) or move the open start earlier (an explicit start is confirmed).

### D-022 Phase 9 — financial projections (2026-12-03, approved with the clarifications of D-023)

- **One pure engine** (`domain/projection/engine.ts` `project(input, scenario)`, `history.ts` `variableBase`): deterministic over an explicit input (reference date, start accounts, dated flows, variable estimate, commitments, settings); `server/projections.ts` only assembles the input. The screen, the dashboard widget, future reports, the CLI and exports call the same function. Nothing is written: no transaction generated, no declared balance changed (tested).
- **Rows:** the rest of the current month (days after the reference date; none when it is a month's last day), then `horizon` (3 / 6 / 12, default 6) calendar months.
- **Start:** Σ of the liquid accounts' current estimates — latest declaration + confirmed movements since, each once (the same estimate as the dashboard and Finances — tested); savings excluded; undeclared accounts listed « not included », never 0; an unknown start leaves the projected liquidity unknown. Each account keeps its declaration date and freshness (recent / to update / old).
- **Dated flows, each counted once:** (1) expected settlements of recorded operations on liquid accounts after the reference date (card bills and deferred card purchases not yet on a bill — a purchase paid through a bill moves the account through the bill only —, instalment settlements, future-dated entries, repayments); (2) recurring occurrences still upcoming, on their account and debit date (`occurrenceMovement`, deferred cards included), except those probably entered already (`likelyEntered`: left out and listed, never confirmed, never counted twice) and except past ones awaiting confirmation (listed); (3) loan / debt monthly payments from the commitment itself only when no active recurring rule pays it, on the start day clamped per month, until the expected end date. Settlements without a date and occurrences without an account are listed, never placed.
- **Variable expenses:** `avg3` (default) / `avg6` / `med3` of the last **usable** complete months — fully tracked and with sufficient statement coverage (the coverage-based fallback of D-014 / D-020) — on personal net expenses without recurring operations, instalment purchases and loan costs (projected otherwise, no double counting) and, by default, without non-recurring purchases above 500 ₪ (`excludeOneOff`). Refunds and negative months count; the estimate is never negative. Fewer usable months than `minMonths` (default 2): the budgets in force (estimated), else unknown — the liquidity is then not projected (never 0). `prorata` optionally adds the running month scaled. Variable expenses are spread evenly over the days (cash timing assumption, stated).
- **Scenarios (defaults, configurable in Settings › Projections, single schema `projection-settings.ts`):** optimistic / realistic / conservative; variable expenses and estimated recurring expenses −8 / 0 / +12 %; estimated (unconfirmed) income +2 / 0 / −5 %. Never adjusted: known amounts, expected settlements of recorded operations, contractual payments. Integer arithmetic (`mulDiv`).
- **Low point and negative periods** come from the day-by-day balance (U2: computed, never a constant); the first negative day is highlighted; commitment end dates within the horizon show the payment freed afterwards.
- **Accounting projection apart from cash (U5):** recognised income and expenses per month (planned operations, variable expenses, loan interest and fees — estimated from the outstanding and the effective-dated rate —, future-dated entries; the current month includes what is recorded so far); card bills and instalment settlements are cash only (recognised at purchase). Potential savings (accounting), allocated savings (unchanged until closings) and projected liquidity (cash) are shown as three measures.
- **Debt path:** outstanding principal of loans and debts at each month end = outstanding − (payment − estimated interest at the rate in force on the payment date).
- **Reliability:** `unreliable` (unknown start, unknown variable expenses or an old balance), `reduced` (balance to update, undeclared account, budget fallback, estimated amounts, partial estimate), else `reliable`; the banner always says estimates are not guaranteed and simulations are V2. Every gap is listed (undeclared accounts, old / stale balances, history, estimated amounts, undated, probable, awaiting, irregular income not projected).
- **Drill-down:** every monthly figure lists its sources in the month detail (transaction, planned operation, commitment), each a link; accounts and commitments link to their pages.
- **Dashboard:** the « Projection de trésorerie » widget (no longer a later-phase widget) shows the next months' liquidity and the first negative day from the same engine.

### D-023 Phase 9 clarifications (approved 2026-12-04, implemented before Phase 10)

- **Rows:** the rest of the current month (marked « reste », a note says only the days after today count), then 3 / 6 / 12 complete calendar months.
- **Start:** `start.amount` = **known liquidity** (declared accounts' current estimates); `start.complete` = total liquidity, known only when every liquid account is declared — otherwise « inconnue », with the number of undeclared accounts; the monthly row then reads « Liquidité connue projetée ». Never a missing account counted as 0.
- **Variable expenses (V1 simplifications, disclosed on the screen):** spread evenly over the month's days and settled the same day; for deferred-card users the money actually leaves later, so the **estimated** low point may come earlier or deeper (wording « Point bas estimé du mois »). Scenario adjustments apply only to estimated amounts (variable history / budget estimate, variable-amount recurring rules, estimated income); never to confirmed, known or contractual amounts.
- **Loan / debt payments without a recurring rule:** on the configured **payment day** (`commitments.payment_day`, 1–31 clamped, migration 0026, set in the loan form); without it, the start's anniversary day, listed as an assumption (« aucun jour de prélèvement configuré »). Interest of each projected payment = rate in force × **projected remaining principal** at that payment (`applyLoanInterest`: outstanding − principal parts of the earlier payments, recorded ones included); no amortization schedule is invented.
- **Exclusions disclosed:** irregular income (no recurring rule) and future envelope allocations to savings are not projected — listed under the assumptions.
- **Reliability:** the most severe level applies; every contributing limitation stays listed (undeclared accounts, stale / old balances with the configurable thresholds, history, estimated amounts, undated, probable, overdue, assumed payment days).
- **One-off purchases:** `excludeOneOff` is **off by default** — no ordinary expense is left out on its amount alone. When the user turns it on (Settings › Projections, threshold configurable), the excluded purchases are listed with their dates and links. An explicit « exceptional expense » classification on transactions is a possible later improvement (business decision, not implemented).
- **Budget fallback without double counting:** per projected month, each top-level budget in force that month minus the recurring / planned / future-dated expenses of its categories projected that month and, for the current month, what was already spent — floored at 0; card settlements and instalments (recognised earlier) are not budget spending.
- **Overdue planned operations** (awaiting confirmation) stay outside the main projection but are shown as **unresolved exposure**: each with its due date and its cash on a liquid account when calculable, their total impact, and a row « Si les opérations en retard sont réglées ».

## Conflicts between design documents, resolved

| # | Conflict | Resolution | Source used |
|---|---|---|---|
| C-01 | Mobile breakpoint is 760 px (DLV-04) or 720 px elsewhere | 720 px | README, architecture §2, tokens `bp-tablet` |
| C-02 | Discount/rounding residuals: CM-18 gives the "last cents to the main category"; DEC-23 and architecture §9 give largest remainder | Largest remainder, agorot, stable tie-break | Spec §10.3, DEC-23 |
| C-03 | Receipt type change: architecture §9 keeps a reconciled transaction "by default"; DEC-21 says never preselected | Nothing is ever preselected; an explicit decision is required | Spec §17.6, DEC-21 |
| C-04 | Receipts sit under Produits (architecture §1 tree) or under Magasins › Tickets | Commerce › Magasins › Tickets | Architecture §9, CM-01 |
| C-05 | Privacy levels are named off/standard/strict, visible/standard/strict, or "two levels" (README) | Three levels: visible / standard / strict | Spec §30 |
| C-06 | Sort and group options differ between handoff §3 and TX-03/04 | Sort by date / amount / category; group by day / week / month / category / merchant / none | Spec §24 |
| C-07 | Import has 11 stages in the design, 10 actions on its card | The 12 steps of spec §20.2 | Spec §20.2 |
| C-08 | Closing has 16 steps in the design | The 18 steps of spec §34.1 (the design's 16 plus report generation and sending) | Spec §34.1 |
| C-10 | "213 requirements" (handoff, spec) vs 212 in TRACEABILITY.md | 212: the design's row FD-01 is the header of the deliverables §13 table, not a requirement | `traceability.md` line FD-01, `deliverables.md` §13 |
| C-09 | The handoff counts 81 regression journeys; the results file holds 76 | Journeys are behavioural references only; production journeys are rewritten | Spec §42.3 |

## Technical decisions

| # | Decision | Why |
|---|---|---|
| T-001 | Everything stays in `apps/expenses`: `domain/` (pure), `server/` (services), `db/`, `scripts/expenses.ts` (CLI). No new workspace package. | Only one app uses it (CLAUDE.md: a package only when shared). |
| T-002 | Money is integer agorot stored as `bigint`, mapped to `number` behind a safe-integer guard. Quantities are integer milli-units. Interest rates are integer millionths of a percent (1e-4 %, so 4.5 % = 45 000). | Spec §7.1. Exact arithmetic. |
| T-003 | Business dates are date-only strings `YYYY-MM-DD` in the Asia/Jerusalem calendar. Event timestamps are `timestamptz`. | Spec §7.2. No shift through UTC. |
| T-004 | The drivers are `neon-http` for reads and simple writes, and `neon-serverless` `Pool` (WebSocket) for interactive transactions: closing, import, rollback, merges. | Interactive transactions and locks are needed. |
| T-005 | Report PDFs are stored in Postgres (`bytea`) and served through an authenticated route. | Small and private, with no new infrastructure. |
| T-006 | Durable work goes in a `jobs` table: claimed atomically, processed through `after()`, then swept by a Vercel cron route guarded by `CRON_SECRET`. | Spec §36: no untracked asynchronous work. |
| T-007 | Icons come from `lucide-react`; charts are hand-built SVG components with a table alternative. | Design: Lucide; no chart library in the repo. |
| T-008 | Two root layouts via route groups: `app/(legacy)` (the current UI, URLs unchanged) and `app/(v1)` (the new UI). New V1 sections use new URLs (`/statistics`, `/transactions`, `/commerce`, `/review`, `/settings`); the legacy pages are removed at the UI switch. | Build V1 on preprod without breaking the legacy app; a full reload between groups keeps the CSS isolated. |
| T-009 | Design CSS: the approved `bundle.css` copied as `app/(v1)/ex/components.css`, tokens scoped to `html.ex-app`; the design's `--accent` renamed `--ex-accent` (HeroUI uses `--accent` as its primary colour, mapped to `--brand`). | The exact approved styles, without leaking into legacy pages or fighting HeroUI. |
| T-010 | Controls stay HeroUI through `@repo/ui` (repo rule) and wear the design's `ex-*` classes; new HeroUI re-exports: dropdown, drawer, tooltip. | CLAUDE.md rule + design fidelity; unlayered `ex-*` CSS wins over HeroUI's layered defaults. |
| T-011 | Theme, language, direction and privacy level come from the user's preferences (database) and are rendered by the server on `<html>`; masked figures render **no digits** (Amount / Percent / Sensitive), the design CSS gives the mask look. | No flash at load; nothing to copy or read aloud when masked (spec §30); no DOM text replacement. |
| T-012 | V1 i18n: component-owned `XxxTexts`, dictionaries `i18n/v1/{fr,en,he}.ts` (`satisfies V1Messages`), locale from preferences (rendered by the server). | The repo's i18n pattern, without the legacy localStorage flash. |
| T-013 | Sections not built yet show an honest placeholder ("coming in a later step"), never a fake screen. | Never claim unimplemented functionality. |
| T-014 | The register reads the owner's ledger and applies the pure rules of `domain/register.ts` on the server; the client receives one page (100 lines) plus the subtotals of every whole group. A date range by transaction date is pushed down to SQL. | One tested implementation of filters / grouping / subtotals; a personal ledger is a few thousand rows. Revisit (SQL aggregation) if a ledger grows past ~50k rows (Phase 11 performance budget). |
| T-015 | Quick add validates with the same pure builder as the server (`domain/entry.ts` `buildEntry`); the service re-validates and writes merchant / commitment / transaction / fees in one database transaction (`insertTransaction` reusable inside a caller's transaction). | Identical errors in the form and the server; atomic multi-record entries. |
| T-016 | Phase 4 client components read their wording from `app/(v1)/_ui/planning-texts.ts` (only the `finance`, `planned`, `rules`, `commitmentSettings` texts of the three locales, keyed by the active locale) instead of props; server pages keep using the dictionary. Components with an icon prop rendered from a server page take an element (`Section.iconNode`); `PageHead` / `Kpi` are server-compatible. | These texts interpolate values with typed functions (« 3 échéances », « prévue le 15 nov. »), and functions (like icon components) cannot cross the server → client boundary. Bundling only these texts avoids converting ~80 typed messages to untyped `{placeholder}` strings. |
| T-017 | Recurring occurrences are computed from the rule's versions, never generated ahead; `recurring_occurrences` stores only the user's decisions (confirmed / ignored / adjusted), one row per (rule, due date) and one per transaction (unique indexes). Deleting a created transaction deletes its decision row (FK cascade): the occurrence is expected again. | Generation is idempotent by construction; duplicates are refused by the database, concurrently too (real-Neon test). |
| T-018 | Envelope closings and savings allocations are serialized per owner with `pg_advisory_xact_lock(hashtext('envelopes:' || owner))` inside the closing transaction. | Two closings (or a closing and a release) computed from the same snapshot could otherwise both pass the « never negative » check; real-Neon test with three concurrent closings and releases. |

## Resolved from the validated design (2026-12-02)

Source: the complete design files (`project/prototype/*.js`, `project/IMPLEMENTATION_REFERENCE.md`), received 2026-12-02 (closes D-009). Where the prototype contradicts a later approved decision, the approved decision wins (noted per item).

| # | Topic | Resolution | Design source | Applied in |
|---|---|---|---|---|
| O-001 | Default dashboard KPIs | `net`, `income`, `budget`, `savings`, `flow`, `liquidity`, in that order; six by default, no maximum, at least one kept ("Gardez au moins un indicateur"); only `net` uses the hero size; reset restores the six | IMPL_REF §1.1–1.2, `state.js DEFAULT.kpis` | Phase 8 |
| O-002 | Custom analysis | 12 dimensions (`category`, `subcategory`, `merchant`, `store`, `payment`, `account`, `card`, `type`, `nature`, `recurrence`, `week`, `weekday`); 5 measures (`sum`, `avg`, `count`, `pct`, `evo` — `evo` forces weekly grouping); 4 visualisations (`bar`, `line`, `donut`, `table`) with the `vizOK` rule (line only when time-based, donut only when not time-based and sum/pct, fallback to bars with its help text). Classifications use the transaction's stored attributes (design U8), never the prototype's demo shortcuts; the selected period is applied (P10) | IMPL_REF §2 | Phase 8 |
| O-003 | Report pages | The six A4 pages of IMPL_REF §3.2 (1 summary + key observations + closing status; 2 income and expenses; 3 merchants, payment methods, nature; 4 budgets, envelopes, savings; 5 financial position and commitments; 6 projections, data quality and closing notes), with the §3.1 document rules and the `RPS` sentences (Appendix A). The email says "6 pages" (design U7 corrected) | IMPL_REF §3, Appendix A | Phase 10 |
| O-004 | Projection defaults | Horizon 6 (3/6/12), scenario `realistic`, method `avg3` (`avg6`, `med3`), `exclOneOff` (non-recurring expenses above 500 ₪ excluded from the average), variable expenses −8 / 0 / +12 %, unconfirmed income +2 / 0 / −5 %, at least 2 complete months, partial months excluded (`prorata` optional); whole percentages −99..99. **The settings are authoritative** (U3): `incGrowth` applies to unconfirmed income only; the prototype's ×0.97 salary rule and the "−6 % / moyenne / +10 %" panel text are dropped. Fixed amounts, loan payments and known instalments never depend on the scenario. **One projection engine** feeds the screen and the report (U4); deferred card debits come from real settlements; the intra-month low point is computed from dated flows, never displayed as a constant (U2). Net flow follows spec §22.1 (U5) | IMPL_REF §4, U2–U5 | Phase 9 (U4/U5 approved, D-010) |
| O-005 | Third price reference | The three references are `regular` (non-promotional price), `latest` (latest observed) and `avg` (**historical average price**) — matches spec §19.2 | `com-model.js PRICE_REFS` | Phase 6 |
| O-006 | Closing labels | Month states `open` Ouvert, `progress` Clôture en cours, `closed` Clôturé, `closed_lim` Clôturé avec limites acquittées, `revalidate` À revalider, plus "Non clôturable" for a partial-history month; step states done / auto / block / warn / ack / todo / opt / after / off / failed with their FR labels; the 16 design steps keep their labels, and the approved 18-step sequence (C-08) adds report generation and sending as their own steps | IMPL_REF §5.1–5.2 | Phase 10 |

### Settings: prototype vs approved decisions (Phase 2 audit, 2026-12-02)

| # | Prototype | Implemented | Why |
|---|---|---|---|
| S-01 | Preferences stored per device ("sur cet appareil") | Stored per user in the database, rendered by the server | T-011: no flash at load, same settings on every device |
| S-02 | Card debit day changed in place | Card debit configuration versioned by effective month (current / next / chosen) | Spec §11.4 (approved) |
| S-03 | Register sort: date or amount, descending | Six sorts (date, amount, category; both directions) and group by merchant too | C-06 (spec §24) |
| S-04 | Shortcut "M" for privacy in the prototype banner | `h` (design `SHORTCUTS` table, the authoritative list); `n` and `/` arrive with the register (Phase 3) | Design SHORTCUTS |
| S-05 | All nine settings groups listed | Only groups whose pages exist are listed; the others appear with their phase | T-013: never a dead link or fake page |
| S-06 | Balances column and "first declared balance" in the account dialog | Not shown until balance snapshots exist | Phase 4 (balances) |
| S-07 | "Recatégoriser en masse", "Tester la saisie rapide", transaction-count links to the register | Not shown until the register exists | Phase 3 |
| S-08 | Prélèvement / Virement listed as payment methods | Bank transfers and direct debits are transaction kinds of the register, not stored methods | Phase 3 (transaction model) |
| S-09 | Mobile eye button cycles off → standard → strict | Eye toggles at the chosen eye level; its menu switches the level (same as desktop) | Spec §30 two-control model, one behaviour on every screen |
