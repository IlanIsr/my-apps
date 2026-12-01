/**
 * Probable duplicate merchants and stores (design: Settings › Commerçants,
 * « Doublons possibles »). Client-safe, pure, deterministic. Suggestions only:
 * the user merges explicitly or dismisses the pair (remembered).
 *
 * Rules (prototype `merchDupes`):
 * - merchants: normalised names of 3+ characters; one contains the other
 *   (`names`), or they share an alias (`alias`), or an alias of one contains
 *   the other's name (`aliasName`);
 * - stores: two active physical stores of one merchant at the same
 *   normalised address (`address`).
 */

import { nameKey } from "./references";

export type DuplicateReason = "names" | "alias" | "aliasName" | "address";

export interface DuplicateSuggestion {
  entity: "merchant" | "store";
  /** Kept (first by name) and candidate for merging into it. */
  aId: string;
  bId: string;
  reason: DuplicateReason;
}

const compact = (s: string) => nameKey(s).replace(/ /g, "");

export function pairKey(entity: string, x: string, y: string): string {
  return x < y ? `${entity}|${x}|${y}` : `${entity}|${y}|${x}`;
}

export function merchantDuplicates(
  merchants: readonly { id: string; name: string; aliases: readonly string[]; archived: boolean }[],
  stores: readonly { id: string; merchantId: string; name: string; address: string | null; kind: "physical" | "online"; archived: boolean }[],
  dismissed: ReadonlySet<string>,
): DuplicateSuggestion[] {
  const out: DuplicateSuggestion[] = [];
  const active = merchants.filter((m) => !m.archived).sort((a, b) => a.name.localeCompare(b.name) || (a.id < b.id ? -1 : 1));
  for (let i = 0; i < active.length; i++) {
    for (let j = i + 1; j < active.length; j++) {
      const a = active[i]!;
      const b = active[j]!;
      const na = compact(a.name);
      const nb = compact(b.name);
      if (na.length < 3 || nb.length < 3) continue;
      const al = (x: typeof a) => x.aliases.map(compact).filter((v) => v.length >= 3);
      const reason: DuplicateReason | null =
        na.includes(nb) || nb.includes(na)
          ? "names"
          : al(a).some((x) => al(b).includes(x))
            ? "alias"
            : al(a).some((x) => x.includes(nb)) || al(b).some((x) => x.includes(na))
              ? "aliasName"
              : null;
      if (reason && !dismissed.has(pairKey("merchant", a.id, b.id))) out.push({ entity: "merchant", aId: a.id, bId: b.id, reason });
    }
  }
  const physical = stores
    .filter((s) => !s.archived && s.kind === "physical" && s.address && compact(s.address))
    .sort((a, b) => a.name.localeCompare(b.name) || (a.id < b.id ? -1 : 1));
  for (let i = 0; i < physical.length; i++) {
    for (let j = i + 1; j < physical.length; j++) {
      const a = physical[i]!;
      const b = physical[j]!;
      if (a.merchantId === b.merchantId && compact(a.address!) === compact(b.address!) && !dismissed.has(pairKey("store", a.id, b.id))) {
        out.push({ entity: "store", aId: a.id, bId: b.id, reason: "address" });
      }
    }
  }
  return out;
}
