import { and, eq, isNull } from "drizzle-orm";

import { accounts, cards, categories, merchants, paymentMethods, stores, transactions } from "@/db/fin";
import { isIsoDate } from "@/domain/dates";
import { EMPTY_FILTERS, type RegisterFilters } from "@/domain/register";
import { resolveRange } from "@/domain/views";
import { v1Dictionary } from "@/i18n/v1";
import { v1Session } from "@/lib/v1/session";
import { ensureDefaultCategories } from "@/server/categories";
import { queryRegister } from "@/server/register";
import { listViews } from "@/server/views";

import { categoryLabel } from "../settings/_components/labels";
import { type RegisterOptionsData, type RegisterState, RegisterView } from "./_components/RegisterView";

const UUID = /^[0-9a-f-]{36}$/;

/**
 * Transactions › Registre. Defaults from the user's register preferences
 * (date ↓, by day, expenses only); a link from another screen may preset
 * filters through the URL (`category`, `merchant`, `from`, `to`) — the
 * filters stay editable (TX-15).
 */
export default async function TransactionsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [s, sp] = await Promise.all([v1Session(), searchParams]);
  const t = v1Dictionary(s.locale);
  await ensureDefaultCategories(s.db, s.ctx);
  const label = (c: { name: string | null; defaultKey: string | null }) => categoryLabel(c, t.categories.names);
  const filters: RegisterFilters = {
    ...EMPTY_FILTERS,
    categoryIds: sp.category && UUID.test(sp.category) ? [sp.category] : [],
    merchantIds: sp.merchant && UUID.test(sp.merchant) ? [sp.merchant] : [],
    from: sp.from && isIsoDate(sp.from) ? sp.from : null,
    to: sp.to && isIsoDate(sp.to) ? sp.to : null,
  };
  const reg = s.prefs.register;
  let state: RegisterState = {
    perspective: reg.perspective,
    showIncoming: reg.showIncoming,
    showNonBudgetary: reg.showNonBudgetary,
    sort: reg.sort,
    group: reg.group,
    filters,
  };
  // a saved view opened from Settings › Vues: its relative period resolved for today
  if (sp.view && UUID.test(sp.view)) {
    const v = (await listViews(s.db, s.ctx)).find((x) => x.id === sp.view);
    if (v) {
      const { range, v: _version, ...cfg } = v.config;
      void _version;
      state = { ...cfg, filters: { ...cfg.filters, kinds: cfg.filters.kinds as RegisterFilters["kinds"], ...resolveRange(range, s.today, { from: cfg.filters.from, to: cfg.filters.to }) } };
    }
  }
  const [initial, cats, ms, ss, cs, as, pms, views, any] = await Promise.all([
    queryRegister(s.db, s.ctx, { ...state, offset: 0, limit: 100 }, label),
    s.db.select().from(categories).where(and(eq(categories.ownerId, s.ctx.ownerId), isNull(categories.archivedAt))),
    s.db.select({ id: merchants.id, name: merchants.name }).from(merchants).where(eq(merchants.ownerId, s.ctx.ownerId)),
    s.db.select({ id: stores.id, name: stores.name, merchantId: stores.merchantId }).from(stores).where(eq(stores.ownerId, s.ctx.ownerId)),
    s.db.select().from(cards).where(eq(cards.ownerId, s.ctx.ownerId)),
    s.db.select({ id: accounts.id, name: accounts.name }).from(accounts).where(eq(accounts.ownerId, s.ctx.ownerId)),
    s.db.select({ id: paymentMethods.id, name: paymentMethods.name }).from(paymentMethods).where(eq(paymentMethods.ownerId, s.ctx.ownerId)),
    listViews(s.db, s.ctx),
    s.db.select({ id: transactions.id }).from(transactions).where(eq(transactions.ownerId, s.ctx.ownerId)).limit(1),
  ]);
  const byId = new Map(cats.map((c) => [c.id, c]));
  const full = (c: (typeof cats)[number]) => {
    const p = c.parentId ? byId.get(c.parentId) : undefined;
    return p ? `${label(p)} › ${label(c)}` : label(c);
  };
  const options: RegisterOptionsData = {
    today: s.today,
    categories: cats.map((c) => ({ id: c.id, label: full(c), kind: c.kind })).sort((a, b) => a.label.localeCompare(b.label)),
    merchants: ms.sort((a, b) => a.name.localeCompare(b.name)),
    stores: ss,
    cards: cs.map((c) => ({ id: c.id, label: c.last4 ? `${c.name} ••${c.last4}` : c.name })),
    accounts: as,
    methods: pms,
    views: views.map((v) => ({ id: v.id, name: v.name, config: v.config as RegisterOptionsData["views"][number]["config"] })),
    hasAny: any.length > 0,
  };
  return (
    <div className="ov-page" style={{ paddingTop: 14 }}>
      <h1 className="sr-only">{t.register.title}</h1>
      <RegisterView initial={initial} initialState={state} options={options} focusSearch={sp.focus === "search"} openId={sp.open && UUID.test(sp.open) ? sp.open : null} t={t.register} q={t.quickAdd} c={t.common} />
    </div>
  );
}
