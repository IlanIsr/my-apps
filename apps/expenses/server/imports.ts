/**
 * Statement imports and reconciliation (spec §20, DECISIONS D-018). Every
 * function is scoped to `ctx.ownerId`; every write is one database
 * transaction, serialized per owner (advisory lock), audited.
 *
 * Flow: `createDraft` (file read on the server, size / row limits, nothing
 * logged) → `updateDraft` (header row, mapping, confirmed period) →
 * `previewImport` (the plan + a token of everything it read) → `applyImport`
 * (refused when anything read changed: stale) → `rollbackPreview` /
 * `rollbackImport` (conflict-aware: later changes need an explicit decision).
 * Applied statement lines stay as history, also after a rollback.
 */

import "server-only";

import { createHash } from "node:crypto";

import { and, asc, desc, eq, gte, inArray, isNull, lte, ne, or, sql } from "drizzle-orm";
import { z } from "zod";

import {
  cardConfigVersions,
  cards,
  categories,
  commitments,
  coveragePeriods,
  envelopeClosings,
  importBatches,
  importEffects,
  importRejections,
  importRules,
  merchantAliases,
  merchants,
  recurringOccurrences,
  statementLines,
  statementRequirements,
  transactionLinks,
  transactionSettlements,
  transactions,
  accounts,
} from "@/db/fin";
import { deferredDebitDate } from "@/domain/cards";
import { versionAt } from "@/domain/config-history";
import { type IsoDate, addDays, monthOf } from "@/domain/dates";
import { type EntryDraft, emptyDraft } from "@/domain/entry";
import { type Decision, NEEDS_CATEGORY, creatableKinds, importImpact } from "@/domain/imports/impact";
import { type Mapping, type SourceKind, type StatementLine, decodeStatement, findHeaderRow, guessMapping, mergeSheets, normalizeRows, parseCsv } from "@/domain/imports/parse";
import { ZipRejected, checkZip } from "@/domain/imports/zip";
import { type ImportRule, LINE_KINDS, type LedgerTx, type OpenOccurrence, type PlanSource, type PlannedLine, manualMatchAllowed, planImport, statementReconcilable } from "@/domain/imports/plan";
import { toShekelsString } from "@/domain/money";
import { nameKey } from "@/domain/references";

import { type Ctx, type Executor, type FinDb, type FinTx, ServiceError, audit, inTransaction } from "./core";
import { listCommitments } from "./commitments";
import { insertEntry } from "./entry";
import { getPreferences } from "./preferences";
import { confirmOccurrence, plannedOccurrences } from "./recurring";
import { getTransaction, insertTransaction } from "./transactions";

export const IMPORT_LIMITS = { bytes: 5 * 1024 * 1024, rows: 5000, columns: 60, cell: 500 } as const;

export class ImportRejected extends ServiceError {
  constructor(
    readonly row: number,
    readonly fields: string[],
  ) {
    super("invalid", `import row ${row}: ${fields.join(",")}`);
  }
}

// ── reading the file ──

const iso = (d: Date) => `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;

/** The file's cells as strings (spreadsheet dates as YYYY-MM-DD, numbers as their exact text). Never logged. */
export async function readStatementFile(bytes: Uint8Array, fileName: string): Promise<{ format: "csv" | "xlsx"; encoding: string | null; rows: string[][]; sheets: { read: number; ignored: number } }> {
  if (bytes.byteLength === 0 || bytes.byteLength > IMPORT_LIMITS.bytes) throw new ServiceError("invalid", "file-size");
  const zip = bytes[0] === 0x50 && bytes[1] === 0x4b;
  let rows: unknown[][];
  let format: "csv" | "xlsx";
  let encoding: string | null = null;
  let sheets = { read: 1, ignored: 0 };
  if (zip || /\.xlsx$/i.test(fileName)) {
    format = "xlsx";
    // the archive's real expansion is measured before any parsing (zip bombs, malformed files)
    try {
      checkZip(bytes);
    } catch (e) {
      if (e instanceof ZipRejected) throw new ServiceError("invalid", e.problem === "expanded" || e.problem === "ratio" || e.problem === "entries" ? "file-expanded" : "file-unreadable");
      throw e;
    }
    try {
      const { default: readWorkbook } = await import("read-excel-file/node");
      // numbers kept as their text: amounts are parsed exactly, never through a float
      const book = await readWorkbook(Buffer.from(bytes), { parseNumber: (s: string) => s });
      // a statement spread over sheets of the same columns is one statement (rows appended under the first sheet's header)
      const merged = mergeSheets(book.map((x) => x.data as unknown[][]));
      rows = merged.rows;
      sheets = { read: merged.read, ignored: merged.ignored };
    } catch {
      throw new ServiceError("invalid", "file-unreadable");
    }
  } else {
    format = "csv";
    const d = decodeStatement(bytes);
    encoding = d.encoding;
    rows = parseCsv(d.text);
  }
  if (rows.length > IMPORT_LIMITS.rows + 50) throw new ServiceError("invalid", "file-rows");
  const out = rows
    .map((r) =>
      r.slice(0, IMPORT_LIMITS.columns).map((c) => (c instanceof Date ? iso(c) : c === null || c === undefined ? "" : String(c).slice(0, IMPORT_LIMITS.cell))),
    )
    .filter((r) => r.some((c) => c.trim()));
  if (!out.length) throw new ServiceError("invalid", "file-empty");
  return { format, encoding, rows: out, sheets };
}

// ── sources ──

const sourceInput = z.discriminatedUnion("kind", [z.object({ kind: z.literal("bank"), accountId: z.uuid() }).strict(), z.object({ kind: z.literal("card"), cardId: z.uuid() }).strict()]);

async function resolveSource(db: Executor, ctx: Ctx, raw: z.input<typeof sourceInput>, today: IsoDate): Promise<PlanSource & { label: string }> {
  const s = sourceInput.parse(raw);
  if (s.kind === "bank") {
    const [a] = await db.select().from(accounts).where(and(eq(accounts.ownerId, ctx.ownerId), eq(accounts.id, s.accountId)));
    if (!a) throw new ServiceError("invalid-reference", "account");
    if (a.type === "cash" || a.type === "cibus") throw new ServiceError("invalid", "source-kind");
    return { kind: "bank", key: `acc:${a.id}`, accountId: a.id, cardId: null, deferred: false, label: a.name };
  }
  const [c] = await db.select().from(cards).where(and(eq(cards.ownerId, ctx.ownerId), eq(cards.id, s.cardId)));
  if (!c) throw new ServiceError("invalid-reference", "card");
  const versions = await db.select().from(cardConfigVersions).where(and(eq(cardConfigVersions.ownerId, ctx.ownerId), eq(cardConfigVersions.cardId, c.id)));
  const v = versionAt(versions, monthOf(today));
  return { kind: "card", key: `card:${c.id}`, accountId: c.accountId, cardId: c.id, deferred: v?.debitType === "deferred", label: c.name };
}

function sourceOfBatch(b: typeof importBatches.$inferSelect): z.input<typeof sourceInput> {
  return b.sourceKind === "bank" ? { kind: "bank", accountId: b.accountId } : { kind: "card", cardId: b.cardId! };
}

// ── drafts ──

interface StoredRows {
  rows: string[][];
}

function linesOf(b: typeof importBatches.$inferSelect) {
  const all = (b.headers as StoredRows).rows;
  const header = all[b.headerRow] ?? [];
  return { header, ...normalizeRows(all.slice(b.headerRow + 1), b.mapping as Mapping, b.sourceKind) };
}

export async function createDraft(db: FinDb, ctx: Ctx, input: { source: z.input<typeof sourceInput>; fileName: string; bytes: Uint8Array }, today: IsoDate) {
  const fileName = input.fileName.replace(/[\\/]/g, "_").slice(0, 200) || "statement";
  const file = await readStatementFile(input.bytes, fileName);
  const sha = createHash("sha256").update(input.bytes).digest("hex");
  return inTransaction(db, async (tx) => {
    const source = await resolveSource(tx, ctx, input.source, today);
    const headerRow = findHeaderRow(file.rows);
    const mapping = guessMapping(file.rows[headerRow] ?? []);
    const [b] = await tx
      .insert(importBatches)
      .values({
        ownerId: ctx.ownerId,
        sourceKind: source.kind,
        sourceKey: source.key,
        accountId: source.accountId,
        cardId: source.cardId,
        fileName,
        fileSha256: sha,
        fileSize: input.bytes.byteLength,
        format: file.format,
        encoding: file.encoding,
        headerRow,
        mapping,
        headers: { rows: file.rows } satisfies StoredRows,
      })
      .returning();
    const n = linesOf(b!);
    await tx.update(importBatches).set({ skipped: n.skipped, lineCount: n.lines.length }).where(eq(importBatches.id, b!.id));
    await audit(tx, ctx, { entity: "import", entityId: b!.id, action: "draft", after: { fileName, sha, source: source.key, rows: file.rows.length, sheets: file.sheets } });
    return b!.id;
  });
}

async function batchOf(db: Executor, ctx: Ctx, id: string, lock = false) {
  const q = db.select().from(importBatches).where(and(eq(importBatches.ownerId, ctx.ownerId), eq(importBatches.id, id)));
  const [b] = lock ? await q.for("update") : await q;
  if (!b) throw new ServiceError("not-found", "import");
  return b;
}

/** What the draft steps show: rows, mapping, lines read, skipped rows, period guess, same file imported before. */
export async function draftView(db: Executor, ctx: Ctx, id: string) {
  const b = await batchOf(db, ctx, id);
  const n = linesOf(b);
  const dates = n.lines.map((l) => l.date).sort();
  const same = await db
    .select({ id: importBatches.id, appliedAt: importBatches.appliedAt })
    .from(importBatches)
    .where(and(eq(importBatches.ownerId, ctx.ownerId), eq(importBatches.sourceKey, b.sourceKey), eq(importBatches.fileSha256, b.fileSha256), eq(importBatches.status, "applied"), ne(importBatches.id, b.id)));
  return {
    batch: b,
    rows: (b.headers as StoredRows).rows,
    header: n.header,
    lines: n.lines,
    skipped: n.skipped,
    guess: { from: dates[0] ?? null, to: dates.at(-1) ?? null },
    sameFile: same,
  };
}

const mappingSchema = z.object(Object.fromEntries(["date", "chargeDate", "description", "amount", "debit", "credit", "category", "reference", "details"].map((k) => [k, z.int().min(-1).max(IMPORT_LIMITS.columns)]))).strict();

export async function updateDraft(
  db: FinDb,
  ctx: Ctx,
  id: string,
  expectedRevision: number,
  raw: { headerRow?: number; mapping?: Mapping; period?: { from: string; to: string } | null },
) {
  return inTransaction(db, async (tx) => {
    const b = await batchOf(tx, ctx, id, true);
    if (b.status !== "draft") throw new ServiceError("forbidden-state", "applied");
    if (b.revision !== expectedRevision) throw new ServiceError("stale", "import");
    const rows = (b.headers as StoredRows).rows;
    const headerRow = raw.headerRow ?? b.headerRow;
    if (headerRow < 0 || headerRow >= rows.length) throw new ServiceError("invalid", "header-row");
    const mapping = raw.mapping ? (mappingSchema.parse(raw.mapping) as Mapping) : raw.headerRow !== undefined && raw.headerRow !== b.headerRow ? guessMapping(rows[headerRow] ?? []) : (b.mapping as Mapping);
    if (mapping.date < 0 || mapping.description < 0 || (mapping.amount < 0 && mapping.debit < 0 && mapping.credit < 0)) throw new ServiceError("invalid", "mapping");
    const period = raw.period === undefined ? { from: b.periodFrom, to: b.periodTo } : raw.period;
    if (period && period.from && period.to && period.from > period.to) throw new ServiceError("invalid", "period");
    const n = normalizeRows(rows.slice(headerRow + 1), mapping, b.sourceKind);
    const [row] = await tx
      .update(importBatches)
      .set({ headerRow, mapping, skipped: n.skipped, lineCount: n.lines.length, periodFrom: period?.from ?? null, periodTo: period?.to ?? null })
      .where(eq(importBatches.id, b.id))
      .returning();
    return row!;
  });
}

/** Deletes a draft (nothing was applied). */
export async function deleteDraft(db: FinDb, ctx: Ctx, id: string) {
  await inTransaction(db, async (tx) => {
    const b = await batchOf(tx, ctx, id, true);
    if (b.status !== "draft") throw new ServiceError("forbidden-state", "applied");
    await tx.delete(importBatches).where(eq(importBatches.id, b.id));
    await audit(tx, ctx, { entity: "import", entityId: id, action: "draft-deleted" });
  });
}

// ── the ledger snapshot a plan reads ──

async function snapshot(db: Executor, ctx: Ctx, source: PlanSource, lines: readonly StatementLine[], today: IsoDate, windowDays = 45) {
  const dates = lines.map((l) => l.date).sort();
  const from = addDays(dates[0] ?? today, -windowDays);
  const to = addDays(dates.at(-1) ?? today, windowDays);
  const [deferred, cfg] = await Promise.all([
    db.select({ id: cards.id, accountId: cards.accountId }).from(cards).where(eq(cards.ownerId, ctx.ownerId)),
    db.select().from(cardConfigVersions).where(eq(cardConfigVersions.ownerId, ctx.ownerId)),
  ]);
  const deferredCards = deferred
    .filter((c) => versionAt(cfg.filter((v) => v.cardId === c.id), monthOf(today))?.debitType === "deferred")
    .map((c) => ({ cardId: c.id, accountId: c.accountId }));
  const cardIds = source.kind === "card" ? [source.cardId!] : deferredCards.filter((c) => c.accountId === source.accountId).map((c) => c.cardId);
  const settled = db
    .select({ id: transactionSettlements.transactionId })
    .from(transactionSettlements)
    .where(and(eq(transactionSettlements.ownerId, ctx.ownerId), eq(transactionSettlements.accountId, source.accountId), gte(transactionSettlements.date, from), lte(transactionSettlements.date, to)));
  const txs = await db
    .select()
    .from(transactions)
    .where(
      and(
        eq(transactions.ownerId, ctx.ownerId),
        or(
          and(gte(transactions.date, addDays(from, -400)), lte(transactions.date, to), cardIds.length ? inArray(transactions.cardId, cardIds) : sql`false`),
          and(gte(transactions.date, from), lte(transactions.date, to), or(eq(transactions.accountId, source.accountId), eq(transactions.counterAccountId, source.accountId))),
          inArray(transactions.id, settled),
        ),
      ),
    );
  const ids = txs.map((t) => t.id);
  const [sets, lineLinks] = await Promise.all([
    ids.length ? db.select().from(transactionSettlements).where(and(eq(transactionSettlements.ownerId, ctx.ownerId), inArray(transactionSettlements.transactionId, ids))) : [],
    ids.length
      ? db
          .select({ transactionId: statementLines.transactionId, settlementId: statementLines.settlementId, sourceKey: statementLines.sourceKey })
          .from(statementLines)
          .where(and(eq(statementLines.ownerId, ctx.ownerId), eq(statementLines.state, "applied"), inArray(statementLines.transactionId, ids)))
      : [],
  ]);
  const reconciledSet = new Set(lineLinks.flatMap((l) => (l.settlementId ? [l.settlementId] : [])));
  // a transaction is reconciled at transaction level by a line of this kind of source (card lines link purchases)
  const txReconciled = new Set(lineLinks.filter((l) => l.sourceKey.startsWith(source.kind === "card" ? "card:" : "acc:")).map((l) => l.transactionId!));
  const ledger: LedgerTx[] = txs.map((t) => ({
    id: t.id,
    revision: t.revision,
    kind: t.kind,
    funding: t.funding,
    date: t.date,
    amount: t.amount,
    merchantId: t.merchantId,
    cardId: t.cardId,
    accountId: t.accountId,
    counterAccountId: t.counterAccountId,
    commitmentType: t.commitmentType,
    counterparty: t.counterparty,
    reconciled: source.kind === "card" && txReconciled.has(t.id),
    settlements: sets
      .filter((s) => s.transactionId === t.id)
      .sort((a, b) => (a.date ?? "").localeCompare(b.date ?? "") || a.id.localeCompare(b.id))
      .map((s) => ({ id: s.id, date: s.date, amount: s.amount, status: s.status, accountId: s.accountId, viaCardBillId: s.viaCardBillId, reconciled: reconciledSet.has(s.id) })),
  }));
  return { ledger, deferredCards, from, to };
}

async function planOf(db: Executor, ctx: Ctx, b: typeof importBatches.$inferSelect, today: IsoDate, onlyRow?: number) {
  const source = await resolveSource(db, ctx, sourceOfBatch(b), today);
  const all = linesOf(b).lines;
  // a deferred line resolved on its own: the plan of that one line of its statement (same rules, same candidates)
  const lines = onlyRow === undefined ? all : all.filter((l) => l.row === onlyRow);
  const prefs = await getPreferences(db, ctx);
  const [{ ledger, deferredCards, from, to }, applied, rejected, ms, aliases, rules, occ] = await Promise.all([
    snapshot(db, ctx, source, lines, today),
    db
      .select({ fp: statementLines.fingerprint, occ: statementLines.occurrence, rank: statementLines.fileRank, outcome: statementLines.outcome, reference: statementLines.reference, from: importBatches.periodFrom, to: importBatches.periodTo })
      .from(statementLines)
      .innerJoin(importBatches, and(eq(importBatches.ownerId, statementLines.ownerId), eq(importBatches.id, statementLines.batchId)))
      .where(and(eq(statementLines.ownerId, ctx.ownerId), eq(statementLines.sourceKey, source.key), eq(statementLines.state, "applied"), ne(statementLines.outcome, "already"))),
    db.select().from(importRejections).where(and(eq(importRejections.ownerId, ctx.ownerId), eq(importRejections.sourceKey, source.key))),
    db.select({ id: merchants.id, key: merchants.nameKey }).from(merchants).where(and(eq(merchants.ownerId, ctx.ownerId), isNull(merchants.mergedIntoId))),
    db.select({ id: merchantAliases.merchantId, key: merchantAliases.aliasKey }).from(merchantAliases).where(eq(merchantAliases.ownerId, ctx.ownerId)),
    prefs.learning.importRules ? db.select().from(importRules).where(and(eq(importRules.ownerId, ctx.ownerId), eq(importRules.enabled, true))) : [],
    plannedOccurrences(db, ctx, addDays(today, -400), today, today),
  ]);
  const merchantKeys = new Map<string, string[]>();
  for (const m of [...ms, ...aliases]) merchantKeys.set(m.id, [...(merchantKeys.get(m.id) ?? []), m.key]);
  const occurrences: OpenOccurrence[] = occ
    .filter((o) => !o.transactionId && (o.state === "awaiting" || o.state === "upcoming") && o.date >= from && o.date <= to)
    .map((o) => ({
      ruleId: o.ruleId,
      dueDate: o.dueDate,
      amount: o.amount,
      name: o.ruleName,
      kind: o.kind as OpenOccurrence["kind"],
      accountId: o.payment.kind === "card" ? null : o.payment.accountId,
      cardId: o.payment.kind === "card" ? o.payment.cardId : null,
    }));
  const plan = planImport({
    source,
    lines,
    ledger,
    // « later » lines are pending, not imported: they come back to be processed
    applied: new Map(applied.filter((a) => a.outcome !== "later").map((a) => [`${a.fp}#${a.occ}`, { from: a.from, to: a.to, reference: !!a.reference.trim() }])),
    deferred: new Set(applied.filter((a) => a.outcome === "later").map((a) => `${a.fp}#${a.occ}`)),
    period: b.periodFrom && b.periodTo ? { from: b.periodFrom, to: b.periodTo } : null,
    sameCut: new Set(applied.filter((a) => a.outcome !== "later" && b.periodFrom && a.from === b.periodFrom && a.to === b.periodTo).map((a) => `${a.fp}#${a.rank ?? a.occ}`)),
    rejected: new Set(rejected.map((r) => `${r.lineKey}|${r.transactionId}`)),
    merchants: [...merchantKeys.entries()].map(([merchantId, keys]) => ({ merchantId, keys })),
    rules: rules.map(
      (r): ImportRule => ({ id: r.id, pattern: r.pattern, sourceKind: r.sourceKind, kind: (r.kind as ImportRule["kind"]) ?? null, merchantId: r.merchantId, categoryId: r.categoryId, enabled: r.enabled }),
    ),
    occurrences,
    deferredCards,
  });
  // the token covers everything the plan read: a change anywhere makes the preview stale
  const token = createHash("sha256")
    .update(
      JSON.stringify([
        b.revision,
        plan.lines.map((l) => [l.fingerprint, l.occurrence, l.kind, l.status, l.proposal, l.candidates.map((c) => [c.transactionId, c.settlementId, c.revision])]),
        ledger.map((t) => [t.id, t.revision, t.settlements.map((s) => [s.id, s.date, s.status, s.viaCardBillId, s.reconciled])]),
      ]),
    )
    .digest("hex");
  return { source, plan, token, ledger, occurrences, deferredCards };
}

/** The plan of a draft (step 6–10): lines, statuses, candidates, proposals, and the token apply checks. */
export async function previewImport(db: Executor, ctx: Ctx, id: string, today: IsoDate) {
  const b = await batchOf(db, ctx, id);
  if (b.status !== "draft") throw new ServiceError("forbidden-state", "applied");
  const p = await planOf(db, ctx, b, today);
  const months = [...new Set(p.plan.lines.map((l) => monthOf(l.line.date)))].sort();
  const closed = months.length
    ? await db.selectDistinct({ month: envelopeClosings.month }).from(envelopeClosings).where(and(eq(envelopeClosings.ownerId, ctx.ownerId), eq(envelopeClosings.effective, true), inArray(envelopeClosings.month, months)))
    : [];
  return { batch: b, source: p.source, lines: p.plan.lines, token: p.token, closedMonths: closed.map((c) => c.month).sort(), occurrences: p.occurrences, deferredCards: p.deferredCards };
}

// ── apply ──

const decisionSchema = z.discriminatedUnion("action", [
  z
    .object({
      action: z.literal("match"),
      transactionId: z.uuid(),
      settlementId: z.uuid().nullable(),
      /** Chosen by hand outside the suggestions (checked by `manualMatchAllowed`). */
      manual: z.boolean().optional(),
      reject: z.array(z.uuid()).max(20).optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("create"),
      kind: z.enum(LINE_KINDS),
      categoryId: z.uuid().nullable(),
      merchantName: z.string().trim().min(1).max(80).nullable(),
      merchantId: z.uuid().nullable(),
      counterAccountId: z.uuid().nullable(),
      linkedTo: z.uuid().nullable().optional(),
      linkedToRow: z.int().min(1).nullable().optional(),
      commitmentId: z.uuid().nullable().optional(),
      components: z.object({ principal: z.int().min(0), interest: z.int().min(0), fees: z.int().min(0) }).strict().nullable().optional(),
      /** A loan repayment recorded as the confirmed payment it is, its split not known yet (D-046). */
      allocationUnknown: z.boolean().optional(),
      reject: z.array(z.uuid()).max(20).optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("occurrence"),
      ruleId: z.uuid(),
      dueDate: z.string(),
      components: z.object({ principal: z.int().min(0), interest: z.int().min(0), fees: z.int().min(0) }).strict().nullable(),
      reject: z.array(z.uuid()).max(20).optional(),
    })
    .strict(),
  z.object({ action: z.literal("bill"), transactionId: z.uuid(), settlementId: z.uuid(), manual: z.boolean().optional() }).strict(),
  z.object({ action: z.literal("bill-new"), cardId: z.uuid(), attach: z.array(z.uuid()).max(500) }).strict(),
  z.object({ action: z.literal("skip") }).strict(),
  z.object({ action: z.literal("ignore"), reject: z.array(z.uuid()).max(20).optional() }).strict(),
  z.object({ action: z.literal("later"), reject: z.array(z.uuid()).max(20).optional() }).strict(),
]);

const ruleSchema = z
  .object({
    pattern: z.string().trim().min(3).max(120),
    sourceKind: z.enum(["bank", "card"]).nullable(),
    kind: z.enum(LINE_KINDS).nullable(),
    merchantId: z.uuid().nullable(),
    categoryId: z.uuid().nullable(),
  })
  .strict();

export const applyInput = z
  .object({
    token: z.string().regex(/^[0-9a-f]{64}$/),
    expectedRevision: z.int(),
    decisions: z.array(z.object({ row: z.int().min(1), decision: decisionSchema }).strict()).max(IMPORT_LIMITS.rows),
    /** Explicitly confirmed rules (« remember for next imports »): never inferred from one correction. */
    rules: z.array(ruleSchema).max(50).default([]),
  })
  .strict();
export type ApplyInput = z.input<typeof applyInput>;

async function lockImports(tx: Executor, ctx: Ctx) {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`imports:${ctx.ownerId}`}))`);
}

type Effect = typeof importEffects.$inferInsert & { /** the statement row it belongs to, until the line exists */ row?: number };

/** Settlement fields an import may change, as they were (for rollback). */
const settlementBefore = (s: typeof transactionSettlements.$inferSelect) => ({ date: s.date, status: s.status, accountId: s.accountId, viaCardBillId: s.viaCardBillId, amount: s.amount });

async function revisionOf(tx: Executor, ctx: Ctx, id: string) {
  const [r] = await tx.select({ revision: transactions.revision }).from(transactions).where(and(eq(transactions.ownerId, ctx.ownerId), eq(transactions.id, id)));
  return r!.revision;
}

/** The new transaction a statement line becomes (shared quick-add rules: validation, settlements, merchant). */
function draftFor(p: PlannedLine, d: Extract<Decision, { action: "create" }>, source: PlanSource, linkedTo: string | null): EntryDraft {
  const abs = Math.abs(p.line.amount);
  const base = { amount: toShekelsString(abs), date: p.line.date, categoryId: d.categoryId, merchantId: d.merchantId, note: "" };
  const settlementDate = p.line.chargeDate && source.kind === "bank" ? p.line.chargeDate : null;
  switch (d.kind) {
    case "purchase":
      return { ...emptyDraft("expense", p.line.date, `card:${source.cardId}`), ...base };
    case "expense":
    case "fee":
      return { ...emptyDraft("expense", p.line.date, `bank:${source.accountId}`), ...base, settlementDate };
    case "refund":
      // a refund inherits its original purchase's categories (D-001)
      return { ...emptyDraft("refund", p.line.date, source.kind === "card" ? `card:${source.cardId}` : `bank:${source.accountId}`), ...base, categoryId: null, linkedTo, settlementDate };
    case "income":
      return { ...emptyDraft("income", p.line.date, "cash"), ...base, accountId: source.accountId, counterparty: p.line.description.slice(0, 120), settlementDate };
    case "reimbursement":
      return { ...emptyDraft("reimbursement", p.line.date, "cash"), ...base, accountId: source.accountId, counterparty: p.line.description.slice(0, 120), settlementDate };
    case "transfer": {
      // on a card statement: cash withdrawn with the card — out through the card's debit, in on the day it was received
      if (source.kind === "card") return { ...emptyDraft("transfer", p.line.date, "cash"), ...base, categoryId: null, merchantId: null, viaCard: source.cardId!, toAccountId: d.counterAccountId, settlementDate: p.line.chargeDate ?? null };
      const out = p.line.amount < 0;
      return { ...emptyDraft("transfer", p.line.date, "cash"), ...base, categoryId: null, merchantId: null, accountId: out ? source.accountId : d.counterAccountId, toAccountId: out ? d.counterAccountId : source.accountId };
    }
    case "loan": {
      // the same entries as the quick add: a repayment with its split (principal + interest + fees = the debit), or proceeds
      const own = { ...base, categoryId: null, merchantId: null, accountId: source.accountId, commitmentId: d.commitmentId ?? null };
      if (p.line.amount >= 0) return { ...emptyDraft("loan_in", p.line.date, "cash"), ...own };
      const c = d.components;
      if (d.allocationUnknown && !c) return { ...emptyDraft("loan_pay", p.line.date, "cash"), ...own, allocationUnknown: true };
      if (!c) throw new ImportRejected(p.line.row, ["components"]);
      return { ...emptyDraft("loan_pay", p.line.date, "cash"), ...own, components: { principal: toShekelsString(c.principal), interest: toShekelsString(c.interest), fees: toShekelsString(c.fees) } };
    }
    default:
      throw new ImportRejected(p.line.row, ["kind"]);
  }
}

/**
 * Applies a reviewed plan. Refused as `stale` when anything the preview read
 * changed (another import, an edit, a new rejection). One database
 * transaction: lines, transactions, settlements, bills, effects, coverage,
 * rules and audit together.
 */
export async function applyImport(db: FinDb, ctx: Ctx, id: string, raw: ApplyInput, today: IsoDate) {
  const parsed = applyInput.safeParse(raw);
  if (!parsed.success) throw new ServiceError("invalid", parsed.error.issues[0]?.path.join(".") || "import");
  const input = parsed.data;
  const ictx: Ctx = { ...ctx, origin: "import", sessionId: id };
  return inTransaction(db, async (tx) => {
    await lockImports(tx, ictx);
    const b = await batchOf(tx, ictx, id, true);
    if (b.status !== "draft") throw new ServiceError("forbidden-state", "applied");
    if (b.revision !== input.expectedRevision) throw new ServiceError("stale", "import");
    if (!b.periodFrom || !b.periodTo) throw new ServiceError("invalid", "period");
    const { source, plan, token } = await planOf(tx, ictx, b, today);
    if (token !== input.token) throw new ServiceError("stale", "plan");

    const decisions = new Map(input.decisions.map((d) => [d.row, d.decision as Decision]));
    const impact = importImpact(plan.lines, decisions);
    if (impact.undecided.length) throw new ImportRejected(impact.undecided[0]!, ["undecided"]);
    const usedTx = new Set<string>();
    const effects: Effect[] = [];
    const months = new Set<string>();
    const lineIds = new Map<number, string>();

    // rules confirmed explicitly by the user
    const prefs = await getPreferences(tx, ictx);
    for (const r of input.rules) {
      if (!prefs.learning.importRules) break;
      const pattern = nameKey(r.pattern);
      if (pattern.length < 3) throw new ServiceError("invalid", "rule-pattern");
      await tx
        .insert(importRules)
        .values({ ownerId: ictx.ownerId, pattern, sourceKind: r.sourceKind, kind: r.kind, merchantId: r.merchantId, categoryId: r.categoryId })
        .onConflictDoNothing();
    }

    // originals before the refunds that point at them (a refund may refund a purchase of the same statement)
    const byRow = new Map<number, string>();
    const ordered = [...plan.lines].sort((x, y) => {
      const rx = decisions.get(x.line.row)?.action === "create" && (decisions.get(x.line.row) as { linkedToRow?: number | null }).linkedToRow ? 1 : 0;
      const ry = decisions.get(y.line.row)?.action === "create" && (decisions.get(y.line.row) as { linkedToRow?: number | null }).linkedToRow ? 1 : 0;
      return rx - ry || x.line.row - y.line.row;
    });
    const bumped = new Map<string, number>();
    for (const p of ordered) {
      const d = p.status === "already" ? null : decisions.get(p.line.row)!;
      // a pending « later » line of the same identity is replaced by this one (kept as history, never applied twice)
      if (p.deferredBefore) {
        await tx
          .update(statementLines)
          .set({ state: "superseded" })
          .where(and(eq(statementLines.ownerId, ictx.ownerId), eq(statementLines.sourceKey, source.key), eq(statementLines.fingerprint, p.fingerprint), eq(statementLines.occurrence, p.occurrence), eq(statementLines.state, "applied"), eq(statementLines.outcome, "later")));
      }
      // a possible duplicate the user says is another transaction: the next free rank of its identity
      let occurrence = p.occurrence;
      if (p.status === "duplicate" && d && d.action !== "skip") {
        if (!bumped.has(p.fingerprint)) {
          const [m] = await tx
            .select({ max: sql<number>`coalesce(max(${statementLines.occurrence}), -1)::int` })
            .from(statementLines)
            .where(and(eq(statementLines.ownerId, ictx.ownerId), eq(statementLines.sourceKey, source.key), eq(statementLines.fingerprint, p.fingerprint), eq(statementLines.state, "applied")));
          bumped.set(p.fingerprint, Math.max(m!.max, ...plan.lines.filter((x) => x.fingerprint === p.fingerprint).map((x) => x.occurrence)));
        }
        occurrence = bumped.get(p.fingerprint)! + 1;
        bumped.set(p.fingerprint, occurrence);
      }
      const outcome = d?.action === "skip" ? ({ outcome: "already", transactionId: null, settlementId: null } as const) : await applyLine(tx, ictx, b, source, p, d, usedTx, effects, months, today, byRow);
      if (outcome.transactionId) byRow.set(p.line.row, outcome.transactionId);
      const [line] = await tx
        .insert(statementLines)
        .values({
          ownerId: ictx.ownerId,
          batchId: b.id,
          sourceKey: source.key,
          rowIndex: p.line.row,
          raw: p.line.raw,
          date: p.line.date,
          chargeDate: p.line.chargeDate,
          amount: p.line.amount,
          description: p.line.description.slice(0, 500),
          details: p.line.details.slice(0, 500),
          categoryText: p.line.category.slice(0, 200),
          reference: p.line.reference.slice(0, 100),
          installmentK: p.line.installment?.k ?? null,
          installmentN: p.line.installment?.n ?? null,
          fingerprint: p.fingerprint,
          occurrence,
          fileRank: occurrence === p.occurrence ? null : p.occurrence,
          kind: d && d.action === "create" ? d.kind : p.kind,
          state: "applied",
          outcome: outcome.outcome,
          transactionId: outcome.transactionId,
          settlementId: outcome.settlementId,
          decidedAt: new Date(),
        })
        .returning({ id: statementLines.id });
      lineIds.set(p.line.row, line!.id);
      if (d && "reject" in d && d.reject?.length) {
        await tx
          .insert(importRejections)
          .values(d.reject.map((t) => ({ ownerId: ictx.ownerId, sourceKey: source.key, lineKey: `${p.fingerprint}#${p.occurrence}`, transactionId: t })))
          .onConflictDoNothing();
      }
    }

    // rules that classified a created / matched line: one more use (transparency in Settings)
    const used = [...new Set(plan.lines.filter((l) => l.ruleId && ["create", "match"].includes(decisions.get(l.line.row)?.action ?? "")).map((l) => l.ruleId!))];
    if (used.length) await tx.update(importRules).set({ hits: sql`${importRules.hits} + 1`, lastUsedAt: new Date() }).where(and(eq(importRules.ownerId, ictx.ownerId), inArray(importRules.id, used)));

    // a deferred card's statement: its purchases and credits are paid by one bill per charge date
    if (source.kind === "card" && source.deferred) await linkCardBills(tx, ictx, b, source, plan.lines, lineIds, effects, months);

    if (effects.length) {
      // « right after the import » = after everything it did (linking to a bill touches the purchase's revision too)
      const ids = [...new Set(effects.map((e) => e.transactionId))];
      const revs = await tx.select({ id: transactions.id, revision: transactions.revision }).from(transactions).where(and(eq(transactions.ownerId, ictx.ownerId), inArray(transactions.id, ids)));
      const rev = new Map(revs.map((r) => [r.id, r.revision]));
      await tx.insert(importEffects).values(
        effects.map(({ row, ...e }) => ({ ...e, revisionAfter: rev.get(e.transactionId) ?? e.revisionAfter, lineId: e.lineId ?? (row !== undefined ? (lineIds.get(row) ?? null) : null) })),
      );
    }
    await tx.insert(coveragePeriods).values({ ownerId: ictx.ownerId, sourceKey: source.key, batchId: b.id, from: b.periodFrom, to: b.periodTo });
    const [done] = await tx
      .update(importBatches)
      .set({ status: "applied", appliedAt: new Date(), lineCount: plan.lines.length })
      .where(eq(importBatches.id, b.id))
      .returning();
    for (const p of plan.lines) months.add(monthOf(p.line.date));
    await audit(tx, ictx, { entity: "import", entityId: b.id, action: "apply", after: { counts: impact.counts, period: [b.periodFrom, b.periodTo] }, months: [...months] });
    return { batch: done!, impact };
  });
}

/** A transaction chosen by hand: accepted only if `manualMatchAllowed` says so (same source, nature, amount, not reconciled). */
async function manualCandidate(tx: Executor, ctx: Ctx, source: PlanSource, p: PlannedLine, transactionId: string, settlementId: string | null, today: IsoDate) {
  const { ledger } = await snapshot(tx, ctx, source, [p.line], today, 400);
  const t = ledger.find((x) => x.id === transactionId);
  if (!t || !manualMatchAllowed(p.line, p.kind, t, settlementId, source)) return null;
  return { transactionId, settlementId, revision: t.revision };
}

/**
 * Transactions the user may reconcile a line with by hand, outside the
 * suggestion criteria (any date within ~13 months, no merchant evidence
 * needed): the manual rule decides, never a guess.
 */
export async function manualCandidates(db: Executor, ctx: Ctx, id: string, row: number, today: IsoDate) {
  const b = await batchOf(db, ctx, id);
  const { plan, source } = await planOf(db, ctx, b, today);
  const p = plan.lines.find((l) => l.line.row === row);
  if (!p) throw new ServiceError("not-found", "row");
  const { ledger } = await snapshot(db, ctx, source, [p.line], today, 400);
  const out: { transactionId: string; settlementId: string | null; date: string; amount: number; kind: string; days: number }[] = [];
  for (const t of ledger) {
    // a card line pays the card's part only — never a part paid otherwise (P-5: a settlement on the wallet or the meal card)
    const options = source.kind === "card" && p.kind !== "installment" && p.kind !== "card_bill" ? [t.settlements.find((s) => !s.reconciled && (!t.accountId || s.viaCardBillId || s.accountId === t.accountId))?.id ?? null] : t.settlements.map((s) => s.id);
    for (const sid of options) {
      if (!manualMatchAllowed(p.line, p.kind, t, sid, source)) continue;
      const s = t.settlements.find((x) => x.id === sid);
      out.push({ transactionId: t.id, settlementId: sid, date: s?.date ?? t.date, amount: p.kind === "card_bill" ? t.amount : (s?.amount ?? t.amount), kind: t.kind, days: Math.abs(Math.round((Date.parse(s?.date ?? t.date) - Date.parse(p.line.date)) / 86_400_000)) });
    }
  }
  return out.sort((a, c) => a.days - c.days || a.transactionId.localeCompare(c.transactionId)).slice(0, 30);
}

interface LineOutcomeRow {
  outcome: "matched" | "created" | "bill" | "bill_created" | "occurrence" | "already" | "ignored" | "later";
  transactionId: string | null;
  settlementId: string | null;
}

async function applyLine(
  tx: FinTx,
  ctx: Ctx,
  b: typeof importBatches.$inferSelect,
  source: PlanSource,
  p: PlannedLine,
  d: Decision | null,
  usedTx: Set<string>,
  effects: Effect[],
  months: Set<string>,
  today: IsoDate,
  byRow: ReadonlyMap<number, string>,
): Promise<LineOutcomeRow> {
  const row = p.line.row;
  const effect = (e: Omit<Effect, "ownerId" | "batchId" | "row">) => effects.push({ ownerId: ctx.ownerId, batchId: b.id, ...e, row });
  if (!d) return { outcome: "already", transactionId: null, settlementId: null };
  const abs = Math.abs(p.line.amount);
  months.add(monthOf(p.line.date));
  switch (d.action) {
    case "skip":
      return { outcome: "already", transactionId: null, settlementId: null };
    case "ignore":
      return { outcome: "ignored", transactionId: null, settlementId: null };
    case "later":
      return { outcome: "later", transactionId: null, settlementId: null };

    case "match": {
      // a candidate the plan showed, or one chosen by hand that the manual rule accepts; each transaction once
      const c = p.candidates.find((x) => x.transactionId === d.transactionId && x.settlementId === d.settlementId) ?? (d.manual ? await manualCandidate(tx, ctx, source, p, d.transactionId, d.settlementId, today) : null);
      // each transaction once — an instalment purchase, each instalment once (a statement may list several of them)
      const use = p.kind === "installment" && c?.settlementId ? `s:${c.settlementId}` : (c?.transactionId ?? "");
      if (!c || usedTx.has(use) || p.kind === "card_bill") throw new ImportRejected(row, ["candidate"]);
      usedTx.add(use);
      let before: unknown = null;
      if (c.settlementId && source.kind === "bank") {
        const [s] = await tx.select().from(transactionSettlements).where(and(eq(transactionSettlements.ownerId, ctx.ownerId), eq(transactionSettlements.id, c.settlementId))).for("update");
        before = settlementBefore(s!);
        // the statement confirms an expected movement; a confirmed (verified) date is never overwritten
        if (s!.status === "expected" || s!.date === null) {
          await tx.update(transactionSettlements).set({ status: "confirmed", date: p.line.chargeDate ?? p.line.date }).where(eq(transactionSettlements.id, s!.id));
        }
        if (s!.date) months.add(monthOf(s!.date));
      }
      effect({ effect: "matched", transactionId: c.transactionId, settlementId: c.settlementId, before, revisionAfter: await revisionOf(tx, ctx, c.transactionId) });
      return { outcome: "matched", transactionId: c.transactionId, settlementId: c.settlementId };
    }

    case "bill": {
      const c = p.candidates.find((x) => x.transactionId === d.transactionId && x.settlementId === d.settlementId) ?? (d.manual ? await manualCandidate(tx, ctx, source, p, d.transactionId, d.settlementId, today) : null);
      if (!c || p.kind !== "card_bill" || usedTx.has(c.transactionId)) throw new ImportRejected(row, ["candidate"]);
      usedTx.add(c.transactionId);
      const [bill] = await tx.select().from(transactions).where(and(eq(transactions.ownerId, ctx.ownerId), eq(transactions.id, c.transactionId))).for("update");
      const [s] = await tx.select().from(transactionSettlements).where(eq(transactionSettlements.id, c.settlementId!)).for("update");
      const linked = await tx.select().from(transactionSettlements).where(and(eq(transactionSettlements.ownerId, ctx.ownerId), eq(transactionSettlements.viaCardBillId, bill!.id))).for("update");
      const before = { amount: bill!.amount, settlement: settlementBefore(s!), linked: linked.map((x) => ({ id: x.id, ...settlementBefore(x) })) };
      // the debit is the truth: the bill takes its amount and date; its purchases are confirmed on that day
      if (bill!.amount !== abs) {
        await tx.update(transactionSettlements).set({ amount: abs }).where(eq(transactionSettlements.id, s!.id));
        await tx.update(transactions).set({ amount: abs }).where(eq(transactions.id, bill!.id));
      }
      await tx.update(transactionSettlements).set({ status: "confirmed", date: p.line.date }).where(eq(transactionSettlements.id, s!.id));
      if (linked.length) await tx.update(transactionSettlements).set({ status: "confirmed", date: p.line.date }).where(inArray(transactionSettlements.id, linked.map((x) => x.id)));
      for (const x of linked) if (x.date) months.add(monthOf(x.date));
      effect({ effect: "bill_matched", transactionId: bill!.id, settlementId: s!.id, before, revisionAfter: await revisionOf(tx, ctx, bill!.id) });
      return { outcome: "bill", transactionId: bill!.id, settlementId: s!.id };
    }

    case "bill-new": {
      if (p.kind !== "card_bill" && p.line.amount >= 0) throw new ImportRejected(row, ["kind"]);
      if (source.kind !== "bank" || p.line.amount >= 0) throw new ImportRejected(row, ["kind"]);
      const [card] = await tx.select().from(cards).where(and(eq(cards.ownerId, ctx.ownerId), eq(cards.id, d.cardId)));
      if (!card || card.accountId !== source.accountId) throw new ImportRejected(row, ["card"]);
      const view = await insertTransaction(tx, ctx, {
        kind: "card_settlement",
        date: p.line.date,
        amount: abs,
        method: "bank",
        accountId: source.accountId,
        cardId: card.id,
        settlements: [{ date: p.line.date, amount: abs, status: "confirmed", accountId: source.accountId }],
      });
      const billId = view.transaction.id;
      const billSettlement = view.settlements[0]!.id;
      if (d.attach.length) {
        // only the card's own pending purchases: expected, not yet on a bill, on this account
        const pending = await tx
          .select({ s: transactionSettlements, cardId: transactions.cardId })
          .from(transactionSettlements)
          .innerJoin(transactions, and(eq(transactions.ownerId, transactionSettlements.ownerId), eq(transactions.id, transactionSettlements.transactionId)))
          .where(and(eq(transactionSettlements.ownerId, ctx.ownerId), inArray(transactionSettlements.id, d.attach)))
          .for("update");
        if (pending.length !== new Set(d.attach).size) throw new ImportRejected(row, ["attach"]);
        for (const x of pending) {
          if (x.cardId !== card.id || x.s.viaCardBillId || x.s.status !== "expected" || x.s.accountId !== source.accountId) throw new ImportRejected(row, ["attach"]);
          await tx
            .update(transactionSettlements)
            .set({ viaCardBillId: billId, viaCardBillKind: "card_settlement", accountId: null, status: "confirmed", date: p.line.date })
            .where(eq(transactionSettlements.id, x.s.id));
          effect({ effect: "attached", transactionId: x.s.transactionId, settlementId: x.s.id, before: settlementBefore(x.s), revisionAfter: await revisionOf(tx, ctx, x.s.transactionId) });
        }
      }
      effect({ effect: "bill_created", transactionId: billId, settlementId: billSettlement, before: null, revisionAfter: await revisionOf(tx, ctx, billId) });
      return { outcome: "bill_created", transactionId: billId, settlementId: billSettlement };
    }

    case "occurrence": {
      const occ = p.status === "occurrence" ? p.proposal.occurrence : null;
      if (!occ || occ.ruleId !== d.ruleId || occ.dueDate !== d.dueDate) throw new ImportRejected(row, ["occurrence"]);
      const r = await confirmOccurrence(tx as unknown as FinDb, ctx, { ruleId: d.ruleId, dueDate: d.dueDate, amount: abs, date: p.line.date, components: d.components, scope: "once", note: "" }, today);
      const t = await getTransaction(tx, ctx, r.transactionId);
      const s = source.kind === "bank" ? (t.settlements.find((x) => x.accountId === source.accountId) ?? null) : (t.settlements[0] ?? null);
      if (s && source.kind === "bank" && s.date !== (p.line.chargeDate ?? p.line.date)) {
        await tx.update(transactionSettlements).set({ date: p.line.chargeDate ?? p.line.date, status: "confirmed" }).where(eq(transactionSettlements.id, s.id));
      }
      effect({ effect: "occurrence", transactionId: t.transaction.id, settlementId: s?.id ?? null, before: { ruleId: d.ruleId, dueDate: d.dueDate }, revisionAfter: await revisionOf(tx, ctx, t.transaction.id) });
      return { outcome: "occurrence", transactionId: t.transaction.id, settlementId: source.kind === "bank" ? (s?.id ?? null) : (s?.id ?? null) };
    }

    case "create": {
      if (p.kind === "installment" || p.kind === "card_bill") throw new ImportRejected(row, ["kind"]);
      if (!creatableKinds(p.line, source.kind).includes(d.kind)) throw new ImportRejected(row, ["kind"]);
      if (d.kind === "loan") {
        // one of the owner's loans; a repayment is its split (principal + interest + fees = the debit) or, said
        // explicitly, the confirmed payment whose split is not known yet (D-046) — never something in between
        const [loan] = d.commitmentId ? await tx.select({ type: commitments.type }).from(commitments).where(and(eq(commitments.ownerId, ctx.ownerId), eq(commitments.id, d.commitmentId))) : [];
        if (!loan || loan.type !== "loan") throw new ImportRejected(row, ["commitment"]);
        const unknown = d.allocationUnknown === true;
        if (unknown && (p.line.amount >= 0 || d.components)) throw new ImportRejected(row, ["components"]);
        if (p.line.amount < 0 && !unknown && (!d.components || d.components.principal + d.components.interest + d.components.fees !== Math.abs(p.line.amount))) throw new ImportRejected(row, ["components"]);
      } else if (d.commitmentId || d.components || d.allocationUnknown) throw new ImportRejected(row, ["kind"]);
      if (NEEDS_CATEGORY.has(d.kind) && !d.categoryId) throw new ImportRejected(row, ["category"]);
      if (d.kind === "transfer") {
        if (!d.counterAccountId || d.counterAccountId === source.accountId) throw new ImportRejected(row, ["counter-account"]);
      }
      if (d.categoryId) {
        const [c] = await tx.select({ kind: categories.kind }).from(categories).where(and(eq(categories.ownerId, ctx.ownerId), eq(categories.id, d.categoryId)));
        if (!c || c.kind !== (d.kind === "income" ? "income" : "expense")) throw new ImportRejected(row, ["category"]);
      }
      let linkedTo: string | null = null;
      if (d.kind === "refund") {
        linkedTo = d.linkedToRow ? (byRow.get(d.linkedToRow) ?? null) : (d.linkedTo ?? null);
        if (!linkedTo) throw new ImportRejected(row, ["original"]);
      }
      const draft = draftFor(p, d, source, linkedTo);
      let created;
      try {
        created = await insertEntry(tx, ctx, { draft, merchantName: d.merchantId ? null : d.merchantName, commitment: null }, today);
      } catch (e) {
        if (e instanceof ServiceError && e.detail?.startsWith("entry:")) throw new ImportRejected(row, e.detail.slice(6).trim().split(","));
        throw e;
      }
      const t = created.transaction;
      const s = source.kind === "bank" ? (t.settlements.find((x) => x.accountId === source.accountId) ?? null) : (t.settlements[0] ?? null);
      // a line of the account's own statement is the movement itself: confirmed, on the day the statement gives
      // (an entry typed with a debit date is only expected — here the bank has already posted it)
      if (s && source.kind === "bank" && s.status !== "confirmed") {
        await tx.update(transactionSettlements).set({ status: "confirmed", date: p.line.chargeDate ?? p.line.date }).where(and(eq(transactionSettlements.ownerId, ctx.ownerId), eq(transactionSettlements.id, s.id)));
      }
      effect({ effect: "created", transactionId: t.transaction.id, settlementId: s?.id ?? null, before: null, revisionAfter: t.transaction.revision });
      return { outcome: "created", transactionId: t.transaction.id, settlementId: source.kind === "bank" ? (s?.id ?? null) : null };
    }
  }
}

/**
 * A deferred card statement: each charge date's purchases and credits are
 * paid by one bill (`card_settlement`) — the one the bank debit already
 * created (confirmed), else a new expected bill for the statement total.
 * Each line's settlement is linked to it, with the bill's date and certainty.
 */
async function linkCardBills(
  tx: FinTx,
  ctx: Ctx,
  b: typeof importBatches.$inferSelect,
  source: PlanSource,
  lines: readonly PlannedLine[],
  lineIds: Map<number, string>,
  effects: Effect[],
  months: Set<string>,
) {
  const versions = await tx.select().from(cardConfigVersions).where(and(eq(cardConfigVersions.ownerId, ctx.ownerId), eq(cardConfigVersions.cardId, source.cardId!)));
  const applied = await tx
    .select()
    .from(statementLines)
    .where(and(eq(statementLines.ownerId, ctx.ownerId), eq(statementLines.batchId, b.id), inArray(statementLines.outcome, ["matched", "created", "occurrence"])));
  const groups = new Map<IsoDate, { line: typeof statementLines.$inferSelect; settlement: typeof transactionSettlements.$inferSelect }[]>();
  for (const l of applied) {
    if (!l.transactionId) continue;
    const sets = await tx.select().from(transactionSettlements).where(and(eq(transactionSettlements.ownerId, ctx.ownerId), eq(transactionSettlements.transactionId, l.transactionId))).for("update");
    const s = l.settlementId ? sets.find((x) => x.id === l.settlementId) : sets.find((x) => !x.viaCardBillId && x.status === "expected");
    if (!s || s.viaCardBillId) continue;
    const v = versionAt(versions, monthOf(l.date));
    const charge = l.chargeDate ?? (v?.debitDay ? deferredDebitDate(l.date, v.debitDay) : (b.periodTo ?? l.date));
    groups.set(charge, [...(groups.get(charge) ?? []), { line: l, settlement: s }]);
  }
  // Which bill pays a charge date: the bill dated that very day; else a bill a bank debit created a few days around it
  // (a debit is not always posted on the statement's charge date) — provided that day is not itself a charge date of
  // the card's statements, and the debit still has room for these lines; else a new expected bill. Charge dates with
  // their own bill are linked first, so a neighbouring date never takes their place.
  const billsNear = (charge: IsoDate) =>
    tx
      .select({ t: transactions, s: transactionSettlements })
      .from(transactions)
      .innerJoin(transactionSettlements, and(eq(transactionSettlements.ownerId, transactions.ownerId), eq(transactionSettlements.transactionId, transactions.id)))
      .where(and(eq(transactions.ownerId, ctx.ownerId), eq(transactions.kind, "card_settlement"), eq(transactions.cardId, source.cardId!), gte(transactionSettlements.date, addDays(charge, -3)), lte(transactionSettlements.date, addDays(charge, 3))))
      .orderBy(asc(transactionSettlements.date), asc(transactions.id));
  const linkedNet = async (billId: string) => {
    const rows = await tx
      .select({ amount: transactionSettlements.amount, kind: transactions.kind })
      .from(transactionSettlements)
      .innerJoin(transactions, and(eq(transactions.ownerId, transactionSettlements.ownerId), eq(transactions.id, transactionSettlements.transactionId)))
      .where(and(eq(transactionSettlements.ownerId, ctx.ownerId), eq(transactionSettlements.viaCardBillId, billId)));
    // purchases (and other debits of the card) add, refunds and credits subtract — as the accounting engine reads a bill
    return rows.reduce((acc, r) => acc + (r.kind === "expense" || r.kind === "repayment" || r.kind === "lending" || r.kind === "transfer" ? r.amount : -r.amount), 0);
  };
  const netOf = (group: { line: typeof statementLines.$inferSelect; settlement: typeof transactionSettlements.$inferSelect }[]) => group.reduce((acc, g) => acc + (g.line.amount < 0 ? g.settlement.amount : -g.settlement.amount), 0);
  const ordered = [...groups.entries()].sort(([a], [b2]) => a.localeCompare(b2));
  const exact = new Map<IsoDate, { t: typeof transactions.$inferSelect; s: typeof transactionSettlements.$inferSelect }>();
  for (const [charge] of ordered) {
    const same = (await billsNear(charge)).find((x) => x.s.date === charge);
    if (same) exact.set(charge, same);
  }
  for (const [charge, group] of [...ordered.filter(([c]) => exact.has(c)), ...ordered.filter(([c]) => !exact.has(c))]) {
    const net = netOf(group);
    let bill = exact.get(charge) ?? null;
    let created = false;
    if (!bill) {
      const near = (await billsNear(charge)).filter((x) => x.s.status === "confirmed" && x.s.date !== null && !groups.has(x.s.date));
      const roomy: typeof near = [];
      for (const x of near) {
        const [own] = await tx
          .select({ id: statementLines.id })
          .from(statementLines)
          .where(and(eq(statementLines.ownerId, ctx.ownerId), eq(statementLines.sourceKey, source.key), eq(statementLines.state, "applied"), eq(statementLines.chargeDate, x.s.date!)))
          .limit(1);
        if (!own && (await linkedNet(x.t.id)) + net <= x.t.amount) roomy.push(x);
      }
      bill = roomy.sort((x, y) => Math.abs(Date.parse(x.s.date!) - Date.parse(charge)) - Math.abs(Date.parse(y.s.date!) - Date.parse(charge)) || x.t.id.localeCompare(y.t.id))[0] ?? null;
    }
    if (!bill) {
      if (net <= 0) continue; // credits only: nothing is debited; the lines stay reconciled without a bill
      const view = await insertTransaction(tx, ctx, {
        kind: "card_settlement",
        date: charge,
        amount: net,
        method: "bank",
        accountId: source.accountId,
        cardId: source.cardId,
        settlements: [{ date: charge, amount: net, status: "expected", accountId: source.accountId }],
      });
      const [t] = await tx.select().from(transactions).where(eq(transactions.id, view.transaction.id));
      const [s] = await tx.select().from(transactionSettlements).where(eq(transactionSettlements.id, view.settlements[0]!.id));
      bill = { t: t!, s: s! };
      created = true;
      effects.push({ ownerId: ctx.ownerId, batchId: b.id, lineId: null, effect: "bill_created", transactionId: t!.id, settlementId: s!.id, before: null, revisionAfter: t!.revision });
    }
    for (const g of group) {
      await tx
        .update(transactionSettlements)
        .set({ viaCardBillId: bill.t.id, viaCardBillKind: "card_settlement", accountId: null, date: bill.s.date, status: bill.s.status })
        .where(eq(transactionSettlements.id, g.settlement.id));
      if (g.settlement.date) months.add(monthOf(g.settlement.date));
      effects.push({
        ownerId: ctx.ownerId,
        batchId: b.id,
        lineId: lineIds.get(g.line.rowIndex) ?? g.line.id,
        effect: "linked_to_bill",
        transactionId: g.settlement.transactionId,
        settlementId: g.settlement.id,
        before: settlementBefore(g.settlement),
        revisionAfter: await revisionOf(tx, ctx, g.settlement.transactionId),
      });
    }
    // An expected bill is only what the statements say will be debited: lines a later statement adds to that charge date
    // raise it (a confirmed bill is the bank's debit — never changed here; what it does not explain stays a residual).
    if (!created && bill.s.status === "expected" && net !== 0 && bill.t.amount + net > 0) {
      const amount = bill.t.amount + net;
      await tx.update(transactionSettlements).set({ amount }).where(eq(transactionSettlements.id, bill.s.id));
      await tx.update(transactions).set({ amount }).where(eq(transactions.id, bill.t.id));
      effects.push({ ownerId: ctx.ownerId, batchId: b.id, lineId: null, effect: "bill_matched", transactionId: bill.t.id, settlementId: bill.s.id, before: { amount: bill.t.amount, settlement: settlementBefore(bill.s), linked: [] }, revisionAfter: await revisionOf(tx, ctx, bill.t.id) });
    }
  }
}

// ── rollback ──

export interface RollbackItem {
  effectId: string;
  effect: string;
  transactionId: string;
  /** What undoing it does: delete what the import created, or restore what it changed. */
  action: "delete" | "restore";
  /** Later work the rollback would erase: it needs an explicit decision (keep). */
  conflicts: ("edited" | "receipt" | "links" | "reconciled-later" | "missing")[];
}

/** What undoing an import would do, and which later changes it would collide with. */
export async function rollbackPreview(db: Executor, ctx: Ctx, id: string) {
  const b = await batchOf(db, ctx, id);
  if (b.status !== "applied") throw new ServiceError("forbidden-state", "not-applied");
  const effects = await db.select().from(importEffects).where(and(eq(importEffects.ownerId, ctx.ownerId), eq(importEffects.batchId, id), eq(importEffects.rolledBack, false)));
  const txIds = [...new Set(effects.map((e) => e.transactionId))];
  const [txs, laterLines, links, occ] = await Promise.all([
    txIds.length ? db.select().from(transactions).where(and(eq(transactions.ownerId, ctx.ownerId), inArray(transactions.id, txIds))) : [],
    txIds.length
      ? db
          .select({ transactionId: statementLines.transactionId, batchId: statementLines.batchId })
          .from(statementLines)
          .where(and(eq(statementLines.ownerId, ctx.ownerId), eq(statementLines.state, "applied"), inArray(statementLines.transactionId, txIds), ne(statementLines.batchId, id)))
      : [],
    txIds.length
      ? db.select().from(transactionLinks).where(and(eq(transactionLinks.ownerId, ctx.ownerId), or(inArray(transactionLinks.fromId, txIds), inArray(transactionLinks.toId, txIds))))
      : [],
    txIds.length ? db.select().from(recurringOccurrences).where(and(eq(recurringOccurrences.ownerId, ctx.ownerId), inArray(recurringOccurrences.transactionId, txIds))) : [],
  ]);
  // settlements paid through bills this import created, by other imports' lines
  const createdBills = effects.filter((e) => e.effect === "bill_created").map((e) => e.transactionId);
  const linkedLater = createdBills.length
    ? await db
        .select({ billId: transactionSettlements.viaCardBillId, id: transactionSettlements.id })
        .from(transactionSettlements)
        .where(and(eq(transactionSettlements.ownerId, ctx.ownerId), inArray(transactionSettlements.viaCardBillId, createdBills)))
    : [];
  const ownLinked = new Set(effects.filter((e) => e.effect === "attached" || e.effect === "linked_to_bill").map((e) => e.settlementId));
  const items: RollbackItem[] = effects.map((e) => {
    const t = txs.find((x) => x.id === e.transactionId);
    const conflicts: RollbackItem["conflicts"] = [];
    const deleting = e.effect === "created" || e.effect === "bill_created" || e.effect === "occurrence";
    if (!t) conflicts.push("missing");
    else {
      if (t.revision !== e.revisionAfter && e.effect !== "bill_created") conflicts.push("edited");
      if (deleting && t.receiptId) conflicts.push("receipt");
      if (deleting && links.some((l) => l.fromId === t.id || l.toId === t.id)) conflicts.push("links");
      if (deleting && e.effect !== "occurrence" && occ.some((o) => o.transactionId === t.id)) conflicts.push("links");
      if (laterLines.some((l) => l.transactionId === t.id)) conflicts.push("reconciled-later");
      if (e.effect === "bill_created" && linkedLater.some((x) => x.billId === t.id && !ownLinked.has(x.id))) conflicts.push("reconciled-later");
    }
    return { effectId: e.id, effect: e.effect, transactionId: e.transactionId, action: deleting ? "delete" : "restore", conflicts };
  });
  const months = [...new Set([...txs.map((t) => monthOf(t.date))])].sort();
  const closed = months.length
    ? await db.selectDistinct({ month: envelopeClosings.month }).from(envelopeClosings).where(and(eq(envelopeClosings.ownerId, ctx.ownerId), eq(envelopeClosings.effective, true), inArray(envelopeClosings.month, months)))
    : [];
  return { batch: b, items, months, closedMonths: closed.map((c) => c.month) };
}

/**
 * Undoes an import. Every item with a conflict needs `keep` (it stays as it
 * is now, detached from the import); nothing later is erased silently. The
 * lines stay as history (`rolled_back`), coverage is withdrawn.
 */
export async function rollbackImport(db: FinDb, ctx: Ctx, id: string, expectedRevision: number, keep: readonly string[]) {
  const rctx: Ctx = { ...ctx, origin: "import", sessionId: id, reason: "rollback" };
  return inTransaction(db, async (tx) => {
    await lockImports(tx, rctx);
    const b = await batchOf(tx, rctx, id, true);
    if (b.revision !== expectedRevision) throw new ServiceError("stale", "import");
    const preview = await rollbackPreview(tx, rctx, id);
    const keepSet = new Set(keep);
    const unresolved = preview.items.filter((i) => i.conflicts.length && !keepSet.has(i.effectId));
    if (unresolved.length) throw new ServiceError("conflict", "rollback-conflicts");
    const effects = await tx.select().from(importEffects).where(and(eq(importEffects.ownerId, rctx.ownerId), eq(importEffects.batchId, id), eq(importEffects.rolledBack, false)));
    // lines first: the transactions they reconcile are no longer reconciled by this import
    const undone = await tx
      .update(statementLines)
      .set({ state: "rolled_back" })
      .where(and(eq(statementLines.ownerId, rctx.ownerId), eq(statementLines.batchId, id), eq(statementLines.state, "applied")))
      .returning({ sourceKey: statementLines.sourceKey, fingerprint: statementLines.fingerprint, occurrence: statementLines.occurrence });
    // a « later » line this import had processed becomes pending again (its replacement is undone)
    for (const l of undone) {
      // only the latest one (a line deferred twice was superseded twice)
      const [prev] = await tx
        .select({ id: statementLines.id })
        .from(statementLines)
        .where(
          and(
            eq(statementLines.ownerId, rctx.ownerId),
            eq(statementLines.sourceKey, l.sourceKey),
            eq(statementLines.fingerprint, l.fingerprint),
            eq(statementLines.occurrence, l.occurrence),
            eq(statementLines.state, "superseded"),
            // a line this same import deferred and later resolved stays history: the whole import is undone
            ne(statementLines.batchId, id),
          ),
        )
        .orderBy(desc(statementLines.createdAt))
        .limit(1);
      if (prev) await tx.update(statementLines).set({ state: "applied" }).where(eq(statementLines.id, prev.id));
    }
    const order = ["linked_to_bill", "attached", "bill_matched", "matched", "occurrence", "created", "bill_created"];
    const sorted = [...effects].sort((a, c) => order.indexOf(a.effect) - order.indexOf(c.effect));
    const kept: string[] = [];
    for (const e of sorted) {
      if (keepSet.has(e.id)) {
        kept.push(e.id);
        continue;
      }
      const before = e.before as Record<string, unknown> | null;
      switch (e.effect) {
        case "linked_to_bill":
        case "attached":
        case "matched": {
          if (!e.settlementId || !before) break;
          const b0 = before as ReturnType<typeof settlementBefore>;
          await tx
            .update(transactionSettlements)
            .set({ date: b0.date, status: b0.status, accountId: b0.accountId, viaCardBillId: b0.viaCardBillId, viaCardBillKind: b0.viaCardBillId ? "card_settlement" : null })
            .where(and(eq(transactionSettlements.ownerId, rctx.ownerId), eq(transactionSettlements.id, e.settlementId)));
          break;
        }
        case "bill_matched": {
          const b0 = before as { amount: number; settlement: ReturnType<typeof settlementBefore>; linked: (ReturnType<typeof settlementBefore> & { id: string })[] };
          await tx.update(transactions).set({ amount: b0.amount }).where(and(eq(transactions.ownerId, rctx.ownerId), eq(transactions.id, e.transactionId)));
          await tx
            .update(transactionSettlements)
            .set({ amount: b0.settlement.amount, status: b0.settlement.status, date: b0.settlement.date })
            .where(and(eq(transactionSettlements.ownerId, rctx.ownerId), eq(transactionSettlements.id, e.settlementId!)));
          for (const x of b0.linked) {
            await tx.update(transactionSettlements).set({ status: x.status, date: x.date }).where(and(eq(transactionSettlements.ownerId, rctx.ownerId), eq(transactionSettlements.id, x.id)));
          }
          break;
        }
        case "occurrence":
        case "created":
        case "bill_created": {
          const before0 = await getTransaction(tx, rctx, e.transactionId).catch(() => null);
          if (!before0) break;
          // rolled-back lines keep their history in the effects; their link to a deleted transaction is cleared
          await tx
            .update(statementLines)
            .set({ transactionId: null, settlementId: null })
            .where(and(eq(statementLines.ownerId, rctx.ownerId), eq(statementLines.transactionId, e.transactionId), eq(statementLines.state, "rolled_back")));
          // the recurring decision this import confirmed goes back to « to confirm » (FK cascade)
          await tx.delete(transactions).where(and(eq(transactions.ownerId, rctx.ownerId), eq(transactions.id, e.transactionId)));
          await audit(tx, rctx, { entity: "transaction", entityId: e.transactionId, action: "delete", before: before0, months: [monthOf(before0.transaction.date)] });
          break;
        }
      }
    }
    await tx
      .update(importEffects)
      .set({ rolledBack: true })
      .where(and(eq(importEffects.ownerId, rctx.ownerId), eq(importEffects.batchId, id)));
    await tx.update(coveragePeriods).set({ active: false }).where(and(eq(coveragePeriods.ownerId, rctx.ownerId), eq(coveragePeriods.batchId, id)));
    const [done] = await tx.update(importBatches).set({ status: "rolled_back", rolledBackAt: new Date() }).where(eq(importBatches.id, id)).returning();
    await audit(tx, rctx, { entity: "import", entityId: id, action: "rollback", after: { kept, undone: effects.length - kept.length }, months: preview.months });
    return { batch: done!, kept: kept.length, undone: effects.length - kept.length };
  });
}

// ── deferred lines, one by one (Phase 11: side-by-side reconciliation, resolved without re-importing) ──

async function pendingLine(db: Executor, ctx: Ctx, lineId: string, lock = false) {
  const q = db.select().from(statementLines).where(and(eq(statementLines.ownerId, ctx.ownerId), eq(statementLines.id, lineId)));
  const [l] = lock ? await q.for("update") : await q;
  if (!l) throw new ServiceError("not-found", "line");
  if (l.state !== "applied" || l.outcome !== "later") throw new ServiceError("forbidden-state", "not-pending");
  return l;
}

/**
 * A statement line left « later », side by side with what it may be: the
 * line as read (and its raw source cells), the plan of that one line of its
 * statement — the same rules and candidates as an import, each candidate
 * with its criteria (amount, days apart, merchant evidence) and its
 * transaction — and the token that guards the resolution against changes.
 */
export async function pendingLineView(db: Executor, ctx: Ctx, lineId: string, today: IsoDate) {
  const l = await pendingLine(db, ctx, lineId);
  const b = await batchOf(db, ctx, l.batchId);
  const { source, plan, token } = await planOf(db, ctx, b, today, l.rowIndex);
  const p = plan.lines.find((x) => x.line.row === l.rowIndex);
  if (!p) throw new ServiceError("not-found", "line-in-statement");
  const views = await Promise.all(p.candidates.map((c) => getTransaction(db, ctx, c.transactionId).catch(() => null)));
  const merchantIds = [...new Set(views.flatMap((v) => (v?.transaction.merchantId ? [v.transaction.merchantId] : [])))];
  const ms = merchantIds.length ? await db.select({ id: merchants.id, name: merchants.name }).from(merchants).where(and(eq(merchants.ownerId, ctx.ownerId), inArray(merchants.id, merchantIds))) : [];
  // what the line may become (REAL-036): every nature the entry rules support for its direction and source, with the
  // owner's loans, the other accounts a transfer may go to or come from, and the purchases a refund may refund
  const kinds = p.kind === "installment" || p.kind === "card_bill" ? [] : creatableKinds(p.line, source.kind);
  const [loans, others] = await Promise.all([
    kinds.includes("loan")
      ? db
          .select({ id: commitments.id, name: commitments.name, accountId: commitments.accountId })
          .from(commitments)
          .where(and(eq(commitments.ownerId, ctx.ownerId), eq(commitments.type, "loan"), isNull(commitments.archivedAt), eq(commitments.closed, false)))
          .orderBy(asc(commitments.createdAt))
      : [],
    kinds.includes("transfer")
      ? db
          .select({ id: accounts.id, name: accounts.name, type: accounts.type })
          .from(accounts)
          .where(and(eq(accounts.ownerId, ctx.ownerId), isNull(accounts.archivedAt), ne(accounts.id, source.accountId)))
          .orderBy(asc(accounts.createdAt))
      : [],
  ]);
  const originals = p.originals.filter((o): o is typeof o & { transactionId: string } => !!o.transactionId);
  // an indicative interest for a repayment: the outstanding and the rate known the day before — shown as an estimate, never recorded
  const estimates = loans.length && l.amount < 0 ? new Map((await listCommitments(db, ctx, addDays(l.date, -1))).commitments.map((c) => [c.id, c.nextInterestEstimate])) : new Map<string, number | null>();
  return {
    token,

    kinds: kinds.filter((k) => k !== "refund" || originals.length > 0),
    loans: loans.map((x) => ({ ...x, interestEstimate: estimates.get(x.id) ?? null })),
    accounts: others,
    originals: originals.map((o) => ({ transactionId: o.transactionId, date: o.date, amount: o.amount })),
    batch: { id: b.id, fileName: b.fileName, periodFrom: b.periodFrom, periodTo: b.periodTo },
    source: { key: source.key, kind: source.kind },
    line: { id: l.id, row: l.rowIndex, date: l.date, chargeDate: l.chargeDate, amount: l.amount, description: l.description, details: l.details, categoryText: l.categoryText, reference: l.reference, raw: l.raw as unknown, kind: p.kind },
    status: p.status,
    reason: p.reason,
    proposal: p.proposal,
    candidates: p.candidates.map((c, i) => {
      const v = views[i];
      const set = v?.settlements.find((x) => x.id === c.settlementId) ?? null;
      return { ...c, date: v?.transaction.date ?? null, amount: v?.transaction.amount ?? null, note: v?.transaction.note ?? null, merchant: ms.find((m) => m.id === v?.transaction.merchantId)?.name ?? null, settlementDate: set?.date ?? null };
    }),
  };
}

const resolveInput = z.object({ token: z.string().regex(/^[0-9a-f]{64}$/), decision: decisionSchema }).strict();

/**
 * Resolves one pending line on its own, through the import's own path: the
 * plan of that line, `applyLine` (match, create or ignore — with the same
 * rules, rejections and effects), the card bill of a deferred card. The
 * pending line becomes history (superseded) and its resolution joins the
 * same import, so undoing that import undoes it too. Refused as `stale`
 * when anything the view read changed.
 */
export async function resolvePendingLine(db: FinDb, ctx: Ctx, lineId: string, raw: z.input<typeof resolveInput>, today: IsoDate) {
  const parsed = resolveInput.safeParse(raw);
  if (!parsed.success) throw new ServiceError("invalid", parsed.error.issues[0]?.path.join(".") || "resolve");
  const d = parsed.data.decision as Decision;
  if (d.action !== "match" && d.action !== "create" && d.action !== "ignore") throw new ServiceError("invalid", "decision");
  if (d.action === "create" && (d as { linkedToRow?: number | null }).linkedToRow) throw new ServiceError("invalid", "linkedToRow");
  const rctx: Ctx = { ...ctx, origin: "reconciliation" };
  return inTransaction(db, async (tx) => {
    await lockImports(tx, rctx);
    const l = await pendingLine(tx, rctx, lineId, true);
    const b = await batchOf(tx, rctx, l.batchId, true);
    if (b.status !== "applied") throw new ServiceError("forbidden-state", "import-not-applied");
    rctx.sessionId = b.id;
    const { source, plan, token } = await planOf(tx, rctx, b, today, l.rowIndex);
    if (token !== parsed.data.token) throw new ServiceError("stale", "plan");
    const p = plan.lines.find((x) => x.line.row === l.rowIndex)!;
    // the pending line becomes history; its resolution takes its place in the same import
    await tx.update(statementLines).set({ state: "superseded" }).where(eq(statementLines.id, l.id));
    const effects: Effect[] = [];
    const months = new Set<string>([monthOf(l.date)]);
    const outcome = await applyLine(tx, rctx, b, source, p, d, new Set(), effects, months, today, new Map());
    const [line] = await tx
      .insert(statementLines)
      .values({
        ownerId: rctx.ownerId,
        batchId: b.id,
        sourceKey: l.sourceKey,
        rowIndex: l.rowIndex,
        raw: l.raw,
        date: l.date,
        chargeDate: l.chargeDate,
        amount: l.amount,
        description: l.description,
        details: l.details,
        categoryText: l.categoryText,
        reference: l.reference,
        installmentK: l.installmentK,
        installmentN: l.installmentN,
        fingerprint: l.fingerprint,
        occurrence: l.occurrence,
        fileRank: l.fileRank,
        kind: d.action === "create" ? d.kind : l.kind,
        state: "applied",
        outcome: outcome.outcome,
        transactionId: outcome.transactionId,
        settlementId: outcome.settlementId,
        decidedAt: new Date(),
      })
      .returning({ id: statementLines.id });
    if ("reject" in d && d.reject?.length) {
      await tx
        .insert(importRejections)
        .values(d.reject.map((t) => ({ ownerId: rctx.ownerId, sourceKey: l.sourceKey, lineKey: `${l.fingerprint}#${l.occurrence}`, transactionId: t })))
        .onConflictDoNothing();
    }
    // a deferred card: the purchase is paid by the card bill of its charge date
    if (source.kind === "card" && source.deferred && outcome.transactionId) {
      await linkCardBills(tx, rctx, b, source, [p], new Map([[l.rowIndex, line!.id]]), effects, months);
      // (an expected bill is raised by the line it now includes; a real bank debit stays as debited — see linkCardBills)
    }
    if (effects.length) {
      const ids = [...new Set(effects.map((e) => e.transactionId))];
      const revs = await tx.select({ id: transactions.id, revision: transactions.revision }).from(transactions).where(and(eq(transactions.ownerId, rctx.ownerId), inArray(transactions.id, ids)));
      const rev = new Map(revs.map((r) => [r.id, r.revision]));
      await tx.insert(importEffects).values(effects.map(({ row, ...e }) => ({ ...e, revisionAfter: rev.get(e.transactionId) ?? e.revisionAfter, lineId: e.lineId ?? (row !== undefined ? line!.id : null) })));
    }
    await audit(tx, rctx, { entity: "statement_line", entityId: line!.id, action: "resolve", before: { outcome: "later" }, after: { outcome: outcome.outcome, transactionId: outcome.transactionId }, months: [...months] });
    return { lineId: line!.id, outcome: outcome.outcome, transactionId: outcome.transactionId };
  });
}

/**
 * Every pending line (« later »), newest first, with its import — the entry list of the side-by-side screen. The
 * whole list (a year of statements leaves hundreds): its filters and its order are `domain/imports/pending`.
 */
/**
 * QA-FINAL-02: whether the operation can still be reconciled with a statement line (the one rule, `statementReconcilable`):
 * statements are imported for bank-like accounts — never the wallet or the meal card.
 */
export async function canReconcileWithStatement(db: Executor, ctx: Ctx, view: Awaited<ReturnType<typeof getTransaction>>): Promise<boolean> {
  const [own, lines] = await Promise.all([
    db.select({ id: accounts.id, type: accounts.type }).from(accounts).where(eq(accounts.ownerId, ctx.ownerId)),
    db.select({ id: statementLines.id }).from(statementLines).where(and(eq(statementLines.ownerId, ctx.ownerId), eq(statementLines.transactionId, view.transaction.id), eq(statementLines.state, "applied"))).limit(1),
  ]);
  const statementAccounts = new Set(own.filter((a) => a.type !== "cash" && a.type !== "cibus").map((a) => a.id));
  return statementReconcilable(
    { kind: view.transaction.kind, funding: view.transaction.funding, reconciled: lines.length > 0, settlements: view.settlements.map((s) => ({ accountId: s.accountId, viaCardBill: !!s.viaCardBillId })) },
    statementAccounts,
  );
}

export const mergeInput = z.object({ lineId: z.uuid(), into: z.uuid(), expectedRevision: z.int().min(1) }).strict();

/**
 * P-5: a card statement's line that was taken as a purchase of its own, when it is in fact the card part of a purchase
 * already recorded with its receipt (paid partly otherwise): the line — and its place in the card's debit — moves onto
 * that purchase's card part, and the purchase of its own, now redundant, is deleted. Refused unless it is plainly the
 * same payment: the same card, the card part equal to the line, at most three days apart, the redundant purchase
 * holding nothing but that line (no receipt, link, refund or other line). The import history is rewritten so that
 * undoing the import unlinks the receipt's purchase — never deletes it. Audited.
 */
export async function mergeIntoPurchase(db: FinDb, ctx: Ctx, raw: z.input<typeof mergeInput>): Promise<{ deleted: string; into: string }> {
  const input = mergeInput.parse(raw);
  return inTransaction(db, async (tx) => {
    const [line] = await tx.select().from(statementLines).where(and(eq(statementLines.ownerId, ctx.ownerId), eq(statementLines.id, input.lineId))).for("update");
    if (!line || line.state !== "applied" || !line.transactionId || !line.sourceKey.startsWith("card:") || !["matched", "created"].includes(line.outcome ?? "")) throw new ServiceError("forbidden-state", "line");
    const cardId = line.sourceKey.slice(5);
    const abs = Math.abs(line.amount);
    const own = await getTransaction(tx, ctx, line.transactionId);
    const into = await getTransaction(tx, ctx, input.into);
    if (into.transaction.revision !== input.expectedRevision) throw new ServiceError("stale", "transaction");
    const t0 = own.transaction;
    const t1 = into.transaction;
    // the redundant purchase: that line's only, nothing else hangs on it
    const otherLines = await tx.select({ id: statementLines.id }).from(statementLines).where(and(eq(statementLines.ownerId, ctx.ownerId), eq(statementLines.transactionId, t0.id), eq(statementLines.state, "applied"), ne(statementLines.id, line.id)));
    const links = await tx.select({ id: transactionLinks.fromId }).from(transactionLinks).where(and(eq(transactionLinks.ownerId, ctx.ownerId), or(eq(transactionLinks.fromId, t0.id), eq(transactionLinks.toId, t0.id))));
    if (t0.id === t1.id || t0.kind !== "expense" || t0.funding !== "personal" || t0.cardId !== cardId || t0.amount !== abs || t0.receiptId || own.settlements.length !== 1 || otherLines.length || links.length)
      throw new ServiceError("forbidden-state", "not-redundant");
    // the purchase it belongs to: same card, its card part is the line, a few days apart, that part not reconciled yet
    const cardSettlements = into.settlements.filter((s) => s.viaCardBillId || s.accountId === t1.accountId);
    const otherwise = into.settlements.filter((s) => !s.viaCardBillId && s.accountId && s.accountId !== t1.accountId).reduce((a, s) => a + s.amount, 0);
    const days = Math.abs((Date.parse(t1.date) - Date.parse(line.date)) / 86_400_000);
    const s1 = cardSettlements[0];
    const taken = s1 ? await tx.select({ id: statementLines.id }).from(statementLines).where(and(eq(statementLines.ownerId, ctx.ownerId), eq(statementLines.settlementId, s1.id), eq(statementLines.state, "applied"))) : [];
    if (t1.kind !== "expense" || t1.funding !== "personal" || t1.cardId !== cardId || t1.amount - otherwise !== abs || cardSettlements.length !== 1 || days > 3 || taken.length || s1!.viaCardBillId)
      throw new ServiceError("forbidden-state", "not-its-card-part");
    // the previous application's import key (provenance) follows the payment it identified — never lost, never two
    const [keys] = await tx.select({ k0: sql<string | null>`(SELECT legacy_import_key FROM fin.transactions WHERE id = ${t0.id})`, k1: sql<string | null>`(SELECT legacy_import_key FROM fin.transactions WHERE id = ${t1.id})` }).from(sql`(SELECT 1) AS one`);
    if (keys!.k0 && keys!.k1) throw new ServiceError("forbidden-state", "provenance");
    const s0 = own.settlements[0]!;
    const prior = settlementBefore(s1 as unknown as typeof transactionSettlements.$inferSelect);
    // the line, then the debit's link, move onto the card part; the redundant purchase goes (its settlement with it)
    await tx.update(statementLines).set({ transactionId: t1.id, settlementId: s1!.id, outcome: "matched" }).where(eq(statementLines.id, line.id));
    await tx
      .update(transactionSettlements)
      .set({ date: s0.date, status: s0.status, accountId: s0.accountId, viaCardBillId: s0.viaCardBillId, viaCardBillKind: s0.viaCardBillId ? "card_settlement" : null })
      .where(and(eq(transactionSettlements.ownerId, ctx.ownerId), eq(transactionSettlements.id, s1!.id)));
    // (a purchase paid through a card bill is never deleted under it: its settlement leaves the bill first)
    await tx.delete(transactionSettlements).where(and(eq(transactionSettlements.ownerId, ctx.ownerId), eq(transactionSettlements.id, s0.id)));
    await tx.delete(transactions).where(and(eq(transactions.ownerId, ctx.ownerId), eq(transactions.id, t0.id)));
    if (keys!.k0) await tx.update(transactions).set({ legacyImportKey: keys!.k0 }).where(and(eq(transactions.ownerId, ctx.ownerId), eq(transactions.id, t1.id)));
    // what the import did now concerns the receipt's purchase: undone, it is unlinked — never deleted
    await tx
      .update(importEffects)
      .set({ transactionId: t1.id, settlementId: s1!.id, effect: sql`CASE WHEN ${importEffects.effect} = 'created' THEN 'matched' ELSE ${importEffects.effect} END`, before: prior, revisionAfter: await revisionOf(tx, ctx, t1.id) })
      .where(and(eq(importEffects.ownerId, ctx.ownerId), eq(importEffects.transactionId, t0.id)));
    const months = [...new Set([t0.date, t1.date, s0.date].flatMap((d) => (d ? [monthOf(d)] : [])))];
    await audit(tx, ctx, { entity: "transaction", entityId: t0.id, action: "delete", before: own, after: { mergedInto: t1.id, line: line.id }, months });
    await audit(tx, ctx, { entity: "transaction", entityId: t1.id, action: "statement-line-moved", before: into, after: { line: line.id, settlementId: s1!.id, from: t0.id }, months });
    return { deleted: t0.id, into: t1.id };
  });
}

export async function pendingLineList(db: Executor, ctx: Ctx) {
  return db
    .select({ id: statementLines.id, date: statementLines.date, chargeDate: statementLines.chargeDate, amount: statementLines.amount, description: statementLines.description, sourceKey: statementLines.sourceKey, batchId: statementLines.batchId, kind: statementLines.kind })
    .from(statementLines)
    .where(and(eq(statementLines.ownerId, ctx.ownerId), eq(statementLines.state, "applied"), eq(statementLines.outcome, "later")))
    .orderBy(desc(statementLines.date), asc(statementLines.id))
    .limit(5000);
}

// ── history and coverage ──

export async function listImports(db: Executor, ctx: Ctx) {
  const rows = await db.select().from(importBatches).where(eq(importBatches.ownerId, ctx.ownerId)).orderBy(desc(importBatches.createdAt)).limit(200);
  // QA11-04: a line resolved later is counted once, by its current outcome (the superseded « later » row is history)
  const counts = await db
    .select({ batchId: statementLines.batchId, outcome: statementLines.outcome, n: sql<number>`count(*)::int` })
    .from(statementLines)
    .where(and(eq(statementLines.ownerId, ctx.ownerId), ne(statementLines.state, "superseded")))
    .groupBy(statementLines.batchId, statementLines.outcome);
  return rows.map((r) => ({
    ...r,
    headers: undefined,
    counts: Object.fromEntries(counts.filter((c) => c.batchId === r.id).map((c) => [c.outcome ?? "draft", c.n])) as Record<string, number>,
  }));
}

/**
 * An import's lines in their current state, one per source row (QA11-04): a
 * line left « later » then resolved on its own appears once, with its
 * resolution; the earlier attempt is kept as that row's history (immutable),
 * never shown as a line still to review.
 */
export async function importDetail(db: Executor, ctx: Ctx, id: string) {
  const b = await batchOf(db, ctx, id);
  const all = await db.select().from(statementLines).where(and(eq(statementLines.ownerId, ctx.ownerId), eq(statementLines.batchId, id))).orderBy(asc(statementLines.rowIndex), asc(statementLines.createdAt));
  const history = all.filter((l) => l.state === "superseded");
  const lines = all
    .filter((l) => l.state !== "superseded")
    .map((l) => ({ ...l, earlier: history.filter((h) => h.rowIndex === l.rowIndex && h.sourceKey === l.sourceKey).map((h) => ({ outcome: h.outcome, decidedAt: h.decidedAt?.toISOString() ?? null })) }));
  return { batch: { ...b, headers: undefined }, lines };
}

/** Requirement periods and verified statement periods, for coverage (D-019). */
export async function coverageInputs(db: Executor, ctx: Ctx) {
  const [reqs, ps] = await Promise.all([
    db.select().from(statementRequirements).where(eq(statementRequirements.ownerId, ctx.ownerId)).orderBy(asc(statementRequirements.from)),
    db.select().from(coveragePeriods).where(and(eq(coveragePeriods.ownerId, ctx.ownerId), eq(coveragePeriods.active, true))),
  ]);
  return {
    requirements: reqs.map((r) => ({ key: r.sourceKey, from: r.from, to: r.to, startConfirmed: r.startConfirmed })),
    periods: ps.map((p) => ({ key: p.sourceKey, from: p.from, to: p.to })),
  };
}

/**
 * Reconciliation completeness, distinct from coverage: lines of applied
 * imports still waiting for a decision (« later »), per month and source.
 * Rolled-back imports never count.
 */
export async function pendingLines(db: Executor, ctx: Ctx) {
  return db
    .select({ month: sql<string>`to_char(${statementLines.date}, 'YYYY-MM')`, sourceKey: statementLines.sourceKey, n: sql<number>`count(*)::int` })
    .from(statementLines)
    .where(and(eq(statementLines.ownerId, ctx.ownerId), eq(statementLines.state, "applied"), eq(statementLines.outcome, "later")))
    .groupBy(sql`to_char(${statementLines.date}, 'YYYY-MM')`, statementLines.sourceKey);
}

/** Applied statement lines still « later » dated within a range (reconciliation completeness of a period). */
export async function pendingLinesBetween(db: Executor, ctx: Ctx, from: IsoDate, to: IsoDate): Promise<number> {
  const [r] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(statementLines)
    .where(and(eq(statementLines.ownerId, ctx.ownerId), eq(statementLines.state, "applied"), eq(statementLines.outcome, "later"), gte(statementLines.date, from), lte(statementLines.date, to)));
  return r?.n ?? 0;
}

async function ownSource(db: Executor, ctx: Ctx, sourceKey: string) {
  const m = /^(acc|card):([0-9a-f-]{36})$/.exec(sourceKey);
  if (!m) throw new ServiceError("invalid", "source");
  const table = m[1] === "acc" ? accounts : cards;
  const [row] = await db.select({ id: table.id }).from(table).where(and(eq(table.ownerId, ctx.ownerId), eq(table.id, m[2]!)));
  if (!row) throw new ServiceError("invalid-reference", "source");
}

/**
 * Statements of a source are required from `from` on: a new open period, or
 * the current one starting on another day. Ended periods never change.
 */
export async function requireStatements(db: FinDb, ctx: Ctx, sourceKey: string, from: IsoDate) {
  await inTransaction(db, async (tx) => {
    await ownSource(tx, ctx, sourceKey);
    const existing = await tx.select().from(statementRequirements).where(and(eq(statementRequirements.ownerId, ctx.ownerId), eq(statementRequirements.sourceKey, sourceKey))).for("update");
    // never overlapping an ended period: history stays as it was
    if (existing.some((r) => r.to !== null && r.to >= from)) throw new ServiceError("invalid", "overlap");
    const open = existing.find((r) => r.to === null);
    if (open) {
      // the current requirement starts on another day (an explicit, audited choice)
      await tx.update(statementRequirements).set({ from, startConfirmed: true }).where(eq(statementRequirements.id, open.id));
      await audit(tx, ctx, { entity: "statement_requirement", entityId: open.id, action: "update", before: { from: open.from, startConfirmed: open.startConfirmed }, after: { from, startConfirmed: true } });
      return;
    }
    const [row] = await tx.insert(statementRequirements).values({ ownerId: ctx.ownerId, sourceKey, from }).returning();
    await audit(tx, ctx, { entity: "statement_requirement", entityId: row!.id, action: "create", after: { sourceKey, from } });
  });
}

/**
 * An earlier, closed requirement period declared explicitly (statements were
 * required from `from` to `to`, before the source's first known period).
 * Never overlapping an existing period; history otherwise unchanged.
 */
export async function declarePastRequirement(db: FinDb, ctx: Ctx, sourceKey: string, from: IsoDate, to: IsoDate) {
  if (from > to) throw new ServiceError("invalid", "range");
  await inTransaction(db, async (tx) => {
    await ownSource(tx, ctx, sourceKey);
    const existing = await tx.select().from(statementRequirements).where(and(eq(statementRequirements.ownerId, ctx.ownerId), eq(statementRequirements.sourceKey, sourceKey))).for("update");
    if (existing.some((r) => r.from <= to && (r.to === null || r.to >= from))) throw new ServiceError("invalid", "overlap");
    const [row] = await tx.insert(statementRequirements).values({ ownerId: ctx.ownerId, sourceKey, from, to, startConfirmed: true }).returning();
    await audit(tx, ctx, { entity: "statement_requirement", entityId: row!.id, action: "create", after: { sourceKey, from, to } });
  });
}

/**
 * The user confirms that statements were not required before the first
 * requirement's start (the day the source was added): earlier days become
 * « not applicable » instead of « undetermined » (D-021).
 */
export async function confirmRequirementStart(db: FinDb, ctx: Ctx, sourceKey: string) {
  await inTransaction(db, async (tx) => {
    await ownSource(tx, ctx, sourceKey);
    const [first] = await tx.select().from(statementRequirements).where(and(eq(statementRequirements.ownerId, ctx.ownerId), eq(statementRequirements.sourceKey, sourceKey))).orderBy(asc(statementRequirements.from)).limit(1).for("update");
    if (!first) throw new ServiceError("not-found", "requirement");
    await tx.update(statementRequirements).set({ startConfirmed: true }).where(eq(statementRequirements.id, first.id));
    await audit(tx, ctx, { entity: "statement_requirement", entityId: first.id, action: "confirm-start", before: { startConfirmed: first.startConfirmed }, after: { startConfirmed: true } });
  });
}

/** Statements of a source are no longer required after `to` (the open period ends; earlier ones unchanged). */
export async function endRequirement(db: FinDb, ctx: Ctx, sourceKey: string, to: IsoDate) {
  await inTransaction(db, async (tx) => {
    await ownSource(tx, ctx, sourceKey);
    const [open] = await tx.select().from(statementRequirements).where(and(eq(statementRequirements.ownerId, ctx.ownerId), eq(statementRequirements.sourceKey, sourceKey), isNull(statementRequirements.to))).for("update");
    if (!open) throw new ServiceError("not-found", "requirement");
    if (to < open.from) throw new ServiceError("invalid", "before-start");
    await tx.update(statementRequirements).set({ to }).where(eq(statementRequirements.id, open.id));
    await audit(tx, ctx, { entity: "statement_requirement", entityId: open.id, action: "end", before: { to: null }, after: { to } });
  });
}

// ── rules and rejections (spec §21) ──

export async function listRules(db: Executor, ctx: Ctx) {
  return db.select().from(importRules).where(eq(importRules.ownerId, ctx.ownerId)).orderBy(asc(importRules.pattern));
}

export async function setRuleEnabled(db: FinDb, ctx: Ctx, id: string, enabled: boolean) {
  await inTransaction(db, async (tx) => {
    const [r] = await tx.update(importRules).set({ enabled }).where(and(eq(importRules.ownerId, ctx.ownerId), eq(importRules.id, id))).returning();
    if (!r) throw new ServiceError("not-found", "rule");
    await audit(tx, ctx, { entity: "import_rule", entityId: id, action: enabled ? "enable" : "disable" });
  });
}

export async function deleteRule(db: FinDb, ctx: Ctx, id: string) {
  await inTransaction(db, async (tx) => {
    const [r] = await tx.delete(importRules).where(and(eq(importRules.ownerId, ctx.ownerId), eq(importRules.id, id))).returning();
    if (!r) throw new ServiceError("not-found", "rule");
    await audit(tx, ctx, { entity: "import_rule", entityId: id, action: "delete", before: r });
  });
}

/** Rejected reconciliation suggestions are proposed again (Settings › Automatisation). */
export async function resetRejections(db: FinDb, ctx: Ctx) {
  await inTransaction(db, async (tx) => {
    const gone = await tx.delete(importRejections).where(eq(importRejections.ownerId, ctx.ownerId)).returning();
    await audit(tx, ctx, { entity: "import_rejection", entityId: ctx.ownerId, action: "reset", after: { count: gone.length } });
  });
}

export type { SourceKind };
