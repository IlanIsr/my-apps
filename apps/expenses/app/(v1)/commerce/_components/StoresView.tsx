"use client";

/**
 * Commerce › Magasins (design `stores:merchants` / `stores:receipts`): the
 * merchants with their stores and personal spending, or the receipts list.
 */

import { SavedViews } from "../../_ui/SavedViews";
import { ChevronRight, Globe, Receipt, ScanSearch, Search, Store } from "lucide-react";
import Link from "next/link";

import { SegmentedLinks } from "@repo/ui/segmented";
import { useMemo, useState } from "react";

import { formatDay, merchantStoreLabel } from "@/domain/format";
import type { ReceiptKind } from "@/domain/receipts";

import { useCommerceTexts } from "../../_ui/commerce-texts";
import { Segmented, Select } from "../../_ui/controls";
import { Badge, EmptyState } from "../../_ui/feedback";
import { Amount, type FigureTexts, usePrivacy } from "../../_ui/privacy";

export interface Figures {
  total: number;
  count: number;
  average: number | null;
  frequency: number | null;
  last: string | null;
}

export interface MerchantSummary extends Figures {
  id: string;
  name: string;
  /** Merchant type (CM-03 filter). */
  kind: string;
  online: boolean;
  aliases: string[];
  stores: ({ id: string; name: string; kind: string; address: string | null } & Figures)[];
  unknownBranch: Figures;
  receipts: number;
}

export interface ReceiptRow {
  id: string;
  kind: ReceiptKind;
  status: "draft" | "final";
  date: string | null;
  store: string | null;
  merchant: string | null;
  total: number;
  lineCount: number;
  transactionId: string | null;
}

export function KindBadge({ kind }: { kind: ReceiptKind }) {
  const t = useCommerceTexts().receipts;
  return <Badge tone={kind === "personal" ? "brand" : kind === "external" ? "outline" : "info"}>{t.kindsShort[kind]}</Badge>;
}

type ReceiptViewConfig = { v: 1; kind: "all" | ReceiptKind; status: "all" | "draft" | "final" };

export function StoresView({ view, merchants, receipts, fig, today, receiptViews = [], opened = null }: { view: "merchants" | "receipts"; merchants: MerchantSummary[]; receipts: ReceiptRow[]; fig: FigureTexts; today: string; receiptViews?: { id: string; name: string; config: ReceiptViewConfig }[]; opened?: ReceiptViewConfig | null }) {
  const t = useCommerceTexts();
  return (
    <div className="ov-page cm-page">
      <div className="ov-controls" style={{ marginBottom: 12 }}>
        {/* UI-015: sub-pages drawn like the shared segmented control (check mark, accent border), with link semantics */}
        <SegmentedLinks
          aria-label={t.tabs.stores}
          linkComponent={Link}
          links={[
            { href: "/commerce/stores", label: t.stores.views.merchants, current: view === "merchants" },
            { href: "/commerce/stores?view=receipts", label: t.stores.views.receipts(receipts.length), current: view === "receipts" },
          ]}
        />
        <span style={{ flex: 1 }} />
        <Link href="/commerce/receipts/new" className="ex-btn ex-btn--primary ex-btn--sm">
          <Receipt className="ex-ic ex-ic--sm" aria-hidden />
          {t.stores.addReceipt}
        </Link>
      </div>
      {view === "merchants" ? <MerchantList merchants={merchants} fig={fig} today={today} /> : <ReceiptList receipts={receipts} fig={fig} today={today} views={receiptViews} opened={opened} />}
    </div>
  );
}

function MerchantList({ merchants, fig, today }: { merchants: MerchantSummary[]; fig: FigureTexts; today: string }) {
  const all = useCommerceTexts();
  const t = all.stores;
  const { locale } = usePrivacy();
  const [q, setQ] = useState("");
  // CM-03: type, physical / online, sort
  const [kind, setKind] = useState("all");
  const [place, setPlace] = useState<"all" | "physical" | "online">("all");
  const [sort, setSort] = useState<"spending" | "name" | "last" | "frequency">("spending");
  const kinds = useMemo(() => [...new Set(merchants.map((m) => m.kind))].sort(), [merchants]);
  const shown = useMemo(() => {
    const k = q.trim().toLowerCase();
    const by = {
      spending: (a: MerchantSummary, b: MerchantSummary) => b.total - a.total,
      name: () => 0,
      last: (a: MerchantSummary, b: MerchantSummary) => (b.last ?? "").localeCompare(a.last ?? ""),
      // (most frequent first: the smallest interval; unknown last)
      frequency: (a: MerchantSummary, b: MerchantSummary) => (a.frequency ?? Infinity) - (b.frequency ?? Infinity),
    }[sort];
    return merchants
      .filter((m) => !k || [m.name, ...m.aliases, ...m.stores.map((s) => s.name)].join(" ").toLowerCase().includes(k))
      .filter((m) => kind === "all" || m.kind === kind)
      .filter((m) => place === "all" || (place === "online") === m.online)
      .sort((a, b) => by(a, b) || a.name.localeCompare(b.name, locale));
  }, [merchants, q, kind, place, sort, locale]);
  const day = (d: string | null) => (d ? formatDay(d, locale, { today }) : "—");
  if (!merchants.length)
    return (
      <div className="ex-card">
        <EmptyState icon={<Store className="ex-ic ex-ic--lg" aria-hidden />} title={t.empty}>
          {t.emptyText}
        </EmptyState>
      </div>
    );
  // UI-044: the metrics are one group — columns of the row on a desktop, a two-column grid under the name on a phone
  const metrics = (f: Figures) => (
    <span className="cm-mrow__metrics">
      <span className="cm-m">
        <span className="cm-m__v">{f.count ? <Amount value={f.total} t={fig} /> : <span className="ex-subtle">—</span>}</span>
        <span className="cm-m__l">{t.purchases(f.count)}</span>
      </span>
      <span className="cm-m">
        <span className="cm-m__v">{f.average !== null ? <Amount value={f.average} t={fig} /> : "—"}</span>
        <span className="cm-m__l">{t.avgBasket}</span>
      </span>
      <span className="cm-m">
        <span className="cm-m__v">{f.frequency !== null ? t.every(f.frequency) : "—"}</span>
        <span className="cm-m__l">{t.frequency}</span>
      </span>
      <span className="cm-m">
        <span className="cm-m__v">{day(f.last)}</span>
        <span className="cm-m__l">{t.lastPurchase}</span>
      </span>
    </span>
  );
  return (
    <>
      {/* UI-044: the responsive toolbar — wraps on a phone (search, then the filters two by two), nothing clipped */}
      <div className="cm-toolbar ex-toolbar">
        <label className="ex-search cm-search">
          <Search className="ex-ic ex-ic--sm" aria-hidden />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t.search} aria-label={t.search} />
        </label>
        <Select aria-label={t.filters.kind} size="sm" value={kind} onChange={setKind} options={[{ key: "all", label: t.filters.allKinds }, ...kinds.map((x) => ({ key: x, label: t.filters.kinds[x] ?? x }))]} />
        <Segmented aria-label={t.filters.place} size="sm" value={place} onChange={setPlace} options={(["all", "physical", "online"] as const).map((v) => ({ value: v, label: t.filters.places[v] }))} />
        <Select aria-label={t.filters.sort} size="sm" value={sort} onChange={(v) => setSort(v as typeof sort)} options={(["spending", "name", "last", "frequency"] as const).map((v) => ({ key: v, label: t.filters.sorts[v] }))} />
        <span className="ex-subtle" style={{ fontSize: 13 }} role="status" data-testid="merchants-count">
          {t.summary(shown.length, shown.reduce((s, m) => s + m.stores.length, 0))}
          {shown.length !== merchants.length ? ` · ${all.shownOf(shown.length, merchants.length)}` : ""}
        </span>
      </div>
      {shown.length === 0 ? (
        <div className="ex-card">
          <EmptyState icon={<Search className="ex-ic ex-ic--lg" aria-hidden />} title={t.noMatch} />
        </div>
      ) : (
        <div className="ex-card cm-mlist">
          {shown.map((m) => (
            <div className="cm-mgroup" key={m.id}>
              <Link href={`/commerce/stores/${m.id}`} className="cm-mrow" style={{ color: "inherit", textDecoration: "none" }}>
                <span className="cm-avatar cm-avatar--sm">{m.online ? <Globe className="ex-ic ex-ic--sm" aria-hidden /> : m.name.slice(0, 1).toUpperCase()}</span>
                <span className="cm-mrow__name">
                  <span>
                    <b>{m.name}</b>
                    <span className="ex-subtle">
                      {t.storesCount(m.stores.length)} · {t.receiptsCount(m.receipts)}
                      {m.aliases.length ? ` · ${m.aliases.slice(0, 2).join(", ")}` : ""}
                    </span>
                  </span>
                </span>
                {metrics(m)}
                <span className="cm-mrow__pad" />
                <ChevronRight className="ex-ic ex-ic--sm ex-ic--flip cm-mrow__chev" aria-hidden />
              </Link>
              {m.stores.length > 1
                ? m.stores.map((s) => (
                    <Link key={s.id} href={`/commerce/stores/${m.id}#store-${s.id}`} className="cm-mrow cm-mrow--store" style={{ color: "inherit", textDecoration: "none" }}>
                      <span className="cm-mrow__name">
                        <span>
                          <b>{s.name}</b>
                          <span className="ex-subtle">{s.kind === "online" ? t.online : (s.address ?? t.physical)}</span>
                        </span>
                      </span>
                      {metrics(s)}
                      <span className="cm-mrow__pad" />
                      <ChevronRight className="ex-ic ex-ic--sm ex-ic--flip cm-mrow__chev" aria-hidden />
                    </Link>
                  ))
                : null}
            </div>
          ))}
        </div>
      )}
      <p className="ex-subtle cm-foot">{t.periodNote}</p>
    </>
  );
}

export function ReceiptLine({ r, fig, today }: { r: ReceiptRow; fig: FigureTexts; today: string }) {
  const t = useCommerceTexts().receipts;
  const { locale } = usePrivacy();
  return (
    <Link href={`/commerce/receipts/${r.id}`} className="ex-txn cm-tx" style={{ color: "inherit", textDecoration: "none" }} data-testid="receipt-row">
      <span className="ex-txn__icon">{r.kind === "external" ? <ScanSearch className="ex-ic" aria-hidden /> : <Receipt className="ex-ic" aria-hidden />}</span>
      <span className="ex-txn__main">
        <span className="ex-txn__title" dir="auto">{r.store ? (merchantStoreLabel(r.merchant, r.store) ?? r.store) : t.unknownStore}</span>
        <span className="ex-txn__sub">
          {r.date ? formatDay(r.date, locale, { today }) : "—"}
          <span className="ex-dot-sep" />
          {t.items(r.lineCount)}
          {r.kind !== "external" && r.status === "final" && !r.transactionId ? (
            <>
              <span className="ex-dot-sep" />
              {t.noTransaction}
            </>
          ) : null}
        </span>
      </span>
      <span className="ex-txn__end">
        <Amount value={r.total} t={fig} direction={r.kind === "external" ? "neutral" : undefined} />
        <span className="ex-row" style={{ gap: 4 }}>
          {r.status === "draft" ? <Badge tone="warning">{t.status.draft}</Badge> : null}
          <KindBadge kind={r.kind} />
        </span>
      </span>
    </Link>
  );
}

function ReceiptList({ receipts, fig, today, views, opened }: { receipts: ReceiptRow[]; fig: FigureTexts; today: string; views: { id: string; name: string; config: ReceiptViewConfig }[]; opened: ReceiptViewConfig | null }) {
  const all = useCommerceTexts();
  const t = all.receipts;
  const [kind, setKind] = useState<"all" | ReceiptKind>(opened?.kind ?? "all");
  const [status, setStatus] = useState<"all" | "draft" | "final">(opened?.status ?? "all");
  const shown = receipts.filter((r) => (kind === "all" || r.kind === kind) && (status === "all" || r.status === status));
  if (!receipts.length)
    return (
      <div className="ex-card">
        <EmptyState
          icon={<Receipt className="ex-ic ex-ic--lg" aria-hidden />}
          title={t.empty}
          actions={
            <Link href="/commerce/receipts/new" className="ex-btn ex-btn--primary">
              {all.stores.addReceipt}
            </Link>
          }
        >
          {t.emptyText}
        </EmptyState>
      </div>
    );
  return (
    <>
      <div className="cm-toolbar">
        <Select
          aria-label={t.filters.kind}
          className="cm-sel"
          value={kind}
          onChange={(v) => setKind(v as typeof kind)}
          options={[{ key: "all", label: `${t.filters.kind} : ${t.filters.all}` }, ...(["personal", "third_party", "external"] as const).map((k) => ({ key: k, label: t.kindsShort[k] }))]}
        />
        <Segmented
          aria-label={t.filters.status}
          value={status}
          onChange={setStatus}
          options={[
            { value: "all", label: t.filters.all },
            { value: "draft", label: t.status.draft },
            { value: "final", label: t.status.final },
          ]}
        />
        <SavedViews scope="receipts" views={views} current={{ v: 1, kind, status }} onApply={(v) => (setKind(v.kind), setStatus(v.status))} t={all.views} />
        <span className="ex-subtle" style={{ fontSize: 13 }} role="status" data-testid="receipts-count">
          {all.shownOf(shown.length, receipts.length)}
        </span>
      </div>
      <div className="ex-card">
        {shown.length ? (
          shown.map((r) => <ReceiptLine key={r.id} r={r} fig={fig} today={today} />)
        ) : (
          <EmptyState icon={<Search className="ex-ic ex-ic--lg" aria-hidden />} title={t.noMatch} />
        )}
      </div>
    </>
  );
}
