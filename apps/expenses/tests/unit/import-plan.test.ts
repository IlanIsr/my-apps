import { describe, expect, it } from "vitest";

import { type Coverage, monthCoverage } from "@/domain/imports/coverage";
import type { StatementLine } from "@/domain/imports/parse";
import { type LedgerTx, type PlanInput, fingerprintOf, planImport, withOccurrences } from "@/domain/imports/plan";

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

describe("statement coverage (spec §20.7)", () => {
  const sources = [
    { key: "acc:bank", from: "2026-01-01", to: null },
    { key: "card:visa", from: "2026-11-10", to: null },
  ];
  it("complete only when every required source's verified periods cover its active days — not from transactions", () => {
    const full: Coverage = monthCoverage("2026-11", sources, [
      { key: "acc:bank", from: "2026-10-25", to: "2026-11-30" },
      { key: "card:visa", from: "2026-11-10", to: "2026-11-30" },
    ]);
    expect(full).toMatchObject({ complete: true, ratio: 1 });
    const gap = monthCoverage("2026-11", sources, [
      { key: "acc:bank", from: "2026-11-01", to: "2026-11-14" },
      { key: "acc:bank", from: "2026-11-16", to: "2026-11-30" },
      { key: "card:visa", from: "2026-11-10", to: "2026-11-30" },
    ]);
    expect(gap.complete).toBe(false);
    expect(gap.sources.find((s) => s.key === "acc:bank")!.missing).toEqual([{ from: "2026-11-15", to: "2026-11-15" }]);
    expect(monthCoverage("2026-11", sources, []).ratio).toBe(0);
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
