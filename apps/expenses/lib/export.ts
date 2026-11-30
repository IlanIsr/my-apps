/**
 * Everything the user entered, as one self-describing JSON document — meant
 * to be handed to an AI assistant (Claude, ChatGPT…) for analysis. Pure: the
 * route handler (`app/export/route.ts`) loads the data and serves it.
 *
 * Readable rather than raw: amounts in shekels (decimal), names instead of
 * ids (categories, stores, products), quantities in units / kg / litres.
 */

import {
  categoryLabel,
  fromMyBudget,
  monthOf,
  type Category,
  type Goal,
  type Transaction,
} from "./expense-logic";
import {
  CURRENCY,
  type PricePoint,
  type Product,
  type ReceiptSummary,
} from "./grocery-logic";
import type { Messages } from "@/i18n/messages";

const money = (cents: number) => cents / 100;

function groupBy<T>(list: T[], key: (item: T) => string): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const item of list)
    out.set(key(item), [...(out.get(key(item)) ?? []), item]);
  return out;
}
const milli = (n: number) => n / 1000;

export function buildExport(
  data: {
    categories: Category[];
    transactions: Transaction[];
    goals: Goal[];
    receipts: ReceiptSummary[];
    points: PricePoint[];
    products: Product[];
  },
  messages: Pick<Messages, "categoryNames">,
  exportedAt: Date,
) {
  const categoryName = new Map(
    data.categories.map((c) => [
      c.id,
      categoryLabel(c, messages.categoryNames),
    ]),
  );
  const category = (id: string | null) =>
    id ? (categoryName.get(id) ?? null) : null;
  const product = new Map(data.products.map((p) => [p.id, p]));
  const linesByReceipt = groupBy(data.points, (p) => p.receiptId);

  // Per month: the totals an analysis usually starts from.
  const months = groupBy(data.transactions, (t) => monthOf(t.date));
  const monthly = [...months.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([month, list]) => {
      const byCategory: Record<string, number> = {};
      const byMethod: Record<string, number> = {};
      for (const t of list) {
        const c = category(t.categoryId) ?? "(none)";
        byCategory[c] = (byCategory[c] ?? 0) + t.amount;
        byMethod[t.method] = (byMethod[t.method] ?? 0) + t.amount;
      }
      const toMoney = (r: Record<string, number>) =>
        Object.fromEntries(Object.entries(r).map(([k, v]) => [k, money(v)]));
      return {
        month,
        total: money(list.reduce((s, t) => s + t.amount, 0)),
        paidByMe: money(
          list.filter(fromMyBudget).reduce((s, t) => s + t.amount, 0),
        ),
        byCategory: toMoney(byCategory),
        byMethod: toMoney(byMethod),
      };
    });

  return {
    about: {
      app: "Expenses — personal spending tracker",
      exportedAt: exportedAt.toISOString(),
      currency: CURRENCY,
      notes: [
        "All amounts are in the currency above (decimal, e.g. 12.9 = 12.90).",
        "Dates are YYYY-MM-DD, months YYYY-MM.",
        `paidWith: cash, card, bank (transfer / direct debit), cibus (meal card) or other = the user's own expense, paid by someone else — it counts in what the user consumes, but not against their goals / budgets.`,
        "monthly: totals per month; paidByMe excludes what someone else paid.",
        "expenses: every expense. A grocery receipt's total is one expense (receiptId), its detail is in receipts.",
        "toPutBackOnAccount: paid by card although that category's budget was taken out in cash — the same cash goes back to the bank account (putBackOn = when).",
        "items: an expense split into lines (detail only; amount is their sum, cash rounded to 0.10).",
        "goals: monthly spending caps — on everything (total), one category, or one payment method.",
        "receipts: grocery receipts with their lines (fromFriend = a friend's receipt, entered for its prices only, not an expense).",
        "receipt line: quantity in pieces or kg (unit), unitPrice = listed price per piece / kg, paid = what the line cost after discount.",
      ],
    },
    categories: data.categories.map((c) => ({
      name: categoryName.get(c.id),
      icon: c.icon,
      monthlyBudget: c.budget === null ? null : money(c.budget),
      budgetTakenOutInCash: c.cashEnvelope,
      hidden: c.archived,
    })),
    monthly,
    expenses: data.transactions.map((t) => ({
      date: t.date,
      amount: money(t.amount),
      category: category(t.categoryId),
      merchant: t.merchant,
      paidWith: t.method,
      note: t.note,
      items: t.items?.map((i) => ({ label: i.label, amount: money(i.amount) })),
      liters: t.litersMilli === null ? undefined : milli(t.litersMilli),
      pricePerLiter:
        t.pricePerLiter === null ? undefined : money(t.pricePerLiter),
      toPutBackOnAccount: t.toRepay || undefined,
      putBackOn: t.repaidOn ?? undefined,
      receiptId: t.receiptId ?? undefined,
      fromStatementImport: t.importKey ? true : undefined,
    })),
    goals: data.goals.map((g) => ({
      month: g.month,
      name: g.name,
      on: g.scope,
      category: g.scope === "category" ? category(g.categoryId) : undefined,
      paidWith: g.scope === "method" ? g.method : undefined,
      max: money(g.amount),
    })),
    receipts: data.receipts.map((r) => ({
      id: r.id,
      date: r.date,
      store: r.storeName,
      total: money(r.total),
      printedTotal: r.declaredTotal === null ? null : money(r.declaredTotal),
      paidWith: r.method,
      fromFriend: r.fromFriend || undefined,
      lines: (linesByReceipt.get(r.id) ?? []).map((l) => {
        const p = product.get(l.productId);
        return {
          product: p?.name ?? "?",
          barcode: p?.barcode ?? undefined,
          unit: p?.unit ?? "unit",
          quantity: milli(l.quantityMilli),
          unitPrice: money(l.listedPrice),
          paid: money(l.paid),
        };
      }),
    })),
    products: data.products.map((p) => ({
      name: p.name,
      barcode: p.barcode,
      unit: p.unit,
      shelf: p.aisle,
      contents:
        p.contentMilli && p.contentUnit
          ? `${milli(p.contentMilli)} ${p.contentUnit}`
          : null,
    })),
  };
}
