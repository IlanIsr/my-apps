/**
 * « À vérifier » — centralised data quality (spec §32, design `reviewItems`).
 * No global score: each point stands for itself, with a severity, a
 * category, the months it concerns and a link to where it is fixed.
 *
 * Acknowledging a point means « je sais, je ne corrige pas maintenant »: it
 * leaves the counters but stays listed, and the information is still not
 * complete (a closing says so). An acknowledgement covers the exact content
 * it was given for (`fingerprint`): when the point changes, it opens again.
 * Critical accounting inconsistencies cannot be acknowledged — only fixed.
 *
 * Pure and client-safe.
 */
import type { Agorot } from "./money";

export type ReviewSeverity = "critical" | "warning" | "info";

export const REVIEW_CATEGORIES = ["finance", "accounting", "closing", "recon", "missing", "balances", "debts", "recurring", "dupes", "receipts", "reimb", "products"] as const;
export type ReviewCategory = (typeof REVIEW_CATEGORIES)[number];

export const QUALITY_KINDS = [
  "negative-projection",
  "budget-over",
  "unresolved-lines",
  "receipt-mismatch",
  "card-bill-residual",
  "stale-closing",
  "deferred-lines",
  "missing-statements",
  "undetermined-statements",
  "undated-settlements",
  "balance-never",
  "balance-old",
  "commitment-unconfirmed",
  "awaiting-occurrence",
  "possible-duplicate",
  "receipt-orphan",
  "receipt-draft",
  "pending-refund",
  "product-duplicates",
] as const;
export type QualityKind = (typeof QUALITY_KINDS)[number];

export const SEVERITY_OF: Record<QualityKind, ReviewSeverity> = {
  "negative-projection": "critical",
  "budget-over": "warning",
  "unresolved-lines": "critical",
  "receipt-mismatch": "critical",
  "card-bill-residual": "warning",
  "stale-closing": "warning",
  "deferred-lines": "warning",
  "missing-statements": "warning",
  "undetermined-statements": "info",
  "undated-settlements": "info",
  "balance-never": "warning",
  "balance-old": "warning",
  "commitment-unconfirmed": "warning",
  "awaiting-occurrence": "warning",
  "possible-duplicate": "warning",
  "receipt-orphan": "info",
  "receipt-draft": "info",
  "pending-refund": "info",
  "product-duplicates": "info",
};

export const CATEGORY_OF: Record<QualityKind, ReviewCategory> = {
  "negative-projection": "finance",
  "budget-over": "finance",
  "unresolved-lines": "accounting",
  "receipt-mismatch": "accounting",
  "card-bill-residual": "accounting",
  "stale-closing": "closing",
  "deferred-lines": "recon",
  "missing-statements": "missing",
  "undetermined-statements": "missing",
  "undated-settlements": "missing",
  "balance-never": "balances",
  "balance-old": "balances",
  "commitment-unconfirmed": "debts",
  "awaiting-occurrence": "recurring",
  "possible-duplicate": "dupes",
  "receipt-orphan": "receipts",
  "receipt-draft": "receipts",
  "pending-refund": "reimb",
  "product-duplicates": "products",
};

export interface QualityItem {
  /** Stable identity (kind + subject ids), used by acknowledgements. */
  key: string;
  kind: QualityKind;
  severity: ReviewSeverity;
  category: ReviewCategory;
  /** Months whose figures the point concerns (YYYY-MM; empty = not tied to a month). */
  months: string[];
  /** A name (account, rule, merchant, source) — never free text typed elsewhere. */
  subject: string | null;
  count: number | null;
  amount: Agorot | null;
  date: string | null;
  href: string;
  /** What exactly the point says; an acknowledgement covers this content only. */
  fingerprint: string;
  ackable: boolean;
  /** The account, card or statement the point is about, for display (REAL-027) — never part of the fingerprint. */
  context: string | null;
  /** A card debit's unexplained part, read against the card's statement (REAL-028) — display only, like `context`. */
  parts: ResidualParts | null;
}

/**
 * REAL-028 — what an unexplained part of a card debit is made of, from the card's own statement:
 * - `pending`: statement lines of that debit day still waiting for a decision (their net: purchases add, credits
 *   subtract) — identified, not processed yet;
 * - `unlisted`: the rest, which that statement does not list at all (instalments of a plan begun before the imported
 *   history, another card debited with it, a fee) — nothing to match it with.
 * Nothing is created from either part.
 */
export interface ResidualParts {
  pending: { count: number; amount: Agorot } | null;
  unlisted: Agorot;
}

export function residualParts(residual: Agorot, pending: { count: number; net: Agorot }): ResidualParts {
  return pending.count > 0 ? { pending: { count: pending.count, amount: pending.net }, unlisted: residual - pending.net } : { pending: null, unlisted: residual };
}

export type QualityDraft = Omit<QualityItem, "severity" | "category" | "fingerprint" | "ackable" | "subject" | "count" | "amount" | "date" | "months" | "context" | "parts"> &
  Partial<Pick<QualityItem, "subject" | "count" | "amount" | "date" | "months" | "context" | "parts">>;

/** Fills severity, category, fingerprint and whether it can be acknowledged. */
export function qualityItem(d: QualityDraft): QualityItem {
  const severity = SEVERITY_OF[d.kind];
  const category = CATEGORY_OF[d.kind];
  const months = [...new Set(d.months ?? [])].sort();
  const subject = d.subject ?? null;
  const count = d.count ?? null;
  const amount = d.amount ?? null;
  const date = d.date ?? null;
  return {
    key: d.key,
    kind: d.kind,
    severity,
    category,
    months,
    subject,
    count,
    amount,
    date,
    href: d.href,
    fingerprint: [d.kind, months.join(","), subject ?? "", count ?? "", amount ?? "", date ?? ""].join("|"),
    ackable: !(severity === "critical" && category === "accounting"),
    context: d.context ?? null,
    parts: d.parts ?? null,
  };
}

export interface ReviewAck {
  itemKey: string;
  fingerprint: string;
  note: string | null;
  ackedAt: string;
}

/** Splits items into open and acknowledged (an acknowledgement of other content does not count). */
export function splitAcknowledged(items: readonly QualityItem[], acks: readonly ReviewAck[]): { open: QualityItem[]; acknowledged: (QualityItem & { ack: ReviewAck })[] } {
  const byKey = new Map(acks.map((a) => [a.itemKey, a]));
  const open: QualityItem[] = [];
  const acknowledged: (QualityItem & { ack: ReviewAck })[] = [];
  for (const i of items) {
    const a = byKey.get(i.key);
    if (a && a.fingerprint === i.fingerprint && i.ackable) acknowledged.push({ ...i, ack: a });
    else open.push(i);
  }
  return { open, acknowledged };
}

const RANK: Record<ReviewSeverity, number> = { critical: 0, warning: 1, info: 2 };

/** When a point is about: its date, else the last of its months (empty = not tied to a time). */
const when = (i: QualityItem) => i.date ?? i.months.at(-1) ?? "";

/**
 * Most severe first, then by category order; inside a group the latest period first, then the source, then the key
 * (REAL-027: the same order on every load, and neighbours that differ by their period sit together).
 */
export function sortItems<T extends QualityItem>(items: readonly T[]): T[] {
  return [...items].sort(
    (a, b) =>
      RANK[a.severity] - RANK[b.severity] ||
      REVIEW_CATEGORIES.indexOf(a.category) - REVIEW_CATEGORIES.indexOf(b.category) ||
      when(b).slice(0, 7).localeCompare(when(a).slice(0, 7)) ||
      when(b).localeCompare(when(a)) ||
      (a.subject ?? a.context ?? "").localeCompare(b.subject ?? b.context ?? "") ||
      a.key.localeCompare(b.key),
  );
}

export function countBySeverity(items: readonly QualityItem[]): Record<ReviewSeverity, number> {
  return {
    critical: items.filter((i) => i.severity === "critical").length,
    warning: items.filter((i) => i.severity === "warning").length,
    info: items.filter((i) => i.severity === "info").length,
  };
}

/** The header count: open critical points and warnings. */
export function headerCount(open: readonly QualityItem[]): number {
  return open.filter((i) => i.severity !== "info").length;
}
