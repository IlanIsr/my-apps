/**
 * Financial accounts and payment cards (spec §11). Balances themselves are
 * declared (Phase 4); here: the accounts, the cards attached to them and
 * each card's debit configuration, versioned by effective month.
 */
import { DEBIT_DAY_MAX, DEBIT_DAY_MIN } from "@/domain/cards";
import "server-only";

import { and, asc, eq, gte, inArray, sql } from "drizzle-orm";
import { z } from "zod";

import { accounts, cardConfigVersions, cards, paymentMethods, statementRequirements, transactionSettlements, transactions, userPreferences } from "@/db/fin";
import { nameKey } from "@/domain/references";
import { type EffectiveFrom, effectiveMonthFor, planVersionChange, versionAt } from "@/domain/config-history";
import { type IsoDate, type IsoMonth, financialToday, monthOf } from "@/domain/dates";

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
  .object({
    name: label,
    type: z.enum(["bank", "joint", "cash", "savings", "cibus", "other"]),
    institution: z.string().trim().max(60).nullable().default(null),
    /** Four digits at most: never a full account number. */
    numberLast4: z.string().regex(/^\d{4}$/).nullable().default(null),
    /** Counted in liquidity and projections; savings accounts default to no. */
    liquid: z.boolean().optional(),
  })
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

/**
 * Bank / joint accounts and cards require statements by default (D-018), from
 * the day they are added — never earlier (D-019): earlier months stay « not
 * applicable » for them. Adjustable on the Imports page.
 */
async function defaultRequirement(tx: Executor, ctx: Ctx, sourceKey: string, from: IsoDate) {
  // the day it was added is not its opening date: earlier applicability stays undetermined (D-021)
  await tx.insert(statementRequirements).values({ ownerId: ctx.ownerId, sourceKey, from, startConfirmed: false });
}

export async function createAccount(db: FinDb, ctx: Ctx, raw: z.input<typeof accountInput>, today: IsoDate = financialToday()): Promise<AccountRow> {
  const input = parse(accountInput, raw);
  return inTransaction(db, async (tx) => {
    const [row] = await tx
      .insert(accounts)
      .values({ ownerId: ctx.ownerId, ...input, liquid: input.liquid ?? input.type !== "savings" })
      .returning();
    if (input.type === "bank" || input.type === "joint") await defaultRequirement(tx, ctx, `acc:${row!.id}`, today);
    await audit(tx, ctx, { entity: "account", entityId: row!.id, action: "create", after: row });
    return row!;
  });
}

export async function updateAccount(db: FinDb, ctx: Ctx, id: string, raw: Partial<z.input<typeof accountInput>>): Promise<AccountRow> {
  const input = parse(
    z
      .object({
        name: label.optional(),
        type: z.enum(["bank", "joint", "cash", "savings", "cibus", "other"]).optional(),
        institution: z.string().trim().max(60).nullable().optional(),
        numberLast4: z.string().regex(/^\d{4}$/).nullable().optional(),
        liquid: z.boolean().optional(),
      })
      .strict(),
    raw,
  );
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
    if (archived) await clearDefaultIf(tx, ctx, (d) => d.accountId === id, { accountId: null });
    await audit(tx, ctx, { entity: "account", entityId: id, action: archived ? "archive" : "unarchive", before, after: row });
    return row!;
  });
}

const debitConfig = z
  .object({ debitType: z.enum(["immediate", "deferred"]), debitDay: z.int().min(DEBIT_DAY_MIN).max(DEBIT_DAY_MAX).nullable().default(null) })
  .strict()
  .refine((c) => (c.debitType === "deferred") === (c.debitDay !== null), { message: "a deferred card has a debit day, an immediate one none", path: ["debitDay"] });

export const effectiveFrom = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("current") }),
  z.object({ mode: z.literal("next") }),
  z.object({ mode: z.literal("custom"), month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/) }),
]);

export const cardInput = z
  .object({
    accountId: uuid,
    name: label,
    last4: z.string().regex(/^\d{4}$/),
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
    await defaultRequirement(tx, ctx, `card:${card!.id}`, today);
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
  raw: { name?: string; last4?: string; accountId?: string },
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
    if (archived) await clearDefaultIf(tx, ctx, (d) => d.payment === `card:${id}`, { payment: "cash" });
    else if ((await ownedAccount(tx, ctx, before.accountId)).archivedAt) {
      throw new ServiceError("forbidden-state", "reactivate the account first");
    }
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

type Defaults = { payment: string; accountId: string | null };

/** When an archived account / card / method was the entry default, fall back (prototype: to cash / none). */
async function clearDefaultIf(tx: Executor, ctx: Ctx, test: (d: Defaults) => boolean, patch: Partial<Defaults>) {
  const [row] = await tx.select().from(userPreferences).where(eq(userPreferences.ownerId, ctx.ownerId));
  if (!row) return;
  const prefs = row.prefs as { transactionDefaults?: Defaults };
  if (!prefs.transactionDefaults || !test(prefs.transactionDefaults)) return;
  const next = { ...prefs, transactionDefaults: { ...prefs.transactionDefaults, ...patch } };
  await tx.update(userPreferences).set({ prefs: next }).where(eq(userPreferences.ownerId, ctx.ownerId));
}

// ── other payment methods (Bit, PayBox…) ─────────────────────────────────────

export type PaymentMethodRow = typeof paymentMethods.$inferSelect;

export const paymentMethodInput = z
  .object({
    name: label.refine((n) => !/\d{5,}/.test(n), "no-full-number"),
    accountId: uuid,
  })
  .strict();

/** Adds a payment method debited immediately from one account. Cards, cash and Cibus are built in. */
export async function createPaymentMethod(db: FinDb, ctx: Ctx, raw: z.input<typeof paymentMethodInput>): Promise<PaymentMethodRow> {
  const input = parse(paymentMethodInput, raw);
  return inTransaction(db, async (tx) => {
    const account = await ownedAccount(tx, ctx, input.accountId);
    if (account.archivedAt) throw new ServiceError("forbidden-state", "archived account");
    const [row] = await tx
      .insert(paymentMethods)
      .values({ ownerId: ctx.ownerId, name: input.name, nameKey: nameKey(input.name), accountId: input.accountId })
      .returning();
    await audit(tx, ctx, { entity: "payment_method", entityId: row!.id, action: "create", after: row });
    return row!;
  });
}

export async function setPaymentMethodArchived(db: FinDb, ctx: Ctx, id: string, archived: boolean): Promise<PaymentMethodRow> {
  return inTransaction(db, async (tx) => {
    const [before] = await tx.select().from(paymentMethods).where(and(eq(paymentMethods.ownerId, ctx.ownerId), eq(paymentMethods.id, id)));
    if (!before) throw new ServiceError("not-found", "payment method");
    const [row] = await tx
      .update(paymentMethods)
      .set({ archivedAt: archived ? new Date() : null })
      .where(and(eq(paymentMethods.ownerId, ctx.ownerId), eq(paymentMethods.id, id)))
      .returning();
    if (archived) await clearDefaultIf(tx, ctx, (d) => d.payment === `pm:${id}`, { payment: "cash" });
    await audit(tx, ctx, { entity: "payment_method", entityId: id, action: archived ? "archive" : "unarchive", before, after: row });
    return row!;
  });
}

export async function listPaymentMethods(db: Executor, ctx: Ctx): Promise<PaymentMethodRow[]> {
  return db.select().from(paymentMethods).where(eq(paymentMethods.ownerId, ctx.ownerId)).orderBy(asc(paymentMethods.name));
}

export interface CardNextDebit {
  date: IsoDate;
  /** Sum of the purchases' debits on that date (agorot). */
  amount: number;
  /** Every one of them confirmed by the bank; otherwise the amount is an estimate. */
  confirmed: boolean;
}

/**
 * ST-FI-03: each card's next debit — the purchases' settlements on the
 * earliest date from `today` on (the card bill itself excluded, it would
 * count them twice). Read-only, never stored. Cards without one are absent.
 */
export async function cardNextDebits(db: Executor, ctx: Ctx, cardIds: string[], today: IsoDate): Promise<Map<string, CardNextDebit>> {
  const out = new Map<string, CardNextDebit>();
  if (!cardIds.length) return out;
  const rows = await db
    .select({ cardId: transactions.cardId, date: transactionSettlements.date, status: transactionSettlements.status, amount: sql<string>`sum(${transactionSettlements.amount})` })
    .from(transactionSettlements)
    .innerJoin(transactions, and(eq(transactions.ownerId, transactionSettlements.ownerId), eq(transactions.id, transactionSettlements.transactionId)))
    .where(and(eq(transactionSettlements.ownerId, ctx.ownerId), inArray(transactions.cardId, cardIds), gte(transactionSettlements.date, today), sql`${transactions.kind} <> 'card_settlement'`))
    .groupBy(transactions.cardId, transactionSettlements.date, transactionSettlements.status)
    .orderBy(transactionSettlements.date);
  for (const r of rows) {
    if (!r.cardId || !r.date) continue;
    const cur = out.get(r.cardId);
    if (cur && cur.date !== r.date) continue; // a later date
    const amount = Number(r.amount);
    out.set(r.cardId, cur ? { date: cur.date, amount: cur.amount + amount, confirmed: cur.confirmed && r.status === "confirmed" } : { date: r.date as IsoDate, amount, confirmed: r.status === "confirmed" });
  }
  return out;
}
