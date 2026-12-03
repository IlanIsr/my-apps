/**
 * Phase 8 — cross-module consistency (PGlite, real migrations): one
 * synthetic dataset gives the same figures in the transaction register,
 * the budgets, savings, the accounting postings, the dashboard KPIs, the
 * Expenses breakdowns and custom analyses. External receipts never enter
 * financial figures; loan principal, transfers and third-party purchases
 * are never personal expenses; refunds count in the month received.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { totals } from "@/domain/accounting";
import { emptyDraft, type EntryDraft } from "@/domain/entry";
import { DEFAULT_DASHBOARD } from "@/domain/stats/dashboard";
import type { StatsQuery } from "@/domain/stats/query";
import { createAccount, createCard } from "@/server/accounts";
import { budgetMonth, setBudget } from "@/server/budgets";
import { activeCategories, ensureDefaultCategories } from "@/server/categories";
import { createMerchant, createStore } from "@/server/merchants";
import { createLoan } from "@/server/commitments";
import type { Ctx, FinDb } from "@/server/core";
import { createEntry } from "@/server/entry";
import { createProduct } from "@/server/products";
import { saveReceipt } from "@/server/receipts";
import { queryRegister } from "@/server/register";
import { savingsView } from "@/server/savings";
import { expensesView, overview, runAnalysis, trendsView } from "@/server/stats";
import { postingsForRange } from "@/server/transactions";

import { createTestDb, newOwner } from "../support/pglite";

let db: FinDb;
beforeAll(async () => {
  db = (await createTestDb()).db as unknown as FinDb;
});

const today = "2026-11-18";
const draft = (over: Partial<EntryDraft>): EntryDraft => ({ ...emptyDraft("expense", today, "cash"), ...over });
const nov = (perspective: "purchase" | "settlement" = "purchase", compare: "prev" | "yoy" | "none" = "prev"): StatsQuery => ({ period: { key: "month" }, compare, perspective });

async function dataset() {
  const ctx: Ctx = { ownerId: newOwner(), origin: "user" };
  await ensureDefaultCategories(db, ctx);
  const cats = await activeCategories(db, ctx);
  const cat = (key: string) => cats.find((c) => c.defaultKey === key)!.id;
  const bank = await createAccount(db, ctx, { name: "Leumi", type: "bank" }, today);
  const cash = await createAccount(db, ctx, { name: "Portefeuille", type: "cash" }, today);
  const { card: visa } = await createCard(db, ctx, { accountId: bank.id, name: "Visa", last4: "4821", config: { debitType: "deferred", debitDay: 10 }, effectiveFrom: { mode: "custom", month: "2026-01" } }, today);
  const add = (over: Partial<EntryDraft>) => createEntry(db, ctx, { draft: draft(over), merchantName: null }, today);
  await setBudget(db, ctx, { categoryId: cat("groceries"), amount: 100000, pace: "linear", effectiveFrom: { mode: "custom", month: "2026-10" } }, today);
  await add({ kind: "income", amount: "9000", date: "2026-11-01", categoryId: cat("salary"), accountId: bank.id, counterparty: "ACME" });
  const oct = await add({ amount: "400", date: "2026-10-01", categoryId: cat("groceries") });
  await add({ amount: "250", date: "2026-11-03", categoryId: cat("groceries") });
  await add({ amount: "120", date: "2026-11-04", categoryId: cat("restaurant"), payment: `card:${visa.id}` });
  await add({ kind: "refund", amount: "50", date: "2026-11-10", linkedTo: oct.transaction.transaction.id });
  await add({ kind: "reimbursement", amount: "30", date: "2026-11-11", accountId: bank.id, linkedTo: oct.transaction.transaction.id });
  await add({ kind: "thirdparty", amount: "99", date: "2026-11-07", categoryId: cat("groceries"), counterparty: "Maman" });
  await add({ kind: "transfer", amount: "500", date: "2026-11-12", accountId: bank.id, toAccountId: cash.id });
  const loan = await createLoan(db, ctx, { name: "Prêt", lender: "Leumi", initialPrincipal: 10000000, monthlyPayment: 100000, startDate: "2025-01-10", expectedEndDate: "2035-01-10", accountId: bank.id, rate: { kind: "fixed", fixedRate: 40000 }, outstanding: { date: "2026-10-31", amount: 9000000, source: "Relevé" } }, today);
  await add({ kind: "loan_pay", amount: "1000", date: "2026-11-10", accountId: bank.id, commitmentId: loan.id, components: { principal: "900", interest: "95", fees: "5" } });
  // an external receipt: price data only
  const m = await createMerchant(db, ctx, { name: "Shufersal", kind: "supermarket" });
  const st = await createStore(db, ctx, { merchantId: m.id, name: "Centre", address: "Jaffa 1" });
  const p = await createProduct(db, ctx, { name: "Pain" });
  await saveReceipt(db, ctx, { kind: "external", storeId: st.id, date: "2026-11-09", lines: [{ productId: p.id, label: "Pain", quantityMilli: 1000, unitPrice: 777700 }], finalize: true }, today);
  return { ctx, cat, bank, cash, visa };
}

describe("one dataset, the same figures everywhere", () => {
  it("dashboard KPIs = postings = savings view = Expenses = analysis; external receipts, transfers, principal and third-party purchases excluded", async () => {
    const s = await dataset();
    const o = await overview(db, s.ctx, nov(), today, DEFAULT_DASHBOARD);
    const kpi = (k: string) => o.kpis.find((x) => x.key === k)!;
    const t = totals((await postingsForRange(db, s.ctx, "2026-11-01", today)).postings);
    // net = 250 + 120 + 95 + 5 (interest + fees) − 50 (refund, its month) − 30 (reimbursement) = 390
    expect(kpi("net").value).toBe(39000);
    expect(t.netExpense).toBe(39000);
    expect(kpi("income").value).toBe(t.income);
    expect(kpi("savings").value).toBe(t.income - t.netExpense);
    const sv = await savingsView(db, s.ctx, "2026-11", today);
    expect(sv.indicators.potential).toBe(kpi("savings").value);
    // budget: groceries 1000 in force; spent in November = 250 − 50 (the refund of an October purchase) = 200
    expect(kpi("budget").meta).toMatchObject({ budgeted: 100000, spent: 20000 });
    const bm = await budgetMonth(db, s.ctx, "2026-11", today);
    expect(bm.totals).toMatchObject({ budgeted: 100000, spent: 20000 });
    expect(kpi("budget").value).toBe(bm.totals.budgeted - bm.totals.spent);
    // flow: external cash only (transfer excluded, loan payment included, the deferred card not debited yet)
    expect(kpi("flow").value).toBe(t.externalCash);
    expect(kpi("flow").value).toBe(900000 - 25000 + 5000 + 3000 - 100000);
    // Expenses screen and a custom analysis sum to the same net
    const e = await expensesView(db, s.ctx, nov(), today);
    expect(e.figures.netExpense).toBe(39000);
    expect(e.figures.thirdParty).toBe(9900);
    const cats = (e.breakdowns as Record<string, { total: number; groups: { key: string; sum: number }[] }>).category!;
    expect(cats.total).toBe(39000);
    const a = await runAnalysis(db, s.ctx, { from: "2026-11-01", to: today, perspective: "purchase", dimension: "category", measure: "sum", filters: { categories: [], payments: [] } });
    expect(a.total).toBe(39000);
    expect(a.groups.find((g) => g.key === `cat:${s.cat("groceries")}`)!.sum).toBe(20000);
    expect(a.groups.find((g) => g.key === "reimbursement")!.sum).toBe(-3000);
  });

  it("a drill-down lands on the same records: the register filtered like the segment adds up to it", async () => {
    const s = await dataset();
    const a = await runAnalysis(db, s.ctx, { from: "2026-11-01", to: today, perspective: "purchase", dimension: "category", measure: "sum", filters: { categories: [], payments: [] } });
    const groceries = a.groups.find((g) => g.key === `cat:${s.cat("groceries")}`)!;
    const r = await queryRegister(db, s.ctx, { perspective: "transaction", showIncoming: true, filters: { from: "2026-11-01", to: today, categoryIds: [s.cat("groceries")], kinds: ["expense", "refund"] }, limit: 500 }, () => "");
    expect(r.total.out - r.total.in).toBe(groceries.sum);
  });

  it("settlement perspective: the deferred card purchase moves to its debit month; nothing lost across perspectives", async () => {
    const s = await dataset();
    const o = await overview(db, s.ctx, nov("settlement"), today, DEFAULT_DASHBOARD);
    // the Visa purchase (120) is debited on 10 Dec: not in November by debit date
    expect(o.kpis.find((k) => k.key === "net")!.value).toBe(27000);
    const y = await overview(db, s.ctx, { period: { key: "custom", from: "2026-10-01", to: "2026-12-31" }, compare: "none", perspective: "settlement" }, today, DEFAULT_DASHBOARD);
    const z = await overview(db, s.ctx, { period: { key: "custom", from: "2026-10-01", to: "2026-12-31" }, compare: "none", perspective: "purchase" }, today, DEFAULT_DASHBOARD);
    void s;
    // the custom range runs to today: December's expected debit is not elapsed yet
    expect(z.kpis.find((k) => k.key === "net")!.value).toBe(79000);
    expect(y.kpis.find((k) => k.key === "net")!.value).toBe(67000);
  });

  it("comparisons: an incomplete month against the same elapsed days; before the history, unavailable — never 0", async () => {
    const s = await dataset();
    const o = await overview(db, s.ctx, nov(), today, DEFAULT_DASHBOARD);
    expect(o.frame.comparison).toMatchObject({ from: "2026-10-01", to: "2026-10-18", dayForDay: true });
    // no statement required in October (manual tracking): shown, as unverified
    const net = o.kpis.find((k) => k.key === "net")!;
    expect(net.compare).toMatchObject({ value: 40000, quality: { state: "unverified" } });
    // a compared period that starts before the first recorded day is unavailable (partly untracked), never 0
    const y = await overview(db, s.ctx, nov("purchase", "yoy"), today, DEFAULT_DASHBOARD);
    expect(y.kpis.find((k) => k.key === "net")!.compare).toMatchObject({ value: null, delta: null, quality: { state: "unavailable", reason: "no-history" } });
  });

  it("a period before the first recorded day is unknown; one that starts before it is incomplete", async () => {
    const s = await dataset();
    const before = await overview(db, s.ctx, { period: { key: "pick", month: "2026-08" }, compare: "none", perspective: "purchase" }, today, DEFAULT_DASHBOARD);
    expect(before.frame.tracking).toBe("none");
    expect(before.kpis.find((k) => k.key === "net")).toMatchObject({ value: null, quality: "unknown" });
    const q = await overview(db, s.ctx, { period: { key: "last3" }, compare: "none", perspective: "purchase" }, today, DEFAULT_DASHBOARD);
    expect(q.frame).toMatchObject({ tracking: "partial", state: "incomplete" });
    expect(q.kpis.find((k) => k.key === "net")!.value).toBe(79000);
  });

  it("trends: months before the history are marked, comparisons need comparable months", async () => {
    const s = await dataset();
    const t = await trendsView(db, s.ctx, nov(), today, 3);
    expect(t.months.map((m) => [m.month, m.net, m.beforeHistory])).toEqual([
      ["2026-09", 0, true],
      ["2026-10", 40000, false],
      ["2026-11", 39000, false],
    ]);
    // November is running: no month-over-month delta yet
    expect(t.months[2]!.prev).toBeNull();
  });

  it("isolation: another owner sees none of it", async () => {
    await dataset();
    const other: Ctx = { ownerId: newOwner(), origin: "user" };
    const o = await overview(db, other, nov(), today, DEFAULT_DASHBOARD);
    // nothing recorded: unknown, never 0
    expect(o.frame.historyStart).toBeNull();
    expect(o.kpis.find((k) => k.key === "net")).toMatchObject({ value: null, quality: "unknown" });
    expect(o.kpis.find((k) => k.key === "liquidity")!.value).toBeNull();
  });
});

describe("liquidity and debt-service ratio (D-020)", () => {
  it("a past period uses only the balances declared up to its end — never a later declaration; the current one keeps the estimate apart", async () => {
    const { declareBalance } = await import("@/server/balances");
    const s = await dataset();
    await declareBalance(db, s.ctx, { accountId: s.bank.id, date: "2026-10-15", amount: 500000 }, today);
    await declareBalance(db, s.ctx, { accountId: s.bank.id, date: "2026-11-10", amount: 800000 }, today);
    await declareBalance(db, s.ctx, { accountId: s.cash.id, date: "2026-11-12", amount: 30000 }, today);
    const oct = await overview(db, s.ctx, { period: { key: "pick", month: "2026-10" }, compare: "none", perspective: "purchase" }, today, DEFAULT_DASHBOARD);
    const liqOct = oct.kpis.find((k) => k.key === "liquidity")!;
    // October: the bank's October declaration only; the wallet was not declared yet → incomplete, never 0
    expect(liqOct).toMatchObject({ value: 500000, quality: "incomplete", meta: { asOf: "2026-10-31", undeclared: 1 } });
    const now = await overview(db, s.ctx, nov(), today, DEFAULT_DASHBOARD);
    const liq = now.kpis.find((k) => k.key === "liquidity")!;
    expect(liq).toMatchObject({ value: 830000, meta: { asOf: today } });
    expect(typeof liq.meta.estimated).toBe("number");
  });

  it("the debt-service ratio is unknown without three reliable complete months of history", async () => {
    const s = await dataset();
    const { financesView } = await import("@/server/stats");
    const f = await financesView(db, s.ctx, nov(), today);
    // history starts on 1 October: August and September are not tracked
    expect(f.regularIncome).toBeNull();
    expect(f.effort).toBeNull();
    expect(f.monthly).toBe(100000);
  });
});

describe("statement requirement starts (D-021)", () => {
  it("the day a card is added is not its opening date: earlier days undetermined until confirmed; an earlier period can be declared", async () => {
    const { confirmRequirementStart, coverageInputs, declarePastRequirement, requireStatements } = await import("@/server/imports");
    const { monthCoverage } = await import("@/domain/imports/coverage");
    const s = await dataset();
    const key = `card:${s.visa.id}`;
    let cov = await coverageInputs(db, s.ctx);
    expect(cov.requirements.find((r) => r.key === key)).toMatchObject({ from: today, startConfirmed: false });
    expect(monthCoverage("2026-10", cov.requirements, cov.periods, today).sources.find((x) => x.key === key)).toMatchObject({ undetermined: 31, notApplicable: 0 });
    await confirmRequirementStart(db, s.ctx, key);
    cov = await coverageInputs(db, s.ctx);
    expect(monthCoverage("2026-10", cov.requirements, cov.periods, today).sources.find((x) => x.key === key)).toBeUndefined();
    await declarePastRequirement(db, s.ctx, key, "2026-06-01", "2026-08-31");
    await expect(declarePastRequirement(db, s.ctx, key, "2026-08-01", "2026-09-30")).rejects.toMatchObject({ code: "invalid" });
    cov = await coverageInputs(db, s.ctx);
    expect(monthCoverage("2026-07", cov.requirements, cov.periods, today).sources.find((x) => x.key === key)).toMatchObject({ applicable: 31 });
    // moving the open start earlier is an explicit, confirmed start
    await requireStatements(db, s.ctx, `acc:${s.bank.id}`, "2026-10-01");
    cov = await coverageInputs(db, s.ctx);
    expect(cov.requirements.find((r) => r.key === `acc:${s.bank.id}`)).toMatchObject({ from: "2026-10-01", startConfirmed: true });
  });
});

describe("product analytics (ST-TR-02/03)", () => {
  it("personal receipts give quantities and paid prices; the external receipt's price never enters them", async () => {
    const s = await dataset();
    const m = await createMerchant(db, s.ctx, { name: "Rami", kind: "supermarket" });
    const st = await createStore(db, s.ctx, { merchantId: m.id, name: "Talpiot", address: "Hauman 10" });
    const milk = await createProduct(db, s.ctx, { name: "Lait" });
    await saveReceipt(db, s.ctx, { kind: "personal", storeId: st.id, date: "2026-10-12", defaultCategoryId: s.cat("groceries"), payment: "cash", lines: [{ productId: milk.id, label: "Lait", quantityMilli: 2000, unitPrice: 600 }], finalize: true }, today);
    await saveReceipt(db, s.ctx, { kind: "personal", storeId: st.id, date: "2026-11-12", defaultCategoryId: s.cat("groceries"), payment: "cash", lines: [{ productId: milk.id, label: "Lait", quantityMilli: 3000, unitPrice: 660 }], finalize: true }, today);
    const { productAnalytics } = await import("@/server/stats");
    const p = await productAnalytics(db, s.ctx, nov(), today);
    expect(p.products.map((x) => [x.name, x.quantityMilli, x.averagePrice, x.previousPrice])).toEqual([["Lait", 3000, 660, 600]]);
    expect(p.inflation).toMatchObject({ common: 1 });
    expect(p.inflation!.rate).toBeCloseTo(0.1);
  });
});

describe("saved analyses (ST-CA-02/03)", () => {
  it("save with pin (top of the dashboard), edit, duplicate, unpin, delete removes the widget; names unique; another owner refused", async () => {
    const { createAnalysis, deleteAnalysis, duplicateAnalysis, listAnalyses, setAnalysisPinned, updateAnalysis } = await import("@/server/analyses");
    const { getPreferences } = await import("@/server/preferences");
    const s = await dataset();
    const a = await createAnalysis(db, s.ctx, { name: "Dépenses par carte", config: { dimension: "card", measure: "pct", visual: "donut" }, pin: true });
    expect((await getPreferences(db, s.ctx)).dashboard.order[0]).toBe(`pin:${a.id}`);
    // an invalid visual is never stored
    const b = await updateAnalysis(db, s.ctx, a.id, { config: { dimension: "card", measure: "avg", visual: "donut" } });
    expect(b.config.visual).toBe("bar");
    const c = await duplicateAnalysis(db, s.ctx, a.id, "copie");
    expect(c.name).toBe("Dépenses par carte (copie)");
    await expect(createAnalysis(db, s.ctx, { name: "dépenses par carte", config: {} })).rejects.toMatchObject({ code: "conflict" });
    await setAnalysisPinned(db, s.ctx, a.id, false);
    expect((await getPreferences(db, s.ctx)).dashboard.order).not.toContain(`pin:${a.id}`);
    await setAnalysisPinned(db, s.ctx, c.id, true);
    await deleteAnalysis(db, s.ctx, c.id);
    expect((await getPreferences(db, s.ctx)).dashboard.order).not.toContain(`pin:${c.id}`);
    expect((await listAnalyses(db, s.ctx)).map((x) => x.name)).toEqual(["Dépenses par carte"]);
    const other: Ctx = { ownerId: newOwner(), origin: "user" };
    await expect(deleteAnalysis(db, other, a.id)).rejects.toMatchObject({ code: "not-found" });
    // a fixed range needs its dates
    await expect(createAnalysis(db, s.ctx, { name: "Fixe", config: { range: "fixed" } })).rejects.toMatchObject({ code: "invalid" });
  });
});
