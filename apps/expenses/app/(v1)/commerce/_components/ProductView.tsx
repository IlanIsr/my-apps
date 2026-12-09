"use client";

/**
 * A product (design `COM_PAGES.product`, spec §18.4): its price metrics, the
 * latest price per store and per merchant, the monthly evolution and every
 * observation with its source receipt. Personal and external observations
 * weigh the same; provenance is shown and filterable.
 */

import { Archive, ListPlus, Package, Pencil } from "lucide-react";
import Link from "next/link";
import { useState } from "react";

import { formatDay, formatMonth, plural } from "@/domain/format";
import type { PriceMetrics } from "@/domain/prices";
import type { Aisle } from "@/domain/products";

import { useCommerceTexts } from "../../_ui/commerce-texts";
import { Button, Segmented } from "../../_ui/controls";
import { Badge, EmptyState } from "../../_ui/feedback";
import { Amount, type FigureTexts, usePrivacy } from "../../_ui/privacy";
import { useToast } from "../../_ui/Toast";
import type { CommonTexts } from "../../settings/_components/common";
import { Kpi, PageHead } from "../../statistics/finances/_components/head";
import { addToShoppingAction, setProductArchivedAction } from "../actions";
import { type EditableProduct, ProductEditor } from "./ProductEditor";
import { FreshBadge } from "./ProductsView";
import { useAppRouter } from "../../_ui/navigation";

export interface ObservationRow {
  receiptId: string;
  date: string;
  store: string;
  kind: "personal" | "third_party" | "external";
  quantityMilli: number;
  listedPrice: number;
  regularPrice: number | null;
  effectivePrice: number;
  /** What the line cost (CM-11: personal purchases). */
  paid: number;
  promo: string | null;
}

export function ProductView({
  product,
  archived,
  group,
  category,
  metrics,
  normalized,
  observations,
  storeName,
  byMerchant,
  categories,
  fig,
  c,
  today,
}: {
  product: EditableProduct;
  archived: boolean;
  group: string | null;
  category: string | null;
  metrics: PriceMetrics;
  /** Price per L / kg of each metric (same keys), when the product has a content. */
  normalized: Record<string, number | null>;
  observations: ObservationRow[];
  storeName: Record<string, string>;
  byMerchant: { merchant: string; unitPrice: number; date: string }[];
  categories: { id: string; label: string }[];
  fig: FigureTexts;
  c: CommonTexts;
  today: string;
}) {
  const t = useCommerceTexts();
  const p = t.product;
  const router = useAppRouter();
  const toast = useToast();
  const { locale } = usePrivacy();
  const [editing, setEditing] = useState(false);
  const [prov, setProv] = useState<"all" | "personal" | "third_party" | "external">("all");
  const day = (d: string) => formatDay(d, locale, { today });
  const per = metrics.per;
  const unitLabel = product.unit === "kg" ? p.perShort.kg : p.perShort.unit;
  const price = (v: number | null, key?: string) =>
    v === null ? (
      <span className="ex-amt ex-amt--unknown">{fig.unknown}</span>
    ) : (
      <>
        <Amount value={v} t={fig} /> <span className="ex-subtle">{unitLabel}</span>
        {key && normalized[key] != null && per !== "unit" && product.unit === "unit" ? (
          <div className="ex-subtle" style={{ fontSize: 12 }}>
            <Amount value={normalized[key]!} t={fig} /> {p.perShort[per]}
          </div>
        ) : null}
      </>
    );
  const shown = observations.filter((o) => prov === "all" || o.kind === prov);
  // CM-11 / CM-30: my own purchases of the product over the last twelve months (personal receipts only)
  const since = `${String(Number(today.slice(0, 4)) - 1)}${today.slice(4)}`;
  const mine = observations.filter((o) => o.kind === "personal" && o.date > since);
  const mineQty = mine.reduce((s, o) => s + o.quantityMilli, 0);
  const minePaid = mine.reduce((s, o) => s + o.paid, 0);
  const max = Math.max(1, ...metrics.evolution.map((e) => e.unitPrice));
  return (
    <div className="ov-page cm-page">
      <PageHead
        back={{ href: "/commerce/products", label: t.crumbs.products }}
        crumbs={[t.crumbs.commerce, t.crumbs.products]}
        title={product.name}
        icon={Package}
        badges={
          <>
            {archived ? <Badge tone="neutral">{t.products.archived}</Badge> : null}
            {group ? <Badge tone="info">{p.inGroup(group)}</Badge> : null}
          </>
        }
        sub={[product.aisle ? t.products.aisles[product.aisle as Aisle] : null, category ? `${p.defaultCategory} : ${category}` : null, product.barcodes.length ? product.barcodes.join(" · ") : null].filter(Boolean).join(" · ")}
        actions={
          <>
            <Button
              size="sm"
              variant="primary"
              icon={<ListPlus className="ex-ic ex-ic--sm" aria-hidden />}
              onClick={async () => {
                const r = await addToShoppingAction({ productId: product.id, quantityMilli: 1000 });
                if (r.ok) toast(p.added);
              }}
            >
              {p.addToList}
            </Button>
            <Button size="sm" variant="secondary" icon={<Pencil className="ex-ic ex-ic--sm" aria-hidden />} onClick={() => setEditing(true)}>
              {p.edit}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              icon={<Archive className="ex-ic ex-ic--sm" aria-hidden />}
              onClick={async () => {
                const r = await setProductArchivedAction(product.id, !archived);
                if (r.ok) router.refresh();
              }}
            >
              {archived ? p.restore : p.archive}
            </Button>
          </>
        }
      />
      {metrics.count === 0 ? (
        <div className="ex-card">
          <EmptyState icon={<Package className="ex-ic ex-ic--lg" aria-hidden />} title={p.noObservation} />
        </div>
      ) : (
        <>
          <section className="ex-card" data-testid="product-mine" style={{ marginBottom: 12 }}>
            <div className="ex-card__body ex-row" style={{ gap: 14, flexWrap: "wrap", alignItems: "center" }}>
              <b>{p.mine.title}</b>
              {mine.length ? (
                <>
                  <span>{plural(p.mine.purchases, { n: mine.length }, locale)}</span>
                  <span>
                    {p.mine.quantity} : {product.unit === "kg" ? `${(mineQty / 1000).toLocaleString(locale)} kg` : (mineQty / 1000).toLocaleString(locale)}
                  </span>
                  <span>
                    {p.mine.spent} : <Amount value={minePaid} t={fig} />
                  </span>
                  <Button variant="ghost" size="sm" onClick={() => setProv("personal")}>
                    {p.mine.show}
                  </Button>
                </>
              ) : (
                <span className="ex-subtle">{p.mine.none}</span>
              )}
            </div>
          </section>
          <div className="cm-kpis">
            <Kpi label={p.kpis.latestPaid} value={price(metrics.latestPaid?.unitPrice ?? null, "latestPaid")} meta={metrics.latestPaid ? `${storeName[metrics.latestPaid.storeId] ?? "—"} · ${day(metrics.latestPaid.date)}` : undefined} />
            <Kpi label={p.kpis.lastRegular} value={price(metrics.lastRegular?.unitPrice ?? null, "lastRegular")} meta={metrics.lastRegular ? day(metrics.lastRegular.date) : undefined} />
            <Kpi label={p.kpis.bestRecent} value={price(metrics.bestRecent?.unitPrice ?? null, "bestRecent")} meta={metrics.bestRecent ? storeName[metrics.bestRecent.storeId] : undefined} />
            <Kpi label={p.kpis.historicalMin} value={price(metrics.historicalMin?.unitPrice ?? null, "historicalMin")} meta={metrics.historicalMin ? day(metrics.historicalMin.date) : undefined} />
            <Kpi label={p.kpis.average} value={price(metrics.weightedAverage, "weightedAverage")} meta={`${p.kpis.observations} : ${metrics.count}`} />
          </div>
          <div className="cm-grid">
            <section className="ex-card">
              <div className="ex-card__head">
                <span className="ex-card__title">{p.byStore}</span>
              </div>
              <div className="ex-card__body" style={{ padding: 0 }}>
                {metrics.byStore.map((s) => (
                  <div className="ov-li" key={s.storeId} style={{ cursor: "default", margin: 0, width: "100%", padding: "8px 16px" }}>
                    <span className="ov-li__main">
                      <span className="ov-li__t">{storeName[s.storeId] ?? "—"}</span>
                      <span className="ex-subtle" style={{ fontSize: 12 }}>
                        {day(s.date)} {s.promo ? `· ${t.detail.promo}` : ""}
                      </span>
                    </span>
                    <FreshBadge f={s.freshness} />
                    <Amount value={s.unitPrice} t={fig} />
                  </div>
                ))}
              </div>
            </section>
            <section className="ex-card">
              <div className="ex-card__head">
                <span className="ex-card__title">{p.byMerchant}</span>
              </div>
              <div className="ex-card__body" style={{ padding: 0 }}>
                {byMerchant.map((m) => (
                  <div className="ov-li" key={m.merchant} style={{ cursor: "default", margin: 0, width: "100%", padding: "8px 16px" }}>
                    <span className="ov-li__main">
                      <span className="ov-li__t">{m.merchant}</span>
                      <span className="ex-subtle" style={{ fontSize: 12 }}>
                        {day(m.date)}
                      </span>
                    </span>
                    <Amount value={m.unitPrice} t={fig} />
                  </div>
                ))}
              </div>
            </section>
            <section className="ex-card cm-span2">
              <div className="ex-card__head">
                <span className="ex-card__title">{p.evolution}</span>
              </div>
              <div className="ex-card__body">
                <table className="ex-table">
                  <tbody>
                    {metrics.evolution.map((e) => (
                      <tr key={e.month}>
                        <td style={{ width: 160 }}>{formatMonth(e.month, locale)}</td>
                        <td>
                          <div className="ex-progress" aria-hidden style={{ maxWidth: 360 }}>
                            <div className="ex-progress__bar" style={{ width: `${Math.round((e.unitPrice / max) * 100)}%` }} />
                          </div>
                        </td>
                        <td className="num">
                          <Amount value={e.unitPrice} t={fig} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
            <section className="ex-card cm-span2">
              <div className="ex-card__head">
                <span className="ex-card__title">{p.observations}</span>
                <span className="cm-sect__tools">
                  <Segmented
                    aria-label={p.observations}
                    value={prov}
                    onChange={setProv}
                    options={(["all", "personal", "third_party", "external"] as const).map((k) => ({ value: k, label: p.provenance[k] }))}
                  />
                </span>
              </div>
              <div className="ex-card__body" style={{ padding: 0, overflowX: "auto" }}>
                <table className="ex-table cm-table">
                  <thead>
                    <tr>
                      <th>{p.cols.date}</th>
                      <th>{p.cols.store}</th>
                      <th>{p.cols.source}</th>
                      <th className="num">{p.cols.quantity}</th>
                      <th className="num">{p.cols.listed}</th>
                      <th className="num">{p.cols.regular}</th>
                      <th className="num">{p.cols.effective}</th>
                      <th>{p.cols.promo}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {shown.map((o, i) => (
                      <tr key={`${o.receiptId}-${i}`} data-testid="observation-row">
                        <td>{day(o.date)}</td>
                        <td>{o.store}</td>
                        <td>
                          <Link href={`/commerce/receipts/${o.receiptId}`}>{t.receipts.kindsShort[o.kind]}</Link>
                        </td>
                        <td className="num">{(o.quantityMilli / 1000).toLocaleString(locale)}</td>
                        <td className="num">
                          <Amount value={o.listedPrice} t={fig} />
                        </td>
                        <td className="num">{o.regularPrice !== null ? <Amount value={o.regularPrice} t={fig} /> : <span className="ex-amt ex-amt--unknown">{fig.unknown}</span>}</td>
                        <td className="num">
                          <Amount value={o.effectivePrice} t={fig} />
                        </td>
                        <td>{o.promo ? <span className="cm-promo">{o.promo}</span> : "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          </div>
        </>
      )}
      <p className="ex-subtle cm-foot">{p.historicalNote}</p>
      {editing ? <ProductEditor product={product} categories={categories} c={c} onClose={() => setEditing(false)} /> : null}
    </div>
  );
}
