/**
 * REAL-034 / REAL-037 — the pending statement lines: filters written in the URL, the same list on the list screen
 * and on a line's screen (previous / next). Invented lines.
 */
import { describe, expect, it } from "vitest";

import { NO_PENDING_FILTER, activePendingFilters, filterPending, parsePendingFilters, pendingNeighbours, pendingQuery } from "@/domain/imports/pending";

const acc = "acc:11111111-1111-4111-8111-111111111111";
const card = "card:22222222-2222-4222-8222-222222222222";
const lines = [
  { id: "a", date: "2031-03-04", amount: -130_000, description: "הלוואה תשלום", sourceKey: acc, kind: "expense" },
  { id: "b", date: "2031-03-12", amount: -50_000, description: "Virement Épargne", sourceKey: acc, kind: "unknown" },
  { id: "c", date: "2031-04-02", amount: 200_000, description: "Dépôt chèque", sourceKey: acc, kind: "unknown" },
  { id: "d", date: "2031-04-02", amount: -8_990, description: "CAFE DU PORT", sourceKey: card, kind: "purchase" },
];
const ids = (f: Partial<typeof NO_PENDING_FILTER>) => filterPending(lines, { ...NO_PENDING_FILTER, ...f }).map((l) => l.id);

describe("pending statement lines: filters", () => {
  it("newest first, in a stable order; each filter narrows the list, together they combine", () => {
    expect(ids({})).toEqual(["c", "d", "b", "a"]);
    expect(ids({ source: card })).toEqual(["d"]);
    expect(ids({ from: "2031-03-10", to: "2031-03-31" })).toEqual(["b"]);
    expect(ids({ sign: "credit" })).toEqual(["c"]);
    expect(ids({ min: 50_000, max: 130_000 })).toEqual(["b", "a"]);
    expect(ids({ kind: "unknown", sign: "debit" })).toEqual(["b"]);
  });

  it("the search ignores case and accents, in any script", () => {
    expect(ids({ q: "epargne" })).toEqual(["b"]);
    expect(ids({ q: "cafe" })).toEqual(["d"]);
    expect(ids({ q: "הלוואה" })).toEqual(["a"]);
  });

  it("filters travel in the URL and come back unchanged; anything invalid is dropped", () => {
    const f = { ...NO_PENDING_FILTER, source: acc, from: "2031-03-01", to: "2031-03-31", q: "Épargne", min: 50_000, max: 130_050, sign: "debit" as const, kind: "unknown" as const };
    expect(parsePendingFilters(new URLSearchParams(pendingQuery(f)))).toEqual(f);
    expect(pendingQuery(NO_PENDING_FILTER)).toBe("");
    expect(parsePendingFilters({ source: "acc:nope", from: "31/03/2031", sign: "up", kind: "salary", min: "-4" })).toEqual(NO_PENDING_FILTER);
    expect(activePendingFilters(f)).toBe(8);
    expect(activePendingFilters(NO_PENDING_FILTER)).toBe(0);
  });
});

describe("pending statement lines: previous and next in the filtered list", () => {
  it("a line knows its rank and its neighbours; the ends have none; a line outside the list has no rank", () => {
    const list = filterPending(lines, { ...NO_PENDING_FILTER, source: acc });
    expect(pendingNeighbours(list, "b")).toMatchObject({ index: 2, total: 3, previous: { id: "c" }, next: { id: "a" } });
    expect(pendingNeighbours(list, "c")).toMatchObject({ index: 1, previous: null, next: { id: "b" } });
    expect(pendingNeighbours(list, "a")).toMatchObject({ index: 3, next: null });
    expect(pendingNeighbours(list, "d")).toEqual({ index: null, total: 3, previous: null, next: null });
  });
});

describe("REAL-028 — pending card lines by the day their card is debited", () => {
  const cardLines = [
    { id: "p", date: "2031-04-28", chargeDate: "2031-05-02", amount: -60_000, description: "Retrait", sourceKey: card, kind: "purchase" },
    { id: "q", date: "2031-04-30", chargeDate: "2031-05-10", amount: -4_000, description: "Kiosque", sourceKey: card, kind: "purchase" },
    { id: "r", date: "2031-05-02", amount: -9_000, description: "Frais", sourceKey: acc, kind: "fee" },
  ];
  it("the debit-day filter keeps the lines charged that day, and is written in the URL", () => {
    const f = { ...NO_PENDING_FILTER, source: card, charge: "2031-05-02" };
    expect(filterPending(cardLines, f).map((l) => l.id)).toEqual(["p"]);
    expect(pendingQuery(f)).toBe(`?source=${encodeURIComponent(card)}&charge=2031-05-02`);
    expect(parsePendingFilters({ source: card, charge: "2031-05-02" })).toEqual(f);
    expect(parsePendingFilters({ charge: "soon" }).charge).toBeNull();
    expect(activePendingFilters(f)).toBe(2);
    // a line without a debit day (a bank line) never matches a debit-day filter
    expect(filterPending(cardLines, { ...NO_PENDING_FILTER, charge: "2031-05-02" }).map((l) => l.id)).toEqual(["p"]);
  });
});
