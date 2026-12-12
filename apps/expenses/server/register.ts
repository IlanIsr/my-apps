/**
 * Transaction register service (spec §24): builds the owner's register lines
 * (by transaction date, or one line per settlement by debit date), applies
 * the pure rules of `domain/register.ts` on the server, and returns one page
 * with the subtotals of every whole group plus the labels the page needs.
 *
 * The owner's full ledger is read for each query (a personal ledger: a few
 * thousand rows); a date range is pushed down to SQL by transaction date.
 * DECISIONS T-014.
 */
import "server-only";

import { and, asc, eq, gte, inArray, lte } from "drizzle-orm";
import { z } from "zod";

import { accounts, cards, categories, merchants, paymentMethods, statementLines, stores, transactionAllocations, transactionLinks, transactionSettlements, transactions } from "@/db/fin";
import { isIsoDate } from "@/domain/dates";
import { ENTRY_KINDS, entryKindOf } from "@/domain/entry";
import { type GroupBy, type LineKind, type RegisterLine, type RegisterPage, type SortKey, UNCATEGORIZED, buildRegister, isOperationReconciled, lineDirection } from "@/domain/register";
import { type Fact, factsOf } from "@/domain/stats/facts";

import type { Ctx, Executor } from "./core";
import { toOperation } from "./transactions";

const date = z.string().refine(isIsoDate);
const ids = z.array(z.uuid()).max(200).default([]);

export const registerQuery = z
  .object({
    perspective: z.enum(["transaction", "settlement"]).default("transaction"),
    showIncoming: z.boolean().default(false),
    showNonBudgetary: z.boolean().default(false),
    sort: z.enum(["date_desc", "date_asc", "amount_desc", "amount_asc", "category_asc", "category_desc"]).default("date_desc"),
    group: z.enum(["day", "week", "month", "category", "merchant", "none"]).default("day"),
    offset: z.int().min(0).max(1_000_000).default(0),
    limit: z.int().min(1).max(500).default(100),
    filters: z
      .object({
        q: z.string().max(120).default(""),
        from: date.nullable().default(null),
        to: date.nullable().default(null),
        min: z.int().min(0).nullable().default(null),
        max: z.int().min(0).nullable().default(null),
        // a category id, or « none » (operations without a category, L1 zG0aiFZ7)
        categoryIds: z.array(z.union([z.uuid(), z.literal(UNCATEGORIZED)])).max(200).default([]),
        merchantIds: ids,
        store: z.union([z.uuid(), z.literal("none")]).nullable().default(null),
        payments: z.array(z.string().regex(/^(cash|cibus|bank|card:[0-9a-f-]{36}|pm:[0-9a-f-]{36})$/)).max(50).default([]),
        accountIds: ids,
        cardIds: ids,
        kinds: z.array(z.enum([...ENTRY_KINDS, "card_bill"])).max(20).default([]),
        nature: z.enum(["fixed", "variable"]).nullable().default(null),
        recurring: z.enum(["yes", "no"]).nullable().default(null),
        settlement: z.enum(["confirmed", "expected", "unknown"]).nullable().default(null),
        reconciliation: z.enum(["reconciled", "unreconciled"]).nullable().default(null),
      })
      .strict()
      .prefault({}),
  })
  .strict();
export type RegisterQuery = z.input<typeof registerQuery>;

/** Labels for the lines of a page (names already translated for default categories). */
export interface RegisterRefs {
  merchants: Record<string, string>;
  stores: Record<string, string>;
  categories: Record<string, { label: string; icon: string }>;
  cards: Record<string, string>;
  accounts: Record<string, string>;
  methods: Record<string, string>;
}

export interface RegisterResult extends RegisterPage {
  refs: RegisterRefs;
  /** Per line: extra display facts (refunds received, linked purchase, split, labels, pending). */
  facts: Record<string, { split: number; refunded: boolean; refundOf: string | null; note: string | null; counterparty: string | null; labels: string[]; cashRounding: number; nextDebit: string | null }>;
}

/**
 * The register page. `categoryLabel` turns a category row into its display
 * name (translated default key or custom name).
 */
export async function queryRegister(
  db: Executor,
  ctx: Ctx,
  raw: RegisterQuery,
  categoryLabel: (c: { name: string | null; defaultKey: string | null }) => string,
): Promise<RegisterResult> {
  const q = registerQuery.parse(raw);
  const f = q.filters;
  const own = eq(transactions.ownerId, ctx.ownerId);
  // push the date range down only by transaction date (a debit can fall outside the purchase's range)
  const where =
    q.perspective === "transaction" ? and(own, f.from ? gte(transactions.date, f.from) : undefined, f.to ? lte(transactions.date, f.to) : undefined) : own;
  const [txs, cats, ms, ss, cs, as, pms] = await Promise.all([
    db.select().from(transactions).where(where),
    db.select().from(categories).where(eq(categories.ownerId, ctx.ownerId)),
    db.select({ id: merchants.id, name: merchants.name }).from(merchants).where(eq(merchants.ownerId, ctx.ownerId)),
    db.select({ id: stores.id, name: stores.name }).from(stores).where(eq(stores.ownerId, ctx.ownerId)),
    db.select({ id: cards.id, name: cards.name, last4: cards.last4 }).from(cards).where(eq(cards.ownerId, ctx.ownerId)),
    db.select({ id: accounts.id, name: accounts.name, type: accounts.type }).from(accounts).where(eq(accounts.ownerId, ctx.ownerId)),
    db.select({ id: paymentMethods.id, name: paymentMethods.name }).from(paymentMethods).where(eq(paymentMethods.ownerId, ctx.ownerId)),
  ]);
  const txIds = txs.map((t) => t.id);
  const [allocs, setts, links, matchedLines] = txIds.length
    ? await Promise.all([
        db.select().from(transactionAllocations).where(and(eq(transactionAllocations.ownerId, ctx.ownerId), inArray(transactionAllocations.transactionId, txIds))).orderBy(asc(transactionAllocations.position)),
        db.select().from(transactionSettlements).where(and(eq(transactionSettlements.ownerId, ctx.ownerId), inArray(transactionSettlements.transactionId, txIds))),
        db.select().from(transactionLinks).where(eq(transactionLinks.ownerId, ctx.ownerId)),
        // QA11-04: statement lines currently applied (a superseded line is history)
        db
          .select({ transactionId: statementLines.transactionId, settlementId: statementLines.settlementId })
          .from(statementLines)
          .where(and(eq(statementLines.ownerId, ctx.ownerId), eq(statementLines.state, "applied"), inArray(statementLines.transactionId, txIds))),
      ])
    : [[], [], [], []];
  const matchedTx = new Set(matchedLines.map((l) => l.transactionId));
  const matchedSettlements = new Set(matchedLines.flatMap((l) => (l.settlementId ? [l.settlementId] : [])));

  const catById = new Map(cats.map((c) => [c.id, c]));
  const label = (id: string | null) => {
    const c = id ? catById.get(id) : null;
    if (!c) return "";
    const p = c.parentId ? catById.get(c.parentId) : null;
    return p ? `${categoryLabel(p)} › ${categoryLabel(c)}` : categoryLabel(c);
  };
  const catOrder = [...cats].map((c) => ({ id: c.id, l: label(c.id) })).sort((a, b) => a.l.localeCompare(b.l));
  const catRank = new Map(catOrder.map((c, i) => [c.id, i]));
  const merchantName = new Map(ms.map((m) => [m.id, m.name]));
  const merchantRank = new Map([...ms].sort((a, b) => a.name.localeCompare(b.name)).map((m, i) => [m.id, i]));
  const storeName = new Map(ss.map((s) => [s.id, s.name]));
  const accountType = new Map(as.map((a) => [a.id, a.type]));
  const allocsOf = groupBy(allocs, (a) => a.transactionId);
  const settsOf = groupBy(setts, (s) => s.transactionId);
  const refundedIds = new Set(links.filter((l) => l.type === "refund_of" || l.type === "reimbursement_of").map((l) => l.toId));
  const refundOf = new Map(links.filter((l) => l.type === "refund_of" || l.type === "reimbursement_of").map((l) => [l.fromId, l.toId]));

  // expand the category filter with sub-categories
  const filterCats = new Set(f.categoryIds);
  for (const c of cats) if (c.parentId && filterCats.has(c.parentId)) filterCats.add(c.id);

  const facts: RegisterResult["facts"] = {};
  const lines: RegisterLine[] = [];
  const linksOf = (id: string) => links.filter((l) => l.fromId === id || l.toId === id);
  /**
   * QA-FINAL-05: the operation's personal expense facts — the very facts the KPIs sum (`factsOf`), restricted to the
   * filtered categories; null when its expense is unknown (a loan payment whose split is not known).
   */
  const expenseFacts = (t: (typeof txs)[number]): Fact[] | null => {
    if (t.kind === "repayment" && t.principal === null) return null;
    try {
      const op = toOperation({ transaction: t, allocations: allocsOf.get(t.id) ?? [], settlements: settsOf.get(t.id) ?? [], links: linksOf(t.id) } as Parameters<typeof toOperation>[0]);
      const attrs = { merchantId: t.merchantId, storeId: t.storeId, payment: null, accountId: t.accountId, cardId: t.cardId, fixedVariable: t.fixedVariable, recurring: t.recurring };
      return factsOf(op, attrs).filter((x) => x.measure === "expense" && x.personal && (filterCats.size === 0 || filterCats.has(x.categoryId ?? UNCATEGORIZED)));
    } catch {
      return null;
    }
  };
  const sumOf = (xs: readonly Fact[]) => xs.reduce((s, x) => s + x.amount, 0);
  for (const t of txs) {
    const kind: LineKind =
      entryKindOf({ kind: t.kind, funding: t.funding, commitmentType: t.commitmentType }) ?? "card_bill";
    const a = allocsOf.get(t.id) ?? [];
    const s = (settsOf.get(t.id) ?? []).filter((x) => x.status === "confirmed" || x.status === "expected");
    const primary = [...a].sort((x, y) => y.amount - x.amount || x.position - y.position)[0]?.categoryId ?? null;
    const payment = t.cardId ? `card:${t.cardId}` : t.paymentMethodId ? `pm:${t.paymentMethodId}` : t.method === "cash" || t.method === "cibus" || t.method === "bank" ? t.method : null;
    const reconcilable = s.some((x) => x.accountId && !["cash", "cibus"].includes(accountType.get(x.accountId) ?? "")) || !!t.cardId;
    const reconciled = isOperationReconciled(s, { settlements: matchedSettlements, transaction: matchedTx.has(t.id) });
    const settlementOf = (xs: typeof s): RegisterLine["settlement"] =>
      xs.length === 0
        ? kind === "thirdparty" || kind === "adjust" || t.status === "pending"
          ? "none"
          : "unknown"
        : xs.some((x) => x.date === null)
          ? "unknown"
          : xs.some((x) => x.status === "expected")
            ? "expected"
            : "confirmed";
    const text = [merchantName.get(t.merchantId ?? ""), storeName.get(t.storeId ?? ""), ...a.map((x) => label(x.categoryId)), ...a.map((x) => x.label), t.note, t.counterparty]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
    const common = {
      id: t.id,
      kind,
      direction: lineDirection(kind, t.direction),
      status: t.status,
      categoryIds: a.length ? a.map((x) => x.categoryId) : [null],
      primaryCategoryId: primary,
      merchantId: t.merchantId,
      storeId: t.storeId,
      payment,
      cardId: t.cardId,
      fixedVariable: t.fixedVariable,
      recurring: t.recurring,
      reconciliation: reconcilable ? (reconciled ? ("reconciled" as const) : ("unreconciled" as const)) : null,
      text,
    };
    facts[t.id] = {
      split: new Set(a.map((x) => x.categoryId)).size,
      refunded: refundedIds.has(t.id),
      refundOf: refundOf.get(t.id) ?? null,
      note: t.note,
      counterparty: t.counterparty,
      labels: a.map((x) => x.label).filter((x): x is string => !!x),
      cashRounding: t.cashRounding,
      nextDebit: s.filter((x) => x.status === "expected" && x.date).map((x) => x.date!).sort()[0] ?? null,
    };
    const ef = expenseFacts(t);
    if (q.perspective === "transaction") {
      lines.push({
        ...common,
        key: t.id,
        date: t.date,
        amount: t.amount,
        expense: ef === null ? null : sumOf(ef),
        accountIds: [...new Set([t.accountId, t.counterAccountId, ...s.map((x) => x.accountId)].filter((x): x is string => !!x))],
        settlement: settlementOf(s),
      });
    } else if (s.length === 0) {
      if (kind === "adjust") lines.push({ ...common, key: t.id, date: t.date, amount: t.amount, accountIds: t.accountId ? [t.accountId] : [], settlement: "none", expense: 0 });
    } else {
      // by debit date: the facts of a date go to the first line of that date (each fact once)
      const given = new Set<string | null>();
      for (const x of kind === "transfer" ? s.filter((y) => y.accountId === t.accountId) : s) {
        const share = ef === null ? null : given.has(x.date) ? 0 : sumOf(ef.filter((y) => y.settlementDate === x.date));
        given.add(x.date);
        lines.push({ ...common, key: x.id, date: x.date, amount: x.amount, accountIds: x.accountId ? [x.accountId] : [], settlement: settlementOf([x]), expense: share });
      }
    }
  }

  const page = buildRegister(lines, {
    filters: { ...f, categoryIds: [...filterCats], kinds: f.kinds as LineKind[] },
    options: { showIncoming: q.showIncoming, showNonBudgetary: q.showNonBudgetary },
    sort: q.sort as SortKey,
    group: q.group as GroupBy,
    offset: q.offset,
    limit: q.limit,
    categoryRank: (id) => (id === null || id === "none" ? Number.MAX_SAFE_INTEGER : (catRank.get(id) ?? Number.MAX_SAFE_INTEGER - 1)),
    merchantRank: (id) => (id === null || id === "none" ? Number.MAX_SAFE_INTEGER : (merchantRank.get(id) ?? Number.MAX_SAFE_INTEGER - 1)),
  });

  // labels: lines of the page and the category / merchant groups
  const refs: RegisterRefs = { merchants: {}, stores: {}, categories: {}, cards: {}, accounts: {}, methods: {} };
  const addCat = (id: string | null) => {
    if (id && catById.has(id)) refs.categories[id] = { label: label(id), icon: catById.get(id)!.icon ?? catById.get(catById.get(id)!.parentId ?? "")?.icon ?? "circle" };
  };
  for (const l of page.lines) {
    l.categoryIds.forEach(addCat);
    if (l.merchantId) refs.merchants[l.merchantId] = merchantName.get(l.merchantId) ?? "";
    if (l.storeId) refs.stores[l.storeId] = storeName.get(l.storeId) ?? "";
  }
  for (const g of page.groups) {
    if (q.group === "category") addCat(g.key);
    if (q.group === "merchant" && merchantName.has(g.key)) refs.merchants[g.key] = merchantName.get(g.key)!;
  }
  for (const c of cs) refs.cards[c.id] = c.last4 ? `${c.name} ••${c.last4}` : c.name;
  for (const a of as) refs.accounts[a.id] = a.name;
  for (const m of pms) refs.methods[m.id] = m.name;
  const pageIds = new Set(page.lines.map((l) => l.id));
  for (const id of Object.keys(facts)) if (!pageIds.has(id)) delete facts[id];
  return { ...page, refs, facts };
}

function groupBy<T, K>(xs: readonly T[], key: (x: T) => K): Map<K, T[]> {
  const m = new Map<K, T[]>();
  for (const x of xs) {
    const k = key(x);
    const b = m.get(k);
    if (b) b.push(x);
    else m.set(k, [x]);
  }
  return m;
}
