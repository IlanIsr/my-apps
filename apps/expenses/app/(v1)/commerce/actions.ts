"use server";

/**
 * Commerce server actions (Phase 6): thin wrappers over the services; the
 * owner always comes from the session. Receipt saving returns structured
 * outcomes (rejected lines, possible duplicate) the editor words itself.
 */

import { and, eq } from "drizzle-orm";

import { dismissedDuplicates, stores } from "@/db/fin";
import { cashRound } from "@/domain/money";
import { lineTotal } from "@/domain/receipts";
import { nameKey } from "@/domain/references";
import { runAction } from "@/lib/v1/action";
import { ReaderError, readReceiptPhoto } from "@/lib/receipt-reader";
import * as v from "@/lib/validate";
import { ServiceError } from "@/server/core";
import * as listViews from "@/server/list-views";
import { EntryRejected } from "@/server/entry";
import { updatePreferences } from "@/server/preferences";
import * as products from "@/server/products";
import * as receipts from "@/server/receipts";
import * as shopping from "@/server/shopping";

export type SaveOutcome =
  | { kind: "saved"; receipt: receipts.SavedReceipt }
  | { kind: "rejected"; errors: string[] }
  | { kind: "entry"; fields: string[] }
  | { kind: "duplicate"; candidates: Awaited<ReturnType<typeof receipts.matchingTransactions>> };

export async function saveReceiptAction(input: receipts.ReceiptInput, target: { id: string; expectedRevision: number } | null) {
  return runAction<SaveOutcome>(
    async ({ db, ctx, today }) => {
      try {
        return { kind: "saved", receipt: await receipts.saveReceipt(db, ctx, input, today, target ?? undefined) };
      } catch (e) {
        if (e instanceof receipts.ReceiptRejected) return { kind: "rejected", errors: e.errors };
        if (e instanceof EntryRejected) return { kind: "entry", fields: e.fields };
        if (e instanceof ServiceError && e.code === "conflict" && e.detail === "possible-duplicate") {
          // the same check the service made, to show the candidates (the editor sends the totals)
          const parsed = receipts.receiptInput.parse(input);
          const [s] = parsed.storeId ? await db.select({ merchantId: stores.merchantId }).from(stores).where(and(eq(stores.ownerId, ctx.ownerId), eq(stores.id, parsed.storeId))) : [];
          return { kind: "duplicate", candidates: await receipts.matchingTransactions(db, ctx, { amount: amountOf(parsed), date: parsed.date!, merchantId: s?.merchantId ?? null, funding: parsed.kind === "third_party" ? "third_party" : "personal" }) };
        }
        throw e;
      }
    },
    { revalidate: "/commerce" },
  );
}

/** What the receipt's transaction would amount to (cash rounded for a personal cash receipt). */
function amountOf(r: ReturnType<typeof receipts.receiptInput.parse>) {
  const total = r.lines.reduce((s, l) => s + lineTotal(l), 0) - r.globalDiscount;
  return r.kind === "personal" && r.payment === "cash" ? cashRound(total) : total;
}

export type PhotoOutcome =
  | { kind: "read"; storeName: string | null; storeId: string | null; date: string | null; declaredTotal: number | null; lines: { barcode: string | null; label: string; unit: "unit" | "kg"; quantityMilli: number; unitPrice: number; discount: number; deposit: number; productId: string | null; matchedBy: "barcode" | "label" | "name" | null; candidates: string[] }[] }
  | { kind: "error"; code: "photo-unreadable" | "photo-ai-off" | "photo-busy" };

/** Reads a receipt photo (nothing saved): lines to review, products and store matched when possible. */
export async function readReceiptPhotoAction(photo: string) {
  return runAction<PhotoOutcome>(
    async ({ db, ctx }) => {
      let draft;
      try {
        draft = await readReceiptPhoto(ctx.ownerId, v.photo(photo));
      } catch (e) {
        if (e instanceof ReaderError) return { kind: "error", code: e.code };
        if (e instanceof v.InvalidInputError) return { kind: "error", code: "photo-unreadable" };
        throw e;
      }
      const all = await db.select({ id: stores.id, name: stores.name, merchantId: stores.merchantId, nameKey: stores.nameKey }).from(stores).where(eq(stores.ownerId, ctx.ownerId));
      const key = draft.storeName ? nameKey(draft.storeName) : "";
      const store = key ? all.find((s) => key.includes(s.nameKey) || s.nameKey.includes(key)) : undefined;
      const matches = await products.matchProducts(db, ctx, store?.merchantId ?? null, draft.lines);
      return {
        kind: "read",
        storeName: draft.storeName,
        storeId: store?.id ?? null,
        date: draft.date,
        declaredTotal: draft.declaredTotal,
        lines: draft.lines.map((l, i) => {
          const m = matches[i];
          return { ...l, productId: m?.productId ?? null, matchedBy: m?.productId ? m.by : null, candidates: m && m.productId === null ? m.candidates : [] };
        }),
      };
    },
    { readOnly: true },
  );
}

/** Product suggestions for printed lines (barcode, then label learnt at the merchant, then name). */
export async function matchLinesAction(storeId: string | null, lines: { barcode: string | null; label: string }[]) {
  return runAction(
    async ({ db, ctx }) => {
      const [s] = storeId ? await db.select({ merchantId: stores.merchantId }).from(stores).where(and(eq(stores.ownerId, ctx.ownerId), eq(stores.id, storeId))) : [];
      return products.matchProducts(db, ctx, s?.merchantId ?? null, lines.slice(0, 300));
    },
    { readOnly: true },
  );
}

export async function conversionImpactAction(id: string, to: "personal" | "third_party" | "external") {
  return runAction(({ db, ctx }) => receipts.conversionImpact(db, ctx, id, to), { readOnly: true });
}

export async function convertReceiptAction(id: string, revision: number, to: "personal" | "third_party" | "external", decision: receipts.ConversionDecision) {
  return runAction(({ db, ctx, today }) => receipts.convertReceipt(db, ctx, id, revision, to, decision, today), { revalidate: "/commerce" });
}

export async function deleteReceiptAction(id: string, revision: number, decision: "detach" | "delete" | null) {
  return runAction(({ db, ctx }) => receipts.deleteReceipt(db, ctx, id, revision, decision), { revalidate: "/commerce" });
}

// ── products ──

export async function createProductAction(input: products.ProductInput) {
  return runAction(async ({ db, ctx }) => ({ id: (await products.createProduct(db, ctx, input)).id }), { revalidate: "/commerce" });
}

export async function updateProductAction(id: string, revision: number, input: products.ProductInput) {
  return runAction(async ({ db, ctx }) => ({ id: (await products.updateProduct(db, ctx, id, revision, input)).id }), { revalidate: "/commerce" });
}

export async function setProductArchivedAction(id: string, archived: boolean) {
  return runAction(({ db, ctx }) => products.setProductArchived(db, ctx, id, archived), { revalidate: "/commerce" });
}

export async function mergePreviewAction(keepId: string, dropId: string) {
  return runAction(({ db, ctx }) => products.mergePreview(db, ctx, keepId, dropId), { readOnly: true });
}

export async function mergeProductsAction(keepId: string, dropId: string, revisions: { keep: number; drop: number }) {
  return runAction(({ db, ctx }) => products.mergeProducts(db, ctx, keepId, dropId, revisions), { revalidate: "/commerce" });
}

export async function dismissProductPairAction(a: string, b: string) {
  return runAction(({ db, ctx }) => products.dismissProductPair(db, ctx, a, b), { revalidate: "/commerce" });
}

/** Re-enables every dismissed product pair (they can be suggested again). */
export async function resetDismissedProductsAction() {
  return runAction(
    async ({ db, ctx }) => {
      await db.delete(dismissedDuplicates).where(and(eq(dismissedDuplicates.ownerId, ctx.ownerId), eq(dismissedDuplicates.entity, "product")));
    },
    { revalidate: "/commerce" },
  );
}

export async function saveGroupAction(id: string | null, input: { name: string; per: "unit" | "kg" | "l"; productIds: string[] }) {
  return runAction(({ db, ctx }) => products.saveGroup(db, ctx, id, input), { revalidate: "/commerce" });
}

export async function removeGroupAction(id: string) {
  return runAction(({ db, ctx }) => products.removeGroup(db, ctx, id), { revalidate: "/commerce" });
}

// ── shopping ──

export async function addToShoppingAction(input: { productId?: string | null; groupId?: string | null; quantityMilli?: number }) {
  return runAction(({ db, ctx }) => shopping.addToShopping(db, ctx, input), { revalidate: "/commerce" });
}

export async function updateShoppingItemAction(id: string, patch: { quantityMilli?: number; checked?: boolean }) {
  return runAction(({ db, ctx }) => shopping.updateShoppingItem(db, ctx, id, patch), { revalidate: "/commerce" });
}

export async function removeShoppingItemsAction(ids: string[] | "checked") {
  return runAction(({ db, ctx }) => shopping.removeShoppingItems(db, ctx, ids), { revalidate: "/commerce" });
}

export async function setLabelDisabledAction(key: { merchantId: string; labelKey: string; productId: string }, disabled: boolean) {
  return runAction(({ db, ctx }) => products.setLabelDisabled(db, ctx, key, disabled), { revalidate: "/settings/shopping" });
}

export async function deleteLabelAction(key: { merchantId: string; labelKey: string; productId: string }) {
  return runAction(({ db, ctx }) => products.deleteLabel(db, ctx, key), { revalidate: "/settings/shopping" });
}

export async function saveShoppingSettingsAction(patch: {
  shopping?: Partial<{ mode: "single" | "balanced" | "lowest"; maxStores: number; favorites: string[]; excluded: string[]; minSaving: number; maxAgeDays: number; ref: "regular" | "latest" | "avg"; usePromos: boolean }>;
  freshness?: Partial<{ priceRecentDays: number; priceVerifyDays: number }>;
  learning?: Partial<{ productLabels: boolean; importRules: boolean }>;
}) {
  return runAction(
    async ({ db, ctx }) => {
      await updatePreferences(db, ctx, patch);
    },
    { revalidate: "/" },
  );
}

// ── saved views of the Commerce lists (Phase 11: SET-15, P7-04) ──

export async function createListViewAction(scope: "products" | "receipts", name: string, config: unknown) {
  return runAction(({ db, ctx }) => listViews.createListView(db, ctx, scope, name, config), { revalidate: scope === "products" ? "/commerce/products" : "/commerce/stores" });
}
export async function renameListViewAction(id: string, name: string) {
  return runAction(({ db, ctx }) => listViews.renameListView(db, ctx, id, name), { revalidate: "/settings/views" });
}
export async function duplicateListViewAction(id: string, copyLabel: string) {
  return runAction(({ db, ctx }) => listViews.duplicateListView(db, ctx, id, copyLabel), { revalidate: "/settings/views" });
}
export async function deleteListViewAction(id: string) {
  return runAction(({ db, ctx }) => listViews.deleteListView(db, ctx, id), { revalidate: "/settings/views" });
}

