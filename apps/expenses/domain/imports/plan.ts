/**
 * Import planning (spec §20.4–20.5, §21, DECISIONS D-018). Client-safe,
 * pure, deterministic: given the parsed lines of one statement and a
 * snapshot of the owner's ledger, decide for each line what it most
 * probably is — never what it certainly is: matches are proposals the user
 * confirms, ambiguities need a choice, unknown movements need a review.
 *
 * - Identity of a line: its source (account or card) + a fingerprint (the
 *   statement's reference when it gives one, else date + amount + normalised
 *   description + instalment) + its occurrence among identical lines of the
 *   file. Re-imports and overlapping statements find their lines « already »
 *   imported; two genuinely identical purchases stay two lines.
 * - Equal date and amount never prove identity: a match is proposed only
 *   with merchant evidence (alias or name), otherwise the candidates are
 *   shown as ambiguous. Identical lines are paired with identical candidates
 *   in a stable order. A rejected (line, transaction) pair is never proposed
 *   again.
 * - Deferred cards: a bank debit paying a card bill matches the bill (an
 *   expected `card_settlement` created from the card statement) or becomes a
 *   new bill, with the card's pending purchases proposed for attachment —
 *   never a second expense.
 */

import { type IsoDate, daysBetween } from "../dates";
import { type Agorot } from "../money";
import { nameKey } from "../references";
import type { SourceKind, StatementLine } from "./parse";

export interface PlanSource {
  kind: SourceKind;
  /** `acc:<id>` or `card:<id>`: the identity space of the statement's lines. */
  key: string;
  /** The bank account, or the card's account. */
  accountId: string;
  cardId: string | null;
  /** A card whose purchases are paid by a monthly bill. */
  deferred: boolean;
}

export interface LedgerSettlement {
  id: string;
  date: IsoDate | null;
  amount: Agorot;
  status: "confirmed" | "expected";
  accountId: string | null;
  viaCardBillId: string | null;
  /** Already linked to a statement line. */
  reconciled: boolean;
}

export interface LedgerTx {
  id: string;
  revision: number;
  kind: string;
  funding: "personal" | "third_party";
  date: IsoDate;
  amount: Agorot;
  merchantId: string | null;
  cardId: string | null;
  accountId: string | null;
  counterAccountId: string | null;
  commitmentType: string | null;
  /** Payer / payee of an operation without merchant (income, transfer, loan, debt). */
  counterparty?: string | null;
  /** The transaction itself is linked to a statement line (card statements). */
  reconciled: boolean;
  settlements: LedgerSettlement[];
}

export const LINE_KINDS = ["purchase", "refund", "installment", "card_bill", "expense", "fee", "income", "reimbursement", "transfer", "loan", "unknown"] as const;
export type LineKind = (typeof LINE_KINDS)[number];

export interface ImportRule {
  id: string;
  /** Normalised text the description must contain. */
  pattern: string;
  /** null = any statement. */
  sourceKind: SourceKind | null;
  kind: LineKind | null;
  merchantId: string | null;
  categoryId: string | null;
  enabled: boolean;
}

export interface OpenOccurrence {
  ruleId: string;
  dueDate: IsoDate;
  amount: Agorot;
  name: string;
  kind: "expense" | "income" | "loan_pay" | "debt_pay" | "recv_pay";
  accountId: string | null;
  cardId: string | null;
}

export interface PlanInput {
  source: PlanSource;
  lines: StatementLine[];
  ledger: LedgerTx[];
  /**
   * `fingerprint#occurrence` of lines already applied from this source, with
   * the period of the statement that applied them and whether the identity
   * came from a statement reference.
   */
  applied: ReadonlyMap<string, AppliedLine> | ReadonlySet<string>;
  /** `fingerprint#rank` of lines applied from statements of this very period (the same cut): always « already ». */
  sameCut?: ReadonlySet<string>;
  /** The period this statement covers (confirmed at step 3). */
  period?: { from: IsoDate; to: IsoDate } | null;
  /** `fingerprint#occurrence` of lines applied earlier as « later » (to process again). */
  deferred?: ReadonlySet<string>;
  /** `fingerprint#occurrence|transactionId` the user rejected. */
  rejected: ReadonlySet<string>;
  merchants: { merchantId: string; keys: string[] }[];
  rules: ImportRule[];
  occurrences: OpenOccurrence[];
  /** Deferred cards and the account their bills are debited from. */
  deferredCards: { cardId: string; accountId: string }[];
}

export interface AppliedLine {
  from: IsoDate | null;
  to: IsoDate | null;
  /** The identity was the statement's own reference (reliable). */
  reference: boolean;
}

/**
 * `duplicate` = the same identity was imported before but cannot be relied on
 * (no statement reference, on a boundary day of either statement where a
 * partial export may hold other identical purchases): the user says whether
 * it is the same line or another transaction — never suppressed silently.
 */
export type LineStatus = "already" | "duplicate" | "match" | "ambiguous" | "new" | "bill" | "bill-new" | "occurrence" | "review";

export interface Candidate {
  transactionId: string;
  settlementId: string | null;
  revision: number;
  score: number;
  strong: boolean;
  /**
   * `alias` = the merchant recognised; `counterparty` = the payer / payee named in
   * the description; `nature` = an operation without merchant whose nature
   * fits (own-account transfer, loan or debt payment) the same or next day.
   */
  evidence: { amount: "equal" | "different"; dateDays: number; merchant: "alias" | "counterparty" | "nature" | "none" | "other" };
  /** Bill amount − debited amount, when they differ. */
  difference?: Agorot;
}

export interface Proposal {
  transactionId?: string;
  settlementId?: string | null;
  occurrence?: { ruleId: string; dueDate: IsoDate };
  /** bill-new: the card whose bill this debit pays. */
  cardId?: string;
  /** bill-new: pending purchases of that card proposed for attachment. */
  attach?: string[];
  /** A refund's original purchase: an existing transaction, or another line of this statement. */
  linkedTo?: string;
  linkedToRow?: number;
}

export interface PlannedLine {
  line: StatementLine;
  fingerprint: string;
  occurrence: number;
  kind: LineKind;
  ruleId: string | null;
  merchantId: string | null;
  categoryId: string | null;
  status: LineStatus;
  /** Why a line needs a review: unknown kind, missing counter account, unknown instalment plan, card to choose. */
  reason: "kind" | "counter-account" | "commitment" | "installment-plan" | "card" | "original" | null;
  candidates: Candidate[];
  proposal: Proposal;
  /** Refunds: the purchases it may refund (a refund is always linked to its original, D-001). */
  originals: { transactionId?: string; row?: number; date: IsoDate; amount: Agorot }[];
  /** Applied earlier as « later »: processing it now replaces that pending line. */
  deferredBefore: boolean;
}

function appliedInfo(applied: PlanInput["applied"], key: string): AppliedLine | null {
  if (applied instanceof Map) return applied.get(key) ?? null;
  return (applied as ReadonlySet<string>).has(key) ? { from: null, to: null, reference: false } : null;
}

/** FNV-1a, two 32-bit lanes → 16 hex characters: compact and deterministic. */
function hash(text: string): string {
  let a = 0x811c9dc5;
  let b = 0x01000193 ^ 0x5bd1e995;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193) >>> 0;
    b = Math.imul(b ^ c, 0x5bd1e995) >>> 0;
  }
  return a.toString(16).padStart(8, "0") + b.toString(16).padStart(8, "0");
}

export function fingerprintOf(sourceKey: string, l: StatementLine): string {
  const ref = l.reference.trim().replace(/\s+/g, "");
  const inst = l.installment ? `${l.installment.k}/${l.installment.n}` : "";
  return hash(ref ? `${sourceKey}|ref:${ref}|${l.date}|${l.amount}` : `${sourceKey}|${l.date}|${l.amount}|${nameKey(l.description)}|${inst}`);
}

/** Each line with its fingerprint and its rank among identical lines (in file order). */
export function withOccurrences(sourceKey: string, lines: readonly StatementLine[]) {
  const seen = new Map<string, number>();
  return lines.map((line) => {
    const fingerprint = fingerprintOf(sourceKey, line);
    const occurrence = seen.get(fingerprint) ?? 0;
    seen.set(fingerprint, occurrence + 1);
    return { line, fingerprint, occurrence };
  });
}

/** Statement descriptions that pay a card's monthly bill (legacy list, kept). */
const CARD_BILL = /מקס איט|max it|ישראכרט|isracard|ויזה כאל|כאל-|cal visa|אמריקן אקספרס|american express|לאומי קארד|leumi card|דיינרס|diners|כרטיסי אשראי/i;
const FEE = /עמלת|עמלה|דמי ניהול|frais bancaires|bank fee/i;

function classify(l: StatementLine, source: PlanSource, rules: readonly ImportRule[]): { kind: LineKind; rule: ImportRule | null } {
  const key = nameKey(`${l.description} ${l.details}`);
  // explicit rules: source-specific first, then the longest (most specific) pattern, then the oldest id
  const rule =
    rules
      .filter((r) => r.enabled && r.pattern && key.includes(r.pattern) && (r.sourceKind === null || r.sourceKind === source.kind))
      .sort((a, b) => Number(b.sourceKind !== null) - Number(a.sourceKind !== null) || b.pattern.length - a.pattern.length || a.id.localeCompare(b.id))[0] ?? null;
  if (rule?.kind) return { kind: rule.kind, rule };
  if (source.kind === "card") {
    if (l.installment && l.amount < 0) return { kind: "installment", rule };
    return { kind: l.amount < 0 ? "purchase" : "refund", rule };
  }
  if (l.amount < 0 && CARD_BILL.test(l.description)) return { kind: "card_bill", rule };
  if (l.amount < 0 && FEE.test(l.description)) return { kind: "fee", rule };
  // a bank credit's nature is never guessed (income, refund, transfer, loan…): reviewed
  return { kind: l.amount < 0 ? "expense" : "unknown", rule };
}

const OUT_KINDS = new Set(["expense", "repayment", "lending", "transfer", "card_settlement"]);
const IN_KINDS = new Set(["income", "refund", "reimbursement", "borrowing", "collection", "transfer"]);

function merchantOf(description: string, merchants: PlanInput["merchants"]): string | null {
  const key = nameKey(description);
  let best: { id: string; len: number } | null = null;
  for (const m of merchants) {
    for (const k of m.keys) {
      if (k.length >= 3 && key.includes(k) && (!best || k.length > best.len || (k.length === best.len && m.merchantId < best.id))) best = { id: m.merchantId, len: k.length };
    }
  }
  return best?.id ?? null;
}

const days = (a: IsoDate, b: IsoDate) => Math.abs(daysBetween(a, b));

function score(dateDays: number, merchant: Candidate["evidence"]["merchant"]) {
  return (dateDays === 0 ? 3 : dateDays <= 1 ? 2 : 1) + (merchant === "alias" || merchant === "counterparty" ? 3 : merchant === "nature" ? 2 : merchant === "other" ? -3 : 0);
}

const NATURE_KINDS = new Set(["transfer", "repayment", "borrowing", "lending", "collection"]);

/**
 * Evidence for operations without a merchant (D-019): the counterparty named
 * in the description, or — for own-account transfers and loan / debt
 * payments — their nature with the same or next day.
 */
function natureEvidence(t: LedgerTx, l: StatementLine, dateDays: number): Candidate["evidence"]["merchant"] | null {
  if (t.merchantId) return null;
  const cp = t.counterparty ? nameKey(t.counterparty) : "";
  if (cp.length >= 3 && nameKey(`${l.description} ${l.details}`).includes(cp)) return "counterparty";
  if (NATURE_KINDS.has(t.kind) && dateDays <= 1) return "nature";
  return null;
}

/**
 * Whether the user may reconcile a line with a transaction chosen by hand,
 * outside the suggestion criteria (date window, merchant evidence): same
 * source, compatible direction and nature, same amount, personal funding, not
 * reconciled yet. Bills: an unreconciled bill of the account, any amount
 * (the difference stays visible).
 */
/**
 * QA-FINAL-02: whether an operation can be reconciled with a statement line — only when a personal movement a statement
 * can show exists (a settlement on an account statements are imported for, or paid through a card bill) and no line
 * reconciles it yet. A purchase paid by another person has no personal movement: never. A mixed payment: its card part.
 * The matching itself refuses the same cases (`txCandidates`, `manualMatchAllowed`).
 */
export function statementReconcilable(
  op: { kind: string; funding: "personal" | "third_party"; reconciled: boolean; settlements: readonly { accountId: string | null; viaCardBill: boolean }[] },
  statementAccounts: ReadonlySet<string>,
): boolean {
  if (op.funding !== "personal" || op.reconciled || op.kind === "card_settlement") return false;
  return op.settlements.some((s) => s.viaCardBill || (s.accountId !== null && statementAccounts.has(s.accountId)));
}

/** P-5: a part paid otherwise (wallet, meal card) — a settlement on another account than the purchase's source. */
const paidOtherwise = (t: LedgerTx, s: LedgerSettlement) => !s.viaCardBillId && !!s.accountId && !!t.accountId && s.accountId !== t.accountId;
/** What the card itself paid of a purchase: its amount less any part paid otherwise. */
export const cardPart = (t: LedgerTx): Agorot => t.amount - t.settlements.filter((s) => paidOtherwise(t, s)).reduce((a, s) => a + s.amount, 0);

export function manualMatchAllowed(l: StatementLine, kind: LineKind, t: LedgerTx, settlementId: string | null, source: PlanSource): boolean {
  if (t.funding !== "personal") return false;
  const abs = Math.abs(l.amount);
  if (kind === "card_bill") {
    const s = t.settlements[0];
    return t.kind === "card_settlement" && t.accountId === source.accountId && !!s && s.id === settlementId && !s.reconciled;
  }
  if (t.kind === "card_settlement") return false;
  if (source.kind === "card") {
    if (t.cardId !== source.cardId) return false;
    // an instalment purchase is reconciled instalment by instalment: an earlier statement line on another instalment does not close it
    if (kind === "installment") return t.commitmentType === "installment" && t.settlements.some((s) => s.id === settlementId && !s.reconciled && s.amount === abs);
    if (t.reconciled) return false;
    return cardPart(t) === abs && (l.amount < 0 ? t.kind === "expense" : t.kind === "refund" || t.kind === "reimbursement");
  }
  const s = t.settlements.find((x) => x.id === settlementId);
  if (!s || s.reconciled || s.viaCardBillId || s.accountId !== source.accountId || s.amount !== abs) return false;
  const leg = t.kind !== "transfer" ? (OUT_KINDS.has(t.kind) ? "out" : IN_KINDS.has(t.kind) ? "in" : null) : s.accountId === t.accountId ? "out" : "in";
  return !!leg && (leg === "out") === l.amount < 0;
}

function txCandidates(l: StatementLine, kind: LineKind, merchantId: string | null, input: PlanInput): Candidate[] {
  const { source } = input;
  const abs = Math.abs(l.amount);
  const out: Candidate[] = [];
  const merchantEv = (t: LedgerTx): Candidate["evidence"]["merchant"] => (!t.merchantId || !merchantId ? "none" : t.merchantId === merchantId ? "alias" : "other");
  for (const t of input.ledger) {
    if (t.funding !== "personal" || t.kind === "card_settlement") continue;
    if (source.kind === "card") {
      if (t.cardId !== source.cardId || t.reconciled || cardPart(t) !== abs || t.commitmentType === "installment") continue;
      if (l.amount < 0 ? t.kind !== "expense" : t.kind !== "refund" && t.kind !== "reimbursement") continue;
      const d = days(t.date, l.date);
      if (d > 3) continue;
      const s = t.settlements.find((x) => !x.reconciled && !paidOtherwise(t, x)) ?? null;
      const m = merchantEv(t);
      out.push({ transactionId: t.id, settlementId: s?.id ?? null, revision: t.revision, score: score(d, m), strong: m === "alias", evidence: { amount: "equal", dateDays: d, merchant: m } });
    } else {
      for (const s of t.settlements) {
        if (s.reconciled || s.viaCardBillId || s.accountId !== source.accountId || s.amount !== abs) continue;
        const leg = t.kind !== "transfer" ? (OUT_KINDS.has(t.kind) ? "out" : IN_KINDS.has(t.kind) ? "in" : null) : s.accountId === t.accountId ? "out" : "in";
        if (!leg || (leg === "out") !== l.amount < 0) continue;
        const ref = l.chargeDate ?? l.date;
        const d = Math.min(days(s.date ?? t.date, ref), days(s.date ?? t.date, l.date));
        if (d > 3) continue;
        const m = natureEvidence(t, l, d) ?? merchantEv(t);
        out.push({ transactionId: t.id, settlementId: s.id, revision: t.revision, score: score(d, m), strong: m === "alias" || m === "counterparty" || m === "nature", evidence: { amount: "equal", dateDays: d, merchant: m } });
      }
    }
  }
  void kind;
  return out;
}

const byScore = (a: Candidate, b: Candidate) => b.score - a.score || a.evidence.dateDays - b.evidence.dateDays || a.transactionId.localeCompare(b.transactionId);

export function planImport(input: PlanInput): { lines: PlannedLine[] } {
  const { source } = input;
  const ids = withOccurrences(source.key, input.lines);
  const planned: PlannedLine[] = ids.map(({ line, fingerprint, occurrence }) => {
    const { kind, rule } = classify(line, source, input.rules);
    return {
      line,
      fingerprint,
      occurrence,
      kind,
      ruleId: rule?.id ?? null,
      merchantId: rule?.merchantId ?? merchantOf(line.description, input.merchants),
      categoryId: rule?.categoryId ?? null,
      status: "new",
      reason: null,
      candidates: [],
      proposal: {},
      originals: [],
      deferredBefore: !!input.deferred?.has(`${fingerprint}#${occurrence}`),
    };
  });
  // identity already imported: reliable (`already`) or not (`duplicate`, decided by the user)
  const boundary = (d: IsoDate, from: IsoDate | null, to: IsoDate | null) => d === from || d === to;
  const prior = planned.map((p) => {
    if (input.sameCut?.has(`${p.fingerprint}#${p.occurrence}`)) return "already";
    const a = appliedInfo(input.applied, `${p.fingerprint}#${p.occurrence}`);
    if (!a) return null;
    // a statement reference is a reliable identity, and so is the rank on a day both statements cover in full
    // (inside both periods, or the very same period: the same cut); a boundary day of either may be partial
    const samePeriod = !!input.period && a.from === input.period.from && a.to === input.period.to;
    const unreliable = !a.reference && !p.line.reference.trim() && !samePeriod && (boundary(p.line.date, input.period?.from ?? null, input.period?.to ?? null) || boundary(p.line.date, a.from, a.to));
    return unreliable ? "duplicate" : "already";
  });
  // deterministic processing order: date, then row; possible duplicates last (they never take a match from a reliable line)
  const order = planned
    .map((_, i) => i)
    .sort((a, b) => Number(prior[a] === "duplicate") - Number(prior[b] === "duplicate") || planned[a]!.line.date.localeCompare(planned[b]!.line.date) || planned[a]!.line.row - planned[b]!.line.row);
  const claimed = new Set<string>();
  const claimedOcc = new Set<string>();
  const done = new Set<number>();
  const notRejected = (p: PlannedLine) => (c: Candidate) => !input.rejected.has(`${p.fingerprint}#${p.occurrence}|${c.transactionId}`);

  for (const i of order) {
    if (done.has(i)) continue;
    const p = planned[i]!;
    if (prior[i] === "already") {
      p.status = "already";
      done.add(i);
      continue;
    }

    if (p.kind === "card_bill") {
      planBill(p, input, claimed);
      done.add(i);
      continue;
    }

    if (p.kind === "installment") {
      const abs = Math.abs(p.line.amount);
      const charge = p.line.chargeDate ?? p.line.date;
      let cands: Candidate[] = [];
      const samePurchaseDay = new Set<string>();
      for (const t of input.ledger) {
        if (t.cardId !== source.cardId || t.commitmentType !== "installment" || t.funding !== "personal") continue;
        // the instalment of this very charge date first, else the earliest one still open
        const s = t.settlements
          .filter((x) => !x.reconciled && x.amount === abs && !claimed.has(`s:${x.id}`))
          .sort((a, b) => Number(b.date === charge) - Number(a.date === charge) || (a.date ?? "9999").localeCompare(b.date ?? "9999") || a.id.localeCompare(b.id))[0];
        if (s) {
          const m = !t.merchantId || !p.merchantId ? "none" : t.merchantId === p.merchantId ? "alias" : "other";
          cands.push({ transactionId: t.id, settlementId: s.id, revision: t.revision, score: m === "alias" ? 6 : 3, strong: m !== "other", evidence: { amount: "equal", dateDays: s.date ? days(s.date, charge) : 0, merchant: m } });
          if (t.date === p.line.date) samePurchaseDay.add(t.id);
        }
      }
      // a statement that dates the line on the purchase day names the purchase: plans bought another day are not it
      if (samePurchaseDay.size) cands = cands.filter((c) => samePurchaseDay.has(c.transactionId));
      p.candidates = cands.filter(notRejected(p)).sort(byScore);
      const strong = p.candidates.filter((c) => c.strong);
      if (strong.length === 1) {
        p.status = "match";
        p.proposal = { transactionId: strong[0]!.transactionId, settlementId: strong[0]!.settlementId };
        claimed.add(`s:${strong[0]!.settlementId}`);
      } else if (p.candidates.length) p.status = "ambiguous";
      else {
        p.status = "review";
        p.reason = "installment-plan";
      }
      done.add(i);
      continue;
    }

    // identical lines (same fingerprint) are decided together, paired with identical candidates in a stable order
    const group = order.filter((j) => !done.has(j) && planned[j]!.fingerprint === p.fingerprint && prior[j] === prior[i]);
    const cands = txCandidates(p.line, p.kind, p.merchantId, input)
      .filter((c) => !claimed.has(`t:${c.transactionId}`))
      .filter(notRejected(p))
      .sort(byScore);
    const strong = cands.filter((c) => c.strong);
    const remaining = [...group];
    if (strong.length && strong.length <= group.length) {
      strong.forEach((c, k) => {
        const q = planned[group[k]!]!;
        q.status = "match";
        q.candidates = cands;
        q.proposal = { transactionId: c.transactionId, settlementId: c.settlementId };
        claimed.add(`t:${c.transactionId}`);
        done.add(group[k]!);
      });
      remaining.splice(0, strong.length);
    }
    for (const j of remaining) {
      const q = planned[j]!;
      const left = cands.filter((c) => !claimed.has(`t:${c.transactionId}`)).filter(notRejected(q));
      q.candidates = left;
      if (left.length) q.status = "ambiguous";
      else decideNew(q, input, claimedOcc, planned);
      done.add(j);
    }
  }
  // a possible duplicate keeps its suggestions, but nothing is proposed: the user says which it is
  planned.forEach((p, i) => {
    if (prior[i] === "duplicate") {
      p.status = "duplicate";
      p.reason = null;
    }
  });
  return { lines: planned };
}

/** No existing transaction: an expected occurrence, a new transaction, or a review. */
function decideNew(p: PlannedLine, input: PlanInput, claimedOcc: Set<string>, all: readonly PlannedLine[]) {
  const { source } = input;
  const abs = Math.abs(p.line.amount);
  const inbound = p.line.amount > 0;
  const occ = input.occurrences
    .filter(
      (o) =>
        o.amount === abs &&
        (o.accountId === source.accountId || (!!source.cardId && o.cardId === source.cardId)) &&
        (o.kind === "income" || o.kind === "recv_pay") === inbound &&
        days(o.dueDate, p.line.date) <= 5 &&
        !claimedOcc.has(`${o.ruleId}|${o.dueDate}`),
    )
    .sort((a, b) => days(a.dueDate, p.line.date) - days(b.dueDate, p.line.date) || a.ruleId.localeCompare(b.ruleId) || a.dueDate.localeCompare(b.dueDate))[0];
  if (occ) {
    p.status = "occurrence";
    p.proposal = { occurrence: { ruleId: occ.ruleId, dueDate: occ.dueDate } };
    claimedOcc.add(`${occ.ruleId}|${occ.dueDate}`);
    return;
  }
  if (p.kind === "refund") {
    p.originals = refundOriginals(p, input, all);
    const strong = p.originals.filter((o) => o.row !== undefined || o.transactionId);
    if (strong.length === 1) {
      p.status = "new";
      p.proposal = strong[0]!.row !== undefined ? { linkedToRow: strong[0]!.row } : { linkedTo: strong[0]!.transactionId };
    } else {
      p.status = "review";
      p.reason = "original";
    }
    return;
  }
  if (p.kind === "unknown") {
    p.status = "review";
    p.reason = "kind";
  } else if (p.kind === "transfer") {
    p.status = "review";
    p.reason = "counter-account";
  } else if (p.kind === "loan") {
    p.status = "review";
    p.reason = "commitment";
  } else p.status = "new";
}

/**
 * The purchases a refund may refund: lines of this statement with the same
 * description, before it, at least as large; else existing purchases of the
 * same merchant on the same card / account, before it, at least as large.
 */
function refundOriginals(p: PlannedLine, input: PlanInput, all: readonly PlannedLine[]): PlannedLine["originals"] {
  const abs = Math.abs(p.line.amount);
  const key = nameKey(p.line.description);
  const inFile = all
    .filter((q) => q !== p && q.line.amount < 0 && -q.line.amount >= abs && nameKey(q.line.description) === key && q.line.date <= p.line.date && q.status !== "already")
    .map((q) => ({ row: q.line.row, date: q.line.date, amount: -q.line.amount }));
  if (inFile.length) return inFile;
  if (!p.merchantId) return [];
  return input.ledger
    .filter(
      (t) =>
        t.kind === "expense" &&
        t.funding === "personal" &&
        t.merchantId === p.merchantId &&
        t.amount >= abs &&
        t.date <= p.line.date &&
        (input.source.kind === "card" ? t.cardId === input.source.cardId : t.settlements.some((s) => s.accountId === input.source.accountId)),
    )
    .sort((a, b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id))
    .slice(0, 5)
    .map((t) => ({ transactionId: t.id, date: t.date, amount: t.amount }));
}

/** A bank debit paying a card bill: the expected bill (same amount), a bill to confirm with its difference, or a new bill. */
function planBill(p: PlannedLine, input: PlanInput, claimed: Set<string>) {
  const abs = Math.abs(p.line.amount);
  const cands: Candidate[] = [];
  for (const t of input.ledger) {
    if (t.kind !== "card_settlement" || t.accountId !== input.source.accountId || claimed.has(`t:${t.id}`)) continue;
    const s = t.settlements[0];
    if (!s || s.reconciled) continue;
    const d = days(s.date ?? t.date, p.line.date);
    if (d > 5) continue;
    const equal = t.amount === abs;
    cands.push({
      transactionId: t.id,
      settlementId: s.id,
      revision: t.revision,
      score: (equal ? 6 : 0) + (d === 0 ? 3 : d <= 2 ? 2 : 1),
      strong: equal,
      evidence: { amount: equal ? "equal" : "different", dateDays: d, merchant: "none" },
      ...(equal ? {} : { difference: t.amount - abs }),
    });
  }
  p.candidates = cands.sort(byScore);
  const exact = p.candidates.filter((c) => c.strong);
  if (exact.length === 1) {
    p.status = "bill";
    p.proposal = { transactionId: exact[0]!.transactionId, settlementId: exact[0]!.settlementId };
    claimed.add(`t:${exact[0]!.transactionId}`);
    return;
  }
  if (p.candidates.length) {
    p.status = "ambiguous";
    return;
  }
  const cards = input.deferredCards.filter((c) => c.accountId === input.source.accountId);
  if (cards.length !== 1) {
    p.status = "review";
    p.reason = "card";
    return;
  }
  const cardId = cards[0]!.cardId;
  const attach = input.ledger
    .filter((t) => t.cardId === cardId && t.funding === "personal" && t.kind !== "card_settlement")
    .flatMap((t) => t.settlements.filter((s) => !s.viaCardBillId && !s.reconciled && s.status === "expected" && s.accountId === input.source.accountId && s.date !== null && days(s.date, p.line.date) <= 7))
    .map((s) => s.id)
    .sort();
  p.status = "bill-new";
  p.proposal = { cardId, attach };
}
