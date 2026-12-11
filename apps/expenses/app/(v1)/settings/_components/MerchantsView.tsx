"use client";

/**
 * Settings › Commerçants, alias et magasins (design SPAGES.merch,
 * set-merch.js): probable duplicates to review, search across names,
 * aliases, stores and addresses, merchant / store tree, archive (stores
 * follow their merchant), merge merchants, merge stores of one merchant,
 * move a store to another merchant. Every merge / move shows its impact
 * and asks for an explicit confirmation.
 */

import { plural } from "@/domain/format";
import {
  Archive,
  ArchiveRestore,
  ArrowRightLeft,
  Copy,
  EyeOff,
  Globe,
  Lock,
  MapPin,
  Merge,
  Pencil,
  Plus,
  ReceiptText,
  Search,
  Tags,
  TriangleAlert,
} from "lucide-react";
import Link from "next/link";
import { useState } from "react";

import type { DuplicateReason } from "@/domain/duplicates";

import {
  archiveMerchantAction,
  archiveStoreAction,
  dismissDuplicateAction,
  mergeMerchantsAction,
  mergeStoresAction,
  moveStoreAction,
  previewMerchantMergeAction,
  previewStoreChangeAction,
} from "../../actions";
import { Checkbox, Field, Select, Toggle, Button } from "../../_ui/controls";
import { Badge, ConfirmDialog, useAction } from "../../_ui/feedback";
import { Amount, usePrivacy } from "../../_ui/privacy";
import { Section } from "../../_ui/Section";
import { useToast } from "../../_ui/Toast";
import type { CommonTexts } from "./common";
import type { ChangeKind } from "./registry";
import type { SettingsNavTexts } from "./SettingsNav";
import { type ChangeKindTexts, StHead } from "./StHead";
import { Input } from "@repo/ui/input";

export interface StoreItem {
  id: string;
  name: string;
  kind: "physical" | "online";
  address: string | null;
  archived: boolean;
  mergedIntoId: string | null;
  transactions: number;
}

export interface MerchantItem {
  id: string;
  name: string;
  kind: string;
  online: boolean;
  categoryLabel: string | null;
  archived: boolean;
  mergedIntoId: string | null;
  transactions: number;
  aliases: string[];
  stores: StoreItem[];
}

export interface MerchantsTexts {
  newMerchant: string;
  search: string;
  showArchived: string;
  noResults: string;
  noResultsBody: string;
  empty: string;
  footnote: string;
  online: string;
  archivedBadge: string;
  mergedInto: string;
  noAddress: string;
  noCategory: string;
  meta: string;
  noTransactions: string;
  transactions: string;
  kinds: Record<string, string>;
  tools: { edit: string; addStore: string; merge: string; archive: string; editStore: string; moveStore: string; mergeStore: string; archiveStore: string };
  dup: { title: string; summary: string; review: string; dismiss: string; dismissed: string; reasons: Record<DuplicateReason, string> };
  impactTitle: string;
  mergeMerchant: { title: string; target: string; choose: string; help: string; tx: string; txValue: string; stores: string; storesRenamed: string; aliases: string; aliasesValue: string; closed: string; closedValue: string; check: string; done: string };
  mergeStore: { title: string; target: string; choose: string; help: string; tx: string; txValue: string; closed: string; closedValue: string; check: string; done: string };
  moveStore: { title: string; target: string; choose: string; tx: string; txValue: string; clash: string; clashValue: string; check: string; confirm: string; done: string };
  archiveMerchant: { title: string; entry: string; entryValue: string; stores: string; storesValue: string; tx: string; txValue: string; done: string; reactivated: string };
  archiveStore: { title: string; entry: string; entryValue: string; tx: string; txValue: string; done: string; reactivated: string };
}

type Dialog =
  | { k: "mmerge"; id: string; to: string; ok: boolean }
  | { k: "stmerge"; id: string; to: string; ok: boolean }
  | { k: "stmove"; id: string; to: string; ok: boolean }
  | { k: "march"; id: string }
  | { k: "starch"; id: string };


export function MerchantsView({
  items,
  duplicates,
  t,
  c,
  nav,
  kinds,
}: {
  items: MerchantItem[];
  duplicates: { entity: "merchant" | "store"; aId: string; bId: string; reason: DuplicateReason }[];
  t: MerchantsTexts;
  c: CommonTexts;
  nav: SettingsNavTexts;
  kinds: Record<ChangeKind, ChangeKindTexts>;
}) {
  const { locale } = usePrivacy();
  const [query, setQuery] = useState("");
  const [showArchived, setShowArchived] = useState(false);
  const [dlg, setDlg] = useState<Dialog | null>(null);
  const [preview, setPreview] = useState<{ transactions: number; transactionsTotal: number; stores?: number; aliases?: number } | null>(null);
  const { pending, error, setError, start } = useAction();
  const toast = useToast();

  const merchantOf = new Map(items.map((m) => [m.id, m]));
  const storeOf = new Map(items.flatMap((m) => m.stores.map((s) => [s.id, { ...s, merchant: m }] as const)));
  const sName = (id: string) => {
    const s = storeOf.get(id);
    return s ? `${s.merchant.name} · ${s.name}` : "";
  };
  const q = query.trim().toLowerCase();
  const shown = items.filter(
    (m) =>
      (showArchived || !m.archived) &&
      (!q || `${m.name} ${m.aliases.join(" ")} ${m.stores.map((s) => `${s.name} ${s.address ?? ""}`).join(" ")}`.toLowerCase().includes(q)),
  );

  function open(d: Dialog) {
    setError(null);
    setPreview(null);
    setDlg(d);
    if (d.k === "stmove") start(async () => applyPreview(await previewStoreChangeAction(d.id)));
    if ((d.k === "mmerge" || d.k === "stmerge") && d.to) loadPreview(d);
  }
  function applyPreview(r: Awaited<ReturnType<typeof previewStoreChangeAction>> | Awaited<ReturnType<typeof previewMerchantMergeAction>>) {
    if (r.ok) setPreview(r.data);
    else setError(c.errors[r.error]);
  }
  function loadPreview(d: Dialog & { to: string }) {
    if (!d.to) return setPreview(null);
    start(async () => applyPreview(d.k === "mmerge" ? await previewMerchantMergeAction(d.id, d.to) : await previewStoreChangeAction(d.id)));
  }
  function setTarget(to: string) {
    if (!dlg || !("to" in dlg)) return;
    const next = { ...dlg, to, ok: false };
    setDlg(next);
    if (next.k !== "stmove") loadPreview(next);
  }
  async function run<T>(p: Promise<{ ok: true; data: T } | { ok: false; error: keyof CommonTexts["errors"] }>, done: string) {
    const r = await p;
    if (!r.ok) return setError(c.errors[r.error]);
    toast(done);
    setDlg(null);
  }
  function reactivate(kind: "merchant" | "store", id: string) {
    start(async () => {
      const r = kind === "merchant" ? await archiveMerchantAction(id, false) : await archiveStoreAction(id, false);
      toast(r.ok ? (kind === "merchant" ? plural(t.archiveMerchant.reactivated, { name: merchantOf.get(id)?.name ?? "" }, locale) : t.archiveStore.reactivated) : c.errors[r.error]);
    });
  }

  const tool = (label: string, icon: React.ReactNode, onClick: () => void) => <Button variant="ghost" size="sm" iconOnly label={label} icon={icon} onClick={onClick} />;
  const ic = "ex-ic ex-ic--sm";

  const storeRow = (s: StoreItem) => {
    const into = s.mergedIntoId ? storeOf.get(s.mergedIntoId) : null;
    return (
      <div key={s.id} className={`st-trow st-trow--sub ${s.archived ? "st-trow--arch" : ""}`}>
        {s.kind === "online" ? <Globe className={ic} aria-hidden /> : <MapPin className={ic} aria-hidden />}
        <div className="st-trow__n">
          <div className="ex-row" style={{ gap: 6, flexWrap: "wrap" }}>
            <span dir="auto">{s.name}</span>
            {s.kind === "online" ? <Badge tone="info">{t.online}</Badge> : null}
            {s.archived ? <Badge tone="outline" icon={<Archive className={ic} />}>{into ? plural(t.mergedInto, { name: into.name }, locale) : t.archivedBadge}</Badge> : null}
          </div>
          <div className="st-meta">
            <span dir="auto">{s.address || t.noAddress}</span> · {s.transactions ? plural(t.transactions, { n: s.transactions }, locale) : t.noTransactions}
          </div>
        </div>
        <div className="st-trow__tools">
          {s.archived ? (
            <Button variant="ghost" size="sm" icon={<ArchiveRestore className={ic} />} disabled={pending} onClick={() => reactivate("store", s.id)}>
              {c.reactivate}
            </Button>
          ) : (
            <>
              <Link className="ex-btn ex-btn--ghost ex-btn--icon ex-btn--sm" href={`/settings/merchants/stores/${s.id}`} aria-label={t.tools.editStore} title={t.tools.editStore}>
                <Pencil className={ic} aria-hidden />
              </Link>
              {tool(t.tools.moveStore, <ArrowRightLeft className={ic} />, () => open({ k: "stmove", id: s.id, to: "", ok: false }))}
              {tool(t.tools.mergeStore, <Merge className={ic} />, () => open({ k: "stmerge", id: s.id, to: "", ok: false }))}
              {tool(t.tools.archiveStore, <Archive className={ic} />, () => open({ k: "starch", id: s.id }))}
            </>
          )}
        </div>
      </div>
    );
  };

  const merchantRow = (m: MerchantItem) => {
    const into = m.mergedIntoId ? merchantOf.get(m.mergedIntoId) : null;
    const stores = m.stores.filter((s) => showArchived || !s.archived);
    return [
      <div key={m.id} className={`st-trow ${m.archived ? "st-trow--arch" : ""}`} data-merchant={m.id}>
        <span className="cm-avatar cm-avatar--sm" aria-hidden>
          {m.name.slice(0, 1).toUpperCase()}
        </span>
        <div className="st-trow__n">
          <div className="ex-row" style={{ gap: 6, flexWrap: "wrap" }}>
            <b style={{ fontWeight: 500 }} dir="auto">
              {m.name}
            </b>
            {m.online ? <Badge tone="info">{t.online}</Badge> : null}
            {m.archived ? <Badge tone="outline" icon={<Archive className={ic} />}>{into ? plural(t.mergedInto, { name: into.name }, locale) : t.archivedBadge}</Badge> : null}
          </div>
          <div className="st-meta">
            {plural(t.meta, { kind: t.kinds[m.kind] ?? m.kind, category: m.categoryLabel ?? t.noCategory, aliases: m.aliases.length }, locale)} ·{" "}
            {m.transactions ? plural(t.transactions, { n: m.transactions }, locale) : t.noTransactions}
          </div>
        </div>
        <div className="st-trow__tools">
          {m.archived ? (
            <Button variant="ghost" size="sm" icon={<ArchiveRestore className={ic} />} disabled={pending} onClick={() => reactivate("merchant", m.id)}>
              {c.reactivate}
            </Button>
          ) : (
            <>
              <Link className="ex-btn ex-btn--ghost ex-btn--icon ex-btn--sm" href={`/settings/merchants/${m.id}`} aria-label={t.tools.edit} title={t.tools.edit}>
                <Pencil className={ic} aria-hidden />
              </Link>
              <Link className="ex-btn ex-btn--ghost ex-btn--icon ex-btn--sm" href={`/settings/merchants/stores/new?merchant=${m.id}`} aria-label={t.tools.addStore} title={t.tools.addStore}>
                <Plus className={ic} aria-hidden />
              </Link>
              {tool(t.tools.merge, <Merge className={ic} />, () => open({ k: "mmerge", id: m.id, to: "", ok: false }))}
              {tool(t.tools.archive, <Archive className={ic} />, () => open({ k: "march", id: m.id }))}
            </>
          )}
        </div>
      </div>,
      ...stores.map(storeRow),
    ];
  };

  // ── dialogs ──
  let dialog: React.ReactNode = null;
  if (dlg?.k === "mmerge") {
    const src = merchantOf.get(dlg.id)!;
    const dst = dlg.to ? merchantOf.get(dlg.to) : null;
    const T = t.mergeMerchant;
    const clash = dst ? src.stores.filter((s) => dst.stores.some((o) => o.name.toLowerCase() === s.name.toLowerCase() && !o.archived)) : [];
    dialog = (
      <ConfirmDialog
        isOpen
        onClose={() => setDlg(null)}
        title={plural(T.title, { name: src.name }, locale)}
        cancelLabel={c.cancel}
        confirmLabel={c.merge}
        danger
        error={error}
        confirmDisabled={!dst || !dlg.ok || !preview}
        onConfirm={() => run(mergeMerchantsAction(src.id, dlg.to, preview!), plural(T.done, { tx: preview!.transactions, stores: preview!.stores ?? 0 }, locale))}
      >
        <Field label={T.target} help={plural(T.help, { name: src.name }, locale)}>
          <Select
            aria-label={T.target}
            value={dlg.to}
            onChange={setTarget}
            options={[{ key: "", label: T.choose }, ...items.filter((m) => m.id !== src.id && !m.archived).map((m) => ({ key: m.id, label: m.name }))]}
          />
        </Field>
        {dst && preview ? (
          <>
            <div className="title-sm">{t.impactTitle}</div>
            <div className="ex-impact">
              <div className="ex-impact__row">
                <ReceiptText className={ic} aria-hidden />
                <span>{T.tx}</span>
                <b>
                  {preview.transactions} · <Amount value={preview.transactionsTotal} t={c.figures} /> · {plural(T.txValue, { name: dst.name }, locale)}
                </b>
              </div>
              <div className="ex-impact__row">
                <MapPin className={ic} aria-hidden />
                <span>{T.stores}</span>
                <b>
                  {preview.stores ?? 0}
                  {clash.length ? ` · ${plural(T.storesRenamed, { n: clash.length, names: clash.map((s) => s.name).join(", ") }, locale)}` : ""}
                </b>
              </div>
              <div className="ex-impact__row">
                <Tags className={ic} aria-hidden />
                <span>{T.aliases}</span>
                <b>{plural(T.aliasesValue, { n: preview.aliases ?? 0, name: src.name.toUpperCase(), target: dst.name }, locale)}</b>
              </div>
              <div className="ex-impact__row">
                <Lock className={ic} aria-hidden />
                <span>{T.closed}</span>
                <b>{T.closedValue}</b>
              </div>
            </div>
            <Checkbox checked={dlg.ok} onChange={(v) => setDlg({ ...dlg, ok: v })}>
              {plural(T.check, { a: src.name, b: dst.name }, locale)}
            </Checkbox>
          </>
        ) : null}
      </ConfirmDialog>
    );
  } else if (dlg?.k === "stmerge") {
    const src = storeOf.get(dlg.id)!;
    const dst = dlg.to ? storeOf.get(dlg.to) : null;
    const T = t.mergeStore;
    dialog = (
      <ConfirmDialog
        isOpen
        onClose={() => setDlg(null)}
        title={plural(T.title, { name: sName(src.id) }, locale)}
        cancelLabel={c.cancel}
        confirmLabel={c.merge}
        danger
        error={error}
        confirmDisabled={!dst || !dlg.ok || !preview}
        onConfirm={() => run(mergeStoresAction(src.id, dlg.to, preview!), plural(T.done, { tx: preview!.transactions }, locale))}
      >
        <Field label={T.target} help={T.help}>
          <Select
            aria-label={T.target}
            value={dlg.to}
            onChange={setTarget}
            options={[{ key: "", label: T.choose }, ...src.merchant.stores.filter((s) => s.id !== src.id && !s.archived).map((s) => ({ key: s.id, label: sName(s.id) }))]}
          />
        </Field>
        {dst && preview ? (
          <>
            <div className="title-sm">{t.impactTitle}</div>
            <div className="ex-impact">
              <div className="ex-impact__row">
                <ReceiptText className={ic} aria-hidden />
                <span>{T.tx}</span>
                <b>
                  {preview.transactions} · <Amount value={preview.transactionsTotal} t={c.figures} /> · {plural(T.txValue, { name: dst.name }, locale)}
                </b>
              </div>
              <div className="ex-impact__row">
                <Lock className={ic} aria-hidden />
                <span>{T.closed}</span>
                <b>{T.closedValue}</b>
              </div>
            </div>
            <Checkbox checked={dlg.ok} onChange={(v) => setDlg({ ...dlg, ok: v })}>
              {plural(T.check, { a: src.name, b: dst.name }, locale)}
            </Checkbox>
          </>
        ) : null}
      </ConfirmDialog>
    );
  } else if (dlg?.k === "stmove") {
    const s = storeOf.get(dlg.id)!;
    const to = dlg.to ? merchantOf.get(dlg.to) : null;
    const T = t.moveStore;
    const clash = to ? to.stores.some((o) => !o.archived && o.name.toLowerCase() === s.name.toLowerCase()) : false;
    dialog = (
      <ConfirmDialog
        isOpen
        onClose={() => setDlg(null)}
        title={plural(T.title, { name: sName(s.id) }, locale)}
        cancelLabel={c.cancel}
        confirmLabel={T.confirm}
        error={error}
        confirmDisabled={!to || !dlg.ok || clash || !preview}
        onConfirm={() => run(moveStoreAction(s.id, dlg.to, preview!), plural(T.done, { name: to!.name }, locale))}
      >
        <Field label={T.target}>
          <Select
            aria-label={T.target}
            value={dlg.to}
            onChange={setTarget}
            options={[{ key: "", label: T.choose }, ...items.filter((m) => m.id !== s.merchant.id && !m.archived).map((m) => ({ key: m.id, label: m.name }))]}
          />
        </Field>
        {to && preview ? (
          <>
            <div className="ex-impact">
              <div className="ex-impact__row">
                <ReceiptText className={ic} aria-hidden />
                <span>{T.tx}</span>
                <b>
                  {preview.transactions} · <Amount value={preview.transactionsTotal} t={c.figures} /> · {plural(T.txValue, { from: s.merchant.name, to: to.name }, locale)}
                </b>
              </div>
              {clash ? (
                <div className="ex-impact__row" style={{ color: "var(--danger-fg, var(--danger))" }}>
                  <TriangleAlert className={ic} aria-hidden />
                  <span>{T.clash}</span>
                  <b>{plural(T.clashValue, { merchant: to.name, name: s.name }, locale)}</b>
                </div>
              ) : null}
            </div>
            {clash ? null : (
              <Checkbox checked={dlg.ok} onChange={(v) => setDlg({ ...dlg, ok: v })}>
                {plural(T.check, { name: to.name }, locale)}
              </Checkbox>
            )}
          </>
        ) : null}
      </ConfirmDialog>
    );
  } else if (dlg?.k === "march") {
    const m = merchantOf.get(dlg.id)!;
    const T = t.archiveMerchant;
    dialog = (
      <ConfirmDialog
        isOpen
        onClose={() => setDlg(null)}
        title={plural(T.title, { name: m.name }, locale)}
        cancelLabel={c.cancel}
        confirmLabel={c.archive}
        error={error}
        impact={[
          { label: <><EyeOff className={ic} aria-hidden /> {T.entry}</>, to: T.entryValue },
          { label: <><MapPin className={ic} aria-hidden /> {T.stores}</>, to: plural(T.storesValue, { n: m.stores.filter((s) => !s.archived).length }, locale) },
          { label: <><ReceiptText className={ic} aria-hidden /> {T.tx}</>, to: plural(T.txValue, { n: m.transactions }, locale) },
        ]}
        onConfirm={() => run(archiveMerchantAction(m.id, true), plural(T.done, { name: m.name }, locale))}
      />
    );
  } else if (dlg?.k === "starch") {
    const s = storeOf.get(dlg.id)!;
    const T = t.archiveStore;
    dialog = (
      <ConfirmDialog
        isOpen
        onClose={() => setDlg(null)}
        title={plural(T.title, { name: sName(s.id) }, locale)}
        cancelLabel={c.cancel}
        confirmLabel={c.archive}
        error={error}
        impact={[
          { label: <><EyeOff className={ic} aria-hidden /> {T.entry}</>, to: T.entryValue },
          { label: <><ReceiptText className={ic} aria-hidden /> {T.tx}</>, to: plural(T.txValue, { n: s.transactions }, locale) },
        ]}
        onConfirm={() => run(archiveStoreAction(s.id, true), T.done)}
      />
    );
  }

  return (
    <div>
      <StHead
        page="merchants"
        nav={nav}
        kinds={kinds}
        actions={
          <Link className="ex-btn ex-btn--primary ex-btn--sm" href="/settings/merchants/new">
            <Plus className={ic} aria-hidden />
            {t.newMerchant}
          </Link>
        }
      />
      {duplicates.length ? (
        <div style={{ marginBottom: "var(--space-3)" }}>
          <Section id="set:m-dup" title={t.dup.title} icon={Copy} summary={plural(t.dup.summary, { n: duplicates.length }, locale)} flush>
            {duplicates.map((x) => {
              const label =
                x.entity === "merchant"
                  ? `${merchantOf.get(x.aId)?.name} · ${merchantOf.get(x.bId)?.name}`
                  : `${storeOf.get(x.aId)?.merchant.name} : ${storeOf.get(x.aId)?.name} · ${storeOf.get(x.bId)?.name}`;
              const why = t.dup.reasons[x.reason] + (x.entity === "store" ? ` · ${storeOf.get(x.aId)?.address ?? ""}` : "");
              return (
                <div className="ov-li" key={`${x.aId}|${x.bId}`}>
                  <span className="ov-li__main">
                    <span className="ov-li__t" dir="auto">
                      {label}
                    </span>
                    <span className="ex-subtle" style={{ fontSize: 12 }}>
                      {why}
                    </span>
                  </span>
                  <Button variant="secondary" size="sm" onClick={() => open({ k: x.entity === "merchant" ? "mmerge" : "stmerge", id: x.bId, to: x.aId, ok: false })}>
                    {t.dup.review}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={pending}
                    onClick={() =>
                      start(async () => {
                        const r = await dismissDuplicateAction(x.entity, x.aId, x.bId);
                        toast(r.ok ? t.dup.dismissed : c.errors[r.error]);
                      })
                    }
                  >
                    {t.dup.dismiss}
                  </Button>
                </div>
              );
            })}
          </Section>
        </div>
      ) : null}
      <div className="ex-row" style={{ gap: 8, marginBottom: 10, flexWrap: "wrap" }}>
        <label className="ex-search" style={{ flex: "1 1 240px", maxWidth: 360 }}>
          <Search className={ic} aria-hidden />
          <Input className="st-q" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t.search} aria-label={t.search} />
        </label>
        <span style={{ flex: 1 }} />
        <Toggle checked={showArchived} onChange={setShowArchived}>
          {t.showArchived}
        </Toggle>
      </div>
      <div className="ex-card st-tree" style={{ overflow: "hidden" }}>
        {shown.length ? (
          shown.flatMap(merchantRow)
        ) : (
          <div className="ex-empty">
            <div className="ex-empty__title">{items.length ? t.noResults : t.empty}</div>
            {items.length ? <div className="ex-empty__text">{plural(t.noResultsBody, { q: query }, locale)}</div> : null}
          </div>
        )}
      </div>
      <div className="ex-subtle" style={{ fontSize: 12, marginTop: 8 }}>
        {t.footnote}
      </div>
      {dialog}
    </div>
  );
}
