"use client";

/**
 * Commerce › Produits (design `products:catalog|groups|dupes`): the
 * catalogue with its latest prices and freshness, the groups of equivalent
 * products, and the possible duplicates (merge with preview, or dismiss).
 */

import { SavedViews } from "../../_ui/SavedViews";
import { Layers, Package, Plus, Search } from "lucide-react";
import Link from "next/link";

import { SegmentedLinks } from "@repo/ui/segmented";
import { useMemo, useState } from "react";

import { formatDay } from "@/domain/format";
import type { Freshness, PricePer } from "@/domain/prices";
import { AISLES, type Aisle } from "@/domain/products";

import { useCommerceTexts } from "../../_ui/commerce-texts";
import { Button, Checkbox, Field, Select, TextInput } from "../../_ui/controls";
import { Alert, Badge, ConfirmDialog, EmptyState } from "../../_ui/feedback";
import { Amount, type FigureTexts, usePrivacy } from "../../_ui/privacy";
import { useToast } from "../../_ui/Toast";
import type { CommonTexts } from "../../settings/_components/common";
import { addToShoppingAction, dismissProductPairAction, mergePreviewAction, mergeProductsAction, removeGroupAction, resetDismissedProductsAction, saveGroupAction } from "../actions";
import { ProductEditor } from "./ProductEditor";
import { useAppRouter } from "../../_ui/navigation";

export interface CatalogProduct {
  id: string;
  revision: number;
  name: string;
  unit: "unit" | "kg";
  aisle: Aisle | null;
  barcodes: string[];
  contentMilli: number | null;
  contentUnit: "l" | "kg" | null;
  defaultCategoryId: string | null;
  category: string | null;
  groupId: string | null;
  latest: { price: number; date: string; store: string } | null;
  normalized: { price: number; per: PricePer } | null;
  freshness: Freshness;
  count: number;
}

export interface GroupRow {
  id: string;
  name: string;
  per: "unit" | "kg" | "l";
  productIds: string[];
}

export interface DuplicateRow {
  keepId: string;
  dropId: string;
  reason: "barcode" | "name";
}

export function FreshBadge({ f }: { f: Freshness }) {
  const t = useCommerceTexts().product.freshness;
  return <Badge tone={f === "recent" ? "success" : f === "verify" ? "warning" : f === "old" ? "danger" : "neutral"}>{t[f]}</Badge>;
}

export function ProductsView({
  view,
  products,
  groups,
  duplicates,
  dismissedCount,
  categories,
  fig,
  c,
  today,
  savedViews = [],
  opened = null,
}: {
  /** A saved view opened from Settings › Vues (`?saved=`). */
  opened?: { q: string; aisle: string } | null;
  savedViews?: { id: string; name: string; config: { q: string; aisle: string } }[];
  view: "catalog" | "groups" | "duplicates";
  products: CatalogProduct[];
  groups: GroupRow[];
  duplicates: DuplicateRow[];
  dismissedCount: number;
  categories: { id: string; label: string }[];
  fig: FigureTexts;
  c: CommonTexts;
  today: string;
}) {
  const t = useCommerceTexts().products;
  const [creating, setCreating] = useState(false);
  return (
    <div className="ov-page cm-page">
      <div className="ov-controls" style={{ marginBottom: 12 }}>
        {/* UI-015: sub-pages drawn like the shared segmented control (check mark, accent border), with link semantics */}
        <SegmentedLinks
          aria-label={useCommerceTexts().tabs.products}
          linkComponent={Link}
          links={[
            { href: "/commerce/products", label: t.views.catalog(products.length), current: view === "catalog" },
            { href: "/commerce/products?view=groups", label: t.views.groups(groups.length), current: view === "groups" },
            { href: "/commerce/products?view=duplicates", label: t.views.duplicates(duplicates.length), current: view === "duplicates" },
          ]}
        />
        <span style={{ flex: 1 }} />
        <Button size="sm" variant="primary" icon={<Plus className="ex-ic ex-ic--sm" aria-hidden />} onClick={() => setCreating(true)}>
          {t.newProduct}
        </Button>
      </div>
      {view === "catalog" ? <Catalog products={products} fig={fig} today={today} savedViews={savedViews} opened={opened} /> : null}
      {view === "groups" ? <Groups groups={groups} products={products} c={c} /> : null}
      {view === "duplicates" ? <Duplicates duplicates={duplicates} products={products} dismissedCount={dismissedCount} fig={fig} c={c} /> : null}
      {creating ? <ProductEditor product={null} categories={categories} c={c} onClose={() => setCreating(false)} /> : null}
    </div>
  );
}

function Catalog({ products, fig, today, savedViews, opened }: { products: CatalogProduct[]; fig: FigureTexts; today: string; savedViews: { id: string; name: string; config: { q: string; aisle: string } }[]; opened: { q: string; aisle: string } | null }) {
  const t = useCommerceTexts();
  const p = t.products;
  const { locale } = usePrivacy();
  const [q, setQ] = useState(opened?.q ?? "");
  const [aisle, setAisle] = useState<string>(opened?.aisle ?? "");
  const shown = useMemo(() => {
    const k = q.trim().toLowerCase();
    return products.filter((x) => (!k || x.name.toLowerCase().includes(k) || x.barcodes.some((b) => b.includes(k))) && (!aisle || (aisle === "none" ? !x.aisle : x.aisle === aisle)));
  }, [products, q, aisle]);
  if (!products.length)
    return (
      <div className="ex-card">
        <EmptyState icon={<Package className="ex-ic ex-ic--lg" aria-hidden />} title={p.empty}>
          {p.emptyText}
        </EmptyState>
      </div>
    );
  return (
    <>
      <div className="cm-toolbar">
        <label className="ex-search cm-search">
          <Search className="ex-ic ex-ic--sm" aria-hidden />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={p.search} aria-label={p.search} />
        </label>
        <Select aria-label={p.cols.aisle} className="cm-sel" value={aisle} onChange={setAisle} options={[{ key: "", label: p.allAisles }, ...AISLES.map((a) => ({ key: a, label: p.aisles[a] })), { key: "none", label: p.editor.noAisle }]} />
        <SavedViews scope="products" views={savedViews} current={{ q, aisle }} onApply={(v) => (setQ(v.q), setAisle(v.aisle))} t={t.views} />
      </div>
      <div className="ex-card" style={{ overflowX: "auto" }}>
        {shown.length === 0 ? (
          <EmptyState icon={<Search className="ex-ic ex-ic--lg" aria-hidden />} title={p.noMatch} />
        ) : (
          <table className="ex-table cm-table">
            <thead>
              <tr>
                <th>{p.cols.product}</th>
                <th>{p.cols.aisle}</th>
                <th>{p.cols.category}</th>
                <th className="num">{p.cols.latest}</th>
                <th className="num">{p.cols.per}</th>
                <th>{p.cols.freshness}</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((x) => (
                <tr key={x.id} data-testid="product-row">
                  <td>
                    <Link href={`/commerce/products/${x.id}`}>
                      <b>{x.name}</b>
                    </Link>
                    {x.barcodes.length ? <div className="ex-subtle cm-raw">{x.barcodes.join(" · ")}</div> : null}
                  </td>
                  <td>{x.aisle ? p.aisles[x.aisle] : "—"}</td>
                  <td>{x.category ?? "—"}</td>
                  <td className="num">
                    {x.latest ? (
                      <>
                        <Amount value={x.latest.price} t={fig} />
                        <div className="ex-subtle" style={{ fontSize: 12 }}>
                          {x.latest.store} · {formatDay(x.latest.date, locale, { today })}
                        </div>
                      </>
                    ) : (
                      <span className="ex-subtle">{p.noPrice}</span>
                    )}
                  </td>
                  <td className="num">
                    {x.normalized ? (
                      <>
                        <Amount value={x.normalized.price} t={fig} /> <span className="ex-subtle">{t.product.perShort[x.normalized.per]}</span>
                      </>
                    ) : (
                      "—"
                    )}
                  </td>
                  <td>
                    <FreshBadge f={x.freshness} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      <p className="ex-subtle cm-foot">{t.product.historicalNote}</p>
    </>
  );
}

function Groups({ groups, products, c }: { groups: GroupRow[]; products: CatalogProduct[]; c: CommonTexts }) {
  const all = useCommerceTexts();
  const t = all.products.groups;
  const router = useAppRouter();
  const toast = useToast();
  const [editing, setEditing] = useState<{ id: string | null; name: string; per: "unit" | "kg" | "l"; ids: string[] } | null>(null);
  const [removing, setRemoving] = useState<GroupRow | null>(null);
  const [error, setError] = useState<string | null>(null);
  const comparable = (x: CatalogProduct, per: "unit" | "kg" | "l") => (per === "unit" ? x.unit === "unit" : (per === "kg" && x.unit === "kg") || (x.unit === "unit" && x.contentUnit === per && !!x.contentMilli));
  async function save() {
    if (!editing) return;
    setError(null);
    const r = await saveGroupAction(editing.id, { name: editing.name, per: editing.per, productIds: editing.ids });
    if (!r.ok) return setError(c.errors[r.error]);
    toast(t.saved);
    setEditing(null);
    router.refresh();
  }
  return (
    <>
      <section className="ex-card">
        <div className="ex-card__head">
          <span className="ex-card__title">
            <Layers className="ex-ic ex-ic--sm" aria-hidden /> {t.title}
          </span>
          <span className="cm-sect__tools">
            <Button size="sm" variant="secondary" onClick={() => setEditing({ id: null, name: "", per: "unit", ids: [] })}>
              {t.newGroup}
            </Button>
          </span>
        </div>
        <div className="ex-card__body" style={{ padding: 0 }}>
          <p className="ex-subtle" style={{ padding: "8px 16px", margin: 0 }}>
            {t.text}
          </p>
          {groups.length === 0 ? <p style={{ padding: "0 16px 16px" }}>{t.empty}</p> : null}
          {groups.map((g) => (
            <div className="cm-gli ex-row" key={g.id} style={{ justifyContent: "space-between", cursor: "default" }} data-testid="group-row">
              <span>
                <b>{g.name}</b>
                <span className="ex-subtle" style={{ display: "block", fontSize: 12 }}>
                  {t.pers[g.per]} · {products.filter((x) => g.productIds.includes(x.id)).map((x) => x.name).join(", ")}
                </span>
              </span>
              <span className="ex-row" style={{ gap: 6 }}>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={async () => {
                    const r = await addToShoppingAction({ groupId: g.id, quantityMilli: 1000 });
                    if (r.ok) toast(all.product.added);
                  }}
                >
                  {t.addToList}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setEditing({ id: g.id, name: g.name, per: g.per, ids: g.productIds })}>
                  {t.edit}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setRemoving(g)}>
                  {t.remove}
                </Button>
              </span>
            </div>
          ))}
        </div>
      </section>
      <ConfirmDialog
        isOpen={!!editing}
        onClose={() => setEditing(null)}
        title={editing?.id ? t.edit : t.newGroup}
        confirmLabel={c.save}
        cancelLabel={c.cancel}
        confirmDisabled={!editing?.name.trim() || (editing?.ids.length ?? 0) < 2}
        onConfirm={save}
        error={error}
      >
        {editing ? (
          <div className="ex-stack">
            <Field label={t.name}>
              <TextInput value={editing.name} onChange={(v) => setEditing({ ...editing, name: v })} />
            </Field>
            <Field label={t.per}>
              <Select aria-label={t.per} value={editing.per} onChange={(v) => setEditing({ ...editing, per: v as "unit" | "kg" | "l", ids: [] })} options={(["unit", "kg", "l"] as const).map((k) => ({ key: k, label: t.pers[k] }))} />
            </Field>
            <Field label={t.members} help={t.membersHelp}>
              <div className="cm-pick">
                {products
                  .filter((x) => comparable(x, editing.per))
                  .map((x) => (
                    <div className="cm-pickrow" key={x.id}>
                      <Checkbox checked={editing.ids.includes(x.id)} onChange={(v) => setEditing({ ...editing, ids: v ? [...editing.ids, x.id] : editing.ids.filter((i) => i !== x.id) })}>
                        {x.name}
                      </Checkbox>
                    </div>
                  ))}
              </div>
            </Field>
          </div>
        ) : null}
      </ConfirmDialog>
      <ConfirmDialog
        isOpen={!!removing}
        onClose={() => setRemoving(null)}
        title={t.remove}
        description={t.removeText}
        confirmLabel={t.remove}
        cancelLabel={c.cancel}
        onConfirm={async () => {
          const r = await removeGroupAction(removing!.id);
          if (!r.ok) return setError(c.errors[r.error]);
          toast(t.removed);
          setRemoving(null);
          router.refresh();
        }}
        error={error}
      />
    </>
  );
}

function Duplicates({ duplicates, products, dismissedCount, fig, c }: { duplicates: DuplicateRow[]; products: CatalogProduct[]; dismissedCount: number; fig: FigureTexts; c: CommonTexts }) {
  const t = useCommerceTexts().products.duplicates;
  const router = useAppRouter();
  const toast = useToast();
  const byId = new Map(products.map((x) => [x.id, x]));
  const [merge, setMerge] = useState<{ keep: CatalogProduct; drop: CatalogProduct } | null>(null);
  const [preview, setPreview] = useState<{ dropItems: number; barcodes: string[]; unitConflict: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  async function openMerge(keep: CatalogProduct, drop: CatalogProduct) {
    setError(null);
    setPreview(null);
    setMerge({ keep, drop });
    const r = await mergePreviewAction(keep.id, drop.id);
    if (!r.ok) return setError(c.errors[r.error]);
    setPreview({ dropItems: r.data.dropItems, barcodes: r.data.barcodes, unitConflict: r.data.unitConflict });
  }
  const side = (x: CatalogProduct) => (
    <span className="ex-stack" style={{ gap: 2 }}>
      <Link href={`/commerce/products/${x.id}`}>
        <b>{x.name}</b>
      </Link>
      <span className="ex-subtle cm-raw">{x.barcodes.join(" · ") || "—"}</span>
      <span className="ex-subtle" style={{ fontSize: 12 }}>
        {x.latest ? <Amount value={x.latest.price} t={fig} /> : null} {x.count ? `· ${x.count}` : ""}
      </span>
    </span>
  );
  return (
    <>
      <section className="ex-card">
        <div className="ex-card__head">
          <span className="ex-card__title">{t.title}</span>
          {dismissedCount ? (
            <span className="cm-sect__tools">
              <Button
                size="sm"
                variant="ghost"
                onClick={async () => {
                  const r = await resetDismissedProductsAction();
                  if (r.ok) router.refresh();
                }}
              >
                {`↺ ${dismissedCount}`}
              </Button>
            </span>
          ) : null}
        </div>
        <div className="ex-card__body" style={{ padding: 0 }}>
          <p className="ex-subtle" style={{ padding: "8px 16px", margin: 0 }}>
            {t.text}
          </p>
          {duplicates.length === 0 ? (
            <EmptyState icon={<Package className="ex-ic ex-ic--lg" aria-hidden />} title={t.empty}>
              {t.emptyText}
            </EmptyState>
          ) : null}
          {duplicates.map((d) => {
            const a = byId.get(d.keepId);
            const b = byId.get(d.dropId);
            if (!a || !b) return null;
            return (
              <div className="cm-dup" key={`${d.keepId}|${d.dropId}`} style={{ cursor: "default" }} data-testid="duplicate-row">
                <span className="cm-dup__pair">
                  {side(a)}
                  <span aria-hidden>↔</span>
                  {side(b)}
                </span>
                <Badge tone={d.reason === "barcode" ? "warning" : "info"}>{t.reasons[d.reason]}</Badge>
                <Button size="sm" variant="secondary" onClick={() => void openMerge(a, b)}>
                  {t.merge}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={async () => {
                    const r = await dismissProductPairAction(a.id, b.id);
                    if (!r.ok) return setError(c.errors[r.error]);
                    toast(t.dismissed);
                    router.refresh();
                  }}
                >
                  {t.notDuplicate}
                </Button>
                <span />
              </div>
            );
          })}
        </div>
      </section>
      {error && !merge ? <Alert severity="danger">{error}</Alert> : null}
      <ConfirmDialog
        isOpen={!!merge}
        onClose={() => setMerge(null)}
        title={t.previewTitle}
        confirmLabel={c.merge}
        cancelLabel={c.cancel}
        danger
        confirmDisabled={!preview || preview.unitConflict}
        error={error}
        onConfirm={async () => {
          if (!merge) return;
          const r = await mergeProductsAction(merge.keep.id, merge.drop.id, { keep: merge.keep.revision, drop: merge.drop.revision });
          if (!r.ok) return setError(c.errors[r.error]);
          toast(t.merged);
          setMerge(null);
          router.refresh();
        }}
      >
        {merge ? (
          <div className="ex-stack">
            <div className="ex-row" style={{ gap: 8, flexWrap: "wrap" }}>
              <span>{t.keep} :</span>
              <Select
                aria-label={t.keep}
                value={merge.keep.id}
                onChange={(v) => {
                  if (v !== merge.keep.id) void openMerge(merge.drop, merge.keep);
                }}
                options={[merge.keep, merge.drop].map((x) => ({ key: x.id, label: x.name }))}
              />
            </div>
            {preview ? (
              preview.unitConflict ? (
                <Alert severity="danger">{t.unitConflict}</Alert>
              ) : (
                <ul style={{ margin: 0, paddingInlineStart: 18 }}>
                  <li>{t.moves(preview.dropItems)}</li>
                  {preview.barcodes.length ? <li>{t.barcodes(preview.barcodes.join(", "))}</li> : null}
                  <li>{t.kept}</li>
                </ul>
              )
            ) : null}
          </div>
        ) : null}
      </ConfirmDialog>
    </>
  );
}
