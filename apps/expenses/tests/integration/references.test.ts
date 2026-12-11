import { and, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";

import { auditLog, merchants, stores, transactions, userPreferences } from "@/db/fin";
import {
  cardConfigAt,
  changeCardConfig,
  createAccount,
  createCard,
  createPaymentMethod,
  listPaymentMethods,
  listAccountsWithCards,
  updateAccount,
  setAccountArchived,
  setCardArchived,
  setPaymentMethodArchived,
  updateCard,
} from "@/server/accounts";
import {
  activeCategories,
  categoryUsage,
  createCategory,
  ensureDefaultCategories,
  listCategories,
  mergeCategories,
  previewCategoryMerge,
  setCategoryArchived,
  updateCategory,
} from "@/server/categories";
import { type Ctx, type FinDb, ServiceError } from "@/server/core";
import {
  addMerchantAlias,
  createMerchant,
  createStore,
  dismissDuplicate,
  findMerchantByName,
  listDuplicateSuggestions,
  listMerchantsWithStores,
  mergeMerchants,
  mergeStores,
  moveStore,
  previewMerchantMerge,
  previewStoreChange,
  saveMerchant,
  setMerchantArchived,
  setStoreArchived,
  updateMerchant,
} from "@/server/merchants";
import { DEFAULT_PREFERENCES, getPreferences, replacePreferenceSections, updatePreferences } from "@/server/preferences";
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
const ADDR = "Ha-Uman 18, Jérusalem";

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
  it("seeds the defaults once (idempotent), expense and income, each with a nature", async () => {
    const ctx = ctxOf(newOwner());
    await ensureDefaultCategories(db, ctx);
    await ensureDefaultCategories(db, ctx);
    const all = await listCategories(db, ctx);
    expect(all.length).toBeGreaterThan(20);
    expect(new Set(all.map((c) => c.defaultKey)).size).toBe(all.length);
    expect(all.some((c) => c.kind === "income" && c.defaultKey === "salary")).toBe(true);
    expect(all.every((c) => c.fixedVariable !== null)).toBe(true);
  });

  it("two levels max, same kind; type and parent are fixed after creation", async () => {
    const ctx = ctxOf(newOwner());
    const food = await createCategory(db, ctx, { kind: "expense", name: "Food" });
    expect(food.fixedVariable).toBe("variable");
    const bakery = await createCategory(db, ctx, { kind: "expense", name: "Bakery", parentId: food.id });
    expect(bakery.fixedVariable).toBeNull(); // inherits the parent's
    await expectCode(createCategory(db, ctx, { kind: "expense", name: "Bread", parentId: bakery.id }), "invalid");
    await expectCode(createCategory(db, ctx, { kind: "income", name: "Bonus", parentId: food.id }), "invalid");
    // @ts-expect-error parentId is not editable
    await expectCode(updateCategory(db, ctx, bakery.id, { parentId: null }), "invalid");
  });

  it("names are unique among siblings (case and accents ignored), not across parents", async () => {
    const ctx = ctxOf(newOwner());
    const a = await createCategory(db, ctx, { kind: "expense", name: "Café" });
    await expectCode(createCategory(db, ctx, { kind: "expense", name: "cafe" }), "conflict");
    const b = await createCategory(db, ctx, { kind: "expense", name: "Sorties" });
    await createCategory(db, ctx, { kind: "expense", name: "Divers", parentId: a.id });
    await createCategory(db, ctx, { kind: "expense", name: "Divers", parentId: b.id });
    await expectCode(updateCategory(db, ctx, b.id, { name: "CAFÉ" }), "conflict");
  });

  it("archiving a category archives its sub-categories; reactivating restores them together", async () => {
    const ctx = ctxOf(newOwner());
    const top = await createCategory(db, ctx, { kind: "expense", name: "Leisure" });
    const sub = await createCategory(db, ctx, { kind: "expense", name: "Cinema", parentId: top.id });
    await setCategoryArchived(db, ctx, top.id, true);
    expect((await listCategories(db, ctx)).find((c) => c.id === sub.id)!.archivedAt).not.toBeNull();
    await expectCode(setCategoryArchived(db, ctx, sub.id, false), "forbidden-state");
    await setCategoryArchived(db, ctx, top.id, false);
    expect((await activeCategories(db, ctx)).map((c) => c.id)).toEqual(expect.arrayContaining([top.id, sub.id]));
  });

  it("usage counts transactions and totals, a parent including its sub-categories", async () => {
    const ctx = ctxOf(newOwner());
    const top = await createCategory(db, ctx, { kind: "expense", name: "Food" });
    const sub = await createCategory(db, ctx, { kind: "expense", name: "Bakery", parentId: top.id });
    await createTransaction(db, ctx, expense(top.id, 1_000));
    await createTransaction(db, ctx, expense(sub.id, 250));
    const u = await categoryUsage(db, ctx);
    expect(u[top.id]).toEqual({ transactions: 2, total: 1_250 });
    expect(u[sub.id]).toEqual({ transactions: 1, total: 250 });
  });

  it("merge: preview, sub-categories merged by name or moved, source archived with a pointer, totals conserved", async () => {
    const ctx = ctxOf(newOwner());
    const a = await createCategory(db, ctx, { kind: "expense", name: "Leisure" });
    const b = await createCategory(db, ctx, { kind: "expense", name: "Outings" });
    const aCinema = await createCategory(db, ctx, { kind: "expense", name: "Cinema", parentId: a.id });
    const aSport = await createCategory(db, ctx, { kind: "expense", name: "Sport", parentId: a.id });
    const bCinema = await createCategory(db, ctx, { kind: "expense", name: "cinéma", parentId: b.id });
    await createTransaction(db, ctx, expense(a.id, 5_000));
    await createTransaction(db, ctx, { ...expense(aCinema.id, 3_000), date: "2026-10-02" });
    await createTransaction(db, ctx, {
      ...expense(a.id, 900),
      allocations: [
        { categoryId: a.id, amount: 400 },
        { categoryId: b.id, amount: 500 },
      ],
    });
    const m = await createMerchant(db, ctx, { name: "Yes Planet", defaultCategoryId: a.id });

    const preview = await previewCategoryMerge(db, ctx, a.id, b.id);
    expect(preview).toEqual(
      expect.objectContaining({
        transactions: 3,
        allocations: 3,
        allocatedTotal: 8_400,
        sharedTransactions: 1,
        merchantDefaults: 1,
        months: ["2026-10", "2026-11"],
      }),
    );
    expect(preview.children).toEqual(expect.arrayContaining([{ id: aCinema.id, into: bCinema.id }, { id: aSport.id, into: null }]));

    await mergeCategories(db, ctx, a.id, b.id, preview);
    const cats = await listCategories(db, ctx);
    expect(cats.find((c) => c.id === a.id)).toEqual(expect.objectContaining({ mergedIntoId: b.id }));
    expect(cats.find((c) => c.id === aCinema.id)).toEqual(expect.objectContaining({ mergedIntoId: bCinema.id }));
    expect(cats.find((c) => c.id === aSport.id)!.parentId).toBe(b.id);
    const usage = await categoryUsage(db, ctx);
    expect(usage[b.id]!.total).toBe(8_900);
    expect(usage[bCinema.id]!.total).toBe(3_000);
    const [merchant] = await t.db.select().from(merchants).where(eq(merchants.id, m.id));
    expect(merchant!.defaultCategoryId).toBe(b.id);
    await expectCode(previewCategoryMerge(db, ctx, a.id, b.id), "forbidden-state");
  });

  it("merge refuses a stale preview, mismatched kinds or levels, and another owner's category", async () => {
    const ctx = ctxOf(newOwner());
    const a = await createCategory(db, ctx, { kind: "expense", name: "A" });
    const b = await createCategory(db, ctx, { kind: "expense", name: "B" });
    const sub = await createCategory(db, ctx, { kind: "expense", name: "S", parentId: b.id });
    const inc = await createCategory(db, ctx, { kind: "income", name: "I" });
    const preview = await previewCategoryMerge(db, ctx, a.id, b.id);
    await createTransaction(db, ctx, expense(a.id, 100));
    await expectCode(mergeCategories(db, ctx, a.id, b.id, preview), "stale");
    await expectCode(previewCategoryMerge(db, ctx, a.id, inc.id), "invalid");
    await expectCode(previewCategoryMerge(db, ctx, a.id, sub.id), "invalid");
    const other = await createCategory(db, ctxOf(newOwner()), { kind: "expense", name: "X" });
    await expectCode(previewCategoryMerge(db, ctx, a.id, other.id), "not-found");
  });
});

describe("merchants and stores", () => {
  it("finds a merchant by name or alias, case and accent insensitive", async () => {
    const ctx = ctxOf(newOwner());
    const m = await createMerchant(db, ctx, { name: "Rami Levy", kind: "supermarket" });
    expect(m.kind).toBe("supermarket");
    await addMerchantAlias(db, ctx, m.id, "רמי לוי");
    expect((await findMerchantByName(db, ctx, "RAMI  LÉVY"))?.id).toBe(m.id);
    expect((await findMerchantByName(db, ctx, "רמי לוי"))?.id).toBe(m.id);
    expect(await findMerchantByName(db, ctx, "Shufersal")).toBeNull();
    expect(await findMerchantByName(db, ctxOf(newOwner()), "Rami Levy")).toBeNull();
  });

  it("a renamed merchant keeps its old name as an alias", async () => {
    const ctx = ctxOf(newOwner());
    const m = await createMerchant(db, ctx, { name: "Rami Levi" });
    await updateMerchant(db, ctx, m.id, { name: "Rami Levy" });
    expect((await findMerchantByName(db, ctx, "Rami Levi"))?.id).toBe(m.id);
  });

  it("refuses duplicate active names and duplicate aliases", async () => {
    const ctx = ctxOf(newOwner());
    const m = await createMerchant(db, ctx, { name: "Rami Levy" });
    await expectCode(createMerchant(db, ctx, { name: "rami-levy" }), "conflict");
    await addMerchantAlias(db, ctx, m.id, "RL");
    await expectCode(addMerchantAlias(db, ctx, m.id, "rl"), "conflict");
    const store = await createStore(db, ctx, { merchantId: m.id, name: "Talpiot", address: ADDR });
    expect(store.address).toBe(ADDR);
    await expectCode(createStore(db, ctx, { merchantId: m.id, name: "talpiot", address: ADDR }), "conflict");
  });

  it("the editor saves fields and the alias list in one transaction; a rename keeps the old name; a taken alias rolls everything back", async () => {
    const ctx = ctxOf(newOwner());
    const m = await saveMerchant(db, ctx, null, { name: "Shufersal", kind: "supermarket", aliases: ["SHUFERSAL DEAL", "שופרסל"] });
    const aliasesOf = async (id: string) =>
      (await listMerchantsWithStores(db, ctx)).find((x) => x.merchant.id === id)!.aliases.map((a) => a.alias).sort();
    expect(await aliasesOf(m.id)).toEqual(["SHUFERSAL DEAL", "שופרסל"].sort());
    await saveMerchant(db, ctx, m.id, { name: "Shufersal Deal", kind: "supermarket", online: false, aliases: ["שופרסל"] });
    // the old name became an alias; the alias equal to the new name is dropped
    expect(await aliasesOf(m.id)).toEqual(["Shufersal", "שופרסל"].sort());
    const other = await createMerchant(db, ctx, { name: "Victory" });
    await expectCode(saveMerchant(db, ctx, other.id, { name: "Victory 2", kind: "other", aliases: ["שופרסל"] }), "conflict");
    const [unchanged] = await db.select().from(merchants).where(eq(merchants.id, other.id));
    expect(unchanged!.name).toBe("Victory");
    expect(await aliasesOf(other.id)).toEqual([]);
  });

  it("no fictitious store; a physical store needs an address, an online one does not", async () => {
    const ctx = ctxOf(newOwner());
    const m = await createMerchant(db, ctx, { name: "Shufersal" });
    await expectCode(createStore(db, ctx, { merchantId: m.id, name: "Succursale inconnue", address: ADDR }), "invalid");
    await expectCode(createStore(db, ctx, { merchantId: m.id, name: "Malha" }), "invalid");
    const online = await createStore(db, ctx, { merchantId: m.id, name: "Online", kind: "online" });
    expect(online.address).toBeNull();
  });

  it("archiving a merchant archives its stores; reactivating restores them", async () => {
    const ctx = ctxOf(newOwner());
    const m = await createMerchant(db, ctx, { name: "Osher Ad" });
    const s = await createStore(db, ctx, { merchantId: m.id, name: "Talpiot", address: ADDR });
    await setMerchantArchived(db, ctx, m.id, true);
    expect((await t.db.select().from(stores).where(eq(stores.id, s.id)))[0]!.archivedAt).not.toBeNull();
    await expectCode(setStoreArchived(db, ctx, s.id, false), "forbidden-state");
    await setMerchantArchived(db, ctx, m.id, false);
    expect((await t.db.select().from(stores).where(eq(stores.id, s.id)))[0]!.archivedAt).toBeNull();
  });

  it("moving a store carries its transactions to the new merchant; a name clash is refused", async () => {
    const ctx = ctxOf(newOwner());
    const cat = await createCategory(db, ctx, { kind: "expense", name: "Groceries" });
    const rami = await createMerchant(db, ctx, { name: "Rami Levy" });
    const osher = await createMerchant(db, ctx, { name: "Osher Ad" });
    const store = await createStore(db, ctx, { merchantId: rami.id, name: "Talpiot", address: ADDR });
    const tx = await createTransaction(db, ctx, expense(cat.id, 4_200, { merchantId: rami.id, storeId: store.id }));
    const impact = await previewStoreChange(db, ctx, store.id);
    expect(impact).toEqual({ transactions: 1, transactionsTotal: 4_200 });
    await createStore(db, ctx, { merchantId: osher.id, name: "Talpiot", address: "Other 1" });
    await expectCode(moveStore(db, ctx, store.id, osher.id, impact), "conflict");
    const victory = await createMerchant(db, ctx, { name: "Victory" });
    await moveStore(db, ctx, store.id, victory.id, impact);
    const after = await getTransaction(db, ctx, tx.transaction.id);
    expect(after.transaction.merchantId).toBe(victory.id);
    expect(after.transaction.storeId).toBe(store.id);
  });

  it("merging merchants moves stores (renaming a clash), transactions and aliases; the old name stays an alias", async () => {
    const ctx = ctxOf(newOwner());
    const cat = await createCategory(db, ctx, { kind: "expense", name: "Groceries" });
    const a = await createMerchant(db, ctx, { name: "Rami Levi" });
    const b = await createMerchant(db, ctx, { name: "Rami Levy" });
    const store = await createStore(db, ctx, { merchantId: a.id, name: "Talpiot", address: ADDR });
    await createStore(db, ctx, { merchantId: b.id, name: "Talpiot", address: "Other 2" });
    await createTransaction(db, ctx, expense(cat.id, 1_000, { merchantId: a.id, storeId: store.id }));
    await createTransaction(db, ctx, expense(cat.id, 2_000, { merchantId: a.id }));
    await createTransaction(db, ctx, expense(cat.id, 500, { merchantId: b.id }));
    const preview = await previewMerchantMerge(db, ctx, a.id, b.id);
    expect(preview).toEqual(expect.objectContaining({ transactions: 2, transactionsTotal: 3_000, stores: 1 }));
    await mergeMerchants(db, ctx, a.id, b.id, preview);
    const rows = await t.db.select().from(transactions).where(eq(transactions.ownerId, ctx.ownerId));
    expect(rows.every((r) => r.merchantId === b.id)).toBe(true);
    expect(rows.reduce((s, r) => s + r.amount, 0)).toBe(3_500);
    expect((await t.db.select().from(stores).where(eq(stores.id, store.id)))[0]!.name).toBe("Talpiot (Rami Levi)");
    expect((await findMerchantByName(db, ctx, "Rami Levi"))?.id).toBe(b.id);
    await expectCode(mergeMerchants(db, ctx, b.id, a.id, preview), "forbidden-state");
  });

  it("stores merge within one merchant only", async () => {
    const ctx = ctxOf(newOwner());
    const cat = await createCategory(db, ctx, { kind: "expense", name: "Groceries" });
    const m1 = await createMerchant(db, ctx, { name: "M1" });
    const m2 = await createMerchant(db, ctx, { name: "M2" });
    const s1 = await createStore(db, ctx, { merchantId: m1.id, name: "Old", address: ADDR });
    const s2 = await createStore(db, ctx, { merchantId: m1.id, name: "New", address: ADDR });
    const s3 = await createStore(db, ctx, { merchantId: m2.id, name: "Other", address: ADDR });
    const v = await createTransaction(db, ctx, expense(cat.id, 700, { merchantId: m1.id, storeId: s1.id }));
    const impact = await previewStoreChange(db, ctx, s1.id);
    await expectCode(mergeStores(db, ctx, s1.id, s3.id, impact), "forbidden-state");
    await mergeStores(db, ctx, s1.id, s2.id, impact);
    expect((await getTransaction(db, ctx, v.transaction.id)).transaction.storeId).toBe(s2.id);
    await expectCode(mergeStores(db, ctx, s2.id, s2.id, impact), "invalid");
  });

  it("duplicate suggestions (names, same address) and remembered dismissals", async () => {
    const ctx = ctxOf(newOwner());
    const a = await createMerchant(db, ctx, { name: "Rami Levy" });
    const b = await createMerchant(db, ctx, { name: "Rami Levy Online" });
    await createStore(db, ctx, { merchantId: a.id, name: "Talpiot", address: ADDR });
    await createStore(db, ctx, { merchantId: a.id, name: "Talpiyot", address: "ha uman 18 jerusalem" });
    const found = await listDuplicateSuggestions(db, ctx);
    expect(found.map((d) => [d.entity, d.reason])).toEqual([
      ["merchant", "names"],
      ["store", "address"],
    ]);
    await dismissDuplicate(db, ctx, "merchant", b.id, a.id);
    expect((await listDuplicateSuggestions(db, ctx)).map((d) => d.entity)).toEqual(["store"]);
    await expectCode(dismissDuplicate(db, ctxOf(newOwner()), "merchant", a.id, b.id), "not-found");
  });

  it("lists transaction counts per merchant and store", async () => {
    const ctx = ctxOf(newOwner());
    const cat = await createCategory(db, ctx, { kind: "expense", name: "G" });
    const m = await createMerchant(db, ctx, { name: "Victory" });
    const s = await createStore(db, ctx, { merchantId: m.id, name: "Malha", address: ADDR });
    await createTransaction(db, ctx, expense(cat.id, 100, { merchantId: m.id, storeId: s.id }));
    await createTransaction(db, ctx, expense(cat.id, 100, { merchantId: m.id }));
    const [row] = await listMerchantsWithStores(db, ctx);
    expect(row!.transactions).toBe(2);
    expect(row!.stores[0]!.transactions).toBe(1);
  });

  it("cross-tenant: cannot create a store under another owner's merchant", async () => {
    const m = await createMerchant(db, ctxOf(newOwner()), { name: "X" });
    await expectCode(createStore(db, ctxOf(newOwner()), { merchantId: m.id, name: "Y", address: ADDR }), "not-found");
  });
});

describe("accounts, cards and payment methods", () => {
  it("account details: institution, last four digits only, liquidity (savings excluded by default)", async () => {
    const ctx = ctxOf(newOwner());
    const bank = await createAccount(db, ctx, { name: "Leumi courant", type: "bank", institution: "Bank Leumi", numberLast4: "6612" });
    expect(bank.liquid).toBe(true);
    const savings = await createAccount(db, ctx, { name: "Leumi épargne", type: "savings" });
    expect(savings.liquid).toBe(false);
    await expectCode(createAccount(db, ctx, { name: "X", type: "bank", numberLast4: "12345678" }), "invalid");
  });

  it("card debit configuration is versioned by effective month (day 1–31, clamped when the month is shorter)", async () => {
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
    expect(await cardConfigAt(db, ctx, card.id, "2026-07")).toBeNull();
    expect((await cardConfigAt(db, ctx, card.id, "2026-12"))!.debitDay).toBe(2);
    expect((await cardConfigAt(db, ctx, card.id, "2027-01"))!.debitDay).toBe(10);
    const retro = await changeCardConfig(db, ctx, card.id, { debitType: "immediate" }, { mode: "custom", month: "2026-10" }, today);
    expect(retro.affectedPastMonths).toEqual(["2026-10", "2026-11"]);
    const end = await changeCardConfig(db, ctx, card.id, { debitType: "deferred", debitDay: 31 }, { mode: "next" }, today);
    expect(end.config.debitDay).toBe(31);
    await expectCode(changeCardConfig(db, ctx, card.id, { debitType: "deferred", debitDay: 32 }, { mode: "next" }, today), "invalid");
    await expectCode(changeCardConfig(db, ctx, card.id, { debitType: "deferred", debitDay: 0 }, { mode: "next" }, today), "invalid");
  });

  it("cards need their four last digits", async () => {
    const ctx = ctxOf(newOwner());
    const bank = await createAccount(db, ctx, { name: "B", type: "bank" });
    // @ts-expect-error last4 is required
    await expectCode(createCard(db, ctx, { accountId: bank.id, name: "V", config: { debitType: "immediate" } }, today), "invalid");
    await expectCode(createCard(db, ctx, { accountId: bank.id, name: "V", last4: "123", config: { debitType: "immediate" } }, today), "invalid");
    await expectCode(createCard(db, ctx, { accountId: bank.id, name: "V", last4: "1234", config: { debitType: "deferred" } }, today), "invalid");
  });

  it("a card with transactions keeps its account; an account with active cards cannot be archived", async () => {
    const ctx = ctxOf(newOwner());
    const cat = await createCategory(db, ctx, { kind: "expense", name: "C" });
    const bank = await createAccount(db, ctx, { name: "B1", type: "joint" });
    const bank2 = await createAccount(db, ctx, { name: "B2", type: "bank" });
    const { card } = await createCard(db, ctx, { accountId: bank.id, name: "V", last4: "1111", config: { debitType: "immediate" } }, today);
    await createTransaction(db, ctx, expense(cat.id, 100, { cardId: card.id }));
    await expectCode(updateCard(db, ctx, card.id, { accountId: bank2.id }), "forbidden-state");
    await expectCode(setAccountArchived(db, ctx, bank.id, true), "forbidden-state");
    await setCardArchived(db, ctx, card.id, true);
    await setAccountArchived(db, ctx, bank.id, true);
    await expectCode(setCardArchived(db, ctx, card.id, false), "forbidden-state");
    const foreign = await createAccount(db, ctxOf(newOwner()), { name: "F", type: "bank" });
    await expectCode(createCard(db, ctx, { accountId: foreign.id, name: "V2", last4: "2222", config: { debitType: "immediate" } }, today), "not-found");
  });

  it("a joint account is a classification only: no shared ownership, no access from another user", async () => {
    const alice = ctxOf(newOwner());
    const bob = ctxOf(newOwner());
    const joint = await createAccount(db, alice, { name: "Compte joint", type: "joint" });
    expect(joint.ownerId).toBe(alice.ownerId);
    expect((await listAccountsWithCards(db, bob)).map((x) => x.account.id)).not.toContain(joint.id);
    await expectCode(createCard(db, bob, { accountId: joint.id, name: "Visa", last4: "1111", config: { debitType: "immediate" } }, today), "not-found");
    await expectCode(createPaymentMethod(db, bob, { name: "Bit", accountId: joint.id }), "not-found");
    await expectCode(updateAccount(db, bob, joint.id, { name: "Mine" }), "not-found");
    await expectCode(setAccountArchived(db, bob, joint.id, true), "not-found");
    await expectCode(createTransaction(db, bob, { kind: "income", date: "2026-11-10", amount: 100, accountId: joint.id, allocations: [] } as never), "invalid-reference");
  });

  it("archiving the default card puts the default payment back to cash", async () => {
    const ctx = ctxOf(newOwner());
    const bank = await createAccount(db, ctx, { name: "B", type: "bank" });
    const { card } = await createCard(db, ctx, { accountId: bank.id, name: "Visa", last4: "4821", config: { debitType: "immediate" } }, today);
    await updatePreferences(db, ctx, { transactionDefaults: { payment: `card:${card.id}`, accountId: bank.id } });
    await setCardArchived(db, ctx, card.id, true);
    expect((await getPreferences(db, ctx)).transactionDefaults.payment).toBe("cash");
  });

  it("other payment methods: linked to an account, no full number, archivable", async () => {
    const ctx = ctxOf(newOwner());
    const bank = await createAccount(db, ctx, { name: "B", type: "bank" });
    const bit = await createPaymentMethod(db, ctx, { name: "Bit", accountId: bank.id });
    await expectCode(createPaymentMethod(db, ctx, { name: "bit", accountId: bank.id }), "conflict");
    await expectCode(createPaymentMethod(db, ctx, { name: "Card 1234567", accountId: bank.id }), "invalid");
    await setPaymentMethodArchived(db, ctx, bit.id, true);
    expect((await listPaymentMethods(db, ctx))[0]!.archivedAt).not.toBeNull();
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
  it("defaults follow the design (GEN_DEF), partial updates merge, validation holds", async () => {
    const ctx = ctxOf(newOwner());
    expect(await getPreferences(db, ctx)).toEqual(DEFAULT_PREFERENCES);
    expect(DEFAULT_PREFERENCES.display).toEqual({ density: "comfortable", decimals: "auto" });
    expect(DEFAULT_PREFERENCES.privacy).toEqual({ eyeLevel: "standard", active: "visible", start: "last" });
    expect(DEFAULT_PREFERENCES.freshness).toEqual({ balanceAttentionDays: 7, balanceUnreliableDays: 30, priceRecentDays: 30, priceVerifyDays: 90 });
    await updatePreferences(db, ctx, { sections: { collapsed: { "set:g-lang": true } } });
    const p = await updatePreferences(db, ctx, { privacy: { eyeLevel: "strict" }, sections: { collapsed: { "set:g-look": true } } });
    expect(p.privacy).toEqual({ eyeLevel: "strict", active: "visible", start: "last" });
    expect(p.sections.collapsed).toEqual({ "set:g-lang": true, "set:g-look": true });
    await expectCode(updatePreferences(db, ctx, { freshness: { balanceAttentionDays: 40 } }), "invalid");
    await expectCode(updatePreferences(db, ctx, { freshness: { priceVerifyDays: 400 } }), "invalid");
    // @ts-expect-error unknown key
    await expectCode(updatePreferences(db, ctx, { color: "red" }), "invalid");
    const reset = await replacePreferenceSections(db, ctx, { sections: DEFAULT_PREFERENCES.sections });
    expect(reset.sections.collapsed).toEqual({});
    expect(reset.privacy.eyeLevel).toBe("strict");
    expect((await getPreferences(db, ctxOf(newOwner()))).privacy.active).toBe("visible");
  });

  it("a version-1 document is upgraded, not lost", async () => {
    const ctx = ctxOf(newOwner());
    await t.db.insert(userPreferences).values({
      ownerId: ctx.ownerId,
      version: 1,
      prefs: { locale: "he", privacy: { level: "strict", hideAtLaunch: true }, display: { density: "compact", showDecimals: true } },
    });
    const p = await getPreferences(db, ctx);
    expect(p.locale).toBe("he");
    expect(p.display.density).toBe("compact");
    expect(p.privacy).toEqual({ eyeLevel: "strict", active: "strict", start: "hidden" });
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

describe("QA11-03 successive merges of merchants and stores", () => {
  it("a merchant or store that received merges can itself be merged: the earlier ones re-point to the final target", async () => {
    const ctx: Ctx = { ownerId: newOwner("sm"), origin: "user" };
    const [a, b, c] = await Promise.all(["Succ A", "Succ B", "Succ C"].map((name) => createMerchant(db, ctx, { name })));
    await mergeMerchants(db, ctx, a!.id, b!.id, await previewMerchantMerge(db, ctx, a!.id, b!.id));
    await mergeMerchants(db, ctx, b!.id, c!.id, await previewMerchantMerge(db, ctx, b!.id, c!.id));
    const ms = await t.db.select().from(merchants).where(eq(merchants.ownerId, ctx.ownerId));
    expect(Object.fromEntries(ms.map((m) => [m.name, m.mergedIntoId]))).toEqual({ "Succ A": c!.id, "Succ B": c!.id, "Succ C": null });

    const m = await createMerchant(db, ctx, { name: "Succ Store Co" });
    const [s1, s2, s3] = await Promise.all(["S1", "S2", "S3"].map((name) => createStore(db, ctx, { merchantId: m.id, name, address: ADDR })));
    await mergeStores(db, ctx, s1!.id, s2!.id, await previewStoreChange(db, ctx, s1!.id));
    await mergeStores(db, ctx, s2!.id, s3!.id, await previewStoreChange(db, ctx, s2!.id));
    const ss = await t.db.select().from(stores).where(and(eq(stores.ownerId, ctx.ownerId), eq(stores.merchantId, m.id)));
    expect(Object.fromEntries(ss.map((s) => [s.name, s.mergedIntoId]))).toEqual({ S1: s3!.id, S2: s3!.id, S3: null });
  });
});
