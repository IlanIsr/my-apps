/** Server-side loaders shared by the Commerce pages. */
import "server-only";

import { and, eq, isNull } from "drizzle-orm";

import { accounts, cards, categories, paymentMethods } from "@/db/fin";
import { v1Dictionary } from "@/i18n/v1";
import type { v1Session } from "@/lib/v1/session";
import { ensureDefaultCategories } from "@/server/categories";
import { storeChoices } from "@/server/commerce";
import { loadEnvelopes } from "@/server/envelopes";
import { listProducts } from "@/server/products";

import { categoryLabel } from "../../settings/_components/labels";
import type { EditorOptions } from "./ReceiptEditor";

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Session = Awaited<ReturnType<typeof v1Session>>;

/** Expense categories as « Parent › Child » labels. */
export async function expenseCategories(s: Session) {
  await ensureDefaultCategories(s.db, s.ctx);
  const t = v1Dictionary(s.locale);
  const cats = await s.db.select().from(categories).where(and(eq(categories.ownerId, s.ctx.ownerId), isNull(categories.archivedAt), eq(categories.kind, "expense")));
  const byId = new Map(cats.map((c) => [c.id, c]));
  return cats
    .map((c) => {
      const p = c.parentId ? byId.get(c.parentId) : undefined;
      const own = categoryLabel(c, t.categories.names);
      return { id: c.id, label: p ? `${categoryLabel(p, t.categories.names)} › ${own}` : own, defaultKey: c.defaultKey };
    })
    .sort((a, b) => a.label.localeCompare(b.label));
}

export async function editorOptions(s: Session): Promise<EditorOptions> {
  const t = v1Dictionary(s.locale);
  const [cats, stores, prods, cs, pms, as, envs] = await Promise.all([
    expenseCategories(s),
    storeChoices(s.db, s.ctx),
    listProducts(s.db, s.ctx),
    s.db.select().from(cards).where(and(eq(cards.ownerId, s.ctx.ownerId), isNull(cards.archivedAt))),
    s.db.select().from(paymentMethods).where(and(eq(paymentMethods.ownerId, s.ctx.ownerId), isNull(paymentMethods.archivedAt))),
    s.db.select().from(accounts).where(and(eq(accounts.ownerId, s.ctx.ownerId), isNull(accounts.archivedAt))),
    loadEnvelopes(s.db, s.ctx),
  ]);
  const groceries = cats.find((c) => c.defaultKey === "groceries")?.id ?? null;
  const pref = s.prefs.transactionDefaults.payment;
  return {
    today: s.today,
    stores: stores.map((x) => ({ id: x.id, name: x.name, merchant: x.merchant })),
    products: prods.map((p) => ({ id: p.id, name: p.name, unit: p.unit, barcodes: p.barcodes, defaultCategoryId: p.defaultCategoryId })),
    categories: cats.map((c) => ({ id: c.id, label: c.label })),
    payments: [
      ...cs.map((x) => ({ value: `card:${x.id}`, label: `${x.name} ••${x.last4}` })),
      { value: "cash", label: t.common.payments.cash },
      { value: "cibus", label: t.common.payments.cibus },
      ...pms.map((m) => ({ value: `pm:${m.id}`, label: m.name })),
      ...as.filter((a) => a.type !== "cash" && a.type !== "cibus").map((a) => ({ value: `bank:${a.id}`, label: t.quickAdd.advanced.debitFrom.replace("{account}", a.name) })),
    ],
    defaultPayment: pref,
    defaultCategoryId: groceries,
    envelopes: envs.filter((e) => !e.envelope.archivedAt).map((e) => ({ id: e.envelope.id, name: e.envelope.name, categoryIds: e.categoryIds })),
  };
}
