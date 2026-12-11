/**
 * The lines of one applied import, as its detail screen lists them (REAL-039): search, status, nature read and
 * dates, the same way as the pending lines. Pure — the screen holds the whole import, the filter runs on it.
 */
import { fold } from "./pending";

export interface DetailRow {
  id: string;
  date: string;
  amount: number;
  description: string;
  kind: string;
  outcome: string | null;
  state: string;
  transactionId: string | null;
}

export interface DetailFilters {
  q: string;
  outcome: string | null;
  kind: string | null;
  from: string | null;
  to: string | null;
}

export const NO_DETAIL_FILTER: DetailFilters = { q: "", outcome: null, kind: null, from: null, to: null };

export const activeDetailFilters = (f: DetailFilters): boolean => f.q.trim() !== "" || f.outcome !== null || f.kind !== null || f.from !== null || f.to !== null;

/** What is still to decide first, then what the import did, then what it left alone. */
const OUTCOME_ORDER = ["later", "matched", "created", "bill", "bill_created", "occurrence", "already", "ignored"];

export function filterDetailLines<T extends DetailRow>(lines: readonly T[], f: DetailFilters): T[] {
  const q = fold(f.q);
  return lines.filter(
    (l) =>
      (!q || fold(l.description).includes(q)) &&
      (f.outcome === null || l.outcome === f.outcome) &&
      (f.kind === null || l.kind === f.kind) &&
      (f.from === null || l.date >= f.from) &&
      (f.to === null || l.date <= f.to),
  );
}

/** The statuses and natures present in this import — the only choices its filters offer. */
export function detailStatuses(lines: readonly DetailRow[]): { outcomes: string[]; kinds: string[] } {
  const outcomes = new Set(lines.map((l) => l.outcome).filter((o): o is string => o !== null));
  const rank = (o: string) => (OUTCOME_ORDER.includes(o) ? OUTCOME_ORDER.indexOf(o) : OUTCOME_ORDER.length);
  return { outcomes: [...outcomes].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b)), kinds: [...new Set(lines.map((l) => l.kind))].sort() };
}

/** Left « later » and still waiting: it has its own screen among the pending lines. */
export const isPendingDetailLine = (l: DetailRow): boolean => l.state === "applied" && l.outcome === "later" && l.transactionId === null;
