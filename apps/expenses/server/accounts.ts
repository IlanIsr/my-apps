/**
 * Financial accounts and payment cards (spec §11). Balances themselves are
 * declared (Phase 4); here: the accounts, the cards attached to them and
 * each card's debit configuration, versioned by effective month.
 */
import "server-only";

import { and, asc, eq, sql } from "drizzle-orm";
import { z } from "zod";

import { accounts, cardConfigVersions, cards, transactions } from "@/db/fin";
import { type EffectiveFrom, effectiveMonthFor, planVersionChange, versionAt } from "@/domain/config-history";
import { type IsoDate, type IsoMonth, monthOf } from "@/domain/dates";

import { type Ctx, type Executor, type FinDb, ServiceError, audit, inTransaction } from "./core";
import { uuid } from "./validate";

export type AccountRow = typeof accounts.$inferSelect;
export type CardRow = typeof cards.$inferSelect;
export type CardConfigRow = typeof cardConfigVersions.$inferSelect;

function parse<T>(schema: z.ZodType<T>, raw: unknown): T {
  const r = schema.safeParse(raw);
  if (!r.success) throw new ServiceError("invalid", r.error.issues[0]?.path.join(".") || "input");
  return r.data;
}

const label = z.string().trim().min(1).max(60);

export const accountInput = z
  .object({ name: label, type: z.enum(["bank", "joint", "cash", "savings", "cibus", "other"]) })
  .strict();

async function ownedAccount(db: Executor, ctx: Ctx, id: string): Promise<AccountRow> {
  const [a] = await db.select().from(accounts).where(and(eq(accounts.ownerId, ctx.ownerId), eq(accounts.id, id)));
  if (!a) throw new ServiceError("not-found", "account");
  return a;
}

async function ownedCard(db: Executor, ctx: Ctx, id: string): Promise<CardRow> {
  const [c] = await db.select().from(cards).where(and(eq(cards.ownerId, ctx.ownerId), eq(cards.id, id)));
  if (!c) throw new ServiceError("not-found", "card");
  return c;
}

export async function createAccount(db: FinDb, ctx: Ctx, raw: z.input<typeof accountInput>): Promise<AccountRow> {
  const input = parse(accountInput, raw);
  return inTransaction(db, async (tx) => {
    const [row] = await tx.insert(accounts).values({ ownerId: ctx.ownerId, ...input }).returning();
    await audit(tx, ctx, { entity: "account", entityId: row!.id, action: "create", after: row });
    return row!;
  });
}

export async function updateAccount(db: FinDb, ctx: Ctx, id: string, raw: Partial<z.input<typeof accountInput>>): Promise<AccountRow> {
  const input = parse(accountInput.partial(), raw);
  return inTransaction(db, async (tx) => {
    const before = await ownedAccount(tx, ctx, id);
    const [row] = await tx.update(accounts).set(input).where(and(eq(accounts.ownerId, ctx.ownerId), eq(accounts.id, id))).returning();
    await audit(tx, ctx, { entity: "account", entityId: id, action: "update", before, after: row });
    return row!;
  });
}

/**
 * Archiving hides an account from pickers; its history stays. Refused while
 * the account still has active (non-archived) cards.
 */
export async function setAccountArchived(db: FinDb, ctx: Ctx, id: string, archived: boolean): Promise<AccountRow> {
  return inTransaction(db, async (tx) => {
    const before = await ownedAccount(tx, ctx, id);
    if (archived) {
      const [active] = await tx
        .select({ n: sql<string>`count(*)::text` })
        .from(cards)
        .where(and(eq(cards.ownerId, ctx.ownerId), eq(cards.accountId, id), sql`${cards.archivedAt} IS NULL`));
      if (Number(active!.n) > 0) throw new ServiceError("forbidden-state", "archive the account's cards first");
    }
    const [row] = await tx
      .update(accounts)
      .set({ archivedAt: archived ? new Date() : null })
      .where(and(eq(accounts.ownerId, ctx.ownerId), eq(accounts.id, id)))
      .returning();
    await audit(tx, ctx, { entity: "account", entityId: id, action: archived ? "archive" : "unarchive", before, after: row });
    return row!;
  });
}

const debitConfig = z
  .object({ debitType: z.enum(["immediate", "deferred"]), debitDay: z.int().min(1).max(31).nullable().default(null) })
  .strict()
  .refine((c) => (c.debitType === "deferred") === (c.debitDay !== null), { message: "a deferred card has a debit day, an immediate one none", path: ["debitDay"] });

const effectiveFrom = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("current") }),
  z.object({ mode: z.literal("next") }),
  z.object({ mode: z.literal("custom"), month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/) }),
]);

export const cardInput = z
  .object({
    accountId: uuid,
    name: label,
    last4: z.string().regex(/^\d{4}$/).nullable().default(null),
    config: debitConfig,
    effectiveFrom: effectiveFrom.default({ mode: "current" }),
  })
  .strict();

/** Creates a card on one of the owner's accounts, with its first debit configuration. */
export async function createCard(
  db: FinDb,
  ctx: Ctx,
  raw: z.input<typeof cardInput>,
  today: IsoDate,
): Promise<{ card: CardRow; config: CardConfigRow }> {
  const input = parse(cardInput, raw);
  return inTransaction(db, async (tx) => {
    await ownedAccount(tx, ctx, input.accountId);
    const [card] = await tx
      .insert(cards)
      .values({ ownerId: ctx.ownerId, accountId: input.accountId, name: input.name, last4: input.last4 })
      .returning();
    const [config] = await tx
      .insert(cardConfigVersions)
      .values({
        ownerId: ctx.ownerId,
        cardId: card!.id,
        effectiveMonth: effectiveMonthFor(input.effectiveFrom as EffectiveFrom, today),
        ...input.config,
      })
      .returning();
    await audit(tx, ctx, { entity: "card", entityId: card!.id, action: "create", after: { card, config } });
    return { card: card!, config: config! };
  });
}

/**
 * Changes a card's name / last four digits. Its account can only change
 * while no transaction references the card (history would point at the
 * wrong account).
 */
export async function updateCard(
  db: FinDb,
  ctx: Ctx,
  id: string,
  raw: { name?: string; last4?: string | null; accountId?: string },
): Promise<CardRow> {
  const input = parse(cardInput.pick({ name: true, last4: true, accountId: true }).partial(), raw);
  return inTransaction(db, async (tx) => {
    const before = await ownedCard(tx, ctx, id);
    if (input.accountId && input.accountId !== before.accountId) {
      await ownedAccount(tx, ctx, input.accountId);
      const [used] = await tx
        .select({ n: sql<string>`count(*)::text` })
        .from(transactions)
        .where(and(eq(transactions.ownerId, ctx.ownerId), eq(transactions.cardId, id)));
      if (Number(used!.n) > 0) throw new ServiceError("forbidden-state", "a card with transactions keeps its account");
    }
    const [row] = await tx.update(cards).set(input).where(and(eq(cards.ownerId, ctx.ownerId), eq(cards.id, id))).returning();
    await audit(tx, ctx, { entity: "card", entityId: id, action: "update", before, after: row });
    return row!;
  });
}

export async function setCardArchived(db: FinDb, ctx: Ctx, id: string, archived: boolean): Promise<CardRow> {
  return inTransaction(db, async (tx) => {
    const before = await ownedCard(tx, ctx, id);
    const [row] = await tx
      .update(cards)
      .set({ archivedAt: archived ? new Date() : null })
      .where(and(eq(cards.ownerId, ctx.ownerId), eq(cards.id, id)))
      .returning();
    await audit(tx, ctx, { entity: "card", entityId: id, action: archived ? "archive" : "unarchive", before, after: row });
    return row!;
  });
}

export interface CardConfigChange {
  config: CardConfigRow;
  /** Past months whose expected debit dates change (closings to revalidate). */
  affectedPastMonths: IsoMonth[];
}

/**
 * Sets a card's debit configuration from a month (current by default, next,
 * or a chosen one). A version for the same month is replaced; earlier months
 * keep their own configuration.
 */
export async function changeCardConfig(
  db: FinDb,
  ctx: Ctx,
  cardId: string,
  rawConfig: z.input<typeof debitConfig>,
  rawFrom: z.input<typeof effectiveFrom>,
  today: IsoDate,
): Promise<CardConfigChange> {
  const config = parse(debitConfig, rawConfig);
  const from = parse(effectiveFrom, rawFrom) as EffectiveFrom;
  return inTransaction(db, async (tx) => {
    await tx.select({ id: cards.id }).from(cards).where(and(eq(cards.ownerId, ctx.ownerId), eq(cards.id, cardId))).for("no key update");
    await ownedCard(tx, ctx, cardId);
    const versions = await cardVersions(tx, ctx, cardId);
    const month = effectiveMonthFor(from, today);
    const plan = planVersionChange(versions, month, monthOf(today));
    const [row] = await tx
      .insert(cardConfigVersions)
      .values({ ownerId: ctx.ownerId, cardId, effectiveMonth: month, ...config })
      .onConflictDoUpdate({
        target: [cardConfigVersions.ownerId, cardConfigVersions.cardId, cardConfigVersions.effectiveMonth],
        set: config,
      })
      .returning();
    await audit(tx, ctx, {
      entity: "card_config",
      entityId: cardId,
      action: plan.replaces ? "replace-version" : "add-version",
      before: versions.find((v) => v.effectiveMonth === month) ?? null,
      after: row,
      months: plan.affectedPastMonths,
    });
    return { config: row!, affectedPastMonths: plan.affectedPastMonths };
  });
}

export async function cardVersions(db: Executor, ctx: Ctx, cardId: string): Promise<CardConfigRow[]> {
  return db
    .select()
    .from(cardConfigVersions)
    .where(and(eq(cardConfigVersions.ownerId, ctx.ownerId), eq(cardConfigVersions.cardId, cardId)))
    .orderBy(asc(cardConfigVersions.effectiveMonth));
}

/** The card's configuration in force during `month` (null before its first version). */
export async function cardConfigAt(db: Executor, ctx: Ctx, cardId: string, month: IsoMonth): Promise<CardConfigRow | null> {
  return versionAt(await cardVersions(db, ctx, cardId), month);
}

export async function listAccountsWithCards(db: Executor, ctx: Ctx) {
  const [as, cs, vs] = await Promise.all([
    db.select().from(accounts).where(eq(accounts.ownerId, ctx.ownerId)).orderBy(asc(accounts.position), asc(accounts.createdAt)),
    db.select().from(cards).where(eq(cards.ownerId, ctx.ownerId)).orderBy(asc(cards.createdAt)),
    db.select().from(cardConfigVersions).where(eq(cardConfigVersions.ownerId, ctx.ownerId)),
  ]);
  return as.map((account) => ({
    account,
    cards: cs
      .filter((c) => c.accountId === account.id)
      .map((card) => ({ card, versions: vs.filter((v) => v.cardId === card.id).sort((a, b) => (a.effectiveMonth < b.effectiveMonth ? -1 : 1)) })),
  }));
}
