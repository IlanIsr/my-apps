import { describe, expect, it } from "vitest";

import { monthCoverage } from "@/domain/imports/coverage";
import type { StatementLine } from "@/domain/imports/parse";
import { proposedDecision } from "@/domain/imports/impact";
import { type LedgerTx, type PlanInput, fingerprintOf, manualMatchAllowed, planImport, withOccurrences } from "@/domain/imports/plan";

let n = 0;
const line = (over: Partial<StatementLine> = {}): StatementLine => ({
  row: ++n,
  date: "2026-11-05",
  chargeDate: null,
  amount: -4500,
  description: "CAFE NOIR TLV",
  details: "",
  category: "",
  reference: "",
  installment: null,
  raw: [],
  ...over,
});
const tx = (over: Partial<LedgerTx> = {}): LedgerTx => ({
  id: `t${++n}`,
  revision: 1,
  kind: "expense",
  funding: "personal",
  date: "2026-11-05",
  amount: 4500,
  merchantId: "cafe",
  cardId: "visa",
  accountId: null,
  counterAccountId: null,
  commitmentType: null,
  reconciled: false,
  settlements: [{ id: `s${n}`, date: "2026-12-10", amount: 4500, status: "expected", accountId: "bank", viaCardBillId: null, reconciled: false }],
  ...over,
});
const card = { kind: "card" as const, key: "card:visa", accountId: "bank", cardId: "visa", deferred: true };
const bank = { kind: "bank" as const, key: "acc:bank", accountId: "bank", cardId: null, deferred: false };
const input = (over: Partial<PlanInput>): PlanInput => ({
  source: card,
  lines: [],
  ledger: [],
  applied: new Set(),
  rejected: new Set(),
  merchants: [{ merchantId: "cafe", keys: ["cafe noir"] }],
  rules: [],
  occurrences: [],
  deferredCards: [{ cardId: "visa", accountId: "bank" }],
  ...over,
});

describe("fingerprints and occurrences (spec §20.4)", () => {
  it("identical lines get occurrences 0, 1…; order does not matter; a reference is the identity when given", () => {
    const a = line({ row: 1 });
    const b = line({ row: 2 });
    const c = line({ row: 3, description: "OTHER" });
    const one = withOccurrences(card.key, [a, b, c]);
    const two = withOccurrences(card.key, [c, b, a]);
    expect(one.map((x) => x.occurrence)).toEqual([0, 1, 0]);
    expect(new Set(one.map((x) => `${x.fingerprint}#${x.occurrence}`))).toEqual(new Set(two.map((x) => `${x.fingerprint}#${x.occurrence}`)));
    expect(fingerprintOf(card.key, line({ reference: "A1" }))).not.toBe(fingerprintOf(card.key, line({ reference: "A2" })));
    expect(fingerprintOf(card.key, line())).not.toBe(fingerprintOf(bank.key, line()));
  });
});

describe("planning a statement", () => {
  it("an identical re-import and an overlapping statement: lines already imported are « already », never duplicated", () => {
    const a = line({ date: "2026-11-01" });
    const b = line({ date: "2026-11-02", description: "SUPER" });
    const applied = new Set(withOccurrences(card.key, [a]).map((x) => `${x.fingerprint}#${x.occurrence}`));
    const p = planImport(input({ lines: [a, b], applied }));
    expect(p.lines.map((x) => x.status)).toEqual(["already", "new"]);
  });

  it("two legitimate identical purchases stay two; two identical existing ones are paired in order", () => {
    const t1 = tx();
    const t2 = tx();
    const p = planImport(input({ lines: [line(), line()], ledger: [t1, t2] }));
    expect(p.lines.map((x) => [x.status, x.proposal.transactionId])).toEqual([
      ["match", t1.id],
      ["match", t2.id],
    ]);
    // one existing purchase for two identical lines: one match, one new
    const q = planImport(input({ lines: [line(), line()], ledger: [tx()] }));
    expect(q.lines.map((x) => x.status)).toEqual(["match", "new"]);
  });

  it("equal date and amount without merchant evidence is never a proven match: ambiguous, to confirm", () => {
    const p = planImport(input({ lines: [line({ description: "PAYMENT 1234" })], ledger: [tx({ merchantId: null })] }));
    expect(p.lines[0]).toMatchObject({ status: "ambiguous" });
    expect(p.lines[0]!.candidates[0]!.evidence).toMatchObject({ amount: "equal", dateDays: 0, merchant: "none" });
  });

  it("a rejected suggestion is never proposed again", () => {
    const t = tx();
    const [l] = withOccurrences(card.key, [line()]);
    const p = planImport(input({ lines: [line()], ledger: [t], rejected: new Set([`${l!.fingerprint}#0|${t.id}`]) }));
    expect(p.lines[0]).toMatchObject({ status: "new", candidates: [] });
  });

  it("signed credits: a card credit is a refund; an unknown bank credit is to review, never guessed", () => {
    const p = planImport(input({ lines: [line({ amount: 2000, description: "CAFE NOIR TLV" })] }));
    // a refund is always linked to its original purchase (D-001): with none in view, it is to review
    expect(p.lines[0]).toMatchObject({ kind: "refund", status: "review", reason: "original" });
    const q = planImport(input({ source: bank, lines: [line({ amount: 900000, description: "העברה מ-XYZ" })] }));
    expect(q.lines[0]).toMatchObject({ kind: "unknown", status: "review" });
  });

  it("an explicit rule classifies (more specific first, disabled ignored); a one-time choice is not a rule", () => {
    const rules = [
      { id: "r1", pattern: "salary", sourceKind: null, kind: "income" as const, merchantId: null, categoryId: "c-sal", enabled: true },
      { id: "r2", pattern: "salary acme", sourceKind: "bank" as const, kind: "income" as const, merchantId: null, categoryId: "c-acme", enabled: true },
      { id: "r3", pattern: "salary acme ltd", sourceKind: null, kind: "transfer" as const, merchantId: null, categoryId: null, enabled: false },
    ];
    const p = planImport(input({ source: bank, rules, lines: [line({ amount: 900000, description: "SALARY ACME LTD" })] }));
    expect(p.lines[0]).toMatchObject({ kind: "income", ruleId: "r2", categoryId: "c-acme", status: "new" });
  });

  it("an instalment line settles the matching instalment of its purchase, never a new expense", () => {
    const plan = tx({
      amount: 360000,
      commitmentType: "installment",
      settlements: [
        { id: "i1", date: "2026-11-10", amount: 60000, status: "confirmed", accountId: "bank", viaCardBillId: null, reconciled: true },
        { id: "i2", date: "2026-12-10", amount: 60000, status: "expected", accountId: "bank", viaCardBillId: null, reconciled: false },
      ],
    });
    const p = planImport(input({ lines: [line({ amount: -60000, installment: { k: 2, n: 6 }, date: "2026-10-01" })], ledger: [plan] }));
    expect(p.lines[0]).toMatchObject({ kind: "installment", status: "match", proposal: { transactionId: plan.id, settlementId: "i2" } });
  });
});

describe("identity across partial statements (D-019)", () => {
  const key = (l: StatementLine) => {
    const [x] = withOccurrences(card.key, [l]);
    return `${x!.fingerprint}#${x!.occurrence}`;
  };
  it("an identical line on a boundary day of a partial statement is a possible duplicate, never silently suppressed", () => {
    // statement A (Nov 1–15) held one coffee on the 15th; statement B (Nov 15–30) holds one too: same or another?
    const a = line({ date: "2026-11-15" });
    const applied = new Map([[key(a), { from: "2026-11-01", to: "2026-11-15", reference: false }]]);
    const b = line({ date: "2026-11-15" });
    const p = planImport(input({ lines: [b, line({ date: "2026-11-15" })], applied, period: { from: "2026-11-15", to: "2026-11-30" } }));
    // rank 0 = maybe the one imported, rank 1 = certainly new
    expect(p.lines.map((x) => x.status)).toEqual(["duplicate", "new"]);
  });

  it("inside both periods (or the very same period) the rank is a reliable identity; a statement reference always is", () => {
    const same = line({ date: "2026-11-15" });
    const sameApplied = new Map([[key(same), { from: "2026-11-01", to: "2026-11-15", reference: false }]]);
    expect(planImport(input({ lines: [line({ date: "2026-11-15" })], applied: sameApplied, period: { from: "2026-11-01", to: "2026-11-15" } })).lines[0]!.status).toBe("already");
    const a = line({ date: "2026-11-10" });
    const applied = new Map([[key(a), { from: "2026-11-01", to: "2026-11-15", reference: false }]]);
    expect(planImport(input({ lines: [line({ date: "2026-11-10" })], applied, period: { from: "2026-11-05", to: "2026-11-30" } })).lines[0]!.status).toBe("already");
    const r = line({ date: "2026-11-15", reference: "77001" });
    const appliedRef = new Map([[key(r), { from: "2026-11-01", to: "2026-11-15", reference: true }]]);
    expect(planImport(input({ lines: [line({ date: "2026-11-15", reference: "77001" })], applied: appliedRef, period: { from: "2026-11-15", to: "2026-11-30" } })).lines[0]!.status).toBe("already");
  });

  it("a possible duplicate keeps its suggestions, proposes nothing, and never takes a match from a reliable line", () => {
    const a = line({ date: "2026-11-15" });
    const applied = new Map([[key(a), { from: "2026-11-01", to: "2026-11-15", reference: false }]]);
    const t1 = tx({ date: "2026-11-15" });
    const p = planImport(input({ lines: [line({ date: "2026-11-15" }), line({ date: "2026-11-15" })], ledger: [t1], applied, period: { from: "2026-11-15", to: "2026-11-30" } }));
    expect(p.lines[1]).toMatchObject({ status: "match", proposal: { transactionId: t1.id } });
    expect(p.lines[0]!.status).toBe("duplicate");
    expect(proposedDecision(p.lines[0]!)).toBeNull();
  });

  it("a line left « later » comes back to be processed, flagged as replacing the pending one", () => {
    const l = line({ date: "2026-11-08", description: "UNKNOWN PAYEE" });
    const p = planImport(input({ lines: [l], deferred: new Set([key(l)]) }));
    expect(p.lines[0]).toMatchObject({ deferredBefore: true });
    expect(p.lines[0]!.status).not.toBe("already");
  });
});

describe("matching evidence for operations without merchant and manual reconciliation (D-019)", () => {
  it("a bank transfer is suggested on its nature and date; a payer named in the description is evidence", () => {
    const tr = tx({ kind: "transfer", merchantId: null, cardId: null, accountId: "bank", counterAccountId: "savings", settlements: [{ id: "st", date: "2026-11-05", amount: 100000, status: "expected", accountId: "bank", viaCardBillId: null, reconciled: false }], amount: 100000 });
    const p = planImport(input({ source: bank, lines: [line({ amount: -100000, description: "העברה לחשבון" })], ledger: [tr], rules: [{ id: "r", pattern: "העברה", sourceKind: null, kind: "transfer", merchantId: null, categoryId: null, enabled: true }] }));
    expect(p.lines[0]!.candidates[0]!.evidence.merchant).toBe("nature");
    const inc = tx({ kind: "income", merchantId: null, cardId: null, accountId: "bank", counterparty: "ACME LTD", amount: 900000, settlements: [{ id: "si", date: "2026-11-01", amount: 900000, status: "expected", accountId: "bank", viaCardBillId: null, reconciled: false }] });
    const q = planImport(input({ source: bank, lines: [line({ date: "2026-11-02", amount: 900000, description: "ACME LTD SALARY" })], ledger: [inc], rules: [{ id: "s", pattern: "salary", sourceKind: null, kind: "income", merchantId: null, categoryId: null, enabled: true }] }));
    expect(q.lines[0]!.candidates[0]!.evidence.merchant).toBe("counterparty");
  });

  it("manual reconciliation is allowed outside the date window and without merchant evidence, never across sources, directions or amounts", () => {
    const l = line({ date: "2026-11-25", description: "UNRELATED TEXT" });
    const far = tx({ date: "2026-10-01", merchantId: null });
    expect(manualMatchAllowed(l, "purchase", far, far.settlements[0]!.id, card)).toBe(true);
    expect(manualMatchAllowed(l, "purchase", tx({ cardId: "other" }), null, card)).toBe(false);
    expect(manualMatchAllowed(l, "purchase", tx({ amount: 4600 }), null, card)).toBe(false);
    expect(manualMatchAllowed(l, "purchase", tx({ kind: "refund" }), null, card)).toBe(false);
    expect(manualMatchAllowed(l, "purchase", tx({ reconciled: true }), null, card)).toBe(false);
    expect(manualMatchAllowed(l, "purchase", tx({ funding: "third_party" }), null, card)).toBe(false);
    // a card bill: any amount (the difference stays an unreconciled residual), only an unreconciled bill of the account
    const bill = tx({ kind: "card_settlement", cardId: null, accountId: "bank", amount: 50000, settlements: [{ id: "b1", date: "2026-08-10", amount: 50000, status: "expected", accountId: "bank", viaCardBillId: null, reconciled: false }] });
    expect(manualMatchAllowed(line({ amount: -51234 }), "card_bill", bill, "b1", bank)).toBe(true);
    expect(manualMatchAllowed(line({ amount: -51234 }), "card_bill", { ...bill, settlements: [{ ...bill.settlements[0]!, reconciled: true }] }, "b1", bank)).toBe(false);
  });
});

describe("deferred-card lifecycle (bank side)", () => {
  const bill = (over: Partial<LedgerTx> = {}) =>
    tx({ kind: "card_settlement", merchantId: null, amount: 153240, accountId: "bank", settlements: [{ id: "b1", date: "2026-12-10", amount: 153240, status: "expected", accountId: "bank", viaCardBillId: null, reconciled: false }], ...over });
  it("the bank debit confirms the expected bill of the card statement (same amount)", () => {
    const b = bill();
    const p = planImport(input({ source: bank, lines: [line({ date: "2026-12-10", amount: -153240, description: "ישראכרט" })], ledger: [b] }));
    expect(p.lines[0]).toMatchObject({ kind: "card_bill", status: "bill", proposal: { transactionId: b.id, settlementId: "b1" } });
  });
  it("a different amount is shown with its difference, to confirm; no bill yet → a new bill, with the card's pending purchases to attach", () => {
    const p = planImport(input({ source: bank, lines: [line({ date: "2026-12-10", amount: -150000, description: "ישראכרט" })], ledger: [bill()] }));
    expect(p.lines[0]).toMatchObject({ status: "ambiguous" });
    expect(p.lines[0]!.candidates[0]!.difference).toBe(3240);
    const purchase = tx({ settlements: [{ id: "p1", date: "2026-12-09", amount: 4500, status: "expected", accountId: "bank", viaCardBillId: null, reconciled: false }] });
    const q = planImport(input({ source: bank, lines: [line({ date: "2026-12-10", amount: -153240, description: "ישראכרט" })], ledger: [purchase] }));
    expect(q.lines[0]).toMatchObject({ status: "bill-new", proposal: { cardId: "visa", attach: ["p1"] } });
  });
});

describe("recurring occurrences", () => {
  it("a line that is an expected occurrence proposes to confirm it (no duplicate transaction)", () => {
    const occ = { ruleId: "rent", dueDate: "2026-11-01", amount: 450000, name: "Loyer", kind: "expense" as const, accountId: "bank", cardId: null };
    const p = planImport(input({ source: bank, occurrences: [occ], lines: [line({ date: "2026-11-02", amount: -450000, description: "LOYER NOV" })] }));
    expect(p.lines[0]).toMatchObject({ status: "occurrence", proposal: { occurrence: { ruleId: "rent", dueDate: "2026-11-01" } } });
  });
});

describe("statement coverage (spec §20.7, D-019)", () => {
  const today = "2026-12-03";
  const req = [
    { key: "acc:bank", from: "2026-01-01", to: null },
    // a card required from Nov 10 only: earlier days are « not applicable », never missing
    { key: "card:visa", from: "2026-11-10", to: null },
  ];
  it("complete only when every applicable day of every requirement is covered by a verified period — not from transactions", () => {
    const full = monthCoverage("2026-11", req, [
      { key: "acc:bank", from: "2026-10-25", to: "2026-11-30" },
      { key: "card:visa", from: "2026-11-10", to: "2026-11-30" },
    ], today);
    expect(full).toMatchObject({ status: "complete", ratio: 1 });
    expect(full.sources.find((s) => s.key === "card:visa")).toMatchObject({ applicable: 21, covered: 21, notApplicable: 9 });
    const gap = monthCoverage("2026-11", req, [
      { key: "acc:bank", from: "2026-11-01", to: "2026-11-14" },
      { key: "acc:bank", from: "2026-11-16", to: "2026-11-30" },
      { key: "card:visa", from: "2026-11-10", to: "2026-11-30" },
    ], today);
    expect(gap.status).toBe("incomplete");
    expect(gap.sources.find((s) => s.key === "acc:bank")!.missing).toEqual([{ from: "2026-11-15", to: "2026-11-15" }]);
  });

  it("days not elapsed yet are unknown (pending), not missing; a month with nothing required is unknown, not complete", () => {
    const dec = monthCoverage("2026-12", req, [
      { key: "acc:bank", from: "2026-12-01", to: "2026-12-02" },
      { key: "card:visa", from: "2026-12-01", to: "2026-12-02" },
    ], today);
    expect(dec.status).toBe("pending");
    expect(dec.sources[0]!.unknown).toEqual([{ from: "2026-12-03", to: "2026-12-31" }]);
    expect(monthCoverage("2025-06", req, [], today)).toMatchObject({ status: "unknown", ratio: null });
  });

  it("an ended requirement stops applying; a source added later does not reduce earlier months", () => {
    const r = [
      { key: "acc:bank", from: "2026-01-01", to: "2026-10-15" },
      { key: "acc:new", from: "2026-11-01", to: null },
    ];
    const oct = monthCoverage("2026-10", r, [{ key: "acc:bank", from: "2026-10-01", to: "2026-10-15" }], today);
    expect(oct).toMatchObject({ status: "complete" });
    expect(oct.sources.map((s) => s.key)).toEqual(["acc:bank"]);
  });
});

describe("idempotence under overlap and reordering (property)", () => {
  it("importing a statement after an overlapping one marks exactly the overlap as already imported", async () => {
    const fc = (await import("fast-check")).default;
    const lineArb = fc.record({
      day: fc.integer({ min: 1, max: 9 }),
      amount: fc.constantFrom(-4500, -1200, -99900, 3000),
      d: fc.constantFrom("CAFE", "SUPER", "PHARMA"),
    });
    fc.assert(
      fc.property(fc.array(lineArb, { minLength: 1, maxLength: 25 }), fc.integer({ min: 1, max: 9 }), fc.integer({ min: 1, max: 9 }), fc.integer(), (rows, a, b, seed) => {
        const [lo, hi] = a <= b ? [a, b] : [b, a];
        const all = rows.map((r, i) => line({ row: i + 1, date: `2026-11-0${r.day}`, amount: r.amount, description: r.d }));
        const shuffle = <T,>(xs: T[], k: number) => xs.map((x, i) => ({ x, o: Math.sin(i * 97 + k) })).sort((p, q) => p.o - q.o).map((p) => p.x);
        const first = shuffle(all.filter((l) => Number(l.date.slice(-1)) >= lo && Number(l.date.slice(-1)) <= hi), seed);
        const applied = new Set(withOccurrences(card.key, first).map((x) => `${x.fingerprint}#${x.occurrence}`));
        const p = planImport(input({ lines: shuffle(all, seed + 1), applied, ledger: [], merchants: [] }));
        expect(p.lines.filter((x) => x.status === "already")).toHaveLength(first.length);
        expect(p.lines.filter((x) => x.status !== "already")).toHaveLength(all.length - first.length);
      }),
      { numRuns: 300 },
    );
  });
});
