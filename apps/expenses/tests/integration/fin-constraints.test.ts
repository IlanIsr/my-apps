/**
 * Database-level invariants of the fin schema, exercised with raw SQL so they
 * hold whatever the application code does (PGlite = real Postgres engine).
 * Concurrency is covered against a real Neon branch in tests/db/.
 */
import type { PGlite, Transaction } from "@electric-sql/pglite";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createTestDb, newOwner } from "../support/pglite";

let pg: PGlite;
beforeAll(async () => {
  pg = (await createTestDb()).client;
});

type Q = Pick<PGlite | Transaction, "query">;

async function one<T>(q: Q, sql: string, params: unknown[] = []): Promise<T> {
  const r = await q.query<T>(sql, params);
  return r.rows[0]!;
}
const id = async (q: Q, sql: string, params: unknown[] = []) => (await one<{ id: string }>(q, sql, params)).id;

async function rejects(p: Promise<unknown>, pattern: RegExp) {
  await expect(p).rejects.toThrow(pattern);
}

interface Seed {
  owner: string;
  bank: string;
  cash: string;
  visa: string;
  groceries: string;
  salary: string;
  rami: string;
  talpiot: string;
  shufersal: string;
}

async function seed(owner = newOwner()): Promise<Seed> {
  const bank = await id(pg, "insert into fin.accounts (owner_id, name, type) values ($1,'Bank','bank') returning id", [owner]);
  const cash = await id(pg, "insert into fin.accounts (owner_id, name, type) values ($1,'Cash','cash') returning id", [owner]);
  const visa = await id(pg, "insert into fin.cards (owner_id, account_id, name, last4) values ($1,$2,'Visa','4821') returning id", [owner, bank]);
  await pg.query("insert into fin.card_config_versions (owner_id, card_id, effective_month, debit_type, debit_day) values ($1,$2,'2026-01','deferred',2)", [owner, visa]);
  const groceries = await id(pg, "insert into fin.categories (owner_id, kind, name) values ($1,'expense','Groceries') returning id", [owner]);
  const salary = await id(pg, "insert into fin.categories (owner_id, kind, name) values ($1,'income','Salary') returning id", [owner]);
  const rami = await id(pg, "insert into fin.merchants (owner_id, name, name_key) values ($1,'Rami Levy','rami levy') returning id", [owner]);
  const shufersal = await id(pg, "insert into fin.merchants (owner_id, name, name_key) values ($1,'Shufersal','shufersal') returning id", [owner]);
  const talpiot = await id(pg, "insert into fin.stores (owner_id, merchant_id, name, name_key) values ($1,$2,'Talpiot','talpiot') returning id", [owner, rami]);
  return { owner, bank, cash, visa, groceries, salary, rami, talpiot, shufersal };
}

/** An expense with one allocation and one confirmed settlement, inserted atomically. */
async function expense(s: Seed, amount: number, extra: Record<string, unknown> = {}, opts: { settle?: boolean } = {}) {
  return pg.transaction(async (tx) => {
    const cols = ["owner_id", "kind", "date", "amount", ...Object.keys(extra)];
    const vals = [s.owner, "expense", "2026-11-10", amount, ...Object.values(extra)];
    const t = await id(tx, `insert into fin.transactions (${cols.join(",")}) values (${cols.map((_, i) => `$${i + 1}`).join(",")}) returning id`, vals);
    await tx.query("insert into fin.transaction_allocations (owner_id, transaction_id, category_id, amount) values ($1,$2,$3,$4)", [s.owner, t, s.groceries, amount]);
    if (opts.settle !== false) {
      await tx.query("insert into fin.transaction_settlements (owner_id, transaction_id, date, amount, status, account_id) values ($1,$2,'2026-11-10',$3,'confirmed',$4)", [s.owner, t, amount, s.bank]);
    }
    return t;
  });
}

let s: Seed;
beforeEach(async () => {
  s = await seed();
});

describe("NULL semantics of CHECK constraints", () => {
  it("a deferred card version requires a debit day; an immediate one has none", async () => {
    const v = "insert into fin.card_config_versions (owner_id, card_id, effective_month, debit_type, debit_day) values ($1,$2,$3,$4,$5)";
    await rejects(pg.query(v, [s.owner, s.visa, "2026-02", "deferred", null]), /card_config_versions_debit_day_ck/);
    await rejects(pg.query(v, [s.owner, s.visa, "2026-02", "immediate", 5]), /card_config_versions_debit_day_ck/);
    await rejects(pg.query(v, [s.owner, s.visa, "2026-02", "deferred", 32]), /card_config_versions_debit_day_ck/);
    await rejects(pg.query(v, [s.owner, s.visa, "2026-13", "immediate", null]), /card_config_versions_month_ck/);
    await rejects(pg.query(v, [s.owner, s.visa, "2026-01", "immediate", null]), /card_config_versions_month_uq|duplicate key/);
    await pg.query(v, [s.owner, s.visa, "2026-02", "immediate", null]);
    await rejects(pg.query("insert into fin.cards (owner_id, account_id, name, last4) values ($1,$2,'X','12a4')", [s.owner, s.bank]), /cards_last4_ck/);
  });

  it("a repayment needs all three components, non-null, adding up", async () => {
    const loan = await id(pg, "insert into fin.commitments (owner_id, type, name) values ($1,'loan','Mortgage') returning id", [s.owner]);
    const base = "insert into fin.transactions (owner_id, kind, date, amount, commitment_id, commitment_type, principal, interest, fees) values ($1,'repayment','2026-11-01',100,$2,'loan',$3,$4,$5)";
    await rejects(pg.query(base, [s.owner, loan, 100, null, 0]), /transactions_repayment_ck/);
    await rejects(pg.query(base, [s.owner, loan, 90, 5, 0]), /transactions_repayment_ck/);
    await pg.query(base, [s.owner, loan, 90, 10, 0]);
  });

  it("money columns stay within the JS safe-integer range", async () => {
    await rejects(pg.query("insert into fin.transactions (owner_id, kind, date, amount) values ($1,'expense','2026-11-01',9007199254740992)", [s.owner]), /safe_ck/);
    await rejects(pg.query("insert into fin.transactions (owner_id, kind, date, amount) values ($1,'expense','2026-11-01',0)", [s.owner]), /transactions_amount_ck/);
  });

  it("business dates are real DATE values", async () => {
    await rejects(pg.query("insert into fin.transactions (owner_id, kind, date, amount) values ($1,'expense','2026-02-30',1)", [s.owner]), /date/i);
  });
});

describe("owner isolation through composite foreign keys", () => {
  it("a row cannot reference another owner's category, account, card, merchant or store", async () => {
    const other = await seed();
    await rejects(pg.query("insert into fin.transactions (owner_id, kind, date, amount, account_id) values ($1,'expense','2026-11-01',1,$2)", [s.owner, other.bank]), /transactions_account_fk/);
    await rejects(pg.query("insert into fin.transactions (owner_id, kind, date, amount, card_id) values ($1,'expense','2026-11-01',1,$2)", [s.owner, other.visa]), /transactions_card_fk/);
    await rejects(pg.query("insert into fin.transactions (owner_id, kind, date, amount, merchant_id) values ($1,'expense','2026-11-01',1,$2)", [s.owner, other.rami]), /transactions_merchant_fk/);
    await rejects(pg.query("insert into fin.cards (owner_id, account_id, name) values ($1,$2,'X')", [s.owner, other.bank]), /cards_account_fk/);
    await rejects(pg.query("insert into fin.card_config_versions (owner_id, card_id, effective_month, debit_type) values ($1,$2,'2026-01','immediate')", [s.owner, other.visa]), /card_config_versions_card_fk/);
    await rejects(pg.query("insert into fin.stores (owner_id, merchant_id, name, name_key) values ($1,$2,'X','x')", [s.owner, other.rami]), /stores_merchant_fk/);
    await rejects(pg.query("insert into fin.categories (owner_id, kind, name, parent_id) values ($1,'expense','X',$2)", [s.owner, other.groceries]), /categories_parent_fk|category-parent-missing/);
  });

  it("allocations cannot use another owner's category", async () => {
    const other = await seed();
    await rejects(
      pg.transaction(async (tx) => {
        const t = await id(tx, "insert into fin.transactions (owner_id, kind, date, amount) values ($1,'expense','2026-11-01',100) returning id", [s.owner]);
        await tx.query("insert into fin.transaction_allocations (owner_id, transaction_id, category_id, amount) values ($1,$2,$3,100)", [s.owner, t, other.groceries]);
      }),
      /allocations_category_fk/,
    );
  });
});

describe("nullable composite relationships cannot be bypassed", () => {
  it("a store needs its own merchant on the transaction", async () => {
    await rejects(pg.query("insert into fin.transactions (owner_id, kind, date, amount, store_id) values ($1,'expense','2026-11-01',1,$2)", [s.owner, s.talpiot]), /store_needs_merchant/);
    await rejects(pg.query("insert into fin.transactions (owner_id, kind, date, amount, store_id, merchant_id) values ($1,'expense','2026-11-01',1,$2,$3)", [s.owner, s.talpiot, s.shufersal]), /transactions_store_merchant_fk/);
    await pg.query("insert into fin.transactions (owner_id, kind, date, amount, store_id, merchant_id) values ($1,'expense','2026-11-01',1,$2,$3)", [s.owner, s.talpiot, s.rami]);
    await pg.query("insert into fin.transactions (owner_id, kind, date, amount, merchant_id) values ($1,'expense','2026-11-01',1,$2)", [s.owner, s.rami]);
  });

  it("a card's transaction account, when set, is the card's account", async () => {
    await rejects(pg.query("insert into fin.transactions (owner_id, kind, date, amount, card_id, account_id) values ($1,'expense','2026-11-01',1,$2,$3)", [s.owner, s.visa, s.cash]), /transactions_card_account_fk/);
    await pg.query("insert into fin.transactions (owner_id, kind, date, amount, card_id, account_id) values ($1,'expense','2026-11-01',1,$2,$3)", [s.owner, s.visa, s.bank]);
    await pg.query("insert into fin.transactions (owner_id, kind, date, amount, card_id) values ($1,'expense','2026-11-01',1,$2)", [s.owner, s.visa]);
  });

  it("commitment id and type come together and match the operation kind", async () => {
    const loan = await id(pg, "insert into fin.commitments (owner_id, type, name) values ($1,'loan','L') returning id", [s.owner]);
    await rejects(pg.query("insert into fin.transactions (owner_id, kind, date, amount, commitment_id) values ($1,'borrowing','2026-11-01',1,$2)", [s.owner, loan]), /commitment_kind_ck/);
    await rejects(pg.query("insert into fin.transactions (owner_id, kind, date, amount, commitment_id, commitment_type) values ($1,'borrowing','2026-11-01',1,$2,'receivable')", [s.owner, loan]), /commitment_kind_ck|transactions_commitment_fk/);
    await rejects(pg.query("insert into fin.transactions (owner_id, kind, date, amount, commitment_id, commitment_type) values ($1,'lending','2026-11-01',1,$2,'receivable')", [s.owner, loan]), /transactions_commitment_fk/);
    await rejects(pg.query("insert into fin.transactions (owner_id, kind, date, amount) values ($1,'borrowing','2026-11-01',1)", [s.owner]), /commitment_kind_ck/);
    await pg.query("insert into fin.transactions (owner_id, kind, date, amount, commitment_id, commitment_type) values ($1,'borrowing','2026-11-01',1,$2,'loan')", [s.owner, loan]);
  });

  it("a settlement paid through a card bill names a card_settlement, and never an account", async () => {
    const purchase = await expense(s, 500, { card_id: s.visa }, { settle: false });
    await rejects(
      pg.query("insert into fin.transaction_settlements (owner_id, transaction_id, date, amount, status, via_card_bill_id, via_card_bill_kind) values ($1,$2,'2026-12-02',500,'confirmed',$3,'expense')", [s.owner, purchase, purchase]),
      /settlements_card_bill_ck|settlements_card_bill_fk/,
    );
    await rejects(
      pg.query("insert into fin.transaction_settlements (owner_id, transaction_id, date, amount, status, via_card_bill_id) values ($1,$2,'2026-12-02',500,'confirmed',$3)", [s.owner, purchase, purchase]),
      /settlements_card_bill_ck/,
    );
  });
});

describe("category tree", () => {
  const cat = (owner: string, kind: string, name: string, parent: string | null = null) =>
    id(pg, "insert into fin.categories (owner_id, kind, name, parent_id) values ($1,$2,$3,$4) returning id", [owner, kind, name, parent]);

  it("allows two levels, refuses a third", async () => {
    const food = await cat(s.owner, "expense", "Food");
    const restaurants = await cat(s.owner, "expense", "Restaurants", food);
    await rejects(cat(s.owner, "expense", "Sushi", restaurants), /category-depth/);
  });

  it("a child has its parent's kind; a parent's kind cannot change under its children", async () => {
    const food = await cat(s.owner, "expense", "Food");
    await rejects(cat(s.owner, "income", "Bonus", food), /category-kind/);
    await cat(s.owner, "expense", "Bakery", food);
    await rejects(pg.query("update fin.categories set kind = 'income' where id = $1", [food]), /category-kind/);
  });

  it("a category with children cannot become a child (depth and cycles, on update)", async () => {
    const a = await cat(s.owner, "expense", "A");
    const b = await cat(s.owner, "expense", "B", a);
    await rejects(pg.query("update fin.categories set parent_id = $1 where id = $2", [b, a]), /category-depth/);
    await rejects(pg.query("update fin.categories set parent_id = $1 where id = $1", [a]), /not_own_parent|category-depth/);
    const c = await cat(s.owner, "expense", "C");
    await rejects(pg.query("update fin.categories set parent_id = $1 where id = $2", [b, c]), /category-depth/);
  });
});

describe("merges", () => {
  it("refuse self-merge, merging into a merged row, and merging a merge target (no chains, no cycles)", async () => {
    const m = (name: string) => id(pg, "insert into fin.merchants (owner_id, name, name_key) values ($1,$2,$2) returning id", [s.owner, name]);
    const a = await m("a");
    const b = await m("b");
    const c = await m("c");
    await rejects(pg.query("update fin.merchants set merged_into_id = id where id = $1", [a]), /merge-self|not_merged_into_self/);
    await pg.query("update fin.merchants set merged_into_id = $1 where id = $2", [b, a]); // a → b
    await rejects(pg.query("update fin.merchants set merged_into_id = $1 where id = $2", [a, c]), /merge-target-merged/); // c → a (a merged)
    await rejects(pg.query("update fin.merchants set merged_into_id = $1 where id = $2", [c, b]), /merge-source-is-target/); // b → c while a → b
    await rejects(pg.query("update fin.merchants set merged_into_id = $1 where id = $2", [a, b]), /merge-target-merged|merge-source-is-target/); // cycle b → a
  });

  it("applies to categories and stores too", async () => {
    await rejects(pg.query("update fin.categories set merged_into_id = id where id = $1", [s.groceries]), /merge-self|not_merged_into_self/);
    await rejects(pg.query("update fin.stores set merged_into_id = id where id = $1", [s.talpiot]), /merge-self|not_merged_into_self/);
  });
});

describe("updated_at and revision", () => {
  it("updated_at moves on every update", async () => {
    const before = await one<{ updated_at: Date }>(pg, "select updated_at from fin.accounts where id = $1", [s.bank]);
    await new Promise((r) => setTimeout(r, 5));
    await pg.query("update fin.accounts set name = 'Bank 2' where id = $1", [s.bank]);
    const after = await one<{ updated_at: Date }>(pg, "select updated_at from fin.accounts where id = $1", [s.bank]);
    expect(after.updated_at.getTime()).toBeGreaterThan(before.updated_at.getTime());
  });

  it("the transaction revision moves when its allocations, settlements or links change", async () => {
    const t = await expense(s, 1000);
    const rev = async () => (await one<{ revision: number }>(pg, "select revision from fin.transactions where id = $1", [t])).revision;
    const r0 = await rev();
    await pg.query("update fin.transaction_allocations set label = 'Milk' where transaction_id = $1", [t]);
    const r1 = await rev();
    expect(r1).toBeGreaterThan(r0);
    await pg.query("update fin.transaction_settlements set date = '2026-11-11' where transaction_id = $1", [t]);
    const r2 = await rev();
    expect(r2).toBeGreaterThan(r1);
    const refund = await id(pg, "insert into fin.transactions (owner_id, kind, date, amount) values ($1,'refund','2026-11-20',100) returning id", [s.owner]);
    await pg.query("insert into fin.transaction_links (owner_id, from_id, from_kind, to_id, to_kind, type) values ($1,$2,'refund',$3,'expense','refund_of')", [s.owner, refund, t]);
    expect(await rev()).toBeGreaterThan(r2);
  });
});

describe("allocation and settlement aggregates (checked at commit)", () => {
  it("allocations must add up exactly; intermediate states inside one transaction are fine", async () => {
    await rejects(
      pg.transaction(async (tx) => {
        const t = await id(tx, "insert into fin.transactions (owner_id, kind, date, amount) values ($1,'expense','2026-11-01',100) returning id", [s.owner]);
        await tx.query("insert into fin.transaction_allocations (owner_id, transaction_id, category_id, amount) values ($1,$2,$3,60)", [s.owner, t, s.groceries]);
      }),
      /allocations-total/,
    );
    await pg.transaction(async (tx) => {
      const t = await id(tx, "insert into fin.transactions (owner_id, kind, date, amount) values ($1,'expense','2026-11-01',100) returning id", [s.owner]);
      await tx.query("insert into fin.transaction_allocations (owner_id, transaction_id, category_id, amount) values ($1,$2,$3,60)", [s.owner, t, s.groceries]);
      await tx.query("insert into fin.transaction_allocations (owner_id, transaction_id, category_id, amount) values ($1,$2,$3,40)", [s.owner, t, s.groceries]);
    });
  });

  it("changing the amount re-checks the allocations", async () => {
    const t = await expense(s, 1000);
    await rejects(pg.query("update fin.transactions set amount = 900 where id = $1", [t]), /allocations-total|settlements-total/);
  });

  it("a repayment's allocations cover interest + fees; a transfer has none", async () => {
    const loan = await id(pg, "insert into fin.commitments (owner_id, type, name) values ($1,'loan','L') returning id", [s.owner]);
    await rejects(
      pg.transaction(async (tx) => {
        const t = await id(tx, "insert into fin.transactions (owner_id, kind, date, amount, commitment_id, commitment_type, principal, interest, fees) values ($1,'repayment','2026-11-01',1000,$2,'loan',900,80,20) returning id", [s.owner, loan]);
        await tx.query("insert into fin.transaction_allocations (owner_id, transaction_id, category_id, amount) values ($1,$2,$3,1000)", [s.owner, t, s.groceries]);
      }),
      /allocations-total/,
    );
    await rejects(
      pg.transaction(async (tx) => {
        const t = await id(tx, "insert into fin.transactions (owner_id, kind, date, amount, account_id, counter_account_id) values ($1,'transfer','2026-11-01',1000,$2,$3) returning id", [s.owner, s.bank, s.cash]);
        await tx.query("insert into fin.transaction_allocations (owner_id, transaction_id, category_id, amount) values ($1,$2,$3,1000)", [s.owner, t, s.groceries]);
      }),
      /allocations-not-allowed/,
    );
  });

  it("settlements never exceed the amount; a complete schedule adds up", async () => {
    const t = await expense(s, 1000, {}, { settle: false });
    await rejects(pg.query("insert into fin.transaction_settlements (owner_id, transaction_id, date, amount, status) values ($1,$2,'2026-11-10',1001,'expected')", [s.owner, t]), /settlements-total/);
    await pg.query("insert into fin.transaction_settlements (owner_id, transaction_id, date, amount, status) values ($1,$2,'2026-11-10',600,'expected')", [s.owner, t]);
    await rejects(pg.query("update fin.transactions set schedule_complete = true where id = $1", [t]), /settlements-total/);
  });

  it("transfer settlements belong to one of its two legs, each leg within the amount", async () => {
    const t = await id(pg, "insert into fin.transactions (owner_id, kind, date, amount, account_id, counter_account_id) values ($1,'transfer','2026-11-01',500,$2,$3) returning id", [s.owner, s.bank, s.cash]);
    const other = await id(pg, "insert into fin.accounts (owner_id, name, type) values ($1,'Savings','savings') returning id", [s.owner]);
    await rejects(pg.query("insert into fin.transaction_settlements (owner_id, transaction_id, date, amount, status, account_id) values ($1,$2,'2026-11-01',500,'confirmed',$3)", [s.owner, t, other]), /settlement-transfer-leg/);
    await pg.query("insert into fin.transaction_settlements (owner_id, transaction_id, date, amount, status, account_id) values ($1,$2,'2026-11-01',500,'confirmed',$3)", [s.owner, t, s.bank]);
    await pg.query("insert into fin.transaction_settlements (owner_id, transaction_id, date, amount, status, account_id) values ($1,$2,'2026-11-02',500,'expected',$3)", [s.owner, t, s.cash]);
    await rejects(pg.query("insert into fin.transaction_settlements (owner_id, transaction_id, date, amount, status, account_id) values ($1,$2,'2026-11-01',1,'confirmed',$3)", [s.owner, t, s.bank]), /settlements-total/);
  });

  it("third-party purchases and pending refunds have no settlements", async () => {
    const tp = await id(pg, "insert into fin.transactions (owner_id, kind, date, amount, funding) values ($1,'expense','2026-11-01',500,'third_party') returning id", [s.owner]);
    await rejects(pg.query("insert into fin.transaction_settlements (owner_id, transaction_id, date, amount, status) values ($1,$2,'2026-11-01',500,'confirmed')", [s.owner, tp]), /settlements-not-allowed/);
    await rejects(pg.query("insert into fin.transactions (owner_id, kind, date, amount, status) values ($1,'expense','2026-11-01',1,'pending')", [s.owner]), /transactions_status_ck/);
    await rejects(pg.query("insert into fin.transactions (owner_id, kind, date, amount, funding) values ($1,'income','2026-11-01',1,'third_party')", [s.owner]), /transactions_funding_ck/);
  });
});

describe("card bills", () => {
  async function bill(amount: number, date = "2026-12-02") {
    return pg.transaction(async (tx) => {
      const b = await id(tx, "insert into fin.transactions (owner_id, kind, date, amount, account_id, card_id) values ($1,'card_settlement',$2,$3,$4,$5) returning id", [s.owner, date, amount, s.bank, s.visa]);
      await tx.query("insert into fin.transaction_settlements (owner_id, transaction_id, date, amount, status, account_id) values ($1,$2,$3,$4,'confirmed',$5)", [s.owner, b, date, amount, s.bank]);
      return b;
    });
  }
  const viaBill = (t: string, b: string, amount: number, date: string | null, status = "confirmed") =>
    pg.query(
      "insert into fin.transaction_settlements (owner_id, transaction_id, date, amount, status, via_card_bill_id, via_card_bill_kind) values ($1,$2,$3,$4,$5,$6,'card_settlement')",
      [s.owner, t, date, amount, status, b],
    );

  it("is debited once", async () => {
    const b = await bill(1000);
    await rejects(pg.query("insert into fin.transaction_settlements (owner_id, transaction_id, date, amount, status) values ($1,$2,'2026-12-03',1,'expected')", [s.owner, b]), /card-bill-debited-once|settlements-total/);
  });

  it("a confirmed settlement through a bill is dated on the bill's debit date", async () => {
    const b = await bill(1000);
    const p = await expense(s, 400, { card_id: s.visa }, { settle: false });
    await rejects(viaBill(p, b, 400, "2026-12-09"), /card-bill-date/);
    await rejects(viaBill(p, b, 400, null), /card-bill-date/);
    await viaBill(p, b, 400, "2026-12-02");
    // moving the bill's debit date would desynchronise its linked settlements
    await rejects(pg.query("update fin.transaction_settlements set date = '2026-12-05' where transaction_id = $1", [b]), /card-bill-date/);
  });

  it("deleting a reconciled purchase or a bill with linked settlements is refused", async () => {
    const b = await bill(400);
    const p = await expense(s, 400, { card_id: s.visa }, { settle: false });
    await viaBill(p, b, 400, "2026-12-02");
    await rejects(pg.query("delete from fin.transactions where id = $1", [p]), /delete-reconciled-with-card-bill/);
    await rejects(pg.query("delete from fin.transactions where id = $1", [b]), /settlements_card_bill_fk|violates foreign key/);
  });
});

describe("refund and reimbursement relationships", () => {
  const refund = (amount: number, extra = "") =>
    id(pg, `insert into fin.transactions (owner_id, kind, date, amount${extra ? ", status" : ""}) values ($1,'refund','2026-11-20',$2${extra ? ", 'pending'" : ""}) returning id`, [s.owner, amount]);
  const link = (from: string, to: string, type = "refund_of", fromKind = "refund", toKind = "expense") =>
    pg.query("insert into fin.transaction_links (owner_id, from_id, from_kind, to_id, to_kind, type) values ($1,$2,$3,$4,$5,$6)", [s.owner, from, fromKind, to, toKind, type]);

  it("link kinds are pinned: refund → purchase, reimbursement → purchase", async () => {
    const p = await expense(s, 1000);
    const other = await expense(s, 500);
    await rejects(link(other, p, "refund_of", "expense", "expense"), /links_type_kinds_ck/);
    const r = await refund(100);
    await rejects(link(r, p, "refund_of", "refund", "refund"), /links_type_kinds_ck|links_to_fk/);
    await rejects(link(r, p, "refund_of", "expense", "expense"), /links_from_fk|links_type_kinds_ck/);
  });

  it("a refund has at most one original", async () => {
    const p1 = await expense(s, 1000);
    const p2 = await expense(s, 1000);
    const r = await refund(100);
    await link(r, p1);
    await rejects(link(r, p2), /links_one_original_uq|duplicate key/);
  });

  it("cumulative refunds (pending included) never exceed the purchase", async () => {
    const p = await expense(s, 1000);
    await link(await refund(600), p);
    await link(await refund(300, "pending"), p);
    await rejects(link(await refund(200), p), /link-total-exceeds-purchase/);
  });

  it("lowering a purchase or raising a refund below/above the linked total is refused", async () => {
    const p = await expense(s, 1000, {}, { settle: false });
    const r = await refund(800);
    await link(r, p);
    await rejects(pg.transaction(async (tx) => {
      await tx.query("update fin.transaction_allocations set amount = 700 where transaction_id = $1", [p]);
      await tx.query("update fin.transactions set amount = 700 where id = $1", [p]);
    }), /link-total-exceeds-purchase/);
    await rejects(pg.query("update fin.transactions set amount = 1200 where id = $1", [r]), /link-total-exceeds-purchase/);
  });

  it("deleting a purchase with refunds is refused; deleting the refund removes its link", async () => {
    const p = await expense(s, 1000);
    const r = await refund(100);
    await link(r, p);
    await rejects(pg.query("delete from fin.transactions where id = $1", [p]), /links_to_fk|violates foreign key/);
    await pg.query("delete from fin.transactions where id = $1", [r]);
    const n = await one<{ n: number }>(pg, "select count(*)::int n from fin.transaction_links where to_id = $1", [p]);
    expect(n.n).toBe(0);
  });

  it("a linked transaction's kind cannot change", async () => {
    const p = await expense(s, 1000);
    const r = await refund(100);
    await link(r, p);
    await rejects(pg.query("update fin.transactions set kind = 'income' where id = $1", [p]), /links_to_fk|violates foreign key|allocations/);
  });
});

describe("instalment commitments", () => {
  it("an instalment purchase cannot be deleted while a refund still uses its commitment", async () => {
    const inst = await id(pg, "insert into fin.commitments (owner_id, type, name) values ($1,'installment','Fridge') returning id", [s.owner]);
    const p = await expense(s, 3600, { commitment_id: inst, commitment_type: "installment" }, { settle: false });
    await pg.query("insert into fin.transactions (owner_id, kind, date, amount, commitment_id, commitment_type, cancels_installments) values ($1,'refund','2027-01-03',1200,$2,'installment',true)", [s.owner, inst]);
    await rejects(pg.query("delete from fin.transactions where id = $1", [p]), /delete-commitment-in-use/);
  });

  it("a cancelling refund must be on the purchase's own commitment", async () => {
    const a = await id(pg, "insert into fin.commitments (owner_id, type, name) values ($1,'installment','A') returning id", [s.owner]);
    const b = await id(pg, "insert into fin.commitments (owner_id, type, name) values ($1,'installment','B') returning id", [s.owner]);
    const p = await expense(s, 3600, { commitment_id: a, commitment_type: "installment" }, { settle: false });
    const r = await id(pg, "insert into fin.transactions (owner_id, kind, date, amount, commitment_id, commitment_type, cancels_installments) values ($1,'refund','2027-01-03',1200,$2,'installment',true) returning id", [s.owner, b]);
    await rejects(
      pg.query("insert into fin.transaction_links (owner_id, from_id, from_kind, to_id, to_kind, type) values ($1,$2,'refund',$3,'expense','refund_of')", [s.owner, r, p]),
      /refund-commitment-mismatch/,
    );
  });

  it("a cancelling refund returns no cash", async () => {
    const inst = await id(pg, "insert into fin.commitments (owner_id, type, name) values ($1,'installment','F') returning id", [s.owner]);
    const r = await id(pg, "insert into fin.transactions (owner_id, kind, date, amount, commitment_id, commitment_type, cancels_installments) values ($1,'refund','2027-01-03',1200,$2,'installment',true) returning id", [s.owner, inst]);
    await rejects(pg.query("insert into fin.transaction_settlements (owner_id, transaction_id, date, amount, status) values ($1,$2,'2027-01-03',1200,'confirmed')", [s.owner, r]), /settlements-not-allowed/);
  });
});

describe("audit log", () => {
  it("is append-only", async () => {
    const row = await id(pg, "insert into fin.audit_log (owner_id, entity, entity_id, action, origin) values ($1,'transaction','x','create','user') returning id::text as id", [s.owner]);
    await rejects(pg.query("update fin.audit_log set reason = 'x' where id = $1", [row]), /audit-append-only/);
    await rejects(pg.query("delete from fin.audit_log where id = $1", [row]), /audit-append-only/);
  });
});

describe("quick-add columns (migration 0017)", () => {
  it("cash rounding: −5…5 agorot, only on a cash expense", async () => {
    const s = await seed();
    await expense(s, 1230, { method: "cash", cash_rounding: -4 });
    await rejects(expense(s, 1230, { method: "card", cash_rounding: -4 }), /transactions_cash_rounding_ck/);
    await rejects(expense(s, 1230, { method: "cash", cash_rounding: 6 }), /transactions_cash_rounding_ck/);
  });

  it("a custom payment method is debited from its own account, never with a card", async () => {
    const s = await seed();
    const bit = await id(pg, "insert into fin.payment_methods (owner_id, name, name_key, account_id) values ($1,'Bit','bit',$2) returning id", [s.owner, s.bank]);
    await expense(s, 500, { method: "bank", payment_method_id: bit, account_id: s.bank });
    await rejects(expense(s, 500, { method: "bank", payment_method_id: bit, account_id: s.cash }), /transactions_payment_method_account_fk/);
    await rejects(expense(s, 500, { method: "bank", payment_method_id: bit }), /transactions_payment_method_ck/);
    // another owner's method is unreachable (composite FK on the owner)
    const other = await seed();
    await rejects(expense(other, 500, { method: "bank", payment_method_id: bit, account_id: other.bank }), /transactions_payment_method_account_fk/);
  });

  it("counterparty is 1–120 characters when set", async () => {
    const s = await seed();
    await expense(s, 100, { counterparty: "Parents", funding: "third_party" }, { settle: false });
    await rejects(expense(s, 100, { counterparty: "" }), /transactions_counterparty_ck/);
  });

  it("favourites and saved views: owner-scoped JSON objects with unique names", async () => {
    const owner = newOwner();
    await pg.query("insert into fin.favorites (owner_id, name, name_key, template) values ($1,'Café','cafe','{}')", [owner]);
    await rejects(pg.query("insert into fin.favorites (owner_id, name, name_key, template) values ($1,'café','cafe','{}')", [owner]), /favorites_owner_name_uq/);
    await rejects(pg.query("insert into fin.favorites (owner_id, name, name_key, template) values ($1,'X','x','[]')", [owner]), /favorites_template_ck/);
    await pg.query("insert into fin.favorites (owner_id, name, name_key, template) values ($1,'Café','cafe','{}')", [newOwner()]);
    await pg.query("insert into fin.saved_views (owner_id, scope, name, name_key, config) values ($1,'transactions','Cartes','cartes','{}')", [owner]);
    await rejects(pg.query("insert into fin.saved_views (owner_id, scope, name, name_key, config) values ($1,'reports','R','r','{}')", [owner]), /saved_views_scope_ck/);
  });
});
