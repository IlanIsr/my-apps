/**
 * One-time reconstruction of the legacy Expenses data in the V1 model
 * (DECISIONS D-036, D-037; docs/v1/RESTORE.md). Temporary tooling, deleted
 * after the validated cutover.
 *
 * DRY RUN ONLY for now: everything runs in an in-memory PGlite holding the
 * real V1 schema, through the application's own services (validation,
 * triggers, audit with origin `restore`). Nothing is written to any Neon
 * database. Private results (with amounts) go to the protected folder only;
 * the terminal shows counts and pass / fail.
 *
 *   node --conditions=react-server --import tsx scripts/legacy-migration/dry-run.ts
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { PGlite } from "@electric-sql/pglite";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";

import * as fin from "@/db/fin";
import * as legacySchema from "@/db/schema";
import { isIsoDate } from "@/domain/dates";
import { buildEntry, emptyDraft, type EntryDraft } from "@/domain/entry";
import { toShekelsString } from "@/domain/money";
import { createAccount, createCard } from "@/server/accounts";
import { setBudget } from "@/server/budgets";
import { activeCategories, ensureDefaultCategories } from "@/server/categories";
import { type Ctx, type FinDb, audit, inTransaction } from "@/server/core";
import { asInput, createEntry, entryContext } from "@/server/entry";
import { createLoan } from "@/server/commitments";
import { createRule } from "@/server/recurring";
import { createEnvelope, setEnvelopeVersion } from "@/server/envelopes";
import { createMerchant, createStore, findMerchantByName } from "@/server/merchants";
import { createProduct } from "@/server/products";
import { type ReceiptInput, saveReceipt } from "@/server/receipts";
import { createGoal, setGoalAmount } from "@/server/savings";

import { manifestPath } from "./manifest.mjs";
import { DEFAULT_DUMP, PROTECTED_DIR, readSource, sha256 } from "./source.mjs";
import { differences, expectedFingerprint } from "./verify-sql.mjs";

// ── legacy rows (as decoded from the dump) ──────────────────────────────────
export type Method = "cash" | "card" | "bank" | "cibus" | "other";
export interface LTx {
  id: string; owner_id: string; date: string; amount: number; category_id: string | null; merchant: string | null; method: Method; note: string | null;
  receipt_id: string | null; import_key: string | null; liters_milli: number | null; price_per_liter: number | null; items: { label: string; amount: number }[] | null;
  to_repay: boolean; repaid_on: string | null; created_at: string;
}
export interface LReceipt { id: string; store_id: string; date: string; method: Method; declared_total: number | null; note: string | null; from_friend: boolean; created_at: string }
export interface LItem { id: string; receipt_id: string; product_id: string; position: number; label: string; quantity_milli: number; unit_price: number; discount: number; deposit: number }
export interface LProduct { id: string; name: string; barcode: string | null; unit: "unit" | "kg"; aisle: string | null; content_milli: number | null; content_unit: string | null }
export interface LCategory { id: string; key: string | null; name: string | null; cash_envelope: boolean; archived: boolean; budget: number | null }
export interface LStore { id: string; name: string }
export interface LGoal { id: string; month: string; scope: "total" | "category" | "method"; category_id: string | null; method: Method | null; amount: number; name: string | null }

export interface Ledger {
  /** legacy table → legacy id → what it became. */
  map: Record<string, Record<string, { table: string; id: string | null; note?: string }>>;
  issues: { id: string; severity: "info" | "decision" | "check"; subject: string; detail: string }[];
}

/**
 * The user's decisions and every private value (account and card identities, the names the records get,
 * the statement files and the wording of their columns and lines) live in the protected folder, never in
 * this public repository: `~/expenses-backups/phase12/migration-config.json`.
 */
export interface MigrationConfig {
  /**
   * The migration reference date: « today » for every rule that depends on a date (expected / confirmed
   * settlements, the month the envelopes start, statement requirements). Fixed with the approved dry run, so
   * the day the reconstruction is executed can never change a historical financial decision.
   */
  referenceDate: string;
  accounts: { bank: { name: string; institution: string }; cash: { name: string }; cibus: { name: string } };
  card: { name: string; last4: string; debitDay: number };
  envelopeNames: Record<string, string>;
  /** Legacy goals are for one month only. */
  budgetsOnlyFor: string;
  storeAddress: string;
  statements: {
    card: { file: string; last4Header: string; totalHeader: string; typeHeader: string; regularInstallmentType: string };
    bank: { file: string; balanceHeader: string; periodPattern: string; rules: { pattern: string; decision: "bill" | "income:salary" | "income:benefits" | "later"; why: string }[] };
  };
  /**
   * The annual statements the user obtained afterwards: imported through the standard V1 import (annual.ts), never by
   * the reconstruction — which only reads the card one as evidence of the instalments of the legacy purchases.
   */
  annual: {
    card: { file: string; periodPattern: string; issuerCategoryMap: [string, string][]; laterCategories: { pattern: string; group: string; why: string }[] };
    bank: {
      file: string; accountPattern: string;
      /** First match wins. `decision`: bill | income:<category key> | expense:<category key> | fee:<category key> | loan:<loan key>:principal|interest | rebate | later. */
      rules: { pattern: string; decision: string; group: string; why: string; /** Only that line: its date and signed amount (a nature the user confirmed for one movement). */ date?: string; amount?: number }[];
      /** A month holding such a line is irregular (its loan lines are not plain instalments): none of them is recorded. */
      loanIrregularPattern: string;
      /** A rebate line is paired with the interest line of the same statement that carries the same suffix. */
      rebatePair: { rebate: string; interest: string };
    };
  };
  /** Sentences of the private register that state facts of this dataset (never written in the repository). */
  privateNotes?: Record<string, string>;
  /** Loans the user declared from the lender's own figures; `bankLines` names the statement lines that belong to each. */
  loans: {
    key: string; name: string; lender: string; initialPrincipal: number; startDate: string; monthlyPayment: number; paymentDay: number; expectedEndDate: string; marginBp: number;
    displayedRate: string; remainingInstallments: number; nextPayment: { date: string; principal: number; interest: number };
    outstanding: { date: string; amount: number; source: string };
    bankLines: { pattern: string; role: "proceeds" | "repayment"; amount: number }[];
  }[];
  /** Instalment purchases the user confirmed (original amount, number of instalments, the statement's instalment). */
  installmentPlans: {
    merchantIncludes: string; purchaseDate?: string; total: number; count: number; current: number; equal: boolean; creditPlan: boolean; unconfirmedFinancingCost?: number;
    /** Future payments of a financed purchase the user approved for the schedule and the projections (their total exceeds the purchase by the financing cost). */
    futurePayments?: { count: number; amount: number; approved: string };
  }[];
  /** Legacy « à remettre » flags the user declared wrong (the expense is kept, the obligation is not). */
  removeObligations: { merchantIncludes: string; date?: string; amount: number; why: string }[];
  /** Amounts the user corrected from evidence (the original value stays in the ledger and in the audit). */
  amountCorrections: { merchantIncludes: string; date: string; from: number; to: number; reason: string }[];
  /** Categories whose purchases are funded by a cash envelope (one envelope each). */
  envelopeCategories: string[];
  envelopePlaceholderReason: string;
  /** Figures the user expects after their corrections: verified independently, never forced. */
  expectations: {
    obligations: { historicalCount: number; historicalTotal: number; removedCount: number; removedTotal: number; correction: number; count: number; total: number };
    unmatchedCardPurchases: { count: number; total: number };
    cardStatement: { lines: number; total: number };
    issuerBillOnDebitDay: { date: string; amount: number };
    otherIssuerDebits: { count: number; total: number; lines: [string, number][] };
    income: { count: number; total: number; lines: [string, number][] };
    issuerAppMonthTotal: { amount: number; note: string };
    /** Remaining payments of the instalment purchases as the user computed them (verified independently). */
    installments?: { financedRemainingWithCurrent: number; financedAdditional: number; financingEstimate: number; allRemaining: number };
  };
}
export const CONFIG = JSON.parse(readFileSync(`${PROTECTED_DIR}/phase12/migration-config.json`, "utf8")) as MigrationConfig;
if (!isIsoDate(CONFIG.referenceDate)) throw new Error("the migration reference date is missing from the private configuration");
/** Never the system clock: the reference date of the private configuration. */
export const today = CONFIG.referenceDate;

export async function openDryRunDb() {
  const client = new PGlite();
  const db = drizzle(client, { schema: { ...legacySchema, ...fin } });
  await migrate(db, { migrationsFolder: fileURLToPath(new URL("../../drizzle", import.meta.url)) });
  return { client, db: db as unknown as FinDb };
}

export function loadSource() {
  const src = readSource(DEFAULT_DUMP);
  const manifest = JSON.parse(readFileSync(manifestPath(DEFAULT_DUMP), "utf8")) as { source: { sha256: string; plaintext: { sha256: string } }; fingerprint: unknown };
  if (src.file.sha256 !== manifest.source.sha256 || src.plaintext.sha256 !== manifest.source.plaintext.sha256) throw new Error("the dump is not the one of the manifest");
  if (differences(manifest.fingerprint, expectedFingerprint(src.tables)).length) throw new Error("the dump's content does not have the manifest's fingerprint");
  const t = src.tables as unknown as {
    transactions: LTx[]; receipts: LReceipt[]; receipt_items: LItem[]; products: LProduct[]; categories: LCategory[]; stores: LStore[]; goals: LGoal[];
    category_rules: { merchant_key: string; category_id: string }[]; product_store_names: { product_id: string; store_id: string; name: string }[];
  };
  const owners = new Set(Object.values(src.tables).flatMap((rows) => rows.map((r) => r.owner_id as string | undefined).filter(Boolean)));
  if (owners.size !== 1) throw new Error("the source must have exactly one owner");
  // amounts the user corrected from evidence: applied to a working copy; the source value is kept for the ledger and the audit
  const corrections = new Map<string, { from: number; to: number; reason: string }>();
  for (const c of CONFIG.amountCorrections) {
    const hits = t.transactions.filter((x) => x.date === c.date && x.amount === c.from && (x.merchant ?? "").includes(c.merchantIncludes));
    if (hits.length !== 1 || hits[0]!.receipt_id) throw new Error("an amount correction does not designate exactly one plain transaction");
    corrections.set(hits[0]!.id, { from: c.from, to: c.to, reason: c.reason });
  }
  const original = t.transactions;
  t.transactions = original.map((x) => (corrections.has(x.id) ? { ...x, amount: corrections.get(x.id)!.to } : x));
  /** Legacy « à remettre » flags the user declared wrong. */
  const removed = new Map<string, string>();
  for (const r of CONFIG.removeObligations) {
    const hits = original.filter((x) => x.to_repay && x.amount === r.amount && (x.merchant ?? "").includes(r.merchantIncludes) && (!r.date || x.date === r.date));
    if (hits.length !== 1) throw new Error("an obligation to remove does not designate exactly one transaction");
    removed.set(hits[0]!.id, r.why);
  }
  return { t, original, corrections, removedObligations: removed, sourceOwner: [...owners][0]!, dumpSha: src.file.sha256 };
}

const month = (d: string) => d.slice(0, 7);
const nextMonth = (m: string) => {
  const [y, mo] = m.split("-").map(Number) as [number, number];
  return mo === 12 ? `${y + 1}-01` : `${y}-${String(mo + 1).padStart(2, "0")}`;
};
const byDateThenId = <T extends { date: string; id: string; created_at?: string }>(a: T, b: T) => a.date.localeCompare(b.date) || (a.created_at ?? "").localeCompare(b.created_at ?? "") || a.id.localeCompare(b.id);

/** Everything the legacy data states by itself (no statement yet). Returns the ids the later steps need. */
export async function reconstructLegacy(db: FinDb, ctx: Ctx, src: ReturnType<typeof loadSource>, ledger: Ledger, opts: { later: Map<string, string> }) {
  const { t } = src;
  const put = (table: string, id: string, to: { table: string; id: string | null; note?: string }) => ((ledger.map[table] ??= {})[id] = to);

  // 1. categories: the V1 defaults carry the legacy keys
  await ensureDefaultCategories(db, ctx);
  const cats = await activeCategories(db, ctx);
  const catByKey = new Map(cats.filter((c) => c.defaultKey).map((c) => [c.defaultKey!, c.id]));
  const legacyCat = new Map(t.categories.map((c) => [c.id, c]));
  const cat = (legacyId: string | null) => {
    if (!legacyId) return null;
    const c = legacyCat.get(legacyId);
    const id = c?.key ? catByKey.get(c.key) : undefined;
    if (!c || !id) throw new Error("a legacy category has no V1 counterpart");
    return id;
  };
  for (const c of t.categories) {
    if (c.name !== null || c.archived || c.budget !== null) throw new Error("a legacy category is renamed, archived or budgeted: not handled by this one-time mapping");
    put("categories", c.id, { table: "fin.categories", id: cat(c.id), note: `default key ${c.key}` });
  }

  // 2. accounts and the card (user decisions 3)
  const bank = await createAccount(db, ctx, { name: CONFIG.accounts.bank.name, type: "bank", institution: CONFIG.accounts.bank.institution }, today);
  const cash = await createAccount(db, ctx, { name: CONFIG.accounts.cash.name, type: "cash" }, today);
  const cibus = await createAccount(db, ctx, { name: CONFIG.accounts.cibus.name, type: "cibus", liquid: false }, today);
  const cardMonths = t.transactions.filter((x) => x.method === "card").map((x) => month(x.date)).sort();
  const { card } = await createCard(db, ctx, { accountId: bank.id, name: CONFIG.card.name, last4: CONFIG.card.last4, config: { debitType: "deferred", debitDay: CONFIG.card.debitDay }, effectiveFrom: { mode: "custom", month: cardMonths[0]! } }, today);

  // 2b. the loans the user declared from the lender's figures: the outstanding is the lender's, at its own date
  const loans = new Map<string, string>();
  for (const l of CONFIG.loans) {
    const row = await createLoan(
      db, ctx,
      { name: l.name, lender: l.lender, initialPrincipal: l.initialPrincipal, monthlyPayment: l.monthlyPayment, paymentDay: l.paymentDay, startDate: l.startDate, expectedEndDate: l.expectedEndDate, accountId: bank.id,
        rate: { kind: "variable", margin: l.marginBp, reference: "prime" }, outstanding: l.outstanding },
      today,
    );
    loans.set(l.key, row.id);
  }

  // 3. envelopes: one per category the user funds in cash; the allocation is not configured (the version says so)
  const envelopeByCat = new Map<string, string>();
  const envelopeCats = CONFIG.envelopeCategories.map((key) => {
    const c = t.categories.find((x) => x.key === key);
    if (!c) throw new Error("an envelope category does not exist in the source");
    return c;
  });
  for (const c of t.categories.filter((c) => c.cash_envelope)) if (!envelopeCats.includes(c)) throw new Error("a legacy cash category has no envelope in the configuration");
  for (const c of envelopeCats) {
    const name = CONFIG.envelopeNames[c.key!];
    if (!name) throw new Error("an envelope category has no configured name");
    const e = await createEnvelope(db, ctx, { name, allocation: 0, categoryIds: [cat(c.id)!], effectiveFrom: { mode: "custom", month: month(today) } }, today);
    // V1 stores an amount: the reason states that it is not a declared allocation
    await setEnvelopeVersion(db, ctx, e.id, { allocation: 0, surplus: "savings", deficit: "record_only", effectiveFrom: { mode: "custom", month: month(today) }, reason: CONFIG.envelopePlaceholderReason }, today);
    envelopeByCat.set(c.id, e.id);
    put("categories.cash_envelope", c.id, { table: "fin.envelopes", id: e.id, note: c.cash_envelope ? "legacy cash category" : "cash envelope declared by the user" });
  }
  const envelopeFor = (x: LTx) => {
    if (!x.category_id) return null;
    if (x.to_repay) {
      if (src.removedObligations.has(x.id)) return null;
      const e = envelopeByCat.get(x.category_id);
      if (!e) throw new Error("an outstanding return is in a category without envelope");
      return e;
    }
    // a cash purchase of an envelope category is spent from that category's envelope
    if (x.method === "cash" && envelopeByCat.has(x.category_id)) return envelopeByCat.get(x.category_id)!;
    return null;
  };

  // 4. budgets and goals of the legacy month only
  for (const g of t.goals) {
    if (g.month !== CONFIG.budgetsOnlyFor) throw new Error("a legacy goal is not of the expected month");
    if (g.scope === "category") {
      const v = await setBudget(db, ctx, { categoryId: cat(g.category_id)!, amount: g.amount, pace: "linear", effectiveFrom: { mode: "custom", month: g.month }, reason: "Objectif repris de l'ancienne application" }, today);
      await setBudget(db, ctx, { categoryId: cat(g.category_id)!, amount: null, pace: "linear", effectiveFrom: { mode: "custom", month: nextMonth(g.month) }, reason: "Objectif de novembre uniquement" }, today);
      put("goals", g.id, { table: "fin.budget_versions", id: v.id, note: `budget of ${g.month} only` });
    } else if (g.scope === "method" && g.method === "cash") {
      const goal = await createGoal(db, ctx, { name: g.name ?? "Espèces", kind: "spending", scope: "method", method: "cash", amount: g.amount, effectiveFrom: { mode: "custom", month: g.month } }, today);
      await setGoalAmount(db, ctx, goal.id, { amount: null, effectiveFrom: { mode: "custom", month: nextMonth(g.month) } }, today);
      put("goals", g.id, { table: "fin.goals", id: goal.id, note: `cash spending cap of ${g.month} only` });
    } else throw new Error("a legacy goal has a scope this one-time mapping does not handle");
  }

  // 5. products (barcodes) — identities kept by barcode; the legacy id goes to the ledger
  const product = new Map<string, string>();
  for (const p of t.products) {
    const row = await createProduct(db, ctx, { name: p.name.trim().slice(0, 120), unit: p.unit, barcodes: p.barcode ? [p.barcode] : [] });
    product.set(p.id, row.id);
    put("products", p.id, { table: "fin.products", id: row.id });
  }

  // 6. merchants and stores of the receipts
  const store = new Map<string, { storeId: string; merchantId: string }>();
  for (const s of t.stores) {
    const m = (await findMerchantByName(db, ctx, s.name)) ?? (await createMerchant(db, ctx, { name: s.name.trim().slice(0, 60) }));
    const st = await createStore(db, ctx, { merchantId: m.id, name: s.name.trim().slice(0, 60), kind: "physical", address: CONFIG.storeAddress });
    store.set(s.id, { storeId: st.id, merchantId: m.id });
    put("stores", s.id, { table: "fin.stores", id: st.id, note: `merchant ${m.id}` });
  }

  // 7. receipts: external ones are price evidence only; a personal one creates its single transaction
  const txByReceipt = new Map(t.transactions.filter((x) => x.receipt_id).map((x) => [x.receipt_id!, x]));
  const itemsByReceipt = new Map<string, LItem[]>();
  for (const i of t.receipt_items) itemsByReceipt.set(i.receipt_id, [...(itemsByReceipt.get(i.receipt_id) ?? []), i]);
  const productById = new Map(t.products.map((p) => [p.id, p]));
  const v1Tx = new Map<string, string>();
  for (const r of [...t.receipts].sort(byDateThenId)) {
    const items = (itemsByReceipt.get(r.id) ?? []).sort((a, b) => a.position - b.position);
    const lt = txByReceipt.get(r.id) ?? null;
    if (r.from_friend === Boolean(lt)) throw new Error("a receipt's transaction does not agree with its kind");
    const exact = items.reduce((s, i) => s + Math.round((i.quantity_milli * i.unit_price) / 1000) - i.discount + i.deposit, 0);
    const input: ReceiptInput = {
      clientKey: r.id, // the legacy id: the same receipt can never be created twice
      kind: r.from_friend ? "external" : "personal",
      storeId: store.get(r.store_id)!.storeId,
      date: r.date,
      // the legacy « printed total » of a cash receipt is the rounded amount paid: V1 keeps that amount on the transaction
      declaredTotal: r.declared_total === exact ? r.declared_total : null,
      defaultCategoryId: lt ? cat(lt.category_id) : null,
      payment: r.from_friend ? null : r.method === "cash" ? "cash" : r.method === "card" ? `card:${card.id}` : r.method === "cibus" ? "cibus" : null,
      note: r.note,
      source: "legacy",
      envelopeId: lt ? envelopeFor(lt) : null,
      lines: items.map((i) => ({ productId: product.get(i.product_id)!, label: i.label.trim().slice(0, 120), unit: productById.get(i.product_id)!.unit, quantityMilli: i.quantity_milli, unitPrice: i.unit_price, discount: i.discount, deposit: i.deposit })),
      finalize: true,
      transaction: { mode: "new" },
    };
    const saved = await saveReceipt(db, ctx, input, today);
    put("receipts", r.id, { table: "fin.receipts", id: saved.id, note: saved.kind });
    if (r.declared_total !== null && r.declared_total !== exact) {
      // the printed total V1 cannot hold is kept as provenance: in the ledger and in the audit trail of the receipt
      ledger.map.receipts![r.id]!.note = `${saved.kind}; printed total of the legacy receipt: ${r.declared_total} agorot (lines: ${exact})`;
      await inTransaction(db, (tx) => audit(tx, ctx, { entity: "receipt", entityId: saved.id, action: "restore-provenance", after: { legacyPrintedTotal: r.declared_total, lines: exact } }));
    }
    if (r.declared_total !== null && r.declared_total !== exact) ledger.issues.push({ id: `receipt-total:${r.id}`, severity: "info", subject: "receipt", detail: `le total imprimé diffère de la somme des lignes de ${r.declared_total - exact} agorot (arrondi espèces) : non repris comme total imprimé, le montant payé reste celui de la transaction` });
    if (lt) {
      if (!saved.transactionId) throw new Error("a personal receipt did not create its transaction");
      v1Tx.set(lt.id, saved.transactionId);
      put("transactions", lt.id, { table: "fin.transactions", id: saved.transactionId, note: "the receipt's transaction" });
    } else if (saved.transactionId) throw new Error("an external receipt created a transaction");
  }

  // 8. the other transactions (instalment purchases and loan movements are rebuilt from the statements, later)
  for (const x of t.transactions.filter((x) => !x.receipt_id && !opts.later.has(x.id)).sort(byDateThenId)) {
    const correction = src.corrections.get(x.id) ?? null;
    const payment = x.method === "cash" ? "cash" : x.method === "card" ? `card:${card.id}` : x.method === "bank" ? `bank:${bank.id}` : x.method === "cibus" ? "cibus" : null;
    if (!payment) throw new Error("a legacy payment method is not handled");
    const liters = x.liters_milli && x.price_per_liter ? { quantity: (x.liters_milli / 1000).toFixed(3), pricePerLiter: toShekelsString(x.price_per_liter) } : null;
    const draft: EntryDraft = {
      ...emptyDraft("expense", x.date, payment),
      amount: toShekelsString(x.amount),
      categoryId: cat(x.category_id),
      note: [x.note, correction ? `Montant corrigé de ${toShekelsString(correction.from)} à ${toShekelsString(correction.to)} ₪ d'après le relevé de carte` : null].filter(Boolean).join(" — "),
      envelopeId: envelopeFor(x),
      lines: x.items?.length ? x.items.map((i) => ({ label: i.label, amount: toShekelsString(i.amount) })) : null,
      // a bank debit was dated by its statement line: that day is its settlement
      settlementDate: x.method === "bank" ? x.date : null,
    };
    const merchantName = x.merchant?.trim() ? x.merchant.trim().slice(0, 80) : null;
    let id: string;
    if (draft.categoryId) {
      let r;
      try {
        r = await createEntry(db, ctx, { draft: { ...draft, liters }, merchantName }, today);
        if (r.transaction.transaction.amount !== x.amount) throw new Error("amount");
      } catch (e) {
        if (!liters) throw e;
        // litres × price does not give the stored amount under the V1 rule: the stored amount wins, the litres go to the note
        r = await createEntry(db, ctx, { draft: { ...draft, note: [draft.note, `${(x.liters_milli! / 1000).toFixed(3)} L × ${toShekelsString(x.price_per_liter!)} ₪/L`].filter(Boolean).join(" — ") }, merchantName }, today);
        ledger.issues.push({ id: `liters:${x.id}`, severity: "info", subject: "transaction", detail: "litres et prix au litre conservés dans la note : leur produit ne donne pas le montant enregistré selon la règle V1" });
      }
      id = r.transaction.transaction.id;
    } else {
      // no category in the legacy data: the operation stays uncategorised (listed in « À vérifier »), never filed under an invented category
      id = await inTransaction(db, async (tx) => {
        const merchantId = merchantName ? ((await findMerchantByName(tx, ctx, merchantName))?.id ?? (await createEntryMerchant(tx, ctx, merchantName))) : null;
        const placeholder = catByKey.get("other")!;
        const d = { ...draft, categoryId: placeholder, merchantId };
        const built = buildEntry(d, await entryContext(tx, ctx, d, today));
        if (!built.ok) throw new Error(`uncategorised entry refused: ${built.errors.join(",")}`);
        const input = asInput(built.value.transaction);
        return (await createTransactionIn(tx, ctx, { ...input, allocations: input.allocations.map((a) => ({ ...a, categoryId: null })) })).transaction.id;
      });
    }
    v1Tx.set(x.id, id);
    put("transactions", x.id, { table: "fin.transactions", id, ...(correction ? { note: `amount corrected from ${correction.from} to ${correction.to} agorot (${correction.reason})` } : {}) });
    if (correction) await inTransaction(db, (tx) => audit(tx, ctx, { entity: "transaction", entityId: id, action: "restore-correction", before: { amount: correction.from }, after: { amount: correction.to }, months: [month(x.date)] }));
  }

  // provenance of the legacy statement keys (never a fabricated statement line, P20)
  for (const x of t.transactions.filter((x) => x.import_key && v1Tx.has(x.id))) {
    await inTransaction(db, async (tx) => {
      await tx.update(fin.transactions).set({ legacyImportKey: x.import_key }).where(and(eq(fin.transactions.ownerId, ctx.ownerId), eq(fin.transactions.id, v1Tx.get(x.id)!)));
      await audit(tx, ctx, { entity: "transaction", entityId: v1Tx.get(x.id)!, action: "restore-legacy-key", after: { legacyImportKey: true } });
    });
  }
  return { bank, cash, cibus, card, cat, catByKey, v1Tx, envelopeByCat, envelopeFor, product, store, loans };
}

// small indirections so the uncategorised path uses the same writers as the services
import { insertTransaction } from "@/server/transactions";
import { merchants as merchantsTable } from "@/db/fin";
import { nameKey } from "@/domain/references";
const createTransactionIn = insertTransaction;
async function createEntryMerchant(tx: Parameters<typeof insertTransaction>[0], ctx: Ctx, name: string) {
  const [row] = await tx.insert(merchantsTable).values({ ownerId: ctx.ownerId, name, nameKey: nameKey(name) }).returning();
  await audit(tx, ctx, { entity: "merchant", entityId: row!.id, action: "create", after: row });
  return row!.id;
}


// ── the user's original statements (encrypted copies kept next to the dump) ──────────────────────────────

import { spawnSync } from "node:child_process";

import { type StatementLine, findHeaderRow, guessMapping, normalizeRows, parseAmountText } from "@/domain/imports/parse";
import { readStatementFile } from "@/server/imports";

import { KEY_FILE } from "./source.mjs";

export async function readStatement(kind: "card" | "bank", set: "confirmed" | "annual" = "confirmed") {
  const name = set === "annual" ? CONFIG.annual[kind].file : CONFIG.statements[kind].file;
  const manifest = JSON.parse(readFileSync(`${PROTECTED_DIR}/statements/${set === "annual" ? "manifest-annual-2026.json" : "manifest.json"}`, "utf8")) as { files: { original: string; sha256: string; copy: string }[] };
  const entry = manifest.files.find((f) => f.original === name);
  if (!entry) throw new Error("statement not preserved");
  const dec = spawnSync("openssl", ["enc", "-d", "-aes-256-cbc", "-pbkdf2", "-pass", `file:${KEY_FILE}`, "-in", `${PROTECTED_DIR}/statements/${entry.copy}`], { maxBuffer: 1 << 28 });
  if (dec.status !== 0 || sha256(dec.stdout) !== entry.sha256) throw new Error("the preserved statement does not decrypt to its original");
  const bytes = new Uint8Array(dec.stdout);
  const file = await readStatementFile(bytes, name);
  const headerRow = findHeaderRow(file.rows);
  const header = file.rows[headerRow]!;
  const mapping = guessMapping(header);
  const { lines, skipped } = normalizeRows(file.rows.slice(headerRow + 1), mapping, kind);
  return { name, bytes, sha: entry.sha256, title: file.rows.slice(0, headerRow), header, headerRow, mapping, lines, skipped, sheets: file.sheets };
}

/** The legacy rule (`normalizeName` + `merchantKey`), to recognise the lines the legacy import kept. */
const legacyMerchantKey = (m: string) =>
  m.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, " ").trim().replace(/[^\p{L}\p{N} ]/gu, "").trim();

export interface LineMatch {
  line: StatementLine;
  legacy: LTx | null;
  how: "import-key" | "imported-date-amount" | "manual-same-day" | null;
  /** The legacy operation's merchant and the statement's description share a name (identity checked, not only date and amount). */
  merchantAgrees: boolean;
  /** Other legacy operations of the same day and amount (possible duplicates, or what made the legacy import skip the line). */
  twins: LTx[];
}

/** Which legacy operation each statement line is — deterministic: the legacy import key first, then date + amount. */
export function matchLines(kind: "card" | "bank", lines: readonly StatementLine[], all: readonly LTx[]): LineMatch[] {
  const used = new Set<string>();
  const seen = new Map<string, number>();
  const keys = lines.map((l) => {
    const base = `${l.date}|${Math.abs(l.amount)}|${legacyMerchantKey(l.description)}`;
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    return `${base}|${n}`;
  });
  const out: LineMatch[] = lines.map((line) => ({ line, legacy: null, how: null, merchantAgrees: false, twins: [] }));
  const tokens = (text: string) => new Set(legacyMerchantKey(text).split(" ").filter((w) => w.length >= 3));
  const shared = (x: LTx, l: StatementLine) => {
    const a = tokens(x.merchant ?? "");
    return [...tokens(l.description)].filter((w) => a.has(w)).length;
  };
  const take = (m: LineMatch, x: LTx | undefined, how: LineMatch["how"]) => {
    if (!x || m.legacy) return;
    m.legacy = x;
    m.how = how;
    used.add(x.id);
  };
  const same = (x: LTx, l: StatementLine) => x.date === l.date && x.amount === Math.abs(l.amount) && l.amount < 0;
  const byCreation = (a: LTx, b: LTx) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id);
  out.forEach((m, i) => take(m, all.find((x) => x.import_key === keys[i] && x.method === kind && !used.has(x.id)), "import-key"));
  for (const m of out) take(m, all.filter((x) => x.import_key && x.method === kind && !used.has(x.id) && same(x, m.line)).sort(byCreation)[0], "imported-date-amount");
  // an operation entered by hand: same day and amount, and — when several fit — the one whose merchant is the statement's
  for (const m of out) take(m, all.filter((x) => !x.import_key && x.method === kind && !used.has(x.id) && same(x, m.line)).sort((a, b) => shared(b, m.line) - shared(a, m.line) || byCreation(a, b))[0], "manual-same-day");
  for (const m of out) {
    m.twins = all.filter((x) => x.id !== m.legacy?.id && same(x, m.line));
    m.merchantAgrees = Boolean(m.legacy) && (legacyMerchantKey(m.legacy!.merchant ?? "") === legacyMerchantKey(m.line.description) || shared(m.legacy!, m.line) > 0);
  }
  return out;
}

export interface InstallmentFact {
  row: number; purchaseDate: string; chargeDate: string | null; k: number; n: number;
  /** This instalment (agorot) and the original purchase amount as the issuer states it. */
  amount: number; total: number | null; type: string;
}

/** What the card statement itself says of an instalment line (no inference). */
export function installmentFacts(st: Awaited<ReturnType<typeof readStatement>>): InstallmentFact[] {
  const col = (name: string) => st.header.findIndex((h) => String(h).trim() === name);
  const total = col(CONFIG.statements.card.totalHeader);
  const type = col(CONFIG.statements.card.typeHeader);
  return st.lines.filter((l) => l.installment).map((l) => ({
    row: l.row, purchaseDate: l.date, chargeDate: l.chargeDate, k: l.installment!.k, n: l.installment!.n,
    amount: Math.abs(l.amount), total: total >= 0 ? (parseAmountText(String((l.raw as unknown[])[total] ?? "")) ?? null) : null, type: String((l.raw as unknown[])[type] ?? "").trim(),
  }));
}


// ── instalment purchases, statements, balances ──────────────────────────────

import { addMonthsClamped } from "@/domain/dates";
import { declareBalance } from "@/server/balances";
import { applyImport, createDraft, previewImport, updateDraft } from "@/server/imports";
import { type TransactionView, getTransaction, updateTransaction } from "@/server/transactions";
import type { TransactionInput } from "@/server/validate";

/** How a statement line is decided, and why (kept for the decision register). */
export interface LineDecision { source: "card" | "bank"; row: number; date: string; action: string; why: string; legacyId: string | null; v1Id: string | null }

const BANK_RULES = CONFIG.statements.bank.rules.map((r) => ({ test: new RegExp(r.pattern), decision: r.decision, why: r.why }));

const inputOf = (v: TransactionView): TransactionInput => {
  const t = v.transaction;
  return {
    kind: t.kind as TransactionInput["kind"], date: t.date, amount: t.amount, funding: t.funding, status: t.status, method: t.method, merchantId: t.merchantId, storeId: t.storeId, accountId: t.accountId,
    counterAccountId: t.counterAccountId, cardId: t.cardId, paymentMethodId: t.paymentMethodId, commitmentId: t.commitmentId, direction: t.direction, scheduleComplete: t.scheduleComplete, fixedVariable: t.fixedVariable,
    recurring: t.recurring, note: t.note, counterparty: t.counterparty, envelopeId: t.envelopeId, cashRounding: t.cashRounding, litersMilli: t.litersMilli, pricePerLiter: t.pricePerLiter,
    allocations: v.allocations.map((a) => ({ categoryId: a.categoryId, amount: a.amount, ...(a.label ? { label: a.label } : {}) })),
    settlements: v.settlements.map((x) => ({ date: x.date, amount: x.amount, status: x.status, accountId: x.accountId })),
  };
};

export async function reconstruct(db: FinDb, ctx: Ctx, src: ReturnType<typeof loadSource>) {
  const { t } = src;
  const ledger: Ledger = { map: {}, issues: [] };
  const decisions: LineDecision[] = [];
  const cardSt = await readStatement("card");
  const bankSt = await readStatement("bank");
  const cardMatches = matchLines("card", cardSt.lines, t.transactions);
  const bankMatches = matchLines("bank", bankSt.lines, t.transactions);
  if (cardSt.lines.some((l) => String((l.raw as unknown[])[cardSt.header.findIndex((h) => String(h).startsWith(CONFIG.statements.card.last4Header))] ?? "").trim() !== CONFIG.card.last4)) throw new Error("a card line is not of the declared card");

  // the instalment purchases: the statement's facts must be the ones the user confirmed (original amount, number, this instalment)
  const facts = installmentFacts(cardSt);
  // what the annual card statement says of the same purchases: each instalment it lists, with its own charge date and amount
  const annualCard = await readStatement("card", "annual");
  const annualFacts = installmentFacts(annualCard);
  const plans = facts.map((f) => {
    const match = cardMatches.find((m) => m.line.row === f.row)!;
    const confirmed = CONFIG.installmentPlans.filter((c) => match.line.description.includes(c.merchantIncludes) && (!c.purchaseDate || c.purchaseDate === f.purchaseDate));
    if (confirmed.length !== 1) throw new Error(`instalment line ${f.row}: not exactly one confirmed plan`);
    const c = confirmed[0]!;
    if (c.total !== f.total || c.count !== f.n || c.current !== f.amount || !match.legacy || !f.chargeDate) throw new Error(`instalment line ${f.row}: the statement does not state what the user confirmed`);
    if (c.equal && c.count * c.current !== c.total) throw new Error(`instalment line ${f.row}: declared equal, but the instalments do not add up to the purchase`);
    // statement evidence: this statement's instalment, and those the annual statement lists for the same purchase
    const sameLine = (a: InstallmentFact) => a.purchaseDate === f.purchaseDate && a.n === f.n && a.total === f.total && nameKey(annualCard.lines.find((l) => l.row === a.row)!.description) === nameKey(match.line.description);
    const evidence = new Map<number, { k: number; date: string; amount: number; from: "statement" | "annual" }>([[f.k, { k: f.k, date: f.chargeDate, amount: f.amount, from: "statement" }]]);
    for (const a of annualFacts.filter(sameLine)) {
      if (!a.chargeDate) throw new Error(`instalment line ${f.row}: an annual line has no charge date`);
      const known = evidence.get(a.k);
      if (known && (known.date !== a.chargeDate || known.amount !== a.amount)) throw new Error(`instalment line ${f.row}: the two statements disagree on instalment ${a.k}`);
      if (!known) evidence.set(a.k, { k: a.k, date: a.chargeDate, amount: a.amount, from: "annual" });
    }
    const evidenced = [...evidence.values()].sort((x, y) => x.k - y.k);
    const last = evidenced.at(-1)!;
    // the schedule is complete only when the statements list every instalment from the first one, and the remaining ones
    // (the issuer's regular instalment) bring the total exactly to the purchase: nothing is assumed otherwise
    const fromFirst = evidenced.every((e, i) => e.k === i + 1);
    const complete = fromFirst && evidenced.reduce((sum, e) => sum + e.amount, 0) + (f.n - last.k) * c.current === c.total;
    let future = complete ? Array.from({ length: f.n - last.k }, (_, i) => ({ k: last.k + i + 1, date: addMonthsClamped(last.date, i + 1), amount: c.current })) : [];
    // A financed purchase whose future payments the user approved: they total more than the purchase (the financing cost).
    // V1 never lets settlements exceed the purchase, and nothing splits a payment into principal and interest: each future
    // payment settles the purchase until it is paid off, and what a payment exceeds it by is a planned operation of the
    // estimated financing cost — expected cash in the schedule and the projections, never a recorded expense.
    const financing: { k: number; date: string; amount: number }[] = [];
    const approved = !complete && fromFirst ? c.futurePayments : undefined;
    if (approved) {
      if (last.k + approved.count !== f.n) throw new Error(`instalment line ${f.row}: the approved future payments do not complete the plan`);
      let rest = c.total - evidenced.reduce((sum, e) => sum + e.amount, 0);
      future = [];
      for (let i = 0; i < approved.count; i++) {
        const k = last.k + i + 1;
        const date = addMonthsClamped(last.date, i + 1);
        const part = Math.min(approved.amount, rest);
        rest -= part;
        if (part > 0) future.push({ k, date, amount: part });
        if (approved.amount - part > 0) financing.push({ k, date, amount: approved.amount - part });
      }
      if (rest !== 0 || financing.reduce((sum, x) => sum + x.amount, 0) !== (c.unconfirmedFinancingCost ?? -1)) throw new Error(`instalment line ${f.row}: the approved future payments do not give the purchase plus the estimated financing cost`);
    }
    return { f, legacy: match.legacy, confirmed: c, schedule: complete || approved ? ("complete" as const) : ("partial" as const), financed: approved ?? null, financing, evidenced, future, firstDebit: evidenced[0]!.date };
  });
  if (plans.length !== CONFIG.installmentPlans.length) throw new Error("the confirmed instalment purchases are not all on the statement");

  // loan movements named by the user on the bank statement
  const loanLines = CONFIG.loans.flatMap((l) => l.bankLines.map((b) => {
    const hits = bankSt.lines.filter((x) => x.description.includes(b.pattern) && Math.abs(x.amount) === b.amount && (b.role === "proceeds") === x.amount > 0);
    if (hits.length !== 1) throw new Error(`loan ${l.key}: not exactly one bank line for its ${b.role}`);
    return { loan: l, role: b.role, line: hits[0]!, legacy: bankMatches.find((m) => m.line.row === hits[0]!.row)!.legacy };
  }));

  // legacy rows that are not rebuilt as plain expenses
  const later = new Map<string, string>();
  for (const p of plans) later.set(p.legacy.id, "instalment purchase");
  for (const l of loanLines) if (l.legacy) later.set(l.legacy.id, `loan ${l.loan.key} ${l.role}`);
  const core = await reconstructLegacy(db, ctx, src, ledger, { later });
  const { card, bank, cat, catByKey, v1Tx } = core;
  const put = (table: string, id: string, to: { table: string; id: string | null; note?: string }) => ((ledger.map[table] ??= {})[id] = to);

  // 9. instalment purchases: recognised once, on the purchase date, for the original amount.
  //    Nothing is marked as paid: an earlier instalment is confirmed only by a statement (later imports can reconcile it).
  for (const p of plans) {
    const { f } = p;
    const x = p.legacy;
    const created = await createEntry(
      db, ctx,
      { draft: { ...emptyDraft("installment", f.purchaseDate, `card:${card.id}`), amount: toShekelsString(f.total!), categoryId: cat(x.category_id) ?? catByKey.get("other")!, installments: { count: String(f.n), first: p.firstDebit, fees: "" } }, merchantName: x.merchant?.trim() ? x.merchant.trim().slice(0, 80) : null },
      today,
    );
    const id = created.transaction.transaction.id;
    const view = await getTransaction(db, ctx, id);
    const input = inputOf(view);
    const account = view.settlements[0]!.accountId;
    const listed = `paiements ${p.evidenced.map((e) => e.k).join(", ")} sur ${f.n} listés par les relevés de carte`;
    const note = p.financed
      ? `Achat en ${f.n} fois, financé ; ${listed} ; ${p.financed.count} paiements de ${toShekelsString(p.financed.amount)} ₪ restent à venir (approuvés le ${p.financed.approved}) : ils soldent l'achat, l'excédent (coût de financement estimé, non confirmé) est une opération prévue, pas une dépense`
      : p.schedule === "complete"
      ? `Achat en ${f.n} fois ; ${listed} ; les ${p.future.length} suivants sont attendus chaque mois (mensualité de l'émetteur : ${toShekelsString(p.confirmed.current)} ₪)`
      : `Achat en ${f.n} fois${p.confirmed.creditPlan ? " (plan de crédit avec intérêts, non répartis)" : ""} ; ${listed} ; les autres paiements ne sont pas dans les relevés : échéancier à compléter`;
    await updateTransaction(db, ctx, id, view.transaction.revision, {
      ...input,
      note: [x.note, note].filter(Boolean).join(" — ").slice(0, 300),
      // the legacy row had no category: the purchase stays uncategorised
      allocations: x.category_id ? input.allocations : (input.allocations ?? []).map((a) => ({ ...a, categoryId: null })),
      envelopeId: core.envelopeFor(x),
      scheduleComplete: p.schedule === "complete",
      // one settlement per instalment the statements list (its own charge date and amount) — then, when the schedule is complete, the future ones
      settlements: [...p.evidenced, ...p.future].map((e) => ({ date: e.date, amount: e.amount, status: "expected" as const, accountId: account })),
    });
    // the estimated financing cost of the approved future payments: a planned operation (one occurrence), not a transaction
    for (const fc of p.financing) {
      const rule = await createRule(db, ctx, {
        name: "Coût de financement estimé (achat financé, non confirmé)", endDate: fc.date,
        version: { kind: "expense", amount: fc.amount, amountKnown: false, frequency: "y1", anchor: fc.date, day: Number(fc.date.slice(8)), categoryId: catByKey.get("financial_fees")!, merchantId: null, payment: { kind: "card", accountId: null, cardId: card.id, methodId: null }, commitmentId: null },
      });
      put("installmentPlans.financing", `${x.id}:${fc.k}`, { table: "fin.recurring_rules", id: rule.id, note: `estimated financing cost of payment ${fc.k}: planned once on ${fc.date}, never a recorded expense` });
    }
    v1Tx.set(x.id, id);
    put("transactions", x.id, { table: "fin.transactions", id, note: `instalment purchase rebuilt: ${f.total} agorot on ${f.purchaseDate}, ${f.n} instalments, ${p.schedule} schedule (legacy: instalment ${f.k} as an expense of ${x.amount})` });
    await inTransaction(db, async (tx) => {
      await tx.update(fin.transactions).set({ legacyImportKey: x.import_key }).where(and(eq(fin.transactions.ownerId, ctx.ownerId), eq(fin.transactions.id, id)));
      await audit(tx, ctx, { entity: "transaction", entityId: id, action: "restore-legacy-key", after: { legacyImportKey: true } });
    });
  }

  // 9b. loans: the proceeds are a borrowing on the loan (never income); a repayment whose principal / interest split the
  //     lender has not stated cannot be written as a V1 repayment — its bank line stays pending and nothing is invented
  const loanTx = new Map<number, string>();
  for (const l of loanLines) {
    if (l.role === "proceeds") {
      const e = await createEntry(db, ctx, { draft: { ...emptyDraft("loan_in", l.line.date, "cash"), amount: toShekelsString(l.line.amount), accountId: bank.id, commitmentId: core.loans.get(l.loan.key)!, note: "Déblocage du prêt (relevé bancaire)" }, merchantName: null }, today);
      loanTx.set(l.line.row, e.transaction.transaction.id);
      if (l.legacy) put("transactions", l.legacy.id, { table: "fin.transactions", id: e.transaction.transaction.id, note: `loan ${l.loan.key} proceeds` });
    } else if (l.legacy) {
      put("transactions", l.legacy.id, { table: "fin.statement_lines", id: null, note: `loan ${l.loan.key} repayment of ${l.line.date}: principal / interest split unknown — kept as a pending bank line, not an expense` });
      ledger.issues.push({ id: `loan-repayment:${l.legacy.id}`, severity: "decision", subject: "loan", detail: `échéance du prêt ${l.loan.key} du ${l.line.date} : répartition capital / intérêts inconnue ; ni dépense ni remboursement créés, ligne bancaire en attente` });
    }
  }

  // 10. the card statement, through the V1 import. A period is required to apply it; the file only states its billing month,
  //     so the range of its purchase dates is given and the coverage it would claim is withdrawn right after (step 10b).
  const cardBatch = (await createDraft(db, ctx, { source: { kind: "card", cardId: card.id }, fileName: cardSt.name, bytes: cardSt.bytes }, today)) as unknown as string;
  const purchaseDates = cardSt.lines.filter((l) => !l.installment).map((l) => l.date).sort();
  const cardPeriod = { from: purchaseDates[0]!, to: purchaseDates.at(-1)! };
  {
    const [b0] = await db.select().from(fin.importBatches).where(eq(fin.importBatches.id, cardBatch));
    await updateDraft(db, ctx, cardBatch, b0!.revision, { period: cardPeriod });
  }
  const cardPlan = await previewImport(db, ctx, cardBatch, today);
  const cardDecisions = [];
  for (const l of cardPlan.lines) {
    const m = cardMatches.find((x) => x.line.row === l.line.row)!;
    const plan = plans.find((p) => p.f.row === l.line.row);
    const txId = m.legacy ? (v1Tx.get(m.legacy.id) ?? null) : null;
    const note = (action: string, why: string) => decisions.push({ source: "card", row: l.line.row, date: l.line.date, action, why, legacyId: m.legacy?.id ?? null, v1Id: txId });
    if (!txId) {
      cardDecisions.push({ row: l.line.row, decision: { action: "later" as const } });
      note("later", "aucune opération de l'ancienne application pour cette ligne : laissée en attente");
      continue;
    }
    const view = await getTransaction(db, ctx, txId);
    const settlement = plan ? view.settlements.find((s) => s.date === plan.f.chargeDate && s.amount === plan.f.amount) : (view.settlements.find((s) => l.candidates.some((c) => c.settlementId === s.id)) ?? view.settlements[0]);
    if (!settlement || settlement.amount !== Math.abs(l.line.amount)) throw new Error(`statement row ${l.line.row}: no settlement of that amount on its operation`);
    const proposed = l.proposal.transactionId === txId && l.proposal.settlementId === settlement.id;
    const candidate = l.candidates.some((c) => c.transactionId === txId && c.settlementId === settlement.id);
    cardDecisions.push({ row: l.line.row, decision: { action: "match" as const, transactionId: txId, settlementId: settlement.id, ...(candidate ? {} : { manual: true }) } });
    const correction = m.legacy ? src.corrections.get(m.legacy.id) : undefined;
    note("match", `${plan ? `paiement ${plan.f.k}/${plan.f.n} de l'achat en plusieurs fois ; ` : ""}lien ${m.how}${correction ? " après correction du montant" : ""} ; commerçant ${m.merchantAgrees ? "concordant" : "non comparable (date et montant seuls)"}${proposed ? " ; aussi la proposition du moteur V1" : candidate ? " ; parmi les candidats du moteur V1" : " ; règle manuelle"}`);
  }
  const cardApplied = await applyImport(db, ctx, cardBatch, { token: cardPlan.token, expectedRevision: cardPlan.batch.revision, decisions: cardDecisions, rules: [] }, today);
  // 10b. no coverage is claimed for the card: the first and last purchase dates of a file do not prove that every day between them is covered
  await inTransaction(db, async (tx) => {
    const rows = await tx.update(fin.coveragePeriods).set({ active: false }).where(and(eq(fin.coveragePeriods.ownerId, ctx.ownerId), eq(fin.coveragePeriods.batchId, cardBatch))).returning();
    await audit(tx, ctx, { entity: "import", entityId: cardBatch, action: "restore-coverage-withdrawn", before: { active: true }, after: { active: false, periods: rows.length } });
  });

  // 11. the bank statement: the period it prints, then line by line
  const period = bankSt.title.map((r) => r.join(" ")).join(" ").match(new RegExp(CONFIG.statements.bank.periodPattern));
  const bankBatch = (await createDraft(db, ctx, { source: { kind: "bank", accountId: bank.id }, fileName: bankSt.name, bytes: bankSt.bytes }, today)) as unknown as string;
  if (!period) throw new Error("the bank statement does not state its period");
  const bankPeriod = { from: `${period[3]}-${period[2]}-${period[1]}`, to: `${period[6]}-${period[5]}-${period[4]}` };
  {
    const [b0] = await db.select().from(fin.importBatches).where(eq(fin.importBatches.id, bankBatch));
    await updateDraft(db, ctx, bankBatch, b0!.revision, { period: bankPeriod });
  }
  const bankPlan = await previewImport(db, ctx, bankBatch, today);
  const bankDecisions = [];
  for (const l of bankPlan.lines) {
    const m = bankMatches.find((x) => x.line.row === l.line.row)!;
    const loanLine = loanLines.find((x) => x.line.row === l.line.row);
    const txId = loanLine ? (loanTx.get(l.line.row) ?? null) : m.legacy ? (v1Tx.get(m.legacy.id) ?? null) : null;
    const note = (action: string, why: string, v1Id: string | null = txId) => decisions.push({ source: "bank", row: l.line.row, date: l.line.date, action, why, legacyId: m.legacy?.id ?? null, v1Id });
    const rule = BANK_RULES.find((r) => r.test.test(l.line.description.trim()));
    if (loanLine?.role === "repayment") {
      bankDecisions.push({ row: l.line.row, decision: { action: "later" as const } });
      note("later", `échéance du prêt ${loanLine.loan.key} : répartition capital / intérêts inconnue, ligne en attente (ni dépense, ni remboursement inventé)`, null);
    } else if (txId) {
      const view = await getTransaction(db, ctx, txId);
      const settlement = view.settlements.find((s) => s.accountId === bank.id && s.amount === Math.abs(l.line.amount));
      if (!settlement) throw new Error(`bank row ${l.line.row}: no settlement of that amount on its operation`);
      bankDecisions.push({ row: l.line.row, decision: { action: "match" as const, transactionId: txId, settlementId: settlement.id, ...(l.candidates.some((c) => c.transactionId === txId && c.settlementId === settlement.id) ? {} : { manual: true }) } });
      note("match", loanLine ? `déblocage du prêt ${loanLine.loan.key} : emprunt, jamais un revenu` : `lien ${m.how} ; commerçant ${m.merchantAgrees ? "concordant" : "non comparable"}${l.proposal.transactionId === txId ? " ; aussi la proposition du moteur V1" : ""}`);
    } else if (rule?.decision === "bill") {
      // a confirmed debit by the card issuer: money left the account; what it paid is not in the data — no expense, nothing attached
      bankDecisions.push({ row: l.line.row, decision: { action: "bill-new" as const, cardId: card.id, attach: [] } });
      note("bill-new", `${rule.why} : mouvement bancaire confirmé, sans dépense créée ; contenu non rapproché${Number(l.line.date.slice(8)) === CONFIG.card.debitDay ? " (jour de débit mensuel de la carte)" : " (nature exacte inconnue)"}`, null);
    } else if (rule?.decision.startsWith("income:")) {
      bankDecisions.push({ row: l.line.row, decision: { action: "create" as const, kind: "income" as const, categoryId: catByKey.get(rule.decision.split(":")[1]!)!, merchantName: null, merchantId: null, counterAccountId: null } });
      note("create income", rule.why, null);
    } else {
      bankDecisions.push({ row: l.line.row, decision: { action: "later" as const } });
      note("later", l.line.amount > 0 ? "crédit dont le relevé n'établit pas la nature" : "débit sans opération dans l'ancienne application", null);
    }
  }
  const bankApplied = await applyImport(db, ctx, bankBatch, { token: bankPlan.token, expectedRevision: bankPlan.batch.revision, decisions: bankDecisions, rules: [] }, today);

  // 13. balances printed on the bank statement: the balance at the end of each day that has movements.
  // Within a day the file's order is not the bank's processing order, so the end-of-day balance is the one printed
  // balance of that day that equals the previous end-of-day balance plus the day's movements (exact check, never a guess).
  const balanceCol = bankSt.header.findIndex((h) => String(h).trim() === CONFIG.statements.bank.balanceHeader);
  const days = new Map<string, { sum: number; printed: number[] }>();
  for (const l of bankSt.lines) {
    const b = parseAmountText(String((l.raw as unknown[])[balanceCol] ?? ""));
    const d = days.get(l.date) ?? { sum: 0, printed: [] };
    d.sum += l.amount;
    if (b !== null) d.printed.push(b);
    days.set(l.date, d);
  }
  const balances: { date: string; amount: number }[] = [];
  let previous: number | null = null;
  for (const [date, d] of [...days.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const end: number | null = previous === null ? (d.printed.length === 1 ? d.printed[0]! : null) : d.printed.includes(previous + d.sum) ? previous + d.sum : null;
    if (end === null) {
      ledger.issues.push({ id: `balances:${date}`, severity: "check", subject: "balances", detail: "le solde de fin de journée ne peut pas être établi à partir des soldes imprimés : non déclaré à partir de ce jour" });
      break;
    }
    balances.push({ date, amount: end });
    previous = end;
  }
  for (const b of balances) await declareBalance(db, ctx, { accountId: bank.id, date: b.date, amount: b.amount, note: "Relevé bancaire : solde en fin de journée" }, today);

  // 14. the learned merchant → category rules, as import rules of legacy origin
  let rules = 0;
  for (const r of t.category_rules) {
    if (r.merchant_key.length < 3 || r.merchant_key.length > 120) {
      ledger.issues.push({ id: `rule:${r.merchant_key.length}`, severity: "info", subject: "rule", detail: "une règle apprise fait moins de 3 caractères : non reprise (minimum V1)" });
      continue;
    }
    await inTransaction(db, async (tx) => {
      const [row] = await tx.insert(fin.importRules).values({ ownerId: ctx.ownerId, pattern: r.merchant_key, categoryId: cat(r.category_id), origin: "legacy" }).returning();
      await audit(tx, ctx, { entity: "import_rule", entityId: row!.id, action: "restore", after: row });
    });
    rules++;
  }
  return { ledger, decisions, plans, loanLines, cardMatches, bankMatches, core, cardSt, bankSt, cardApplied, bankApplied, cardPeriod, bankPeriod, balances, rules, cardBatch, bankBatch };
}

