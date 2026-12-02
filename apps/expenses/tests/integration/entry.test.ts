/**
 * Quick add through the service (PGlite): the form's draft becomes stored
 * rows with the accounting invariants of the database, owner-scoped.
 */
import { and, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";

import { commitments, merchants } from "@/db/fin";
import { emptyDraft, type EntryDraft } from "@/domain/entry";
import { createAccount, createCard, createPaymentMethod } from "@/server/accounts";
import { activeCategories, createCategory, ensureDefaultCategories } from "@/server/categories";
import { type Ctx, type FinDb, ServiceError } from "@/server/core";
import { EntryRejected, createEntry, storedOf, updateEntry } from "@/server/entry";
import { queryRegister } from "@/server/register";
import { getTransaction } from "@/server/transactions";

import { createTestDb, newOwner } from "../support/pglite";

let db: FinDb;
beforeAll(async () => {
  db = (await createTestDb()).db as unknown as FinDb;
});

const today = "2026-11-18";
const ctxOf = (ownerId: string): Ctx => ({ ownerId, origin: "user" });

async function setup() {
  const ctx = ctxOf(newOwner());
  await ensureDefaultCategories(db, ctx);
  const cats = await activeCategories(db, ctx);
  const cat = (key: string) => cats.find((c) => c.defaultKey === key)!.id;
  const bank = await createAccount(db, ctx, { name: "Leumi", type: "bank" });
  const wallet = await createAccount(db, ctx, { name: "Portefeuille", type: "cash" });
  const { card: visa } = await createCard(db, ctx, { accountId: bank.id, name: "Visa", last4: "4821", config: { debitType: "deferred", debitDay: 10 }, effectiveFrom: { mode: "custom", month: "2026-01" } }, today);
  const bit = await createPaymentMethod(db, ctx, { name: "Bit", accountId: bank.id });
  return { ctx, cat, bank, wallet, visa, bit };
}

const draft = (over: Partial<EntryDraft>): EntryDraft => ({ ...emptyDraft("expense", today, "cash"), ...over });

describe("createEntry", () => {
  it("a cash expense: rounded, settled on the cash account, a new merchant created from its name", async () => {
    const s = await setup();
    const { transaction: v } = await createEntry(db, s.ctx, { draft: draft({ amount: "12,34", categoryId: s.cat("groceries") }), merchantName: "Rami Levy" }, today);
    expect(v.transaction).toMatchObject({ kind: "expense", amount: 1230, cashRounding: -4, method: "cash", accountId: s.wallet.id });
    expect(v.settlements).toMatchObject([{ date: today, amount: 1230, status: "confirmed", accountId: s.wallet.id }]);
    const [m] = await db.select().from(merchants).where(and(eq(merchants.ownerId, s.ctx.ownerId), eq(merchants.id, v.transaction.merchantId!)));
    expect(m!.name).toBe("Rami Levy");
    // the same name again reuses the merchant
    const again = await createEntry(db, s.ctx, { draft: draft({ amount: "5", categoryId: s.cat("groceries") }), merchantName: "rami levy" }, today);
    expect(again.transaction.transaction.merchantId).toBe(m!.id);
  });

  it("a deferred card purchase is expected on the card's day next month; a custom method debits its account", async () => {
    const s = await setup();
    const card = await createEntry(db, s.ctx, { draft: draft({ amount: "100", categoryId: s.cat("groceries"), payment: `card:${s.visa.id}` }) }, today);
    expect(card.transaction.settlements).toMatchObject([{ date: "2026-12-10", status: "expected", accountId: s.bank.id }]);
    const bit = await createEntry(db, s.ctx, { draft: draft({ amount: "40", categoryId: s.cat("restaurant"), payment: `pm:${s.bit.id}` }) }, today);
    expect(bit.transaction.transaction).toMatchObject({ method: "bank", paymentMethodId: s.bit.id, accountId: s.bank.id });
  });

  it("an instalment purchase creates its commitment, the schedule and a separate fees expense, atomically", async () => {
    const s = await setup();
    const r = await createEntry(
      db,
      s.ctx,
      {
        draft: { ...emptyDraft("installment", today, `card:${s.visa.id}`), amount: "3600", categoryId: s.cat("home"), installments: { count: "6", first: "2026-12-10", fees: "45" } },
        merchantName: "Samsung",
      },
      today,
    );
    expect(r.transaction.settlements).toHaveLength(6);
    expect(r.transaction.transaction).toMatchObject({ scheduleComplete: true, commitmentType: "installment" });
    const [c] = await db.select().from(commitments).where(eq(commitments.id, r.transaction.transaction.commitmentId!));
    expect(c).toMatchObject({ type: "installment", name: "Samsung" });
    expect(r.fees!.transaction).toMatchObject({ amount: 4500, commitmentId: null });
    expect(r.fees!.allocations[0]!.categoryId).toBe(s.cat("financial_fees"));
  });

  it("a refund inherits the purchase's categories; refunds never exceed the purchase", async () => {
    const s = await setup();
    const p = await createEntry(
      db,
      s.ctx,
      { draft: draft({ amount: "300", categoryId: null, payment: `card:${s.visa.id}`, split: [{ categoryId: s.cat("clothing"), amount: "200" }, { categoryId: s.cat("gifts"), amount: "100" }] }) },
      today,
    );
    const pid = p.transaction.transaction.id;
    const r = await createEntry(db, s.ctx, { draft: { ...emptyDraft("refund", today, `card:${s.visa.id}`), amount: "100", linkedTo: pid } }, today);
    expect(r.transaction.allocations.map((a) => [a.categoryId, a.amount])).toEqual([
      [s.cat("clothing"), 6667],
      [s.cat("gifts"), 3333],
    ]);
    await expect(createEntry(db, s.ctx, { draft: { ...emptyDraft("refund", today, "cash"), amount: "400", linkedTo: pid } }, today)).rejects.toSatisfy(
      (e: unknown) => e instanceof EntryRejected && e.fields.includes("refundTooLarge"),
    );
    // a second refund taking the total above the purchase is refused by the database
    await expect(createEntry(db, s.ctx, { draft: { ...emptyDraft("refund", today, "cash"), amount: "250", linkedTo: pid } }, today)).rejects.toBeInstanceOf(ServiceError);
  });

  it("lending to a person creates the receivable named after them", async () => {
    const s = await setup();
    const r = await createEntry(db, s.ctx, { draft: { ...emptyDraft("lent", today, "cash"), amount: "800", accountId: s.wallet.id, counterparty: "Noa" } }, today);
    expect(r.transaction.transaction).toMatchObject({ kind: "lending", commitmentType: "receivable" });
    const [c] = await db.select().from(commitments).where(eq(commitments.id, r.transaction.transaction.commitmentId!));
    expect(c).toMatchObject({ name: "Noa", counterparty: "Noa" });
  });

  it("reports the form's errors; another owner's references are unreachable", async () => {
    const s = await setup();
    await expect(createEntry(db, s.ctx, { draft: draft({ amount: "", categoryId: null }) }, today)).rejects.toSatisfy(
      (e: unknown) => e instanceof EntryRejected && e.fields.join() === "amount,category",
    );
    const other = await setup();
    await expect(createEntry(db, other.ctx, { draft: draft({ amount: "10", categoryId: other.cat("groceries"), payment: `card:${s.visa.id}` }) }, today)).rejects.toSatisfy(
      (e: unknown) => e instanceof EntryRejected && e.fields.includes("payment"),
    );
    await expect(createEntry(db, other.ctx, { draft: draft({ amount: "10", categoryId: s.cat("groceries") }) }, today)).rejects.toBeInstanceOf(ServiceError);
  });
});

describe("updateEntry", () => {
  it("edits through the same form; a stale revision is refused", async () => {
    const s = await setup();
    const { transaction: v } = await createEntry(db, s.ctx, { draft: draft({ amount: "100", categoryId: s.cat("groceries"), payment: `card:${s.visa.id}` }) }, today);
    const id = v.transaction.id;
    const edited = await updateEntry(db, s.ctx, id, v.transaction.revision, { draft: draft({ amount: "120", categoryId: s.cat("restaurant"), payment: `card:${s.visa.id}` }) }, today);
    expect(edited.transaction.amount).toBe(12000);
    expect(edited.allocations[0]!.categoryId).toBe(s.cat("restaurant"));
    await expect(updateEntry(db, s.ctx, id, v.transaction.revision, { draft: draft({ amount: "1", categoryId: s.cat("restaurant") }) }, today)).rejects.toSatisfy(
      (e: unknown) => e instanceof ServiceError && e.code === "stale",
    );
    const stored = storedOf(await getTransaction(db, s.ctx, id));
    expect(stored).toMatchObject({ amount: 12000, cardId: s.visa.id });
  });
});

describe("queryRegister", () => {
  const label = (c: { name: string | null; defaultKey: string | null }) => c.name ?? c.defaultKey ?? "";

  it("defaults: expenses by day, newest first; income behind « Afficher les entrées »; transfers behind their toggle", async () => {
    const s = await setup();
    await createEntry(db, s.ctx, { draft: draft({ amount: "20", categoryId: s.cat("groceries"), date: "2026-11-10" }) }, today);
    await createEntry(db, s.ctx, { draft: draft({ amount: "30", categoryId: s.cat("restaurant"), date: "2026-11-12" }) }, today);
    await createEntry(db, s.ctx, { draft: { ...emptyDraft("income", "2026-11-10", "cash"), amount: "1000", categoryId: s.cat("salary"), accountId: s.bank.id } }, today);
    await createEntry(db, s.ctx, { draft: { ...emptyDraft("transfer", "2026-11-11", "cash"), amount: "200", accountId: s.bank.id, toAccountId: s.wallet.id } }, today);
    const def = await queryRegister(db, s.ctx, {}, label);
    expect(def.groups.map((g) => [g.key, g.out])).toEqual([
      ["2026-11-12", 3000],
      ["2026-11-10", 2000],
    ]);
    expect((await queryRegister(db, s.ctx, { showIncoming: true }, label)).total).toMatchObject({ count: 3, in: 100000, out: 5000 });
    expect((await queryRegister(db, s.ctx, { showNonBudgetary: true }, label)).total).toMatchObject({ count: 3, neutral: 20000 });
    expect((await queryRegister(db, s.ctx, { filters: { kinds: ["income"] } }, label)).total.count).toBe(1);
  });

  it("by debit date an instalment purchase shows its debits; a category filter includes sub-categories", async () => {
    const s = await setup();
    const sub = await createCategory(db, s.ctx, { kind: "expense", name: "Électroménager", parentId: s.cat("home") });
    await createEntry(db, s.ctx, { draft: { ...emptyDraft("installment", today, `card:${s.visa.id}`), amount: "600", categoryId: sub.id, installments: { count: "3", first: "2026-12-10", fees: "" } } }, today);
    const byDebit = await queryRegister(db, s.ctx, { perspective: "settlement", group: "month" }, label);
    expect(byDebit.groups.map((g) => [g.key, g.count, g.out])).toEqual([
      ["2027-02", 1, 20000],
      ["2027-01", 1, 20000],
      ["2026-12", 1, 20000],
    ]);
    const byPurchase = await queryRegister(db, s.ctx, { filters: { categoryIds: [s.cat("home")] } }, label);
    expect(byPurchase.total).toMatchObject({ count: 1, out: 60000 });
    expect(byPurchase.lines[0]!.settlement).toBe("expected");
    expect(byPurchase.refs.categories[sub.id]!.label).toContain("Électroménager");
  });

  it("another owner's register is empty", async () => {
    const s = await setup();
    await createEntry(db, s.ctx, { draft: draft({ amount: "20", categoryId: s.cat("groceries") }) }, today);
    const other = await setup();
    expect((await queryRegister(db, other.ctx, {}, label)).total.count).toBe(0);
  });
});
