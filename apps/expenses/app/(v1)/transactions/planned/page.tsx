import { and, eq, inArray } from "drizzle-orm";

import { accounts, cards, categories, merchants, paymentMethods, transactions } from "@/db/fin";
import { addDays, compareDates, isIsoMonth, monthEnd, monthOf, monthStart } from "@/domain/dates";
import { v1Dictionary } from "@/i18n/v1";
import { v1Session } from "@/lib/v1/session";
import { likelyEnteredOccurrences, loadRules, planned } from "@/server/recurring";

import { categoryLabel } from "../../settings/_components/labels";
import { frequencyLabel } from "./_components/labels";
import { type PlannedItem, PlannedView } from "./_components/PlannedView";

/** Transactions › Opérations prévues (P13): expected occurrences of the recurring rules, never transactions by themselves. */
export default async function PlannedPage({ searchParams }: { searchParams: Promise<{ view?: string; month?: string }> }) {
  const [s, sp] = await Promise.all([v1Session(), searchParams]);
  const t = v1Dictionary(s.locale);
  const view = sp.view === "calendar" ? "calendar" : "list";
  const month = sp.month && isIsoMonth(sp.month) ? sp.month : monthOf(s.today);
  const from = [monthStart(monthOf(s.today)), monthStart(month), addDays(s.today, -60)].sort()[0]!;
  const to = [addDays(s.today, 30), monthEnd(month)].sort((a, b) => compareDates(b, a))[0]!;
  const rules = await loadRules(s.db, s.ctx);
  const occ = planned(rules, from, to, s.today);
  // a probable match is an uncertainty shown to the user, never a link (D-015)
  const probable = await likelyEnteredOccurrences(s.db, s.ctx, occ.filter((o) => o.state === "upcoming" || o.state === "awaiting"));
  const ids = <K extends string>(f: (r: (typeof rules)[number]["rule"]["versions"][number]) => K | null) => [...new Set(rules.flatMap((r) => r.rule.versions.map(f)).filter((x): x is K => !!x))];
  const txIds = [...new Set(occ.flatMap((o) => (o.transactionId ? [o.transactionId] : [])))];
  const own = s.ctx.ownerId;
  const [cats, accs, cs, pms, ms, txs] = await Promise.all([
    s.db.select().from(categories).where(eq(categories.ownerId, own)),
    s.db.select({ id: accounts.id, name: accounts.name }).from(accounts).where(eq(accounts.ownerId, own)),
    s.db.select({ id: cards.id, name: cards.name, last4: cards.last4 }).from(cards).where(eq(cards.ownerId, own)),
    s.db.select({ id: paymentMethods.id, name: paymentMethods.name }).from(paymentMethods).where(eq(paymentMethods.ownerId, own)),
    ids((v) => v.merchantId as string | null).length
      ? s.db.select({ id: merchants.id, name: merchants.name }).from(merchants).where(and(eq(merchants.ownerId, own), inArray(merchants.id, ids((v) => v.merchantId as string | null))))
      : Promise.resolve([]),
    txIds.length
      ? s.db
          .select({ id: transactions.id, date: transactions.date, amount: transactions.amount, merchant: merchants.name, counterparty: transactions.counterparty })
          .from(transactions)
          .leftJoin(merchants, and(eq(merchants.ownerId, transactions.ownerId), eq(merchants.id, transactions.merchantId)))
          .where(and(eq(transactions.ownerId, own), inArray(transactions.id, txIds)))
      : Promise.resolve([]),
  ]);
  const catLabel = (id: string | null) => {
    const c = cats.find((x) => x.id === id);
    if (!c) return null;
    const p = c.parentId ? cats.find((x) => x.id === c.parentId) : null;
    return p ? `${categoryLabel(p, t.categories.names)} › ${categoryLabel(c, t.categories.names)}` : categoryLabel(c, t.categories.names);
  };
  const payLabel = (p: (typeof occ)[number]["payment"]) =>
    p.kind === "card"
      ? (cs.find((x) => x.id === p.cardId)?.name ?? "—")
      : p.kind === "pm"
        ? (pms.find((x) => x.id === p.methodId)?.name ?? "—")
        : p.kind === "cash"
          ? t.common.payments.cash
          : p.kind === "cibus"
            ? t.common.payments.cibus
            : (accs.find((x) => x.id === p.accountId)?.name ?? "—");
  const items: PlannedItem[] = occ.map((o) => {
    const rule = rules.find((r) => r.row.id === o.ruleId)!;
    const v = rule.rule.versions[o.version]!;
    const tx = o.transactionId ? txs.find((x) => x.id === o.transactionId) : null;
    return {
      ruleId: o.ruleId,
      ruleName: o.ruleName,
      dueDate: o.dueDate,
      date: o.date,
      amount: o.amount,
      amountKnown: o.amountKnown,
      state: o.state,
      overdueDays: o.overdueDays,
      adjusted: o.adjusted,
      how: o.how,
      kind: o.kind,
      category: catLabel(o.categoryId) ?? (o.merchantId ? (ms.find((m) => m.id === o.merchantId)?.name ?? null) : null),
      frequency: frequencyLabel(v, t.planned.frequency),
      pay: payLabel(o.payment),
      reason: o.reason,
      tx: tx ? { id: tx.id, date: tx.date, amount: tx.amount, label: tx.merchant ?? tx.counterparty ?? o.ruleName } : null,
      probable: probable.has(`${o.ruleId}:${o.dueDate}`),
    };
  });
  return (
    <div className="ex-page">
      <PlannedView items={items} today={s.today} month={month} view={view} locale={s.locale} c={t.common} fig={t.common.figures} />
    </div>
  );
}
