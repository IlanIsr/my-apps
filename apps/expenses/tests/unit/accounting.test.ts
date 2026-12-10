import { describe, expect, it } from "vitest";

import {
  AccountingError,
  type Operation,
  type Posting,
  cardBillDifference,
  cardBillLinkedNet,
  installmentCancellationDifference,
  postingsOf,
  totals,
  unscheduledAmount,
} from "@/domain/accounting";
import { MoneyError } from "@/domain/money";

/** Sum of postings of one measure, optionally filtered. */
function sum(ps: Posting[], measure: Posting["measure"], f: (p: Posting) => boolean = () => true) {
  return ps.filter((p) => p.measure === measure && f(p)).reduce((a, p) => a + p.amount, 0);
}

const day = "2026-11-10";

function op(partial: Partial<Operation> & Pick<Operation, "kind" | "amount">): Operation {
  return {
    id: "t1",
    date: day,
    funding: "personal",
    status: "confirmed",
    allocations: [],
    settlements: [{ date: day, amount: partial.amount, status: "confirmed", accountId: "bank" }],
    ...partial,
  };
}

describe("spec §8.2 impact table", () => {
  it("salary: income, external cash in", () => {
    const t = totals(postingsOf(op({ kind: "income", amount: 1_200_000, allocations: [{ categoryId: "salary", amount: 1_200_000 }] })));
    expect(t.income).toBe(1_200_000);
    expect(t.grossExpense).toBe(0);
    expect(t.externalCash).toBe(1_200_000);
  });

  it("ordinary purchase: expense, budget, consumption; cash out when settled", () => {
    const ps = postingsOf(
      op({
        kind: "expense",
        amount: 54_000,
        allocations: [
          { categoryId: "groceries", amount: 35_000 },
          { categoryId: "hygiene", amount: 19_000 },
        ],
        settlements: [{ date: "2026-12-02", amount: 54_000, status: "confirmed", accountId: "bank" }],
      }),
    );
    const t = totals(ps);
    expect(t.grossExpense).toBe(54_000);
    expect(t.netExpense).toBe(54_000);
    expect(t.consumption).toBe(54_000);
    expect(sum(ps, "budget", (p) => p.categoryId === "groceries")).toBe(35_000);
    expect(sum(ps, "budget", (p) => p.categoryId === "hygiene")).toBe(19_000);
    expect(ps.find((p) => p.measure === "gross_expense")!.date).toBe(day);
    expect(ps.filter((p) => p.measure === "external_cash")).toEqual([
      expect.objectContaining({ date: "2026-12-02", amount: -54_000, certainty: "confirmed" }),
    ]);
  });

  it("internal transfer: no income, no expense, no consolidated cash flow, both account legs", () => {
    const ps = postingsOf(
      op({
        kind: "transfer",
        amount: 50_000,
        accountId: "bank",
        counterAccountId: "cash",
        settlements: [
          { date: day, amount: 50_000, status: "confirmed", accountId: "bank" },
          { date: day, amount: 50_000, status: "confirmed", accountId: "cash" },
        ],
      }),
    );
    const t = totals(ps);
    expect(t.income).toBe(0);
    expect(t.grossExpense).toBe(0);
    expect(t.netExpense).toBe(0);
    expect(t.externalCash).toBe(0);
    expect(sum(ps, "account_cash", (p) => p.accountId === "bank")).toBe(-50_000);
    expect(sum(ps, "account_cash", (p) => p.accountId === "cash")).toBe(50_000);
  });

  it("loan disbursement: not income, cash in, debt up", () => {
    const t = totals(postingsOf(op({ kind: "borrowing", amount: 10_000_000, commitmentId: "loan1" })));
    expect(t.income).toBe(0);
    expect(t.externalCash).toBe(10_000_000);
    expect(t.debt).toBe(10_000_000);
  });

  it("loan repayment: only interest and fees are expenses; principal reduces debt; total leaves once", () => {
    const ps = postingsOf(
      op({
        kind: "repayment",
        amount: 250_000,
        commitmentId: "loan1",
        components: { principal: 200_000, interest: 45_000, fees: 5_000 },
        allocations: [{ categoryId: "financial-fees", amount: 50_000 }],
      }),
    );
    const t = totals(ps);
    expect(t.grossExpense).toBe(50_000);
    expect(t.debt).toBe(-200_000);
    expect(t.externalCash).toBe(-250_000);
    expect(t.consumption).toBe(0);
  });

  it("rejects a repayment whose components don't add up to the total", () => {
    expect(() =>
      postingsOf(op({ kind: "repayment", amount: 250_000, commitmentId: "loan1", components: { principal: 200_000, interest: 40_000, fees: 0 } })),
    ).toThrow(AccountingError);
  });

  it("money lent: not an expense, cash out, receivable up; collection: not income, cash in, receivable down", () => {
    const lent = totals(postingsOf(op({ kind: "lending", amount: 30_000, commitmentId: "r1" })));
    expect(lent.grossExpense).toBe(0);
    expect(lent.externalCash).toBe(-30_000);
    expect(lent.receivable).toBe(30_000);
    const back = totals(postingsOf(op({ kind: "collection", amount: 10_000, commitmentId: "r1" })));
    expect(back.income).toBe(0);
    expect(back.externalCash).toBe(10_000);
    expect(back.receivable).toBe(-10_000);
  });

  it("refund: reduces net expense, category budget and consumption in the refund month; never income", () => {
    const ps = postingsOf(
      op({
        kind: "refund",
        amount: 12_000,
        date: "2026-12-05",
        linkedTo: "t-original",
        allocations: [{ categoryId: "clothes", amount: 12_000 }],
        settlements: [{ date: "2026-12-05", amount: 12_000, status: "confirmed", accountId: "bank" }],
      }),
    );
    const t = totals(ps);
    expect(t.income).toBe(0);
    expect(t.refunds).toBe(12_000);
    expect(t.netExpense).toBe(-12_000);
    expect(t.consumption).toBe(-12_000);
    expect(sum(ps, "budget", (p) => p.categoryId === "clothes")).toBe(-12_000);
    expect(ps.every((p) => p.date === "2026-12-05")).toBe(true);
    expect(t.externalCash).toBe(12_000);
  });

  it("reimbursement: reduces net expense, not consumption, not income", () => {
    const t = totals(postingsOf(op({ kind: "reimbursement", amount: 8_000, linkedTo: "t-x" })));
    expect(t.income).toBe(0);
    expect(t.reimbursements).toBe(8_000);
    expect(t.netExpense).toBe(-8_000);
    expect(t.consumption).toBe(0);
  });

  it("purchase paid by a third party: consumption only, no personal expense, no cash", () => {
    const ps = postingsOf(
      op({ kind: "expense", amount: 61_240, funding: "third_party", allocations: [{ categoryId: "groceries", amount: 61_240 }], settlements: [] }),
    );
    const t = totals(ps);
    expect(t.grossExpense).toBe(0);
    expect(t.consumption).toBe(61_240);
    expect(sum(ps, "budget")).toBe(0);
    expect(t.externalCash).toBe(0);
    expect(t.unknownExternalCash).toBe(0);
  });

  it("third-party funding is refused for anything but a purchase", () => {
    expect(() => postingsOf(op({ kind: "income", amount: 1, funding: "third_party" }))).toThrow(AccountingError);
  });
});

describe("certainty: actual totals are confirmed-only", () => {
  it("pending refunds and reimbursements stay in their own indicators", () => {
    const ps = [
      ...postingsOf(op({ id: "r", kind: "refund", amount: 5_000, status: "pending", linkedTo: "x", settlements: [] })),
      ...postingsOf(op({ id: "m", kind: "reimbursement", amount: 3_000, status: "pending", linkedTo: "x", settlements: [] })),
    ];
    const t = totals(ps);
    expect(t.refunds).toBe(0);
    expect(t.reimbursements).toBe(0);
    expect(t.netExpense).toBe(0);
    expect(t.pendingRefunds).toBe(5_000);
    expect(t.pendingReimbursements).toBe(3_000);
  });

  it("expected and unknown postings never contaminate actual measures", () => {
    const stray: Posting[] = [
      { measure: "income", amount: 999, date: day, certainty: "expected", sourceId: "x" },
      { measure: "gross_expense", amount: 999, date: day, certainty: "unknown", sourceId: "x" },
      { measure: "debt", amount: 999, date: day, certainty: "expected", sourceId: "x" },
      { measure: "external_cash", amount: -700, date: "2027-01-01", certainty: "expected", sourceId: "x" },
      { measure: "external_cash", amount: -300, date: null, certainty: "unknown", sourceId: "x" },
    ];
    const t = totals(stray);
    expect(t.income).toBe(0);
    expect(t.grossExpense).toBe(0);
    expect(t.debt).toBe(0);
    expect(t.externalCash).toBe(0);
    expect(t.expectedExternalCash).toBe(-700);
    expect(t.unknownExternalCash).toBe(-300);
  });

  it("aggregation is exact and guarded (no silent float overflow)", () => {
    const big: Posting[] = [
      { measure: "income", amount: Number.MAX_SAFE_INTEGER, date: day, certainty: "confirmed", sourceId: "a" },
      { measure: "income", amount: 1, date: day, certainty: "confirmed", sourceId: "b" },
    ];
    expect(() => totals(big)).toThrow(MoneyError);
  });
});

describe("commitment identity", () => {
  it("debt, receivable and instalment postings carry their commitment id", () => {
    const ps = [
      ...postingsOf(op({ id: "a", kind: "borrowing", amount: 500_000, commitmentId: "loanA" })),
      ...postingsOf(op({ id: "b", kind: "borrowing", amount: 200_000, commitmentId: "loanB" })),
      ...postingsOf(op({ id: "c", kind: "repayment", amount: 60_000, commitmentId: "loanA", components: { principal: 50_000, interest: 10_000, fees: 0 } })),
      ...postingsOf(op({ id: "d", kind: "lending", amount: 40_000, commitmentId: "recv1" })),
      ...postingsOf(op({ id: "e", kind: "collection", amount: 15_000, commitmentId: "recv1" })),
    ];
    expect(sum(ps, "debt", (p) => p.commitmentId === "loanA")).toBe(450_000);
    expect(sum(ps, "debt", (p) => p.commitmentId === "loanB")).toBe(200_000);
    expect(sum(ps, "receivable", (p) => p.commitmentId === "recv1")).toBe(25_000);
    expect(ps.filter((p) => ["debt", "receivable"].includes(p.measure)).every((p) => p.commitmentId)).toBe(true);
  });
});

describe("transfer legs follow their own settlement dates and certainty", () => {
  it("each leg is dated by its settlement, not by the recognition date", () => {
    const ps = postingsOf(
      op({
        kind: "transfer",
        amount: 100_000,
        date: "2026-11-28",
        accountId: "bank",
        counterAccountId: "savings",
        settlements: [
          { date: "2026-11-28", amount: 100_000, status: "confirmed", accountId: "bank" },
          { date: "2026-11-30", amount: 100_000, status: "expected", accountId: "savings" },
        ],
      }),
    );
    expect(ps.filter((p) => p.measure === "account_cash")).toEqual([
      expect.objectContaining({ accountId: "bank", amount: -100_000, date: "2026-11-28", certainty: "confirmed" }),
      expect.objectContaining({ accountId: "savings", amount: 100_000, date: "2026-11-30", certainty: "expected" }),
    ]);
  });

  it("a leg with no settlement information is unknown, never the recognition date", () => {
    const ps = postingsOf(
      op({
        kind: "transfer",
        amount: 20_000,
        accountId: "bank",
        counterAccountId: "cash",
        settlements: [{ date: day, amount: 20_000, status: "confirmed", accountId: "bank" }],
      }),
    );
    const cashLeg = ps.filter((p) => p.measure === "account_cash" && p.accountId === "cash");
    expect(cashLeg).toEqual([expect.objectContaining({ amount: 20_000, date: null, certainty: "unknown" })]);
  });

  it("refuses a settlement on a third account", () => {
    expect(() =>
      postingsOf(op({ kind: "transfer", amount: 1, accountId: "a", counterAccountId: "b", settlements: [{ date: day, amount: 1, status: "confirmed", accountId: "c" }] })),
    ).toThrow(AccountingError);
  });
});

describe("P14 instalment purchase (3 600 ₪ in 6 × 600 ₪)", () => {
  const dates = ["2026-11-10", "2026-12-10", "2027-01-10", "2027-02-10", "2027-03-10", "2027-04-10"];
  const fridge = op({
    kind: "expense",
    amount: 360_000,
    date: "2026-11-01",
    commitmentId: "inst1",
    allocations: [{ categoryId: "home", amount: 360_000 }],
    settlements: dates.map((date, i) => ({
      date,
      amount: 60_000,
      status: i < 2 ? ("confirmed" as const) : ("expected" as const),
      accountId: "bank",
    })),
  });

  it("recognises the full purchase once, on the purchase date", () => {
    const ps = postingsOf(fridge);
    expect(ps.filter((p) => p.measure === "gross_expense")).toEqual([expect.objectContaining({ amount: 360_000, date: "2026-11-01" })]);
    expect(sum(ps, "budget")).toBe(360_000);
  });

  it("each instalment is cash out on its own date; only confirmed ones are actual", () => {
    const ps = postingsOf(fridge);
    const confirmed = ps.filter((p) => p.measure === "external_cash" && p.certainty === "confirmed");
    expect(confirmed.map((p) => [p.date, p.amount])).toEqual([
      ["2026-11-10", -60_000],
      ["2026-12-10", -60_000],
    ]);
    const t = totals(ps);
    expect(t.externalCash).toBe(-120_000);
    expect(t.expectedExternalCash).toBe(-240_000);
  });

  it("the commitment is opened by the purchase and reduced by each confirmed instalment", () => {
    expect(totals(postingsOf(fridge)).installmentDebt).toBe(240_000);
  });

  it("a schedule declared complete must add up exactly", () => {
    expect(() => postingsOf({ ...fridge, scheduleComplete: true, settlements: fridge.settlements.slice(0, 5) })).toThrow(AccountingError);
    expect(() => postingsOf({ ...fridge, scheduleComplete: true })).not.toThrow();
  });

  it("an incomplete schedule stays representable, with an explicit unscheduled outstanding amount", () => {
    const partial = { ...fridge, scheduleComplete: false, settlements: fridge.settlements.slice(0, 5) };
    const ps = postingsOf(partial);
    expect(unscheduledAmount(partial)).toBe(60_000);
    expect(ps.filter((p) => p.measure === "external_cash" && p.unscheduled)).toEqual([
      expect.objectContaining({ amount: -60_000, date: null, certainty: "unknown" }),
    ]);
    expect(sum(ps, "gross_expense")).toBe(360_000);
    expect(totals(ps).installmentDebt).toBe(240_000);
  });

  it("over-scheduling is always an error", () => {
    const extra = { ...fridge, settlements: [...fridge.settlements, { date: "2027-05-10", amount: 60_000, status: "expected" as const, accountId: "bank" }] };
    expect(() => postingsOf(extra)).toThrow(AccountingError);
  });

  describe("refund that cancels the last two instalments (1 200 ₪)", () => {
    const shortened: Operation = {
      ...fridge,
      settlements: fridge.settlements.slice(0, 4),
      cancelledInstallments: 120_000,
      scheduleComplete: true,
    };
    const refund = op({
      id: "ref1",
      kind: "refund",
      amount: 120_000,
      date: "2027-01-03",
      linkedTo: fridge.id,
      commitmentId: "inst1",
      cancelsInstallments: true,
      allocations: [{ categoryId: "home", amount: 120_000 }],
      settlements: [],
    });
    const ps = [...postingsOf(shortened), ...postingsOf(refund)];

    it("returns no cash and invents no cash", () => {
      expect(ps.filter((p) => p.sourceId === "ref1" && (p.measure === "external_cash" || p.measure === "account_cash"))).toHaveLength(0);
      expect(ps.filter((p) => p.unscheduled)).toHaveLength(0);
    });

    it("still reduces net expense and the category budget in the refund month", () => {
      expect(totals(ps).netExpense).toBe(240_000);
      expect(sum(ps, "budget", (p) => p.date === "2027-01-03")).toBe(-120_000);
    });

    it("reduces the outstanding commitment exactly once", () => {
      // 3 600 − 2 × 600 paid − 1 200 cancelled = 1 200 still to pay (two expected instalments)
      expect(sum(ps, "installment_debt", (p) => p.commitmentId === "inst1")).toBe(120_000);
      expect(totals(ps).expectedExternalCash).toBe(-120_000);
      expect(installmentCancellationDifference(shortened, [refund])).toBe(0);
    });

    it("detects a cancellation without its refund, or a refund without its cancellation", () => {
      expect(installmentCancellationDifference(shortened, [])).toBe(120_000);
      expect(installmentCancellationDifference(fridge, [refund])).toBe(-120_000);
    });

    it("a refund that cancels instalments cannot also return cash", () => {
      expect(() => postingsOf({ ...refund, settlements: [{ date: "2027-01-03", amount: 120_000, status: "confirmed", accountId: "bank" }] })).toThrow(AccountingError);
    });
  });
});

describe("unknown settlement information", () => {
  it("unknown settlement date stays unknown — never replaced by the transaction date", () => {
    const ps = postingsOf(op({ kind: "expense", amount: 9_900, settlements: [{ date: null, amount: 9_900, status: "expected", accountId: null }] }));
    expect(ps.filter((p) => p.measure === "external_cash")).toEqual([expect.objectContaining({ date: null, certainty: "unknown" })]);
    expect(totals(ps).externalCash).toBe(0);
  });

  it("an expense with no settlement recorded yet has an unscheduled unknown cash posting", () => {
    const ps = postingsOf(op({ kind: "expense", amount: 1_000, settlements: [] }));
    expect(ps.filter((p) => p.measure === "external_cash")).toEqual([
      expect.objectContaining({ amount: -1_000, date: null, certainty: "unknown", unscheduled: true }),
    ]);
  });

  it("adjustment: account correction only, never income or expense", () => {
    const ps = postingsOf(op({ kind: "adjustment", amount: 2_500, direction: "out", accountId: "cash", settlements: [] }));
    const t = totals(ps);
    expect(t.income).toBe(0);
    expect(t.grossExpense).toBe(0);
    expect(t.externalCash).toBe(0);
    expect(sum(ps, "account_cash", (p) => p.accountId === "cash")).toBe(-2_500);
  });
});

describe("deferred card lifecycle: purchases + refund → card bill → bank debit", () => {
  const debit = "2026-12-02";
  const viaBill = (amount: number, status: "confirmed" | "expected" = "confirmed", date: string | null = debit) => [
    { date, amount, status, accountId: null, viaCardBill: "bill-nov" },
  ];
  const purchase = (id: string, amount: number, date: string, settlements = viaBill(amount)) =>
    op({ id, kind: "expense", amount, date, cardId: "visa", allocations: [{ categoryId: id, amount }], settlements });
  const p1 = purchase("p1", 30_000, "2026-11-05");
  const p2 = purchase("p2", 12_000, "2026-11-20");
  const r1 = op({
    id: "r1",
    kind: "refund",
    amount: 4_000,
    date: "2026-11-25",
    cardId: "visa",
    linkedTo: "p1",
    allocations: [{ categoryId: "p1", amount: 4_000 }],
    settlements: viaBill(4_000),
  });
  const bill = (amount: number, status: "confirmed" | "expected" = "confirmed") =>
    op({ id: "bill-nov", kind: "card_settlement", amount, date: debit, accountId: "bank", cardId: "visa", settlements: [{ date: debit, amount, status, accountId: "bank" }] });

  describe("fully reconciled (30 000 + 12 000 − 4 000 = 38 000)", () => {
    const b = bill(38_000);
    const linked = [p1, p2, r1];
    const all = [...linked.flatMap((o) => postingsOf(o)), ...postingsOf(b, { cardBillOps: linked })];

    it("the linked net accounts for the refund credit", () => {
      expect(cardBillLinkedNet(b, linked)).toBe(38_000);
      expect(cardBillDifference(b, linked)).toBe(0);
    });

    it("expenses and the refund are recognised on their own dates, never on the debit date", () => {
      expect(sum(all, "gross_expense")).toBe(42_000);
      expect(sum(all, "refund")).toBe(4_000);
      expect(all.filter((p) => p.date === debit && ["gross_expense", "refund", "budget"].includes(p.measure))).toHaveLength(0);
    });

    it("consolidated cash: exactly the debit, once, on the debit date", () => {
      const cash = all.filter((p) => p.measure === "external_cash" && p.certainty === "confirmed");
      expect(cash.reduce((a, p) => a + p.amount, 0)).toBe(-38_000);
      expect(cash.every((p) => p.date === debit)).toBe(true);
      expect(cash.filter((p) => p.unreconciled)).toHaveLength(0);
    });

    it("bank account: debited exactly once, by the bill", () => {
      const bank = all.filter((p) => p.measure === "account_cash" && p.accountId === "bank");
      expect(bank).toEqual([expect.objectContaining({ amount: -38_000, date: debit, sourceId: "bill-nov", certainty: "confirmed" })]);
      expect(all.filter((p) => p.measure === "account_cash" && p.sourceId !== "bill-nov")).toHaveLength(0);
    });
  });

  describe("partially reconciled: debit known, p2 not linked yet", () => {
    const b = bill(38_000);
    const linked = [p1, r1];
    const all = [...linked.flatMap((o) => postingsOf(o)), ...postingsOf(b, { cardBillOps: linked })];

    it("the missing part is posted by the bill as unreconciled, so the known debit is not understated", () => {
      expect(cardBillDifference(b, linked)).toBe(12_000);
      const cash = all.filter((p) => p.measure === "external_cash" && p.certainty === "confirmed");
      expect(cash.reduce((a, p) => a + p.amount, 0)).toBe(-38_000);
      expect(cash.filter((p) => p.unreconciled)).toEqual([expect.objectContaining({ amount: -12_000, date: debit, sourceId: "bill-nov" })]);
    });

    it("once p2 is linked, the unreconciled part disappears — no double count", () => {
      const linkedLater = [p1, r1, p2];
      const later = [...linkedLater.flatMap((o) => postingsOf(o)), ...postingsOf(b, { cardBillOps: linkedLater })];
      const cash = later.filter((p) => p.measure === "external_cash" && p.certainty === "confirmed");
      expect(cash.reduce((a, p) => a + p.amount, 0)).toBe(-38_000);
      expect(cash.filter((p) => p.unreconciled)).toHaveLength(0);
    });
  });

  describe("expected linked settlements on a confirmed bill", () => {
    const p2expected = purchase("p2", 12_000, "2026-11-20", viaBill(12_000, "expected"));
    const b = bill(38_000);
    const linked = [p1, p2expected, r1];

    it("do not reduce the unreconciled part of the confirmed debit", () => {
      expect(cardBillLinkedNet(b, linked)).toBe(26_000);
      const all = [...linked.flatMap((o) => postingsOf(o)), ...postingsOf(b, { cardBillOps: linked })];
      const actual = all.filter((p) => p.measure === "external_cash" && p.certainty === "confirmed");
      expect(actual.reduce((a, p) => a + p.amount, 0)).toBe(-38_000);
    });
  });

  describe("upcoming bill (debit not confirmed yet)", () => {
    const expectedPurchase = purchase("p3", 20_000, "2026-11-28", viaBill(20_000, "expected"));
    const b = bill(20_000, "expected");

    it("expected purchases explain an expected bill; nothing is actual yet", () => {
      expect(cardBillDifference(b, [expectedPurchase])).toBe(0);
      const all = [...postingsOf(expectedPurchase), ...postingsOf(b, { cardBillOps: [expectedPurchase] })];
      const t = totals(all);
      expect(t.externalCash).toBe(0);
      expect(t.expectedExternalCash).toBe(-20_000);
      expect(all.filter((p) => p.measure === "account_cash" && p.certainty === "confirmed")).toHaveLength(0);
    });

    it("a settlement confirmed through an unconfirmed bill is refused", () => {
      expect(() => cardBillLinkedNet(b, [p1])).toThrow(AccountingError);
    });
  });

  describe("settlement dates must agree with the debit", () => {
    it("a confirmed linked settlement dated elsewhere is refused (the money would leave twice)", () => {
      const wrongDate = purchase("p4", 5_000, "2026-11-12", viaBill(5_000, "confirmed", "2026-12-09"));
      expect(() => cardBillDifference(bill(5_000), [wrongDate])).toThrow(AccountingError);
    });
  });

  it("the bill's postings require its linked operations from the service", () => {
    expect(() => postingsOf(bill(38_000))).toThrow(AccountingError);
  });

  it("over-linking is reported as a negative difference", () => {
    expect(cardBillDifference(bill(10_000), [p1])).toBe(-20_000);
  });
});

describe("allocations", () => {
  it("must sum exactly to the categorisable amount", () => {
    expect(() => postingsOf(op({ kind: "expense", amount: 1_000, allocations: [{ categoryId: "a", amount: 999 }] }))).toThrow(AccountingError);
  });

  it("an expense without any allocation is uncategorised, not dropped", () => {
    expect(sum(postingsOf(op({ kind: "expense", amount: 700 })), "budget", (p) => p.categoryId === null)).toBe(700);
  });

  it("several lines in the same category aggregate", () => {
    const ps = postingsOf(op({ kind: "expense", amount: 300, allocations: [{ categoryId: "a", amount: 100 }, { categoryId: "a", amount: 200 }] }));
    expect(sum(ps, "budget", (p) => p.categoryId === "a")).toBe(300);
  });

  it("amounts must be positive safe integers", () => {
    expect(() => postingsOf(op({ kind: "expense", amount: -5 }))).toThrow(AccountingError);
    expect(() => postingsOf(op({ kind: "expense", amount: 1.5 }))).toThrow(AccountingError);
  });
});

/**
 * D-047 — cash withdrawn with a card is a transfer to the wallet whose out leg is paid through the card's debit.
 * Never consumption; the wallet receives the cash on the withdrawal's day; the bank account moves once, on the
 * card debit's day, carried by that debit; a payment without its split (D-046) moves the cash and nothing else.
 */
describe("cash withdrawn with a card, and a loan payment without its split", () => {
  const withdrawal = (out: Partial<Operation["settlements"][number]>): Operation =>
    op({
      kind: "transfer",
      amount: 60_000,
      date: "2031-05-04",
      accountId: "bank",
      counterAccountId: "wallet",
      cardId: "card",
      settlements: [
        { date: "2031-06-10", amount: 60_000, status: "expected", accountId: "bank", ...out },
        { date: "2031-05-04", amount: 60_000, status: "confirmed", accountId: "wallet" },
      ],
    });
  const bill = (linked: Operation[], amount = 60_000): [Operation, Operation[]] => [
    { id: "bill", kind: "card_settlement", amount, date: "2031-06-10", funding: "personal", status: "confirmed", allocations: [], accountId: "bank", cardId: "card", settlements: [{ date: "2031-06-10", amount, status: "confirmed", accountId: "bank" }] },
    linked,
  ];

  it("before its debit is known: the wallet has the cash, the account expects the debit; no expense, no consolidated cash flow", () => {
    const ps = postingsOf(withdrawal({}));
    const t = totals(ps);
    expect([t.grossExpense, t.netExpense, t.income, t.externalCash]).toEqual([0, 0, 0, 0]);
    expect(sum(ps, "account_cash", (p) => p.accountId === "wallet" && p.certainty === "confirmed" && p.date === "2031-05-04")).toBe(60_000);
    expect(sum(ps, "account_cash", (p) => p.accountId === "bank" && p.certainty === "expected" && p.date === "2031-06-10")).toBe(-60_000);
    expect(ps.some((p) => p.measure === "budget" || p.measure === "consumption")).toBe(false);
  });

  it("paid through the card's debit: the debit carries the bank movement — once; the withdrawal explains it in full", () => {
    const w = withdrawal({ accountId: null, status: "confirmed", viaCardBill: "bill" } as never);
    const ps = postingsOf(w);
    // the withdrawal itself no longer posts the bank account: only the wallet
    expect(ps.filter((p) => p.measure === "account_cash").map((p) => [p.accountId, p.amount, p.date])).toEqual([["wallet", 60_000, "2031-05-04"]]);
    expect(unscheduledAmount(w, "out")).toBe(0);
    const [b, linked] = bill([w]);
    expect(cardBillLinkedNet(b, linked)).toBe(60_000);
    expect(cardBillDifference(b, linked)).toBe(0);
    // the debit posts the account once, with nothing left unexplained
    const bp = postingsOf(b, { cardBillOps: linked });
    expect(sum(bp, "account_cash", (p) => p.accountId === "bank")).toBe(-60_000);
    expect(bp.some((p) => p.unreconciled)).toBe(false);
    // a purchase and a withdrawal on the same debit add up; a missing fee stays an unexplained part
    const purchase = op({ id: "p", kind: "expense", amount: 4_000, settlements: [{ date: "2031-06-10", amount: 4_000, status: "confirmed", accountId: null as never, viaCardBill: "bill" }] });
    const [b2, linked2] = bill([w, purchase], 64_350);
    expect(cardBillDifference(b2, linked2)).toBe(350);
  });

  it("a transfer leg that belongs to neither account is still refused", () => {
    expect(() => postingsOf(op({ kind: "transfer", amount: 1, accountId: "a", counterAccountId: "b", settlements: [{ date: day, amount: 1, status: "confirmed", accountId: "c" }] }))).toThrow(AccountingError);
  });

  it("a loan payment without its split: the cash leaves once; no expense, no principal repaid, no budget", () => {
    const ps = postingsOf(op({ kind: "repayment", amount: 130_000, commitmentId: "loan" }));
    const t = totals(ps);
    expect([t.grossExpense, t.netExpense, t.debt, t.externalCash]).toEqual([0, 0, 0, -130_000]);
    expect(sum(ps, "account_cash")).toBe(-130_000);
    expect(ps.some((p) => p.measure === "debt" || p.measure === "budget")).toBe(false);
  });
});
