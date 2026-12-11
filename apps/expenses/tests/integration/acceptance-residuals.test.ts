/**
 * Phase 12.7 — REAL-028: the part of a card debit that its linked operations do not explain is read against the
 * card's own statement — lines of that debit day still waiting, and what the statement does not list — and the
 * alert leads to those lines. Nothing is created to absorb it. Invented statements, dated outside any real period.
 */
import { and, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";

import { transactions } from "@/db/fin";
import type { Decision } from "@/domain/imports/impact";
import { filterPending, parsePendingFilters } from "@/domain/imports/pending";
import { createAccount, createCard } from "@/server/accounts";
import { activeCategories, ensureDefaultCategories } from "@/server/categories";
import type { Ctx, FinDb } from "@/server/core";
import { applyImport, createDraft, draftView, pendingLineList, previewImport, updateDraft } from "@/server/imports";
import { qualityItems } from "@/server/quality";

import { createTestDb, newOwner } from "../support/pglite";

let db: FinDb;
beforeAll(async () => {
  db = (await createTestDb()).db as unknown as FinDb;
});

const today = "2031-06-20";
const enc = (s: string) => new TextEncoder().encode(s);
const CARD_HEAD = "תאריך עסקה,שם בית העסק,קטגוריה,סכום חיוב,תאריך חיוב";
const BANK_HEAD = "תאריך,תאריך ערך,תיאור,אסמכתא,חובה,זכות";

/** A deferred card whose May statement holds one purchase recorded and one line left « later »; the bank then debits `debit`. */
async function debited(debit: string) {
  const ctx: Ctx = { ownerId: newOwner(), origin: "user" };
  await ensureDefaultCategories(db, ctx);
  const cat = (await activeCategories(db, ctx)).find((c) => c.defaultKey === "restaurant")!.id;
  const bank = await createAccount(db, ctx, { name: "Compte", type: "bank" }, today);
  const { card } = await createCard(db, ctx, { accountId: bank.id, name: "Carte", last4: "0000", config: { debitType: "deferred", debitDay: 10 }, effectiveFrom: { mode: "custom", month: "2031-01" } }, today);
  const importFile = async (source: { kind: "bank"; accountId: string } | { kind: "card"; cardId: string }, text: string, decide: (p: Awaited<ReturnType<typeof previewImport>>) => { row: number; decision: Decision }[]) => {
    const id = await createDraft(db, ctx, { source, fileName: "releve.csv", bytes: enc(text) }, today);
    const v = await draftView(db, ctx, id);
    const b = await updateDraft(db, ctx, id, v.batch.revision, { period: { from: v.guess.from!, to: v.guess.to! } });
    const p = await previewImport(db, ctx, id, today);
    await applyImport(db, ctx, id, { token: p.token, expectedRevision: b.revision, decisions: decide(p) }, today);
  };
  await importFile({ kind: "card", cardId: card.id }, `${CARD_HEAD}\n05/04/2031,BISTROT DES QUAIS,מסעדות,45.00,10/05/2031\n07/04/2031,GUICHET CENTRE,x,60.00,10/05/2031\n`, () => [
    { row: 1, decision: { action: "create", kind: "purchase", categoryId: cat, merchantName: "Bistrot des Quais", merchantId: null, counterAccountId: null } },
    { row: 2, decision: { action: "later" } },
  ]);
  await importFile({ kind: "bank", accountId: bank.id }, `${BANK_HEAD}\n10/05/2031,10/05/2031,ישראכרט,7001,${debit},\n`, (p) => {
    const c = p.lines[0]!.candidates[0]!;
    return [{ row: 1, decision: { action: "bill", transactionId: c.transactionId, settlementId: c.settlementId! } }];
  });
  const residual = (await qualityItems(db, ctx, today)).filter((i) => i.kind === "card-bill-residual");
  return { ctx, card, residual };
}

describe("REAL-028 — an unexplained part of a card debit, read against the card's statement", () => {
  it("made of a statement line still waiting: the alert says so and opens that line; no operation was created for it", async () => {
    const s = await debited("105.00");
    expect(s.residual).toHaveLength(1);
    const item = s.residual[0]!;
    expect(item).toMatchObject({ amount: 6_000, date: "2031-05-10", context: "Carte ••0000", parts: { pending: { count: 1, amount: 6_000 }, unlisted: 0 } });
    // the link is the pending list, filtered on this card and this debit day — exactly the waiting line
    const [path, query] = item.href.replace("#pending", "").split("?");
    expect(path).toBe("/transactions/imports");
    const filters = parsePendingFilters(new URLSearchParams(query));
    expect(filters).toMatchObject({ source: `card:${s.card.id}`, charge: "2031-05-10" });
    expect(filterPending(await pendingLineList(db, s.ctx), filters).map((l) => [l.description, l.amount])).toEqual([["GUICHET CENTRE", -6_000]]);
    expect(await db.select({ id: transactions.id }).from(transactions).where(and(eq(transactions.ownerId, s.ctx.ownerId), eq(transactions.kind, "expense")))).toHaveLength(1);
  });

  it("larger than what waits: the rest is stated as absent from the card's statement, never turned into an expense", async () => {
    const s = await debited("122.50");
    expect(s.residual[0]).toMatchObject({ amount: 7_750, parts: { pending: { count: 1, amount: 6_000 }, unlisted: 1_750 } });
    expect(await db.select({ id: transactions.id }).from(transactions).where(and(eq(transactions.ownerId, s.ctx.ownerId), eq(transactions.kind, "expense")))).toHaveLength(1);
  });

  it("smaller than the operations it pays: the parts keep the direction of the difference", async () => {
    const s = await debited("40.00");
    // 5.00 less than the purchase recorded, although a 60.00 line still waits: 65.00 less than the statement lists
    expect(s.residual[0]).toMatchObject({ amount: 500, parts: { pending: { count: 1, amount: 6_000 }, unlisted: -6_500 } });
  });
});
