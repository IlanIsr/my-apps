/**
 * The frozen closing snapshot (spec §35–§36, IMPLEMENTATION_REFERENCE §3):
 * everything a monthly report shows, computed once by the canonical engines
 * at confirmation and never recomputed. Versioned (`schema`). Names are
 * stored as they were (a later rename never alters a report); default
 * category names are stored as their key so each report language words them.
 *
 * The SHA-256 of `canonicalJson(snapshot)` identifies a closing's content:
 * a revalidation that finds the same content confirms the revision in force
 * instead of creating a new one (idempotence).
 *
 * Pure and client-safe.
 */
import type { FreshnessStatus, MonthEndBasis, MonthEndReliability } from "./balances";
import type { ClosingWarning } from "./closing";
import type { Agorot } from "./money";
import type { MissingInput } from "./projection/engine";

/**
 * Schema 2 (D-025): month-end balances carry their basis (declared for the
 * last day, estimated, unknown) and reliability; debts and loans their
 * freshness. Schema-1 snapshots stay valid and are rendered as they were.
 */
export const SNAPSHOT_SCHEMA = "expenses.closing/2" as const;
export type SnapshotSchema = "expenses.closing/1" | typeof SNAPSHOT_SCHEMA;

export interface AccountLine {
  name: string;
  type: string;
  liquid: boolean;
  /** The declaration the month-end value rests on (schema 1: the latest declaration on or before the month end). */
  declared: { amount: Agorot; date: string } | null;
  /** Schema 2: declared for the last day, estimated from an earlier declaration, or unknown. */
  basis?: MonthEndBasis;
  /** Schema 2: the month-end value (null = unknown). */
  amount?: Agorot | null;
  reliability?: MonthEndReliability;
  /** Days between the declaration and the month end. */
  ageDays?: number | null;
}

export interface Named {
  /** Default category key (translated by each report language) — null when the user named it. */
  key: string | null;
  name: string | null;
}

export interface CategoryLine extends Named {
  id: string;
  amount: Agorot;
  previous: Agorot | null;
  children: (Named & { id: string; amount: Agorot; previous: Agorot | null })[];
}

export interface ClosingSnapshot {
  schema: SnapshotSchema;
  month: string;
  period: { from: string; to: string };
  currency: "ILS";
  historyStart: string | null;
  /** Three separate indicators (never merged): statement coverage, reconciliation completeness, financial validation. */
  indicators: {
    coverage: { ratio: number | null; missing: number; unknown: number };
    reconciliation: { unresolvedLines: number; unreconciled: number; unreconciledAmount: Agorot; billResiduals: number };
    validation: "reconciled" | "limited";
  };
  figures: {
    income: Agorot;
    gross: Agorot;
    refunds: Agorot;
    reimbursements: Agorot;
    net: Agorot;
    thirdParty: Agorot;
    purchases: number;
    principal: Agorot;
    interest: Agorot;
    fees: Agorot;
    /** income − net − loan principal (interest and fees are already expenses). */
    netFlow: Agorot;
    potentialSavings: Agorot;
    /** Σ(budget − spent) of the top-level budgets in force (null = no budget). */
    budgetBalance: Agorot | null;
  };
  /** The previous month, only when comparable (complete, sufficient coverage, inside the history). */
  previous: { month: string; net: Agorot; income: Agorot } | null;
  income: (Named & { amount: Agorot })[];
  categories: CategoryLine[];
  merchants: { name: string | null; amount: Agorot }[];
  /** Payments: `cash` | `bank` | `cibus` | `card` (named) | `method` (named) | `other`. */
  payments: { kind: string; name: string | null; amount: Agorot }[];
  nature: { fixed: Agorot; variable: Agorot; recurring: Agorot; oneOff: Agorot; personal: Agorot; thirdParty: Agorot };
  budgets: (Named & { categoryId: string; child: boolean; budgeted: Agorot; spent: Agorot; remaining: Agorot; previousRatio: number | null; over: boolean })[];
  envelopes: {
    name: string;
    allocation: Agorot;
    carriedIn: Agorot;
    spent: Agorot;
    rest: Agorot;
    toSavings: Agorot;
    carryOut: Agorot;
    released: Agorot;
    overspent: Agorot;
    deducted: Agorot;
    toReturn: Agorot;
  }[];
  savings: {
    potential: Agorot;
    /** General savings allocated (virtual: envelope closings and manual allocations), as of the month's end. */
    allocated: Agorot | null;
    actual: Agorot | null;
    /** Transfers recorded or imported into savings accounts during the month. */
    transfers: Agorot;
    /** Savings accounts at the month end (schema 2: `date` = the month end, `estimated` when one of them is not declared for that day). */
    declared: { amount: Agorot; date: string; estimated?: boolean } | null;
  };
  accounts: AccountLine[];
  /** Month-end position (schema 2: from the month-end balances; `estimated` = accounts whose value is an estimate). */
  position: { liquidity: Agorot | null; cash: Agorot | null; savings: Agorot | null; receivables: Agorot | null; debt: Agorot | null; net: Agorot | null; undeclared: number; estimated?: number };
  loans: { name: string; rate: number | null; outstanding: Agorot | null; outstandingDate: string | null; freshness?: FreshnessStatus; principal: Agorot; interest: Agorot; fees: Agorot; monthly: Agorot | null; end: string | null }[];
  /** Schema 2: `asOf` = the last confirmed outstanding, `freshness` against the configured thresholds (a stale value stays shown, as uncertain). */
  debts: { name: string; direction: "owe" | "owed"; outstanding: Agorot | null; asOf?: string | null; freshness?: FreshnessStatus; monthly: Agorot | null; end: string | null }[];
  installments: { name: string; total: Agorot; remaining: Agorot | null; end: string | null }[];
  projection: {
    asOf: string;
    scenario: string;
    start: Agorot | null;
    startComplete: boolean;
    income: Agorot;
    variable: Agorot | null;
    loans: Agorot;
    /** `unknown` (D-027): months of the horizon whose balance could not be computed; absent in earlier snapshots (derived, see `horizonNegatives`). */
    horizons: { months: number; end: Agorot | null; low: Agorot | null; lowMonth: string | null; negative: string[]; unknown?: string[] }[];
    missing: number;
    /** What is missing or assumed, item by item (D-027; absent in earlier snapshots, which only have the count). */
    missingInputs?: MissingInput[];
    endings: { name: string; date: string }[];
    reliability: string;
  } | null;
  /** Acknowledged warnings (the closing's limitations), as they were acknowledged. */
  limitations: (ClosingWarning & { at: string })[];
  /** Significant money changes of the month from the audit trail (at most 8). */
  adjustments: { at: string; entity: string; action: string; before: Agorot | null; after: Agorot | null; reason: string | null }[];
  notes: string | null;
  /** Why this revision was made (revalidation), as written. */
  reason: string | null;
}

/** JSON with sorted keys (stable across engines and insert orders). */
export function canonicalJson(v: unknown): string {
  if (v === null || typeof v !== "object") return JSON.stringify(v ?? null);
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(",")}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o)
    .filter((k) => o[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`)
    .join(",")}}`;
}

export interface SnapshotChange {
  /** What changed: `figure:<name>`, `category:<id>`, `budget:<id>`, `account:<name>`, `envelope:<name>`, `limitations`, `notes`, `projection`. */
  key: string;
  label: Named | null;
  before: Agorot | null;
  after: Agorot | null;
}

/** What differs between the snapshot in force and the data now (revalidation view). */
export function snapshotDiff(a: ClosingSnapshot, b: ClosingSnapshot): SnapshotChange[] {
  const out: SnapshotChange[] = [];
  const num = (key: string, label: Named | null, x: Agorot | null | undefined, y: Agorot | null | undefined) => {
    if ((x ?? null) !== (y ?? null)) out.push({ key, label, before: x ?? null, after: y ?? null });
  };
  for (const k of ["income", "gross", "refunds", "reimbursements", "net", "principal", "interest", "fees", "netFlow", "potentialSavings", "budgetBalance"] as const) num(`figure:${k}`, null, a.figures[k], b.figures[k]);
  const cats = new Map<string, { label: Named; x: Agorot | null; y: Agorot | null }>();
  for (const c of a.categories) for (const x of [c, ...c.children]) cats.set(x.id, { label: { key: x.key, name: x.name }, x: x.amount, y: null });
  for (const c of b.categories)
    for (const x of [c, ...c.children]) {
      const e = cats.get(x.id);
      cats.set(x.id, { label: { key: x.key, name: x.name }, x: e?.x ?? null, y: x.amount });
    }
  for (const [id, c] of cats) num(`category:${id}`, c.label, c.x, c.y);
  const accounts = new Map<string, { x: Agorot | null; y: Agorot | null }>();
  const valueOf = (x: AccountLine) => (x.basis ? (x.amount ?? null) : (x.declared?.amount ?? null));
  for (const x of a.accounts) accounts.set(x.name, { x: valueOf(x), y: null });
  for (const x of b.accounts) accounts.set(x.name, { x: accounts.get(x.name)?.x ?? null, y: valueOf(x) });
  for (const [name, c] of accounts) num(`account:${name}`, { key: null, name }, c.x, c.y);
  const env = new Map<string, { x: Agorot | null; y: Agorot | null }>();
  for (const e of a.envelopes) env.set(e.name, { x: e.rest, y: null });
  for (const e of b.envelopes) env.set(e.name, { x: env.get(e.name)?.x ?? null, y: e.rest });
  for (const [name, c] of env) num(`envelope:${name}`, { key: null, name }, c.x, c.y);
  if (canonicalJson(a.limitations.map((l) => l.fingerprint)) !== canonicalJson(b.limitations.map((l) => l.fingerprint))) out.push({ key: "limitations", label: null, before: a.limitations.length, after: b.limitations.length });
  if ((a.notes ?? "") !== (b.notes ?? "")) out.push({ key: "notes", label: null, before: null, after: null });
  if (canonicalJson(a.indicators) !== canonicalJson(b.indicators)) out.push({ key: "indicators", label: null, before: null, after: null });
  return out;
}

/**
 * The part of a snapshot that identifies the closing's content — what its
 * hash covers. The projection (computed as of the confirmation day), the
 * acknowledgement times, the revision reason and the audit excerpt
 * (history, not results) are left out: confirming the same month data
 * again on another day is the same closing.
 */
export function snapshotContent(s: ClosingSnapshot): string {
  return canonicalJson({ ...s, projection: null, reason: null, adjustments: null, limitations: s.limitations.map((l) => l.fingerprint).sort() });
}

/**
 * Negative periods of a report horizon (D-027): `some` (months listed),
 * `none` (every month computed), `partial` (none among the computed months,
 * others unknown) or `unknown` (nothing computable) — an empty list never
 * means « none » when the projection could not be computed. Snapshots frozen
 * before D-027 carry no `unknown`: an unknown horizon end then means the
 * projection was not computable there.
 */
export function horizonNegatives(h: NonNullable<ClosingSnapshot["projection"]>["horizons"][number]): { status: "none" | "some" | "partial" | "unknown"; months: string[]; unknownMonths: string[] } {
  const months = h.negative;
  if (h.unknown) {
    const total = h.months + 1;
    const status = months.length ? "some" : h.unknown.length >= total ? "unknown" : h.unknown.length ? "partial" : "none";
    return { status, months, unknownMonths: h.unknown };
  }
  if (months.length) return { status: "some", months, unknownMonths: [] };
  if (h.end === null) return { status: h.low === null ? "unknown" : "partial", months, unknownMonths: [] };
  return { status: "none", months, unknownMonths: [] };
}
