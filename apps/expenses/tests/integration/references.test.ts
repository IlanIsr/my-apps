import { and, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";

import { auditLog, merchants, transactions } from "@/db/fin";
import {
  cardConfigAt,
  changeCardConfig,
  createAccount,
  createCard,
  setAccountArchived,
  updateCard,
} from "@/server/accounts";
import {
  activeCategories,
  createCategory,
  ensureDefaultCategories,
  listCategories,
  mergeCategories,
  previewCategoryMerge,
  updateCategory,
} from "@/server/categories";
import { type Ctx, type FinDb, ServiceError } from "@/server/core";
import {
  addMerchantAlias,
  createMerchant,
  createStore,
  findMerchantByName,
  mergeMerchants,
  mergeStores,
  moveStore,
  previewMerchantMerge,
  previewStoreChange,
} from "@/server/merchants";
import { DEFAULT_PREFERENCES, getPreferences, updatePreferences } from "@/server/preferences";
import { createTransaction, getTransaction } from "@/server/transactions";

import { type TestDb, createTestDb, newOwner } from "../support/pglite";

let t: TestDb;
let db: FinDb;
beforeAll(async () => {
  t = await createTestDb();
  db = t.db as unknown as FinDb;
});

const ctxOf = (ownerId: string): Ctx => ({ ownerId, origin: "user" });
const today = "2026-12-01";

async function expectCode(p: Promise<unknown>, code: string) {
  await expect(p).rejects.toSatisfy((e: unknown) => e instanceof ServiceError && e.code === code);
}

const expense = (cat: string, amount: number, extra: Record<string, unknown> = {}) => ({
  kind: "expense" as const,
  date: "2026-11-10",
  amount,
  allocations: [{ categoryId: cat, amount }],
  ...extra,
});

describe("categories", () => {
  it("seeds the defaults once (idempotent), expense and income", async () => {
    const ctx = ctxOf(newOwner());
    await ensureDefaultCategories(db, ctx);
    await ensureDefaultCategories(db, ctx);
    const all = await listCategories(db, ctx);
    expect(all.length).toBeGreaterThan(20);
    expect(new Set(all.map((c) => c.defaultKey)).size).toBe(all.length);
    expect(all.some((c) => c.kind === "income" && c.defaultKey === "salary")).toBe(true);
  });

  it("two levels max, same kind, mapped to stable error codes", async () => {
    const ctx = ctxOf(newOwner());
    const food = await createCategory(db, ctx, { kind: "expense", name: "Food" });
    const bakery = await createCategory(db, ctx, { kind: "expense", name: "Bakery", parentId: food.id });
    await expectCode(createCategory(db, ctx, { kind: "expense", name: "Bread", parentId: bakery.id }), "invalid");
    await expectCode(createCategory(db, ctx, { kind: "income", name: "Bonus", parentId: food.id }), "invalid");
    await expectCode(updateCategory(db, ctx, food.id, { parentId: bakery.id }), "invalid");
  });

  it("merge: preview, then everything moves, the source is archived with a pointer, totals are conserved", async () => {
    const ctx = ctxOf(newOwner());
    const a = await createCategory(db, ctx, { kind: "expense", name: "Leisure" });
    const b = await createCategory(db, ctx, { kind: "expense", name: "Home" });
    const sub = await createCategory(db, ctx, { kind: "expense", name: "Cinema", parentId: a.id });
    await createTransaction(db, ctx, expense(a.id, 5_000));
    await createTransaction(db, ctx, { ...expense(a.id, 3_000), date: "2026-10-02" });
    const m = await createMerchant(db, ctx, { name: "Yes Planet", defaultCategoryId: a.id });

    const preview = await previewCategoryMerge(db, ctx, a.id, b.id);
    expect(preview).toEqual(expect.objectContaining({ allocations: 2, allocatedTotal: 8_000, children: 1, merchantDefaults: 1, months: ["2026-10", "2026-11"] }));

    await mergeCategories(db, ctx, a.id, b.id, preview);
    const cats = await listCategories(db, ctx);
    expect(cats.find((c) => c.id === a.id)).toEqual(expect.objectContaining({ mergedIntoId: b.id }));
    expect(cats.find((c) => c.id === a.id)!.archivedAt).not.toBeNull();
    expect(cats.find((c) => c.id === sub.id)!.parentId).toBe(b.id);
    expect((await activeCategories(db, ctx)).some((c) => c.id === a.id)).toBe(false);
    const [merchant] = await t.db.select().from(merchants).where(eq(merchants.id, m.id));
    expect(merchant!.defaultCategoryId).toBe(b.id);
    // a merged category cannot be merged again or edited
    await expectCode(previewCategoryMerge(db, ctx, a.id, b.id), "forbidden-state");
    await expectCode(updateCategory(db, ctx, a.id, { name: "x" }), "forbidden-state");
  });

  it("merge refuses a stale preview, mismatched kinds and another owner's category", async () => {
    const ctx = ctxOf(newOwner());
    const a = await createCategory(db, ctx, { kind: "expense", name: "A" });
    const b = await createCategory(db, ctx, { kind: "expense", name: "B" });
    const inc = await createCategory(db, ctx, { kind: "income", name: "I" });
    const preview = await previewCategoryMerge(db, ctx, a.id, b.id);
    await createTransaction(db, ctx, expense(a.id, 100));
    await expectCode(mergeCategories(db, ctx, a.id, b.id, preview), "stale");
    await expectCode(previewCategoryMerge(db, ctx, a.id, inc.id), "invalid");
    const other = await createCategory(db, ctxOf(newOwner()), { kind: "expense", name: "X" });
    await expectCode(previewCategoryMerge(db, ctx, a.id, other.id), "not-found");
  });
});

describe("merchants and stores", () => {
  it("finds a merchant by name or alias, case and accent insensitive", async () => {
    const ctx = ctxOf(newOwner());
    const m = await createMerchant(db, ctx, { name: "Rami Levy" });
    await addMerchantAlias(db, ctx, m.id, "רמי לוי");
    expect((await findMerchantByName(db, ctx, "RAMI  LÉVY"))?.id).toBe(m.id);
    expect((await findMerchantByName(db, ctx, "רמי לוי"))?.id).toBe(m.id);
    expect(await findMerchantByName(db, ctx, "Shufersal")).toBeNull();
    expect(await findMerchantByName(db, ctxOf(newOwner()), "Rami Levy")).toBeNull();
  });

  it("refuses duplicate active names and duplicate aliases", async () => {
    const ctx = ctxOf(newOwner());
    const m = await createMerchant(db, ctx, { name: "Rami Levy" });
    await expectCode(createMerchant(db, ctx, { name: "rami-levy" }), "conflict");
    await addMerchantAlias(db, ctx, m.id, "RL");
    await expectCode(addMerchantAlias(db, ctx, m.id, "rl"), "conflict");
    const store = await createStore(db, ctx, { merchantId: m.id, name: "Talpiot", address: "Ha-Uman 18, Jerusalem" });
    expect(store.address).toBe("Ha-Uman 18, Jerusalem");
    await expectCode(createStore(db, ctx, { merchantId: m.id, name: "talpiot" }), "conflict");
  });

  it("moving a store carries its transactions to the new merchant", async () => {
    const ctx = ctxOf(newOwner());
    const cat = await createCategory(db, ctx, { kind: "expense", name: "Groceries" });
    const rami = await createMerchant(db, ctx, { name: "Rami Levy" });
    const osher = await createMerchant(db, ctx, { name: "Osher Ad" });
    const store = await createStore(db, ctx, { merchantId: rami.id, name: "Talpiot" });
    const tx = await createTransaction(db, ctx, expense(cat.id, 4_200, { merchantId: rami.id, storeId: store.id }));
    const impact = await previewStoreChange(db, ctx, store.id);
    expect(impact).toEqual({ transactions: 1, transactionsTotal: 4_200 });
    await moveStore(db, ctx, store.id, osher.id, impact);
    const after = await getTransaction(db, ctx, tx.transaction.id);
    expect(after.transaction.merchantId).toBe(osher.id);
    expect(after.transaction.storeId).toBe(store.id);
  });

  it("merging merchants moves stores, transactions and aliases, keeps the old name as an alias", async () => {
    const ctx = ctxOf(newOwner());
    const cat = await createCategory(db, ctx, { kind: "expense", name: "Groceries" });
    const a = await createMerchant(db, ctx, { name: "Rami Levi" });
    const b = await createMerchant(db, ctx, { name: "Rami Levy" });
    const store = await createStore(db, ctx, { merchantId: a.id, name: "Talpiot" });
    await createTransaction(db, ctx, expense(cat.id, 1_000, { merchantId: a.id, storeId: store.id }));
    await createTransaction(db, ctx, expense(cat.id, 2_000, { merchantId: a.id }));
    await createTransaction(db, ctx, expense(cat.id, 500, { merchantId: b.id }));
    const preview = await previewMerchantMerge(db, ctx, a.id, b.id);
    expect(preview).toEqual(expect.objectContaining({ transactions: 2, transactionsTotal: 3_000, stores: 1 }));
    await mergeMerchants(db, ctx, a.id, b.id, preview);
    const rows = await t.db.select().from(transactions).where(eq(transactions.ownerId, ctx.ownerId));
    expect(rows.every((r) => r.merchantId === b.id)).toBe(true);
    expect(rows.reduce((s, r) => s + r.amount, 0)).toBe(3_500);
    expect((await findMerchantByName(db, ctx, "Rami Levi"))?.id).toBe(b.id);
    await expectCode(mergeMerchants(db, ctx, b.id, a.id, preview), "forbidden-state");
  });

  it("merging stores moves transactions (and their merchant) to the target store", async () => {
    const ctx = ctxOf(newOwner());
    const cat = await createCategory(db, ctx, { kind: "expense", name: "Groceries" });
    const m1 = await createMerchant(db, ctx, { name: "M1" });
    const m2 = await createMerchant(db, ctx, { name: "M2" });
    const s1 = await createStore(db, ctx, { merchantId: m1.id, name: "Old" });
    const s2 = await createStore(db, ctx, { merchantId: m2.id, name: "New" });
    const v = await createTransaction(db, ctx, expense(cat.id, 700, { merchantId: m1.id, storeId: s1.id }));
    const impact = await previewStoreChange(db, ctx, s1.id);
    await mergeStores(db, ctx, s1.id, s2.id, impact);
    const after = await getTransaction(db, ctx, v.transaction.id);
    expect(after.transaction.storeId).toBe(s2.id);
    expect(after.transaction.merchantId).toBe(m2.id);
    await expectCode(mergeStores(db, ctx, s2.id, s2.id, impact), "invalid");
  });

  it("cross-tenant: cannot create a store under another owner's merchant", async () => {
    const m = await createMerchant(db, ctxOf(newOwner()), { name: "X" });
    await expectCode(createStore(db, ctxOf(newOwner()), { merchantId: m.id, name: "Y" }), "not-found");
  });
});

describe("accounts and cards", () => {
  it("card debit configuration is versioned by effective month", async () => {
    const ctx = ctxOf(newOwner());
    const bank = await createAccount(db, ctx, { name: "Leumi", type: "bank" });
    const { card } = await createCard(
      db,
      ctx,
      { accountId: bank.id, name: "Visa", last4: "4821", config: { debitType: "deferred", debitDay: 2 }, effectiveFrom: { mode: "custom", month: "2026-08" } },
      today,
    );
    const change = await changeCardConfig(db, ctx, card.id, { debitType: "deferred", debitDay: 10 }, { mode: "next" }, today);
    expect(change.affectedPastMonths).toEqual([]);
    expect((await cardConfigAt(db, ctx, card.id, "2026-07"))).toBeNull();
    expect((await cardConfigAt(db, ctx, card.id, "2026-12"))!.debitDay).toBe(2);
    expect((await cardConfigAt(db, ctx, card.id, "2027-01"))!.debitDay).toBe(10);
    const retro = await changeCardConfig(db, ctx, card.id, { debitType: "immediate" }, { mode: "custom", month: "2026-10" }, today);
    expect(retro.affectedPastMonths).toEqual(["2026-10", "2026-11"]);
  });

  it("validates debit configurations and the last four digits", async () => {
    const ctx = ctxOf(newOwner());
    const bank = await createAccount(db, ctx, { name: "B", type: "bank" });
    await expectCode(createCard(db, ctx, { accountId: bank.id, name: "V", config: { debitType: "deferred" } }, today), "invalid");
    await expectCode(createCard(db, ctx, { accountId: bank.id, name: "V", config: { debitType: "immediate", debitDay: 3 } }, today), "invalid");
    await expectCode(createCard(db, ctx, { accountId: bank.id, name: "V", last4: "123", config: { debitType: "immediate" } }, today), "invalid");
  });

  it("a card with transactions keeps its account; another owner's account is refused", async () => {
    const ctx = ctxOf(newOwner());
    const cat = await createCategory(db, ctx, { kind: "expense", name: "C" });
    const bank = await createAccount(db, ctx, { name: "B1", type: "bank" });
    const bank2 = await createAccount(db, ctx, { name: "B2", type: "bank" });
    const { card } = await createCard(db, ctx, { accountId: bank.id, name: "V", config: { debitType: "immediate" } }, today);
    await createTransaction(db, ctx, expense(cat.id, 100, { cardId: card.id }));
    await expectCode(updateCard(db, ctx, card.id, { accountId: bank2.id }), "forbidden-state");
    const foreign = await createAccount(db, ctxOf(newOwner()), { name: "F", type: "bank" });
    await expectCode(createCard(db, ctx, { accountId: foreign.id, name: "V2", config: { debitType: "immediate" } }, today), "not-found");
  });

  it("an account with active cards cannot be archived; joint accounts exist", async () => {
    const ctx = ctxOf(newOwner());
    const joint = await createAccount(db, ctx, { name: "Joint", type: "joint" });
    const { card } = await createCard(db, ctx, { accountId: joint.id, name: "V", config: { debitType: "immediate" } }, today);
    await expectCode(setAccountArchived(db, ctx, joint.id, true), "forbidden-state");
    const { setCardArchived } = await import("@/server/accounts");
    await setCardArchived(db, ctx, card.id, true);
    expect((await setAccountArchived(db, ctx, joint.id, true)).archivedAt).not.toBeNull();
  });

  it("archiving keeps history", async () => {
    const ctx = ctxOf(newOwner());
    const cat = await createCategory(db, ctx, { kind: "expense", name: "C" });
    const cash = await createAccount(db, ctx, { name: "Cash", type: "cash" });
    const v = await createTransaction(db, ctx, expense(cat.id, 100, { accountId: cash.id }));
    await setAccountArchived(db, ctx, cash.id, true);
    expect((await getTransaction(db, ctx, v.transaction.id)).transaction.accountId).toBe(cash.id);
  });
});

describe("preferences", () => {
  it("defaults, partial updates, validation", async () => {
    const ctx = ctxOf(newOwner());
    expect(await getPreferences(db, ctx)).toEqual(DEFAULT_PREFERENCES);
    expect(DEFAULT_PREFERENCES.freshness).toEqual({ balanceAttentionDays: 7, balanceUnreliableDays: 30, priceRecentDays: 30, priceVerifyDays: 90 });
    const p = await updatePreferences(db, ctx, { privacy: { level: "strict" }, sections: { collapsed: { "overview.kpis": true } } });
    expect(p.privacy).toEqual({ level: "strict", hideAtLaunch: false });
    expect(p.locale).toBe("fr");
    expect(p.display).toEqual({ density: "comfortable", showDecimals: true });
    expect(p.register.perspective).toBe("transaction");
    expect(p.transactionDefaults.kind).toBe("expense");
    await expectCode(updatePreferences(db, ctx, { freshness: { balanceAttentionDays: 40 } }), "invalid");
    await expectCode(updatePreferences(db, ctx, { shortcuts: { quickAdd: "m" } }), "invalid");
    // @ts-expect-error unknown key
    await expectCode(updatePreferences(db, ctx, { color: "red" }), "invalid");
    expect((await getPreferences(db, ctx)).privacy.level).toBe("strict");
    expect((await getPreferences(db, ctxOf(newOwner()))).privacy.level).toBe("visible");
  });
});

describe("audit", () => {
  it("records reference changes", async () => {
    const ctx = ctxOf(newOwner());
    const c = await createCategory(db, ctx, { kind: "expense", name: "C" });
    await updateCategory(db, ctx, c.id, { name: "D" });
    const logs = await t.db.select().from(auditLog).where(and(eq(auditLog.ownerId, ctx.ownerId), eq(auditLog.entity, "category")));
    expect(logs.map((l) => l.action)).toEqual(["create", "update"]);
  });
});
