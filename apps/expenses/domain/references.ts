/**
 * Reference data rules: default categories, name keys. Client-safe, pure.
 */

/** Case / accent / spacing / punctuation-insensitive key for matching names and aliases. */
export function nameKey(name: string): string {
  return name
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export interface DefaultCategory {
  key: string;
  /** Lucide icon name. */
  icon: string;
  kind: "expense" | "income";
  fixedVariable?: "fixed" | "variable";
}

/**
 * Categories every new user starts with (translated by key until renamed).
 * The expense keys are the legacy defaults, so a restored legacy category
 * keeps its key; `financial_fees` receives loan interest and fees.
 */
export const DEFAULT_CATEGORIES: readonly DefaultCategory[] = [
  { key: "groceries", icon: "shopping-cart", kind: "expense", fixedVariable: "variable" },
  { key: "restaurant", icon: "utensils", kind: "expense", fixedVariable: "variable" },
  { key: "transport", icon: "bus", kind: "expense", fixedVariable: "variable" },
  { key: "fuel", icon: "fuel", kind: "expense", fixedVariable: "variable" },
  { key: "housing", icon: "house", kind: "expense", fixedVariable: "fixed" },
  { key: "home", icon: "sofa", kind: "expense", fixedVariable: "variable" },
  { key: "government", icon: "landmark", kind: "expense", fixedVariable: "fixed" },
  { key: "insurance", icon: "shield", kind: "expense", fixedVariable: "fixed" },
  { key: "telecom", icon: "smartphone", kind: "expense", fixedVariable: "fixed" },
  { key: "health", icon: "pill", kind: "expense", fixedVariable: "variable" },
  { key: "beauty", icon: "scissors", kind: "expense", fixedVariable: "variable" },
  { key: "clothing", icon: "shirt", kind: "expense", fixedVariable: "variable" },
  { key: "electronics", icon: "plug", kind: "expense", fixedVariable: "variable" },
  // P-6 (12.7): added after the first users were seeded — `addDefaultCategory` gives it to an existing user
  { key: "appliances", icon: "washing-machine", kind: "expense", fixedVariable: "variable" },
  { key: "children", icon: "baby", kind: "expense", fixedVariable: "variable" },
  { key: "education", icon: "graduation-cap", kind: "expense", fixedVariable: "fixed" },
  { key: "books", icon: "book-open", kind: "expense", fixedVariable: "variable" },
  { key: "leisure", icon: "party-popper", kind: "expense", fixedVariable: "variable" },
  { key: "sport", icon: "dumbbell", kind: "expense", fixedVariable: "variable" },
  { key: "travel", icon: "plane", kind: "expense", fixedVariable: "variable" },
  { key: "subscriptions", icon: "repeat", kind: "expense", fixedVariable: "fixed" },
  { key: "gifts", icon: "gift", kind: "expense", fixedVariable: "variable" },
  { key: "donations", icon: "hand-heart", kind: "expense", fixedVariable: "variable" },
  { key: "pets", icon: "paw-print", kind: "expense", fixedVariable: "variable" },
  { key: "bank", icon: "banknote", kind: "expense", fixedVariable: "fixed" },
  { key: "financial_fees", icon: "percent", kind: "expense", fixedVariable: "fixed" },
  { key: "other", icon: "package", kind: "expense", fixedVariable: "variable" },
  { key: "salary", icon: "briefcase", kind: "income", fixedVariable: "fixed" },
  { key: "benefits", icon: "hand-coins", kind: "income", fixedVariable: "fixed" },
  { key: "other_income", icon: "circle-plus", kind: "income", fixedVariable: "variable" },
];

export const MAX_CATEGORY_DEPTH = 2;
