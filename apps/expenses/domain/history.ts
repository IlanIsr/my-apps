/**
 * The modification history (FW-18 / SET-19): what an audit entry changed,
 * field by field — before → after — with money fields marked so the screen
 * shows them through the privacy-aware amount (masked at the standard and
 * strict levels). Pure and client-safe.
 */

export type HistoryOrigin = "user" | "import" | "reconciliation" | "script" | "claude_cli" | "closing" | "restore";
export const HISTORY_ORIGINS: readonly HistoryOrigin[] = ["user", "import", "reconciliation", "script", "claude_cli", "closing", "restore"];

export interface FieldChange {
  field: string;
  before: string | number | boolean | null;
  after: string | number | boolean | null;
  /** An amount in agorot: shown through the privacy-aware amount. */
  money: boolean;
}

/** Fields that hold money (agorot) in the audited records. */
const MONEY = /(^|_)(amount|total|balance|outstanding|principal|interest|fees|budget|allocation|monthly_?payment|monthlyPayment|price|declared|spent|before|after|limit|deficit|surplus|rest)$|Amount$|Total$|Balance$|Payment$|Price$/i;
/** Never shown: identifiers already named by the entry, technical stamps. */
const HIDDEN = new Set(["id", "ownerId", "owner_id", "createdAt", "updatedAt", "revision", "sessionId"]);

const scalar = (v: unknown): FieldChange["before"] => {
  if (v === undefined || v === null) return null;
  if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") return v;
  const json = JSON.stringify(v);
  return json.length > 120 ? `${json.slice(0, 117)}…` : json;
};

/** Plain objects flattened (two levels: `transaction.amount`); arrays and deeper values stay whole. */
function flatten(v: unknown, prefix = "", depth = 0, out: Record<string, unknown> = {}): Record<string, unknown> {
  if (!v || typeof v !== "object" || Array.isArray(v)) return out;
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
    if (HIDDEN.has(k)) continue;
    const key = prefix ? `${prefix}.${k}` : k;
    if (x && typeof x === "object" && !Array.isArray(x) && depth < 1) flatten(x, key, depth + 1, out);
    else out[key] = x;
  }
  return out;
}

/** The fields that differ between `before` and `after`, at most `max`, money marked. */
export function changesOf(before: unknown, after: unknown, max = 12): FieldChange[] {
  const b = flatten(before);
  const a = flatten(after);
  const out: FieldChange[] = [];
  for (const k of [...new Set([...Object.keys(b), ...Object.keys(a)])]) {
    const x = scalar(b[k]);
    const y = scalar(a[k]);
    if (x === y) continue;
    const last = k.split(".").pop()!;
    const numeric = (x === null || typeof x === "number") && (y === null || typeof y === "number") && (x !== null || y !== null);
    out.push({ field: k, before: x, after: y, money: numeric && MONEY.test(last) });
    if (out.length >= max) break;
  }
  return out;
}
