import { describe, expect, it } from "vitest";

import {
  type RecurringRule,
  type RuleVersion,
  type StoredOccurrence,
  likelyEntered,
  listOccurrences,
  matchCandidates,
  occurrenceMovement,
} from "@/domain/occurrences";

const version = (over: Partial<RuleVersion> = {}): RuleVersion => ({
  effectiveDate: "2026-09-15",
  frequency: "m1",
  anchor: "2026-09-15",
  day: null,
  every: 1,
  unit: "month",
  kind: "expense",
  amount: 18000,
  amountKnown: true,
  categoryId: "c-home",
  merchantId: "m-vaad",
  payment: { kind: "account", accountId: "a1", cardId: null, methodId: null },
  commitmentId: null,
  ...over,
});
const rule = (over: Partial<RecurringRule> = {}): RecurringRule => ({ id: "r1", name: "Vaad bayit", endDate: null, disabled: false, archived: false, versions: [version()], ...over });

describe("occurrences: computed from the versions, merged with what the user decided", () => {
  it("upcoming / awaiting (with days late), amounts from the version in force", () => {
    const occ = listOccurrences(rule(), [], "2026-10-01", "2026-12-31", "2026-11-18");
    expect(occ.map((o) => [o.dueDate, o.state, o.overdueDays, o.amount])).toEqual([
      ["2026-10-15", "awaiting", 34, 18000],
      ["2026-11-15", "awaiting", 3, 18000],
      ["2026-12-15", "upcoming", 0, 18000],
    ]);
  });

  it("confirmed / ignored / adjusted rows win; nothing is generated twice (idempotent)", () => {
    const stored: StoredOccurrence[] = [
      { dueDate: "2026-10-15", resolution: "confirmed", transactionId: "t1", amountOverride: null, dateOverride: null, how: "matched" },
      { dueDate: "2026-11-15", resolution: "ignored", transactionId: null, amountOverride: null, dateOverride: null, how: null },
      { dueDate: "2026-12-15", resolution: null, transactionId: null, amountOverride: 20000, dateOverride: "2026-12-17", how: null },
    ];
    const a = listOccurrences(rule(), stored, "2026-10-01", "2026-12-31", "2026-11-18");
    expect(a.map((o) => [o.dueDate, o.date, o.state, o.amount, o.adjusted])).toEqual([
      ["2026-10-15", "2026-10-15", "confirmed", 18000, false],
      ["2026-11-15", "2026-11-15", "ignored", 18000, false],
      ["2026-12-15", "2026-12-17", "upcoming", 20000, true],
    ]);
    expect(listOccurrences(rule(), stored, "2026-10-01", "2026-12-31", "2026-11-18")).toEqual(a);
  });

  it("a new version changes the dates and amounts from its effective date only; resolved past rows stay", () => {
    const r = rule({ versions: [version(), version({ effectiveDate: "2026-12-01", anchor: "2026-12-01", day: 20, amount: 19500, amountKnown: false })] });
    const stored: StoredOccurrence[] = [{ dueDate: "2026-11-15", resolution: "confirmed", transactionId: "t2", amountOverride: null, dateOverride: null, how: "created" }];
    expect(listOccurrences(r, stored, "2026-11-01", "2027-01-31", "2026-11-18").map((o) => [o.dueDate, o.amount, o.amountKnown, o.version])).toEqual([
      ["2026-11-15", 18000, true, 0],
      ["2026-12-20", 19500, false, 1],
      ["2027-01-20", 19500, false, 1],
    ]);
  });

  it("a stored row on a date the current version no longer produces is still shown (history never disappears)", () => {
    const r = rule({ versions: [version({ effectiveDate: "2026-09-15", anchor: "2026-09-20" })] });
    const stored: StoredOccurrence[] = [{ dueDate: "2026-10-15", resolution: "confirmed", transactionId: "t1", amountOverride: null, dateOverride: null, how: "matched" }];
    expect(listOccurrences(r, stored, "2026-10-01", "2026-10-31", "2026-11-18").map((o) => o.dueDate)).toEqual(["2026-10-15", "2026-10-20"]);
  });

  it("disabled or archived rules and the end date stop new occurrences, decisions stay", () => {
    const stored: StoredOccurrence[] = [{ dueDate: "2026-10-15", resolution: "ignored", transactionId: null, amountOverride: null, dateOverride: null, how: null }];
    expect(listOccurrences(rule({ disabled: true }), stored, "2026-10-01", "2026-12-31", "2026-11-18").map((o) => o.dueDate)).toEqual(["2026-10-15"]);
    expect(listOccurrences(rule({ endDate: "2026-11-15" }), [], "2026-10-01", "2026-12-31", "2026-11-18").map((o) => o.dueDate)).toEqual(["2026-10-15", "2026-11-15"]);
  });
});

describe("matching an occurrence to an existing transaction", () => {
  const occ = { date: "2026-11-15", amount: 18000, direction: "out" as const, categoryId: "c-home", merchantId: "m-vaad" };
  const tx = (id: string, over: Partial<Parameters<typeof matchCandidates>[1][number]> = {}) => ({ id, date: "2026-11-14", amount: 18000, direction: "out" as const, categoryId: null, merchantId: null, ...over });

  it("scores amount, date, merchant and category; needs the amount or the merchant; same direction only", () => {
    const res = matchCandidates(occ, [
      tx("same", { merchantId: "m-vaad", categoryId: "c-home" }),
      tx("amount-only", { date: "2026-11-20" }),
      tx("near", { amount: 17000, date: "2026-11-15" }),
      tx("date-only", { amount: 50000 }),
      tx("income", { direction: "in" }),
      tx("far", { date: "2026-12-30" }),
    ]);
    expect(res.map((c) => [c.id, c.score, c.reasons])).toEqual([
      ["same", 120, ["amount", "date", "merchant", "category"]],
      ["near", 60, ["amountNear", "date"]],
      ["amount-only", 60, ["amount", "dateNear"]],
    ]);
  });

  it("deterministic order: score, then closest date, then id; at most 4", () => {
    const many = ["d", "c", "b", "a", "e"].map((id) => tx(id));
    expect(matchCandidates(occ, many).map((c) => c.id)).toEqual(["a", "b", "c", "d"]);
  });
});

describe("cash effect of an unresolved occurrence (for projected balances)", () => {
  const ctx = { cards: [{ id: "k1", accountId: "a1", debitType: "deferred" as const, debitDay: 2 }], methods: [], cashAccountId: "a-cash", cibusAccountId: null };
  it("account debit on its date; a deferred card on the card's debit date; income is +", () => {
    expect(occurrenceMovement(version(), "2026-11-15", 18000, ctx)).toEqual({ accountId: "a1", date: "2026-11-15", amount: -18000 });
    expect(occurrenceMovement(version({ payment: { kind: "card", accountId: null, cardId: "k1", methodId: null } }), "2026-11-15", 18000, ctx)).toEqual({ accountId: "a1", date: "2026-12-02", amount: -18000 });
    expect(occurrenceMovement(version({ kind: "income" }), "2026-11-10", 1740000, ctx)).toEqual({ accountId: "a1", date: "2026-11-10", amount: 1740000 });
    expect(occurrenceMovement(version({ payment: { kind: "cash", accountId: null, cardId: null, methodId: null } }), "2026-11-10", 5000, ctx)).toEqual({ accountId: "a-cash", date: "2026-11-10", amount: -5000 });
  });
  it("unknown account: no invented movement", () => {
    expect(occurrenceMovement(version({ payment: { kind: "account", accountId: null, cardId: null, methodId: null } }), "2026-11-10", 5000, ctx)).toBeNull();
  });
});

describe("an occurrence already entered is not projected twice", () => {
  const occ = { date: "2026-12-05", amount: 5490, direction: "out" as const, categoryId: "c-fun", merchantId: "m-netflix" };
  const tx = (over: Partial<Parameters<typeof likelyEntered>[1][number]>) => ({ id: "t", date: "2026-12-05", amount: 5490, direction: "out" as const, categoryId: null, merchantId: null, ...over });
  it("same amount and date (or merchant) → taken as entered; a loose resemblance is not", () => {
    expect(likelyEntered(occ, [tx({})])).toBe("t");
    expect(likelyEntered(occ, [tx({ date: "2026-12-12", merchantId: "m-netflix" })])).toBe("t");
    expect(likelyEntered(occ, [tx({ amount: 5000, date: "2026-12-12" })])).toBeNull();
    expect(likelyEntered(occ, [tx({ direction: "in" })])).toBeNull();
  });
});
