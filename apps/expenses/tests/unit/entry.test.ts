import { describe, expect, it } from "vitest";

import { postingsOf, totals, validateOperation } from "@/domain/accounting";
import { parseShekels } from "@/domain/money";
import { type EntryContext, type EntryDraft, allocationState, buildEntry, debitDateOf, fuelAmount, draftFromFavorite, draftFromTransaction, emptyDraft, entryDirection, entryKindOf, favoriteFromDraft } from "@/domain/entry";

const ctx: EntryContext = {
  today: "2026-11-18",
  cards: [
    { id: "visa", accountId: "leumi", debitType: "deferred", debitDay: 10 },
    { id: "debit", accountId: "leumi", debitType: "immediate", debitDay: null },
    { id: "max31", accountId: "leumi", debitType: "deferred", debitDay: 31 },
  ],
  methods: [{ id: "bit", accountId: "leumi" }],
  cashAccountId: "wallet",
  cibusAccountId: "cibus",
  bankAccountIds: ["leumi"],
  original: null,
  feesCategoryId: "fees",
};

const draft = (over: Partial<EntryDraft>): EntryDraft => ({ ...emptyDraft("expense", "2026-11-18", "cash"), ...over });
const ok = (d: EntryDraft, c: EntryContext = ctx) => {
  const r = buildEntry(d, c);
  if (!r.ok) throw new Error(`unexpected errors: ${r.errors.join(", ")}`);
  return r.value;
};
const errors = (d: EntryDraft, c: EntryContext = ctx) => {
  const r = buildEntry(d, c);
  return r.ok ? [] : r.errors;
};
/** Every built transaction must satisfy the accounting model's own validation. */
const valid = (t: ReturnType<typeof ok>["transaction"]) =>
  validateOperation({
    id: "x",
    kind: t.kind,
    amount: t.amount,
    date: t.date,
    funding: t.funding,
    status: t.status,
    allocations: t.allocations.map((a) => ({ categoryId: a.categoryId, amount: a.amount })),
    settlements: t.settlements.map((s) => ({ date: s.date, amount: s.amount, status: s.status, accountId: s.accountId })),
    scheduleComplete: t.scheduleComplete,
    accountId: t.accountId ?? undefined,
    counterAccountId: t.counterAccountId ?? undefined,
    cardId: t.cardId ?? undefined,
    commitmentId: t.commitmentId ?? (t.kind === "expense" && t.scheduleComplete ? "new" : undefined),
    components: t.components ?? undefined,
    direction: t.direction ?? undefined,
  });

describe("quick add: the default expense", () => {
  it("needs only an amount and a category; cash is settled on the day, on the cash account", () => {
    const t = ok(draft({ amount: "42,50", categoryId: "groceries" })).transaction;
    expect(t).toMatchObject({ kind: "expense", amount: 4250, date: "2026-11-18", method: "cash", funding: "personal", status: "confirmed" });
    expect(t.allocations).toEqual([{ categoryId: "groceries", amount: 4250, label: null }]);
    expect(t.settlements).toEqual([{ date: "2026-11-18", amount: 4250, status: "confirmed", accountId: "wallet" }]);
    valid(t);
  });

  it("reports what is missing", () => {
    expect(errors(draft({ amount: "", categoryId: null }))).toEqual(["amount", "category"]);
    expect(errors(draft({ amount: "12.345", categoryId: "x" }))).toEqual(["amount"]);
    expect(errors(draft({ amount: "0", categoryId: "x" }))).toEqual(["amount"]);
    expect(errors(draft({ amount: "10", categoryId: "x", date: "2026-02-30" }))).toEqual(["date"]);
  });

  it("cash is rounded to 10 agorot: the transaction is what was paid, the rounding is kept for display", () => {
    const b = ok(draft({ amount: "12,34", categoryId: "groceries" }));
    expect(b.transaction.amount).toBe(1230);
    expect(b.transaction.cashRounding).toBe(-4);
    expect(b.transaction.allocations[0]!.amount).toBe(1230);
    expect(ok(draft({ amount: "12,35", categoryId: "g" })).transaction).toMatchObject({ amount: 1240, cashRounding: 5 });
    // other payment methods are never rounded
    expect(ok(draft({ amount: "12,34", categoryId: "g", payment: "card:debit" })).transaction).toMatchObject({ amount: 1234, cashRounding: 0 });
  });

  it("an immediate card is debited on the day on its account; a deferred card on its day next month (expected)", () => {
    const debit = ok(draft({ amount: "100", categoryId: "g", payment: "card:debit" })).transaction;
    expect(debit).toMatchObject({ method: "card", cardId: "debit", accountId: "leumi" });
    expect(debit.settlements).toEqual([{ date: "2026-11-18", amount: 10000, status: "confirmed", accountId: "leumi" }]);
    const visa = ok(draft({ amount: "100", categoryId: "g", payment: "card:visa" })).transaction;
    expect(visa.settlements).toEqual([{ date: "2026-12-10", amount: 10000, status: "expected", accountId: "leumi" }]);
    const max = ok(draft({ amount: "100", categoryId: "g", payment: "card:max31", date: "2027-01-20" })).transaction;
    expect(max.settlements[0]!.date).toBe("2027-02-28");
    valid(visa);
  });

  it("a debit date typed by the user replaces the estimate (still expected until the statement)", () => {
    const t = ok(draft({ amount: "100", categoryId: "g", payment: "card:visa", settlementDate: "2026-12-02" })).transaction;
    expect(t.settlements).toEqual([{ date: "2026-12-02", amount: 10000, status: "expected", accountId: "leumi" }]);
  });

  it("a future-dated cash or immediate payment is expected, not confirmed", () => {
    expect(ok(draft({ amount: "10", categoryId: "g", date: "2026-11-20" })).transaction.settlements[0]!.status).toBe("expected");
  });

  it("Cibus and custom payment methods settle on their account", () => {
    expect(ok(draft({ amount: "50", categoryId: "g", payment: "cibus" })).transaction).toMatchObject({ method: "cibus", accountId: "cibus" });
    const bit = ok(draft({ amount: "50", categoryId: "g", payment: "pm:bit" })).transaction;
    expect(bit).toMatchObject({ method: "bank", paymentMethodId: "bit", accountId: "leumi" });
    expect(errors(draft({ amount: "50", categoryId: "g", payment: "card:unknown" }))).toEqual(["payment"]);
  });
});

describe("quick add: litres, detail lines, split", () => {
  it("litres × price per litre gives the amount (fuel), rounded once; cash rounding applies after", () => {
    const t = ok(draft({ categoryId: "fuel", payment: "card:debit", liters: { quantity: "32,4", pricePerLiter: "7,05" } })).transaction;
    expect(t).toMatchObject({ amount: 22842, litersMilli: 32400, pricePerLiter: 705 });
    const cash = ok(draft({ categoryId: "fuel", liters: { quantity: "32,4", pricePerLiter: "7,05" } })).transaction;
    expect(cash).toMatchObject({ amount: 22840, cashRounding: -2 });
    expect(errors(draft({ categoryId: "fuel", liters: { quantity: "0", pricePerLiter: "7" } }))).toEqual(["liters"]);
  });

  it("FIN-005: the fuel amount depends only on quantity and unit price — no category needed, point or comma, exact rounding, cash rounding apart", () => {
    // 32.5 × 7.05 = 229.125 → 229.13 exactly rounded; paid in cash 229.10 (−0.03)
    for (const l of [{ quantity: "32.5", pricePerLiter: "7.05" }, { quantity: "32,5", pricePerLiter: "7,05" }, { quantity: " 32,5 ", pricePerLiter: "7,05 ₪" }]) {
      expect(fuelAmount(l, false)).toEqual({ litersMilli: 32500, pricePerLiter: 705, gross: 22913, paid: 22913, rounding: 0 });
      expect(fuelAmount(l, true)).toEqual({ litersMilli: 32500, pricePerLiter: 705, gross: 22913, paid: 22910, rounding: -3 });
    }
    // missing or invalid input: no amount at all (never a stale one)
    for (const l of [{ quantity: "", pricePerLiter: "7,05" }, { quantity: "32,5", pricePerLiter: "" }, { quantity: "abc", pricePerLiter: "7" }, { quantity: "32,5", pricePerLiter: "0" }, { quantity: "-3", pricePerLiter: "7" }]) expect(fuelAmount(l, false)).toBeNull();
    // the category is still required to save, and the amount typed before litres is ignored
    const noCategory = draft({ categoryId: null, payment: "card:debit", amount: "999", liters: { quantity: "32.5", pricePerLiter: "7.05" } });
    expect(errors(noCategory)).toEqual(["category"]);
    expect(ok({ ...noCategory, categoryId: "fuel" }).transaction).toMatchObject({ amount: 22913, cashRounding: 0 });
    expect(ok(draft({ categoryId: "fuel", amount: "999", liters: { quantity: "32,5", pricePerLiter: "7,05" } })).transaction).toMatchObject({ amount: 22910, cashRounding: -3 });
    // clearing the unit price never falls back to the typed amount
    expect(errors(draft({ categoryId: "fuel", amount: "999", liters: { quantity: "32,5", pricePerLiter: "" } }))).toEqual(["liters"]);
  });

  it("detail lines are one expense: labelled allocation lines in the main category that add up to the amount", () => {
    const t = ok(
      draft({
        amount: "30",
        categoryId: "health",
        payment: "card:debit",
        lines: [
          { label: "Shampoing", amount: "18" },
          { label: "Savon", amount: "12" },
        ],
      }),
    ).transaction;
    expect(t.allocations).toEqual([
      { categoryId: "health", amount: 1800, label: "Shampoing" },
      { categoryId: "health", amount: 1200, label: "Savon" },
    ]);
    expect(errors(draft({ amount: "30", categoryId: "h", lines: [{ label: "A", amount: "10" }] }))).toEqual(["lines"]);
  });

  it("a split spreads one expense over several categories; with cash rounding the residual goes by largest remainder", () => {
    const t = ok(
      draft({
        amount: "100,05",
        categoryId: null,
        split: [
          { categoryId: "groceries", amount: "60,03" },
          { categoryId: "home", amount: "40,02" },
        ],
      }),
    ).transaction;
    expect(t.amount).toBe(10010);
    expect(t.allocations.map((a) => a.amount)).toEqual([6006, 4004]);
    expect(t.allocations.reduce((s, a) => s + a.amount, 0)).toBe(t.amount);
    expect(errors(draft({ amount: "100", categoryId: null, split: [{ categoryId: "a", amount: "50" }] }))).toEqual(["split"]);
    expect(errors(draft({ amount: "100", categoryId: null, split: [{ categoryId: "a", amount: "100" }, { categoryId: "b", amount: "0" }] }))).toEqual(["split"]);
    valid(t);
  });
});

describe("quick add: other operation types", () => {
  it("income: category and credited account", () => {
    const t = ok({ ...emptyDraft("income", "2026-11-10", "cash"), amount: "17400", categoryId: "salary", accountId: "leumi", counterparty: "Employeur" }).transaction;
    expect(t).toMatchObject({ kind: "income", accountId: "leumi", counterparty: "Employeur" });
    expect(t.settlements).toEqual([{ date: "2026-11-10", amount: 1740000, status: "confirmed", accountId: "leumi" }]);
    expect(errors({ ...emptyDraft("income", "2026-11-10", "cash"), amount: "1", categoryId: "s" })).toEqual(["accounts"]);
    valid(t);
  });

  it("transfer: two different accounts, one leg each", () => {
    const t = ok({ ...emptyDraft("transfer", "2026-11-10", "cash"), amount: "500", accountId: "leumi", toAccountId: "wallet" }).transaction;
    expect(t).toMatchObject({ kind: "transfer", accountId: "leumi", counterAccountId: "wallet", allocations: [] });
    expect(t.settlements).toEqual([
      { date: "2026-11-10", amount: 50000, status: "confirmed", accountId: "leumi" },
      { date: "2026-11-10", amount: 50000, status: "confirmed", accountId: "wallet" },
    ]);
    expect(errors({ ...emptyDraft("transfer", "2026-11-10", "cash"), amount: "5", accountId: "leumi", toAccountId: "leumi" })).toEqual(["accounts"]);
    valid(t);
  });

  it("refund (D-001): linked to the purchase, inherits its categories in proportion, never income", () => {
    const original = { id: "p1", amount: 30000, allocations: [{ categoryId: "clothes", amount: 20000 }, { categoryId: "shoes", amount: 10000 }] };
    const t = ok({ ...emptyDraft("refund", "2026-11-18", "card:visa"), amount: "100", linkedTo: "p1" }, { ...ctx, original }).transaction;
    expect(t).toMatchObject({ kind: "refund", linkedTo: "p1", status: "confirmed" });
    expect(t.allocations).toEqual([
      { categoryId: "clothes", amount: 6667, label: null },
      { categoryId: "shoes", amount: 3333, label: null },
    ]);
    expect(t.settlements[0]).toMatchObject({ status: "expected", date: "2026-12-10" });
    expect(errors({ ...emptyDraft("refund", "2026-11-18", "cash"), amount: "10" })).toEqual(["original"]);
    expect(errors({ ...emptyDraft("refund", "2026-11-18", "cash"), amount: "400", linkedTo: "p1" }, { ...ctx, original })).toEqual(["refundTooLarge"]);
    valid(t);
  });

  it("reimbursement: received is settled; expected stays pending with no cash (never reduces confirmed net expense)", () => {
    const received = ok({ ...emptyDraft("reimbursement", "2026-11-18", "cash"), amount: "80", accountId: "leumi", counterparty: "Maccabi", categoryId: "health" }).transaction;
    expect(received).toMatchObject({ kind: "reimbursement", status: "confirmed", counterparty: "Maccabi" });
    expect(received.settlements).toHaveLength(1);
    const expected = ok({ ...emptyDraft("reimbursement", "2026-11-18", "cash"), amount: "80", accountId: "leumi", expected: true, categoryId: "health" }).transaction;
    expect(expected).toMatchObject({ status: "pending", settlements: [] });
    valid(expected);
  });

  it("loan and debt movements need their commitment; a repayment is principal + interest + fees", () => {
    const pay = ok({
      ...emptyDraft("loan_pay", "2026-11-10", "cash"),
      accountId: "leumi",
      commitmentId: "mortgage",
      components: { principal: "3000", interest: "1100", fees: "20" },
    });
    expect(pay.transaction).toMatchObject({ kind: "repayment", amount: 412000, components: { principal: 300000, interest: 110000, fees: 2000 } });
    expect(pay.transaction.allocations).toEqual([{ categoryId: "fees", amount: 112000, label: null }]);
    valid(pay.transaction);
    expect(errors({ ...emptyDraft("loan_pay", "2026-11-10", "cash"), accountId: "leumi", components: { principal: "1", interest: "0", fees: "0" } })).toEqual(["commitment"]);
    const debtPay = ok({ ...emptyDraft("debt_pay", "2026-11-10", "cash"), amount: "500", accountId: "wallet", commitmentId: "yossi" }).transaction;
    expect(debtPay).toMatchObject({ kind: "repayment", components: { principal: 50000, interest: 0, fees: 0 }, allocations: [] });
  });

  it("borrowing from a person or lending creates the commitment named after them when none is chosen", () => {
    const lent = ok({ ...emptyDraft("lent", "2026-11-10", "cash"), amount: "800", accountId: "wallet", counterparty: "Noa" });
    expect(lent.transaction.kind).toBe("lending");
    expect(lent.commitment).toEqual({ type: "receivable", name: "Noa", counterparty: "Noa" });
    const borrowed = ok({ ...emptyDraft("debt_in", "2026-11-10", "cash"), amount: "1000", accountId: "leumi", counterparty: "Yossi" });
    expect(borrowed.commitment).toEqual({ type: "debt", name: "Yossi", counterparty: "Yossi" });
    expect(errors({ ...emptyDraft("lent", "2026-11-10", "cash"), amount: "8", accountId: "wallet" })).toEqual(["counterparty"]);
  });

  it("instalment purchase (P14): one expense, an instalment commitment, N expected debits keeping the day; fees are a separate expense", () => {
    const b = ok({
      ...emptyDraft("installment", "2026-11-18", "card:visa"),
      amount: "3600",
      categoryId: "home",
      installments: { count: "6", first: "2026-12-31", fees: "45" },
    });
    expect(b.transaction).toMatchObject({ kind: "expense", amount: 360000, scheduleComplete: true, cardId: "visa" });
    expect(b.commitment).toEqual({ type: "installment", name: null, counterparty: null });
    expect(b.transaction.settlements.map((s) => s.date)).toEqual(["2026-12-31", "2027-01-31", "2027-02-28", "2027-03-31", "2027-04-30", "2027-05-31"]);
    expect(b.transaction.settlements.every((s) => s.amount === 60000 && s.status === "expected" && s.accountId === "leumi")).toBe(true);
    expect(b.fees).toMatchObject({ kind: "expense", amount: 4500, allocations: [{ categoryId: "fees", amount: 4500, label: null }] });
    const uneven = ok({ ...emptyDraft("installment", "2026-11-18", "card:visa"), amount: "100", categoryId: "h", installments: { count: "3", first: "2026-12-10", fees: "" } });
    expect(uneven.transaction.settlements.map((s) => s.amount)).toEqual([3334, 3333, 3333]);
    expect(uneven.fees).toBeNull();
    expect(errors({ ...emptyDraft("installment", "2026-11-18", "card:visa"), amount: "100", categoryId: "h", installments: { count: "1", first: "2026-12-10", fees: "" } })).toEqual(["installments"]);
    expect(errors({ ...emptyDraft("installment", "2026-11-18", "cash"), amount: "100", categoryId: "h", installments: { count: "3", first: "2026-12-10", fees: "" } })).toEqual(["payment"]);
    valid(b.transaction);
  });

  it("third-party purchase: consumption only — no cash, no settlement, a payer", () => {
    const t = ok({ ...emptyDraft("thirdparty", "2026-11-18", "cash"), amount: "250", categoryId: "restaurant", counterparty: "Parents" }).transaction;
    expect(t).toMatchObject({ kind: "expense", funding: "third_party", settlements: [], method: null, counterparty: "Parents" });
    expect(errors({ ...emptyDraft("thirdparty", "2026-11-18", "cash"), amount: "250", categoryId: "r" })).toEqual(["counterparty"]);
    valid(t);
  });

  it("adjustment: a signed amount on one account with a mandatory reason", () => {
    const t = ok({ ...emptyDraft("adjust", "2026-11-18", "cash"), amount: "-12,40", accountId: "wallet", note: "Écart de caisse" }).transaction;
    expect(t).toMatchObject({ kind: "adjustment", amount: 1240, direction: "out", accountId: "wallet", note: "Écart de caisse" });
    expect(errors({ ...emptyDraft("adjust", "2026-11-18", "cash"), amount: "5", accountId: "wallet" })).toEqual(["reason"]);
    valid(t);
  });

  it("direction is a property of the type (not of income or expense nature)", () => {
    expect(["expense", "income", "transfer", "refund", "loan_in", "loan_pay", "lent", "recv_pay", "thirdparty"].map((k) => entryDirection(k as never, 1))).toEqual([
      "out",
      "in",
      "neutral",
      "in",
      "in",
      "out",
      "out",
      "in",
      "none",
    ]);
    expect(entryDirection("adjust", -1)).toBe("out");
  });
});

describe("nature, recurrence and notes are carried over", () => {
  it("keeps fixed / variable, the recurring flag and the note", () => {
    const t = ok(draft({ amount: "10", categoryId: "g", fixedVariable: "fixed", recurring: true, note: "  loyer  " })).transaction;
    expect(t).toMatchObject({ fixedVariable: "fixed", recurring: true, note: "loyer" });
  });
});

describe("back to the form (edit, duplicate, favourites)", () => {
  const stored = (t: ReturnType<typeof ok>["transaction"], commitmentType: string | null = null) => ({
    ...t,
    kind: t.kind,
    commitmentType,
    settlements: t.settlements.map((s) => ({ ...s, viaCardBill: false })),
  });
  const roundTrip = (d: EntryDraft, c: EntryContext = ctx, commitmentType: string | null = null) => {
    const first = ok(d, c).transaction;
    const back = draftFromTransaction(stored(first, commitmentType), "edit", ctx.today)!;
    expect(ok(back, c).transaction).toEqual(first);
  };

  it("an edited transaction rebuilds exactly (cash rounding, litres, lines, split, deferred debit, adjustment)", () => {
    roundTrip(draft({ amount: "12,34", categoryId: "g" }));
    roundTrip(draft({ categoryId: "fuel", liters: { quantity: "32,4", pricePerLiter: "7,05" } }));
    roundTrip(draft({ amount: "30", categoryId: "h", payment: "card:debit", lines: [{ label: "A", amount: "18" }, { label: "B", amount: "12" }] }));
    roundTrip(draft({ amount: "100,05", categoryId: null, split: [{ categoryId: "a", amount: "60,03" }, { categoryId: "b", amount: "40,02" }] }));
    roundTrip(draft({ amount: "100", categoryId: "g", payment: "card:visa" }));
    roundTrip({ ...emptyDraft("adjust", "2026-11-18", "cash"), amount: "-12,40", accountId: "wallet", note: "Écart" });
    roundTrip({ ...emptyDraft("transfer", "2026-11-10", "cash"), amount: "500", accountId: "leumi", toAccountId: "wallet" });
  });

  it("a duplicate starts today, without the original's link or debit date", () => {
    const t = ok(draft({ amount: "100", categoryId: "g", payment: "card:visa", date: "2026-10-03", settlementDate: "2026-11-05" })).transaction;
    const dup = draftFromTransaction(stored(t), "duplicate", "2026-11-18")!;
    expect(dup).toMatchObject({ date: "2026-11-18", settlementDate: null, linkedTo: null, amount: "100,00", payment: "card:visa" });
  });

  it("entry kind of stored transactions", () => {
    expect(entryKindOf({ kind: "expense", funding: "third_party", commitmentType: null })).toBe("thirdparty");
    expect(entryKindOf({ kind: "expense", funding: "personal", commitmentType: "installment" })).toBe("installment");
    expect(entryKindOf({ kind: "repayment", funding: "personal", commitmentType: "debt" })).toBe("debt_pay");
    expect(entryKindOf({ kind: "card_settlement", funding: "personal", commitmentType: null })).toBeNull();
  });

  it("a favourite keeps only chosen fields, no amount by default; it opens a form for today", () => {
    const d = draft({ amount: "18", categoryId: "cafe", merchantId: "aroma", payment: "card:visa", date: "2026-10-01", note: "matin" });
    const fav = favoriteFromDraft(d, ["category", "merchant", "payment"]);
    expect(fav).toEqual({ kind: "expense", amount: null, categoryId: "cafe", merchantId: "aroma", storeId: null, payment: "card:visa", accountId: null, toAccountId: null, counterparty: null, fixedVariable: null, recurring: false, note: null, envelopeId: null });
    expect(favoriteFromDraft(d, ["amount"]).amount).toBe("18");
    const opened = draftFromFavorite(fav, "2026-11-18", "cash");
    expect(opened).toMatchObject({ date: "2026-11-18", amount: "", categoryId: "cafe", payment: "card:visa", settlementDate: null, linkedTo: null });
    expect(draftFromFavorite({ ...fav, payment: null }, "2026-11-18", "cash").payment).toBe("cash");
  });
});

describe("cash rounding (D-012, approved): the amount paid is the expense", () => {
  const asOperation = (t: ReturnType<typeof ok>["transaction"]) => ({
    id: "x",
    kind: t.kind,
    amount: t.amount,
    date: t.date,
    funding: t.funding,
    status: t.status,
    allocations: t.allocations.map((a) => ({ categoryId: a.categoryId, amount: a.amount })),
    settlements: t.settlements.map((s) => ({ date: s.date, amount: s.amount, status: s.status, accountId: s.accountId })),
    accountId: t.accountId ?? undefined,
  });

  it("keeps exact, paid and signed difference: exact = amount − cashRounding", () => {
    for (const [typed, paid, diff] of [
      ["12,34", 1230, -4],
      ["12,35", 1240, 5],
      ["12,30", 1230, 0],
      ["0,04", 0, -4],
    ] as const) {
      const r = buildEntry(draft({ amount: typed, categoryId: "g" }), ctx);
      if (paid === 0) {
        expect(r.ok).toBe(false); // nothing paid: not an expense
        continue;
      }
      if (!r.ok) throw new Error(r.errors.join());
      expect([r.value.transaction.amount, r.value.transaction.cashRounding]).toEqual([paid, diff]);
      expect(r.value.transaction.amount - r.value.transaction.cashRounding).toBe(parseShekelsStrict(typed));
    }
  });

  it("expense, budget and cash postings all use the paid amount; no posting for the rounding itself", () => {
    const t = ok(draft({ amount: "100,05", categoryId: null, split: [{ categoryId: "a", amount: "60,03" }, { categoryId: "b", amount: "40,02" }] })).transaction;
    const ps = postingsOf(asOperation(t));
    const sum = (m: string) => ps.filter((p) => p.measure === m).reduce((s, p) => s + p.amount, 0);
    expect(totals(ps).grossExpense).toBe(10010);
    expect(sum("budget")).toBe(10010);
    expect(sum("external_cash")).toBe(-10010);
    expect(ps.some((p) => Math.abs(p.amount) <= 5)).toBe(false);
  });

  it("the residual is spread by largest remainder, deterministically (ties to the first line)", () => {
    const split = [
      { categoryId: "a", amount: "0,05" },
      { categoryId: "b", amount: "0,05" },
      { categoryId: "c", amount: "0,05" },
    ];
    const a = ok(draft({ amount: "0,15", categoryId: null, split })).transaction;
    expect(a.amount).toBe(20);
    expect(a.allocations.map((x) => x.amount)).toEqual([7, 7, 6]);
    expect(ok(draft({ amount: "0,15", categoryId: null, split })).transaction.allocations).toEqual(a.allocations);
  });
});

function parseShekelsStrict(s: string): number {
  const v = parseShekels(s);
  if (v === null) throw new Error(s);
  return v;
}

describe("Phase 4 entry checks", () => {
  it("a loan repayment's split must add up to the debited amount when it is typed", () => {
    const base = { kind: "loan_pay" as const, accountId: "a1", commitmentId: "l1", components: { principal: "3 205,80", interest: "902,20", fees: "12" } };
    expect(buildEntry(draft({ ...base, amount: "" }), ctx).ok).toBe(true);
    expect(buildEntry(draft({ ...base, amount: "4 120" }), ctx).ok).toBe(true);
    const r = buildEntry(draft({ ...base, amount: "4 100" }), ctx);
    expect(r.ok ? [] : r.errors).toEqual(["components"]);
  });

  it("a personal debt is never repaid beyond what is outstanding (unknown outstanding: no check)", () => {
    const d = draft({ kind: "debt_pay", amount: "600", accountId: "a1", commitmentId: "d1" });
    const r = buildEntry(d, { ...ctx, outstanding: 50000 });
    expect(r.ok ? [] : r.errors).toEqual(["exceedsOutstanding"]);
    expect(buildEntry(d, { ...ctx, outstanding: 60000 }).ok).toBe(true);
    expect(buildEntry(d, { ...ctx, outstanding: null }).ok).toBe(true);
  });
});

describe("direct debit / transfer from an account (method « bank »)", () => {
  it("settles on the account on the day; an unknown or cash account is refused; round-trips through the form", () => {
    const t = ok(draft({ amount: "180", categoryId: "g", payment: "bank:leumi" })).transaction;
    expect(t).toMatchObject({ method: "bank", accountId: "leumi", cardId: null, paymentMethodId: null, cashRounding: 0 });
    expect(t.settlements).toEqual([{ date: "2026-11-18", amount: 18000, status: "confirmed", accountId: "leumi" }]);
    const bad = buildEntry(draft({ amount: "180", categoryId: "g", payment: "bank:wallet" }), ctx);
    expect(bad.ok ? [] : bad.errors).toEqual(["payment"]);
  });
});

describe("UI-031 debit date shown while entering, from the date and payment method only", () => {
  const cards = [
    { id: "def", debitType: "deferred" as const, debitDay: 10 },
    { id: "imm", debitType: "immediate" as const, debitDay: null },
  ];
  const base = { kind: "expense" as const, date: "2026-11-18", settlementDate: null };
  it("deferred card: estimated; immediate card, cash: the same day; manual: as typed; third party: not applicable — without a category", () => {
    expect(debitDateOf({ ...base, payment: "card:def" }, cards)).toEqual({ kind: "estimated", date: "2026-12-10" });
    expect(debitDateOf({ ...base, payment: "card:imm" }, cards)).toEqual({ kind: "immediate", date: "2026-11-18" });
    expect(debitDateOf({ ...base, payment: "cash" }, cards)).toEqual({ kind: "immediate", date: "2026-11-18" });
    expect(debitDateOf({ ...base, payment: "card:def", settlementDate: "2026-12-02" }, cards)).toEqual({ kind: "manual", date: "2026-12-02" });
    expect(debitDateOf({ ...base, kind: "thirdparty", payment: "cash" }, cards)).toEqual({ kind: "not_applicable", date: null });
    // the same as the amount the entry would book
    for (const payment of ["card:visa", "card:debit", "cash"]) {
      const t = ok(draft({ amount: "40", categoryId: "groceries", payment })).transaction;
      expect(t.settlements[0]!.date).toBe(debitDateOf({ ...base, payment }, ctx.cards).date);
    }
  });
});

describe("UI-032 / UI-034 / UI-035 allocation and detail states", () => {
  it("positive remaining and excess amounts; complete only when amounts match and every split line has a category", () => {
    const split = { categories: true };
    expect(allocationState("100", [{ amount: "60", categoryId: "a" }, { amount: "30", categoryId: "b" }], split)).toEqual({ state: "remaining", amount: 1000 });
    expect(allocationState("100", [{ amount: "70", categoryId: "a" }, { amount: "50", categoryId: "b" }], split)).toEqual({ state: "excess", amount: 2000 });
    expect(allocationState("100", [{ amount: "70", categoryId: "a" }, { amount: "30", categoryId: null }], split)).toEqual({ state: "missing_categories", amount: 0 });
    expect(allocationState("100", [{ amount: "70", categoryId: "a" }, { amount: "30", categoryId: "b" }], split)).toEqual({ state: "complete", amount: 0 });
    // detail lines: no category needed
    expect(allocationState("10,50", [{ amount: "10,50" }], { categories: false })).toEqual({ state: "complete", amount: 0 });
    expect(allocationState("", [{ amount: "5" }], { categories: false })).toEqual({ state: "no_total", amount: 0 });
  });
});

describe("QA11-12 an instalment purchase is summarised by its own schedule", () => {
  it("first instalment and count, never the deferred card's ordinary debit day; incomplete schedule said as such", () => {
    const cards = [{ id: "visa", debitType: "deferred" as const, debitDay: 10 }];
    const d = { kind: "installment" as const, date: "2026-12-08", payment: "card:visa", settlementDate: null, installments: { count: "12", first: "2026-12-08", fees: "" } };
    expect(debitDateOf(d, cards)).toEqual({ kind: "schedule", date: "2026-12-08", count: 12 });
    expect(debitDateOf({ ...d, installments: { count: "", first: "2026-12-08", fees: "" } }, cards)).toEqual({ kind: "schedule", date: "2026-12-08", count: null });
    // the booked schedule agrees: twelve debits of 100 ILS from the first instalment date
    const t = ok(draft({ kind: "installment", amount: "1200", categoryId: "home", payment: "card:visa", installments: { count: "12", first: "2026-12-08", fees: "" } })).transaction;
    expect(t.settlements).toHaveLength(12);
    expect(t.settlements[0]).toMatchObject({ date: "2026-12-08", amount: 10000 });
    expect(t.settlements.map((s) => s.date)).not.toContain("2027-01-10");
  });
});
