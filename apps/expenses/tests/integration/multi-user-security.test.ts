/**
 * Multi-user security audit (2026-12-15) — two independent synthetic owners on the real migrations (PGlite).
 *
 * 1. Structure: every table of schema `fin` carries a NOT NULL `owner_id`; every foreign key between owned tables
 *    carries the owner, so a row can never point at another owner's row.
 * 2. Owner A builds a dataset across every domain through the services (accounts, card, categories, merchant, store,
 *    product, final receipt, operations, refund, loan, recurring rule, budget, envelope, goal, favourite, saved view,
 *    import draft, closed month with its report, verified email recipient).
 * 3. Owner B, who knows every identifier of A:
 *    - reads through every list / statistics / export service → nothing of A;
 *    - calls every exported service taking `(db, ctx, …)` with each kind of A identifier → refused, or nothing of A;
 *    - attempts the meaningful cross-owner operations with valid inputs → refused;
 *    - holds no row that references an A identifier.
 * 4. A's data is byte-identical before and after (a digest of every owned row).
 *
 * Synthetic data only; nothing here reaches a real database.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { beforeAll, describe, expect, it } from "vitest";

import { emptyDraft, type EntryDraft } from "@/domain/entry";
import { stateOf } from "@/domain/register";
import { DEFAULT_DASHBOARD } from "@/domain/stats/dashboard";
import { viewOf } from "@/domain/views";
import { createAccount, createCard, setAccountArchived, updateAccount } from "@/server/accounts";
import { declareBalance } from "@/server/balances";
import { setBudget } from "@/server/budgets";
import { previewBulk } from "@/server/bulk";
import { activeCategories, createCategory, ensureDefaultCategories, previewCategoryMerge, setCategoryArchived, updateCategory } from "@/server/categories";
import { closingView, confirmClosing, markReviewed, startClosing } from "@/server/closing";
import { createLoan } from "@/server/commitments";
import type { Ctx, FinDb } from "@/server/core";
import { type MailProvider, setRecipient, verifyRecipient } from "@/server/email";
import { createEntry, updateEntry } from "@/server/entry";
import { createEnvelope } from "@/server/envelopes";
import { exportJson } from "@/server/exports";
import { createFavorite } from "@/server/favorites";
import { applyImport, confirmRequirementStart, createDraft, previewImport } from "@/server/imports";
import { runJobs } from "@/server/jobs";
import { createMerchant, createStore } from "@/server/merchants";
import type { PdfRenderer } from "@/server/pdf";
import { createProduct } from "@/server/products";
import { recategorizeReceiptLines, saveReceipt } from "@/server/receipts";
import { createRule } from "@/server/recurring";
import { queryRegister } from "@/server/register";
import { reportHtml, reportPdf } from "@/server/reports";
import { createGoal } from "@/server/savings";
import { expensesView, overview } from "@/server/stats";
import { deleteTransaction } from "@/server/transactions";
import { createView, deleteView, duplicateView, updateView } from "@/server/views";

import { createTestDb, newOwner } from "../support/pglite";

type Client = Awaited<ReturnType<typeof createTestDb>>["client"];
let db: FinDb;
let client: Client;
const q = async <T,>(text: string, params: unknown[] = []) => (await client.query<T>(text, params)).rows;

const today = "2026-11-18";
const MARK = "OWNERA-MARK";
const enc = (s: string) => new TextEncoder().encode(s);
const BANK_HEAD = "תאריך,תאריך ערך,תיאור,אסמכתא,חובה,זכות";
const draft = (over: Partial<EntryDraft>): EntryDraft => ({ ...emptyDraft("expense", today, "cash"), ...over });
const fakePdf: PdfRenderer = { async render(html) { return { pdf: enc(`%PDF-1.7 fake ${html.length}`), pages: 1 }; } };
const mailer: MailProvider & { tokens: string[] } = {
  tokens: [],
  async send(m) {
    const token = /token=([A-Za-z0-9_-]+)/.exec(m.text)?.[1];
    if (token) mailer.tokens.push(token);
    return { id: `id:${m.idempotencyKey}` };
  },
};

beforeAll(async () => {
  const t = await createTestDb();
  db = t.db as unknown as FinDb;
  client = t.client;
}, 120_000);

/** Tables of schema `fin` and whether they carry a NOT NULL owner_id. */
async function finTables() {
  return q<{ t: string; owned: boolean | null; hasId: boolean }>(
    `select c.relname t,
            (select a.attnotnull from pg_attribute a where a.attrelid = c.oid and a.attname = 'owner_id' and not a.attisdropped) owned,
            exists (select 1 from pg_attribute a where a.attrelid = c.oid and a.attname = 'id' and not a.attisdropped) "hasId"
       from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'fin' and c.relkind in ('r','p') order by 1`,
  );
}
const asList = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : String(v).replace(/^\{|\}$/g, "").split(",").filter(Boolean));

describe("structure", () => {
  it("every table of the financial schema has a NOT NULL owner_id", async () => {
    const tables = await finTables();
    expect(tables.length).toBeGreaterThan(30);
    expect(tables.filter((r) => r.owned !== true).map((r) => r.t)).toEqual([]);
  });

  it("every foreign key between owned tables carries the owner on both sides", async () => {
    const fks = await q<{ name: string; t: string; ft: string; cols: unknown; fcols: unknown }>(
      `select con.conname name, cl.relname t, fcl.relname ft,
              (select array_agg(a.attname::text order by k.i) from unnest(con.conkey) with ordinality k(n, i) join pg_attribute a on a.attrelid = con.conrelid and a.attnum = k.n) cols,
              (select array_agg(a.attname::text order by k.i) from unnest(con.confkey) with ordinality k(n, i) join pg_attribute a on a.attrelid = con.confrelid and a.attnum = k.n) fcols
         from pg_constraint con join pg_class cl on cl.oid = con.conrelid join pg_namespace n on n.oid = cl.relnamespace join pg_class fcl on fcl.oid = con.confrelid
        where con.contype = 'f' and n.nspname = 'fin'`,
    );
    expect(fks.length).toBeGreaterThan(50);
    const unscoped = fks.filter((f) => {
      const cols = asList(f.cols);
      const fcols = asList(f.fcols);
      const i = cols.indexOf("owner_id");
      return i < 0 || fcols[i] !== "owner_id";
    });
    expect(unscoped.map((f) => `${f.name} (${f.t} → ${f.ft})`)).toEqual([]);
  });
});

describe("two owners", () => {
  const A: Ctx = { ownerId: newOwner("ownerA"), origin: "user" };
  const B: Ctx = { ownerId: newOwner("ownerB"), origin: "user" };
  const ids = {} as Record<string, string>;
  let aIds = new Set<string>();
  let sample: { table: string; id: string }[] = [];
  let before = "";

  /** Digest of every row an owner holds, table by table. */
  async function fingerprint(owner: string) {
    const parts: string[] = [];
    for (const { t } of await finTables()) {
      const [r] = await q<{ h: string; n: number }>(`select md5(coalesce(string_agg(x::text, '|' order by x::text), '')) h, count(*)::int n from fin."${t}" x where owner_id = $1`, [owner]);
      parts.push(`${t}:${r!.n}:${r!.h}`);
    }
    return parts.join("\n");
  }
  const text = (v: unknown) => JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? String(x) : x instanceof Uint8Array ? Buffer.from(x).toString("latin1") : x)) ?? "";
  /** What of A a value shows: the marker of A's names, or an A identifier other than the ones B passed in. */
  const leaks = (v: unknown, passed: readonly unknown[] = []) => {
    const s = text(v);
    const echoed = new Set(passed.filter((p): p is string => typeof p === "string"));
    return [...(s.includes(MARK) ? ["marker"] : []), ...[...aIds].filter((id) => !echoed.has(id) && s.includes(id))];
  };
  const refused = async (p: Promise<unknown>) => {
    const r = await p.then(
      (v) => ({ ok: true as const, v }),
      (e: unknown) => ({ ok: false as const, e }),
    );
    return r;
  };

  beforeAll(async () => {
    // ── owner A: a closed month with its report first (October), then every other domain (November) ──
    await ensureDefaultCategories(db, A);
    const cats = await activeCategories(db, A);
    const cat = (k: string) => cats.find((c) => c.defaultKey === k)!.id;
    const bank = await createAccount(db, A, { name: `${MARK} banque`, type: "bank" }, today);
    await confirmRequirementStart(db, A, `acc:${bank.id}`);
    const oct = await createEntry(db, A, { draft: draft({ amount: "120", date: "2026-10-01", categoryId: cat("groceries"), note: `${MARK} note` }), merchantName: `${MARK} commerce` }, today);
    await createEntry(db, A, { draft: draft({ amount: "80", date: "2026-10-12", categoryId: cat("groceries") }), merchantName: `${MARK} commerce` }, today);
    await declareBalance(db, A, { accountId: bank.id, date: "2026-10-31", amount: 480000 }, today);
    await startClosing(db, A, "2026-10", today);
    for (const step of ["savings", "summary"] as const) await markReviewed(db, A, { month: "2026-10", step, reviewed: true }, today);
    const v = await closingView(db, A, "2026-10", today);
    const closed = await confirmClosing(db, A, { month: "2026-10", dataRev: v.row!.dataRev }, today);
    await runJobs(db, { renderer: fakePdf, mailer, appUrl: "https://app.test" }, { ownerId: A.ownerId });
    await setRecipient(db, A, { address: "owner-a@example.test" }, { mailer, appUrl: "https://app.test", locale: "fr" });
    ids.token = mailer.tokens.at(-1)!;

    const custom = await createCategory(db, A, { name: `${MARK} catégorie`, kind: "expense" });
    await createAccount(db, A, { name: `${MARK} espèces`, type: "cash" }, today);
    const { card } = await createCard(db, A, { accountId: bank.id, name: `${MARK} carte`, last4: "4821", config: { debitType: "immediate", debitDay: null }, effectiveFrom: { mode: "custom", month: "2026-01" } }, today);
    const merchant = await createMerchant(db, A, { name: `${MARK} marchand`, kind: "supermarket" });
    const store = await createStore(db, A, { merchantId: merchant.id, name: `${MARK} magasin`, address: "Rue fictive 1" });
    const product = await createProduct(db, A, { name: `${MARK} produit` });
    const receipt = await saveReceipt(db, A, { kind: "personal", storeId: store.id, date: "2026-11-10", defaultCategoryId: cat("groceries"), payment: `card:${card.id}`, lines: [{ productId: product.id, label: `${MARK} ligne`, quantityMilli: 1000, unitPrice: 1234 }], finalize: true }, today);
    const nov = await createEntry(db, A, { draft: draft({ amount: "300", date: "2026-11-03", categoryId: custom.id, payment: `card:${card.id}`, note: `${MARK} achat` }), merchantName: null }, today);
    await createEntry(db, A, { draft: draft({ kind: "refund", amount: "40", date: "2026-11-12", linkedTo: nov.transaction.transaction.id }), merchantName: null }, today);
    await createLoan(db, A, { name: `${MARK} prêt`, lender: `${MARK} banque`, initialPrincipal: 2_000_000, monthlyPayment: 60_000, startDate: "2026-01-10", expectedEndDate: "2029-01-10", accountId: bank.id, rate: { kind: "fixed", fixedRate: 30_000 }, outstanding: { date: "2026-10-31", amount: 1_500_000, source: "Relevé" } }, today);
    await createRule(db, A, { name: `${MARK} règle`, endDate: null, version: { kind: "expense", amount: 18000, amountKnown: true, frequency: "m1", anchor: "2026-11-25", categoryId: cat("home"), merchantId: null, payment: { kind: "account", accountId: bank.id, cardId: null, methodId: null }, commitmentId: null } });
    await setBudget(db, A, { categoryId: cat("groceries"), amount: 200000, pace: "linear", effectiveFrom: { mode: "custom", month: "2026-11" } }, today);
    await createEnvelope(db, A, { name: `${MARK} enveloppe`, allocation: 120000, categoryIds: [custom.id], effectiveFrom: { mode: "custom", month: "2026-11" } }, today);
    await createGoal(db, A, { kind: "spending", name: `${MARK} objectif`, scope: "method", method: "cash", amount: 300000 }, today);
    await createFavorite(db, A, `${MARK} favori`, { kind: "expense", categoryId: custom.id, payment: `card:${card.id}` });
    const view = await createView(db, A, `${MARK} vue`, viewOf(stateOf({ filters: { categoryIds: [custom.id] } }), "all"));
    const batch = await createDraft(db, A, { source: { kind: "bank", accountId: bank.id }, fileName: `${MARK}.csv`, bytes: enc(`${BANK_HEAD}\n10/11/2026,10/11/2026,${MARK} débit,7001,49.50,\n`) }, today);

    Object.assign(ids, {
      bank: bank.id,
      card: card.id,
      custom: custom.id,
      merchant: merchant.id,
      store: store.id,
      product: product.id,
      receipt: receipt.id,
      receiptRev: String(receipt.revision),
      tx: nov.transaction.transaction.id,
      txRev: String(nov.transaction.transaction.revision),
      octTx: oct.transaction.transaction.id,
      view: view.id,
      batch,
      report: closed.reportIds[0]!,
    });
    const [item] = await q<{ id: string }>(`select id from fin.receipt_items where owner_id = $1 and receipt_id = $2 limit 1`, [A.ownerId, ids.receipt]);
    ids.item = item!.id;

    // every identifier A holds, and one of each table for the systematic calls
    const all: { table: string; id: string }[] = [];
    for (const { t, hasId } of await finTables()) {
      if (!hasId) continue;
      for (const r of await q<{ id: string }>(`select id::text id from fin."${t}" where owner_id = $1 order by 1`, [A.ownerId])) all.push({ table: t, id: r.id });
    }
    aIds = new Set(all.map((r) => r.id).filter((id) => id.length >= 8));
    sample = [...new Map(all.map((r) => [r.table, r])).values()];

    // ── owner B: an ordinary new user with a little data of its own ──
    await ensureDefaultCategories(db, B);
    const bBank = await createAccount(db, B, { name: "B banque", type: "bank" }, today);
    ids.bBank = bBank.id;
    ids.bCat = (await activeCategories(db, B)).find((c) => c.defaultKey === "groceries")!.id;
    await createEntry(db, B, { draft: draft({ amount: "55", date: "2026-11-04", categoryId: ids.bCat }), merchantName: "B commerce" }, today);

    before = await fingerprint(A.ownerId);
  }, 300_000);

  it("A's dataset spans the domains (the audit has something to find)", () => {
    expect(sample.length).toBeGreaterThan(25);
    expect(aIds.size).toBeGreaterThan(60);
    expect(ids.report).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("B's reads — register, statistics, review, export — show nothing of A", async () => {
    const label = () => "x";
    const reads: [string, unknown][] = [];
    for (const perspective of ["transaction", "settlement"] as const) {
      reads.push([`register ${perspective}`, await queryRegister(db, B, { perspective, showIncoming: true, showNonBudgetary: true, limit: 500 }, label)]);
      // A's identifiers in B's filters select nothing
      const r = await queryRegister(db, B, { perspective, filters: { categoryIds: [ids.custom!], merchantIds: [ids.merchant!] }, limit: 500 }, label).catch((e: unknown) => ({ refused: String(e) }));
      reads.push([`register filtered by A ids ${perspective}`, r]);
      if ("lines" in r) expect(r.lines).toEqual([]);
    }
    for (const month of ["2026-10", "2026-11"]) {
      for (const perspective of ["purchase", "settlement"] as const) {
        const query = { period: { key: "pick", month, from: null, to: null }, compare: "none", perspective } as never;
        reads.push([`expenses ${month}`, await expensesView(db, B, query, today)]);
        reads.push([`overview ${month}`, await overview(db, B, query, today, DEFAULT_DASHBOARD)]);
      }
      reads.push([`closing ${month}`, await closingView(db, B, month, today)]);
    }
    reads.push(["export", await exportJson(db, B)]);
    for (const [name, value] of reads) expect([name, leaks(value, [ids.custom, ids.merchant])]).toEqual([name, []]);
    // control: the detector does see A's data when A reads it
    expect(leaks(await exportJson(db, A))).toContain("marker");
    expect(leaks(await queryRegister(db, A, { showIncoming: true, showNonBudgetary: true, limit: 500 }, label)).length).toBeGreaterThan(0);
    expect(leaks(await reportHtml(db, A, ids.report!, { fonts: false }))).not.toEqual([]);
  }, 120_000);

  it("B cannot act on A's rows with valid inputs: every attempt is refused", async () => {
    const attempts: [string, Promise<unknown>][] = [
      ["update A's operation", updateEntry(db, B, ids.tx!, Number(ids.txRev), { draft: draft({ amount: "1" }), merchantName: null }, today)],
      ["delete A's operation", deleteTransaction(db, B, ids.tx!, Number(ids.txRev))],
      ["recategorise A's receipt", recategorizeReceiptLines(db, B, ids.receipt!, Number(ids.receiptRev), { lines: [{ itemId: ids.item!, categoryId: ids.bCat! }] })],
      ["rename A's view", updateView(db, B, ids.view!, { name: "pris" })],
      ["duplicate A's view", duplicateView(db, B, ids.view!, "copie")],
      ["delete A's view", deleteView(db, B, ids.view!)],
      ["rename A's account", updateAccount(db, B, ids.bank!, { name: "pris" })],
      ["archive A's account", setAccountArchived(db, B, ids.bank!, true)],
      ["rename A's category", updateCategory(db, B, ids.custom!, { name: "pris" })],
      ["archive A's category", setCategoryArchived(db, B, ids.custom!, true)],
      ["merge B's category into A's", previewCategoryMerge(db, B, ids.bCat!, ids.custom!, today)],
      ["book on A's category", createEntry(db, B, { draft: draft({ amount: "10", categoryId: ids.custom! }), merchantName: null }, today)],
      ["pay with A's card", createEntry(db, B, { draft: draft({ amount: "10", payment: `card:${ids.card}` }), merchantName: null }, today)],
      ["pay from A's account", createEntry(db, B, { draft: draft({ amount: "10", payment: `bank:${ids.bank}` }), merchantName: null }, today)],
      ["refund A's purchase", createEntry(db, B, { draft: draft({ kind: "refund", amount: "10", linkedTo: ids.tx! }), merchantName: null }, today)],
      ["receipt in A's store with A's product", saveReceipt(db, B, { kind: "personal", storeId: ids.store!, date: "2026-11-10", defaultCategoryId: ids.bCat!, payment: "cash", lines: [{ productId: ids.product!, label: "x", quantityMilli: 1000, unitPrice: 100 }], finalize: true }, today)],
      ["A's report PDF", reportPdf(db, B, ids.report!)],
      ["A's report HTML", reportHtml(db, B, ids.report!, { fonts: false })],
      ["A's email verification token", verifyRecipient(db, B, ids.token!)],
      ["preview A's import", previewImport(db, B, ids.batch!, today)],
      ["apply A's import", applyImport(db, B, ids.batch!, { token: "x".repeat(16), expectedRevision: 1, decisions: [] }, today)],
    ];
    const accepted: string[] = [];
    for (const [name, p] of attempts) {
      const r = await refused(p);
      if (r.ok) accepted.push(`${name}: ${text(r.v).slice(0, 120)}`);
    }
    expect(accepted).toEqual([]);
    // bulk: A's operation is never eligible for B
    for (const change of [{ type: "category", categoryId: ids.bCat! }, { type: "note", value: "pris" }, { type: "delete" }] as const) {
      const bulk = await refused(previewBulk(db, B, [ids.tx!], change));
      if (bulk.ok) expect(leaks(bulk.v, [ids.tx])).toEqual([]);
      if (bulk.ok) expect((bulk.v as { eligible: unknown[] | number }).eligible).toSatisfy((e: unknown[] | number) => (Array.isArray(e) ? e.length === 0 : e === 0));
    }
  }, 120_000);

  it("every exported service, called by B with each kind of A identifier, refuses or returns nothing of A", async () => {
    const dir = join(import.meta.dirname, "../../server");
    const services: { name: string; fn: (...a: unknown[]) => Promise<unknown> }[] = [];
    for (const f of readdirSync(dir).filter((x) => x.endsWith(".ts"))) {
      const src = readFileSync(join(dir, f), "utf8");
      const names = [...src.matchAll(/^export async function (\w+)\(\s*db: \w+,\s*ctx: Ctx\b/gm)].map((m) => m[1]!);
      if (!names.length) continue;
      const mod = (await import(/* @vite-ignore */ pathToFileURL(join(dir, f)).href)) as Record<string, unknown>;
      for (const name of names) if (typeof mod[name] === "function") services.push({ name: `${f.replace(/\.ts$/, "")}.${name}`, fn: mod[name] as (...a: unknown[]) => Promise<unknown> });
    }
    expect(services.length).toBeGreaterThan(150);
    // Internal helpers that receive a month already validated by every caller (closingView, monthReviewView, the
    // closing steps): fed a non-month directly they start their parallel reads before the date arithmetic throws,
    // which leaves rejections nobody awaits. Not reachable from a request; their ownership is exercised through
    // closingView above.
    const internal = new Set(["closing.closingFacts", "month-review.monthReviewFacts"]);
    // `today` is always the server's own business date (never a user input): every shape ends with a valid one
    const shapes = (id: string): unknown[][] => [[id, today], [id, 1, today], [id, id, today], [id, 1, {}, today]];
    const found: string[] = [];
    let calls = 0;
    let answered = 0;
    for (const s of services.filter((x) => !internal.has(x.name))) {
      for (const args of [[], [today], ...sample.flatMap(({ id }) => shapes(id))]) {
        calls++;
        const r = await refused(Promise.resolve().then(() => s.fn(db, B, ...args)));
        if (!r.ok) continue;
        answered++;
        const l = leaks(r.v, args);
        if (l.length) found.push(`${s.name}(${args.map((a) => (typeof a === "string" && aIds.has(a) ? sample.find((x) => x.id === a)?.table : typeof a)).join(", ")}): ${l.slice(0, 3).join(", ")}`);
      }
    }
    console.info(`[multi-user] ${services.length} services, ${calls} calls by B with A's identifiers, ${answered} answered without error`);
    expect(found).toEqual([]);
  }, 900_000);

  it("afterwards: A's data is unchanged, and no row of B references anything of A", async () => {
    expect(await fingerprint(A.ownerId)).toBe(before);
    const refs: string[] = [];
    for (const { t } of await finTables()) {
      const rows = await q<{ x: string }>(`select x::text x from fin."${t}" x where owner_id = $1`, [B.ownerId]);
      for (const { x } of rows) {
        if (x.includes(MARK)) refs.push(`${t}: marker`);
        for (const id of aIds) if (x.includes(id)) refs.push(`${t}: ${sample.find((s) => s.id === id)?.table ?? "an A row"}`);
      }
    }
    expect(refs).toEqual([]);
  }, 300_000);
});
