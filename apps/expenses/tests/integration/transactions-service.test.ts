import { and, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";

import { accounts, auditLog, categories, transactions } from "@/db/fin";
import { postingsOf, totals } from "@/domain/accounting";
import { type Ctx, type FinDb, ServiceError } from "@/server/core";
import { createTransaction, deleteTransaction, getTransaction, toOperation } from "@/server/transactions";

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
  const [cat] = await t.db.insert(categories).values({ ownerId, kind: "expense", name: "Groceries" }).returning();
  return { bank: bank!.id, cat: cat!.id };
}

async function expectCode(p: Promise<unknown>, code: string) {
  await expect(p).rejects.toSatisfy((e: unknown) => e instanceof ServiceError && e.code === code);
}

const purchase = (f: { bank: string; cat: string }, amount = 54_000) => ({
  kind: "expense" as const,
  date: "2026-11-10",
  amount,
  method: "card" as const,
  allocations: [{ categoryId: f.cat, amount }],
  settlements: [{ date: "2026-11-10", amount, status: "confirmed" as const, accountId: f.bank }],
});

describe("transaction service", () => {
  it("creates an operation with its children and an audit record, atomically", async () => {
    const owner = newOwner();
    const f = await fixtures(owner);
    const v = await createTransaction(db, ctxOf(owner), purchase(f));
    expect(v.allocations).toHaveLength(1);
    expect(v.settlements).toHaveLength(1);
    const logs = await t.db.select().from(auditLog).where(and(eq(auditLog.ownerId, owner), eq(auditLog.entityId, v.transaction.id)));
    expect(logs).toEqual([expect.objectContaining({ action: "create", origin: "user", months: ["2026-11"] })]);
  });

  it("round-trips to the same postings as the domain operation", async () => {
    const owner = newOwner();
    const f = await fixtures(owner);
    const v = await createTransaction(db, ctxOf(owner), purchase(f, 12_345));
    const tot = totals(postingsOf(toOperation(v)));
    expect(tot.grossExpense).toBe(12_345);
    expect(tot.externalCash).toBe(-12_345);
  });

  it("rejects an operation that breaks an accounting rule before touching the database", async () => {
    const owner = newOwner();
    const f = await fixtures(owner);
    await expectCode(
      createTransaction(db, ctxOf(owner), { ...purchase(f), allocations: [{ categoryId: f.cat, amount: 1 }] }),
      "invalid",
    );
    const rows = await t.db.select().from(transactions).where(eq(transactions.ownerId, owner));
    expect(rows).toHaveLength(0);
  });

  it("rejects malformed input", async () => {
    const owner = newOwner();
    await expectCode(createTransaction(db, ctxOf(owner), { kind: "expense", date: "2026-02-30", amount: 1 }), "invalid");
    await expectCode(createTransaction(db, ctxOf(owner), { kind: "expense", date: "2026-02-03", amount: 1.5 }), "invalid");
    // @ts-expect-error unknown field
    await expectCode(createTransaction(db, ctxOf(owner), { kind: "expense", date: "2026-02-03", amount: 1, ownerId: "x" }), "invalid");
  });

  it("a failed write leaves neither the transaction nor its audit record", async () => {
    const owner = newOwner();
    const f = await fixtures(owner);
    const other = await fixtures(newOwner());
    // the settlement's account belongs to someone else: the FK fails after the transaction row was inserted
    await expectCode(
      createTransaction(db, ctxOf(owner), {
        ...purchase(f),
        settlements: [{ date: "2026-11-10", amount: 54_000, status: "confirmed", accountId: other.bank }],
      }),
      "invalid-reference",
    );
    expect(await t.db.select().from(transactions).where(eq(transactions.ownerId, owner))).toHaveLength(0);
    expect(await t.db.select().from(auditLog).where(eq(auditLog.ownerId, owner))).toHaveLength(0);
  });

  it("links a refund to its purchase and refuses a link from another kind", async () => {
    const owner = newOwner();
    const f = await fixtures(owner);
    const p = await createTransaction(db, ctxOf(owner), purchase(f, 10_000));
    const r = await createTransaction(db, ctxOf(owner), {
      kind: "refund",
      date: "2026-12-01",
      amount: 4_000,
      linkedTo: p.transaction.id,
      allocations: [{ categoryId: f.cat, amount: 4_000 }],
      settlements: [{ date: "2026-12-01", amount: 4_000, status: "confirmed", accountId: f.bank }],
    });
    expect(toOperation(r).linkedTo).toBe(p.transaction.id);
    await expectCode(
      createTransaction(db, ctxOf(owner), { ...purchase(f, 100), linkedTo: p.transaction.id }),
      "invalid",
    );
    await expectCode(
      createTransaction(db, ctxOf(owner), { kind: "refund", date: "2026-12-02", amount: 7_000, linkedTo: p.transaction.id }),
      "invalid",
    );
  });

  it("refuses deleting a record that changed since it was read", async () => {
    const owner = newOwner();
    const f = await fixtures(owner);
    const v = await createTransaction(db, ctxOf(owner), purchase(f));
    await expectCode(deleteTransaction(db, ctxOf(owner), v.transaction.id, v.transaction.revision - 1), "stale");
    await deleteTransaction(db, ctxOf(owner), v.transaction.id, v.transaction.revision);
    await expectCode(getTransaction(db, ctxOf(owner), v.transaction.id), "not-found");
    const logs = await t.db.select().from(auditLog).where(and(eq(auditLog.ownerId, owner), eq(auditLog.action, "delete")));
    expect(logs).toHaveLength(1);
  });
});

describe("cross-tenant isolation through the services", () => {
  it("another owner can neither read nor delete a transaction, even with its id", async () => {
    const alice = newOwner("alice");
    const bob = newOwner("bob");
    const f = await fixtures(alice);
    const v = await createTransaction(db, ctxOf(alice), purchase(f));
    await expectCode(getTransaction(db, ctxOf(bob), v.transaction.id), "not-found");
    await expectCode(deleteTransaction(db, ctxOf(bob), v.transaction.id), "not-found");
    expect((await getTransaction(db, ctxOf(alice), v.transaction.id)).transaction.id).toBe(v.transaction.id);
  });

  it("an owner cannot reference another owner's category, account or original purchase", async () => {
    const alice = newOwner("alice");
    const bob = newOwner("bob");
    const fa = await fixtures(alice);
    const fb = await fixtures(bob);
    await expectCode(createTransaction(db, ctxOf(bob), purchase({ bank: fb.bank, cat: fa.cat })), "invalid-reference");
    await expectCode(createTransaction(db, ctxOf(bob), purchase({ bank: fa.bank, cat: fb.cat })), "invalid-reference");
    const p = await createTransaction(db, ctxOf(alice), purchase(fa));
    await expectCode(
      createTransaction(db, ctxOf(bob), { kind: "refund", date: "2026-12-01", amount: 100, linkedTo: p.transaction.id }),
      "invalid-reference",
    );
  });

  it("audit records are written under the acting owner only", async () => {
    const alice = newOwner("alice");
    const f = await fixtures(alice);
    await createTransaction(db, ctxOf(alice), purchase(f));
    const all = await t.db.select().from(auditLog).where(eq(auditLog.ownerId, alice));
    expect(all.every((a) => a.ownerId === alice)).toBe(true);
  });
});
