"use client";

/**
 * Commerce › Liste de courses (design `list`, spec §19): the list (products
 * and equivalent groups, quantities, ticks, grouped by aisle or by the store
 * the plan picks) and where to buy it in three modes. A missing or stale
 * price is never 0: the basket says what it cannot price and why.
 */

import { ListChecks, Package, Settings, Trash2 } from "lucide-react";
import Link from "next/link";
import { useState } from "react";

import { formatMoney, merchantStoreLabel } from "@/domain/format";
import type { PromoExclusion } from "@/domain/prices";
import type { AISLES } from "@/domain/products";
import type { ItemQuote, MissingReason, Plan, ShoppingMode } from "@/domain/shopping";

import { useCommerceTexts } from "../../_ui/commerce-texts";
import { Button, Checkbox, Combo, Segmented, TextInput } from "../../_ui/controls";
import { Alert, Badge, EmptyState } from "../../_ui/feedback";
import { Amount, type FigureTexts, usePrivacy } from "../../_ui/privacy";
import { useToast } from "../../_ui/Toast";
import type { CommonTexts } from "../../settings/_components/common";
import { addToShoppingAction, removeShoppingItemsAction, updateShoppingItemAction } from "../actions";
import { useAppRouter } from "../../_ui/navigation";

export interface ShoppingItemRow {
  id: string;
  name: string;
  productId: string | null;
  groupId: string | null;
  quantityMilli: number;
  checked: boolean;
  unit: "unit" | "kg" | null;
  aisle: (typeof AISLES)[number] | null;
  per: "unit" | "kg" | "l" | null;
}

export function ShoppingView({
  items,
  priced,
  stores,
  plans,
  common,
  config,
  choices,
  fig,
  c,
}: {
  items: ShoppingItemRow[];
  priced: { itemId: string; quotes: ItemQuote[] }[];
  stores: { id: string; name: string; merchant: string; favorite: boolean }[];
  plans: Record<ShoppingMode, Plan>;
  common: { items: number[]; costs: number[] };
  config: { mode: ShoppingMode; maxStores: number; minSaving: number; maxAgeDays: number; ref: "regular" | "latest" | "avg" };
  choices: { key: string; label: string }[];
  fig: FigureTexts;
  c: CommonTexts;
}) {
  const t = useCommerceTexts();
  const s = t.shopping;
  const router = useAppRouter();
  const toast = useToast();
  const { locale, level } = usePrivacy();
  const [mode, setMode] = useState<ShoppingMode>(config.mode);
  const [group, setGroup] = useState<"aisle" | "store" | "none">("aisle");
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const plan = plans[mode];
  const storeOf = new Map(stores.map((x) => [x.id, merchantStoreLabel(x.merchant, x.name) ?? x.name]));
  // the plan is over the unchecked items, in list order
  const open = items.filter((i) => !i.checked);
  const planIndex = new Map(open.map((i, k) => [i.id, k]));
  const checked = items.filter((i) => i.checked);

  async function run<T>(p: Promise<{ ok: true; data: T } | { ok: false; error: keyof CommonTexts["errors"] }>) {
    setError(null);
    const r = await p;
    if (!r.ok) setError(c.errors[r.error]);
    else router.refresh();
    return r.ok;
  }
  async function add(key: string) {
    const [k, id] = key.split(":");
    if (!id) return;
    if (await run(addToShoppingAction(k === "g" ? { groupId: id } : { productId: id }))) setText("");
  }

  const qtyText = (i: ShoppingItemRow) => String(i.quantityMilli / 1000).replace(".", ",");
  const unitOf = (i: ShoppingItemRow) => (i.per ? { unit: "", kg: "kg", l: "L" }[i.per] : i.unit === "kg" ? "kg" : "");
  const bucket = (i: ShoppingItemRow) => {
    if (group === "none") return "";
    if (group === "aisle") return i.aisle ? t.products.aisles[i.aisle] : s.noAisle;
    const k = planIndex.get(i.id);
    const st = k === undefined ? null : plan.assignment[k];
    return st ? (storeOf.get(st) ?? "—") : s.notPriced;
  };
  const buckets = [...new Set(items.map(bucket))];

  const quoteOf = (itemId: string) => {
    const k = planIndex.get(itemId);
    if (k === undefined) return null;
    const st = plan.assignment[k];
    const j = st ? stores.findIndex((x) => x.id === st) : -1;
    return j >= 0 ? priced[k]?.quotes[j] : null;
  };
  /** Why an item has no usable price: its reason at each store, most frequent first. */
  const reasonOf = (itemId: string): MissingReason | null => {
    const k = planIndex.get(itemId);
    const qs = k === undefined ? [] : (priced[k]?.quotes ?? []);
    const all = qs.flatMap((q) => (q.cost === null ? Object.values(q.reasons) : []));
    if (!all.length) return "never-seen";
    const order: MissingReason[] = ["stale", "no-regular-price", "incompatible", "never-seen"];
    return order.find((r) => all.includes(r)) ?? null;
  };
  const toVerify = plan.assignment.filter((st, k) => {
    if (!st) return false;
    const q = priced[k]?.quotes[stores.findIndex((x) => x.id === st)];
    return q && q.cost !== null && q.freshness !== "recent";
  }).length;
  const savings = plans.single.complete && plan.complete && mode !== "single" ? plans.single.total - plan.total : null;

  return (
    <div className="ov-page cm-page">
      <div className="cm-grid">
        <section className="ex-card">
          {/* UI-047: on a phone the title has its own row, the grouping control the full width below */}
          <div className="ex-card__head sh-head">
            <span className="ex-card__title">
              <ListChecks className="ex-ic ex-ic--sm" aria-hidden /> {s.title}
            </span>
            <span className="cm-sect__tools sh-head__tools">
              <Segmented aria-label={s.groupBy} value={group} onChange={setGroup} options={(["aisle", "store", "none"] as const).map((k) => ({ value: k, label: s.groupings[k] }))} />
            </span>
          </div>
          <div className="ex-card__body ex-stack">
            <Combo aria-label={s.add} value={text} onChange={setText} options={choices} placeholder={s.addPlaceholder} onPick={(k) => void add(k)} />
            {items.length === 0 ? (
              <EmptyState icon={<ListChecks className="ex-ic ex-ic--lg" aria-hidden />} title={s.empty}>
                {s.emptyText}
              </EmptyState>
            ) : (
              buckets.map((b) => (
                <div key={b || "all"}>
                  {b ? <div className="title-sm" style={{ margin: "6px 0" }}>{b}</div> : null}
                  {items
                    .filter((i) => bucket(i) === b)
                    .map((i) => {
                      const q = quoteOf(i.id);
                      return (
                        // UI-047: checkbox and name (wrapping), quantity and delete on one row; the price under the name on a phone
                        <div className="ov-li sh-item" key={i.id} data-testid="shopping-item">
                          <span className="sh-item__main">
                            <Checkbox checked={i.checked} onChange={(v) => void run(updateShoppingItemAction(i.id, { checked: v }))}>
                              <span style={{ textDecoration: i.checked ? "line-through" : undefined }}>{i.name}</span>
                            </Checkbox>
                            {i.productId ? (
                              <Link href={`/commerce/products/${i.productId}`} className="ex-btn ex-btn--ghost ex-btn--icon ex-btn--sm" aria-label={`${s.openProduct} · ${i.name}`} title={s.openProduct}>
                                <Package className="ex-ic ex-ic--sm" aria-hidden />
                              </Link>
                            ) : null}
                          </span>
                          <span className="sh-item__price">
                            {!i.checked ? (
                              q && q.cost !== null ? (
                                <span className="ex-subtle" style={{ fontSize: 12 }}>
                                  <Amount value={q.cost} t={fig} /> · {s.sources[q.source]}
                                  {q.promoSkipped ? ` · ${s.promoSkipped[q.promoSkipped as PromoExclusion]}` : ""}
                                </span>
                              ) : (
                                <Badge tone="warning">{s.reasons[reasonOf(i.id) ?? "never-seen"]}</Badge>
                              )
                            ) : null}
                          </span>
                          <span className="sh-item__qty">
                            <QuantityInput item={i} onSave={(m) => void run(updateShoppingItemAction(i.id, { quantityMilli: m }))} label={`${s.quantity} ${unitOf(i)}`} initial={qtyText(i)} />
                          </span>
                          <span className="sh-item__del">
                            <Button size="sm" variant="ghost" iconOnly label={c.archive} icon={<Trash2 className="ex-ic ex-ic--sm" aria-hidden />} onClick={() => void run(removeShoppingItemsAction([i.id]))} />
                          </span>
                        </div>
                      );
                    })}
                </div>
              ))
            )}
            {checked.length ? (
              <Button size="sm" variant="secondary" onClick={() => void run(removeShoppingItemsAction("checked")).then((ok) => ok && toast(s.checkedCount(checked.length)))}>
                {s.removeChecked(checked.length)}
              </Button>
            ) : null}
            {error ? <Alert severity="danger">{error}</Alert> : null}
          </div>
        </section>

        <section className="ex-card" data-testid="shopping-plan">
          <div className="ex-card__head">
            <span className="ex-card__title">{s.plan}</span>
            <span className="cm-sect__tools">
              <Link href="/settings/shopping" className="ex-btn ex-btn--ghost ex-btn--sm">
                <Settings className="ex-ic ex-ic--sm" aria-hidden />
                {s.settings}
              </Link>
            </span>
          </div>
          <div className="ex-card__body ex-stack">
            <Segmented
              aria-label={s.plan}
              value={mode}
              onChange={setMode}
              options={(["single", "balanced", "lowest"] as const).map((k) => ({ value: k, label: k === config.mode ? `${s.modes[k]} · ${s.defaultTag}` : s.modes[k] }))}
            />
            <span className="ex-help">{s.modeHelp[mode]}</span>
            {open.length === 0 ? null : stores.length === 0 ? (
              <Alert severity="warning">{s.noStores}</Alert>
            ) : (
              <>
                <div className="cm-kpis cm-kpis--in">
                  <div className="ex-kpi">
                    <span className="ex-kpi__label">{plan.complete ? s.total : s.totalIncomplete}</span>
                    <span className="ex-kpi__value">
                      <Amount value={plan.covered ? plan.total : null} t={fig} />
                    </span>
                    <span className="ex-kpi__meta">{s.coverage(plan.covered, open.length)}</span>
                  </div>
                  {savings !== null && savings > 0 ? (
                    <div className="ex-kpi">
                      <span className="ex-kpi__label">{s.savings}</span>
                      <span className="ex-kpi__value">
                        <Amount value={savings} t={fig} />
                      </span>
                    </div>
                  ) : null}
                </div>
                {plan.complete ? <Badge tone="success">{s.complete}</Badge> : <Alert severity="warning" title={s.incomplete}>{s.incompleteText}</Alert>}
                <div>
                  <div className="title-sm">{s.stores}</div>
                  <dl className="ov-dl">
                    {plan.byStore.map((b) => (
                      <span key={b.storeId} style={{ display: "contents" }}>
                        <dt>
                          {storeOf.get(b.storeId)} <span className="ex-subtle">· {s.storeItems(b.count)}</span>
                        </dt>
                        <dd>
                          <Amount value={b.total} t={fig} />
                        </dd>
                      </span>
                    ))}
                  </dl>
                </div>
                {plan.missing.length ? (
                  <div>
                    <div className="title-sm">{s.missing}</div>
                    <ul style={{ margin: 0, paddingInlineStart: 18 }}>
                      {plan.missing.map((k) => (
                        <li key={k}>
                          {open[k]?.name} — <span className="ex-subtle">{s.reasons[reasonOf(open[k]!.id) ?? "never-seen"]}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}
                {toVerify ? <span className="ex-help">{s.toVerify(toVerify)}</span> : null}
                {plan.truncated ? <span className="ex-help">{s.truncated}</span> : null}
                <div>
                  <div className="title-sm">{s.compare}</div>
                  <span className="ex-help">{s.compareText(common.items.length, open.length)}</span>
                  <dl className="ov-dl">
                    {(["single", "balanced", "lowest"] as const).map((k, i) => (
                      <span key={k} style={{ display: "contents" }}>
                        <dt>
                          {s.modes[k]} <span className="ex-subtle">· {plans[k].stores.length}</span>
                        </dt>
                        <dd>
                          <Amount value={common.items.length ? (common.costs[i] ?? null) : null} t={fig} />
                        </dd>
                      </span>
                    ))}
                  </dl>
                </div>
              </>
            )}
            <span className="ex-help">
              {s.config(config.maxStores, level === "visible" ? formatMoney(config.minSaving, locale) : fig.masked, config.maxAgeDays, t.settings.refs[config.ref])}
            </span>
          </div>
        </section>
      </div>
    </div>
  );
}

function QuantityInput({ item, onSave, label, initial }: { item: ShoppingItemRow; onSave: (milli: number) => void; label: string; initial: string }) {
  const [v, setV] = useState(initial);
  const commit = () => {
    const m = Math.round(Number(v.replace(",", ".")) * 1000);
    if (Number.isFinite(m) && m > 0 && m !== item.quantityMilli) onSave(m);
    else setV(initial);
  };
  return (
    <span onBlur={commit} onKeyDown={(e) => e.key === "Enter" && commit()}>
      <TextInput value={v} onChange={setV} inputMode="decimal" aria-label={label} className="cm-in-sm" />
    </span>
  );
}
