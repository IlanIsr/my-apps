/**
 * Phase 12.7 — REAL-039: the lines of an applied import are searched and filtered like any list, with the count of
 * the rows that match; a line still waiting for a decision leads to its own screen. Invented lines.
 */
import { describe, expect, it } from "vitest";

import { NO_DETAIL_FILTER, activeDetailFilters, detailStatuses, filterDetailLines, isPendingDetailLine, type DetailRow } from "@/domain/imports/detail";

const line = (over: Partial<DetailRow> & { id: string }): DetailRow => ({ date: "2031-05-10", amount: -4_200, description: "Épicerie du Port", kind: "expense", outcome: "created", state: "applied", transactionId: "t", ...over });

const lines: DetailRow[] = [
  line({ id: "a", date: "2031-05-03", description: "Épicerie du Port", outcome: "created" }),
  line({ id: "b", date: "2031-05-10", description: "PRÊT TRAVAUX ÉCHÉANCE", kind: "loan_payment", outcome: "later", transactionId: null }),
  line({ id: "c", date: "2031-05-12", description: "Virement Livret", kind: "transfer", outcome: "matched" }),
  line({ id: "d", date: "2031-05-20", description: "épicerie du port", outcome: "already", transactionId: null }),
  line({ id: "e", date: "2031-05-25", description: "Frais de tenue", kind: "fee", outcome: "later", state: "rolled_back", transactionId: null }),
];
const ids = (f: Partial<typeof NO_DETAIL_FILTER>) => filterDetailLines(lines, { ...NO_DETAIL_FILTER, ...f }).map((l) => l.id);

describe("REAL-039 — the lines of an applied import", () => {
  it("no filter: every line, in the file's order", () => {
    expect(ids({})).toEqual(["a", "b", "c", "d", "e"]);
    expect(activeDetailFilters(NO_DETAIL_FILTER)).toBe(false);
  });

  it("the search reads the description without case or accents", () => {
    expect(ids({ q: "EPICERIE" })).toEqual(["a", "d"]);
    expect(ids({ q: "  pret trav " })).toEqual(["b"]);
  });

  it("status, nature read and dates combine", () => {
    expect(ids({ outcome: "later" })).toEqual(["b", "e"]);
    expect(ids({ kind: "transfer" })).toEqual(["c"]);
    expect(ids({ from: "2031-05-10", to: "2031-05-20" })).toEqual(["b", "c", "d"]);
    expect(ids({ outcome: "later", from: "2031-05-11" })).toEqual(["e"]);
    expect(activeDetailFilters({ ...NO_DETAIL_FILTER, kind: "fee" })).toBe(true);
  });

  it("the filter offers only the statuses and natures the import holds, in a stable order", () => {
    expect(detailStatuses(lines)).toEqual({ outcomes: ["later", "matched", "created", "already"], kinds: ["expense", "fee", "loan_payment", "transfer"] });
  });

  it("a line waits for a decision only while its import is applied and nothing was decided", () => {
    expect(lines.filter(isPendingDetailLine).map((l) => l.id)).toEqual(["b"]);
  });
});
