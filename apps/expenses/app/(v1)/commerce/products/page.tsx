import { and, eq, sql } from "drizzle-orm";

import { dismissedDuplicates } from "@/db/fin";
import { freshness, normalizedPrice } from "@/domain/prices";
import { v1Dictionary } from "@/i18n/v1";
import { v1Session } from "@/lib/v1/session";
import { storeChoices } from "@/server/commerce";
import { observations, priceThresholds } from "@/server/prices";
import { listListViews } from "@/server/list-views";
import { listGroups, listProducts, productDuplicateSuggestions } from "@/server/products";

import { expenseCategories } from "../_components/load";
import { ProductsView } from "../_components/ProductsView";
import { merchantStoreLabel } from "@/domain/format";

/** Commerce › Produits: catalogue (`?view=groups|duplicates` for the other views). */
export default async function ProductsPage({ searchParams }: { searchParams: Promise<{ view?: string; saved?: string }> }) {
  const [s, sp] = await Promise.all([v1Session(), searchParams]);
  const t = v1Dictionary(s.locale);
  const [prods, groups, dupes, obs, thresholds, stores, cats, [dismissed], views] = await Promise.all([
    listProducts(s.db, s.ctx),
    listGroups(s.db, s.ctx),
    productDuplicateSuggestions(s.db, s.ctx),
    observations(s.db, s.ctx),
    priceThresholds(s.db, s.ctx),
    storeChoices(s.db, s.ctx),
    expenseCategories(s),
    s.db.select({ n: sql<number>`count(*)::int` }).from(dismissedDuplicates).where(and(eq(dismissedDuplicates.ownerId, s.ctx.ownerId), eq(dismissedDuplicates.entity, "product"))),
    listListViews(s.db, s.ctx, "products"),
  ]);
  const storeName = new Map(stores.map((x) => [x.id, merchantStoreLabel(x.merchant, x.name) ?? x.name]));
  const catLabel = new Map(cats.map((x) => [x.id, x.label]));
  const view = sp.view === "groups" ? "groups" : sp.view === "duplicates" ? "duplicates" : "catalog";
  return (
    <ProductsView
      view={view}
      today={s.today}
      fig={t.common.figures}
      c={t.common}
      categories={cats.map((x) => ({ id: x.id, label: x.label }))}
      dismissedCount={dismissed?.n ?? 0}
      savedViews={views.map((v) => ({ id: v.id, name: v.name, config: v.config as { q: string; aisle: string } }))}
      opened={(views.find((v) => v.id === sp.saved)?.config as { q: string; aisle: string } | undefined) ?? null}
      duplicates={dupes.map((d) => ({ keepId: d.keepId, dropId: d.dropId, reason: d.reason }))}
      groups={groups.map((g) => ({ id: g.id, name: g.name, per: g.per, productIds: prods.filter((p) => p.groupId === g.id).map((p) => p.id) }))}
      products={prods.map((p) => {
        // observations come newest first: the first one of the product is its latest price
        const mine = obs.filter((o) => o.productId === p.id && o.unit === p.unit);
        const last = mine[0];
        return {
          id: p.id,
          revision: p.revision,
          name: p.name,
          unit: p.unit,
          aisle: p.aisle as never,
          barcodes: p.barcodes,
          contentMilli: p.contentMilli,
          contentUnit: p.contentUnit,
          defaultCategoryId: p.defaultCategoryId,
          category: p.defaultCategoryId ? (catLabel.get(p.defaultCategoryId) ?? null) : null,
          groupId: p.groupId,
          latest: last ? { price: last.effectivePrice, date: last.date, store: storeName.get(last.storeId) ?? "—" } : null,
          normalized: last ? normalizedPrice(p, last.effectivePrice) : null,
          freshness: freshness(last?.date ?? null, s.today, thresholds),
          count: mine.length,
        };
      })}
    />
  );
}
