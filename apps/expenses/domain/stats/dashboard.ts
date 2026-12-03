/**
 * Dashboard layout (SET-04, IMPL_REF §1.1 and §6.1, O-001). Client-safe, pure.
 *
 * Stored in the user's preferences (one layout on every device). KPIs: six
 * by default, no maximum, at least one kept, displayed in selection order.
 * Widgets: a fixed catalogue in a user order, each visible or hidden;
 * pinned analyses are widgets `pin:<id>` placed at the top when pinned.
 * Reset restores the default widgets, order and KPIs without deleting saved
 * analyses. Critical alerts are not a widget: they are always shown.
 */

import { z } from "zod";

import { DEFAULT_KPIS, KPI_KEYS, type KpiKey } from "./kpis";

export const WIDGETS = ["budgets", "upcoming", "trend", "categories", "accounts", "envelopes", "savings", "recent", "debt", "projection", "quality", "closing", "merchants", "groceries"] as const;
export type WidgetId = (typeof WIDGETS)[number];
export const DEFAULT_ORDER: readonly WidgetId[] = WIDGETS;
export const DEFAULT_HIDDEN: readonly WidgetId[] = ["merchants", "groceries"];
/** Widgets whose feature arrives in a later phase (never shown as a fake widget, T-013). */
export const LATER_WIDGETS: Readonly<Partial<Record<WidgetId, number>>> = { projection: 9, quality: 10, closing: 10 };

const PIN = /^pin:[0-9a-f-]{36}$/;
const widgetKey = z.union([z.enum(WIDGETS), z.string().regex(PIN)]);

export const dashboardSchema = z
  .object({
    kpis: z.array(z.enum(KPI_KEYS)).min(1).max(KPI_KEYS.length).default([...DEFAULT_KPIS]),
    order: z.array(widgetKey).max(80).default([...DEFAULT_ORDER]),
    hidden: z.array(widgetKey).max(80).default([...DEFAULT_HIDDEN]),
  })
  .strict();
export type DashboardLayout = z.output<typeof dashboardSchema>;

export const DEFAULT_DASHBOARD: DashboardLayout = dashboardSchema.parse({});

/** Every catalogue widget appears once (new ones appended, hidden), unknown and duplicate keys dropped. */
export function normalizeLayout(l: DashboardLayout): DashboardLayout {
  const seen = new Set<string>();
  const order = l.order.filter((k) => !seen.has(k) && seen.add(k));
  const hidden = new Set(l.hidden.filter((k) => order.includes(k)));
  for (const w of WIDGETS) {
    if (!seen.has(w)) {
      order.push(w);
      hidden.add(w);
    }
  }
  const kpis = [...new Set(l.kpis)];
  return { kpis: kpis.length ? kpis : [...DEFAULT_KPIS], order, hidden: [...hidden] };
}

export type LayoutError = "last-kpi";

/** Shows or hides a KPI; the last one cannot be removed (« Gardez au moins un indicateur »). */
export function toggleKpi(l: DashboardLayout, key: KpiKey): DashboardLayout | LayoutError {
  if (l.kpis.includes(key)) {
    if (l.kpis.length === 1) return "last-kpi";
    return { ...l, kpis: l.kpis.filter((k) => k !== key) };
  }
  return { ...l, kpis: [...l.kpis, key] };
}

export function moveKpi(l: DashboardLayout, key: KpiKey, delta: -1 | 1): DashboardLayout {
  return { ...l, kpis: move(l.kpis, key, delta) };
}

function move<T>(list: readonly T[], item: T, delta: -1 | 1): T[] {
  const i = list.indexOf(item);
  const j = i + delta;
  if (i < 0 || j < 0 || j >= list.length) return [...list];
  const out = [...list];
  [out[i], out[j]] = [out[j]!, out[i]!];
  return out;
}

/** Moves a widget among the visible ones (hidden widgets keep their place). */
export function moveWidget(l: DashboardLayout, key: string, delta: -1 | 1): DashboardLayout {
  const visible = l.order.filter((k) => !l.hidden.includes(k));
  const i = visible.indexOf(key);
  const other = visible[i + delta];
  if (i < 0 || !other) return l;
  return { ...l, order: swap(l.order, key, other) };
}

function swap(list: readonly string[], a: string, b: string): string[] {
  const out = [...list];
  const i = out.indexOf(a);
  const j = out.indexOf(b);
  out[i] = b;
  out[j] = a;
  return out;
}

export function setWidgetHidden(l: DashboardLayout, key: string, hidden: boolean): DashboardLayout {
  const h = new Set(l.hidden);
  if (hidden) h.add(key);
  else h.delete(key);
  return { ...l, hidden: [...h] };
}

/** A pinned analysis goes to the top of the dashboard. */
export function pinAnalysis(l: DashboardLayout, id: string): DashboardLayout {
  const key = `pin:${id}`;
  return { ...l, order: [key, ...l.order.filter((k) => k !== key)], hidden: l.hidden.filter((k) => k !== key) };
}

export function unpinAnalysis(l: DashboardLayout, id: string): DashboardLayout {
  const key = `pin:${id}`;
  return { ...l, order: l.order.filter((k) => k !== key), hidden: l.hidden.filter((k) => k !== key) };
}

/** Default widgets, order and KPIs; pinned analyses stay pinned (they are saved analyses, not layout). */
export function resetLayout(pinned: readonly string[]): DashboardLayout {
  return { ...DEFAULT_DASHBOARD, order: [...pinned.map((id) => `pin:${id}`), ...DEFAULT_ORDER] };
}
