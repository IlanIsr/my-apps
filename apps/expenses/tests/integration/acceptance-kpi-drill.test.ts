/**
 * QA-FINAL-05 — the net expenses KPI and the register its link opens tell the same figure. The register keeps its gross
 * amounts (cash semantics) and gives, beside them, the lines' contribution to the net personal expenses from the KPI's
 * own facts: a loan payment adds its interest and fees only, and nothing known when its split is unknown (said apart,
 * never 0). Ordinary purchases, refunds, reimbursements, instalments, a purchase paid by another person and a mixed
 * payment follow the KPI's rules. Invented data.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { emptyDraft, type EntryDraft } from "@/domain/entry";
import { DEFAULT_DASHBOARD } from "@/domain/stats/dashboard";
import { registerKinds } from "@/domain/stats/drill";
import type { StatsQuery } from "@/domain/stats/query";
import { createAccount, createCard } from "@/server/accounts";
import { activeCategories, ensureDefaultCategories } from "@/server/categories";
import { createLoan } from "@/server/commitments";
import type { Ctx, FinDb } from "@/server/core";
import { createEntry } from "@/server/entry";
import { createMerchant, createStore } from "@/server/merchants";
import { createProduct } from "@/server/products";
import { saveReceipt } from "@/server/receipts";
import { queryRegister } from "@/server/register";
import { overview } from "@/server/stats";

import { createTestDb, newOwner } from "../support/pglite";

let db: FinDb;
beforeAll(async () => {
  db = (await createTestDb()).db as unknown as FinDb;
});

const today = "2031-07-20";
const june = (perspective: "purchase" | "settlement"): StatsQuery => ({ period: { key: "pick", month: "2031-06", from: null, to: null }, compare: "none", perspective });

async function month() {
  const ctx: Ctx = { ownerId: newOwner(), origin: "user" };
  await ensureDefaultCategories(db, ctx);
  const cats = await activeCategories(db, ctx);
  const cat = (k: string) => cats.find((c) => c.defaultKey === k)!.id;
  const bank = await createAccount(db, ctx, { name: "Banque", type: "bank" }, today);
  await createAccount(db, ctx, { name: "Portefeuille", type: "cash" }, today);
  const { card } = await createCard(db, ctx, { accountId: bank.id, name: "Carte", last4: "0000", config: { debitType: "immediate", debitDay: null }, effectiveFrom: { mode: "custom", month: "2031-01" } }, today);
  const add = (d: Partial<EntryDraft>) => createEntry(db, ctx, { draft: { ...emptyDraft("expense", "2031-06-05", `bank:${bank.id}`), ...d } as EntryDraft, merchantName: null }, today);
  const loan = await createLoan(db, ctx, { name: "Prêt fictif", lender: "Banque", initialPrincipal: 2_000_000, monthlyPayment: 60_000, startDate: "2030-01-10", expectedEndDate: "2034-01-10", accountId: bank.id, rate: { kind: "fixed", fixedRate: 30_000 }, outstanding: { date: "2031-05-31", amount: 1_500_000, source: "Relevé" } }, today);
  const purchase = await add({ amount: "300", categoryId: cat("groceries") }); // 300
  await add({ kind: "refund", amount: "40", linkedTo: purchase.transaction.transaction.id, date: "2031-06-12" }); // −40
  await add({ kind: "reimbursement", amount: "25", accountId: bank.id, counterparty: "Assurance fictive", date: "2031-06-14" }); // −25
  await add({ kind: "installment", amount: "900", categoryId: cat("home"), payment: `card:${card.id}`, installments: { count: "3", first: "2031-06-20", fees: "0" } }); // 900 at purchase
  await add({ kind: "thirdparty", amount: "70", categoryId: cat("restaurant"), counterparty: "Une amie", payment: "cash" }); // consumption only
  // loan payments: one with its split (interest 150 + fees 10), one without
  await add({ kind: "loan_pay", amount: "600", accountId: bank.id, commitmentId: loan.id, components: { principal: "440", interest: "150", fees: "10" }, date: "2031-06-10" });
  await add({ kind: "loan_pay", amount: "600", accountId: bank.id, commitmentId: loan.id, allocationUnknown: true, date: "2031-06-28" });
  // a mixed payment: 120 by card, 100 of it in cash — one purchase of 120
  const m = await createMerchant(db, ctx, { name: "Épicerie Fictive", kind: "supermarket" });
  const st = await createStore(db, ctx, { merchantId: m.id, name: "Centre", address: "1 rue Inventée" });
  const p = await createProduct(db, ctx, { name: "Riz", contentMilli: 1000, contentUnit: "kg", barcodes: [], defaultCategoryId: cat("groceries") });
  await saveReceipt(db, ctx, { kind: "personal", storeId: st.id, date: "2031-06-18", defaultCategoryId: cat("groceries"), payment: `card:${card.id}`, otherPart: { payment: "cash", amount: 10_000 }, lines: [{ productId: p.id, label: "Riz", quantityMilli: 10_000, unitPrice: 1_200 }], finalize: true }, today);
  return { ctx, cat, bank };
}

const register = (ctx: Ctx, perspective: "transaction" | "settlement", extra: Record<string, unknown> = {}) =>
  queryRegister(db, ctx, { perspective, filters: { from: "2031-06-01", to: "2031-06-30", kinds: registerKinds(["expense", "refund", "reimbursement", "repayment"]) as never, ...extra }, limit: 500 }, () => "x");

describe("QA-FINAL-05 — the net expenses KPI and its register", () => {
  it("by purchase date: the register's contribution equals the KPI; the unknown split is said, not counted; gross amounts stay gross", async () => {
    const s = await month();
    const ov = await overview(db, s.ctx, june("purchase"), today, DEFAULT_DASHBOARD);
    const net = ov.kpis.find((k) => k.key === "net")!;
    // 300 − 40 − 25 + 900 + (150 + 10) + 120 = 1 415 (the third-party meal and the principal add nothing)
    expect(net.value).toBe(141_500);
    expect(net.href).toContain("kinds=expense%2Cinstallment%2Crefund%2Creimbursement%2Cloan_pay%2Cdebt_pay");
    const r = await register(s.ctx, "transaction");
    expect(r.total.expense).toBe(net.value);
    expect(r.total.expenseUnknown).toEqual({ count: 1, amount: 60_000 });
    // the gross totals are the operations' own amounts (cash semantics preserved): both payments in full
    expect(r.total.out).toBe(30_000 + 90_000 + 60_000 + 60_000 + 12_000);
    expect(r.total.in).toBe(4_000 + 2_500);
    // per line: the known payment adds its interest and fees, the unknown one is null, never 0
    const payments = r.lines.filter((l) => l.kind === "loan_pay").map((l) => l.expense).sort();
    expect(payments).toEqual([16_000, null]);
  });

  it("by debit date: the same agreement", async () => {
    const s = await month();
    const ov = await overview(db, s.ctx, june("settlement"), today, DEFAULT_DASHBOARD);
    const net = ov.kpis.find((k) => k.key === "net")!;
    const r = await register(s.ctx, "settlement");
    expect(r.total.expense).toBe(net.value);
  });

  it("a category's detail counts that category only: the fees category holds the known payment's interest and fees", async () => {
    const s = await month();
    const fees = s.cat("financial_fees");
    const r = await queryRegister(db, s.ctx, { perspective: "transaction", showNonBudgetary: true, filters: { from: "2031-06-01", to: "2031-06-30", categoryIds: [fees] }, limit: 500 }, () => "x");
    expect(r.total.expense).toBe(16_000);
    expect(r.total.out).toBe(60_000);
  });

  it("the ordinary register (no filter): gross totals unchanged; third-party purchases stay outside personal expenses", async () => {
    const s = await month();
    const all = await queryRegister(db, s.ctx, { perspective: "transaction", showNonBudgetary: true, showIncoming: true, filters: { from: "2031-06-01", to: "2031-06-30" }, limit: 500 }, () => "x");
    const third = all.lines.find((l) => l.kind === "thirdparty")!;
    expect(third.expense).toBe(0);
    expect(all.total.expense).toBe(141_500);
    // the default view hides incoming lines: refunds and reimbursements are then not in its contribution — said by what it lists
    const shown = await queryRegister(db, s.ctx, { perspective: "transaction", filters: { from: "2031-06-01", to: "2031-06-30" }, limit: 500 }, () => "x");
    expect(shown.total.out).toBe(30_000 + 90_000 + 12_000);
    expect(shown.total.expense).toBe(30_000 + 90_000 + 12_000);
  });
});
