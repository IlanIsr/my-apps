"use client";

/** A merchant's page (design `COM_PAGES.merchant`): consolidated personal spending, by store, recent purchases and receipts. */

import { Receipt, Store } from "lucide-react";
import Link from "next/link";

import { formatDay } from "@/domain/format";

import { useCommerceTexts } from "../../_ui/commerce-texts";
import { Badge } from "../../_ui/feedback";
import { Amount, type FigureTexts, usePrivacy } from "../../_ui/privacy";
import { Kpi, PageHead } from "../../statistics/finances/_components/head";
import { KindBadge, type MerchantSummary } from "./StoresView";

export function MerchantView({
  merchant: m,
  recent,
  receipts,
  fig,
  today,
}: {
  merchant: MerchantSummary;
  recent: { id: string; date: string; amount: number; storeId: string | null; receiptId: string | null }[];
  receipts: { id: string; date: string | null; kind: "personal" | "third_party" | "external"; status: "draft" | "final"; storeId: string | null }[];
  fig: FigureTexts;
  today: string;
}) {
  const t = useCommerceTexts();
  const s = t.stores;
  const { locale } = usePrivacy();
  const day = (d: string | null) => (d ? formatDay(d, locale, { today }) : "—");
  const storeName = (id: string | null) => (id ? (m.stores.find((x) => x.id === id)?.name ?? "—") : s.merchant.unknownBranch);
  return (
    <div className="ov-page cm-page">
      <PageHead
        back={{ href: "/commerce/stores", label: t.crumbs.stores }}
        crumbs={[t.crumbs.commerce, t.crumbs.stores]}
        title={m.name}
        icon={Store}
        sub={m.aliases.length ? m.aliases.join(" · ") : undefined}
        actions={
          <>
            <Link className="ex-btn ex-btn--secondary ex-btn--sm" href={`/transactions?merchant=${m.id}`}>
              {s.merchant.toRegister}
            </Link>
            <Link className="ex-btn ex-btn--ghost ex-btn--sm" href="/settings/merchants">
              {s.merchant.manage}
            </Link>
          </>
        }
      />
      <div className="cm-kpis">
        <Kpi label={s.merchant.kpis.spending} value={<Amount value={m.total} t={fig} whole />} meta={s.purchases(m.count)} />
        <Kpi label={s.merchant.kpis.avg} value={m.average !== null ? <Amount value={m.average} t={fig} /> : "—"} />
        <Kpi label={s.merchant.kpis.frequency} value={m.frequency !== null ? s.every(m.frequency) : "—"} meta={`${s.lastPurchase} : ${day(m.last)}`} />
        <Kpi label={s.merchant.kpis.receipts} value={m.receipts} />
      </div>
      <div className="cm-grid">
        <section className="ex-card cm-sect">
          <div className="ex-card__head">
            <span className="ex-card__title">{s.merchant.stores}</span>
          </div>
          <div className="ex-card__body" style={{ padding: 0 }}>
            {m.stores.map((st) => (
              <div className="ov-li" key={st.id} id={`store-${st.id}`} style={{ cursor: "default", margin: 0, width: "100%", padding: "10px 16px" }}>
                <span className="ov-li__main">
                  <span className="ov-li__t">{st.name}</span>
                  <span className="ex-subtle" style={{ fontSize: 12 }}>
                    {st.kind === "online" ? s.online : (st.address ?? s.physical)} · {s.purchases(st.count)}
                  </span>
                </span>
                {st.count ? <Amount value={st.total} t={fig} /> : <span className="ex-subtle">{s.noPurchase}</span>}
              </div>
            ))}
            {m.unknownBranch.count ? (
              <div className="ov-li" style={{ cursor: "default", margin: 0, width: "100%", padding: "10px 16px" }}>
                <span className="ov-li__main">
                  <span className="ov-li__t">
                    <i>{s.merchant.unknownBranch}</i>
                  </span>
                  <span className="ex-subtle" style={{ fontSize: 12 }}>
                    {s.merchant.unknownBranchText}
                  </span>
                </span>
                <Amount value={m.unknownBranch.total} t={fig} />
              </div>
            ) : null}
          </div>
        </section>
        <section className="ex-card cm-sect">
          <div className="ex-card__head">
            <span className="ex-card__title">{s.merchant.receipts}</span>
          </div>
          <div className="ex-card__body" style={{ padding: 0 }}>
            {receipts.length === 0 ? (
              <p className="ex-subtle" style={{ padding: 16 }}>
                {s.merchant.noReceipts}
              </p>
            ) : (
              receipts.map((r) => (
                <Link key={r.id} href={`/commerce/receipts/${r.id}`} className="ov-li" style={{ margin: 0, width: "100%", padding: "10px 16px", color: "inherit", textDecoration: "none" }}>
                  <Receipt className="ex-ic ex-ic--sm" aria-hidden />
                  <span className="ov-li__main">
                    <span className="ov-li__t">{storeName(r.storeId)}</span>
                    <span className="ex-subtle" style={{ fontSize: 12 }}>
                      {day(r.date)}
                    </span>
                  </span>
                  {r.status === "draft" ? <Badge tone="warning">{t.receipts.status.draft}</Badge> : null}
                  <KindBadge kind={r.kind} />
                </Link>
              ))
            )}
          </div>
        </section>
        <section className="ex-card cm-sect cm-span2">
          <div className="ex-card__head">
            <span className="ex-card__title">{s.merchant.purchases}</span>
          </div>
          <div className="ex-card__body" style={{ padding: 0 }}>
            {recent.map((x) => (
              <div className="ov-li" key={x.id} style={{ cursor: "default", margin: 0, width: "100%", padding: "8px 16px" }}>
                <span className="ov-li__date">{day(x.date)}</span>
                <span className="ov-li__main">
                  <span className="ov-li__t">{storeName(x.storeId)}</span>
                </span>
                {x.receiptId ? (
                  <Link href={`/commerce/receipts/${x.receiptId}`} aria-label={t.crumbs.receipts}>
                    <Receipt className="ex-ic ex-ic--sm" aria-hidden />
                  </Link>
                ) : null}
                <Amount value={x.amount} t={fig} />
              </div>
            ))}
          </div>
        </section>
      </div>
      <p className="ex-subtle cm-foot">{s.periodNote}</p>
    </div>
  );
}
