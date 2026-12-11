/**
 * Commitments (spec §12): loans, personal debts, receivables, instalment
 * purchases. Pure, client-safe.
 *
 * - Rates are integers: percent × 10 000 (6,25 % = 62 500). A loan's terms
 *   are effective-dated (fixed rate, or a reference + margin); the reference
 *   (Prime) has its own history, entered and confirmed by the user — never
 *   fetched. An unknown rate is null, never 0.
 * - No amortisation engine (V1): the outstanding of reference is what the
 *   institution or the person declares; the estimate is the latest active
 *   declaration plus the principal movements recorded after it. Before the
 *   first declaration the movements count only when they reproduce it —
 *   otherwise the history is incomplete and the outstanding is unknown. A
 *   reconciliation stores the declared figure and its gap with the estimate
 *   (with a reason); it never invents a repayment or an expense.
 */
import { MoneySum, mulDiv } from "./money";
import { type IsoDate, compareDates } from "./dates";

export const RATE_SCALE = 10_000;

/** "6,25" → 62 500 (percent × 10 000); up to 4 decimals, −100…100 %; null when invalid. */
export function parseRate(input: string): number | null {
  const s = input.trim().replace(/\s|%/g, "").replace(",", ".");
  const m = /^(-?)(\d{1,3})(?:\.(\d{1,4}))?$/.exec(s);
  if (!m) return null;
  const v = Number(m[2]) * RATE_SCALE + Number((m[3] ?? "").padEnd(4, "0"));
  if (v > 100 * RATE_SCALE) return null;
  return m[1] ? -v : v;
}

export function formatRate(rate: number, locale: string): string {
  const n = new Intl.NumberFormat(locale, { maximumFractionDigits: 4 }).format(rate / RATE_SCALE);
  return locale.startsWith("fr") ? `${n} %` : `${n}%`;
}

export type RateKind = "fixed" | "variable";
export type Reference = "prime";

export interface RateTerms {
  effectiveDate: IsoDate;
  kind: RateKind;
  fixedRate: number | null;
  margin: number | null;
  reference: Reference | null;
}

export interface ReferenceRate {
  reference: Reference;
  effectiveDate: IsoDate;
  rate: number;
}

function latestAt<T extends { effectiveDate: IsoDate }>(rows: readonly T[], date: IsoDate): T | null {
  let best: T | null = null;
  for (const r of rows) {
    if (compareDates(r.effectiveDate, date) > 0) continue;
    if (!best || compareDates(r.effectiveDate, best.effectiveDate) > 0) best = r;
  }
  return best;
}

export interface EffectiveRate {
  rate: number | null;
  kind: RateKind | null;
  reference: number | null;
  margin: number | null;
  termsFrom: IsoDate | null;
  referenceFrom: IsoDate | null;
}

export function effectiveRate(terms: readonly RateTerms[], refs: readonly ReferenceRate[], date: IsoDate): EffectiveRate {
  const t = latestAt(terms, date);
  if (!t) return { rate: null, kind: null, reference: null, margin: null, termsFrom: null, referenceFrom: null };
  if (t.kind === "fixed") return { rate: t.fixedRate, kind: "fixed", reference: null, margin: null, termsFrom: t.effectiveDate, referenceFrom: null };
  const r = latestAt(
    refs.filter((x) => x.reference === t.reference),
    date,
  );
  return {
    rate: r && t.margin !== null ? r.rate + t.margin : null,
    kind: "variable",
    reference: r?.rate ?? null,
    margin: t.margin,
    termsFrom: t.effectiveDate,
    referenceFrom: r?.effectiveDate ?? null,
  };
}

/** Effective rate of each variable loan before and after a new reference value, from its date. */
export function rateChangePreview(
  loans: readonly { id: string; terms: readonly RateTerms[] }[],
  refs: readonly ReferenceRate[],
  next: ReferenceRate,
): { id: string; before: number | null; after: number | null }[] {
  const out: { id: string; before: number | null; after: number | null }[] = [];
  for (const l of loans) {
    const t = latestAt(l.terms, next.effectiveDate);
    if (!t || t.kind !== "variable" || t.reference !== next.reference) continue;
    out.push({ id: l.id, before: effectiveRate(l.terms, refs, next.effectiveDate).rate, after: effectiveRate(l.terms, [...refs, next], next.effectiveDate).rate });
  }
  return out;
}

/** One month of interest at this rate (estimate for projections only): outstanding × rate / 12. */
export function monthlyInterestEstimate(outstanding: number, rate: number | null): number | null {
  if (rate === null) return null;
  return mulDiv(outstanding, rate, 100 * RATE_SCALE * 12);
}

export interface DeclaredOutstanding {
  id: string;
  date: IsoDate;
  amount: number;
  supersededBy: string | null;
}

export interface PrincipalMovement {
  date: IsoDate;
  /** Signed agorot: + the commitment grows, − it shrinks. */
  amount: number;
}

export interface Outstanding {
  amount: number | null;
  basis: "declared" | "movements" | "unknown";
  from: { date: IsoDate; amount: number } | null;
  /** Movements counted after the declaration (or all of them). */
  after: number;
  /**
   * Unknown because the recorded history does not reach back to the date: it starts with a declaration made later
   * (`firstDeclared`), or holds repayments with nothing they repay (null).
   */
  incomplete?: { firstDeclared: IsoDate | null };
  /**
   * Confirmed payments attached to the loan whose split is unknown, made after the figure's base (D-044): none of
   * their amount is taken off — the part that repaid principal is not known — so the figure is an upper bound, by at
   * most `amount`. A payment made on or before a declaration is contained in it and never listed here.
   */
  unallocated?: { count: number; amount: number };
}

/** A confirmed payment of a loan whose principal / interest / fees split is not known yet (a pending statement line). */
export interface UnallocatedPayment {
  date: IsoDate;
  amount: number;
}

export function outstandingAt(declared: readonly DeclaredOutstanding[], moves: readonly PrincipalMovement[], date: IsoDate, payments: readonly UnallocatedPayment[] = []): Outstanding {
  const out = knownOutstanding(declared, moves, date);
  if (out.amount === null) return out;
  const since = payments.filter((p) => compareDates(p.date, date) <= 0 && (!out.from || compareDates(p.date, out.from.date) > 0));
  return since.length ? { ...out, unallocated: { count: since.length, amount: since.reduce((s, p) => s + p.amount, 0) } } : out;
}

function knownOutstanding(declared: readonly DeclaredOutstanding[], moves: readonly PrincipalMovement[], date: IsoDate): Outstanding {
  let base: DeclaredOutstanding | null = null;
  for (const d of declared) {
    if (d.supersededBy || compareDates(d.date, date) > 0) continue;
    if (!base || compareDates(d.date, base.date) > 0) base = d;
  }
  const sum = new MoneySum();
  let after = 0;
  for (const m of moves) {
    if (compareDates(m.date, date) > 0) continue;
    if (base && compareDates(m.date, base.date) <= 0) continue;
    sum.add(m.amount);
    after++;
  }
  if (base) return { amount: sum.add(base.amount).value(), basis: "declared", from: { date: base.date, amount: base.amount }, after };
  if (after === 0) return { amount: null, basis: "unknown", from: null, after: 0 };
  // No declaration applies yet. The movements alone say what is owed only when they are the whole story: recorded
  // repayments of a loan declared later are not a ledger, and their sum is not a balance (never a negative one).
  const first = firstDeclaration(declared);
  if (first) {
    const until = new MoneySum();
    for (const m of moves) if (compareDates(m.date, first.date) <= 0) until.add(m.amount);
    if (until.value() !== first.amount) return { amount: null, basis: "unknown", from: null, after: 0, incomplete: { firstDeclared: first.date } };
  } else if (sum.value() < 0) return { amount: null, basis: "unknown", from: null, after: 0, incomplete: { firstDeclared: null } };
  return { amount: sum.value(), basis: "movements", from: null, after };
}

function firstDeclaration(declared: readonly DeclaredOutstanding[]): DeclaredOutstanding | null {
  let first: DeclaredOutstanding | null = null;
  for (const d of declared) if (!d.supersededBy && (!first || compareDates(d.date, first.date) < 0)) first = d;
  return first;
}

/** Institution's (or person's) figure vs the estimate: the gap is kept, and explained when there is one. */
export function reconcile(estimate: number | null, declared: number, reason: string): { gap: number | null; needsReason: boolean; ok: boolean } {
  if (estimate === null) return { gap: null, needsReason: false, ok: true };
  const gap = declared - estimate;
  const needsReason = gap !== 0;
  return { gap, needsReason, ok: !needsReason || reason.trim().length > 0 };
}

export function checkRepayment(outstanding: number | null, amount: number): "ok" | "exceeds" {
  return outstanding !== null && amount > outstanding ? "exceeds" : "ok";
}

export interface ScheduleSettlement {
  id: string;
  date: IsoDate | null;
  amount: number;
  status: "expected" | "confirmed";
}

export type InstallmentState = "settled" | "due" | "future" | "unknown";

export function installmentSchedule(settlements: readonly ScheduleSettlement[], today: IsoDate) {
  const sorted = [...settlements].sort((a, b) => (a.date === null ? 1 : b.date === null ? -1 : compareDates(a.date, b.date)) || a.id.localeCompare(b.id));
  const settled = new MoneySum();
  const outstanding = new MoneySum();
  const lines = sorted.map((s, i) => {
    const state: InstallmentState =
      s.status === "confirmed" ? "settled" : s.date === null ? "unknown" : compareDates(s.date, today) <= 0 ? "due" : "future";
    (state === "settled" ? settled : outstanding).add(s.amount);
    return { index: i + 1, id: s.id, date: s.date, amount: s.amount, state };
  });
  return { lines, count: lines.length, settled: settled.value(), outstanding: outstanding.value() };
}

/**
 * What the imported statements say of an instalment plan (REAL-012): its contractual number of instalments and the
 * ones they show. `partial`: the recorded schedule is shorter than the plan — the missing instalments predate the
 * statements; they are neither invented nor counted as verified.
 */
export function installmentEvidence(lines: readonly { k: number | null; n: number | null }[], recorded: number): { planned: number; documented: number[]; partial: boolean } | null {
  const named = lines.filter((l): l is { k: number; n: number } => l.k !== null && l.n !== null && l.n >= l.k && l.k >= 1);
  if (!named.length) return null;
  const planned = Math.max(...named.map((l) => l.n));
  return { planned, documented: [...new Set(named.map((l) => l.k))].sort((a, b) => a - b), partial: recorded < planned };
}

/** The labels an instalment purchase was named with when created without a name (any language of the app). */
const SYSTEM_INSTALLMENT = /^(Achat en plusieurs fois|Instalment purchase|Installment purchase|רכישה בתשלומים) · (\d{4}-\d{2}-\d{2})$/;

/**
 * QA11-08 — a commitment name generated by the system (« Achat en plusieurs
 * fois · 2027-01-10 », written in the language used at entry) is rendered in
 * the language of the screen or report: `label · date`. A name the user typed
 * is returned unchanged (never translated). Stored names and frozen
 * snapshots are not rewritten.
 */
export function commitmentDisplayName(name: string, label: string, formatDate: (iso: string) => string): { text: string; system: boolean } {
  const m = SYSTEM_INSTALLMENT.exec(name);
  return m ? { text: `${label} · ${formatDate(m[2]!)}`, system: true } : { text: name, system: false };
}

/** The label of an instalment purchase named by the system, per language (the quick-add kind label; a test keeps them equal). */
export const SYSTEM_INSTALLMENT_LABEL: Readonly<Record<"fr" | "en" | "he", string>> = { fr: "Achat en plusieurs fois", en: "Instalment purchase", he: "רכישה בתשלומים" };

/**
 * QA11-08 (follow-up) — the name of a commitment as any screen or report
 * shows it: a name generated by the system (stored, and frozen in snapshots,
 * in the language used at entry) in the language asked for; any other name
 * exactly as typed. One function for every place a commitment name appears.
 */
export function commitmentLabel(name: string, locale: "fr" | "en" | "he"): string {
  const tag = locale === "he" ? "he-IL" : locale === "fr" ? "fr-FR" : "en-GB";
  const fmt = (iso: string) => new Intl.DateTimeFormat(tag, { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(new Date(`${iso}T00:00:00Z`));
  return commitmentDisplayName(name, SYSTEM_INSTALLMENT_LABEL[locale], fmt).text;
}
