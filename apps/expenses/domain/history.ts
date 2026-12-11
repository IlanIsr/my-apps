/**
 * The modification history (FW-18 / SET-19, QA11-01/10/11): what an audit
 * entry changed, as typed values the screen renders through the privacy-aware
 * primitives. Pure and client-safe; the server runs it so only the presented
 * values reach the browser.
 *
 * - Every leaf of `before` / `after` is walked, at any depth (objects, arrays,
 *   maps keyed by identifiers): no value is ever shown as a JSON blob, so no
 *   figure can slip past the masking inside one.
 * - Numbers are always typed: `money` (agorot, masked at standard and
 *   strict), `qty` / `count` (masked at strict), `plain` (known non-financial
 *   settings: a day of month, a position), and `figure` for any number not
 *   known — masked as soon as privacy is on, never shown plainly by default.
 * - Technical metadata (the record's own id, timestamps, revisions, hashes)
 *   is set apart from business changes; secrets and the merge-preview
 *   fingerprint (`token`) are never presented. Audit rows are not modified.
 */

export type HistoryOrigin = "user" | "import" | "reconciliation" | "script" | "claude_cli" | "closing" | "restore";
export const HISTORY_ORIGINS: readonly HistoryOrigin[] = ["user", "import", "reconciliation", "script", "claude_cli", "closing", "restore"];

export type HistoryValue =
  | null
  | { k: "money"; v: number }
  | { k: "qty"; v: number }
  | { k: "count"; v: number }
  | { k: "figure"; v: number }
  | { k: "plain"; v: number }
  | { k: "bool"; v: boolean }
  | { k: "date"; v: string }
  | { k: "month"; v: string }
  | { k: "time"; v: string }
  | { k: "text"; v: string }
  | { k: "code"; v: string }
  | { k: "ref"; v: string }
  | { k: "id"; v: string }
  | { k: "hash"; v: string };

export interface HistoryChange {
  /** Field path: keys, `#n` for the n-th element of a list, `@abcd` for an entry of a map keyed by identifier. */
  path: string[];
  before: HistoryValue;
  after: HistoryValue;
}

export interface PresentedChanges {
  changes: HistoryChange[];
  technical: HistoryChange[];
  /** Changes not listed (beyond the caps). */
  omitted: number;
}

/** Never presented: secrets, delivery keys, owner, and the merge-preview fingerprint (QA11-10). */
const OMIT = new Set(["token", "tokenHash", "tokenExpiresAt", "idempotencyKey", "ownerId", "owner_id", "password", "secret", "apiKey"]);
/** Technical metadata: shown apart, under « technical details ». */
const TECHNICAL = new Set(["id", "createdAt", "updatedAt", "finalizedAt", "resolvedAt", "sendingAt", "lockedUntil", "position", "revision", "envelopeRevision", "nameKey", "clientKey", "sha", "sha256", "htmlSha256", "pdfSha256", "bytes", "supersededById", "correctsId", "sessionId", "key", "v",
  // the parent's own identifier repeated in its lines (an allocation's transaction, a version's budget…)
  "transactionId", "budgetId", "batchId", "lineId", "settlementId", "closingVersionId", "reportVersionId", "ruleId", "goalId"]);
const HASH = /^(sha|sha256|\w+Sha256)$/;
/** Amounts in agorot. */
const MONEY_KEYS = new Set(["amount", "total", "declaredTotal", "allocatedTotal", "globalDiscount", "discount", "unitPrice", "price", "pricePerLiter", "balance", "initialPrincipal", "principal", "interest", "fees", "fee", "monthlyPayment", "allocation", "cashRounding", "minSaving", "oneOffThreshold", "expected", "before", "after", "limit", "deficit", "surplus", "rest", "outstanding", "spent", "budgeted", "paid", "remaining"]);
const MONEY_NAME = /(amount|total|balance|principal|interest|fees?|price|payment|discount|rounding|allocation|budgeted|saving|threshold|deficit|surplus|outstanding|spent|limit|remaining)$/i;
/** Counts of records (strict-masked). */
const COUNT_KEYS = new Set(["rows", "count", "items", "transactions", "receipts", "receiptLines", "products", "views", "favorites", "budgets", "envelopes", "allocations", "merchantDefaults", "sharedTransactions", "importRules", "matched", "created", "ignored", "already", "later", "undecided", "bills", "billsNew", "occurrences", "historyKept", "pages", "n", "lines", "installments", "months"]);
/** Known non-financial numbers (settings, calendar days). */
const PLAIN_KEYS = new Set(["position", "revision", "envelopeRevision", "day", "debitDay", "paymentDay", "every", "horizon", "maxAgeDays", "maxStores", "minMonths", "priceRecentDays", "priceVerifyDays", "balanceAttentionDays", "balanceUnreliableDays", "attempt", "attempts", "maxAttempts", "v", "bytes", "decimals", "last4", "numberLast4"]);
/** Codes of closed vocabularies (translated on screen when known). */
const CODE_KEYS = new Set(["kind", "method", "funding", "status", "pace", "type", "mode", "situation", "outcome", "source", "scope", "theme", "density", "locale", "period", "perspective", "sort", "group", "scenario", "frequency", "unit", "fixedVariable", "deficitPolicy", "surplusPolicy", "debitType", "commitmentType", "fromKind", "toKind", "paymentKind", "visual", "measure", "dimension", "quality", "resolution", "how", "eyeLevel", "active", "partial", "compare", "range", "anchor", "payer", "payment", "contentUnit", "aisle", "receiptKind", "state", "choice"]);
/** References to other records: resolved to their names on the server when possible. */
const isRefKey = (k: string) => (k.endsWith("Id") && k !== "id") || k.endsWith("Ids") || k === "into" || k === "report";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const MONTH = /^\d{4}-\d{2}$/;
const TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;
const INT = /^-?\d+$/;
const MAX_TEXT = 157;
const MAX_DEPTH = 10;
const MAX_CHANGES = 60;
const MAX_TECHNICAL = 20;

const short = (id: string) => `…${id.slice(-4)}`;
const cut = (s: string) => (s.length > MAX_TEXT ? `${s.slice(0, MAX_TEXT)}…` : s);

export interface PresentOptions {
  /** Names of referenced records (category, merchant, account…), by id. */
  names?: ReadonlyMap<string, string>;
}

/** The key a leaf is classified by: the last named key of its path (not an index or a map entry). */
const nameOf = (path: string[]) => [...path].reverse().find((s) => !s.startsWith("#") && !s.startsWith("@")) ?? "";

function numberValue(key: string, n: number): HistoryValue {
  if (MONEY_KEYS.has(key) || MONEY_NAME.test(key)) return { k: "money", v: n };
  if (/Milli$/.test(key)) return { k: "qty", v: n };
  if (COUNT_KEYS.has(key)) return { k: "count", v: n };
  if (PLAIN_KEYS.has(key)) return { k: "plain", v: n };
  return { k: "figure", v: n };
}

function leafValue(key: string, v: unknown, opts: PresentOptions): HistoryValue {
  if (v === null || v === undefined) return null;
  if (typeof v === "boolean") return { k: "bool", v };
  if (typeof v === "number") return Number.isFinite(v) ? numberValue(key, v) : null;
  const s = String(v);
  if (HASH.test(key)) return { k: "hash", v: s.slice(0, 12) };
  if (isRefKey(key)) {
    const name = opts.names?.get(s);
    return name !== undefined ? { k: "ref", v: cut(name) } : { k: "id", v: short(s) };
  }
  if (UUID.test(s)) return { k: "id", v: short(s) };
  if (INT.test(s) && s.length <= 15 && !PLAIN_KEYS.has(key) && !CODE_KEYS.has(key)) return numberValue(key, Number(s));
  if (DATE.test(s)) return { k: "date", v: s };
  if (MONTH.test(s)) return { k: "month", v: s };
  if (TIME.test(s)) return { k: "time", v: s };
  if (CODE_KEYS.has(key) && /^[a-z][a-z0-9_:-]{0,40}$/.test(s)) return { k: "code", v: s };
  return { k: "text", v: cut(s) };
}

/** Flattens a value to its leaves: path → typed value. Lists of plain strings become one readable value. */
function walk(v: unknown, path: string[], depth: number, out: Map<string, { path: string[]; value: HistoryValue }>, opts: PresentOptions, skipped: { n: number }) {
  const key = nameOf(path);
  if (path.length && OMIT.has(key)) return;
  if (v !== null && typeof v === "object") {
    if (depth >= MAX_DEPTH) {
      skipped.n++;
      return;
    }
    if (Array.isArray(v)) {
      if (v.every((x) => typeof x === "string") && !isRefKey(key)) {
        out.set(path.join("/"), { path, value: v.length ? { k: CODE_KEYS.has(key) ? "code" : "text", v: cut(v.join(", ")) } : null });
        return;
      }
      v.forEach((x, i) => walk(x, [...path, `#${i + 1}`], depth + 1, out, opts, skipped));
      if (!v.length) out.set(path.join("/"), { path, value: null });
      return;
    }
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      if (OMIT.has(k)) continue;
      walk(x, [...path, UUID.test(k) ? `@${k.slice(-4)}` : k], depth + 1, out, opts, skipped);
    }
    return;
  }
  if (!path.length) return;
  out.set(path.join("/"), { path, value: leafValue(key, v, opts) });
}

const same = (a: HistoryValue, b: HistoryValue) => JSON.stringify(a) === JSON.stringify(b);

/** What changed between `before` and `after`, typed for the privacy-aware display. */
export function presentChanges(before: unknown, after: unknown, opts: PresentOptions = {}): PresentedChanges {
  const skipped = { n: 0 };
  const b = new Map<string, { path: string[]; value: HistoryValue }>();
  const a = new Map<string, { path: string[]; value: HistoryValue }>();
  walk(before, [], 0, b, opts, skipped);
  walk(after, [], 0, a, opts, skipped);
  const changes: HistoryChange[] = [];
  const technical: HistoryChange[] = [];
  let omitted = skipped.n;
  for (const k of [...new Set([...b.keys(), ...a.keys()])]) {
    const x = b.get(k)?.value ?? null;
    const y = a.get(k)?.value ?? null;
    if (same(x, y)) continue;
    const path = (a.get(k) ?? b.get(k))!.path;
    const tech = TECHNICAL.has(path.at(-1)!);
    const list = tech ? technical : changes;
    if (list.length >= (tech ? MAX_TECHNICAL : MAX_CHANGES)) {
      omitted++;
      continue;
    }
    list.push({ path, before: x, after: y });
  }
  return { changes, technical, omitted };
}

/** Identifiers referenced by an entry (to resolve to names): values under `*Id` / `*Ids` / `into` keys. */
export function referencedIds(...values: unknown[]): string[] {
  const out = new Set<string>();
  const visit = (v: unknown, key: string, depth: number) => {
    if (depth > MAX_DEPTH || v === null || v === undefined) return;
    if (typeof v === "string") {
      if (isRefKey(key) && UUID.test(v)) out.add(v);
      return;
    }
    if (Array.isArray(v)) return v.forEach((x) => visit(x, key, depth + 1));
    if (typeof v === "object") for (const [k, x] of Object.entries(v as Record<string, unknown>)) visit(x, k, depth + 1);
  };
  values.forEach((v) => visit(v, "", 0));
  return [...out];
}
