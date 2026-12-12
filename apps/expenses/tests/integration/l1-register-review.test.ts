/**
 * V1.1 L1 — register and monthly review, on the real migrations (PGlite). Invented data.
 *
 * - SY1Utrof: the categories of a receipt-linked operation change through a narrow service — only the receipt lines'
 *   categories and the operation's split move; amounts, lines (same rows), products, prices, payment, settlements and
 *   the price history stay exactly as they were; stale, draft and invalid requests are refused.
 * - FUgEGtBb / zG0aiFZ7: for every category of the expenses breakdown — « none » included — the register opened by its
 *   drill-down gives the same contribution to the personal expenses, by purchase date and by debit date (loan interest
 *   and fees, refunds, instalment purchases and uncategorised operations included; a purchase paid by someone else and
 *   a loan principal add nothing).
 * - 6U0gbsud: the register's category groups are unique for every sort.
 */
import { and, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";

import { auditLog, priceObservationsView as priceObservations, receiptItems, receipts, transactionAllocations, transactionSettlements, transactions } from "@/db/fin";
import { type EntryDraft, emptyDraft } from "@/domain/entry";
import { UNCATEGORIZED } from "@/domain/register";
import { drillOfGroup } from "@/domain/stats/drill";
import type { StatsQuery } from "@/domain/stats/query";
import { createAccount, createCard } from "@/server/accounts";
import { activeCategories, ensureDefaultCategories } from "@/server/categories";
import { createLoan } from "@/server/commitments";
import type { Ctx, FinDb } from "@/server/core";
import { createEntry } from "@/server/entry";
import { createMerchant, createStore } from "@/server/merchants";
import { createProduct } from "@/server/products";
import { recategorizeReceiptLines, saveReceipt } from "@/server/receipts";
import { queryRegister } from "@/server/register";
import { expensesView } from "@/server/stats";
import { createTransaction } from "@/server/transactions";

import { createTestDb, newOwner } from "../support/pglite";

let db: FinDb;
beforeAll(async () => {
  db = (await createTestDb()).db as unknown as FinDb;
});

const today = "2031-07-20";

async function owner() {
  const ctx: Ctx = { ownerId: newOwner(), origin: "user" };
  await ensureDefaultCategories(db, ctx);
  const cats = await activeCategories(db, ctx);
  const cat = (k: string) => cats.find((c) => c.defaultKey === k)!.id;
  const bank = await createAccount(db, ctx, { name: "Banque", type: "bank" }, today);
  const wallet = await createAccount(db, ctx, { name: "Portefeuille", type: "cash" }, today);
  const m = await createMerchant(db, ctx, { name: "Quincaillerie Fictive", kind: "other" });
  const st = await createStore(db, ctx, { merchantId: m.id, name: "Centre", address: "1 rue Inventée" });
  return { ctx, cat, bank, wallet, store: st };
}

describe("SY1Utrof — categories of a receipt-linked operation", () => {
  async function receiptCase(payment: "cash" | "card") {
    const o = await owner();
    const { card } = await createCard(db, o.ctx, { accountId: o.bank.id, name: "Carte", last4: "0000", config: { debitType: "deferred", debitDay: 10 }, effectiveFrom: { mode: "custom", month: "2031-01" } }, today);
    const screws = await createProduct(db, o.ctx, { name: "Vis", contentMilli: null, contentUnit: null, barcodes: [], defaultCategoryId: o.cat("other") });
    const paint = await createProduct(db, o.ctx, { name: "Peinture", contentMilli: null, contentUnit: null, barcodes: [], defaultCategoryId: o.cat("other") });
    const saved = await saveReceipt(
      db,
      o.ctx,
      {
        kind: "personal",
        storeId: o.store.id,
        date: "2031-06-02",
        defaultCategoryId: o.cat("other"),
        payment: payment === "cash" ? "cash" : `card:${card.id}`,
        // cash: 12,34 + 4,07 = 16,41 → paid 16,40 (rounding)
        lines: [
          { productId: screws.id, label: "Vis", quantityMilli: 1000, unitPrice: 1_234 },
          { productId: paint.id, label: "Peinture", quantityMilli: 1000, unitPrice: 407 },
        ],
        finalize: true,
      },
      today,
    );
    return { o, saved, card };
  }

  const snapshot = async (receiptId: string, txId: string) => ({
    tx: (await db.select().from(transactions).where(eq(transactions.id, txId)))[0]!,
    settlements: await db.select().from(transactionSettlements).where(eq(transactionSettlements.transactionId, txId)),
    items: await db.select().from(receiptItems).where(eq(receiptItems.receiptId, receiptId)),
    observations: await db.select().from(priceObservations).where(eq(priceObservations.receiptId, receiptId)),
    allocations: await db.select().from(transactionAllocations).where(eq(transactionAllocations.transactionId, txId)),
    receipt: (await db.select().from(receipts).where(eq(receipts.id, receiptId)))[0]!,
  });

  for (const payment of ["cash", "card"] as const)
    it(`${payment}: one line moves to another category — nothing else changes`, async () => {
      const { o, saved } = await receiptCase(payment);
      const before = await snapshot(saved.id, saved.transactionId!);
      expect(before.allocations.map((a) => a.categoryId)).toEqual([o.cat("other")]);
      const screwsItem = before.items.find((i) => i.label === "Vis")!;

      const r = await recategorizeReceiptLines(db, o.ctx, saved.id, before.receipt.revision, { lines: [{ itemId: screwsItem.id, categoryId: o.cat("home") }] });
      expect(r).toMatchObject({ transactionId: saved.transactionId, changed: 1 });
      const after = await snapshot(saved.id, saved.transactionId!);

      // the operation: same amount, date, payment, settlements (incl. card bill links), status
      const keep = (t: typeof before.tx) => ({ amount: t.amount, date: t.date, method: t.method, cardId: t.cardId, accountId: t.accountId, status: t.status, funding: t.funding, cashRounding: t.cashRounding, receiptId: t.receiptId, merchantId: t.merchantId, storeId: t.storeId });
      expect(keep(after.tx)).toEqual(keep(before.tx));
      expect(after.tx.revision).toBeGreaterThan(before.tx.revision);
      const sett = (xs: typeof before.settlements) => xs.map((s) => ({ id: s.id, date: s.date, amount: s.amount, status: s.status, accountId: s.accountId, via: s.viaCardBillId })).sort((a, b) => a.id.localeCompare(b.id));
      expect(sett(after.settlements)).toEqual(sett(before.settlements));
      // the lines: same rows, same prices and products; only the category of the chosen line
      const item = (xs: typeof before.items) => xs.map((i) => ({ id: i.id, label: i.label, productId: i.productId, q: i.quantityMilli, p: i.unitPrice, d: i.discount, paid: i.paid, eff: i.effectivePrice })).sort((a, b) => a.id.localeCompare(b.id));
      expect(item(after.items)).toEqual(item(before.items));
      expect(after.items.find((i) => i.id === screwsItem.id)!.categoryId).toBe(o.cat("home"));
      expect(after.items.find((i) => i.id !== screwsItem.id)!.categoryId).toBe(o.cat("other"));
      // the price history is the same observations
      const obs = (xs: typeof before.observations) => xs.map((x) => JSON.stringify({ ...x, categoryId: undefined })).sort();
      expect(obs(after.observations)).toEqual(obs(before.observations));
      // the split: the screws' share moved to home, the sum is the amount
      const split: Record<string, number> = Object.fromEntries(after.allocations.map((a) => [a.categoryId, a.amount]));
      expect(Object.values(split).reduce((s, a) => s + a, 0)).toBe(before.tx.amount);
      expect(split[o.cat("home")]! + split[o.cat("other")]!).toBe(before.tx.amount);
      expect(split[o.cat("home")]).toBeGreaterThan(split[o.cat("other")]!);
      // the receipt's revision moved; both are audited
      expect(after.receipt.revision).toBe(before.receipt.revision + 1);
      const audits = await db.select().from(auditLog).where(and(eq(auditLog.ownerId, o.ctx.ownerId), eq(auditLog.action, "recategorize")));
      expect(audits.map((a) => a.entity).sort()).toEqual(["receipt", "transaction"]);
    });

  it("all lines to one category gives a single allocation; the same request again changes nothing", async () => {
    const { o, saved } = await receiptCase("card");
    const s0 = await snapshot(saved.id, saved.transactionId!);
    const lines = s0.items.map((i) => ({ itemId: i.id, categoryId: o.cat("home") }));
    const r1 = await recategorizeReceiptLines(db, o.ctx, saved.id, s0.receipt.revision, { lines });
    const s1 = await snapshot(saved.id, saved.transactionId!);
    expect(s1.allocations.map((a) => [a.categoryId, a.amount])).toEqual([[o.cat("home"), s0.tx.amount]]);
    const r2 = await recategorizeReceiptLines(db, o.ctx, saved.id, r1.revision, { lines });
    expect(r2.changed).toBe(0);
    expect((await snapshot(saved.id, saved.transactionId!)).receipt.revision).toBe(s1.receipt.revision);
  });

  it("refused: a stale revision, an unknown line, an income or unknown category, a draft receipt", async () => {
    const { o, saved } = await receiptCase("card");
    const s0 = await snapshot(saved.id, saved.transactionId!);
    const itemId = s0.items[0]!.id;
    await expect(recategorizeReceiptLines(db, o.ctx, saved.id, s0.receipt.revision - 1, { lines: [{ itemId, categoryId: o.cat("home") }] })).rejects.toMatchObject({ code: "stale" });
    await expect(recategorizeReceiptLines(db, o.ctx, saved.id, s0.receipt.revision, { lines: [{ itemId: "00000000-0000-4000-8000-000000000000", categoryId: o.cat("home") }] })).rejects.toMatchObject({ code: "invalid-reference" });
    const income = (await activeCategories(db, o.ctx)).find((c) => c.kind === "income")!.id;
    await expect(recategorizeReceiptLines(db, o.ctx, saved.id, s0.receipt.revision, { lines: [{ itemId, categoryId: income }] })).rejects.toMatchObject({ code: "invalid" });
    await expect(recategorizeReceiptLines(db, o.ctx, saved.id, s0.receipt.revision, { lines: [{ itemId, categoryId: "00000000-0000-4000-8000-000000000000" }] })).rejects.toMatchObject({ code: "invalid-reference" });
    // another owner sees nothing
    await expect(recategorizeReceiptLines(db, { ownerId: newOwner(), origin: "user" }, saved.id, s0.receipt.revision, { lines: [{ itemId, categoryId: o.cat("home") }] })).rejects.toMatchObject({ code: "not-found" });
    const draft = await saveReceipt(db, o.ctx, { kind: "personal", storeId: o.store.id, date: "2031-06-03", defaultCategoryId: o.cat("other"), payment: "cash", lines: [{ productId: null, label: "Clou", quantityMilli: 1000, unitPrice: 100 }], finalize: false }, today);
    const [d] = await db.select().from(receipts).where(eq(receipts.id, draft.id));
    const [dItem] = await db.select().from(receiptItems).where(eq(receiptItems.receiptId, draft.id));
    await expect(recategorizeReceiptLines(db, o.ctx, draft.id, d!.revision, { lines: [{ itemId: dItem!.id, categoryId: o.cat("home") }] })).rejects.toMatchObject({ code: "forbidden-state" });
    // nothing moved
    expect((await snapshot(saved.id, saved.transactionId!)).allocations).toEqual(s0.allocations);
  });
});

describe("FUgEGtBb / zG0aiFZ7 — every category's drill-down equals its figure", () => {
  async function month() {
    const o = await owner();
    const { card } = await createCard(db, o.ctx, { accountId: o.bank.id, name: "Carte", last4: "0000", config: { debitType: "deferred", debitDay: 10 }, effectiveFrom: { mode: "custom", month: "2031-01" } }, today);
    const add = (d: Partial<EntryDraft>) => createEntry(db, o.ctx, { draft: { ...emptyDraft("expense", "2031-06-05", `bank:${o.bank.id}`), ...d } as EntryDraft, merchantName: null }, today);
    const loan = await createLoan(db, o.ctx, { name: "Prêt fictif", lender: "Banque", initialPrincipal: 2_000_000, monthlyPayment: 60_000, startDate: "2030-01-10", expectedEndDate: "2034-01-10", accountId: o.bank.id, rate: { kind: "fixed", fixedRate: 30_000 }, outstanding: { date: "2031-05-31", amount: 1_500_000, source: "Relevé" } }, today);
    const groceries = await add({ amount: "300", categoryId: o.cat("groceries") });
    await add({ kind: "refund", amount: "40", linkedTo: groceries.transaction.transaction.id, date: "2031-06-12" });
    await add({ amount: "80", categoryId: o.cat("groceries"), payment: `card:${card.id}`, date: "2031-06-25" }); // debited in July
    await add({ kind: "installment", amount: "900", categoryId: o.cat("home"), payment: `card:${card.id}`, installments: { count: "3", first: "2031-06-20", fees: "0" } });
    await add({ kind: "thirdparty", amount: "70", categoryId: o.cat("restaurant"), counterparty: "Une amie", payment: "cash" }); // consumption only
    await add({ kind: "loan_pay", amount: "600", accountId: o.bank.id, commitmentId: loan.id, components: { principal: "440", interest: "150", fees: "10" }, date: "2031-06-10" });
    await add({ kind: "loan_pay", amount: "600", accountId: o.bank.id, commitmentId: loan.id, allocationUnknown: true, date: "2031-06-28" });
    // two operations without a category (an import that could not classify them)
    await createTransaction(db, o.ctx, { kind: "expense", date: "2031-06-14", amount: 2_500, method: "cash", accountId: o.wallet.id, settlements: [{ date: "2031-06-14", amount: 2_500, status: "confirmed", accountId: o.wallet.id }] });
    await createTransaction(db, o.ctx, { kind: "expense", date: "2031-06-15", amount: 1_200, method: "bank", accountId: o.bank.id, settlements: [{ date: "2031-07-02", amount: 1_200, status: "expected", accountId: o.bank.id }] });
    return o;
  }

  for (const perspective of ["purchase", "settlement"] as const)
    it(`by ${perspective === "purchase" ? "purchase" : "debit"} date: each category's register contribution equals its breakdown figure`, async () => {
      const o = await month();
      const query: StatsQuery = { period: { key: "pick", month: "2031-06", from: null, to: null }, compare: "none", perspective };
      const view = await expensesView(db, o.ctx, query, today);
      for (const dim of ["category", "subcategory"] as const) {
        const b = view.breakdowns[dim] as { groups: { key: string; sum: number }[]; total: number };
        expect(b.groups.length).toBeGreaterThan(2);
        expect(b.groups.some((g) => g.key === "cat:none")).toBe(true);
        for (const g of b.groups) {
          const d = drillOfGroup(g.key, { from: "2031-06-01", to: "2031-06-30", perspective })!;
          const r = await queryRegister(
            db,
            o.ctx,
            { perspective: perspective === "purchase" ? "transaction" : "settlement", filters: { from: d.from, to: d.to, categoryIds: [d.category!], kinds: d.kinds as never }, limit: 500 },
            () => "x",
          );
          expect({ key: g.key, value: r.total.expense }).toEqual({ key: g.key, value: g.sum });
        }
        // the categories add up to the total
        expect(b.groups.reduce((s, g) => s + g.sum, 0)).toBe(b.total);
      }
    });

  it("the financial-fees category shows the loan payment with its interest and fees only; the unknown split is said apart", async () => {
    const o = await month();
    const fees = o.cat("financial_fees");
    const r = await queryRegister(db, o.ctx, { filters: { from: "2031-06-01", to: "2031-06-30", categoryIds: [fees], kinds: drillOfGroup(`cat:${fees}`, { from: "2031-06-01", to: "2031-06-30", perspective: "purchase" })!.kinds as never }, limit: 500 }, () => "x");
    expect(r.lines.map((l) => l.kind)).toContain("loan_pay");
    expect(r.total.expense).toBe(16_000);
  });

  it("the uncategorised filter: direct, combined with a category, and its groups by category are unique for every sort", async () => {
    const o = await month();
    const run = (categoryIds: string[], extra: Record<string, unknown> = {}) => queryRegister(db, o.ctx, { filters: { from: "2031-06-01", to: "2031-06-30", categoryIds }, limit: 500, ...extra }, () => "x");
    const none = await run([UNCATEGORIZED]);
    expect(none.lines.map((l) => l.amount).sort()).toEqual([1_200, 2_500]);
    expect(none.total.expense).toBe(3_700);
    const both = await run([UNCATEGORIZED, o.cat("groceries")]);
    expect(both.total.expense).toBe(3_700 + 30_000 + 8_000);
    for (const sort of ["date_desc", "date_asc", "amount_desc", "amount_asc", "category_asc", "category_desc"] as const) {
      const all = await run([], { group: "category", sort, showIncoming: true, showNonBudgetary: true });
      const keys = all.groups.map((g) => g.key);
      expect(new Set(keys).size).toBe(keys.length);
      expect(keys.at(-1)).toBe("none");
    }
  });
});
