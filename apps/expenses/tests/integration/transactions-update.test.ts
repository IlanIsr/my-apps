import { and, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";

import { accounts, auditLog, cards, categories } from "@/db/fin";
import { totals } from "@/domain/accounting";
import { type Ctx, type FinDb, ServiceError } from "@/server/core";
import { createTransaction, getTransaction, postingsForRange, updateTransaction } from "@/server/transactions";

import { type TestDb, createTestDb, newOwner } from "../support/pglite";

let t: TestDb;
let db: FinDb;
beforeAll(async () => {
  t = await createTestDb();
  db = t.db as unknown as FinDb;
});

const ctxOf = (ownerId: string): Ctx => ({ ownerId, origin: "user" });

async function fixtures(ownerId: string) {
  const [bank] = await t.db.insert(accounts).values({ ownerId, name: "Bank", type: "bank" }).returning();
  const [visa] = await t.db.insert(cards).values({ ownerId, accountId: bank!.id, name: "Visa", debitType: "deferred", debitDay: 2 }).returning();
  const [groceries] = await t.db.insert(categories).values({ ownerId, kind: "expense", name: "Groceries" }).returning();
  const [home] = await t.db.insert(categories).values({ ownerId, kind: "expense", name: "Home" }).returning();
  return { bank: bank!.id, visa: visa!.id, groceries: groceries!.id, home: home!.id };
}
type F = Awaited<ReturnType<typeof fixtures>>;

async function expectCode(p: Promise<unknown>, code: string) {
  await expect(p).rejects.toSatisfy((e: unknown) => e instanceof ServiceError && e.code === code);
}

const purchase = (f: F, amount = 10_000, date = "2026-11-10") => ({
  kind: "expense" as const,
  date,
  amount,
  allocations: [{ categoryId: f.groceries, amount }],
  settlements: [{ date, amount, status: "confirmed" as const, accountId: f.bank }],
});

describe("updateTransaction", () => {
  it("replaces fields and children atomically, bumps the revision and audits before/after", async () => {
    const owner = newOwner();
    const f = await fixtures(owner);
    const v = await createTransaction(db, ctxOf(owner), purchase(f));
    const u = await updateTransaction(db, ctxOf(owner), v.transaction.id, v.transaction.revision, {
      ...purchase(f, 12_000, "2026-11-12"),
      allocations: [
        { categoryId: f.groceries, amount: 8_000 },
        { categoryId: f.home, amount: 4_000, label: "Bulbs" },
      ],
    });
    expect(u.transaction.amount).toBe(12_000);
    expect(u.allocations.map((a) => a.amount)).toEqual([8_000, 4_000]);
    expect(u.settlements).toHaveLength(1);
    expect(u.transaction.revision).toBeGreaterThan(v.transaction.revision);
    const [log] = await t.db.select().from(auditLog).where(and(eq(auditLog.ownerId, owner), eq(auditLog.action, "update")));
    expect(log).toEqual(expect.objectContaining({ entityId: v.transaction.id, months: ["2026-11"] }));
    expect((log!.before as { transaction: { amount: number } }).transaction.amount).toBe(10_000);
  });

  it("refuses a stale revision and leaves the record unchanged", async () => {
    const owner = newOwner();
    const f = await fixtures(owner);
    const v = await createTransaction(db, ctxOf(owner), purchase(f));
    await updateTransaction(db, ctxOf(owner), v.transaction.id, v.transaction.revision, purchase(f, 11_000));
    await expectCode(updateTransaction(db, ctxOf(owner), v.transaction.id, v.transaction.revision, purchase(f, 99_000)), "stale");
    expect((await getTransaction(db, ctxOf(owner), v.transaction.id)).transaction.amount).toBe(11_000);
  });

  it("an invalid update rolls back entirely", async () => {
    const owner = newOwner();
    const f = await fixtures(owner);
    const v = await createTransaction(db, ctxOf(owner), purchase(f));
    const other = await fixtures(newOwner());
    await expectCode(
      updateTransaction(db, ctxOf(owner), v.transaction.id, v.transaction.revision, {
        ...purchase(f, 10_000),
        allocations: [{ categoryId: other.groceries, amount: 10_000 }],
      }),
      "invalid-reference",
    );
    const after = await getTransaction(db, ctxOf(owner), v.transaction.id);
    expect(after.transaction.revision).toBe(v.transaction.revision);
    expect(after.allocations[0]!.categoryId).toBe(f.groceries);
  });

  it("another owner cannot update, even with the right id and revision", async () => {
    const owner = newOwner();
    const f = await fixtures(owner);
    const v = await createTransaction(db, ctxOf(owner), purchase(f));
    await expectCode(updateTransaction(db, ctxOf(newOwner()), v.transaction.id, v.transaction.revision, purchase(f)), "not-found");
  });

  it("card-bill settlements can only change through reconciliation", async () => {
    const owner = newOwner();
    const f = await fixtures(owner);
    const bill = await createTransaction(db, ctxOf(owner), {
      kind: "card_settlement",
      date: "2026-12-02",
      amount: 10_000,
      accountId: f.bank,
      cardId: f.visa,
      settlements: [{ date: "2026-12-02", amount: 10_000, status: "confirmed", accountId: f.bank }],
    });
    const viaBill = { date: "2026-12-02", amount: 10_000, status: "confirmed" as const, accountId: null, viaCardBillId: bill.transaction.id };
    const p = await createTransaction(db, ctxOf(owner), { ...purchase(f), cardId: f.visa, settlements: [viaBill] });
    await expectCode(
      updateTransaction(db, ctxOf(owner), p.transaction.id, p.transaction.revision, { ...purchase(f), cardId: f.visa }),
      "forbidden-state",
    );
    const ok = await updateTransaction(db, ctxOf(owner), p.transaction.id, p.transaction.revision, {
      ...purchase(f),
      cardId: f.visa,
      note: "dinner",
      settlements: [viaBill],
    });
    expect(ok.transaction.note).toBe("dinner");
    expect(ok.settlements[0]!.viaCardBillId).toBe(bill.transaction.id);
  });

  it("a linked purchase cannot change kind", async () => {
    const owner = newOwner();
    const f = await fixtures(owner);
    const p = await createTransaction(db, ctxOf(owner), purchase(f));
    await createTransaction(db, ctxOf(owner), { kind: "refund", date: "2026-11-20", amount: 1_000, linkedTo: p.transaction.id });
    const fresh = await getTransaction(db, ctxOf(owner), p.transaction.id);
    await expectCode(
      updateTransaction(db, ctxOf(owner), p.transaction.id, fresh.transaction.revision, {
        kind: "income",
        date: "2026-11-10",
        amount: 10_000,
      }),
      "forbidden-state",
    );
  });
});

describe("postingsForRange", () => {
  it("puts each posting in the period of its own date (recognition vs settlement)", async () => {
    const owner = newOwner();
    const f = await fixtures(owner);
    // November purchase on the deferred card, debited 2 December with the bill
    const bill = await createTransaction(db, ctxOf(owner), {
      kind: "card_settlement",
      date: "2026-12-02",
      amount: 30_000,
      accountId: f.bank,
      cardId: f.visa,
      settlements: [{ date: "2026-12-02", amount: 30_000, status: "confirmed", accountId: f.bank }],
    });
    await createTransaction(db, ctxOf(owner), {
      ...purchase(f, 30_000, "2026-11-20"),
      cardId: f.visa,
      settlements: [{ date: "2026-12-02", amount: 30_000, status: "confirmed", accountId: null, viaCardBillId: bill.transaction.id }],
    });
    // December refund of 5 000 on another purchase
    const p2 = await createTransaction(db, ctxOf(owner), purchase(f, 8_000, "2026-11-05"));
    await createTransaction(db, ctxOf(owner), {
      kind: "refund",
      date: "2026-12-05",
      amount: 5_000,
      linkedTo: p2.transaction.id,
      allocations: [{ categoryId: f.groceries, amount: 5_000 }],
      settlements: [{ date: "2026-12-05", amount: 5_000, status: "confirmed", accountId: f.bank }],
    });

    const nov = totals((await postingsForRange(db, ctxOf(owner), "2026-11-01", "2026-11-30")).postings);
    expect(nov.grossExpense).toBe(38_000);
    expect(nov.refunds).toBe(0);
    expect(nov.externalCash).toBe(-8_000); // only the immediately settled purchase

    const dec = await postingsForRange(db, ctxOf(owner), "2026-12-01", "2026-12-31");
    const d = totals(dec.postings);
    expect(d.grossExpense).toBe(0);
    expect(d.refunds).toBe(5_000);
    expect(d.netExpense).toBe(-5_000);
    expect(d.externalCash).toBe(-30_000 + 5_000);
    const bank = dec.postings.filter((p) => p.measure === "account_cash" && p.accountId === f.bank);
    expect(bank.reduce((a, p) => a + p.amount, 0)).toBe(-30_000 + 5_000);
  });

  it("undated postings stay undated, attached to the period of recognition", async () => {
    const owner = newOwner();
    const f = await fixtures(owner);
    await createTransaction(db, ctxOf(owner), { ...purchase(f, 1_000, "2026-11-15"), settlements: [] });
    const nov = await postingsForRange(db, ctxOf(owner), "2026-11-01", "2026-11-30");
    expect(nov.undated).toEqual([expect.objectContaining({ measure: "external_cash", amount: -1_000, unscheduled: true })]);
    const dec = await postingsForRange(db, ctxOf(owner), "2026-12-01", "2026-12-31");
    expect(dec.undated).toHaveLength(0);
    expect(dec.postings).toHaveLength(0);
  });

  it("is owner-scoped", async () => {
    const owner = newOwner();
    const f = await fixtures(owner);
    await createTransaction(db, ctxOf(owner), purchase(f));
    const other = await postingsForRange(db, ctxOf(newOwner()), "2026-11-01", "2026-11-30");
    expect(other.postings).toHaveLength(0);
  });
});
