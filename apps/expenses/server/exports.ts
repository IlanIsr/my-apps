/**
 * Exports (spec §38, DECISIONS D-024): the full JSON export (every table of
 * the owner, versioned format, no secret) and the register as CSV / XLSX
 * (one row per category allocation, both dates, exact amounts, formula-safe
 * text). Read-only; always an explicit user action (the route requires
 * `confirm=1`), amounts unmasked by nature.
 */
import "server-only";

import { and, between, eq, getTableName, inArray, is } from "drizzle-orm";
import { PgTable } from "drizzle-orm/pg-core";
import writeXlsxFile from "write-excel-file/node";

import * as fin from "@/db/fin";
import { accounts, cards, categories, merchants, paymentMethods, statementLines, stores, transactionSettlements, transactions } from "@/db/fin";
import { type IsoDate, compareDates, daysBetween, isIsoDate } from "@/domain/dates";
import { EXPORT_COLUMNS, auditExportValue } from "@/domain/export-schema";
import { safeText, shekels, toCsv } from "@/domain/exports";
import { isOperationReconciled } from "@/domain/register";
import type { Locale } from "@/domain/format";
import { v1Dictionary } from "@/i18n/v1";

import { type Ctx, type Executor, ServiceError } from "./core";
import { listTransactionViews } from "./transactions";

export const EXPORT_FORMAT = "expenses-export/1";

/**
 * Every owner-scoped table of the fin schema, as JSON-ready rows — only the
 * columns of the explicit allowlist (`EXPORT_COLUMNS`, QA11-10); the audit
 * trail without its technical keys (secrets, the merge-preview fingerprint).
 */
export async function exportJson(db: Executor, ctx: Ctx, now: Date = new Date()) {
  const tables: Record<string, unknown[]> = {};
  for (const t of Object.values(fin)) {
    if (!is(t, PgTable)) continue;
    const name = getTableName(t);
    const allowed = EXPORT_COLUMNS[name];
    const cols = t as unknown as Record<string, unknown> & { ownerId?: unknown };
    if (!allowed || !cols.ownerId) continue;
    const rows = await db.select().from(t).where(eq(cols.ownerId as never, ctx.ownerId));
    tables[name] = rows.map((r) => {
      const row = r as Record<string, unknown>;
      const out: Record<string, unknown> = {};
      for (const k of allowed) {
        const v = row[k];
        if (v instanceof Uint8Array) continue;
        out[k] = v instanceof Date ? v.toISOString() : name === "audit_log" && (k === "before" || k === "after") ? auditExportValue(v) : v;
      }
      return out;
    });
  }
  return {
    format: EXPORT_FORMAT,
    exportedAt: now.toISOString(),
    currency: "ILS",
    money: "integer agorot (1 ILS = 100 agorot) in every amount column",
    dates: "business dates YYYY-MM-DD (Asia/Jerusalem); timestamps ISO 8601 UTC",
    tables,
  };
}

export interface RegisterFilter {
  from: IsoDate;
  to: IsoDate;
  perspective: "purchase" | "settlement";
}

export function parseRegisterFilter(p: { from?: string | null; to?: string | null; perspective?: string | null }): RegisterFilter {
  if (!p.from || !p.to || !isIsoDate(p.from) || !isIsoDate(p.to) || compareDates(p.from, p.to) > 0 || daysBetween(p.from, p.to) > 3700) throw new ServiceError("invalid", "period");
  return { from: p.from, to: p.to, perspective: p.perspective === "settlement" ? "settlement" : "purchase" };
}

/** The register rows of a period: one per category allocation (a transaction without allocation: one row). */
export async function registerRows(db: Executor, ctx: Ctx, f: RegisterFilter, locale: Locale) {
  const idsQuery =
    f.perspective === "purchase"
      ? db.select({ id: transactions.id }).from(transactions).where(and(eq(transactions.ownerId, ctx.ownerId), between(transactions.date, f.from, f.to)))
      : db.selectDistinct({ id: transactionSettlements.transactionId }).from(transactionSettlements).where(and(eq(transactionSettlements.ownerId, ctx.ownerId), between(transactionSettlements.date, f.from, f.to)));
  const ids = (await idsQuery).map((r) => r.id);
  const views = await listTransactionViews(db, ctx, ids);
  const [cats, ms, ss, as, cs, pms, lines] = await Promise.all([
    db.select().from(categories).where(eq(categories.ownerId, ctx.ownerId)),
    db.select({ id: merchants.id, name: merchants.name }).from(merchants).where(eq(merchants.ownerId, ctx.ownerId)),
    db.select({ id: stores.id, name: stores.name }).from(stores).where(eq(stores.ownerId, ctx.ownerId)),
    db.select({ id: accounts.id, name: accounts.name }).from(accounts).where(eq(accounts.ownerId, ctx.ownerId)),
    db.select({ id: cards.id, name: cards.name, last4: cards.last4 }).from(cards).where(eq(cards.ownerId, ctx.ownerId)),
    db.select({ id: paymentMethods.id, name: paymentMethods.name }).from(paymentMethods).where(eq(paymentMethods.ownerId, ctx.ownerId)),
    ids.length ? db.select({ transactionId: statementLines.transactionId, settlementId: statementLines.settlementId }).from(statementLines).where(and(eq(statementLines.ownerId, ctx.ownerId), eq(statementLines.state, "applied"), inArray(statementLines.transactionId, ids))) : Promise.resolve([]),
  ]);
  const names = v1Dictionary(locale).categories.names as Record<string, string>;
  const catName = (id: string | null) => {
    const c = id ? cats.find((x) => x.id === id) : undefined;
    if (!c) return "";
    const own = c.name ?? (c.defaultKey ? (names[c.defaultKey] ?? c.defaultKey) : "");
    const parent = c.parentId ? cats.find((x) => x.id === c.parentId) : undefined;
    return parent ? `${parent.name ?? (parent.defaultKey ? (names[parent.defaultKey] ?? parent.defaultKey) : "")} › ${own}` : own;
  };
  const by = <T extends { id: string }>(list: T[], id: string | null) => (id ? list.find((x) => x.id === id) : undefined);
  const matchedTx = new Set(lines.map((l) => l.transactionId));
  const matchedSettlements = new Set(lines.flatMap((l) => (l.settlementId ? [l.settlementId] : [])));
  const rows = views
    .sort((a, b) => a.transaction.date.localeCompare(b.transaction.date) || a.transaction.id.localeCompare(b.transaction.id))
    .flatMap((v) => {
      const t = v.transaction;
      const card = by(cs, t.cardId);
      const payment = card ? `${card.name}${card.last4 ? ` ·${card.last4}` : ""}` : (by(pms, t.paymentMethodId)?.name ?? (t.accountId ? (by(as, t.accountId)?.name ?? "") : t.method));
      const settled = v.settlements.map((s) => s.date ?? "?").join(" ");
      const base = {
        id: t.id,
        date: t.date,
        settlements: settled,
        kind: t.kind,
        status: t.status,
        funding: t.funding,
        total: t.amount,
        merchant: by(ms, t.merchantId)?.name ?? "",
        store: by(ss, t.storeId)?.name ?? "",
        payment,
        counterparty: t.counterparty ?? "",
        note: t.note ?? "",
        // QA11-04: the register's rule (every debit reconciled)
        reconciled: isOperationReconciled(v.settlements.filter((s) => s.status === "confirmed" || s.status === "expected").map((s) => ({ id: s.id, viaCardBillId: s.viaCardBillId ?? null })), { settlements: matchedSettlements, transaction: matchedTx.has(t.id) }) ? "yes" : "no",
      };
      return v.allocations.length ? v.allocations.map((a) => ({ ...base, category: catName(a.categoryId), amount: a.amount, line: a.label ?? "" })) : [{ ...base, category: "", amount: t.amount, line: "" }];
    });
  return rows;
}

const HEADER = ["transaction_id", "purchase_date", "settlement_dates", "kind", "status", "funding", "category", "line", "amount_ils", "amount_agorot", "transaction_total_ils", "merchant", "store", "payment", "counterparty", "note", "reconciled"];

type Row = Awaited<ReturnType<typeof registerRows>>[number];

const cells = (r: Row) => [r.id, r.date, r.settlements, r.kind, r.status, r.funding, safeText(r.category), safeText(r.line), shekels(r.amount), r.amount, shekels(r.total), safeText(r.merchant), safeText(r.store), safeText(r.payment), safeText(r.counterparty), safeText(r.note), r.reconciled];

export function registerCsv(rows: readonly Row[]): string {
  return toCsv(HEADER, rows.map(cells));
}

export async function registerXlsx(rows: readonly Row[]): Promise<Uint8Array> {
  const data = [
    HEADER.map((h) => ({ value: h, fontWeight: "bold" as const })),
    ...rows.map((r) =>
      cells(r).map((v, i) =>
        // amounts as numbers (2 decimals shown), agorot as integers; everything else as text
        i === 8 || i === 10 ? { value: Number(v), type: Number, format: "0.00" } : i === 9 ? { value: Number(v), type: Number, format: "0" } : { value: String(v), type: String },
      ),
    ),
  ];
  const buf = await writeXlsxFile(data as never).toBuffer();
  return new Uint8Array(buf);
}
