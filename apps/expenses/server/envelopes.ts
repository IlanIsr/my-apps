/**
 * Envelopes (spec §14.3–14.4, D-002, D-007): configuration by effective
 * month, purchases they fund (and the card / bank ones whose cash goes back
 * to the account — the legacy « À remettre sur le compte »), the month view,
 * and closing: virtual allocations stored by revision, one effective per
 * envelope and month, recomputed — never added — on re-closing.
 * Owner-scoped, serialized per owner, audited.
 */
import "server-only";

import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, lte, sql } from "drizzle-orm";
import { z } from "zod";

import { categories, envelopeCategories, envelopeClosings, envelopeVersions, envelopes, merchants, savingsAllocations, transactions } from "@/db/fin";
import { type EffectiveFrom, effectiveMonthFor, planActiveIn, planVersionChange, versionAt } from "@/domain/config-history";
import { type IsoDate, type IsoMonth, addDays, monthEnd, monthOf, monthStart, shiftMonth } from "@/domain/dates";
import { type ClosingInput, DEFICIT_POLICIES, type EnvelopeClosingRow, type Resolution, SURPLUS_POLICIES, closeEnvelopes, closingDrift, envelopeMonth, sameClosing } from "@/domain/envelopes";
import { nameKey } from "@/domain/references";
import { allocatedSavings } from "@/domain/savings";

import { effectiveFrom } from "./accounts";
import { type Ctx, type Executor, type FinDb, type FinTx, ServiceError, audit, inTransaction } from "./core";
import { getPreferences } from "./preferences";

function parse<T>(schema: z.ZodType<T>, raw: unknown): T {
  const r = schema.safeParse(raw);
  if (!r.success) throw new ServiceError("invalid", r.error.issues[0]?.path.join(".") || "input");
  return r.data;
}

type ClosingRow = typeof envelopeClosings.$inferSelect;

export async function loadEnvelopes(db: Executor, ctx: Ctx) {
  const [rows, versions, cats] = await Promise.all([
    db.select().from(envelopes).where(eq(envelopes.ownerId, ctx.ownerId)).orderBy(asc(envelopes.position), asc(envelopes.createdAt)),
    db.select().from(envelopeVersions).where(eq(envelopeVersions.ownerId, ctx.ownerId)).orderBy(asc(envelopeVersions.effectiveMonth)),
    db.select().from(envelopeCategories).where(eq(envelopeCategories.ownerId, ctx.ownerId)),
  ]);
  return rows.map((e) => ({
    envelope: e,
    versions: versions.filter((v) => v.envelopeId === e.id),
    categoryIds: cats.filter((c) => c.envelopeId === e.id).map((c) => c.categoryId),
  }));
}

const policies = { allocation: z.number().int().nonnegative().safe(), surplus: z.enum(SURPLUS_POLICIES).default("savings"), deficit: z.enum(DEFICIT_POLICIES).default("record_only") };

export const envelopeInput = z
  .object({
    name: z.string().trim().min(1).max(60),
    ...policies,
    categoryIds: z.array(z.uuid()).max(50).default([]),
    effectiveFrom: effectiveFrom.default({ mode: "current" }),
  })
  .strict();

async function setCategories(tx: Executor, ctx: Ctx, envelopeId: string, ids: string[]) {
  if (ids.length) {
    const found = await tx.select({ id: categories.id, kind: categories.kind }).from(categories).where(and(eq(categories.ownerId, ctx.ownerId), inArray(categories.id, ids)));
    if (found.length !== new Set(ids).size || found.some((c) => c.kind !== "expense")) throw new ServiceError("invalid-reference", "category");
  }
  await tx.delete(envelopeCategories).where(and(eq(envelopeCategories.ownerId, ctx.ownerId), eq(envelopeCategories.envelopeId, envelopeId)));
  if (ids.length) await tx.insert(envelopeCategories).values([...new Set(ids)].map((categoryId) => ({ ownerId: ctx.ownerId, envelopeId, categoryId })));
}

export async function createEnvelope(db: FinDb, ctx: Ctx, raw: z.input<typeof envelopeInput>, today: IsoDate) {
  const input = parse(envelopeInput, raw);
  const month = effectiveMonthFor(input.effectiveFrom as EffectiveFrom, today);
  return inTransaction(db, async (tx) => {
    const [count] = await tx.select({ n: sql<number>`count(*)::int` }).from(envelopes).where(eq(envelopes.ownerId, ctx.ownerId));
    const [row] = await tx.insert(envelopes).values({ ownerId: ctx.ownerId, name: input.name, nameKey: nameKey(input.name), position: count?.n ?? 0 }).returning();
    const [v] = await tx
      .insert(envelopeVersions)
      .values({ ownerId: ctx.ownerId, envelopeId: row!.id, effectiveMonth: month, allocation: input.allocation, surplusPolicy: input.surplus, deficitPolicy: input.deficit })
      .returning();
    await setCategories(tx, ctx, row!.id, input.categoryIds);
    await audit(tx, ctx, { entity: "envelope", entityId: row!.id, action: "create", after: { envelope: row, version: v, categoryIds: input.categoryIds }, months: [month] });
    return row!;
  });
}

export const envelopeChange = z.object({ ...policies, effectiveFrom: effectiveFrom.default({ mode: "current" }), reason: z.string().trim().max(300).default("") }).strict();

/** Effective months of closed months that a version from `month` would change (they become « to revalidate »). */
async function closedFrom(db: Executor, ctx: Ctx, month: IsoMonth): Promise<IsoMonth[]> {
  const rows = await db
    .selectDistinct({ month: envelopeClosings.month })
    .from(envelopeClosings)
    .where(and(eq(envelopeClosings.ownerId, ctx.ownerId), eq(envelopeClosings.effective, true), gte(envelopeClosings.month, month)));
  return rows.map((r) => r.month).sort();
}

export async function previewEnvelopeChange(db: Executor, ctx: Ctx, id: string, raw: z.input<typeof envelopeChange>, today: IsoDate) {
  const input = parse(envelopeChange, raw);
  const month = effectiveMonthFor(input.effectiveFrom as EffectiveFrom, today);
  const all = await loadEnvelopes(db, ctx);
  const e = all.find((x) => x.envelope.id === id);
  if (!e) throw new ServiceError("not-found", "envelope");
  const plan = planVersionChange(e.versions, month, monthOf(today));
  return { ...plan, closedAffected: await closedFrom(db, ctx, month), previous: versionAt(e.versions, month) };
}

/** A new version from an effective month; earlier months keep theirs. Closed months from then on become « to revalidate » (their drift shows). */
export async function setEnvelopeVersion(db: FinDb, ctx: Ctx, id: string, raw: z.input<typeof envelopeChange>, today: IsoDate) {
  const input = parse(envelopeChange, raw);
  const month = effectiveMonthFor(input.effectiveFrom as EffectiveFrom, today);
  return inTransaction(db, async (tx) => {
    const [e] = await tx.select().from(envelopes).where(and(eq(envelopes.ownerId, ctx.ownerId), eq(envelopes.id, id))).for("update");
    if (!e) throw new ServiceError("not-found", "envelope");
    const [before] = await tx.select().from(envelopeVersions).where(and(eq(envelopeVersions.ownerId, ctx.ownerId), eq(envelopeVersions.envelopeId, id), eq(envelopeVersions.effectiveMonth, month)));
    const values = { allocation: input.allocation, surplusPolicy: input.surplus, deficitPolicy: input.deficit, reason: input.reason || null };
    const [after] = before
      ? await tx.update(envelopeVersions).set(values).where(eq(envelopeVersions.id, before.id)).returning()
      : await tx.insert(envelopeVersions).values({ ownerId: ctx.ownerId, envelopeId: id, effectiveMonth: month, ...values }).returning();
    const closed = await closedFrom(tx, ctx, month);
    await audit(tx, ctx, { entity: "envelope", entityId: id, action: before ? "update-version" : "add-version", before: before ?? null, after, months: [month, ...closed] });
    return { version: after!, toRevalidate: closed };
  });
}

export const envelopeEdit = z.object({ name: z.string().trim().min(1).max(60).optional(), categoryIds: z.array(z.uuid()).max(50).optional() }).strict();

export async function updateEnvelope(db: FinDb, ctx: Ctx, id: string, raw: z.input<typeof envelopeEdit>) {
  const input = parse(envelopeEdit, raw);
  return inTransaction(db, async (tx) => {
    const [before] = await tx.select().from(envelopes).where(and(eq(envelopes.ownerId, ctx.ownerId), eq(envelopes.id, id))).for("update");
    if (!before) throw new ServiceError("not-found", "envelope");
    const [after] = input.name ? await tx.update(envelopes).set({ name: input.name, nameKey: nameKey(input.name) }).where(eq(envelopes.id, id)).returning() : [before];
    if (input.categoryIds) await setCategories(tx, ctx, id, input.categoryIds);
    await audit(tx, ctx, { entity: "envelope", entityId: id, action: "update", before, after: { ...after, categoryIds: input.categoryIds } });
    return after!;
  });
}

export async function setEnvelopeArchived(db: FinDb, ctx: Ctx, id: string, archived: boolean) {
  return inTransaction(db, async (tx) => {
    const [before] = await tx.select().from(envelopes).where(and(eq(envelopes.ownerId, ctx.ownerId), eq(envelopes.id, id))).for("update");
    if (!before) throw new ServiceError("not-found", "envelope");
    const [after] = await tx.update(envelopes).set({ archivedAt: archived ? new Date() : null }).where(eq(envelopes.id, id)).returning();
    if (archived) await tx.delete(envelopeCategories).where(and(eq(envelopeCategories.ownerId, ctx.ownerId), eq(envelopeCategories.envelopeId, id)));
    await audit(tx, ctx, { entity: "envelope", entityId: id, action: archived ? "archive" : "unarchive", before, after });
    return after!;
  });
}

// ─────────────────────── spending and cash to return ───────────────────────

/** Paid by card or bank transfer from a cash envelope: the cash goes back to the account (cash and Cibus do not). */
export const RETURN_METHODS = ["card", "bank"] as const;

/**
 * P-5: what a purchase puts back on the account — its amount less the part paid otherwise (with the wallet or the meal
 * card: a settlement on another account than its source, never one paid through a card bill).
 */
// (columns of the outer row named in full: inside the sub-select an unqualified name would be the settlement's own)
const returnable = sql<number>`("fin"."transactions"."amount" - coalesce((SELECT sum(s.amount) FROM fin.transaction_settlements s WHERE s.owner_id = "fin"."transactions"."owner_id" AND s.transaction_id = "fin"."transactions"."id" AND s.via_card_bill_id IS NULL AND s.account_id IS NOT NULL AND s.account_id IS DISTINCT FROM "fin"."transactions"."account_id"), 0))::bigint`;

/** Per envelope, for months in [from, to]: spent (purchases − their refunds) and cash still to return. */
async function envelopeActivity(db: Executor, ctx: Ctx, from: IsoMonth, to: IsoMonth) {
  const rows = await db
    .select({ envelopeId: transactions.envelopeId, kind: transactions.kind, date: transactions.date, amount: transactions.amount, returnable, method: transactions.method, returnedOn: transactions.returnedOn })
    .from(transactions)
    .where(and(eq(transactions.ownerId, ctx.ownerId), isNotNull(transactions.envelopeId), gte(transactions.date, monthStart(from)), lte(transactions.date, monthEnd(to))));
  const spent = new Map<string, number>();
  const toReturn = new Map<string, number>();
  for (const r of rows) {
    const key = `${monthOf(r.date)}|${r.envelopeId}`;
    const sign = r.kind === "refund" ? -1 : 1;
    spent.set(key, (spent.get(key) ?? 0) + sign * r.amount);
    if (r.kind === "expense" && (RETURN_METHODS as readonly string[]).includes(r.method ?? "") && !r.returnedOn) toReturn.set(key, (toReturn.get(key) ?? 0) + Number(r.returnable));
  }
  return { spent: (m: IsoMonth, id: string) => spent.get(`${m}|${id}`) ?? 0, toReturn: (m: IsoMonth, id: string) => toReturn.get(`${m}|${id}`) ?? 0 };
}

/** Closed months whose effective closing no longer matches the data (to revalidate; shown as such, never as valid). */
export async function staleClosedMonths(db: Executor, ctx: Ctx): Promise<IsoMonth[]> {
  const closings = await effectiveClosings(db, ctx);
  const months = [...new Set(closings.map((c) => c.month))].sort();
  const out: IsoMonth[] = [];
  for (const m of months) {
    const { input } = await closingInput(db, ctx, m, {}, closings);
    const drift = closingDrift(
      closings.filter((c) => c.month === m).map(toRow),
      input.envelopes.map((e) => ({ envelopeId: e.id, carriedIn: e.carriedIn, allocation: e.version.allocation, spent: e.spent, surplus: e.version.surplus, deficit: e.version.deficit })),
    );
    if (drift.length) out.push(m);
  }
  return out;
}

/** Purchases marked as put back in the last `days` days (an incorrect mark can be undone, audited). */
export async function recentReturns(db: Executor, ctx: Ctx, today: IsoDate, days = 60) {
  return db
    .select({ id: transactions.id, date: transactions.date, returnedOn: transactions.returnedOn, amount: transactions.amount, envelope: envelopes.name, merchant: merchants.name })
    .from(transactions)
    .innerJoin(envelopes, and(eq(envelopes.ownerId, transactions.ownerId), eq(envelopes.id, transactions.envelopeId)))
    .leftJoin(merchants, and(eq(merchants.ownerId, transactions.ownerId), eq(merchants.id, transactions.merchantId)))
    .where(and(eq(transactions.ownerId, ctx.ownerId), isNotNull(transactions.returnedOn), gte(transactions.returnedOn, addDays(today, -days))))
    .orderBy(desc(transactions.returnedOn));
}

/** Every purchase whose cash is still to go back to the account (legacy « À remettre sur le compte »), oldest first. */
export async function pendingReturns(db: Executor, ctx: Ctx) {
  return db
    .select({ id: transactions.id, date: transactions.date, amount: sql<number>`${returnable}`.mapWith(Number), method: transactions.method, envelopeId: transactions.envelopeId, envelope: envelopes.name, merchant: merchants.name, revision: transactions.revision })
    .from(transactions)
    .innerJoin(envelopes, and(eq(envelopes.ownerId, transactions.ownerId), eq(envelopes.id, transactions.envelopeId)))
    .leftJoin(merchants, and(eq(merchants.ownerId, transactions.ownerId), eq(merchants.id, transactions.merchantId)))
    .where(and(eq(transactions.ownerId, ctx.ownerId), eq(transactions.kind, "expense"), inArray(transactions.method, [...RETURN_METHODS]), isNull(transactions.returnedOn)))
    .orderBy(asc(transactions.date));
}

export const returnInput = z.object({ ids: z.array(z.uuid()).min(1).max(500), date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }).strict();

/** Marks cash as put back on the account (a flag, as in the legacy app: depositing the cash itself is a transfer the user records). */
export async function markReturned(db: FinDb, ctx: Ctx, raw: z.input<typeof returnInput>, today: IsoDate) {
  const input = parse(returnInput, raw);
  if (input.date > today) throw new ServiceError("invalid", "date");
  return inTransaction(db, async (tx) => {
    const rows = await tx
      .update(transactions)
      .set({ returnedOn: input.date })
      .where(and(eq(transactions.ownerId, ctx.ownerId), inArray(transactions.id, input.ids), isNotNull(transactions.envelopeId), isNull(transactions.returnedOn), inArray(transactions.method, [...RETURN_METHODS])))
      .returning({ id: transactions.id, date: transactions.date });
    for (const r of rows) await audit(tx, ctx, { entity: "transaction", entityId: r.id, action: "cash-returned", after: { returnedOn: input.date }, months: [monthOf(r.date)] });
    return rows.length;
  });
}

export async function unmarkReturned(db: FinDb, ctx: Ctx, id: string) {
  return inTransaction(db, async (tx) => {
    const [r] = await tx.update(transactions).set({ returnedOn: null }).where(and(eq(transactions.ownerId, ctx.ownerId), eq(transactions.id, id), isNotNull(transactions.returnedOn))).returning();
    if (!r) throw new ServiceError("not-found", "transaction");
    await audit(tx, ctx, { entity: "transaction", entityId: id, action: "cash-return-undone", months: [monthOf(r.date)] });
  });
}

// ─────────────────────── month view and closing ───────────────────────

const toRow = (c: ClosingRow): EnvelopeClosingRow => ({
  envelopeId: c.envelopeId,
  allocation: c.allocation,
  carriedIn: c.carriedIn,
  spent: c.spent,
  rest: c.rest,
  surplus: c.surplusPolicy,
  deficit: c.deficitPolicy,
  toSavings: c.toSavings,
  carryOut: c.carryOut,
  released: c.released,
  overspent: c.overspent,
  deducted: c.deducted,
  recorded: c.recorded,
  resolution: c.resolution as Resolution | null,
});

/** Effective closing rows of every month (the ledger of virtual allocations). */
export async function effectiveClosings(db: Executor, ctx: Ctx): Promise<ClosingRow[]> {
  return db.select().from(envelopeClosings).where(and(eq(envelopeClosings.ownerId, ctx.ownerId), eq(envelopeClosings.effective, true))).orderBy(asc(envelopeClosings.month));
}

/** General savings entries: effective envelope closings (surplus − deduction) and manual allocations. */
export async function savingsEntries(db: Executor, ctx: Ctx) {
  const [closings, manual] = await Promise.all([effectiveClosings(db, ctx), db.select().from(savingsAllocations).where(eq(savingsAllocations.ownerId, ctx.ownerId))]);
  return [
    ...closings.filter((c) => c.toSavings || c.deducted).map((c) => ({ month: c.month, amount: c.toSavings - c.deducted, source: "envelope" as const, envelopeId: c.envelopeId, id: c.id, reason: null as string | null })),
    ...manual.map((m) => ({ month: m.month, amount: m.amount, source: "manual" as const, envelopeId: null, id: m.id, reason: m.reason })),
  ].sort((a, b) => (a.month < b.month ? -1 : a.month > b.month ? 1 : 0));
}

/** The inputs of a month's closing, as the data stands now. */
async function closingInput(db: Executor, ctx: Ctx, month: IsoMonth, resolutions: Record<string, Resolution>, closings: ClosingRow[]) {
  const all = await loadEnvelopes(db, ctx);
  const activity = await envelopeActivity(db, ctx, month, month);
  const prev = closings.filter((c) => c.month === shiftMonth(month, -1));
  const entries = (await savingsEntries(db, ctx)).filter((e) => e.month < month || (e.month === month && e.source === "manual"));
  const envs: ClosingInput["envelopes"] = all.flatMap((e) => {
    const v = versionAt(e.versions, month);
    const spent = activity.spent(month, e.envelope.id);
    // an archived envelope keeps every month before its archive (D-025) and still closes a later month it was used in
    if (!v || (!planActiveIn(e.envelope.archivedAt, month) && spent === 0 && !prev.some((p) => p.envelopeId === e.envelope.id))) return [];
    return [
      {
        id: e.envelope.id,
        position: e.envelope.position,
        version: { allocation: v.allocation, surplus: v.surplusPolicy, deficit: v.deficitPolicy },
        carriedIn: prev.find((p) => p.envelopeId === e.envelope.id)?.carryOut ?? 0,
        spent,
      },
    ];
  });
  return {
    input: { month, savingsAvailable: Math.max(0, allocatedSavings(entries, month)), resolutions, envelopes: envs } satisfies ClosingInput,
    previousClosed: prev.length > 0 || !all.length,
    all,
    activity,
  };
}

/** A month's envelopes: allocation, carried in, spent, available, cash to return, the closing it would make, and its stored closing. */
export async function envelopeMonthView(db: Executor, ctx: Ctx, month: IsoMonth, today: IsoDate, resolutions: Record<string, Resolution> = {}) {
  const [closings, prefs] = await Promise.all([effectiveClosings(db, ctx), getPreferences(db, ctx)]);
  const { input, previousClosed, all, activity } = await closingInput(db, ctx, month, resolutions, closings);
  // D-048: active tracking starts with nothing carried in — no closing exists before it, no opening balance is invented
  const activeFrom = prefs.tracking.activeFrom;
  const trackingStart = activeFrom !== null && month === activeFrom;
  const preview = closeEnvelopes(input);
  const stored = closings.filter((c) => c.month === month);
  const prevMonth = shiftMonth(month, -1);
  // D-025: the previous closing decides a carry only when a policy can carry (surplus carried over, a deficit carried or possibly carried by a resolution)
  const carries = (versions: (typeof all)[number]["versions"]) => {
    const pv = versionAt(versions, prevMonth);
    return !!pv && (pv.surplusPolicy === "carry_over" || pv.deficitPolicy !== "record_only");
  };
  // a deduction from savings needs every earlier envelope month closed: their surpluses decide what is available
  const deducts = preview.rows.some((r) => r.deficit === "deduct_from_savings" && r.overspent > 0);
  const firstMonth = all.flatMap((e) => e.versions.map((v) => v.effectiveMonth)).sort()[0] ?? month;
  const unclosedBefore: IsoMonth[] = [];
  for (let x = activeFrom !== null && activeFrom > firstMonth ? activeFrom : firstMonth; x < month; x = shiftMonth(x, 1)) {
    const applies = all.some((e) => versionAt(e.versions, x) && planActiveIn(e.envelope.archivedAt, x));
    if (applies && !closings.some((c) => c.month === x)) unclosedBefore.push(x);
  }
  const drift = stored.length ? closingDrift(stored.map(toRow), input.envelopes.map((e) => ({ envelopeId: e.id, carriedIn: e.carriedIn, allocation: e.version.allocation, spent: e.spent, surplus: e.version.surplus, deficit: e.version.deficit }))) : [];
  return {
    month,
    closable: month < monthOf(today),
    previousClosed: previousClosed || trackingStart,
    /** The first month of active tracking: nothing carried in, by definition (D-048). */
    trackingStart,
    savingsAvailable: input.savingsAvailable,
    envelopes: input.envelopes.map((e) => {
      const meta = all.find((x) => x.envelope.id === e.id)!;
      return {
        id: e.id,
        name: meta.envelope.name,
        archived: !planActiveIn(meta.envelope.archivedAt, month),
        categoryIds: meta.categoryIds,
        ...envelopeMonth(e.version, e.carriedIn, e.spent),
        // REAL-019: an envelope whose only version never held an amount has no allocation set — said so (with the
        // reason recorded with it), never presented as a deliberate zero
        unset: e.version.allocation === 0 && meta.versions.length === 1,
        reason: versionAt(meta.versions, month)?.reason ?? null,
        surplus: e.version.surplus,
        deficit: e.version.deficit,
        toReturn: activity.toReturn(month, e.id),
        // the previous month's closing decides the carry: until then it is pending (applied as 0, never guessed)
        carryPending: !trackingStart && !closings.some((c) => c.month === prevMonth && c.envelopeId === e.id) && carries(meta.versions),
        preview: preview.rows.find((r) => r.envelopeId === e.id)!,
        closed: stored.find((c) => c.envelopeId === e.id) ? toRow(stored.find((c) => c.envelopeId === e.id)!) : null,
      };
    }),
    preview,
    /**
     * REAL-024: envelopes that did not exist yet this month (their first version is later) but that operations of the
     * month were filed under — their spending and their cash to return, with no allocation and no balance: none is known.
     */
    history: all.flatMap((e) => {
      const first = e.versions[0]?.effectiveMonth;
      if (!first || first <= month) return [];
      const row = { id: e.envelope.id, name: e.envelope.name, spent: activity.spent(month, e.envelope.id), toReturn: activity.toReturn(month, e.envelope.id), firstMonth: first };
      return row.spent || row.toReturn ? [row] : [];
    }),
    /** Earlier envelope months not closed yet, which a deduction from savings this month depends on. */
    savingsPending: deducts && unclosedBefore.length > 0,
    unclosedBefore,
    closed: stored.length ? { revision: stored[0]!.revision, at: stored[0]!.createdAt.toISOString(), stale: drift.length > 0, drift } : null,
  };
}

export const closeInput = z
  .object({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/), resolutions: z.record(z.string(), z.enum(["deduct_available", "carry_deficit", "record_only"])).default({}) })
  .strict();

/**
 * Closes (or re-closes) a past month's envelopes. Identical results → no
 * new revision. Otherwise a new revision becomes the only effective one;
 * earlier revisions are kept. Later closed months whose carried-in amount
 * or savings no longer match are returned (to revalidate). Serialized per
 * owner; refused while a deduction lacks a resolution.
 */
export async function closeEnvelopeMonth(db: FinDb, ctx: Ctx, raw: z.input<typeof closeInput>, today: IsoDate) {
  const input = parse(closeInput, raw);
  if (input.month >= monthOf(today)) throw new ServiceError("forbidden-state", "month not over");
  return inTransaction(db, (tx) => closeEnvelopeMonthIn(tx, ctx, input));
}

/** The envelope closing inside the caller's transaction (also the monthly closing's step 12). */
export async function closeEnvelopeMonthIn(tx: FinTx, ctx: Ctx, input: z.output<typeof closeInput>) {
  {
    // one closing at a time per owner
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`envelopes:${ctx.ownerId}`}))`);
    const closings = await effectiveClosings(tx, ctx);
    const { input: ci } = await closingInput(tx, ctx, input.month, input.resolutions as Record<string, Resolution>, closings);
    const result = closeEnvelopes(ci);
    if (result.needsResolution.length) throw new ServiceError("invalid", "resolution");
    const stored = closings.filter((c) => c.month === input.month);
    if (stored.length && sameClosing(stored.map(toRow), result.rows)) return { changed: false, revision: stored[0]!.revision, toRevalidate: [] as IsoMonth[] };
    const [last] = await tx
      .select({ revision: envelopeClosings.revision })
      .from(envelopeClosings)
      .where(and(eq(envelopeClosings.ownerId, ctx.ownerId), eq(envelopeClosings.month, input.month)))
      .orderBy(desc(envelopeClosings.revision))
      .limit(1);
    const revision = (last?.revision ?? 0) + 1;
    await tx.update(envelopeClosings).set({ effective: false }).where(and(eq(envelopeClosings.ownerId, ctx.ownerId), eq(envelopeClosings.month, input.month), eq(envelopeClosings.effective, true)));
    if (result.rows.length) {
      await tx.insert(envelopeClosings).values(
        result.rows.map((r) => ({
          ownerId: ctx.ownerId,
          month: input.month,
          revision,
          effective: true,
          envelopeId: r.envelopeId,
          allocation: r.allocation,
          carriedIn: r.carriedIn,
          spent: r.spent,
          rest: r.rest,
          surplusPolicy: r.surplus,
          deficitPolicy: r.deficit,
          toSavings: r.toSavings,
          carryOut: r.carryOut,
          released: r.released,
          overspent: r.overspent,
          deducted: r.deducted,
          recorded: r.recorded,
          resolution: r.resolution,
        })),
      );
    }
    // later closed months that depend on this one (carried amounts, savings available)
    const later = [...new Set(closings.filter((c) => c.month > input.month).map((c) => c.month))].sort();
    const toRevalidate: IsoMonth[] = [];
    const after = await effectiveClosings(tx, ctx);
    for (const m of later) {
      const { input: li } = await closingInput(tx, ctx, m, {}, after);
      const rows = after.filter((c) => c.month === m).map(toRow);
      const drift = closingDrift(rows, li.envelopes.map((e) => ({ envelopeId: e.id, carriedIn: e.carriedIn, allocation: e.version.allocation, spent: e.spent, surplus: e.version.surplus, deficit: e.version.deficit })));
      const deductedThen = rows.reduce((s, r) => s + r.deducted, 0);
      if (drift.length || deductedThen > li.savingsAvailable + rows.reduce((s, r) => s + r.toSavings, 0)) toRevalidate.push(m);
    }
    await audit(tx, ctx, {
      entity: "envelope_closing",
      entityId: input.month,
      action: stored.length ? "reclose" : "close",
      before: stored.length ? stored.map(toRow) : null,
      after: { revision, rows: result.rows, savingsDelta: result.savingsDelta },
      months: [input.month, ...toRevalidate],
    });
    return { changed: true, revision, toRevalidate };
  }
}
