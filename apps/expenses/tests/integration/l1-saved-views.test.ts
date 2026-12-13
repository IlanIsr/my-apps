/**
 * V1.1 L1 — saved register views (ttZLIJ1Y), on the real migrations (PGlite). Invented data.
 *
 * A saved view reopened gives exactly the register query — and so the same lines, groups, totals and pages — as the
 * equivalent filters applied by hand: ordinary, uncategorised, mixed, multiple and no categories; all dates, fixed and
 * relative periods; purchase and debit dates; grouping and sorting; pagination; views stored before L1.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { savedViews } from "@/db/fin";
import { type RegisterState, UNCATEGORIZED, stateOf } from "@/domain/register";
import { type StoredView, type ViewRange, openView, resolveRange, viewOf } from "@/domain/views";
import { createAccount } from "@/server/accounts";
import { activeCategories, ensureDefaultCategories } from "@/server/categories";
import type { Ctx, FinDb } from "@/server/core";
import { queryRegister } from "@/server/register";
import { createTransaction } from "@/server/transactions";
import { createView, listViews } from "@/server/views";

import { createTestDb, newOwner } from "../support/pglite";

let db: FinDb;
const today = "2031-07-20";
let o: { ctx: Ctx; cat: (k: string) => string };

beforeAll(async () => {
  db = (await createTestDb()).db as unknown as FinDb;
  const ctx: Ctx = { ownerId: newOwner(), origin: "user" };
  await ensureDefaultCategories(db, ctx);
  const cats = await activeCategories(db, ctx);
  const cat = (k: string) => cats.find((c) => c.defaultKey === k)!.id;
  const bank = await createAccount(db, ctx, { name: "Banque", type: "bank" }, today);
  // 135 operations over three months: groceries, restaurants, uncategorised; some debited the next month
  const kinds = [cat("groceries"), cat("restaurant"), null] as const;
  for (let i = 0; i < 135; i++) {
    const day = `2031-${String(5 + (i % 3)).padStart(2, "0")}-${String(1 + (i % 28)).padStart(2, "0")}`;
    const c = kinds[i % 3]!;
    const amount = 100 + i * 7;
    const debit = i % 4 === 0 ? `2031-${String(6 + (i % 3)).padStart(2, "0")}-10` : day;
    await createTransaction(db, ctx, {
      kind: "expense",
      date: day,
      amount,
      method: "bank",
      accountId: bank.id,
      settlements: [{ date: debit, amount, status: debit > today ? "expected" : "confirmed", accountId: bank.id }],
      allocations: c ? [{ categoryId: c, amount }] : [],
    } as never);
  }
  o = { ctx, cat };
});

const label = () => "x";
/** Every page of a query, 100 lines at a time — as the register's « load more ». */
async function pages(state: RegisterState) {
  const first = await queryRegister(db, o.ctx, { ...stateOf(state), offset: 0, limit: 100 }, label);
  const lines = [...first.lines];
  let more = first.hasMore;
  while (more) {
    const next = await queryRegister(db, o.ctx, { ...stateOf(state), offset: lines.length, limit: 100 }, label);
    lines.push(...next.lines);
    more = next.hasMore;
  }
  return { ids: lines.map((l) => l.key), first: first.lines.map((l) => l.key), groups: first.groups, total: first.total };
}

describe("ttZLIJ1Y — a reopened saved view equals the same filters applied by hand", () => {
  it("QA reproduction: uncategorised + a category, all dates, saved, filter removed, reopened from the « Vues » menu", async () => {
    const manual = stateOf({ filters: { categoryIds: [UNCATEGORIZED, o.cat("groceries")] } });
    const v = await createView(db, o.ctx, "QA mixte", viewOf(manual, "all"));
    // the filter chip removed: the register shows something else meanwhile
    const removed = await pages({ ...manual, filters: { ...manual.filters, categoryIds: [] } });
    const [stored] = (await listViews(db, o.ctx)).filter((x) => x.id === v.id);
    expect(stored!.config.v).toBe(1);
    const reopened = openView(stored!.config, today);
    expect(reopened).toEqual(manual);
    const a = await pages(reopened);
    const b = await pages(manual);
    expect(a).toEqual(b);
    expect(a.ids.length).toBe(90);
    expect(removed.ids.length).toBe(135);
  });

  const selections: [string, (c: (k: string) => string) => string[]][] = [
    ["ordinary", (c) => [c("groceries")]],
    ["uncategorised only", () => [UNCATEGORIZED]],
    ["mixed", (c) => [UNCATEGORIZED, c("restaurant")]],
    ["multiple", (c) => [c("groceries"), c("restaurant")]],
    ["none", () => []],
  ];
  const ranges: ViewRange[] = ["all", "fixed", "cur", "last30", "w12"];
  for (const [name, sel] of selections)
    for (const range of ranges)
      for (const perspective of ["transaction", "settlement"] as const)
        it(`${name} · ${range} · ${perspective}`, async () => {
          const manual = stateOf({ perspective, group: "category", sort: "amount_desc", showIncoming: true, filters: { categoryIds: sel(o.cat), ...(range === "fixed" ? { from: "2031-05-10", to: "2031-06-30" } : {}) } });
          const v = await createView(db, o.ctx, `${name} ${range} ${perspective}`, viewOf(manual, range));
          const reopened = openView((await listViews(db, o.ctx)).find((x) => x.id === v.id)!.config, today);
          // by hand: the same filters with the period the range covers today
          const byHand = { ...manual, filters: { ...manual.filters, ...resolveRange(range, today, { from: manual.filters.from, to: manual.filters.to }) } };
          expect(reopened).toEqual(byHand);
          expect(await pages(reopened)).toEqual(await pages(byHand));
        });

  it("every grouping and sort survives the round trip, with the same pages", async () => {
    for (const group of ["day", "week", "month", "category", "merchant", "none"] as const)
      for (const sort of ["date_desc", "date_asc", "amount_desc", "amount_asc", "category_asc", "category_desc"] as const) {
        const manual = stateOf({ group, sort, perspective: "settlement", filters: { categoryIds: [UNCATEGORIZED, o.cat("groceries")], min: 200 } });
        const v = await createView(db, o.ctx, `g ${group} ${sort}`, viewOf(manual, "fixed"));
        const reopened = openView((await listViews(db, o.ctx)).find((x) => x.id === v.id)!.config, today);
        expect(reopened).toEqual(manual);
        expect(await pages(reopened)).toEqual(await pages(manual));
      }
  });

  it("views stored before L1 (minimal configurations written by the earlier code) still open and query", async () => {
    // as the pre-L1 code stored them: no uncategorised token, some fields absent (defaults apply)
    const legacy: unknown[] = [
      { v: 1, range: "cur", filters: { categoryIds: [o.cat("groceries")] } },
      { v: 1, range: "fixed", group: "week", sort: "date_asc", perspective: "settlement", showIncoming: true, showNonBudgetary: true, filters: { from: "2031-05-01", to: "2031-05-31", q: "" } },
      { v: 1, range: "all", group: "none", filters: {} },
    ];
    for (const [i, config] of legacy.entries()) await db.insert(savedViews).values({ ownerId: o.ctx.ownerId, scope: "transactions", name: `ancienne ${i}`, nameKey: `ancienne ${i}`, position: 100 + i, config: config as never });
    const stored = (await listViews(db, o.ctx)).filter((v) => v.name.startsWith("ancienne"));
    expect(stored).toHaveLength(3);
    for (const v of stored) {
      const s = openView(v.config, today);
      expect(Object.keys(s).sort()).toEqual(["filters", "group", "perspective", "showIncoming", "showNonBudgetary", "sort"]);
      await expect(queryRegister(db, o.ctx, { ...s, offset: 0, limit: 100 }, label)).resolves.toBeDefined();
    }
  });

  it("the register's query stays strict: a stored configuration sent as is is refused (the cause of the defect)", async () => {
    const [v] = await listViews(db, o.ctx);
    await expect(queryRegister(db, o.ctx, { ...(v!.config as StoredView), offset: 0, limit: 100 } as never, label)).rejects.toThrow(/Unrecognized key/);
  });
});
