/**
 * Client-safe types + pure helpers for expenses (transactions, categories,
 * budgets, statement import). Money is integer cents, like `grocery-logic.ts`.
 */

import { normalizeName } from "./grocery-logic";

/**
 * How an expense was paid. `bank` = a transfer / direct debit from the bank
 * account. `other` = mine, but paid by someone else: it counts in the Bilan
 * (what I consume) but never against my goals / budgets.
 */
export const METHODS = ["cash", "card", "bank", "cibus", "other"] as const;
export type Method = (typeof METHODS)[number];

export const METHOD_ICON: Record<Method, string> = {
  cash: "💵",
  card: "💳",
  bank: "🏦",
  cibus: "🍽️",
  other: "🤝",
};

/** The methods a goal can cap (an expense paid by someone else never counts). */
export const GOAL_METHODS = METHODS.filter((m) => m !== "other");

/** Paid from the bank account (card or transfer): can owe cash back. */
export const fromAccount = (method: Method) =>
  method === "card" || method === "bank";

/** Whether an expense comes out of my own money (goals, budgets). */
export const fromMyBudget = (t: Pick<Transaction, "method">) =>
  t.method !== "other";

/**
 * The starting categories, created for every new user. `key` lets the UI
 * translate them until the user renames one (then `name` wins). `envelope` =
 * its budget is taken out in cash at the start of the month (see `autoRepay`).
 */
export const DEFAULT_CATEGORIES = [
  { key: "groceries", icon: "🛒", envelope: true },
  { key: "restaurant", icon: "🍽️", envelope: true },
  { key: "transport", icon: "🚌", envelope: true },
  { key: "fuel", icon: "⛽", envelope: false },
  { key: "housing", icon: "🏠", envelope: false },
  { key: "home", icon: "🛋️", envelope: false },
  { key: "government", icon: "🏛️", envelope: false },
  { key: "insurance", icon: "🛡️", envelope: false },
  { key: "telecom", icon: "📱", envelope: false },
  { key: "health", icon: "💊", envelope: false },
  { key: "beauty", icon: "💇", envelope: false },
  { key: "clothing", icon: "👕", envelope: false },
  { key: "electronics", icon: "🔌", envelope: false },
  { key: "children", icon: "🧸", envelope: false },
  { key: "education", icon: "🎓", envelope: false },
  { key: "books", icon: "📚", envelope: false },
  { key: "leisure", icon: "🎉", envelope: false },
  { key: "sport", icon: "⚽", envelope: false },
  { key: "travel", icon: "✈️", envelope: false },
  { key: "subscriptions", icon: "🔁", envelope: false },
  { key: "gifts", icon: "🎁", envelope: false },
  { key: "donations", icon: "🤲", envelope: false },
  { key: "pets", icon: "🐾", envelope: false },
  { key: "bank", icon: "🏦", envelope: false },
  { key: "other", icon: "📦", envelope: false },
] as const;
export type DefaultCategoryKey = (typeof DEFAULT_CATEGORIES)[number]["key"];

/** The category a grocery receipt's transaction goes to. */
export const GROCERIES_KEY: DefaultCategoryKey = "groceries";

export const EXPENSE_LIMITS = {
  merchant: 80,
  note: 300,
  categoryName: 40,
  icon: 8,
  categories: 50,
  importRows: 2000,
  items: 30,
  itemLabel: 60,
} as const;

export type Category = {
  id: string;
  key: DefaultCategoryKey | null;
  /** Custom name; `null` = the translated default for `key`. */
  name: string | null;
  icon: string;
  /** Monthly budget in cents, or `null`. */
  budget: number | null;
  /** Its budget is taken out in cash at the start of the month. */
  cashEnvelope: boolean;
  archived: boolean;
};

export type Transaction = {
  id: string;
  /** `YYYY-MM-DD`. */
  date: string;
  /** Cents, > 0 for an expense. */
  amount: number;
  categoryId: string | null;
  merchant: string | null;
  method: Method;
  note: string | null;
  /** Set when the transaction is a grocery receipt's total. */
  receiptId: string | null;
  /** Set when it came from a statement import (dedup key). */
  importKey: string | null;
  /** Bought by the litre (fuel…): litres × 1000, price per litre (cents). */
  litersMilli: number | null;
  pricePerLiter: number | null;
  /** Split into lines (restaurant: dish, bread, drink…), or `null`. */
  items: ExpenseItem[] | null;
  /**
   * Paid by card although its budget was taken out in cash: the same amount
   * of cash goes back to the bank account (`repaidOn` = when it did).
   */
  toRepay: boolean;
  /** `YYYY-MM-DD` the cash was put back, `null` while still owed. */
  repaidOn: string | null;
};

/** One line of a split expense: just detail, the category stays the expense's. */
export type ExpenseItem = {
  label: string;
  /** Cents, > 0. */
  amount: number;
};

export type TransactionInput = {
  date: string;
  /**
   * With litres, always `litersAmount(litersMilli, pricePerLiter)`; with
   * items, their sum — both rounded to 10 agorot when paid in cash.
   */
  amount: number;
  categoryId: string | null;
  merchant: string | null;
  method: Method;
  note: string | null;
  litersMilli: number | null;
  pricePerLiter: number | null;
  items: ExpenseItem[] | null;
  /** Only ever `true` for a card payment. */
  toRepay: boolean;
};

/** Litres × price per litre, in cents. */
export const litersAmount = (litersMilli: number, pricePerLiter: number) =>
  Math.round((litersMilli * pricePerLiter) / 1000);

/**
 * Whether an expense owes cash back to the account by default: paid by card
 * in a category whose budget was taken out in cash. (Cibus doesn't come out
 * of the account, so nothing to put back.)
 */
export function autoRepay(
  method: Method,
  category: Pick<Category, "cashEnvelope"> | null | undefined,
): boolean {
  return fromAccount(method) && Boolean(category?.cashEnvelope);
}

/** The expenses whose cash hasn't gone back to the account yet, oldest first. */
export function pendingRepayments(transactions: Transaction[]): Transaction[] {
  return transactions
    .filter((t) => t.toRepay && !t.repaidOn)
    .sort((a, b) => a.date.localeCompare(b.date));
}

/** A split expense's lines, summed (cents). */
export const itemsAmount = (items: ExpenseItem[]) =>
  items.reduce((sum, item) => sum + item.amount, 0);

/** `merchant key → category id`, learned from what the user picked. */
export type CategoryRules = Record<string, string>;

export function merchantKey(merchant: string): string {
  return normalizeName(merchant)
    .replace(/[^\p{L}\p{N} ]/gu, "")
    .trim();
}

export function categoryLabel(
  category: Pick<Category, "key" | "name">,
  defaults: Record<DefaultCategoryKey, string>,
): string {
  return category.name ?? (category.key ? defaults[category.key] : "?");
}

// ---------------------------------------------------------------------------
// Months

/** `YYYY-MM` of a `YYYY-MM-DD`. */
export const monthOf = (date: string) => date.slice(0, 7);

export function shiftMonth(month: string, delta: number): string {
  const [y, m] = month.split("-").map(Number) as [number, number];
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

export function formatMonth(month: string, tag: string): string {
  return new Date(`${month}-15T12:00:00`).toLocaleDateString(tag, {
    month: "long",
    year: "numeric",
  });
}

// ---------------------------------------------------------------------------
// Summaries

export type MonthSummary = {
  /** Everything, paid by someone else included. */
  total: number;
  byCategory: Map<string | null, number>;
  /** What came out of my own money, per category (to compare with budgets). */
  ownByCategory: Map<string | null, number>;
  byMethod: Record<Method, number>;
};

export function summarize(transactions: Transaction[]): MonthSummary {
  const byCategory = new Map<string | null, number>();
  const ownByCategory = new Map<string | null, number>();
  const byMethod: Record<Method, number> = {
    cash: 0,
    card: 0,
    bank: 0,
    cibus: 0,
    other: 0,
  };
  let total = 0;
  for (const t of transactions) {
    total += t.amount;
    byMethod[t.method] += t.amount;
    byCategory.set(
      t.categoryId,
      (byCategory.get(t.categoryId) ?? 0) + t.amount,
    );
    if (fromMyBudget(t)) {
      ownByCategory.set(
        t.categoryId,
        (ownByCategory.get(t.categoryId) ?? 0) + t.amount,
      );
    }
  }
  return { total, byCategory, ownByCategory, byMethod };
}

/** Totals for the `count` months ending at `last`, oldest first. */
export function monthlyTotals(
  transactions: Transaction[],
  last: string,
  count: number,
) {
  const totals = new Map<string, number>();
  for (const t of transactions) {
    const m = monthOf(t.date);
    totals.set(m, (totals.get(m) ?? 0) + t.amount);
  }
  return Array.from({ length: count }, (_, i) => {
    const month = shiftMonth(last, i - count + 1);
    return { month, total: totals.get(month) ?? 0 };
  });
}

/**
 * Where `spent` ends the month at the same pace — only for the current
 * month (`null` otherwise, or before anything was spent).
 */
export function projectMonth(
  spent: number,
  month: string,
  day: string,
): number | null {
  if (monthOf(day) !== month || spent <= 0) return null;
  const [y, m] = month.split("-").map(Number) as [number, number];
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return Math.round((spent / Number(day.slice(8, 10))) * days);
}

export type BudgetState = "ok" | "near" | "over";

/** ≥ 80 % = near, > 100 % = over. */
export function budgetState(spent: number, budget: number): BudgetState {
  if (spent > budget) return "over";
  if (spent >= budget * 0.8) return "near";
  return "ok";
}

// ---------------------------------------------------------------------------
// Statement import

export type ImportRow = {
  date: string;
  amount: number;
  merchant: string;
  /** The statement's own category for the line, if it has one. */
  category?: string;
};

/**
 * A stable key per statement line, so a re-import skips what's already in:
 * date + amount + merchant + its rank among identical lines of the file.
 */
export function importKeys(rows: ImportRow[]): string[] {
  const seen = new Map<string, number>();
  return rows.map((row) => {
    const base = `${row.date}|${row.amount}|${merchantKey(row.merchant)}`;
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    return `${base}|${n}`;
  });
}

/** `dd/mm/yyyy`, `dd/mm/yy`, `dd.mm.yyyy`, `yyyy-mm-dd` or a Date → `YYYY-MM-DD`. */
export function parseStatementDate(value: unknown): string | null {
  const pad = (n: number) => String(n).padStart(2, "0");
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`;
  }
  if (typeof value !== "string") return null;
  const text = value.trim();
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(text);
  if (m) return `${m[1]}-${pad(Number(m[2]))}-${pad(Number(m[3]))}`;
  m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})$/.exec(text);
  if (!m) return null;
  const year = m[3]!.length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
  const month = Number(m[2]);
  const day = Number(m[1]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  return `${year}-${pad(month)}-${pad(day)}`;
}

/** `"1,234.50"` / `"₪ 12.90"` / `-45` → cents (absolute value), or `null`. */
export function parseStatementAmount(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    return Math.round(Math.abs(value) * 100);
  }
  if (typeof value !== "string") return null;
  let text = value.replace(/[^\d.,-]/g, "");
  if (!/\d/.test(text)) return null;
  // "1.234,50" (comma decimal) vs "1,234.50" (dot decimal).
  if (/,\d{1,2}$/.test(text)) text = text.replace(/\./g, "").replace(",", ".");
  else text = text.replace(/,/g, "");
  const n = Number(text);
  return Number.isFinite(n) ? Math.round(Math.abs(n) * 100) : null;
}

/**
 * Header names (lowercased, partial) that usually mean each column. A bank
 * account statement has no "amount" column but a debit one (חובה) — its
 * credit lines (income) have no debit and are skipped.
 */
export const COLUMN_HINTS = {
  date: ["תאריך עסקה", "תאריך", "date"],
  merchant: [
    "שם בית העסק",
    "בית עסק",
    "שם בית עסק",
    "תיאור",
    "merchant",
    "description",
    "libellé",
    "commerçant",
  ],
  amount: [
    "סכום חיוב",
    "סכום לחיוב",
    "סכום",
    "חובה",
    "amount",
    "montant",
    "debit",
    "débit",
  ],
  category: ["קטגוריה", "category", "catégorie"],
} as const;

/** An exact header match wins over a partial one (`תאריך` vs `תאריך ערך`). */
export function guessColumn(
  headers: string[],
  field: keyof typeof COLUMN_HINTS,
): number {
  const lower = headers.map((h) => h.toLowerCase().trim());
  for (const hint of COLUMN_HINTS[field]) {
    const exact = lower.indexOf(hint);
    if (exact !== -1) return exact;
    const i = lower.findIndex((h) => h.includes(hint));
    if (i !== -1) return i;
  }
  return -1;
}

/** A bank account statement (debit / credit / balance), not a card one. */
export function isBankStatement(headers: string[]): boolean {
  return headers.some((h) => /^(חובה|זכות|יתרה)$/.test(h.trim()));
}

/**
 * A bank line paying a card's monthly bill: its expenses come in with the
 * card statement, so importing it too would count them twice.
 */
const CARD_BILL_HINTS = [
  "מקס איט",
  "max it",
  "ישראכרט",
  "isracard",
  "ויזה כאל",
  "כאל-",
  "אמריקן אקספרס",
  "לאומי קארד",
  "דיינרס",
  "כרטיסי אשראי",
];
export function isCardBill(merchant: string): boolean {
  const text = merchant.toLowerCase();
  return CARD_BILL_HINTS.some((h) => text.includes(h));
}

/**
 * The default category a statement line most likely belongs to: from the
 * card company's own category (Max's קטגוריה column), else from words in the
 * description (bank lines). First match wins, so the order matters.
 */
const STATEMENT_CATEGORY_HINTS: [DefaultCategoryKey, string[]][] = [
  ["insurance", ["ביטוח", "חיים/בריאות", "insurance", "assurance"]],
  ["fuel", ["דלק", "אנרגיה", "fuel", "carburant"]],
  ["transport", ["תחבורה", "רכב", "חניה", "חניון", "transport"]],
  ["groceries", ["מזון", "סופרמרקט", "grocer", "aliment"]],
  ["restaurant", ["מסעדות", "קפה", "ברים", "restaurant"]],
  ["health", ["רפואה", "מרקחת", "בריאות", "health", "santé"]],
  ["clothing", ["אופנה", "ביגוד", "הנעלה", "fashion", "vêtement"]],
  ["electronics", ["מחשבים", "אלקטרוניקה", "electronic"]],
  ["housing", ["שכר דירה", "שכירות", "rent", "loyer"]],
  ["home", ["עיצוב הבית", "ריהוט", "home", "maison"]],
  ["government", ["עירייה", "עירית", "ממשלה", "מיסים", "government", "impôt"]],
  ["telecom", ["תקשורת", "סלולר", "telecom"]],
  ["books", ["ספרים", "דפוס", "עיתונ", "book", "livre"]],
  ["beauty", ["קוסמטיקה", "טיפוח", "beauty", "beauté"]],
  ["education", ["חינוך", "לימוד", "education"]],
  ["children", ["ילדים", "צעצועים", "children", "enfant"]],
  ["travel", ["תיירות", "טיסות", "מלונות", "נופש", "travel", "voyage"]],
  ["sport", ["ספורט", "sport"]],
  ["leisure", ["פנאי", "בילוי", "תרבות", "leisure", "loisir"]],
  ["pets", ["חיות", "pet"]],
  ["gifts", ["מתנות", "gift", "cadeau"]],
  ["donations", ["תרומות", "donation"]],
  ["bank", ["עמלת", "עמלה", "הלוואה", "הלואה", "bank fee", "frais bancaire"]],
  ["other", ["שונות"]],
];
export function statementCategory(
  ...texts: string[]
): DefaultCategoryKey | null {
  for (const raw of texts) {
    const text = raw.toLowerCase();
    if (!text.trim()) continue;
    for (const [key, hints] of STATEMENT_CATEGORY_HINTS) {
      if (hints.some((h) => text.includes(h))) return key;
    }
  }
  return null;
}

/** The existing transaction an imported line probably duplicates. */
export function findMatch(
  row: ImportRow,
  existing: Transaction[],
): Transaction | null {
  return (
    existing.find(
      (t) => t.date === row.date && Math.abs(t.amount - row.amount) <= 1,
    ) ?? null
  );
}

/** A CSV file → rows of cells (quotes, `,` / `;` / tab, detected). */
export function parseCsv(text: string): string[][] {
  const clean = text.replace(/^\uFEFF/, "");
  const firstLine = clean.split(/\r?\n/, 1)[0] ?? "";
  const delimiter = [",", ";", "\t"].reduce((best, d) =>
    firstLine.split(d).length > firstLine.split(best).length ? d : best,
  );
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i]!;
    if (quoted) {
      if (ch === '"' && clean[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === delimiter) {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && clean[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += ch;
  }
  if (cell || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => c.trim()));
}

/**
 * Statements often start with a few title lines: the header row is the first
 * one naming both a date and an amount column (else the first row).
 */
export function findHeaderRow(rows: unknown[][]): number {
  const i = rows.findIndex((row) => {
    const headers = row.map((c) => (typeof c === "string" ? c : ""));
    return (
      guessColumn(headers, "date") !== -1 &&
      guessColumn(headers, "amount") !== -1
    );
  });
  return Math.max(0, i);
}

// ---------------------------------------------------------------------------
// Goals

/** What a goal caps: all spending, one category, or one payment method. */
export const GOAL_SCOPES = ["total", "category", "method"] as const;
export type GoalScope = (typeof GOAL_SCOPES)[number];

export type Goal = {
  id: string;
  /** `YYYY-MM`. */
  month: string;
  scope: GoalScope;
  categoryId: string | null;
  method: Method | null;
  /** The most to spend, cents. */
  amount: number;
  name: string | null;
};

export type GoalInput = Omit<Goal, "id">;

export type GoalProgress = {
  spent: number;
  /** Negative once over. */
  remaining: number;
  /** What can still be spent per day, today included (current month only). */
  perDay: number | null;
  /** Days left in the month, today included (current month only). */
  daysLeft: number | null;
  /** Month-end spending at the current pace (current month only). */
  projection: number | null;
  state: BudgetState;
};

/** The transactions a goal counts — never one paid by someone else. */
export function goalMatches(goal: Goal, t: Transaction): boolean {
  if (monthOf(t.date) !== goal.month || !fromMyBudget(t)) return false;
  if (goal.scope === "category") return t.categoryId === goal.categoryId;
  if (goal.scope === "method") return t.method === goal.method;
  return true;
}

export function goalProgress(
  goal: Goal,
  transactions: Transaction[],
  day: string,
): GoalProgress {
  const spent = transactions
    .filter((t) => goalMatches(goal, t))
    .reduce((s, t) => s + t.amount, 0);
  const remaining = goal.amount - spent;
  const current = monthOf(day) === goal.month;
  const [y, m] = goal.month.split("-").map(Number) as [number, number];
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const daysLeft = current ? days - Number(day.slice(8, 10)) + 1 : null;
  return {
    spent,
    remaining,
    daysLeft,
    perDay:
      daysLeft === null ? null : Math.max(0, Math.floor(remaining / daysLeft)),
    projection: current ? projectMonth(spent, goal.month, day) : null,
    state: budgetState(spent, goal.amount),
  };
}

/**
 * The month's savings, derived (never stored): what the cash goal leaves once
 * every category goal is funded. It appears with the month's cash goal, so
 * it recurs every month that has one.
 */
export type SavingsGoal = {
  /** The cash goal (cents). */
  cash: number;
  /** All the month's category goals, summed (cents). */
  planned: number;
  /** What should be saved: `cash − planned` (negative = over-planned). */
  target: number;
  /**
   * What's saved so far: the cash goal minus the cash spent, minus what the
   * category goals still leave to spend (current / future month only — a
   * past month's unspent budget is saved), minus the cash put back (or to put
   * back) on the account for card payments. Overspending a category or paying
   * cash outside one eats into it.
   */
  saved: number;
  /** The month's card payments whose cash goes back to the account (cents). */
  toRepay: number;
};

export function savingsGoal(
  month: string,
  goals: Goal[],
  transactions: Transaction[],
  day: string,
): SavingsGoal | null {
  const inMonth = goals.filter((g) => g.month === month);
  const cashGoal = inMonth.find(
    (g) => g.scope === "method" && g.method === "cash",
  );
  if (!cashGoal) return null;
  const categoryGoals = inMonth.filter((g) => g.scope === "category");
  const planned = categoryGoals.reduce((sum, g) => sum + g.amount, 0);
  const spent = (goal: Goal) =>
    transactions
      .filter((t) => goalMatches(goal, t))
      .reduce((sum, t) => sum + t.amount, 0);
  const past = month < monthOf(day);
  const stillPlanned = past
    ? 0
    : categoryGoals.reduce(
        (sum, g) => sum + Math.max(0, g.amount - spent(g)),
        0,
      );
  // Not savings: that cash goes back to the account (put back or not yet).
  const toRepay = transactions
    .filter((t) => t.toRepay && monthOf(t.date) === month)
    .reduce((sum, t) => sum + t.amount, 0);
  return {
    cash: cashGoal.amount,
    planned,
    target: cashGoal.amount - planned,
    saved: cashGoal.amount - spent(cashGoal) - stillPlanned - toRepay,
    toRepay,
  };
}
