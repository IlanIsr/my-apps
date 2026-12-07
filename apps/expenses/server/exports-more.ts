/**
 * Remaining exports (Phase 11, SET-20): a saved analysis, the product
 * catalogue and every price observation — CSV, formula-safe text, exact
 * amounts (agorot and shekels), read-only. Like every export, an explicit
 * user action (the route requires `confirm=1`) and audited by the route.
 */
import "server-only";

import { and, asc, eq, isNull } from "drizzle-orm";

import { categories, merchants, productBarcodes, products, stores } from "@/db/fin";
import { safeText, shekels, toCsv } from "@/domain/exports";
import type { Locale } from "@/domain/format";
import type { IsoDate } from "@/domain/dates";
import { resolveRange } from "@/domain/views";
import { v1Dictionary } from "@/i18n/v1";

import { listAnalyses } from "./analyses";
import { type Ctx, type Executor, ServiceError } from "./core";
import { observations } from "./prices";
import { groupLabels, runAnalysis } from "./stats";

const catName = (c: { name: string | null; defaultKey: string | null }, names: Record<string, string>) => c.name ?? (c.defaultKey ? (names[c.defaultKey] ?? c.defaultKey) : "");

/** Names of the analysis group keys that are records (categories, merchants, stores, accounts, cards, methods); other keys stay as keys. */
async function recordLabels(db: Executor, ctx: Ctx, locale: Locale): Promise<Record<string, string>> {
  const names = v1Dictionary(locale).categories.names as Record<string, string>;
  const l = await groupLabels(db, ctx);
  const out: Record<string, string> = {};
  const byId = new Map(l.categories.map((c) => [c.id, c]));
  for (const c of l.categories) {
    const p = c.parentId ? byId.get(c.parentId) : undefined;
    out[`cat:${c.id}`] = p ? `${catName(p, names)} › ${catName(c, names)}` : catName(c, names);
  }
  for (const m of l.merchants) out[`merchant:${m.id}`] = m.name;
  for (const s of l.stores) out[`store:${s.id}`] = `${l.merchants.find((m) => m.id === s.merchantId)?.name ?? ""} · ${s.name}`;
  for (const a of l.accounts) out[`account:${a.id}`] = a.name;
  for (const c of l.cards) out[`card:${c.id}`] = out[`pay:card:${c.id}`] = c.last4 ? `${c.name} ••${c.last4}` : c.name;
  for (const m of l.methods) out[`pay:pm:${m.id}`] = m.name;
  return out;
}

/** A saved analysis as it shows today (its relative range resolved), one row per group. */
export async function analysisExport(db: Executor, ctx: Ctx, id: string, today: IsoDate, locale: Locale) {
  const a = (await listAnalyses(db, ctx)).find((x) => x.id === id);
  if (!a) throw new ServiceError("not-found", "analysis");
  const r = resolveRange(a.config.range, today, { from: a.config.from, to: a.config.to });
  const from = r.from ?? today;
  const to = r.to ?? today;
  const result = await runAnalysis(db, ctx, { from, to, perspective: a.config.perspective, dimension: a.config.dimension, measure: a.config.measure, filters: a.config.filters });
  const labels = await recordLabels(db, ctx, locale);
  const header = ["analysis", "from", "to", "perspective", "dimension", "measure", "group_key", "group", "sum_ils", "sum_agorot", "transactions", "value"];
  const rows = result.groups.map((g) => [safeText(a.name), from, to, a.config.perspective, result.dimension, a.config.measure, g.key, safeText(labels[g.key] ?? ""), shekels(g.sum), g.sum, g.count, g.value]);
  return { name: a.name, from, to, rows: rows.length, csv: toCsv(header, rows) };
}

/** The product catalogue (active and archived), barcodes, unit, size, aisle, default category. */
export async function productsExport(db: Executor, ctx: Ctx, locale: Locale) {
  const names = v1Dictionary(locale).categories.names as Record<string, string>;
  const [ps, codes, cats] = await Promise.all([
    db.select().from(products).where(and(eq(products.ownerId, ctx.ownerId), isNull(products.mergedIntoId))).orderBy(asc(products.nameKey)),
    db.select().from(productBarcodes).where(eq(productBarcodes.ownerId, ctx.ownerId)),
    db.select({ id: categories.id, name: categories.name, defaultKey: categories.defaultKey }).from(categories).where(eq(categories.ownerId, ctx.ownerId)),
  ]);
  const cat = new Map(cats.map((c) => [c.id, catName(c, names)]));
  const header = ["product_id", "name", "barcodes", "unit", "content", "content_unit", "aisle", "default_category", "archived"];
  const rows = ps.map((p) => [p.id, safeText(p.name), codes.filter((c) => c.productId === p.id).map((c) => c.barcode).sort().join(" "), p.unit, p.contentMilli === null ? null : p.contentMilli / 1000, p.contentUnit, safeText(p.aisle), safeText(p.defaultCategoryId ? (cat.get(p.defaultCategoryId) ?? "") : ""), p.archivedAt ? "yes" : "no"]);
  return { rows: rows.length, csv: toCsv(header, rows) };
}

/** Every price observation (final receipts, personal and external, provenance kept). */
export async function pricesExport(db: Executor, ctx: Ctx) {
  const [obs, ps, ss, ms] = await Promise.all([
    observations(db, ctx),
    db.select({ id: products.id, name: products.name }).from(products).where(eq(products.ownerId, ctx.ownerId)),
    db.select({ id: stores.id, name: stores.name, merchantId: stores.merchantId }).from(stores).where(eq(stores.ownerId, ctx.ownerId)),
    db.select({ id: merchants.id, name: merchants.name }).from(merchants).where(eq(merchants.ownerId, ctx.ownerId)),
  ]);
  const product = new Map(ps.map((p) => [p.id, p.name]));
  const store = new Map(ss.map((s) => [s.id, s]));
  const merchant = new Map(ms.map((m) => [m.id, m.name]));
  const header = ["date", "product", "merchant", "store", "receipt_kind", "receipt_id", "unit", "quantity", "listed_price_ils", "regular_price_ils", "effective_price_ils", "paid_ils", "paid_agorot", "promotion"];
  const rows = obs.map((o) => {
    const s = store.get(o.storeId);
    return [o.date, safeText(product.get(o.productId) ?? ""), safeText(s ? (merchant.get(s.merchantId) ?? "") : ""), safeText(s?.name ?? ""), o.kind, o.receiptId, o.unit, o.quantityMilli / 1000, shekels(o.listedPrice), o.regularPrice === null ? null : shekels(o.regularPrice), shekels(o.effectivePrice), shekels(o.paid), o.paid, safeText(o.promo?.note ?? "")];
  });
  return { rows: rows.length, csv: toCsv(header, rows) };
}
