/**
 * Recurring rules (spec §13, design P13). A rule produces expected
 * occurrences; it never creates a transaction by itself. The user confirms
 * an occurrence (a transaction is created from the rule's template, in the
 * same database transaction as the decision), matches it to an existing
 * transaction (nothing is created), ignores it, or adjusts it once. Editing
 * a rule adds a version from an effective date: earlier occurrences and
 * confirmed transactions never change.
 *
 * Duplicates are refused by the database: one decision row per
 * (rule, due date), one occurrence per transaction. Owner-scoped, audited.
 */
import "server-only";

import { and, asc, between, eq, inArray, notInArray, sql } from "drizzle-orm";
import { z } from "zod";

import { commitments, merchants, recurringOccurrences, recurringRuleVersions, recurringRules, transactionAllocations, transactions } from "@/db/fin";
import { type IsoDate, addDays, compareDates, isIsoDate, monthOf } from "@/domain/dates";
import { type EntryDraft, emptyDraft, formatInput } from "@/domain/entry";
import { FREQUENCIES } from "@/domain/recurrence";
import {
  type CandidateTx,
  MATCH_WINDOW_DAYS,
  type Occurrence,
  RECURRING_KINDS,
  type RecurringKind,
  type RecurringRule,
  type RuleVersion,
  type StoredOccurrence,
  directionOfRecurring,
  likelyEntered,
  listOccurrences,
  matchCandidates,
  nextOccurrence,
  versionAt,
} from "@/domain/occurrences";

import { type Ctx, type Executor, type FinDb, ServiceError, audit, inTransaction } from "./core";
import { type EntryInput, entryInput, insertEntry } from "./entry";

const date = z.string().refine(isIsoDate, "date");
const id = z.uuid();

function parse<T>(schema: z.ZodType<T>, raw: unknown): T {
  const r = schema.safeParse(raw);
  if (!r.success) throw new ServiceError("invalid", r.error.issues[0]?.path.join(".") || "input");
  return r.data;
}

export const versionInput = z
  .object({
    kind: z.enum(RECURRING_KINDS),
    amount: z.number().int().positive().safe(),
    amountKnown: z.boolean(),
    frequency: z.enum(FREQUENCIES),
    every: z.number().int().min(1).max(99).default(1),
    unit: z.enum(["day", "week", "month"]).default("month"),
    /** Month-based rules: 1–31 (31 = last day of shorter months); null = the start date's day. */
    day: z.number().int().min(1).max(31).nullable().default(null),
    /** First possible date of this version's occurrences. */
    anchor: date,
    categoryId: id.nullable(),
    merchantId: id.nullable(),
    payment: z
      .object({ kind: z.enum(["account", "card", "pm", "cash", "cibus"]), accountId: id.nullable(), cardId: id.nullable(), methodId: id.nullable() })
      .strict(),
    commitmentId: id.nullable(),
  })
  .strict();

export const ruleInput = z.object({ name: z.string().trim().min(1).max(80), endDate: date.nullable(), version: versionInput }).strict();

const COMMITMENT_OF: Partial<Record<RecurringKind, "loan" | "debt" | "receivable">> = { loan_pay: "loan", debt_pay: "debt", recv_pay: "receivable" };

/** A loan repayment rule points at a loan, a debt repayment at a debt, a receivable at a receivable. */
async function checkCommitment(tx: Executor, ctx: Ctx, v: z.output<typeof versionInput>) {
  const type = COMMITMENT_OF[v.kind];
  if (!type || !v.commitmentId) return;
  const [c] = await tx.select({ type: commitments.type }).from(commitments).where(and(eq(commitments.ownerId, ctx.ownerId), eq(commitments.id, v.commitmentId)));
  if (!c) throw new ServiceError("invalid-reference", "commitment");
  if (c.type !== type) throw new ServiceError("invalid", "commitment");
}

/** A confirmed occurrence becomes a transaction: expenses and income need their category, like any entry. */
function checkTemplate(v: z.output<typeof versionInput>) {
  if ((v.kind === "expense" || v.kind === "income") && !v.categoryId) throw new ServiceError("invalid", "categoryId");
}

type VersionInput = z.output<typeof versionInput>;

function versionValues(v: VersionInput) {
  return {
    kind: v.kind,
    amount: v.amount,
    amountKnown: v.amountKnown,
    frequency: v.frequency,
    every: v.frequency === "custom" ? v.every : 1,
    unit: v.frequency === "custom" ? v.unit : "month",
    day: v.day,
    anchor: v.anchor,
    categoryId: v.categoryId,
    merchantId: v.merchantId,
    paymentKind: v.payment.kind,
    accountId: v.payment.kind === "account" ? v.payment.accountId : null,
    cardId: v.payment.kind === "card" ? v.payment.cardId : null,
    paymentMethodId: v.payment.kind === "pm" ? v.payment.methodId : null,
    commitmentId: ["loan_pay", "debt_pay", "recv_pay"].includes(v.kind) ? v.commitmentId : null,
  };
}

type VersionRow = typeof recurringRuleVersions.$inferSelect;
type RuleRow = typeof recurringRules.$inferSelect;
type OccurrenceRow = typeof recurringOccurrences.$inferSelect;

export function toVersion(v: VersionRow): RuleVersion {
  return {
    effectiveDate: v.effectiveDate,
    frequency: v.frequency as RuleVersion["frequency"],
    anchor: v.anchor,
    day: v.day,
    every: v.every,
    unit: v.unit as RuleVersion["unit"],
    kind: v.kind as RecurringKind,
    amount: v.amount,
    amountKnown: v.amountKnown,
    categoryId: v.categoryId,
    merchantId: v.merchantId,
    payment: { kind: v.paymentKind as RuleVersion["payment"]["kind"], accountId: v.accountId, cardId: v.cardId, methodId: v.paymentMethodId },
    commitmentId: v.commitmentId,
  };
}

const toStored = (o: OccurrenceRow): StoredOccurrence => ({
  dueDate: o.dueDate,
  resolution: o.resolution,
  transactionId: o.transactionId,
  amountOverride: o.amountOverride,
  dateOverride: o.dateOverride,
  how: o.how,
});

export interface RuleData {
  row: RuleRow;
  versionRows: VersionRow[];
  rule: RecurringRule;
  stored: OccurrenceRow[];
}

async function loadRules(db: Executor, ctx: Ctx, only?: string): Promise<RuleData[]> {
  const [rules, versions, occ] = await Promise.all([
    db
      .select()
      .from(recurringRules)
      .where(only ? and(eq(recurringRules.ownerId, ctx.ownerId), eq(recurringRules.id, only)) : eq(recurringRules.ownerId, ctx.ownerId))
      .orderBy(asc(recurringRules.name)),
    db
      .select()
      .from(recurringRuleVersions)
      .where(only ? and(eq(recurringRuleVersions.ownerId, ctx.ownerId), eq(recurringRuleVersions.ruleId, only)) : eq(recurringRuleVersions.ownerId, ctx.ownerId))
      .orderBy(asc(recurringRuleVersions.effectiveDate)),
    db
      .select()
      .from(recurringOccurrences)
      .where(only ? and(eq(recurringOccurrences.ownerId, ctx.ownerId), eq(recurringOccurrences.ruleId, only)) : eq(recurringOccurrences.ownerId, ctx.ownerId)),
  ]);
  return rules.map((row) => {
    const versionRows = versions.filter((v) => v.ruleId === row.id);
    return {
      row,
      versionRows,
      stored: occ.filter((o) => o.ruleId === row.id),
      rule: { id: row.id, name: row.name, endDate: row.endDate, disabled: !!row.disabledAt, archived: !!row.archivedAt, versions: versionRows.map(toVersion) },
    };
  });
}

async function loadRule(db: Executor, ctx: Ctx, rid: string): Promise<RuleData> {
  const [d] = await loadRules(db, ctx, rid);
  if (!d) throw new ServiceError("not-found", "rule");
  return d;
}

// ───────────────────────────── rules ─────────────────────────────

export async function createRule(db: FinDb, ctx: Ctx, raw: z.input<typeof ruleInput>) {
  const input = parse(ruleInput, raw);
  checkTemplate(input.version);
  if (input.endDate && compareDates(input.endDate, input.version.anchor) < 0) throw new ServiceError("invalid", "endDate");
  return inTransaction(db, async (tx) => {
    await checkCommitment(tx, ctx, input.version);
    const [row] = await tx.insert(recurringRules).values({ ownerId: ctx.ownerId, name: input.name, endDate: input.endDate }).returning();
    const [v] = await tx
      .insert(recurringRuleVersions)
      .values({ ownerId: ctx.ownerId, ruleId: row!.id, effectiveDate: input.version.anchor, ...versionValues(input.version) })
      .returning();
    await audit(tx, ctx, { entity: "recurring_rule", entityId: row!.id, action: "create", after: { rule: row, version: v } });
    return row!;
  });
}

export const ruleUpdate = z
  .object({
    name: z.string().trim().min(1).max(80).optional(),
    endDate: date.nullable().optional(),
    /** A new version of the template and schedule, from `effectiveDate`. */
    version: z.object({ effectiveDate: date, reason: z.string().trim().min(1).max(300).nullable(), template: versionInput }).strict().optional(),
  })
  .strict();

/** Renames, sets the end, or adds a version from an effective date (same date = that version replaced). Stale revisions are refused. */
export async function updateRule(db: FinDb, ctx: Ctx, rid: string, expectedRevision: number, raw: z.input<typeof ruleUpdate>) {
  const input = parse(ruleUpdate, raw);
  if (input.version) checkTemplate(input.version.template);
  return inTransaction(db, async (tx) => {
    const [before] = await tx.select().from(recurringRules).where(and(eq(recurringRules.ownerId, ctx.ownerId), eq(recurringRules.id, rid))).for("update");
    if (!before) throw new ServiceError("not-found", "rule");
    if (before.revision !== expectedRevision) throw new ServiceError("stale", "rule");
    if (input.version) await checkCommitment(tx, ctx, input.version.template);
    const versions = await tx.select().from(recurringRuleVersions).where(and(eq(recurringRuleVersions.ownerId, ctx.ownerId), eq(recurringRuleVersions.ruleId, rid)));
    const first = versions.reduce((a, b) => (compareDates(a.effectiveDate, b.effectiveDate) <= 0 ? a : b));
    let version: VersionRow | null = null;
    let replaced: VersionRow | null = null;
    if (input.version) {
      const { effectiveDate, reason, template } = input.version;
      if (compareDates(effectiveDate, first.effectiveDate) < 0) throw new ServiceError("invalid", "effectiveDate");
      replaced = versions.find((v) => v.effectiveDate === effectiveDate) ?? null;
      const values = { ...versionValues(template), reason };
      const rows = replaced
        ? await tx.update(recurringRuleVersions).set(values).where(eq(recurringRuleVersions.id, replaced.id)).returning()
        : await tx.insert(recurringRuleVersions).values({ ownerId: ctx.ownerId, ruleId: rid, effectiveDate, ...values }).returning();
      version = rows[0] ?? null;
    }
    const end = input.endDate !== undefined ? input.endDate : before.endDate;
    if (end && compareDates(end, first.anchor) < 0) throw new ServiceError("invalid", "endDate");
    // touching the rule bumps its revision even when only a version changed
    const [after] = await tx
      .update(recurringRules)
      .set({ name: input.name ?? before.name, endDate: end })
      .where(eq(recurringRules.id, rid))
      .returning();
    await audit(tx, ctx, {
      entity: "recurring_rule",
      entityId: rid,
      action: "update",
      before: { rule: before, version: replaced },
      after: { rule: after, version },
      months: input.version ? [monthOf(input.version.effectiveDate)] : [],
    });
    return after!;
  });
}

export async function setRuleState(db: FinDb, ctx: Ctx, rid: string, change: "disable" | "enable" | "archive" | "restore") {
  return inTransaction(db, async (tx) => {
    const [before] = await tx.select().from(recurringRules).where(and(eq(recurringRules.ownerId, ctx.ownerId), eq(recurringRules.id, rid))).for("update");
    if (!before) throw new ServiceError("not-found", "rule");
    const set =
      change === "disable" ? { disabledAt: new Date() } : change === "enable" ? { disabledAt: null } : change === "archive" ? { archivedAt: new Date() } : { archivedAt: null };
    const [after] = await tx.update(recurringRules).set(set).where(eq(recurringRules.id, rid)).returning();
    await audit(tx, ctx, { entity: "recurring_rule", entityId: rid, action: change, before, after });
    return after!;
  });
}

/** A copy of the rule's current template and schedule, starting from today (no decisions copied). */
export async function duplicateRule(db: FinDb, ctx: Ctx, rid: string, name: string, today: IsoDate) {
  const d = await loadRule(db, ctx, rid);
  const v = d.versionRows[versionAt(d.rule.versions, today)]!;
  const t = toVersion(v);
  const anchor = compareDates(t.anchor, today) >= 0 ? t.anchor : today;
  return createRule(db, ctx, {
    name,
    endDate: d.row.endDate && compareDates(d.row.endDate, anchor) >= 0 ? d.row.endDate : null,
    version: { ...t, anchor, day: t.day ?? (t.frequency === "w1" || (t.frequency === "custom" && t.unit !== "month") ? null : Number(t.anchor.slice(8))) },
  });
}

// ───────────────────────────── reading ─────────────────────────────

export interface RuleSummary {
  id: string;
  name: string;
  endDate: IsoDate | null;
  disabled: boolean;
  archived: boolean;
  revision: number;
  current: RuleVersion;
  versions: (RuleVersion & { reason: string | null; createdAt: string })[];
  next: Occurrence | null;
  /** Upcoming occurrences (next 8) and decisions taken. */
  upcoming: Occurrence[];
  confirmed: { dueDate: IsoDate; transactionId: string; how: "created" | "matched" }[];
}

export async function listRules(db: Executor, ctx: Ctx, today: IsoDate): Promise<RuleSummary[]> {
  const all = await loadRules(db, ctx);
  return all.map((d) => summarizeRule(d, today));
}

export async function getRule(db: Executor, ctx: Ctx, rid: string, today: IsoDate): Promise<RuleSummary> {
  return summarizeRule(await loadRule(db, ctx, rid), today);
}

function summarizeRule(d: RuleData, today: IsoDate): RuleSummary {
  const stored = d.stored.map(toStored);
  return {
    id: d.row.id,
    name: d.row.name,
    endDate: d.row.endDate,
    disabled: d.rule.disabled,
    archived: d.rule.archived,
    revision: d.row.revision,
    current: d.rule.versions[versionAt(d.rule.versions, today)]!,
    versions: d.versionRows.map((v) => ({ ...toVersion(v), reason: v.reason, createdAt: v.createdAt.toISOString() })),
    next: nextOccurrence(d.rule, stored, today),
    upcoming: listOccurrences(d.rule, stored, today, addDays(today, 400), today)
      .filter((o) => o.state === "upcoming")
      .slice(0, 8),
    confirmed: d.stored
      .filter((o) => o.resolution === "confirmed" && o.transactionId)
      .map((o) => ({ dueDate: o.dueDate, transactionId: o.transactionId!, how: o.how! }))
      .sort((a, b) => compareDates(b.dueDate, a.dueDate)),
  };
}

export interface PlannedOccurrence extends Occurrence {
  ruleId: string;
  ruleName: string;
  kind: RecurringKind;
  categoryId: string | null;
  merchantId: string | null;
  payment: RuleVersion["payment"];
  commitmentId: string | null;
  reason: string | null;
}

/** Every rule's occurrences with a due (or adjusted) date in [from, to]; awaiting ones are always included, however old. */
export async function plannedOccurrences(db: Executor, ctx: Ctx, from: IsoDate, to: IsoDate, today: IsoDate, lookBackDays = 366): Promise<PlannedOccurrence[]> {
  const all = await loadRules(db, ctx);
  return planned(all, from, to, today, lookBackDays);
}

export function planned(all: readonly RuleData[], from: IsoDate, to: IsoDate, today: IsoDate, lookBackDays = 366): PlannedOccurrence[] {
  const out: PlannedOccurrence[] = [];
  const back = addDays(today, -lookBackDays);
  const lo = compareDates(back, from) < 0 ? back : from;
  for (const d of all) {
    const stored = d.stored.map(toStored);
    for (const o of listOccurrences(d.rule, stored, lo, to, today)) {
      const inWindow = compareDates(o.date, from) >= 0 && compareDates(o.date, to) <= 0;
      if (!inWindow && o.state !== "awaiting") continue;
      const v = d.rule.versions[o.version]!;
      const row = d.stored.find((s) => s.dueDate === o.dueDate);
      out.push({
        ...o,
        ruleId: d.row.id,
        ruleName: d.row.name,
        kind: v.kind,
        categoryId: v.categoryId,
        merchantId: v.merchantId,
        payment: v.payment,
        commitmentId: v.commitmentId,
        reason: row?.reason ?? null,
      });
    }
  }
  return out.sort((a, b) => compareDates(a.date, b.date) || a.ruleName.localeCompare(b.ruleName));
}

export { loadRules };

// ───────────────────────────── decisions ─────────────────────────────

const decisionKey = z.object({ ruleId: id, dueDate: date }).strict();

async function lockRule(tx: Executor, ctx: Ctx, rid: string) {
  const [r] = await tx.select().from(recurringRules).where(and(eq(recurringRules.ownerId, ctx.ownerId), eq(recurringRules.id, rid))).for("update");
  if (!r) throw new ServiceError("not-found", "rule");
}

/** The occurrence as currently computed (it must be one of the rule's due dates, or already stored). */
async function occurrenceOf(tx: Executor, ctx: Ctx, rid: string, dueDate: IsoDate, today: IsoDate): Promise<{ d: RuleData; o: Occurrence; v: RuleVersion; row: OccurrenceRow | null }> {
  const d = await loadRule(tx, ctx, rid);
  const o = listOccurrences(
    d.rule,
    d.stored.map(toStored),
    dueDate,
    dueDate,
    today,
  ).find((x) => x.dueDate === dueDate);
  if (!o) throw new ServiceError("not-found", "occurrence");
  return { d, o, v: d.rule.versions[o.version]!, row: d.stored.find((s) => s.dueDate === dueDate) ?? null };
}

/** Writes the decision row; refuses when the occurrence is already resolved (or concurrently was). */
async function decide(
  tx: Executor,
  ctx: Ctx,
  rid: string,
  dueDate: IsoDate,
  values: Partial<typeof recurringOccurrences.$inferInsert>,
  requireUnresolved = true,
): Promise<OccurrenceRow> {
  const set = { ...values, updatedAt: new Date() };
  const [row] = await tx
    .insert(recurringOccurrences)
    .values({ ownerId: ctx.ownerId, ruleId: rid, dueDate, ...values })
    .onConflictDoUpdate({
      target: [recurringOccurrences.ownerId, recurringOccurrences.ruleId, recurringOccurrences.dueDate],
      set,
      ...(requireUnresolved ? { setWhere: sql`${recurringOccurrences.resolution} IS NULL` } : {}),
    })
    .returning();
  if (!row) throw new ServiceError("conflict", "occurrence already resolved");
  return row;
}

export const confirmInput = decisionKey
  .extend({
    /** What was actually paid / received, and when. */
    amount: z.number().int().positive().safe(),
    date,
    /** Loan repayments: the split of this payment (agorot). */
    components: z.object({ principal: z.number().int().nonnegative(), interest: z.number().int().nonnegative(), fees: z.number().int().nonnegative() }).strict().nullable().default(null),
    /** once = this time only; rule = a new version with this amount from the next occurrence. */
    scope: z.enum(["once", "rule"]).default("once"),
    note: z.string().max(300).default(""),
  })
  .strict();

/** The quick-add draft a confirmation creates, from the rule's template. */
export function draftFromOccurrence(v: RuleVersion, amount: number, when: IsoDate, components: { principal: number; interest: number; fees: number } | null, note: string): EntryDraft {
  const payment =
    v.payment.kind === "card"
      ? `card:${v.payment.cardId}`
      : v.payment.kind === "pm"
        ? `pm:${v.payment.methodId}`
        : v.payment.kind === "cibus"
          ? "cibus"
          : v.payment.kind === "account" && v.kind === "expense" && v.payment.accountId
            ? `bank:${v.payment.accountId}`
            : "cash";
  const d = emptyDraft(v.kind, when, payment);
  return {
    ...d,
    amount: formatInput(amount),
    date: when,
    categoryId: v.categoryId,
    merchantId: v.merchantId,
    accountId: v.payment.kind === "account" ? v.payment.accountId : null,
    commitmentId: v.commitmentId,
    recurring: true,
    note,
    fixedVariable: null,
    components:
      v.kind === "loan_pay" && components
        ? { principal: formatInput(components.principal), interest: formatInput(components.interest), fees: formatInput(components.fees) }
        : null,
    settlementDate: null,
  };
}

/**
 * Confirms an occurrence: creates the real transaction from the rule's
 * template (validated like any quick add) and records the decision, in one
 * database transaction. A second confirmation is refused.
 */
export async function confirmOccurrence(db: FinDb, ctx: Ctx, raw: z.input<typeof confirmInput>, today: IsoDate) {
  const input = parse(confirmInput, raw);
  if (compareDates(input.date, today) > 0) throw new ServiceError("invalid", "date");
  return inTransaction(db, async (tx) => {
    await lockRule(tx, ctx, input.ruleId);
    const { d, o, v, row } = await occurrenceOf(tx, ctx, input.ruleId, input.dueDate, today);
    if (row?.resolution) throw new ServiceError("conflict", "occurrence already resolved");
    if (v.kind === "loan_pay") {
      const c = input.components;
      if (!c || c.principal + c.interest + c.fees !== input.amount) throw new ServiceError("invalid", "components");
    }
    const draft = draftFromOccurrence(v, input.amount, input.date, input.components, input.note);
    const { transaction } = await insertEntry(tx, ctx, { draft, merchantName: null, commitment: null }, today);
    const decided = await decide(tx, ctx, input.ruleId, input.dueDate, {
      resolution: "confirmed",
      how: "created",
      transactionId: transaction.transaction.id,
      resolvedAt: new Date(),
    });
    if (input.scope === "rule" && input.amount !== o.amount) {
      // the new amount applies from the next occurrence on (a new version; this one and earlier ones unchanged)
      const nextDue = listOccurrences(d.rule, d.stored.map(toStored), addDays(input.dueDate, 1), addDays(input.dueDate, 800), today)[0]?.dueDate;
      if (nextDue) {
        const existing = d.versionRows.find((x) => x.effectiveDate === nextDue);
        if (existing) await tx.update(recurringRuleVersions).set({ amount: input.amount }).where(eq(recurringRuleVersions.id, existing.id));
        else {
          const { effectiveDate: _from, ...template } = toVersion(d.versionRows[o.version]!);
          void _from;
          await tx.insert(recurringRuleVersions).values({ ownerId: ctx.ownerId, ruleId: input.ruleId, effectiveDate: nextDue, ...versionValues({ ...template, amount: input.amount }) });
        }
        // bumps the rule's revision: a form opened before sees it as stale
        await tx.update(recurringRules).set({ name: d.row.name }).where(eq(recurringRules.id, input.ruleId));
      }
    }
    await audit(tx, ctx, {
      entity: "recurring_rule",
      entityId: input.ruleId,
      action: "confirm-occurrence",
      before: row,
      after: { occurrence: decided, scope: input.scope, expected: o.amount },
      months: [monthOf(input.date)],
    });
    return { occurrence: decided, transactionId: transaction.transaction.id };
  });
}

const FAMILY: Record<RecurringKind, readonly string[]> = {
  expense: ["expense"],
  income: ["income"],
  loan_pay: ["repayment"],
  debt_pay: ["repayment"],
  recv_pay: ["collection"],
};

/** Existing transactions near the occurrence that could be it (not already confirming another occurrence). */
export async function occurrenceCandidates(db: Executor, ctx: Ctx, rid: string, dueDate: IsoDate, today: IsoDate) {
  const { o, v } = await occurrenceOf(db, ctx, rid, dueDate, today);
  const linked = db.select({ id: recurringOccurrences.transactionId }).from(recurringOccurrences).where(and(eq(recurringOccurrences.ownerId, ctx.ownerId), sql`${recurringOccurrences.transactionId} IS NOT NULL`));
  const rows = await db
    .select({
      id: transactions.id,
      date: transactions.date,
      amount: transactions.amount,
      kind: transactions.kind,
      merchantId: transactions.merchantId,
      commitmentId: transactions.commitmentId,
    })
    .from(transactions)
    .where(
      and(
        eq(transactions.ownerId, ctx.ownerId),
        inArray(transactions.kind, [...FAMILY[v.kind]] as ("expense" | "income" | "repayment" | "collection")[]),
        between(transactions.date, addDays(o.date, -MATCH_WINDOW_DAYS), addDays(o.date, MATCH_WINDOW_DAYS)),
        notInArray(transactions.id, linked),
      ),
    );
  const allocs = rows.length
    ? await db
        .select({ transactionId: transactionAllocations.transactionId, categoryId: transactionAllocations.categoryId })
        .from(transactionAllocations)
        .where(and(eq(transactionAllocations.ownerId, ctx.ownerId), inArray(transactionAllocations.transactionId, rows.map((r) => r.id))))
        .orderBy(asc(transactionAllocations.position))
    : [];
  const categoryOf = (tid: string) => allocs.find((a) => a.transactionId === tid)?.categoryId ?? null;
  const dir = directionOfRecurring(v.kind);
  const txs: CandidateTx[] = rows
    .filter((r) => !v.commitmentId || r.commitmentId === v.commitmentId)
    .map((r) => ({ id: r.id, date: r.date, amount: r.amount, direction: dir, categoryId: categoryOf(r.id), merchantId: r.merchantId }));
  const ranked = matchCandidates({ date: o.date, amount: o.amount, direction: dir, categoryId: v.categoryId, merchantId: v.merchantId }, txs);
  return ranked.map((c) => ({ ...c, transaction: rows.find((r) => r.id === c.id)! }));
}

export const matchInput = decisionKey.extend({ transactionId: id }).strict();

/** Matches an occurrence to a transaction already entered or imported: nothing is created. */
export async function matchOccurrence(db: FinDb, ctx: Ctx, raw: z.input<typeof matchInput>, today: IsoDate) {
  const input = parse(matchInput, raw);
  return inTransaction(db, async (tx) => {
    await lockRule(tx, ctx, input.ruleId);
    const { v, row } = await occurrenceOf(tx, ctx, input.ruleId, input.dueDate, today);
    if (row?.resolution) throw new ServiceError("conflict", "occurrence already resolved");
    const [t] = await tx.select().from(transactions).where(and(eq(transactions.ownerId, ctx.ownerId), eq(transactions.id, input.transactionId))).for("update");
    if (!t) throw new ServiceError("not-found", "transaction");
    if (!FAMILY[v.kind].includes(t.kind)) throw new ServiceError("invalid", "kind");
    if (v.commitmentId && t.commitmentId !== v.commitmentId) throw new ServiceError("invalid", "commitment");
    const decided = await decide(tx, ctx, input.ruleId, input.dueDate, { resolution: "confirmed", how: "matched", transactionId: t.id, resolvedAt: new Date() });
    if (!t.recurring) await tx.update(transactions).set({ recurring: true }).where(eq(transactions.id, t.id));
    await audit(tx, ctx, { entity: "recurring_rule", entityId: input.ruleId, action: "match-occurrence", before: row, after: decided, months: [monthOf(t.date)] });
    return decided;
  });
}

export const ignoreInput = decisionKey.extend({ reason: z.string().trim().max(300).default("") }).strict();

export async function ignoreOccurrence(db: FinDb, ctx: Ctx, raw: z.input<typeof ignoreInput>, today: IsoDate) {
  const input = parse(ignoreInput, raw);
  return inTransaction(db, async (tx) => {
    await lockRule(tx, ctx, input.ruleId);
    const { row } = await occurrenceOf(tx, ctx, input.ruleId, input.dueDate, today);
    if (row?.resolution) throw new ServiceError("conflict", "occurrence already resolved");
    const decided = await decide(tx, ctx, input.ruleId, input.dueDate, { resolution: "ignored", reason: input.reason || null, resolvedAt: new Date() });
    await audit(tx, ctx, { entity: "recurring_rule", entityId: input.ruleId, action: "ignore-occurrence", before: row, after: decided, months: [monthOf(input.dueDate)] });
    return decided;
  });
}

/** Undoes « ignored » or a match (the matched transaction stays as it is). A created transaction is undone by deleting it. */
export async function reopenOccurrence(db: FinDb, ctx: Ctx, raw: z.input<typeof decisionKey>) {
  const input = parse(decisionKey, raw);
  return inTransaction(db, async (tx) => {
    await lockRule(tx, ctx, input.ruleId);
    const [row] = await tx
      .select()
      .from(recurringOccurrences)
      .where(and(eq(recurringOccurrences.ownerId, ctx.ownerId), eq(recurringOccurrences.ruleId, input.ruleId), eq(recurringOccurrences.dueDate, input.dueDate)));
    if (!row?.resolution) throw new ServiceError("conflict", "not resolved");
    if (row.how === "created") throw new ServiceError("forbidden-state", "delete the transaction to undo a confirmation");
    const keep = row.amountOverride !== null || row.dateOverride !== null;
    const [after] = keep
      ? await tx
          .update(recurringOccurrences)
          .set({ resolution: null, how: null, transactionId: null, reason: null, resolvedAt: null })
          .where(eq(recurringOccurrences.id, row.id))
          .returning()
      : await tx.delete(recurringOccurrences).where(eq(recurringOccurrences.id, row.id)).returning();
    await audit(tx, ctx, { entity: "recurring_rule", entityId: input.ruleId, action: "reopen-occurrence", before: row, after: keep ? after : null, months: [monthOf(row.dueDate)] });
  });
}

export const adjustInput = decisionKey
  .extend({ amount: z.number().int().positive().safe().nullable(), date: date.nullable(), reason: z.string().trim().max(300).default("") })
  .strict();

/** Adjusts one occurrence (amount and / or date) without changing the rule; null + null clears the adjustment. */
export async function adjustOccurrence(db: FinDb, ctx: Ctx, raw: z.input<typeof adjustInput>, today: IsoDate) {
  const input = parse(adjustInput, raw);
  return inTransaction(db, async (tx) => {
    await lockRule(tx, ctx, input.ruleId);
    const { row } = await occurrenceOf(tx, ctx, input.ruleId, input.dueDate, today);
    if (row?.resolution) throw new ServiceError("conflict", "occurrence already resolved");
    let after: OccurrenceRow | null = null;
    if (input.amount === null && input.date === null) {
      if (row) await tx.delete(recurringOccurrences).where(eq(recurringOccurrences.id, row.id));
    } else {
      after = await decide(tx, ctx, input.ruleId, input.dueDate, { amountOverride: input.amount, dateOverride: input.date, reason: input.reason || null });
    }
    await audit(tx, ctx, { entity: "recurring_rule", entityId: input.ruleId, action: "adjust-occurrence", before: row, after, months: [monthOf(input.dueDate)] });
    return after;
  });
}

/**
 * Quick add with « Récurrence »: the operation is created, then a rule
 * starting at its date whose first occurrence is already confirmed by it —
 * all in one database transaction. Later occurrences are only expected.
 */
export async function createEntryWithRule(
  db: FinDb,
  ctx: Ctx,
  raw: EntryInput,
  today: IsoDate,
  frequency: "w1" | "m1" | "m2" | "m3" | "y1",
  fallbackName: string,
) {
  const parsed = entryInput.safeParse(raw);
  if (!parsed.success) throw new ServiceError("invalid", parsed.error.issues[0]?.path.join(".") || "entry");
  if (!(RECURRING_KINDS as readonly string[]).includes(parsed.data.draft.kind)) throw new ServiceError("invalid", "kind");
  return inTransaction(db, async (tx) => {
    const r = await insertEntry(tx, ctx, parsed.data, today);
    const t = r.transaction.transaction;
    const kind = parsed.data.draft.kind as RecurringKind;
    const payment: RuleVersion["payment"] = t.cardId
      ? { kind: "card", accountId: null, cardId: t.cardId, methodId: null }
      : t.paymentMethodId
        ? { kind: "pm", accountId: null, cardId: null, methodId: t.paymentMethodId }
        : kind === "expense" && t.method === "cash"
          ? { kind: "cash", accountId: null, cardId: null, methodId: null }
          : kind === "expense" && t.method === "cibus"
            ? { kind: "cibus", accountId: null, cardId: null, methodId: null }
            : { kind: "account", accountId: t.accountId, cardId: null, methodId: null };
    const [m] = t.merchantId ? await tx.select({ name: merchants.name }).from(merchants).where(and(eq(merchants.ownerId, ctx.ownerId), eq(merchants.id, t.merchantId))) : [];
    const name = (m?.name ?? fallbackName).slice(0, 80);
    const cats = [...new Set(r.transaction.allocations.map((a) => a.categoryId))];
    const [rule] = await tx.insert(recurringRules).values({ ownerId: ctx.ownerId, name }).returning();
    const [v] = await tx
      .insert(recurringRuleVersions)
      .values({
        ownerId: ctx.ownerId,
        ruleId: rule!.id,
        effectiveDate: t.date,
        ...versionValues({
          kind,
          amount: t.amount,
          amountKnown: true,
          frequency,
          every: 1,
          unit: "month",
          day: frequency === "w1" ? null : Number(t.date.slice(8)),
          anchor: t.date,
          categoryId: kind === "loan_pay" || cats.length !== 1 ? null : (cats[0] ?? null),
          merchantId: t.merchantId,
          payment,
          commitmentId: t.commitmentId,
        }),
      })
      .returning();
    const occurrence = await decide(tx, ctx, rule!.id, t.date, { resolution: "confirmed", how: "created", transactionId: t.id, resolvedAt: new Date() });
    if (!t.recurring) await tx.update(transactions).set({ recurring: true }).where(eq(transactions.id, t.id));
    await audit(tx, ctx, { entity: "recurring_rule", entityId: rule!.id, action: "create", after: { rule, version: v, occurrence }, months: [monthOf(t.date)] });
    return r;
  });
}

/**
 * Upcoming occurrences that an unlinked transaction very probably already
 * is (see `likelyEntered`): occurrence key → transaction id. Each
 * transaction explains at most one occurrence.
 */
export async function likelyEnteredOccurrences(db: Executor, ctx: Ctx, occ: readonly PlannedOccurrence[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (occ.length === 0) return out;
  const dates = occ.map((o) => o.date).sort();
  const linked = db.select({ id: recurringOccurrences.transactionId }).from(recurringOccurrences).where(and(eq(recurringOccurrences.ownerId, ctx.ownerId), sql`${recurringOccurrences.transactionId} IS NOT NULL`));
  const rows = await db
    .select({ id: transactions.id, date: transactions.date, amount: transactions.amount, kind: transactions.kind, merchantId: transactions.merchantId, commitmentId: transactions.commitmentId })
    .from(transactions)
    .where(
      and(
        eq(transactions.ownerId, ctx.ownerId),
        inArray(transactions.kind, ["expense", "income", "repayment", "collection"]),
        between(transactions.date, addDays(dates[0]!, -MATCH_WINDOW_DAYS), addDays(dates.at(-1)!, MATCH_WINDOW_DAYS)),
        notInArray(transactions.id, linked),
      ),
    );
  if (rows.length === 0) return out;
  const allocs = await db
    .select({ transactionId: transactionAllocations.transactionId, categoryId: transactionAllocations.categoryId })
    .from(transactionAllocations)
    .where(and(eq(transactionAllocations.ownerId, ctx.ownerId), inArray(transactionAllocations.transactionId, rows.map((r) => r.id))))
    .orderBy(asc(transactionAllocations.position));
  const used = new Set<string>();
  for (const o of [...occ].sort((a, b) => compareDates(a.date, b.date))) {
    const dir = directionOfRecurring(o.kind);
    const txs: CandidateTx[] = rows
      .filter((r) => !used.has(r.id) && FAMILY[o.kind].includes(r.kind) && (!o.commitmentId || r.commitmentId === o.commitmentId))
      .map((r) => ({ id: r.id, date: r.date, amount: r.amount, direction: dir, categoryId: allocs.find((a) => a.transactionId === r.id)?.categoryId ?? null, merchantId: r.merchantId }));
    const hit = likelyEntered({ date: o.date, amount: o.amount, direction: dir, categoryId: o.categoryId, merchantId: o.merchantId }, txs);
    if (hit) {
      used.add(hit);
      out.set(`${o.ruleId}:${o.dueDate}`, hit);
    }
  }
  return out;
}
