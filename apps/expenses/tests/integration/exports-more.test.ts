/**
 * Phase 11 — remaining exports (SET-20): a saved analysis, the product
 * catalogue and the price observations, as CSV (exact amounts, formula-safe
 * text), owner-scoped.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { emptyDraft, type EntryDraft } from "@/domain/entry";
import { v1Dictionary } from "@/i18n/v1";
import { createAccount, createCard } from "@/server/accounts";
import { createAnalysis } from "@/server/analyses";
import { activeCategories, ensureDefaultCategories } from "@/server/categories";
import type { Ctx, FinDb } from "@/server/core";
import { createEntry } from "@/server/entry";
import { analysisExport, pricesExport, productsExport } from "@/server/exports-more";
import { createMerchant, createStore } from "@/server/merchants";
import { createProduct } from "@/server/products";
import { saveReceipt } from "@/server/receipts";

import { createTestDb, newOwner } from "../support/pglite";

let db: FinDb;
beforeAll(async () => {
  db = (await createTestDb()).db as unknown as FinDb;
});
const today = "2026-11-18";

describe("exports: analysis, products, prices", () => {
  it("each as CSV with exact amounts, names escaped against formulas, another owner gets nothing", async () => {
    const ctx: Ctx = { ownerId: newOwner("x"), origin: "user" };
    await ensureDefaultCategories(db, ctx);
    const cats = await activeCategories(db, ctx);
    const g = cats.find((c) => c.defaultKey === "groceries")!.id;
    const bank = await createAccount(db, ctx, { name: "Leumi", type: "bank" });
    const { card } = await createCard(db, ctx, { accountId: bank.id, name: "Visa", last4: "4821", config: { debitType: "immediate", debitDay: null }, effectiveFrom: { mode: "custom", month: "2026-01" } }, today);
    const m = await createMerchant(db, ctx, { name: "=HYPERLINK(evil)", kind: "supermarket" });
    const st = await createStore(db, ctx, { merchantId: m.id, name: "Talpiot", address: "Hauman 10" });
    const milk = await createProduct(db, ctx, { name: "Lait 1 L", contentMilli: 1000, contentUnit: "l", barcodes: ["7290000000011"], defaultCategoryId: g });
    await saveReceipt(db, ctx, { kind: "personal", storeId: st.id, date: "2026-11-10", defaultCategoryId: g, payment: `card:${card.id}`, lines: [{ productId: milk.id, label: "חלב", quantityMilli: 2000, unitPrice: 600 }], finalize: true }, today);
    await createEntry(db, ctx, { draft: { ...emptyDraft("expense", today, "cash"), amount: "12.34", date: "2026-11-05", categoryId: g } as EntryDraft, merchantName: null }, today);
    const a = await createAnalysis(db, ctx, { name: "Par catégorie", config: { dimension: "category", measure: "sum", range: "fixed", from: "2026-11-01", to: "2026-11-30" } });

    const an = await analysisExport(db, ctx, a.id, today, "fr");
    expect(an.rows).toBeGreaterThan(0);
    expect(an.csv).toContain("group_key");
    expect(an.csv).toMatch(/cat:[0-9a-f-]+/);
    expect(an.csv).toContain(v1Dictionary("fr").categories.names.groceries);

    const pr = await productsExport(db, ctx, "fr");
    expect(pr.rows).toBe(1);
    expect(pr.csv).toContain("7290000000011");
    expect(pr.csv).toContain("Lait 1 L");

    const px = await pricesExport(db, ctx);
    expect(px.rows).toBe(1);
    expect(px.csv).toContain("1200");
    // a name starting with « = » never runs as a formula
    expect(px.csv).not.toMatch(/(^|,)=HYPERLINK/m);
    expect(px.csv).toContain("'=HYPERLINK(evil)");

    const other: Ctx = { ownerId: newOwner("y"), origin: "user" };
    expect((await pricesExport(db, other)).rows).toBe(0);
    await expect(analysisExport(db, other, a.id, today, "fr")).rejects.toMatchObject({ code: "not-found" });
  });
});
