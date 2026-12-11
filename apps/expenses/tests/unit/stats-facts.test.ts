import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { type Operation, postingsOf, totals } from "@/domain/accounting";
import { type FactAttrs, factsOf, figures, periodFacts } from "@/domain/stats/facts";

const attrs: FactAttrs = { merchantId: null, storeId: null, payment: null, accountId: "bank", cardId: null, fixedVariable: null, recurring: false };
let n = 0;
const op = (over: Partial<Operation>): Operation => ({
  id: `op${++n}`,
  kind: "expense",
  amount: 10000,
  date: "2026-11-05",
  funding: "personal",
  status: "confirmed",
  allocations: [],
  settlements: [],
  ...over,
});

describe("analytic facts follow the accounting model", () => {
  it("purchase, refund (its month), reimbursement, third-party purchase, repayment interest, income — net, gross, consumption", () => {
    const ops: Operation[] = [
      op({ amount: 30000, allocations: [{ categoryId: "food", amount: 20000 }, { categoryId: "home", amount: 10000 }], settlements: [{ date: "2026-11-05", amount: 30000, status: "confirmed", accountId: "bank" }] }),
      op({ kind: "refund", amount: 5000, date: "2026-11-20", allocations: [{ categoryId: "food", amount: 5000 }], settlements: [{ date: "2026-11-20", amount: 5000, status: "confirmed", accountId: "bank" }] }),
      op({ kind: "reimbursement", amount: 2000, settlements: [{ date: "2026-11-06", amount: 2000, status: "confirmed", accountId: "bank" }] }),
      op({ amount: 7000, funding: "third_party", allocations: [{ categoryId: "food", amount: 7000 }] }),
      op({ kind: "repayment", amount: 100000, components: { principal: 90000, interest: 9000, fees: 1000 }, allocations: [{ categoryId: "loan", amount: 10000 }], settlements: [{ date: "2026-11-10", amount: 100000, status: "confirmed", accountId: "bank" }] }),
      op({ kind: "income", amount: 900000, allocations: [{ categoryId: "salary", amount: 900000 }], settlements: [{ date: "2026-11-01", amount: 900000, status: "confirmed", accountId: "bank" }] }),
      op({ kind: "transfer", amount: 50000, accountId: "bank", counterAccountId: "save", settlements: [{ date: "2026-11-02", amount: 50000, status: "confirmed", accountId: "bank" }, { date: "2026-11-02", amount: 50000, status: "confirmed", accountId: "save" }] }),
      op({ kind: "refund", amount: 1000, status: "pending", allocations: [{ categoryId: "food", amount: 1000 }] }),
    ];
    const facts = ops.flatMap((o) => factsOf(o, attrs));
    const f = figures(facts);
    const t = totals(ops.flatMap((o) => postingsOf(o)));
    expect(f).toMatchObject({ income: t.income, grossExpense: t.grossExpense, refunds: t.refunds, reimbursements: t.reimbursements, netExpense: t.netExpense, consumption: t.consumption });
    expect(f).toMatchObject({ grossExpense: 40000, refunds: 5000, reimbursements: 2000, netExpense: 33000, thirdParty: 7000, purchases: 1 });
    // categories of the net expense = the budget measure (reimbursement apart)
    const byCat = (cat: string) => facts.filter((x) => x.categoryId === cat && x.personal).reduce((s, x) => s + x.amount, 0);
    expect(byCat("food")).toBe(15000);
  });

  it("settlement perspective: split by settlements (exact agorot), unknown dates kept apart, never invented", () => {
    // an instalment purchase: three debits, the last one not scheduled yet
    const p = op({ amount: 10000, date: "2026-11-05", allocations: [{ categoryId: "a", amount: 6667 }, { categoryId: "b", amount: 3333 }], settlements: [
      { date: "2026-12-10", amount: 3333, status: "expected", accountId: "bank" },
      { date: "2027-01-10", amount: 3333, status: "expected", accountId: "bank" },
    ] });
    const facts = factsOf(p, attrs);
    expect(facts.reduce((s, f) => s + f.amount, 0)).toBe(10000);
    const nov = periodFacts(facts, "settlement", "2026-11-01", "2026-11-30");
    expect(nov.facts).toEqual([]);
    expect(figures(nov.facts, nov.unknown).unknownSettlement).toEqual({ amount: 3334, transactions: 1 });
    const dec = periodFacts(facts, "settlement", "2026-12-01", "2026-12-31");
    expect(figures(dec.facts, dec.unknown)).toMatchObject({ netExpense: 3333, expectedExpense: 3333 });
    // purchase perspective: all of it in November
    expect(figures(periodFacts(facts, "purchase", "2026-11-01", "2026-11-30").facts).netExpense).toBe(10000);
  });

  it("property: for any set of purchases and refunds, both perspectives add up to the same net once every date is known", () => {
    fc.assert(
      fc.property(
        fc.array(fc.record({ amount: fc.integer({ min: 100, max: 1_000_000 }), parts: fc.integer({ min: 1, max: 4 }), refund: fc.boolean(), day: fc.integer({ min: 1, max: 28 }) }), { maxLength: 12 }),
        (rows) => {
          const ops = rows.map((r) => {
            const each = Math.floor(r.amount / r.parts);
            const settlements = Array.from({ length: r.parts }, (_, i) => ({ date: `2026-1${1 + (i % 2)}-${String(r.day).padStart(2, "0")}`, amount: i === r.parts - 1 ? r.amount - each * (r.parts - 1) : each, status: "confirmed" as const, accountId: "bank" }));
            return op({ kind: r.refund ? "refund" : "expense", amount: r.amount, date: `2026-11-${String(r.day).padStart(2, "0")}`, allocations: [{ categoryId: "c", amount: r.amount }], settlements });
          });
          const facts = ops.flatMap((o) => factsOf(o, attrs));
          const a = figures(periodFacts(facts, "purchase", "2026-01-01", "2026-12-31").facts).netExpense;
          const b = figures(periodFacts(facts, "settlement", "2026-01-01", "2026-12-31").facts).netExpense;
          const t = totals(ops.flatMap((o) => postingsOf(o))).netExpense;
          expect(a).toBe(t);
          expect(b).toBe(t);
        },
      ),
      { numRuns: 200 },
    );
  });
});
