/**
 * ST-FI-03 — the next debit of a card (Finances › Comptes): the purchases'
 * settlements on the earliest date from today, summed; an estimate until
 * every one is confirmed; past debits and later dates ignored; owner-scoped.
 */
import { and, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";

import { transactionSettlements } from "@/db/fin";
import { emptyDraft, type EntryDraft } from "@/domain/entry";
import { cardNextDebits, createAccount, createCard } from "@/server/accounts";
import { activeCategories, ensureDefaultCategories } from "@/server/categories";
import type { Ctx, FinDb } from "@/server/core";
import { createEntry } from "@/server/entry";

import { createTestDb, newOwner } from "../support/pglite";

let db: FinDb;
beforeAll(async () => {
  db = (await createTestDb()).db as unknown as FinDb;
});

const ctxOf = (ownerId: string): Ctx => ({ ownerId, origin: "user" });

async function setup() {
  const ctx = ctxOf(newOwner());
  await ensureDefaultCategories(db, ctx);
  const cat = (await activeCategories(db, ctx)).find((c) => c.defaultKey === "groceries")!.id;
  const bank = await createAccount(db, ctx, { name: "Banque", type: "bank" });
  const { card } = await createCard(db, ctx, { accountId: bank.id, name: "Visa", last4: "1111", config: { debitType: "deferred", debitDay: 10 }, effectiveFrom: { mode: "custom", month: "2026-01" } }, "2026-10-01");
  const buy = (date: string, amount: string) =>
    createEntry(db, ctx, { draft: { ...emptyDraft("expense", date, "cash"), amount, categoryId: cat, payment: `card:${card.id}` } as EntryDraft }, date);
  return { ctx, card, buy };
}

describe("cardNextDebits", () => {
  it("sums the purchases debited on the earliest coming date; ≈ until all are confirmed", async () => {
    const s = await setup();
    await buy(s, "2026-10-20", "30"); // debited 2026-11-10: past
    const a = await buy(s, "2026-11-18", "100"); // 2026-12-10
    await buy(s, "2026-11-25", "50,50"); // 2026-12-10
    await buy(s, "2026-12-02", "40"); // 2027-01-10: later
    let next = await cardNextDebits(db, s.ctx, [s.card.id], "2026-12-01");
    expect(next.get(s.card.id)).toEqual({ date: "2026-12-10", amount: 15050, confirmed: false });

    // one confirmed, one still expected: still an estimate; both confirmed: confirmed
    await db.update(transactionSettlements).set({ status: "confirmed" }).where(and(eq(transactionSettlements.ownerId, s.ctx.ownerId), eq(transactionSettlements.transactionId, a.transaction.transaction.id)));
    next = await cardNextDebits(db, s.ctx, [s.card.id], "2026-12-01");
    expect(next.get(s.card.id)!.confirmed).toBe(false);
    await db.update(transactionSettlements).set({ status: "confirmed" }).where(and(eq(transactionSettlements.ownerId, s.ctx.ownerId), eq(transactionSettlements.date, "2026-12-10")));
    next = await cardNextDebits(db, s.ctx, [s.card.id], "2026-12-01");
    expect(next.get(s.card.id)).toEqual({ date: "2026-12-10", amount: 15050, confirmed: true });

    // after that date, the next one
    next = await cardNextDebits(db, s.ctx, [s.card.id], "2026-12-11");
    expect(next.get(s.card.id)).toEqual({ date: "2027-01-10", amount: 4000, confirmed: false });
  });

  it("nothing to come → absent; another owner's card → absent", async () => {
    const s = await setup();
    expect((await cardNextDebits(db, s.ctx, [s.card.id], "2026-12-01")).size).toBe(0);
    await buy(s, "2026-11-18", "10");
    const other = ctxOf(newOwner());
    expect((await cardNextDebits(db, other, [s.card.id], "2026-12-01")).size).toBe(0);
  });
});

function buy(s: Awaited<ReturnType<typeof setup>>, date: string, amount: string) {
  return s.buy(date, amount);
}
