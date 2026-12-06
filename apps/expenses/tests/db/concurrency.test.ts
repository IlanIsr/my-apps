/**
 * Real Neon Postgres: migrations from scratch, the production drivers,
 * atomicity and concurrent mutations. Run with `pnpm --filter expenses test:db`.
 * Skipped when no guarded test database is configured.
 */
import { type PoolClient, Pool, neon } from "@neondatabase/serverless";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/neon-serverless";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import * as fin from "@/db/fin";
import { type FinDb, ServiceError } from "@/server/core";
import { emptyDraft } from "@/domain/entry";
import { createEntry } from "@/server/entry";
import { closeEnvelopeMonth, createEnvelope } from "@/server/envelopes";
import { confirmOccurrence, createRule } from "@/server/recurring";
import { applyImport, createDraft, draftView, previewImport, updateDraft } from "@/server/imports";
import { saveReceipt } from "@/server/receipts";
import { allocateSavings } from "@/server/savings";
import { createTransaction, getTransaction, updateTransaction } from "@/server/transactions";

import { resetTestDatabase, testDatabaseUrl } from "../support/neon-test";

const url = testDatabaseUrl();
const suite = url ? describe : describe.skip;

let pool: Pool;
let n = 0;
const owner = () => `dbtest_${Date.now().toString(36)}_${++n}`;

async function one<T>(c: Pool | PoolClient, sql: string, params: unknown[] = []): Promise<T> {
  return (await c.query(sql, params)).rows[0] as T;
}
const id = async (c: Pool | PoolClient, sql: string, params: unknown[] = []) => (await one<{ id: string }>(c, sql, params)).id;

async function seedExpense(o: string, amount: number) {
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    const cat = await id(c, "insert into fin.categories (owner_id, kind, name) values ($1,'expense','C') returning id", [o]);
    const t = await id(c, "insert into fin.transactions (owner_id, kind, date, amount) values ($1,'expense','2026-11-10',$2) returning id", [o, amount]);
    await c.query("insert into fin.transaction_allocations (owner_id, transaction_id, category_id, amount) values ($1,$2,$3,$4)", [o, t, cat, amount]);
    await c.query("COMMIT");
    return { t, cat };
  } finally {
    c.release();
  }
}

suite("real Postgres (Neon test branch)", () => {
  beforeAll(async () => {
    await resetTestDatabase(url!);
    pool = new Pool({ connectionString: url!, max: 6 });
  }, 180_000);

  afterAll(async () => {
    await pool?.end();
  });

  it("applies every migration from scratch", async () => {
    const r = await one<{ n: number }>(pool, "select count(*)::int n from information_schema.tables where table_schema = 'fin' and table_type = 'BASE TABLE'");
    expect(r.n).toBe(55);
  });

  it("neon-http batch is atomic: one failing statement rolls back the others", async () => {
    const o = owner();
    const sql = neon(url!);
    await expect(
      sql.transaction([
        sql`insert into fin.accounts (owner_id, name, type) values (${o}, 'A', 'bank')`,
        sql`insert into fin.accounts (owner_id, name, type) values (${o}, 'B', 'not-a-type')`,
      ]),
    ).rejects.toThrow(/accounts_type_ck/);
    const r = await one<{ n: number }>(pool, "select count(*)::int n from fin.accounts where owner_id = $1", [owner()]);
    expect(r.n).toBe(0);
    const mine = await sql`select count(*)::int as n from fin.accounts where owner_id = ${o}`;
    expect(mine[0]!.n).toBe(0);
  });

  it("deferred aggregate checks hold under concurrent settlements on the same transaction", async () => {
    const o = owner();
    const { t } = await seedExpense(o, 300);
    const a = await pool.connect();
    const b = await pool.connect();
    try {
      await a.query("BEGIN");
      await b.query("BEGIN");
      await a.query("insert into fin.transaction_settlements (owner_id, transaction_id, date, amount, status) values ($1,$2,'2026-11-20',200,'expected')", [o, t]);
      // B blocks on the transaction row lock taken by A's trigger
      const bInsert = b.query("insert into fin.transaction_settlements (owner_id, transaction_id, date, amount, status) values ($1,$2,'2026-11-21',200,'expected')", [o, t]);
      await new Promise((r) => setTimeout(r, 300));
      await a.query("COMMIT");
      await bInsert;
      await expect(b.query("COMMIT")).rejects.toThrow(/settlements-total/);
    } finally {
      await b.query("ROLLBACK").catch(() => {});
      a.release();
      b.release();
    }
    const total = await one<{ s: string }>(pool, "select coalesce(sum(amount),0)::text s from fin.transaction_settlements where transaction_id = $1", [t]);
    expect(Number(total.s)).toBe(200);
  });

  it("concurrent refunds can never exceed the purchase", async () => {
    const o = owner();
    const { t: purchase } = await seedExpense(o, 1000);
    const refund = () => id(pool, "insert into fin.transactions (owner_id, kind, date, amount) values ($1,'refund','2026-11-25',600) returning id", [o]);
    const [r1, r2] = await Promise.all([refund(), refund()]);
    const link = async (r: string) => {
      const c = await pool.connect();
      try {
        await c.query("BEGIN");
        await c.query("insert into fin.transaction_links (owner_id, from_id, from_kind, to_id, to_kind, type) values ($1,$2,'refund',$3,'expense','refund_of')", [o, r, purchase]);
        await new Promise((res) => setTimeout(res, 200));
        await c.query("COMMIT");
        return "ok";
      } catch (e) {
        await c.query("ROLLBACK").catch(() => {});
        return String((e as Error).message);
      } finally {
        c.release();
      }
    };
    const results = await Promise.all([link(r1), link(r2)]);
    expect(results.filter((x) => x === "ok")).toHaveLength(1);
    expect(results.find((x) => x !== "ok")).toMatch(/link-total-exceeds-purchase/);
  });

  it("concurrent category moves cannot create a third level", async () => {
    const o = owner();
    const cat = (name: string) => id(pool, "insert into fin.categories (owner_id, kind, name) values ($1,'expense',$2) returning id", [o, name]);
    const [p, q, x] = await Promise.all([cat("P"), cat("Q"), cat("X")]);
    const move = async (child: string, parent: string) => {
      const c = await pool.connect();
      try {
        await c.query("BEGIN");
        await c.query("update fin.categories set parent_id = $1 where id = $2", [parent, child]);
        await new Promise((res) => setTimeout(res, 200));
        await c.query("COMMIT");
        return "ok";
      } catch (e) {
        await c.query("ROLLBACK").catch(() => {});
        return String((e as Error).message);
      } finally {
        c.release();
      }
    };
    // X under P, and concurrently P under Q: together they would make Q > P > X
    const results = await Promise.all([move(x, p), move(p, q)]);
    expect(results.filter((r) => r === "ok")).toHaveLength(1);
    const depth = await one<{ n: number }>(
      pool,
      "select count(*)::int n from fin.categories c join fin.categories p on p.id = c.parent_id where c.owner_id = $1 and p.parent_id is not null",
      [o],
    );
    expect(depth.n).toBe(0);
  });

  it("concurrent child changes each bump the transaction revision", async () => {
    const o = owner();
    const { t } = await seedExpense(o, 500);
    const before = await one<{ revision: number }>(pool, "select revision from fin.transactions where id = $1", [t]);
    await Promise.all([
      pool.query("update fin.transaction_allocations set label = 'a' where transaction_id = $1", [t]),
      pool.query("insert into fin.transaction_settlements (owner_id, transaction_id, date, amount, status) values ($1,$2,null,100,'expected')", [o, t]),
    ]);
    const after = await one<{ revision: number }>(pool, "select revision from fin.transactions where id = $1", [t]);
    expect(after.revision).toBe(before.revision + 2);
  });

  it("owner isolation holds on the production driver", async () => {
    const a = owner();
    const b = owner();
    const { cat } = await seedExpense(a, 100);
    const c = await pool.connect();
    try {
      await c.query("BEGIN");
      const t = await id(c, "insert into fin.transactions (owner_id, kind, date, amount) values ($1,'expense','2026-11-10',100) returning id", [b]);
      await expect(
        c.query("insert into fin.transaction_allocations (owner_id, transaction_id, category_id, amount) values ($1,$2,$3,100)", [b, t, cat]),
      ).rejects.toThrow(/allocations_category_fk/);
    } finally {
      await c.query("ROLLBACK").catch(() => {});
      c.release();
    }
  });

  it("concurrent updates with the same expected revision: exactly one wins, the other is stale", async () => {
    const o = owner();
    const db = drizzle(pool, { schema: fin }) as unknown as FinDb;
    const ctx = { ownerId: o, origin: "user" as const };
    const [cat] = await db.insert(fin.categories).values({ ownerId: o, kind: "expense", name: "C" }).returning();
    const input = (amount: number) => ({
      kind: "expense" as const,
      date: "2026-11-10",
      amount,
      allocations: [{ categoryId: cat!.id, amount }],
    });
    const v = await createTransaction(db, ctx, input(1_000));
    const results = await Promise.allSettled([
      updateTransaction(db, ctx, v.transaction.id, v.transaction.revision, input(2_000)),
      updateTransaction(db, ctx, v.transaction.id, v.transaction.revision, input(3_000)),
    ]);
    const ok = results.filter((r) => r.status === "fulfilled");
    const failed = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
    expect(ok).toHaveLength(1);
    expect(failed).toHaveLength(1);
    expect(failed[0]!.reason).toBeInstanceOf(ServiceError);
    expect((failed[0]!.reason as ServiceError).code).toBe("stale");
    const final = await getTransaction(db, ctx, v.transaction.id);
    expect([2_000, 3_000]).toContain(final.transaction.amount);
    expect(final.allocations.map((a) => a.amount)).toEqual([final.transaction.amount]);
  });

  it("concurrent confirmations of one recurring occurrence: one transaction, the other refused", async () => {
    const o = owner();
    const db = drizzle(pool, { schema: fin }) as unknown as FinDb;
    const ctx = { ownerId: o, origin: "user" as const };
    const [cat] = await db.insert(fin.categories).values({ ownerId: o, kind: "expense", name: "C" }).returning();
    const [bank] = await db.insert(fin.accounts).values({ ownerId: o, name: "B", type: "bank" }).returning();
    const rule = await createRule(db, ctx, {
      name: "Vaad",
      endDate: null,
      version: {
        kind: "expense",
        amount: 18000,
        amountKnown: true,
        frequency: "m1",
        anchor: "2026-10-15",
        categoryId: cat!.id,
        merchantId: null,
        payment: { kind: "account", accountId: bank!.id, cardId: null, methodId: null },
        commitmentId: null,
      },
    });
    const confirm = () => confirmOccurrence(db, ctx, { ruleId: rule.id, dueDate: "2026-10-15", amount: 18000, date: "2026-10-15" }, "2026-11-18");
    const results = await Promise.allSettled([confirm(), confirm(), confirm()]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    for (const r of results.filter((x): x is PromiseRejectedResult => x.status === "rejected")) {
      expect(r.reason).toBeInstanceOf(ServiceError);
      expect((r.reason as ServiceError).code).toBe("conflict");
    }
    const txs = await one<{ n: number }>(pool, "select count(*)::int n from fin.transactions where owner_id = $1", [o]);
    expect(txs.n).toBe(1);
    const occ = await one<{ n: number }>(pool, "select count(*)::int n from fin.recurring_occurrences where owner_id = $1 and resolution = 'confirmed'", [o]);
    expect(occ.n).toBe(1);
  });

  it("concurrent envelope closings of one month: one revision; concurrent savings releases never go below zero", async () => {
    const o = owner();
    const db = drizzle(pool, { schema: fin }) as unknown as FinDb;
    const ctx = { ownerId: o, origin: "user" as const };
    const [cat] = await db.insert(fin.categories).values({ ownerId: o, kind: "expense", name: "C" }).returning();
    await db.insert(fin.accounts).values({ ownerId: o, name: "W", type: "cash" });
    const e = await createEnvelope(db, ctx, { name: "E", allocation: 10000, effectiveFrom: { mode: "custom", month: "2026-10" } }, "2026-11-18");
    await createEntry(db, ctx, { draft: { ...emptyDraft("expense", "2026-10-05", "cash"), amount: "40", categoryId: cat!.id, envelopeId: e.id }, merchantName: null }, "2026-11-18");
    const results = await Promise.allSettled([1, 2, 3].map(() => closeEnvelopeMonth(db, ctx, { month: "2026-10" }, "2026-11-18")));
    expect(results.filter((r) => r.status === "rejected")).toEqual([]);
    const rows = await one<{ n: number; eff: number }>(pool, "select count(*)::int n, count(*) filter (where effective)::int eff from fin.envelope_closings where owner_id = $1", [o]);
    expect(rows).toEqual({ n: 1, eff: 1 });
    // 60 ₪ allocated; three releases of 30 ₪ at once: at most two succeed
    const releases = await Promise.allSettled([1, 2, 3].map(() => allocateSavings(db, ctx, { month: "2026-11", amount: -3000 })));
    expect(releases.filter((r) => r.status === "fulfilled")).toHaveLength(2);
    const bal = await one<{ s: number }>(pool, "select coalesce(sum(amount), 0)::int s from fin.savings_allocations where owner_id = $1", [o]);
    expect(bal.s).toBe(-6000);
  });

  it("receipts: the same submission three times at once is one receipt and one transaction; the database refuses external and draft links", async () => {
    const o = owner();
    const db = drizzle(pool, { schema: fin }) as unknown as FinDb;
    const ctx = { ownerId: o, origin: "user" as const };
    const [cat] = await db.insert(fin.categories).values({ ownerId: o, kind: "expense", name: "C" }).returning();
    await db.insert(fin.accounts).values({ ownerId: o, name: "W", type: "cash" });
    const [m] = await db.insert(fin.merchants).values({ ownerId: o, name: "M", nameKey: "m" }).returning();
    const [st] = await db.insert(fin.stores).values({ ownerId: o, merchantId: m!.id, name: "S", nameKey: "s", address: "x" }).returning();
    const [p] = await db.insert(fin.products).values({ ownerId: o, name: "P", nameKey: "p" }).returning();
    const input = {
      clientKey: crypto.randomUUID(),
      storeId: st!.id,
      date: "2026-11-10",
      defaultCategoryId: cat!.id,
      payment: "cash",
      finalize: true,
      lines: [{ productId: p!.id, label: "P", quantityMilli: 1000, unitPrice: 990 }],
    };
    const runs = await Promise.allSettled([1, 2, 3].map(() => saveReceipt(db, ctx, input, "2026-11-18")));
    expect(runs.filter((r) => r.status === "rejected")).toEqual([]);
    expect(new Set(runs.map((r) => (r as PromiseFulfilledResult<{ id: string }>).value.id)).size).toBe(1);
    const counts = await one<{ r: number; t: number }>(pool, "select (select count(*)::int from fin.receipts where owner_id = $1) r, (select count(*)::int from fin.transactions where owner_id = $1) t", [o]);
    expect(counts).toEqual({ r: 1, t: 1 });
    const rid = (runs[0] as PromiseFulfilledResult<{ id: string }>).value.id;
    // a linked receipt cannot become external; an external or draft receipt cannot be linked
    await expect(pool.query("update fin.receipts set kind = 'external' where id = $1", [rid])).rejects.toThrow();
    const ext = await id(pool, "insert into fin.receipts (owner_id, kind, status) values ($1, 'external', 'draft') returning id", [o]);
    const { t } = await seedExpense(o, 500);
    await expect(pool.query("update fin.transactions set receipt_id = $1, receipt_kind = 'personal' where id = $2", [ext, t])).rejects.toThrow();
    const draft = await id(pool, "insert into fin.receipts (owner_id, kind, status) values ($1, 'personal', 'draft') returning id", [o]);
    await expect(pool.query("update fin.transactions set receipt_id = $1, receipt_kind = 'personal' where id = $2", [draft, t])).rejects.toThrow(/receipt-draft-linked/);
    // a final personal receipt keeps its one transaction: deleting it alone is refused
    await expect(pool.query("delete from fin.transactions where receipt_id = $1", [rid])).rejects.toThrow(/receipt-transaction-missing/);
  });

  it("imports: the same statement applied twice at once creates its lines and transactions once; the other is refused", async () => {
    const o = owner();
    const db = drizzle(pool, { schema: fin }) as unknown as FinDb;
    const ctx = { ownerId: o, origin: "user" as const };
    const [cat] = await db.insert(fin.categories).values({ ownerId: o, kind: "expense", name: "C" }).returning();
    const [bank] = await db.insert(fin.accounts).values({ ownerId: o, name: "B", type: "bank" }).returning();
    const text = "תאריך,תאריך ערך,תיאור,אסמכתא,חובה,זכות\n02/12/2026,02/12/2026,SHOP,1,80.00,\n03/12/2026,03/12/2026,SHOP,2,80.00,\n";
    const prepare = async () => {
      const id = await createDraft(db, ctx, { source: { kind: "bank", accountId: bank!.id }, fileName: "b.csv", bytes: new TextEncoder().encode(text) }, "2026-12-20");
      const b = await updateDraft(db, ctx, id, (await draftView(db, ctx, id)).batch.revision, { period: { from: "2026-12-01", to: "2026-12-31" } });
      const p = await previewImport(db, ctx, id, "2026-12-20");
      const decisions = p.lines.map((l) => ({ row: l.line.row, decision: { action: "create" as const, kind: "expense" as const, categoryId: cat!.id, merchantName: "Shop", merchantId: null, counterAccountId: null } }));
      return () => applyImport(db, ctx, id, { token: p.token, expectedRevision: b.revision, decisions }, "2026-12-20");
    };
    const runs = await Promise.allSettled([await prepare(), await prepare(), await prepare()].map((f) => f()));
    expect(runs.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    for (const r of runs.filter((x) => x.status === "rejected")) expect(["stale", "conflict"]).toContain(((r as PromiseRejectedResult).reason as ServiceError).code);
    const counts = await one<{ l: number; t: number }>(
      pool,
      "select (select count(*)::int from fin.statement_lines where owner_id = $1 and state = 'applied') l, (select count(*)::int from fin.transactions where owner_id = $1) t",
      [o],
    );
    expect(counts).toEqual({ l: 2, t: 2 });
  });

  it("statistics on the production driver: KPIs equal the postings; concurrent pins keep one consistent layout", async () => {
    const { overview, productAnalytics } = await import("@/server/stats");
    const { createAnalysis, setAnalysisPinned } = await import("@/server/analyses");
    const { getPreferences } = await import("@/server/preferences");
    const { postingsForRange } = await import("@/server/transactions");
    const { totals } = await import("@/domain/accounting");
    const { DEFAULT_DASHBOARD } = await import("@/domain/stats/dashboard");
    const o = owner();
    const db = drizzle(pool, { schema: fin }) as unknown as FinDb;
    const ctx = { ownerId: o, origin: "user" as const };
    const [cat] = await db.insert(fin.categories).values({ ownerId: o, kind: "expense", name: "C" }).returning();
    await db.insert(fin.accounts).values({ ownerId: o, name: "Cash", type: "cash" }).returning();
    for (const [date, amount] of [["2026-11-03", "120"], ["2026-11-09", "80,50"], ["2026-10-20", "40"]] as const) {
      await createEntry(db, ctx, { draft: { ...emptyDraft("expense", date, "cash"), amount, categoryId: cat!.id }, merchantName: null }, "2026-11-18");
    }
    const q = { period: { key: "month" as const }, compare: "prev" as const, perspective: "purchase" as const };
    const ov = await overview(db, ctx, q, "2026-11-18", DEFAULT_DASHBOARD);
    const t = totals((await postingsForRange(db, ctx, "2026-11-01", "2026-11-18")).postings);
    expect(ov.kpis.find((k) => k.key === "net")!.value).toBe(t.netExpense);
    expect(t.netExpense).toBe(20050);
    expect((await productAnalytics(db, ctx, q, "2026-11-18")).products).toEqual([]);
    const ids = await Promise.all(["A", "B", "C"].map(async (name) => (await createAnalysis(db, ctx, { name, config: {} })).id));
    await Promise.allSettled(ids.map((id) => setAnalysisPinned(db, ctx, id, true)));
    const pinnedRows = (await db.select().from(fin.savedViews).where(eq(fin.savedViews.ownerId, o))).filter((v) => v.pinned).map((v) => `pin:${v.id}`).sort();
    const order = (await getPreferences(db, ctx)).dashboard.order.filter((k) => k.startsWith("pin:")).sort();
    // whatever won the races, the layout and the analyses agree
    expect(order).toEqual(pinnedRows);
  });

  it("projections on the production driver: repeatable, the start equals the balances' estimates, nothing written", async () => {
    const { projection } = await import("@/server/projections");
    const { accountBalances, declareBalance } = await import("@/server/balances");
    const o = owner();
    const db = drizzle(pool, { schema: fin }) as unknown as FinDb;
    const ctx = { ownerId: o, origin: "user" as const };
    const [cat] = await db.insert(fin.categories).values({ ownerId: o, kind: "expense", name: "C" }).returning();
    const [bank] = await db.insert(fin.accounts).values({ ownerId: o, name: "B", type: "bank" }).returning();
    await declareBalance(db, ctx, { accountId: bank!.id, date: "2026-11-10", amount: 500000 }, "2026-11-18");
    await createEntry(db, ctx, { draft: { ...emptyDraft("expense", "2026-11-12", `bank:${bank!.id}`), amount: "120", categoryId: cat!.id }, merchantName: null }, "2026-11-18");
    const before = await one<{ n: number }>(pool, "select count(*)::int n from fin.transactions where owner_id = $1", [o]);
    const a = await projection(db, ctx, "2026-11-18", { horizon: 3 });
    const b = await projection(db, ctx, "2026-11-18", { horizon: 3 });
    expect(b).toEqual(a);
    const [acc] = await accountBalances(db, ctx, "2026-11-18");
    expect(a.result.start.amount).toBe(acc!.estimate.estimated);
    expect(a.result.start.amount).toBe(488000);
    expect(await one<{ n: number }>(pool, "select count(*)::int n from fin.transactions where owner_id = $1", [o])).toEqual(before);
  });

  it("closing: three confirmations at once give one revision, one report, one job; a concurrent change of the month never leaves a stale closed snapshot", async () => {
    const closing = await import("@/server/closing");
    const { confirmRequirementStart } = await import("@/server/imports");
    const { createAccount } = await import("@/server/accounts");
    const o = owner();
    const db = drizzle(pool, { schema: fin }) as unknown as FinDb;
    const ctx = { ownerId: o, origin: "user" as const };
    const today = "2026-11-18";
    const [cat] = await db.insert(fin.categories).values({ ownerId: o, kind: "expense", name: "C" }).returning();
    const bank = await createAccount(db, ctx, { name: "B", type: "bank" }, today);
    await confirmRequirementStart(db, ctx, `acc:${bank.id}`);
    const add = (date: string, amount: string) => createEntry(db, ctx, { draft: { ...emptyDraft("expense", date, "cash"), amount, categoryId: cat!.id }, merchantName: null }, today);
    await add("2026-10-01", "100");
    const prepare = async (m: string) => {
      await closing.startClosing(db, ctx, m, today);
      for (const step of ["budgets", "envelopes", "allocations", "savings", "summary"] as const) await closing.markReviewed(db, ctx, { month: m, step, reviewed: true }, today);
      const v = await closing.closingView(db, ctx, m, today);
      for (const st of v.steps) for (const w of st.warnings) await closing.acknowledgeWarning(db, ctx, { month: m, key: w.key, fingerprint: w.fingerprint }, today);
      return (await closing.closingView(db, ctx, m, today)).row!.dataRev;
    };
    const rev = await prepare("2026-10");
    const results = await Promise.allSettled([1, 2, 3].map(() => closing.confirmClosing(db, ctx, { month: "2026-10", dataRev: rev }, today)));
    expect(results.filter((r) => r.status === "rejected")).toEqual([]);
    const changed = results.filter((r) => r.status === "fulfilled" && r.value.changed);
    expect(changed).toHaveLength(1);
    expect(await one<{ v: number; r: number; j: number }>(pool, "select (select count(*)::int from fin.closing_versions where owner_id = $1) v, (select count(*)::int from fin.report_versions where owner_id = $1) r, (select count(*)::int from fin.jobs where owner_id = $1) j", [o])).toEqual({ v: 1, r: 1, j: 1 });

    // a revalidation confirmed while a transaction of the month is being added: either refused (stale) or closed then invalidated
    await add("2026-10-02", "50");
    await closing.beginRevalidation(db, ctx, { month: "2026-10", reason: "" }, today);
    const rev2 = await prepare("2026-10");
    const [c, w] = await Promise.allSettled([closing.confirmClosing(db, ctx, { month: "2026-10", dataRev: rev2 }, today), add("2026-10-03", "7")]);
    expect(w.status).toBe("fulfilled");
    const row = await one<{ status: string; revision: number }>(pool, "select status, revision from fin.month_closings where owner_id = $1 and month = '2026-10'", [o]);
    if (c.status === "rejected") {
      expect((c.reason as ServiceError).code).toBe("stale");
      expect(row.status).toBe("in_progress");
    } else {
      // the confirmation committed first: the later change made it « à revalider », never a silently stale closed month
      expect(row.status).toBe("revalidate");
    }
  });

  it("report delivery: the automatic send of a version requested at once is one row; jobs claimed in parallel run once", async () => {
    const { requestDelivery } = await import("@/server/email");
    const { runJobs } = await import("@/server/jobs");
    const o = owner();
    const db = drizzle(pool, { schema: fin }) as unknown as FinDb;
    const ctx = { ownerId: o, origin: "user" as const };
    await db.insert(fin.monthClosings).values({ ownerId: o, month: "2026-09", status: "in_progress" });
    const { sampleSnapshot } = await import("../support/snapshot");
    const snapshot = sampleSnapshot({ month: "2026-09" });
    const [v] = await db.insert(fin.closingVersions).values({ ownerId: o, month: "2026-09", revision: 1, quality: "reconciled", origin: "user", snapshot, snapshotSha256: "a".repeat(64) }).returning();
    const reports = await db.insert(fin.reportVersions).values(["fr", "en", "he"].map((l) => ({ ownerId: o, closingVersionId: v!.id, month: "2026-09", revision: 1, locale: l as "fr" }))).returning();
    await db.insert(fin.emailRecipients).values({ ownerId: o, address: "a@example.test", verifiedAt: new Date() });
    const reqs = await Promise.all([1, 2, 3].map(() => db.transaction((tx) => requestDelivery(tx, ctx, reports[0]!.id, "auto"))));
    expect(new Set(reqs.map((r) => r.id)).size).toBe(1);
    expect(await one<{ n: number }>(pool, "select count(*)::int n from fin.email_deliveries where owner_id = $1 and kind = 'auto'", [o])).toEqual({ n: 1 });
    // three report jobs, two workers at once: each report printed exactly once
    await db.insert(fin.jobs).values(reports.map((r) => ({ ownerId: o, kind: "report" as const, key: `report:${r.id}`, refId: r.id })));
    const printed: string[] = [];
    const renderer = { render: async (html: string) => (printed.push(html.slice(0, 30)), { pdf: new TextEncoder().encode("%PDF fake"), pages: 6 }) };
    const mailer = { send: async () => ({ id: "x" }) };
    await Promise.all([runJobs(db, { renderer, mailer, appUrl: "https://app.test" }, { ownerId: o, kinds: ["report"] }), runJobs(db, { renderer, mailer, appUrl: "https://app.test" }, { ownerId: o, kinds: ["report"] })]);
    expect(printed).toHaveLength(3);
    expect(await one<{ n: number }>(pool, "select count(*)::int n from fin.report_versions where owner_id = $1 and status = 'ready'", [o])).toEqual({ n: 3 });
  });

  it("D-025 closing check on the production driver: parallel checks restore an unchanged dependent month once; a change racing the check is never lost", async () => {
    const closing = await import("@/server/closing");
    const { declareBalance } = await import("@/server/balances");
    const { runJobs } = await import("@/server/jobs");
    const o = owner();
    const db = drizzle(pool, { schema: fin }) as unknown as FinDb;
    const ctx = { ownerId: o, origin: "user" as const };
    const today = "2026-11-18";
    const [cat] = await db.insert(fin.categories).values({ ownerId: o, kind: "expense", name: "C" }).returning();
    const { createAccount } = await import("@/server/accounts");
    const acc = await createAccount(db, ctx, { name: "Cash", type: "cash" }, today);
    const add = (date: string, amount: string) => createEntry(db, ctx, { draft: { ...emptyDraft("expense", date, "cash"), amount, categoryId: cat!.id }, merchantName: null }, today);
    await add("2026-09-01", "100");
    await add("2026-10-03", "100");
    await declareBalance(db, ctx, { accountId: acc.id, date: "2026-09-30", amount: 10000 }, today);
    await declareBalance(db, ctx, { accountId: acc.id, date: "2026-10-31", amount: 9000 }, today);
    const close = async (m: string) => {
      await closing.startClosing(db, ctx, m, today);
      for (const step of ["budgets", "envelopes", "allocations", "savings", "summary"] as const) await closing.markReviewed(db, ctx, { month: m, step, reviewed: true }, today);
      let v = await closing.closingView(db, ctx, m, today);
      for (const st of v.steps) for (const w of st.warnings) await closing.acknowledgeWarning(db, ctx, { month: m, key: w.key, fingerprint: w.fingerprint }, today);
      v = await closing.closingView(db, ctx, m, today);
      return closing.confirmClosing(db, ctx, { month: m, dataRev: v.row!.dataRev }, today);
    };
    await close("2026-09");
    await close("2026-10");
    await db.delete(fin.jobs).where(eq(fin.jobs.ownerId, o));
    // a September-only change: October is marked dependent and the check is queued
    await declareBalance(db, ctx, { accountId: acc.id, date: "2026-09-15", amount: 11000 }, today);
    expect(await one<{ status: string; invalidation: string }>(pool, "select status, invalidation from fin.month_closings where owner_id = $1 and month = '2026-10'", [o])).toEqual({ status: "revalidate", invalidation: "dependent" });
    // three checks at once (direct calls and the job): October restored once, audited once
    const deps = { renderer: { render: async () => ({ pdf: new Uint8Array([37]), pages: 6 }) }, mailer: { send: async () => ({ id: "x" }) }, appUrl: "https://app.test" };
    await Promise.all([closing.checkDependentClosings(db, { ...ctx, origin: "closing" }, today), closing.checkDependentClosings(db, { ...ctx, origin: "closing" }, today), runJobs(db, deps, { ownerId: o, kinds: ["closing_check"] })]);
    expect(await one<{ status: string }>(pool, "select status from fin.month_closings where owner_id = $1 and month = '2026-10'", [o])).toEqual({ status: "closed" });
    expect(await one<{ n: number }>(pool, "select count(*)::int n from fin.audit_log where owner_id = $1 and action = 'dependency-unchanged'", [o])).toEqual({ n: 1 });
    // a change of October's own data while a check runs: either the check sees it (October stays to revalidate) or the change comes after — never a restored stale month
    await declareBalance(db, ctx, { accountId: acc.id, date: "2026-09-16", amount: 11100 }, today);
    const [, w] = await Promise.allSettled([closing.checkDependentClosings(db, { ...ctx, origin: "closing" }, today), add("2026-10-20", "5")]);
    expect(w.status).toBe("fulfilled");
    const row = await one<{ status: string; invalidation: string }>(pool, "select status, invalidation from fin.month_closings where owner_id = $1 and month = '2026-10'", [o]);
    expect(row).toEqual({ status: "revalidate", invalidation: "direct" });
    // the job was queued again by the changes, whatever ran meanwhile
    expect(await one<{ status: string }>(pool, "select status from fin.jobs where owner_id = $1 and kind = 'closing_check'", [o])).toEqual({ status: "queued" });
  });
});
