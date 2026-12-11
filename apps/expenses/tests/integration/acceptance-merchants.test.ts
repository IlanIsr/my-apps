/**
 * Phase 12.7 — REAL-045: two merchants confirmed to be the same are consolidated by the existing merge, and
 * everything that named the merged one follows — operations, stores with their receipts and price observations,
 * aliases, and also what will act later: import rules and recurring rules. The merged
 * merchant stays as an archived pointer with its audit entry. Never automatic. Invented data.
 */
import { and, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";

import { auditLog, importRules, merchants, priceObservationsView, receipts, recurringRuleVersions, transactions } from "@/db/fin";
import { emptyDraft, type EntryDraft } from "@/domain/entry";
import { createAccount } from "@/server/accounts";
import { activeCategories, ensureDefaultCategories } from "@/server/categories";
import type { Ctx, FinDb } from "@/server/core";
import { createEntry } from "@/server/entry";
import { createMerchant, createStore, findMerchantByName, mergeMerchants, previewMerchantMerge } from "@/server/merchants";
import { createProduct } from "@/server/products";
import { saveReceipt } from "@/server/receipts";
import { createRule } from "@/server/recurring";

import { createTestDb, newOwner } from "../support/pglite";

let db: FinDb;
beforeAll(async () => {
  db = (await createTestDb()).db as unknown as FinDb;
});

const today = "2031-06-20";

describe("REAL-045 — consolidating two merchants that are the same", () => {
  it("everything that named the merged merchant follows it; totals, receipts and price observations are conserved", async () => {
    const ctx: Ctx = { ownerId: newOwner(), origin: "user" };
    await ensureDefaultCategories(db, ctx);
    const groceries = (await activeCategories(db, ctx)).find((c) => c.defaultKey === "groceries")!.id;
    const bank = await createAccount(db, ctx, { name: "Compte", type: "bank" }, today);
    const old = await createMerchant(db, ctx, { name: "MARCHE DU QUAI 0042", kind: "supermarket" });
    const kept = await createMerchant(db, ctx, { name: "Marché du Quai", kind: "supermarket" });
    const store = await createStore(db, ctx, { merchantId: old.id, name: "Centre", address: "1 rue des Essais" });
    const milk = await createProduct(db, ctx, { name: "Lait 1 L", contentMilli: 1000, contentUnit: "l", barcodes: [], defaultCategoryId: groceries });
    // a final receipt at the old merchant's store: one price observation (a receipt names its merchant through its store)
    await saveReceipt(db, ctx, { kind: "personal", storeId: store.id, date: "2031-05-10", defaultCategoryId: groceries, payment: "cash", lines: [{ productId: milk.id, label: "Lait", quantityMilli: 2000, unitPrice: 600 }], finalize: true }, today);
    await createEntry(db, ctx, { draft: { ...emptyDraft("expense", "2031-05-15", "cash"), amount: "42", categoryId: groceries, merchantId: old.id } as EntryDraft, merchantName: null }, today);
    // what will act later: a learned import rule and a recurring rule, both naming the old merchant
    await db.insert(importRules).values({ ownerId: ctx.ownerId, pattern: "marche du quai", sourceKind: "card", kind: "purchase", merchantId: old.id, categoryId: groceries });
    await createRule(db, ctx, {
      name: "Panier hebdomadaire",
      endDate: null,
      version: { kind: "expense", amount: 9_000, amountKnown: true, frequency: "m1", day: 5, anchor: "2031-06-05", categoryId: groceries, merchantId: old.id, payment: { kind: "account", accountId: bank.id, cardId: null, methodId: null }, commitmentId: null },
    });
    const before = await db.select({ id: transactions.id, amount: transactions.amount }).from(transactions).where(eq(transactions.ownerId, ctx.ownerId));

    const preview = await previewMerchantMerge(db, ctx, old.id, kept.id);
    await mergeMerchants(db, ctx, old.id, kept.id, preview);

    const of = (m: string | null) => (m === kept.id ? "kept" : m === old.id ? "old" : m);
    // operations: all of them, same total
    const after = await db.select({ merchantId: transactions.merchantId, amount: transactions.amount }).from(transactions).where(eq(transactions.ownerId, ctx.ownerId));
    expect(after.map((t) => of(t.merchantId))).toEqual(before.map(() => "kept"));
    expect(after.reduce((s, t) => s + t.amount, 0)).toBe(before.reduce((s, t) => s + t.amount, 0));
    // the receipt follows its store
    const rs = await db.select({ merchantId: receipts.merchantId, storeId: receipts.storeId }).from(receipts).where(eq(receipts.ownerId, ctx.ownerId));
    expect(rs.map((r) => [of(r.merchantId), r.storeId])).toEqual([["kept", store.id]]);
    // price observations: still there, now under the kept merchant
    const obs = await db.select({ merchantId: priceObservationsView.merchantId, price: priceObservationsView.listedPrice }).from(priceObservationsView).where(eq(priceObservationsView.ownerId, ctx.ownerId));
    expect(obs.map((o) => [of(o.merchantId), o.price])).toEqual([["kept", 600]]);
    // what acts later names the kept merchant
    expect((await db.select({ merchantId: importRules.merchantId }).from(importRules).where(eq(importRules.ownerId, ctx.ownerId))).map((r) => of(r.merchantId))).toEqual(["kept"]);
    expect((await db.select({ merchantId: recurringRuleVersions.merchantId }).from(recurringRuleVersions).where(eq(recurringRuleVersions.ownerId, ctx.ownerId))).map((r) => of(r.merchantId))).toEqual(["kept"]);
    // provenance: the old name still finds the merchant, the merged one is an archived pointer, the merge is audited
    expect((await findMerchantByName(db, ctx, "MARCHE DU QUAI 0042"))?.id).toBe(kept.id);
    const [merged] = await db.select().from(merchants).where(and(eq(merchants.ownerId, ctx.ownerId), eq(merchants.id, old.id)));
    expect(merged).toMatchObject({ mergedIntoId: kept.id });
    expect(merged!.archivedAt).not.toBeNull();
    expect(await db.select({ id: auditLog.id }).from(auditLog).where(and(eq(auditLog.ownerId, ctx.ownerId), eq(auditLog.entity, "merchant"), eq(auditLog.action, "merge")))).toHaveLength(1);
  });
});
