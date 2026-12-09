import { notFound } from "next/navigation";

import { normalizedPrice } from "@/domain/prices";
import { v1Dictionary } from "@/i18n/v1";
import { v1Session } from "@/lib/v1/session";
import { ServiceError } from "@/server/core";
import { productPrices } from "@/server/prices";
import { listGroups } from "@/server/products";

import { UUID, expenseCategories } from "../../_components/load";
import { ProductView } from "../../_components/ProductView";
import { merchantStoreLabel } from "@/domain/format";

export default async function ProductPage({ params }: { params: Promise<{ id: string }> }) {
  const [s, { id }] = await Promise.all([v1Session(), params]);
  if (!UUID.test(id)) notFound();
  const t = v1Dictionary(s.locale);
  const [d, groups, cats] = await Promise.all([
    productPrices(s.db, s.ctx, id, s.today).catch((e: unknown) => {
      if (e instanceof ServiceError && e.code === "not-found") notFound();
      throw e;
    }),
    listGroups(s.db, s.ctx),
    expenseCategories(s),
  ]);
  const p = d.product;
  const m = d.metrics;
  const norm = (v: number | null | undefined) => (v == null ? null : normalizedPrice(p, v).price);
  const storeName = Object.fromEntries([...d.stores.values()].map((x) => [x.id, merchantStoreLabel(x.merchant, x.name) ?? x.name]));
  return (
    <ProductView
      product={{ id: p.id, revision: p.revision, name: p.name, unit: p.unit, aisle: p.aisle as never, defaultCategoryId: p.defaultCategoryId, contentMilli: p.contentMilli, contentUnit: p.contentUnit, barcodes: p.barcodes }}
      archived={!!p.archivedAt}
      group={groups.find((g) => g.id === p.groupId)?.name ?? null}
      category={cats.find((c) => c.id === p.defaultCategoryId)?.label ?? null}
      metrics={m}
      normalized={{
        latestPaid: norm(m.latestPaid?.unitPrice),
        lastRegular: norm(m.lastRegular?.unitPrice),
        bestRecent: norm(m.bestRecent?.unitPrice),
        historicalMin: norm(m.historicalMin?.unitPrice),
        weightedAverage: norm(m.weightedAverage),
      }}
      observations={d.observations.map((o) => ({
        receiptId: o.receiptId,
        date: o.date,
        store: storeName[o.storeId] ?? "—",
        kind: o.kind,
        quantityMilli: o.quantityMilli,
        listedPrice: o.listedPrice,
        regularPrice: o.regularPrice,
        effectivePrice: o.effectivePrice,
        paid: o.paid,
        promo: o.promo?.note ?? null,
      }))}
      storeName={storeName}
      byMerchant={d.byMerchant.map((x) => ({ merchant: x.merchant, unitPrice: x.unitPrice, date: x.date }))}
      categories={cats.map((c) => ({ id: c.id, label: c.label }))}
      fig={t.common.figures}
      c={t.common}
      today={s.today}
    />
  );
}
