/**
 * V1.1 L1 — saved register views (ttZLIJ1Y): the state a view opens to is exactly a manual query's state.
 */
import { describe, expect, it } from "vitest";

import { EMPTY_FILTERS, type RegisterState, UNCATEGORIZED, stateOf } from "@/domain/register";
import { type StoredView, openView, viewOf } from "@/domain/views";

const today = "2031-07-20";
const CAT = "11111111-1111-4111-8111-111111111111";
const CAT2 = "22222222-2222-4222-8222-222222222222";
const base: RegisterState = { perspective: "settlement", showIncoming: true, showNonBudgetary: false, sort: "category_asc", group: "category", filters: { ...EMPTY_FILTERS, categoryIds: [UNCATEGORIZED, CAT] } };
const STATE_KEYS = ["filters", "group", "perspective", "showIncoming", "showNonBudgetary", "sort"];

describe("stateOf", () => {
  it("keeps exactly the register state's fields: a stored version or an unknown key never travels", () => {
    const s = stateOf({ ...base, v: 1, range: "all", extra: true, filters: { ...base.filters, old: 1 } } as never);
    expect(Object.keys(s).sort()).toEqual(STATE_KEYS);
    expect(Object.keys(s.filters).sort()).toEqual(Object.keys(EMPTY_FILTERS).sort());
    expect(s).toEqual(base);
  });
  it("fills what an older configuration lacks with the defaults", () => {
    expect(stateOf({})).toEqual({ perspective: "transaction", showIncoming: false, showNonBudgetary: false, sort: "date_desc", group: "day", filters: EMPTY_FILTERS });
    expect(stateOf({ filters: { categoryIds: [CAT] } }).filters).toEqual({ ...EMPTY_FILTERS, categoryIds: [CAT] });
  });
  it("keeps false and empty values as they are", () => {
    expect(stateOf({ showIncoming: false, filters: { q: "", min: 0 } })).toMatchObject({ showIncoming: false, filters: { q: "", min: 0 } });
  });
});

describe("openView", () => {
  const stored = (range: StoredView["range"], s: RegisterState = base): StoredView => ({ ...s, v: 1, range });
  it("the QA case: uncategorised + a category, all dates → the manual state, no version", () => {
    const s = openView(stored("all"), today);
    expect(s).toEqual(base);
    expect("v" in s || "range" in s).toBe(false);
  });
  for (const categoryIds of [[CAT], [UNCATEGORIZED], [UNCATEGORIZED, CAT], [CAT, CAT2], []])
    it(`categories ${JSON.stringify(categoryIds)} are kept as saved`, () => {
      expect(openView(stored("all", { ...base, filters: { ...base.filters, categoryIds } }), today).filters.categoryIds).toEqual(categoryIds);
    });
  it("relative periods resolve on the day the view is opened; a fixed one keeps its dates", () => {
    const fixed = { ...base, filters: { ...base.filters, from: "2031-01-05", to: "2031-02-10" } };
    expect(openView(stored("fixed", fixed), today).filters).toMatchObject({ from: "2031-01-05", to: "2031-02-10" });
    expect(openView(stored("all", fixed), today).filters).toMatchObject({ from: null, to: null });
    expect(openView(stored("cur"), today).filters).toMatchObject({ from: "2031-07-01", to: today });
    expect(openView(stored("last30"), today).filters).toMatchObject({ from: "2031-06-21", to: today });
    expect(openView(stored("w12"), today).filters).toMatchObject({ from: "2031-04-28", to: today });
    expect(openView(stored("cur"), "2031-08-02").filters).toMatchObject({ from: "2031-08-01", to: "2031-08-02" });
  });
  it("perspective, toggles, grouping and sort are restored", () => {
    for (const perspective of ["transaction", "settlement"] as const)
      for (const group of ["day", "week", "month", "category", "merchant", "none"] as const)
        for (const sort of ["date_desc", "amount_asc", "category_desc"] as const) {
          const s = { ...base, perspective, group, sort };
          expect(openView(stored("all", s), today)).toEqual(s);
        }
  });
  it("survives a JSON round trip (as stored in the database)", () => {
    expect(openView(JSON.parse(JSON.stringify(stored("fixed"))), today)).toEqual(base);
  });
});

describe("viewOf", () => {
  const dated = { ...base, filters: { ...base.filters, from: "2031-03-01", to: "2031-03-31" } };
  it("a fixed range stores its dates; any other range stores none", () => {
    expect(viewOf(dated, "fixed").filters).toMatchObject({ from: "2031-03-01", to: "2031-03-31" });
    for (const r of ["all", "cur", "last30", "w12"] as const) expect(viewOf(dated, r).filters).toMatchObject({ from: null, to: null });
  });
  it("saves only the state's fields and its range", () => {
    expect(Object.keys(viewOf({ ...dated, junk: 1 } as never, "all")).sort()).toEqual([...STATE_KEYS, "range"].sort());
  });
  it("save then open gives back the state (fixed), or the state with today's period (relative)", () => {
    expect(openView({ ...viewOf(dated, "fixed"), v: 1 }, today)).toEqual(dated);
    expect(openView({ ...viewOf(dated, "cur"), v: 1 }, today)).toEqual({ ...dated, filters: { ...dated.filters, from: "2031-07-01", to: today } });
  });
});
