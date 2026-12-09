/**
 * Phase 9 — projections on real services (PGlite, real migrations): the
 * engine's input assembled from recorded settlements, recurring
 * occurrences and commitments, each future movement counted once; probable
 * matches and awaiting occurrences listed, never counted; the start equals
 * the estimates the dashboard and Finances show; repeatable; isolated; no
 * write. Synthetic data only.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { auditLog, balanceSnapshots, transactions } from "@/db/fin";
import { emptyDraft, type EntryDraft } from "@/domain/entry";
import { DEFAULT_DASHBOARD } from "@/domain/stats/dashboard";
import { createAccount, createCard } from "@/server/accounts";
import { declareBalance } from "@/server/balances";
import { activeCategories, ensureDefaultCategories } from "@/server/categories";
import { createLoan } from "@/server/commitments";
import type { Ctx, FinDb } from "@/server/core";
import { createEntry } from "@/server/entry";
import { projection } from "@/server/projections";
import { createRule } from "@/server/recurring";
import { financesView, overview } from "@/server/stats";

import { createTestDb, newOwner } from "../support/pglite";

let db: FinDb;
beforeAll(async () => {
  db = (await createTestDb()).db as unknown as FinDb;
});

const today = "2026-11-18";
const draft = (over: Partial<EntryDraft>): EntryDraft => ({ ...emptyDraft("expense", today, "cash"), ...over });

async function dataset() {
  const ctx: Ctx = { ownerId: newOwner(), origin: "user" };
  await ensureDefaultCategories(db, ctx);
  const cats = await activeCategories(db, ctx);
  const cat = (key: string) => cats.find((c) => c.defaultKey === key)!.id;
  const bank = await createAccount(db, ctx, { name: "Leumi", type: "bank" }, today);
  const { card: visa } = await createCard(db, ctx, { accountId: bank.id, name: "Visa", last4: "4821", config: { debitType: "deferred", debitDay: 10 }, effectiveFrom: { mode: "custom", month: "2026-01" } }, today);
  const add = (over: Partial<EntryDraft>) => createEntry(db, ctx, { draft: draft(over), merchantName: null }, today);
  await declareBalance(db, ctx, { accountId: bank.id, date: "2026-11-15", amount: 2000000 }, today);
  // history: three complete months of variable spending (paid from the bank)
  // August is only partly tracked (from the 5th): not usable; September 4 × 300 + a one-off 2 000 (excluded); October 4 × 450
  const history: [string, string][] = [["2026-08-05", "300"], ["2026-09-03", "2000"], ...[4, 8, 12, 16].map((d): [string, string] => [`2026-09-${String(d).padStart(2, "0")}`, "300"]), ...[4, 8, 12, 16].map((d): [string, string] => [`2026-10-${String(d).padStart(2, "0")}`, "450"])];
  for (const [d, a] of history) await add({ amount: a, date: d, categoryId: cat("groceries"), payment: `bank:${bank.id}` });
  // a deferred card purchase this month: debited on 10 December
  await add({ amount: "450", date: "2026-11-16", categoryId: cat("restaurant"), payment: `card:${visa.id}` });
  // an instalment purchase: 3 debits from 10 December
  await add({ kind: "installment", amount: "900", date: "2026-11-17", categoryId: cat("home"), payment: `card:${visa.id}`, installments: { count: "3", first: "2026-12-10", fees: "0" } });
  const rule = (name: string, kind: "income" | "expense", amount: number, day: number, amountKnown = true) =>
    createRule(db, ctx, { name, endDate: null, version: { kind, amount, amountKnown, frequency: "m1", day, anchor: `2026-11-${String(day).padStart(2, "0")}`, categoryId: cat(kind === "income" ? "salary" : "home"), merchantId: null, payment: { kind: "account", accountId: bank.id, cardId: null, methodId: null }, commitmentId: null } });
  await rule("Salaire", "income", 1500000, 10);
  await rule("Loyer", "expense", 600000, 1);
  await rule("Électricité", "expense", 40000, 20, false);
  // a loan without a recurring rule: its monthly payment until its end
  await createLoan(db, ctx, { name: "Prêt auto", lender: "Leumi", initialPrincipal: 3000000, monthlyPayment: 100000, startDate: "2025-03-12", expectedEndDate: "2027-02-12", accountId: bank.id, rate: { kind: "fixed", fixedRate: 40000 }, outstanding: { date: "2026-10-31", amount: 400000, source: "Relevé" } }, today);
  return { ctx, cat, bank, visa, add };
}

describe("REAL-005 — what is coming in the next 30 days is every known movement, not only the planned operations", () => {
  it("the card debit, the instalment, the loan payment and the planned operations of the next 30 days, each once, in date order", async () => {
    const s = await dataset();
    const { upcoming } = await projection(db, s.ctx, today, { horizon: 3 });
    // first what is overdue and not confirmed (November's rent and salary), then 18 Nov → 18 Dec: electricity on 20 Nov,
    // rent on 1 Dec, salary / card debit / first instalment on 10 Dec, the loan on 12 Dec
    expect(upcoming.map((u) => [u.date, u.kind, u.amount, u.certainty, u.state])).toEqual([
      ["2026-11-01", "fixed", -600000, "known", "awaiting"],
      ["2026-11-10", "income", 1500000, "known", "awaiting"],
      ["2026-11-20", "fixed", -40000, "estimated", "upcoming"],
      ["2026-12-01", "fixed", -600000, "known", "upcoming"],
      ["2026-12-10", "income", 1500000, "known", "upcoming"],
      ["2026-12-10", "card", -45000, "known", "upcoming"],
      ["2026-12-10", "installment", -30000, "known", "upcoming"],
      ["2026-12-12", "loan", -100000, "known", "upcoming"],
    ]);
    expect(upcoming.every((u) => u.href.length > 0)).toBe(true);
    // nothing beyond the window (the January instalment is not « in the next 30 days »)
    expect(upcoming.some((u) => u.date > "2026-12-18")).toBe(false);
  });
});

describe("projection inputs from the ledger", () => {
  it("each future movement once: card debit, instalments, occurrences, the loan without rule until its end; known amounts never move", async () => {
    const s = await dataset();
    const { result: r, refs } = await projection(db, s.ctx, today, { horizon: 3 });
    expect(r.rows.map((x) => x.month)).toEqual(["2026-11", "2026-12", "2027-01", "2027-02"]);
    const dec = r.rows[1]!;
    // card: the November purchase (450) and the first instalment (300) are both debited by the card on 10 Dec
    expect(dec.cards + dec.installments).toBe(45000 + 30000);
    expect(dec.income.known).toBe(1500000);
    expect(dec.fixed).toEqual({ known: 600000, estimated: 40000 });
    expect(dec.loans).toBe(100000);
    // instalments stop after the third; the loan ends on 12 Feb 2027 (its last payment)
    expect(r.rows[3]!.installments + r.rows[3]!.cards).toBe(30000);
    expect(r.rows[3]!.loans).toBe(100000);
    expect(r.endings.find((e) => e.name === "Prêt auto")).toMatchObject({ endDate: "2027-02-12", within: true, freed: 100000 });
    // no payment day configured: the start's anniversary (the 12th), identified as an assumption
    expect(dec.sources.loans.map((id) => refs[id]!.date)).toEqual(["2026-12-12"]);
    expect(r.missing).toContainEqual({ kind: "assumed-payment-day", name: "Prêt auto" });
    // the variable estimate: September and October only (usable); the 2 000 purchase is ordinary spending
    // unless the user turns the one-off assumption on (D-022): (3 200 + 1 800) / 2
    expect(r.assumptions.variable).toMatchObject({ source: "history", monthly: 250000, months: ["2026-10", "2026-09"], oneOffsExcluded: 0, usable: 2 });
    expect(dec.variable).toBe(250000);
    // every flow has a drill-down target
    for (const id of [...dec.sources.cards, ...dec.sources.fixed, ...dec.sources.loans]) expect(refs[id]?.href).toMatch(/^\//);
    // the November rest: the rent of 1 Dec is December's; the electricity of 20 Nov is November's (estimated)
    expect(r.rows[0]!.fixed).toEqual({ known: 0, estimated: 40000 });
  });

  it("scenarios move only estimates; prudent ≤ realistic ≤ optimistic; nothing is written", async () => {
    const s = await dataset();
    const before = { tx: (await db.select().from(transactions)).length, snaps: (await db.select().from(balanceSnapshots)).length, audit: (await db.select().from(auditLog)).length };
    const a = await projection(db, s.ctx, today, { horizon: 6, scenario: "realistic" });
    const o = await projection(db, s.ctx, today, { horizon: 6, scenario: "optimistic" });
    const c = await projection(db, s.ctx, today, { horizon: 6, scenario: "conservative" });
    expect(o.result.rows[1]!.income.known).toBe(a.result.rows[1]!.income.known);
    expect(o.result.rows[1]!.fixed.known).toBe(a.result.rows[1]!.fixed.known);
    expect(o.result.rows[1]!.variable).toBe(230000);
    expect(c.result.rows[1]!.variable).toBe(280000);
    for (let k = 0; k < a.result.rows.length; k++) {
      expect(o.result.rows[k]!.liquidityEnd!).toBeGreaterThanOrEqual(a.result.rows[k]!.liquidityEnd!);
      expect(a.result.rows[k]!.liquidityEnd!).toBeGreaterThanOrEqual(c.result.rows[k]!.liquidityEnd!);
    }
    expect(await projection(db, s.ctx, today, { horizon: 6 })).toEqual(a);
    expect({ tx: (await db.select().from(transactions)).length, snaps: (await db.select().from(balanceSnapshots)).length, audit: (await db.select().from(auditLog)).length }).toEqual(before);
  });

  it("a probable match is left out and listed (never counted twice, never confirmed); the start is the dashboard's and Finances' estimate", async () => {
    const s = await dataset();
    // the December rent already typed in (not matched to the occurrence)
    await s.add({ amount: "6000", date: "2026-12-01", categoryId: s.cat("home"), payment: `bank:${s.bank.id}` });
    const { result: r } = await projection(db, s.ctx, today, { horizon: 3 });
    expect(r.missing).toContainEqual(expect.objectContaining({ kind: "probable", count: 1, amount: 600000 }));
    // counted once, through the typed transaction
    expect(r.rows[1]!.fixed.known).toBe(600000);
    const ov = await overview(db, s.ctx, { period: { key: "month" }, compare: "none", perspective: "purchase" }, today, DEFAULT_DASHBOARD);
    const fin = await financesView(db, s.ctx, { period: { key: "month" }, compare: "none", perspective: "purchase" }, today);
    expect(r.start.amount).toBe(ov.kpis.find((k) => k.key === "liquidity")!.meta.estimated);
    expect(r.start.amount).toBe(fin.accounts.find((a) => a.id === s.bank.id)!.estimated);
  });

  it("insufficient history: the budgets are the fallback, else the liquidity is unknown — never 0; another owner sees nothing", async () => {
    const ctx: Ctx = { ownerId: newOwner(), origin: "user" };
    await ensureDefaultCategories(db, ctx);
    const bank = await createAccount(db, ctx, { name: "B", type: "bank" }, today);
    await declareBalance(db, ctx, { accountId: bank.id, date: today, amount: 100000 }, today);
    const { result: r } = await projection(db, ctx, today, { horizon: 3 });
    expect(r.assumptions.variable.source).toBe("none");
    expect(r.rows.every((x) => x.liquidityEnd === null)).toBe(true);
    expect(r.reliability).toBe("unreliable");
    const other: Ctx = { ownerId: newOwner(), origin: "user" };
    const o = await projection(db, other, today, { horizon: 3 });
    expect(o.result.start.amount).toBeNull();
    expect(o.result.rows.flatMap((x) => [...x.sources.fixed, ...x.sources.income])).toEqual([]);
  });
});

describe("D-022 clarifications on real services", () => {
  it("a configured payment day wins over the anniversary; interest follows the projected remaining principal", async () => {
    const s = await dataset();
    const { updateCommitment, listCommitments } = await import("@/server/commitments");
    const loan = (await listCommitments(db, s.ctx, today)).commitments.find((c) => c.name === "Prêt auto")!;
    await updateCommitment(db, s.ctx, loan.id, loan.revision, { paymentDay: 3 });
    const { result: r, refs } = await projection(db, s.ctx, today, { horizon: 3 });
    expect(r.rows[1]!.sources.loans.map((id) => refs[id]!.date)).toEqual(["2026-12-03"]);
    expect(r.missing.some((m) => m.kind === "assumed-payment-day")).toBe(false);
    // 4 % a year on the remaining principal: 4 000 → 1 333, then on 4 000 − (1 000 − 13,33) …
    const interests = r.rows.slice(1).map((x) => x.accounting.expense! - x.variable!);
    expect(interests[0]).toBeGreaterThan(interests[1]!);
    expect(interests[1]).toBeGreaterThan(interests[2]!);
  });

  it("budget fallback: what the budgets leave after the planned recurring expenses of their categories and this month's spending", async () => {
    const ctx: Ctx = { ownerId: newOwner(), origin: "user" };
    await ensureDefaultCategories(db, ctx);
    const cats = await activeCategories(db, ctx);
    const cat = (key: string) => cats.find((c) => c.defaultKey === key)!.id;
    const bank = await createAccount(db, ctx, { name: "B", type: "bank" }, today);
    await declareBalance(db, ctx, { accountId: bank.id, date: today, amount: 1000000 }, today);
    const { setBudget } = await import("@/server/budgets");
    await setBudget(db, ctx, { categoryId: cat("home"), amount: 800000, pace: "linear", effectiveFrom: { mode: "custom", month: "2026-11" } }, today);
    await setBudget(db, ctx, { categoryId: cat("groceries"), amount: 200000, pace: "linear", effectiveFrom: { mode: "custom", month: "2026-11" } }, today);
    // the rent (home) is a recurring expense: projected on its own, so the home budget leaves 2 000
    await createRule(db, ctx, { name: "Loyer", endDate: null, version: { kind: "expense", amount: 600000, amountKnown: true, frequency: "m1", day: 1, anchor: "2026-11-01", categoryId: cat("home"), merchantId: null, payment: { kind: "account", accountId: bank.id, cardId: null, methodId: null }, commitmentId: null } });
    // November: 500 of groceries already spent
    await createEntry(db, ctx, { draft: draft({ amount: "500", date: "2026-11-15", categoryId: cat("groceries"), payment: `bank:${bank.id}` }), merchantName: null }, today);
    const { result: r } = await projection(db, ctx, today, { horizon: 3 });
    expect(r.assumptions.variable.source).toBe("budget");
    // Nov (rest): groceries 2 000 − 500 = 1 500; home 8 000 − 0 (rent on 1 Dec is December's) = 8 000
    expect(r.rows[0]!.variable).toBe(150000 + 800000);
    // Dec: groceries 2 000 + home 8 000 − rent 6 000
    expect(r.rows[1]!.variable).toBe(200000 + 200000);
    expect(r.rows[1]!.fixed.known).toBe(600000);
  });

  it("an overdue planned operation stays visible as exposure; one-offs are listed only when the assumption is on", async () => {
    const s = await dataset();
    const { updatePreferences } = await import("@/server/preferences");
    // the rent of 1 November is awaiting confirmation (18 November)
    await createRule(db, s.ctx, { name: "Assurance", endDate: null, version: { kind: "expense", amount: 25000, amountKnown: true, frequency: "m1", day: 2, anchor: "2026-11-02", categoryId: s.cat("home"), merchantId: null, payment: { kind: "account", accountId: s.bank.id, cardId: null, methodId: null }, commitmentId: null } });
    const { result: r } = await projection(db, s.ctx, today, { horizon: 3 });
    expect(r.exposure.items.map((x) => [x.name, x.cash])).toContainEqual(["Assurance", -25000]);
    expect(r.rows[1]!.liquidityIfSettled).toBe(r.rows[1]!.liquidityEnd! + r.exposure.calculable);
    await updatePreferences(db, s.ctx, { projection: { excludeOneOff: true } });
    const on = await projection(db, s.ctx, today, { horizon: 3 });
    expect(on.result.assumptions.variable).toMatchObject({ monthly: 150000, oneOffsExcluded: 200000 });
    expect(on.result.assumptions.variable.oneOffItems?.map((x) => x.amount)).toEqual([200000]);
  });
});

