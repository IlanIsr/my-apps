"use server";

/**
 * Transactions server actions (register, quick add, detail, bulk edits,
 * favourites, saved views). Thin wrappers: the owner comes from the session,
 * the services validate and audit.
 */

import { and, desc, eq, gte, inArray, isNull } from "drizzle-orm";
import type { z } from "zod";

import { accounts, cardConfigVersions, cards, categories, commitments, envelopes, importBatches, merchants, paymentMethods, receiptItems, receipts, recurringOccurrences, recurringRules, statementLines, stores, transactionAllocations, transactions } from "@/db/fin";
import { versionAt } from "@/domain/config-history";
import { addDays, monthOf } from "@/domain/dates";
import { type EntryDraft, type FavoriteField, type FavoriteTemplate, favoriteFromDraft } from "@/domain/entry";
import { v1Dictionary } from "@/i18n/v1";
import { type ActionResult, runAction } from "@/lib/v1/action";
import { ServiceError } from "@/server/core";
import { getPreferences } from "@/server/preferences";
import * as bulk from "@/server/bulk";
import { categoryUsage } from "@/server/categories";
import { createEntry, storedOf, transactionHistory, updateEntry } from "@/server/entry";
import { loadEnvelopes, RETURN_METHODS } from "@/server/envelopes";
import { canReconcileWithStatement } from "@/server/imports";
import { createEntryWithRule } from "@/server/recurring";
import * as favs from "@/server/favorites";
import { type receiptCategoriesInput, recategorizeReceiptLines } from "@/server/receipts";
import { queryRegister, type RegisterQuery, type RegisterResult } from "@/server/register";
import { deleteTransaction, getTransaction } from "@/server/transactions";
import * as views from "@/server/views";

import { categoryLabel } from "../settings/_components/labels";

const labelFor = async (db: Parameters<typeof getPreferences>[0], ctx: Parameters<typeof getPreferences>[1]) => {
  const names = v1Dictionary((await getPreferences(db, ctx)).locale).categories.names;
  return (c: { name: string | null; defaultKey: string | null }) => categoryLabel(c, names);
};

// ── quick add ────────────────────────────────────────────────────────────────

export interface EntryOptions {
  today: string;
  defaults: { kind: string; payment: string; categoryId: string | null; accountId: string | null };
  categories: { id: string; kind: "expense" | "income"; parentId: string | null; label: string; icon: string; fixedVariable: "fixed" | "variable" | null; recurring: boolean }[];
  recentCategoryIds: string[];
  merchants: { id: string; name: string; defaultCategoryId: string | null; stores: { id: string; name: string }[] }[];
  cards: { id: string; label: string; accountId: string; debitType: "immediate" | "deferred"; debitDay: number | null }[];
  methods: { id: string; name: string; accountId: string }[];
  accounts: { id: string; name: string; type: string }[];
  commitments: { id: string; type: "loan" | "debt" | "receivable" | "installment"; name: string; counterparty: string | null }[];
  favorites: { id: string; name: string; template: FavoriteTemplate }[];
  purchases: { id: string; date: string; amount: number; label: string }[];
  envelopes: { id: string; name: string; categoryIds: string[] }[];
}

/** Everything the quick-add form needs, loaded when it opens. */
export async function entryOptionsAction(): Promise<ActionResult<EntryOptions>> {
  return runAction(
    async ({ db, ctx, today }) => {
      const label = await labelFor(db, ctx);
      const prefs = await getPreferences(db, ctx);
      const [cats, ms, ss, cs, vs, pms, as, cms, fs, recent, usage] = await Promise.all([
        db.select().from(categories).where(and(eq(categories.ownerId, ctx.ownerId), isNull(categories.archivedAt))),
        db.select().from(merchants).where(and(eq(merchants.ownerId, ctx.ownerId), isNull(merchants.archivedAt))),
        db.select().from(stores).where(and(eq(stores.ownerId, ctx.ownerId), isNull(stores.archivedAt))),
        db.select().from(cards).where(and(eq(cards.ownerId, ctx.ownerId), isNull(cards.archivedAt))),
        db.select().from(cardConfigVersions).where(eq(cardConfigVersions.ownerId, ctx.ownerId)),
        db.select().from(paymentMethods).where(and(eq(paymentMethods.ownerId, ctx.ownerId), isNull(paymentMethods.archivedAt))),
        db.select().from(accounts).where(and(eq(accounts.ownerId, ctx.ownerId), isNull(accounts.archivedAt))),
        db.select().from(commitments).where(and(eq(commitments.ownerId, ctx.ownerId), isNull(commitments.archivedAt), eq(commitments.closed, false))),
        favs.listFavorites(db, ctx),
        db
          .select({ id: transactions.id, date: transactions.date, amount: transactions.amount, merchantId: transactions.merchantId })
          .from(transactions)
          .where(and(eq(transactions.ownerId, ctx.ownerId), eq(transactions.kind, "expense"), eq(transactions.funding, "personal"), gte(transactions.date, addDays(today, -180))))
          .orderBy(desc(transactions.date))
          .limit(40),
        categoryUsage(db, ctx),
      ]);
      const byId = new Map(cats.map((c) => [c.id, c]));
      const full = (id: string | null) => {
        const c = id ? byId.get(id) : undefined;
        if (!c) return "";
        const p = c.parentId ? byId.get(c.parentId) : undefined;
        return p ? `${label(p)} › ${label(c)}` : label(c);
      };
      const firstCat = recent.length
        ? await db
            .select({ t: transactionAllocations.transactionId, c: transactionAllocations.categoryId })
            .from(transactionAllocations)
            .where(and(eq(transactionAllocations.ownerId, ctx.ownerId), inArray(transactionAllocations.transactionId, recent.map((r) => r.id))))
        : [];
      const mName = new Map(ms.map((m) => [m.id, m.name]));
      const month = monthOf(today);
      const ordered = [...cats].sort((a, b) => (a.parentId === b.parentId ? a.position - b.position : full(a.id).localeCompare(full(b.id))));
      return {
        today,
        defaults: prefs.transactionDefaults,
        categories: ordered.map((c) => ({
          id: c.id,
          kind: c.kind,
          parentId: c.parentId,
          label: full(c.id),
          icon: c.icon ?? byId.get(c.parentId ?? "")?.icon ?? "circle",
          fixedVariable: c.fixedVariable ?? byId.get(c.parentId ?? "")?.fixedVariable ?? null,
          recurring: c.recurringDefault ?? false,
        })),
        recentCategoryIds: Object.entries(usage)
          .filter(([id]) => byId.get(id)?.kind === "expense")
          .sort(([, a], [, b]) => b.transactions - a.transactions)
          .slice(0, 6)
          .map(([id]) => id),
        merchants: ms
          .sort((a, b) => a.name.localeCompare(b.name))
          .map((m) => ({ id: m.id, name: m.name, defaultCategoryId: m.defaultCategoryId, stores: ss.filter((s) => s.merchantId === m.id).map((s) => ({ id: s.id, name: s.name })) })),
        cards: cs.flatMap((c) => {
          const v = versionAt(vs.filter((x) => x.cardId === c.id), month);
          return v ? [{ id: c.id, label: c.last4 ? `${c.name} ••${c.last4}` : c.name, accountId: c.accountId, debitType: v.debitType, debitDay: v.debitDay }] : [];
        }),
        methods: pms.map((m) => ({ id: m.id, name: m.name, accountId: m.accountId })),
        accounts: as.sort((a, b) => a.position - b.position).map((a) => ({ id: a.id, name: a.name, type: a.type })),
        commitments: cms.map((c) => ({ id: c.id, type: c.type, name: c.name, counterparty: c.counterparty })),
        favorites: fs.map((f) => ({ id: f.id, name: f.name, template: f.template })),
        envelopes: (await loadEnvelopes(db, ctx)).filter((e) => !e.envelope.archivedAt).map((e) => ({ id: e.envelope.id, name: e.envelope.name, categoryIds: e.categoryIds })),
        purchases: recent.map((r) => ({
          id: r.id,
          date: r.date,
          amount: r.amount,
          label: [r.merchantId ? mName.get(r.merchantId) : null, full(firstCat.find((x) => x.t === r.id)?.c ?? null)].filter(Boolean).join(" · "),
        })),
      };
    },
    { readOnly: true },
  );
}

export async function createEntryAction(
  draft: EntryDraft,
  merchantName: string | null,
  favorite: { name: string; keep: FavoriteField[] } | null,
  recurrence: "w1" | "m1" | "m2" | "m3" | "y1" | null = null,
) {
  return runAction(async ({ db, ctx, today }) => {
    const t = v1Dictionary((await getPreferences(db, ctx)).locale);
    const fallback = `${t.quickAdd.kinds.installment.label} · ${draft.date}`;
    // UI-026: the favourite's name is checked first — a taken or empty name refuses before anything is created
    if (favorite) await favs.assertFavoriteName(db, ctx, favorite.name);
    const r = recurrence
      ? await createEntryWithRule(db, ctx, { draft, merchantName }, today, recurrence, merchantName ?? t.quickAdd.kinds[draft.kind].label)
      : await createEntry(db, ctx, { draft, merchantName }, today, fallback);
    // the operation is created: a favourite that still fails is reported, never turned into an error that invites a duplicate retry
    let favoriteSaved: string | null = null;
    let favoriteError: string | null = null;
    if (favorite) {
      const merchantId = r.transaction.transaction.merchantId;
      try {
        favoriteSaved = (await favs.createFavorite(db, ctx, favorite.name, favoriteFromDraft({ ...draft, merchantId }, favorite.keep))).name;
      } catch (e) {
        favoriteError = e instanceof ServiceError ? e.code : "unknown";
      }
    }
    return { id: r.transaction.transaction.id, favoriteSaved, favoriteError };
  });
}

export async function updateEntryAction(id: string, revision: number, draft: EntryDraft, merchantName: string | null) {
  return runAction(async ({ db, ctx, today }) => ({ id: (await updateEntry(db, ctx, id, revision, { draft, merchantName }, today)).transaction.id }));
}

// ── register and detail ──────────────────────────────────────────────────────

export async function registerAction(query: RegisterQuery): Promise<ActionResult<RegisterResult>> {
  return runAction(async ({ db, ctx }) => queryRegister(db, ctx, query, await labelFor(db, ctx)), { readOnly: true });
}

export async function transactionDetailAction(id: string) {
  return runAction(
    async ({ db, ctx }) => {
      const v = await getTransaction(db, ctx, id);
      const others = v.links.map((l) => (l.fromId === id ? l.toId : l.fromId));
      const linked = others.length
        ? await db
            .select({ id: transactions.id, kind: transactions.kind, date: transactions.date, amount: transactions.amount, status: transactions.status })
            .from(transactions)
            .where(and(eq(transactions.ownerId, ctx.ownerId), inArray(transactions.id, others)))
        : [];
      const [c] = v.transaction.commitmentId
        ? await db.select({ name: commitments.name, type: commitments.type }).from(commitments).where(and(eq(commitments.ownerId, ctx.ownerId), eq(commitments.id, v.transaction.commitmentId)))
        : [];
      const [occ] = await db
        .select({ ruleId: recurringOccurrences.ruleId, name: recurringRules.name })
        .from(recurringOccurrences)
        .innerJoin(recurringRules, and(eq(recurringRules.ownerId, recurringOccurrences.ownerId), eq(recurringRules.id, recurringOccurrences.ruleId)))
        .where(and(eq(recurringOccurrences.ownerId, ctx.ownerId), eq(recurringOccurrences.transactionId, id)));
      // the statement line(s) this transaction is reconciled with (source kept on the transaction, FW-08)
      const statements = await db
        .select({ batchId: statementLines.batchId, row: statementLines.rowIndex, fileName: importBatches.fileName, date: statementLines.date })
        .from(statementLines)
        .innerJoin(importBatches, and(eq(importBatches.ownerId, statementLines.ownerId), eq(importBatches.id, statementLines.batchId)))
        .where(and(eq(statementLines.ownerId, ctx.ownerId), eq(statementLines.transactionId, id), eq(statementLines.state, "applied")));
      // L1 (SY1Utrof): a final receipt's lines, whose categories can change from here (amounts and payment stay the receipt's)
      const [rcpt] = v.transaction.receiptId
        ? await db.select({ id: receipts.id, revision: receipts.revision, status: receipts.status }).from(receipts).where(and(eq(receipts.ownerId, ctx.ownerId), eq(receipts.id, v.transaction.receiptId)))
        : [];
      const rcptLines = rcpt
        ? await db
            .select({ id: receiptItems.id, kind: receiptItems.kind, label: receiptItems.label, paid: receiptItems.paid, categoryId: receiptItems.categoryId, position: receiptItems.position })
            .from(receiptItems)
            .where(and(eq(receiptItems.ownerId, ctx.ownerId), eq(receiptItems.receiptId, rcpt.id)))
            .orderBy(receiptItems.position)
        : [];
      const [env] = v.transaction.envelopeId ? await db.select({ id: envelopes.id, name: envelopes.name }).from(envelopes).where(and(eq(envelopes.ownerId, ctx.ownerId), eq(envelopes.id, v.transaction.envelopeId))) : [];
      return {
        stored: storedOf(v),
        statements,
        rule: occ ?? null,
        id,
        revision: v.transaction.revision,
        createdAt: v.transaction.createdAt.toISOString(),
        settlements: v.settlements.map((s) => ({ id: s.id, date: s.date, amount: s.amount, status: s.status, accountId: s.accountId, viaCardBill: !!s.viaCardBillId })),
        links: v.links.map((l) => ({ type: l.type, outgoing: l.fromId === id, other: linked.find((x) => x.id === (l.fromId === id ? l.toId : l.fromId)) ?? null })),
        commitment: c ?? null,
        /** TX-08 / TX-09: the receipt behind it, or whether one can be entered for it (a personal expense without receipt). */
        receipt: v.transaction.receiptId
          ? {
              id: v.transaction.receiptId,
              revision: rcpt?.revision ?? null,
              final: rcpt?.status === "final",
              lines: rcptLines.filter((l) => l.kind === "item").map((l) => ({ id: l.id, label: l.label, paid: l.paid, categoryId: l.categoryId })),
            }
          : null,
        canAttachReceipt: !v.transaction.receiptId && v.transaction.kind === "expense" && v.transaction.funding === "personal",
        /** QA-FINAL-02: a personal movement a statement can show, not reconciled yet (never a purchase paid by another person). */
        canReconcile: await canReconcileWithStatement(db, ctx, v),
        /** REAL-042: the envelope the operation was filed under, and whether its cash still has to go back to the account. */
        envelope: env ? { id: env.id, name: env.name, toReturn: (RETURN_METHODS as readonly string[]).includes(v.transaction.method ?? "") && v.transaction.kind === "expense" ? (v.transaction.returnedOn ? "returned" : "pending") : null, returnedOn: v.transaction.returnedOn } : null,
        history: (await transactionHistory(db, ctx, id)).map((h) => ({ at: h.at.toISOString(), action: h.action, origin: h.origin, reason: h.reason })),
      };
    },
    { readOnly: true },
  );
}

/** L1 (SY1Utrof): changes only the categories of a receipt's lines, and its transaction's split accordingly. */
export async function recategorizeReceiptAction(receiptId: string, revision: number, lines: z.input<typeof receiptCategoriesInput>["lines"]) {
  return runAction(({ db, ctx }) => recategorizeReceiptLines(db, ctx, receiptId, revision, { lines }));
}

export async function deleteTransactionAction(id: string, revision: number) {
  return runAction(({ db, ctx }) => deleteTransaction(db, ctx, id, revision));
}

// ── bulk ─────────────────────────────────────────────────────────────────────

export async function bulkPreviewAction(ids: string[], change: bulk.BulkChange) {
  return runAction(({ db, ctx }) => bulk.previewBulk(db, ctx, ids, change), { readOnly: true });
}
export async function bulkApplyAction(ids: string[], change: bulk.BulkChange, expected: { eligible: number; total: number }) {
  return runAction(({ db, ctx }) => bulk.applyBulk(db, ctx, ids, change, expected));
}

// ── favourites ───────────────────────────────────────────────────────────────

export async function listFavoritesAction() {
  return runAction(({ db, ctx }) => favs.listFavorites(db, ctx), { readOnly: true });
}
export async function createFavoriteAction(name: string, template: FavoriteTemplate) {
  return runAction(({ db, ctx }) => favs.createFavorite(db, ctx, name, template));
}
export async function updateFavoriteAction(id: string, patch: { name?: string; template?: FavoriteTemplate }) {
  return runAction(({ db, ctx }) => favs.updateFavorite(db, ctx, id, patch));
}
export async function duplicateFavoriteAction(id: string, copyLabel: string) {
  return runAction(({ db, ctx }) => favs.duplicateFavorite(db, ctx, id, copyLabel));
}
export async function reorderFavoritesAction(ids: string[]) {
  return runAction(({ db, ctx }) => favs.reorderFavorites(db, ctx, ids));
}
export async function deleteFavoriteAction(id: string) {
  return runAction(({ db, ctx }) => favs.deleteFavorite(db, ctx, id));
}

// ── saved views ──────────────────────────────────────────────────────────────

export async function listViewsAction() {
  return runAction(({ db, ctx }) => views.listViews(db, ctx), { readOnly: true });
}
export async function createViewAction(name: string, config: unknown) {
  return runAction(({ db, ctx }) => views.createView(db, ctx, name, config));
}
export async function updateViewAction(id: string, patch: { name?: string; config?: unknown; pinned?: boolean }) {
  return runAction(({ db, ctx }) => views.updateView(db, ctx, id, patch));
}
export async function duplicateViewAction(id: string, copyLabel: string) {
  return runAction(({ db, ctx }) => views.duplicateView(db, ctx, id, copyLabel));
}
export async function deleteViewAction(id: string) {
  return runAction(({ db, ctx }) => views.deleteView(db, ctx, id));
}

/** Ids of every matching transaction (expenses and income, all types) for a bulk edit, 2 000 at most. */
export async function bulkSelectAction(filters: { categoryIds: string[]; merchantIds: string[]; from: string | null; to: string | null }) {
  return runAction(
    async ({ db, ctx }) => {
      const r = await queryRegister(db, ctx, { showIncoming: true, showNonBudgetary: true, group: "none", limit: 500, filters }, await labelFor(db, ctx));
      const ids = new Set(r.lines.map((l) => l.id));
      let offset = r.lines.length;
      let more = r.hasMore;
      while (more && ids.size < 2000) {
        const next = await queryRegister(db, ctx, { showIncoming: true, showNonBudgetary: true, group: "none", limit: 500, offset, filters }, await labelFor(db, ctx));
        next.lines.forEach((l) => ids.add(l.id));
        offset += next.lines.length;
        more = next.hasMore;
      }
      return { ids: [...ids].slice(0, 2000), truncated: more || ids.size > 2000 };
    },
    { readOnly: true },
  );
}
