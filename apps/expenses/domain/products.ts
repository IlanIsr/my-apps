/**
 * Product identity helpers (spec §16.4–16.6). Client-safe, pure.
 *
 * Duplicate detection keeps the legacy detector (alike names: token Jaccard,
 * token containment, edit distance; threshold 0.7) and adds the barcode rule:
 * the same barcode on two products is always suggested. Suggestions only —
 * merging is an explicit, previewed decision; a rejected pair is remembered.
 * Products declared equivalent (same group) are distinct by the user's own
 * statement and never suggested; two different barcodes are never suggested.
 */

import { nameKey } from "./references";

export interface ProductLite {
  id: string;
  name: string;
  barcodes: string[];
  groupId: string | null;
}

export const productPairKey = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);

const tokens = (name: string) => new Set(nameKey(name).split(" ").filter(Boolean));

function distance(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) row[j] = Math.min(prev[j]! + 1, row[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = row;
  }
  return prev[b.length]!;
}

/** 0..1 — how alike two product names look (legacy rule). */
export function nameSimilarity(a: string, b: string): number {
  const x = nameKey(a);
  const y = nameKey(b);
  if (!x || !y) return 0;
  if (x === y) return 1;
  const ta = tokens(a);
  const tb = tokens(b);
  const common = [...ta].filter((t) => tb.has(t)).length;
  const jaccard = common / (ta.size + tb.size - common || 1);
  const contained = common / (Math.min(ta.size, tb.size) || 1);
  const edit = 1 - distance(x, y) / Math.max(x.length, y.length);
  return Math.max(jaccard, edit, contained === 1 ? 0.75 : 0);
}

export const DUPLICATE_THRESHOLD = 0.7;

export interface ProductDuplicate {
  /** Suggested to keep (first in the given order) and to merge into it. */
  keepId: string;
  dropId: string;
  score: number;
  reason: "barcode" | "name";
}

export function productDuplicates(products: readonly ProductLite[], rejected: ReadonlySet<string>, threshold = DUPLICATE_THRESHOLD): ProductDuplicate[] {
  const out: ProductDuplicate[] = [];
  for (let i = 0; i < products.length; i++) {
    for (let j = i + 1; j < products.length; j++) {
      const a = products[i]!;
      const b = products[j]!;
      if (rejected.has(productPairKey(a.id, b.id))) continue;
      if (a.groupId && a.groupId === b.groupId) continue;
      if (a.barcodes.some((c) => b.barcodes.includes(c))) {
        out.push({ keepId: a.id, dropId: b.id, score: 1, reason: "barcode" });
        continue;
      }
      if (a.barcodes.length && b.barcodes.length) continue;
      const score = nameSimilarity(a.name, b.name);
      if (score >= threshold) out.push({ keepId: a.id, dropId: b.id, score, reason: "name" });
    }
  }
  return out.sort((x, y) => y.score - x.score || x.keepId.localeCompare(y.keepId) || x.dropId.localeCompare(y.dropId));
}

/** A product's shelf (fixed list, legacy) — independent of its expense category. */
export const AISLES = ["produce", "dairy", "meat", "fish", "bakery", "pantry", "frozen", "snacks", "drinks", "hygiene", "cleaning", "household", "other"] as const;
export type Aisle = (typeof AISLES)[number];

export const AISLE_ICON: Record<Aisle, string> = {
  produce: "🥦",
  dairy: "🥛",
  meat: "🥩",
  fish: "🐟",
  bakery: "🥖",
  pantry: "🥫",
  frozen: "🧊",
  snacks: "🍫",
  drinks: "🥤",
  hygiene: "🧴",
  cleaning: "🧽",
  household: "🧻",
  other: "📦",
};
