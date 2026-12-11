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
import { applyBulk, previewBulk } from "@/server/bulk";
import { createFavorite, deleteFavorite, duplicateFavorite, listFavorites, reorderFavorites } from "@/server/favorites";
import { lineDebitDate } from "@/domain/register";
import { queryRegister } from "@/server/register";
import { createView, deleteView, duplicateView, listViews, updateView } from "@/server/views";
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
    // QA11-02: each debit line shows its own date, not the purchase's first debit
    expect(byDebit.lines.map((l) => lineDebitDate(l, byDebit.facts[l.id]!.nextDebit, "settlement"))).toEqual(["2027-02-10", "2027-01-10", "2026-12-10"]);
    const byPurchase = await queryRegister(db, s.ctx, { filters: { categoryIds: [s.cat("home")] } }, label);
    expect(byPurchase.total).toMatchObject({ count: 1, out: 60000 });
    expect(byPurchase.lines[0]!.settlement).toBe("expected");
    expect(lineDebitDate(byPurchase.lines[0]!, byPurchase.facts[byPurchase.lines[0]!.id]!.nextDebit, "transaction")).toBe("2026-12-10");
    expect(byPurchase.refs.categories[sub.id]!.label).toContain("Électroménager");
  });

  it("another owner's register is empty", async () => {
    const s = await setup();
    await createEntry(db, s.ctx, { draft: draft({ amount: "20", categoryId: s.cat("groceries") }) }, today);
    const other = await setup();
    expect((await queryRegister(db, other.ctx, {}, label)).total.count).toBe(0);
  });
});

describe("bulk edits", () => {
  it("recategorise: preview with months and origins, split and other kinds skipped with their reason, amounts unchanged", async () => {
    const s = await setup();
    const a = await createEntry(db, s.ctx, { draft: draft({ amount: "20", categoryId: s.cat("groceries"), date: "2026-10-05" }) }, today);
    const b = await createEntry(db, s.ctx, { draft: draft({ amount: "30", categoryId: s.cat("restaurant") }) }, today);
    const split = await createEntry(db, s.ctx, { draft: draft({ amount: "50", categoryId: null, split: [{ categoryId: s.cat("groceries"), amount: "25" }, { categoryId: s.cat("home"), amount: "25" }] }) }, today);
    const inc = await createEntry(db, s.ctx, { draft: { ...emptyDraft("income", today, "cash"), amount: "100", categoryId: s.cat("salary"), accountId: s.bank.id } }, today);
    const ids = [a, b, split, inc].map((x) => x.transaction.transaction.id);
    const change = { type: "category" as const, categoryId: s.cat("leisure") };
    const p = await previewBulk(db, s.ctx, ids, change);
    expect(p.eligible).toEqual(ids.slice(0, 2));
    expect(p.total).toBe(5000);
    expect(p.byMonth).toEqual([
      { month: "2026-10", amount: 2000, count: 1 },
      { month: "2026-11", amount: 3000, count: 1 },
    ]);
    expect(p.skipped).toEqual([
      { id: ids[2], reason: "split" },
      { id: ids[3], reason: "category-kind" },
    ]);
    await applyBulk(db, s.ctx, ids, change, { eligible: 2, total: 5000 });
    const after = await getTransaction(db, s.ctx, ids[0]!);
    expect(after.allocations.map((x) => x.categoryId)).toEqual([s.cat("leisure")]);
    expect(after.transaction.amount).toBe(2000);
    // a preview that no longer matches is refused
    await expect(applyBulk(db, s.ctx, ids, { type: "category", categoryId: s.cat("home") }, { eligible: 1, total: 5000 })).rejects.toSatisfy((e: unknown) => e instanceof ServiceError && e.code === "stale");
    // another owner's ids are reported as not found, never touched
    const other = await setup();
    expect((await previewBulk(db, other.ctx, ids, { type: "recurring", value: true })).skipped.every((x) => x.reason === "not-found")).toBe(true);
  });

  it("bulk delete leaves refunded purchases (and their refunds' history) alone; bulk note appends", async () => {
    const s = await setup();
    const a = await createEntry(db, s.ctx, { draft: draft({ amount: "20", categoryId: s.cat("groceries") }) }, today);
    const p = await createEntry(db, s.ctx, { draft: draft({ amount: "50", categoryId: s.cat("clothing"), payment: `card:${s.visa.id}` }) }, today);
    await createEntry(db, s.ctx, { draft: { ...emptyDraft("refund", today, `card:${s.visa.id}`), amount: "10", linkedTo: p.transaction.transaction.id } }, today);
    const ids = [a.transaction.transaction.id, p.transaction.transaction.id];
    const noted = await previewBulk(db, s.ctx, ids, { type: "note", value: "remboursable" });
    await applyBulk(db, s.ctx, ids, { type: "note", value: "remboursable" }, { eligible: noted.eligible.length, total: noted.total });
    expect((await getTransaction(db, s.ctx, ids[0]!)).transaction.note).toBe("remboursable");
    const del = await previewBulk(db, s.ctx, ids, { type: "delete" });
    expect(del.skipped).toEqual([{ id: ids[1], reason: "refunded" }]);
    await applyBulk(db, s.ctx, ids, { type: "delete" }, { eligible: 1, total: 2000 });
    await expect(getTransaction(db, s.ctx, ids[0]!)).rejects.toSatisfy((e: unknown) => e instanceof ServiceError && e.code === "not-found");
    expect((await getTransaction(db, s.ctx, ids[1]!)).transaction.amount).toBe(5000);
  });

  it("nature and recurring flags", async () => {
    const s = await setup();
    const a = await createEntry(db, s.ctx, { draft: draft({ amount: "20", categoryId: s.cat("housing") }) }, today);
    const id = a.transaction.transaction.id;
    const p = await previewBulk(db, s.ctx, [id], { type: "nature", value: "fixed" });
    await applyBulk(db, s.ctx, [id], { type: "nature", value: "fixed" }, { eligible: p.eligible.length, total: p.total });
    expect((await getTransaction(db, s.ctx, id)).transaction.fixedVariable).toBe("fixed");
  });
});

describe("favourites and saved views", () => {
  it("favourites: references checked, duplicate, reorder, delete", async () => {
    const s = await setup();
    const fav = await createFavorite(db, s.ctx, "Café", { kind: "expense", categoryId: s.cat("restaurant"), payment: `card:${s.visa.id}` });
    expect(fav.template).toMatchObject({ amount: null, recurring: false });
    const copy = await duplicateFavorite(db, s.ctx, fav.id, "copie");
    expect(copy.name).toBe("Café (copie)");
    expect((await listFavorites(db, s.ctx)).map((f) => f.name)).toEqual(["Café", "Café (copie)"]);
    await reorderFavorites(db, s.ctx, [copy.id, fav.id]);
    expect((await listFavorites(db, s.ctx)).map((f) => f.id)).toEqual([copy.id, fav.id]);
    await deleteFavorite(db, s.ctx, copy.id);
    const other = await setup();
    await expect(createFavorite(db, other.ctx, "X", { kind: "expense", categoryId: s.cat("restaurant") })).rejects.toSatisfy((e: unknown) => e instanceof ServiceError && e.code === "invalid-reference");
    await expect(createFavorite(db, s.ctx, "Y", { kind: "expense", date: "2026-11-01" })).rejects.toSatisfy((e: unknown) => e instanceof ServiceError && e.code === "invalid");
  });

  it("saved views: config validated, renamed, pinned, duplicated, deleted", async () => {
    const s = await setup();
    const v = await createView(db, s.ctx, "Cartes non rapprochées", { group: "week", range: "cur", filters: { reconciliation: "unreconciled" } });
    expect(v.config).toMatchObject({ v: 1, group: "week", range: "cur", sort: "date_desc" });
    const r = await updateView(db, s.ctx, v.id, { name: "Cartes", pinned: true });
    expect(r).toMatchObject({ name: "Cartes", pinned: true });
    expect((await duplicateView(db, s.ctx, v.id, "copie")).name).toBe("Cartes (copie)");
    await deleteView(db, s.ctx, v.id);
    expect((await listViews(db, s.ctx)).map((x) => x.name)).toEqual(["Cartes (copie)"]);
    await expect(createView(db, s.ctx, "Bad", { group: "year" })).rejects.toBeInstanceOf(ServiceError);
  });
});
