/**
 * The list of statement lines waiting for a decision, filtered (REAL-034): one set of filters, written in the URL,
 * read the same way by the list (which filters as the user types) and by a line's own screen (which needs the same
 * list to know the previous and the next line — REAL-037). Client-safe, pure.
 */
import { type IsoDate, compareDates, isIsoDate } from "../dates";
import { type Agorot, parseShekels } from "../money";
import { LINE_KINDS, type LineKind } from "./plan";

export interface PendingLine {
  id: string;
  date: IsoDate;
  amount: Agorot;
  description: string;
  sourceKey: string;
  kind: string;
  /** A card line: the day the card is debited for it (null / absent otherwise). */
  chargeDate?: IsoDate | null;
}

export interface PendingFilters {
  /** `acc:<id>` / `card:<id>`. */
  source: string | null;
  from: IsoDate | null;
  to: IsoDate | null;
  /** Text in the description (case and accents ignored). */
  q: string;
  /** Bounds on the amount without its sign, in agorot. */
  min: Agorot | null;
  max: Agorot | null;
  sign: "debit" | "credit" | null;
  /** The nature read from the statement (a guess until the line is decided). */
  kind: LineKind | null;
  /** The day the card is debited (REAL-028: the pending lines behind one card debit). */
  charge: IsoDate | null;
}

export const NO_PENDING_FILTER: PendingFilters = { source: null, from: null, to: null, q: "", min: null, max: null, sign: null, kind: null, charge: null };

export const fold = (s: string) => s.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();

export function activePendingFilters(f: PendingFilters): number {
  return [f.source, f.from, f.to, f.q.trim() || null, f.min, f.max, f.sign, f.kind, f.charge].filter((x) => x !== null).length;
}

/** Newest first; a stable order, so that « next » means the same thing on every screen. */
export function sortPending<T extends PendingLine>(lines: readonly T[]): T[] {
  return [...lines].sort((a, b) => compareDates(b.date, a.date) || a.id.localeCompare(b.id));
}

export function filterPending<T extends PendingLine>(lines: readonly T[], f: PendingFilters): T[] {
  const q = fold(f.q);
  return sortPending(lines).filter((l) => {
    const abs = Math.abs(l.amount);
    return (
      (!f.source || l.sourceKey === f.source) &&
      (!f.from || compareDates(l.date, f.from) >= 0) &&
      (!f.to || compareDates(l.date, f.to) <= 0) &&
      (!q || fold(l.description).includes(q)) &&
      (f.min === null || abs >= f.min) &&
      (f.max === null || abs <= f.max) &&
      (!f.sign || (f.sign === "debit" ? l.amount < 0 : l.amount > 0)) &&
      (!f.kind || l.kind === f.kind) &&
      (!f.charge || l.chargeDate === f.charge)
    );
  });
}

type Params = Record<string, string | string[] | undefined> | URLSearchParams;

export function parsePendingFilters(sp: Params): PendingFilters {
  const one = (k: string) => {
    const v = sp instanceof URLSearchParams ? sp.get(k) : sp[k];
    return (Array.isArray(v) ? v[0] : v) ?? "";
  };
  const day = (k: string) => (isIsoDate(one(k)) ? one(k) : null);
  const money = (k: string) => {
    const v = one(k).trim() ? parseShekels(one(k)) : null;
    return v !== null && v >= 0 ? v : null;
  };
  const source = one("source");
  const sign = one("sign");
  const kind = one("kind");
  return {
    source: /^(acc|card):[0-9a-f-]{36}$/.test(source) ? source : null,
    from: day("from"),
    to: day("to"),
    q: one("q").slice(0, 80),
    min: money("min"),
    max: money("max"),
    sign: sign === "debit" || sign === "credit" ? sign : null,
    kind: (LINE_KINDS as readonly string[]).includes(kind) ? (kind as LineKind) : null,
    charge: day("charge"),
  };
}

/** The filters as a query string (empty when none) — amounts as the user types them, in shekels. */
export function pendingQuery(f: PendingFilters): string {
  const s = new URLSearchParams();
  if (f.source) s.set("source", f.source);
  if (f.from) s.set("from", f.from);
  if (f.to) s.set("to", f.to);
  if (f.q.trim()) s.set("q", f.q.trim());
  const shekels = (a: Agorot) => (a % 100 ? (a / 100).toFixed(2) : String(a / 100));
  if (f.min !== null) s.set("min", shekels(f.min));
  if (f.max !== null) s.set("max", shekels(f.max));
  if (f.sign) s.set("sign", f.sign);
  if (f.kind) s.set("kind", f.kind);
  if (f.charge) s.set("charge", f.charge);
  const q = s.toString();
  return q ? `?${q}` : "";
}

/** Where a line stands in the filtered list: its rank, and the lines before and after it (null at the ends, or when it is not in the list). */
export function pendingNeighbours<T extends PendingLine>(list: readonly T[], id: string): { index: number | null; total: number; previous: T | null; next: T | null } {
  const i = list.findIndex((l) => l.id === id);
  if (i < 0) return { index: null, total: list.length, previous: null, next: null };
  return { index: i + 1, total: list.length, previous: list[i - 1] ?? null, next: list[i + 1] ?? null };
}
