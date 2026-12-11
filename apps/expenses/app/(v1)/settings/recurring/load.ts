/** Server loaders of Settings › Opérations récurrentes. */
import "server-only";

import { and, asc, eq, inArray, isNull } from "drizzle-orm";

import { accounts, cards, categories, commitments, merchants, paymentMethods } from "@/db/fin";
import { listRules } from "@/server/recurring";

import type { EditorOptions, RuleRow } from "../_components/RulesView";
import { categoryLabel } from "../_components/labels";
import { categoryOptions, settingsContext } from "../_components/load";

export async function rulesData() {
  const s = await settingsContext();
  const own = s.ctx.ownerId;
  const [rules, cats, accs, cs, pms, ms, cms, expenseCats, incomeCats] = await Promise.all([
    listRules(s.db, s.ctx, s.today),
    s.db.select().from(categories).where(eq(categories.ownerId, own)),
    s.db.select().from(accounts).where(eq(accounts.ownerId, own)).orderBy(asc(accounts.position), asc(accounts.createdAt)),
    s.db.select().from(cards).where(eq(cards.ownerId, own)),
    s.db.select().from(paymentMethods).where(eq(paymentMethods.ownerId, own)),
    s.db.select({ id: merchants.id, name: merchants.name, archivedAt: merchants.archivedAt }).from(merchants).where(and(eq(merchants.ownerId, own), isNull(merchants.mergedIntoId))),
    s.db
      .select({ id: commitments.id, type: commitments.type, name: commitments.name, archivedAt: commitments.archivedAt })
      .from(commitments)
      .where(and(eq(commitments.ownerId, own), inArray(commitments.type, ["loan", "debt", "receivable"]))),
    categoryOptions(s, "expense"),
    categoryOptions(s, "income"),
  ]);
  const catName = (id: string | null) => {
    const c = cats.find((x) => x.id === id);
    return c ? categoryLabel(c, s.t.categories.names) : null;
  };
  const where = (v: RuleRow["current"]) =>
    v.payment.kind === "card"
      ? (cs.find((x) => x.id === v.payment.cardId)?.name ?? "—")
      : v.payment.kind === "pm"
        ? (pms.find((x) => x.id === v.payment.methodId)?.name ?? "—")
        : v.payment.kind === "cash"
          ? s.t.common.payments.cash
          : v.payment.kind === "cibus"
            ? s.t.common.payments.cibus
            : (accs.find((x) => x.id === v.payment.accountId)?.name ?? "—");
  const rows: RuleRow[] = rules.map((r) => ({
    id: r.id,
    name: r.name,
    revision: r.revision,
    endDate: r.endDate,
    disabled: r.disabled,
    archived: r.archived,
    current: r.current,
    versions: r.versions,
    next: r.next ? { date: r.next.date, state: r.next.state, adjusted: r.next.adjusted } : null,
    amountLabel: catName(r.current.categoryId) ?? s.t.rules.kinds[r.current.kind],
    where: where(r.current),
    merchant: ms.find((m) => m.id === r.current.merchantId)?.name ?? null,
  }));
  const opts: EditorOptions = {
    categories: [...expenseCats.map((x) => ({ ...x, kind: "expense" as const })), ...incomeCats.map((x) => ({ ...x, kind: "income" as const }))],
    merchants: ms.filter((m) => !m.archivedAt).map((m) => ({ id: m.id, name: m.name })),
    accounts: accs.filter((a) => !a.archivedAt).map((a) => ({ id: a.id, name: a.name, type: a.type })),
    cards: cs.filter((x) => !x.archivedAt).map((x) => ({ id: x.id, label: x.last4 ? `${x.name} ••${x.last4}` : x.name })),
    methods: pms.filter((m) => !m.archivedAt).map((m) => ({ id: m.id, name: m.name })),
    commitments: cms.filter((x) => !x.archivedAt).map((x) => ({ id: x.id, type: x.type as "loan" | "debt" | "receivable", name: x.name })),
  };
  return { s, rules, rows, opts };
}
