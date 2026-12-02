/**
 * Shopping list pricing and basket optimisation (spec §19, DECISIONS D-016).
 * Client-safe, pure, deterministic. No route, distance or travel cost (V1).
 *
 * - An item is a product (quantity in its own unit) or a group of equivalent
 *   products (quantity in the group's measure: pieces, kg or L). A group is
 *   priced by its cheapest *basket* — whole packages covering the quantity —
 *   not by the cheapest price per litre (spec §16.5).
 * - A missing or stale price is never 0: the item is missing at that store,
 *   with its reason.
 * - Modes: `single` (one store), `balanced` (DEFAULT: at most `maxStores`,
 *   each extra store must save at least `minSaving`) and `lowest` (each item
 *   at its cheapest store, no store limit).
 * - Exact: `balanced` / `single` enumerate every store subset within the
 *   limit and minimise, lexicographically, (items not covered, cost +
 *   minSaving × (stores − 1), stores, − favourites, store order). Verified
 *   against a brute force over every item→store assignment.
 */

import { type Agorot, mulDiv } from "./money";
import { type ProductMeasure, type PricePer, type PromoExclusion, type ReferenceConfig, type ReferencePrice, type Observation, referencePrice } from "./prices";

export type ShoppingTarget =
  | { kind: "product"; productId: string; quantityMilli: number }
  | { kind: "group"; productIds: string[]; per: PricePer; quantityMilli: number };

export type MissingReason = Extract<ReferencePrice, { unitPrice: null }>["reason"] | "incompatible";

export type ItemQuote =
  | {
      cost: Agorot;
      productId: string;
      /** Whole packages bought (a weighed product: null, its weight is the quantity). */
      packages: number | null;
      unitPrice: Agorot;
      source: Extract<ReferencePrice, { source: string }>["source"];
      date: string;
      freshness: Extract<ReferencePrice, { source: string }>["freshness"];
      promoSkipped?: PromoExclusion;
    }
  | { cost: null; reasons: Record<string, MissingReason> };

/** What one package holds in `per` (milli-units), or null when it cannot be compared. */
function packageContent(m: ProductMeasure, per: PricePer): number | null {
  if (m.unit === "kg") return null;
  if (per === "unit") return 1000;
  return m.contentUnit === per && m.contentMilli ? m.contentMilli : null;
}

/**
 * The cost of an item at one store. `obs` = that store's observations of the
 * item's products; `products` = their measures.
 */
export function quoteItem(t: ShoppingTarget, obs: readonly Observation[], products: ReadonlyMap<string, ProductMeasure>, cfg: Omit<ReferenceConfig, "quantityMilli">): ItemQuote {
  const ids = t.kind === "product" ? [t.productId] : t.productIds;
  const per: PricePer | null = t.kind === "group" ? t.per : null;
  const reasons: Record<string, MissingReason> = {};
  let best: Extract<ItemQuote, { cost: number }> | null = null;
  let bestOver = 0;
  for (const id of ids) {
    const m = products.get(id);
    if (!m) {
      reasons[id] = "never-seen";
      continue;
    }
    // weighed: the quantity itself; else whole packages covering it
    const weighed = m.unit === "kg" && (per === null || per === "kg");
    const content = weighed ? null : per === null ? 1000 : packageContent(m, per);
    if (!weighed && content === null) {
      reasons[id] = "incompatible";
      continue;
    }
    const packages = weighed ? null : Math.ceil(t.quantityMilli / content!);
    const bought = weighed ? t.quantityMilli : packages! * 1000;
    const ref = referencePrice(
      obs.filter((o) => o.productId === id),
      { ...cfg, quantityMilli: bought },
    );
    if (ref.unitPrice === null) {
      reasons[id] = ref.reason;
      continue;
    }
    const cost = weighed ? mulDiv(ref.unitPrice, t.quantityMilli, 1000) : ref.unitPrice * packages!;
    const over = weighed ? 0 : packages! * content! - t.quantityMilli;
    if (!best || cost < best.cost || (cost === best.cost && over < bestOver)) {
      best = { cost, productId: id, packages, unitPrice: ref.unitPrice, source: ref.source, date: ref.date, freshness: ref.freshness, ...(ref.promoSkipped ? { promoSkipped: ref.promoSkipped } : {}) };
      bestOver = over;
    }
  }
  return best ?? { cost: null, reasons };
}

export const SHOPPING_MODES = ["single", "balanced", "lowest"] as const;
export type ShoppingMode = (typeof SHOPPING_MODES)[number];

export interface OptimizeInput {
  /** Candidate stores, in display order (excluded stores already removed). */
  stores: string[];
  /** quotes[item][store]: a cost, or null when that store has no usable price. */
  quotes: ({ cost: Agorot } | null)[][];
  mode: ShoppingMode;
  maxStores: number;
  /** Saving (agorot) an extra store must bring (balanced). */
  minSaving: Agorot;
  favorites: string[];
}

export interface Plan {
  mode: ShoppingMode;
  /** Stores used, in input order. */
  stores: string[];
  /** Store of each item, null = not priced anywhere in the plan. */
  assignment: (string | null)[];
  /** Cost of each item in the plan, null = missing (never 0). */
  costs: (Agorot | null)[];
  /** Sum of the known costs (a subtotal when incomplete). */
  total: Agorot;
  covered: number;
  complete: boolean;
  missing: number[];
  byStore: { storeId: string; total: Agorot; count: number }[];
  /** The search was limited to the stores that price the most items. */
  truncated: boolean;
}

/** Subsets enumerated at most (beyond, the least useful stores are left out). */
const SUBSET_LIMIT = 20_000;

function assign(input: OptimizeInput, subset: readonly number[]) {
  const fav = new Set(input.favorites);
  return input.quotes.map((row) => {
    let best: number | null = null;
    for (const j of subset) {
      const q = row[j];
      if (!q) continue;
      const b = best === null ? null : row[best]!;
      if (!b || q.cost < b.cost || (q.cost === b.cost && fav.has(input.stores[j]!) && !fav.has(input.stores[best!]!))) best = j;
    }
    return best;
  });
}

function toPlan(input: OptimizeInput, picks: (number | null)[], truncated: boolean): Plan {
  const costs = picks.map((j, i) => (j === null ? null : input.quotes[i]![j]!.cost));
  const used = [...new Set(picks.filter((j): j is number => j !== null))].sort((a, b) => a - b);
  const missing = picks.flatMap((j, i) => (j === null ? [i] : []));
  return {
    mode: input.mode,
    stores: used.map((j) => input.stores[j]!),
    assignment: picks.map((j) => (j === null ? null : input.stores[j]!)),
    costs,
    total: costs.reduce<number>((s, c) => s + (c ?? 0), 0),
    covered: picks.length - missing.length,
    complete: missing.length === 0,
    missing,
    byStore: used.map((j) => ({
      storeId: input.stores[j]!,
      total: picks.reduce<number>((s, p, i) => s + (p === j ? costs[i]! : 0), 0),
      count: picks.filter((p) => p === j).length,
    })),
    truncated,
  };
}

function* subsets(n: number, k: number, start = 0, acc: number[] = []): Generator<number[]> {
  if (acc.length > 0) yield acc;
  if (acc.length === k) return;
  for (let j = start; j < n; j++) yield* subsets(n, k, j + 1, [...acc, j]);
}

const choose = (n: number, k: number) => {
  let total = 0;
  let c = 1;
  for (let i = 1; i <= Math.min(k, n); i++) {
    c = (c * (n - i + 1)) / i;
    total += c;
  }
  return total;
};

export function optimize(input: OptimizeInput): Plan {
  const n = input.stores.length;
  const all = Array.from({ length: n }, (_, j) => j);
  if (input.mode === "lowest") return toPlan(input, assign(input, all), false);
  const k = input.mode === "single" ? 1 : Math.max(1, input.maxStores);
  const penalty = input.mode === "single" ? 0 : input.minSaving;
  const fav = new Set(input.favorites);

  // keep the search exact within a bound: least useful stores left out first (deterministic)
  let candidates = all;
  let truncated = false;
  if (choose(n, k) > SUBSET_LIMIT) {
    const useful = all
      .map((j) => ({ j, covered: input.quotes.filter((r) => r[j]).length, sum: input.quotes.reduce((s, r) => s + (r[j]?.cost ?? 0), 0), fav: fav.has(input.stores[j]!) }))
      .sort((a, b) => b.covered - a.covered || Number(b.fav) - Number(a.fav) || a.sum - b.sum || a.j - b.j);
    let m = n;
    while (m > k && choose(m, k) > SUBSET_LIMIT) m--;
    candidates = useful.slice(0, m).map((x) => x.j).sort((a, b) => a - b);
    truncated = true;
  }

  let best: { picks: (number | null)[]; key: number[] } | null = null;
  for (const sub of subsets(candidates.length, k)) {
    const picks = assign(input, sub.map((i) => candidates[i]!));
    const used = [...new Set(picks.filter((j): j is number => j !== null))].sort((a, b) => a - b);
    const uncovered = picks.filter((j) => j === null).length;
    const cost = picks.reduce<number>((s, j, i) => s + (j === null ? 0 : input.quotes[i]![j]!.cost), 0);
    const key = [uncovered, cost + penalty * Math.max(0, used.length - 1), used.length, -used.filter((j) => fav.has(input.stores[j]!)).length, ...used];
    if (!best || lexLess(key, best.key)) best = { picks, key };
  }
  return toPlan(input, best?.picks ?? input.quotes.map(() => null), truncated);
}

function lexLess(a: number[], b: number[]): boolean {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i] ?? -Infinity;
    const y = b[i] ?? -Infinity;
    if (x !== y) return x < y;
  }
  return false;
}

/** Each store's basket on its own: complete ones first by cost, then the most complete. */
export function storeBaskets(input: OptimizeInput) {
  return input.stores
    .map((storeId, j) => {
      const missing = input.quotes.flatMap((r, i) => (r[j] ? [] : [i]));
      return { storeId, j, complete: missing.length === 0, covered: input.quotes.length - missing.length, missing, total: input.quotes.reduce((s, r) => s + (r[j]?.cost ?? 0), 0) };
    })
    .sort((a, b) => b.covered - a.covered || a.total - b.total || a.j - b.j)
    .map((x) => ({ storeId: x.storeId, complete: x.complete, covered: x.covered, missing: x.missing, total: x.total }));
}

/** Plans compared on the items every one of them prices (identified), never on unequal baskets. */
export function compareOnCommon(plans: readonly Plan[]) {
  const n = plans[0]?.costs.length ?? 0;
  const common = Array.from({ length: n }, (_, i) => i).filter((i) => plans.every((p) => p.costs[i] !== null));
  return { common, costs: plans.map((p) => common.reduce((s, i) => s + p.costs[i]!, 0)) };
}
