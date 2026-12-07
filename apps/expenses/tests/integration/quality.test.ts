/**
 * Phase 10 — « À vérifier » and exports on real services (PGlite): points
 * computed from the data, acknowledgement of exact content, reopening,
 * stale closings listed, the JSON export of one owner only and without
 * secrets. Synthetic data only.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { emptyDraft, type EntryDraft } from "@/domain/entry";
import { createAccount } from "@/server/accounts";
import { declareBalance } from "@/server/balances";
import { activeCategories, ensureDefaultCategories } from "@/server/categories";
import { closingView, confirmClosing, markReviewed, startClosing } from "@/server/closing";
import type { Ctx, FinDb } from "@/server/core";
import { createEntry } from "@/server/entry";
import { exportJson } from "@/server/exports";
import { confirmRequirementStart } from "@/server/imports";
import { acknowledgeItem, reopenItem, reviewState } from "@/server/quality";
import { createRule } from "@/server/recurring";

import { createTestDb, newOwner } from "../support/pglite";

let db: FinDb;
beforeAll(async () => {
  db = (await createTestDb()).db as unknown as FinDb;
});

const today = "2026-11-18";

async function dataset() {
  const ctx: Ctx = { ownerId: newOwner("q"), origin: "user" };
  await ensureDefaultCategories(db, ctx);
  const cats = await activeCategories(db, ctx);
  const groceries = cats.find((c) => c.defaultKey === "groceries")!.id;
  const bank = await createAccount(db, ctx, { name: "Leumi", type: "bank" }, today);
  await confirmRequirementStart(db, ctx, `acc:${bank.id}`);
  const joint = await createAccount(db, ctx, { name: "Joint", type: "joint" }, today);
  await confirmRequirementStart(db, ctx, `acc:${joint.id}`);
  await declareBalance(db, ctx, { accountId: bank.id, date: "2026-10-31", amount: 300000 }, today);
  const add = (over: Partial<EntryDraft>) => createEntry(db, ctx, { draft: { ...emptyDraft("expense", today, "cash"), categoryId: groceries, ...over }, merchantName: "Shufersal" }, today);
  return { ctx, bank, joint, groceries, add };
}

describe("À vérifier", () => {
  it("points from the data; acknowledging takes it out of the count, a change brings it back, reopening too", async () => {
    const s = await dataset();
    await createRule(db, s.ctx, { name: "Assurance", endDate: null, version: { kind: "expense", amount: 25000, amountKnown: true, frequency: "m1", day: 2, anchor: "2026-11-02", categoryId: s.groceries, merchantId: null, payment: { kind: "account", accountId: s.bank.id, cardId: null, methodId: null }, commitmentId: null } });
    await s.add({ amount: "48", date: "2026-11-05" });
    await s.add({ amount: "48", date: "2026-11-05" });
    let r = await reviewState(db, s.ctx, today);
    const kinds = r.open.map((i) => i.kind);
    expect(kinds).toContain("balance-never");
    expect(kinds).toContain("awaiting-occurrence");
    expect(kinds).toContain("possible-duplicate");
    const never = r.open.find((i) => i.kind === "balance-never")!;
    expect(never.subject).toBe("Joint");
    const before = r.count;
    await expect(acknowledgeItem(db, s.ctx, { key: never.key, fingerprint: "other", note: "" }, today)).rejects.toMatchObject({ code: "stale" });
    await acknowledgeItem(db, s.ctx, { key: never.key, fingerprint: never.fingerprint, note: "relevé demandé" }, today);
    r = await reviewState(db, s.ctx, today);
    expect(r.count).toBe(before - 1);
    expect(r.acknowledged.map((i) => [i.key, i.ack.note])).toEqual([[never.key, "relevé demandé"]]);
    // the joint account now has an old declaration: another point (balance-old), open again
    await declareBalance(db, s.ctx, { accountId: s.joint.id, date: "2026-08-01", amount: 1000 }, today);
    r = await reviewState(db, s.ctx, today);
    expect(r.open.find((i) => i.key === never.key)?.kind).toBe("balance-old");
    await reopenItem(db, s.ctx, never.key);
    expect((await reviewState(db, s.ctx, today)).acknowledged).toHaveLength(0);
    // another owner sees none of it
    expect((await reviewState(db, { ownerId: newOwner("q"), origin: "user" }, today)).open).toHaveLength(0);
  });

  it("a closed month changed afterwards is listed to revalidate", async () => {
    const s = await dataset();
    await s.add({ amount: "10", date: "2026-10-01" });
    await startClosing(db, s.ctx, "2026-10", today);
    for (const step of ["savings", "summary"] as const) await markReviewed(db, s.ctx, { month: "2026-10", step, reviewed: true }, today);
    const v = await closingView(db, s.ctx, "2026-10", today);
    for (const st of v.steps) for (const w of st.warnings) await import("@/server/closing").then((m) => m.acknowledgeWarning(db, s.ctx, { month: "2026-10", key: w.key, fingerprint: w.fingerprint }, today));
    const v2 = await closingView(db, s.ctx, "2026-10", today);
    await confirmClosing(db, s.ctx, { month: "2026-10", dataRev: v2.row!.dataRev }, today);
    expect((await reviewState(db, s.ctx, today)).open.some((i) => i.kind === "stale-closing")).toBe(false);
    await s.add({ amount: "20", date: "2026-10-04" });
    const item = (await reviewState(db, s.ctx, today)).open.find((i) => i.kind === "stale-closing")!;
    expect(item).toMatchObject({ key: "closing:2026-10", months: ["2026-10"], href: "/statistics/closings/2026-10" });
  });
});

describe("JSON export", () => {
  it("every table of the owner only, versioned, without secrets or internal queues", async () => {
    const s = await dataset();
    const other = await dataset();
    await other.add({ amount: "77", date: "2026-11-01" });
    await s.add({ amount: "12.5", date: "2026-11-01" });
    const x = await exportJson(db, s.ctx, new Date("2026-11-18T10:00:00Z"));
    expect(x).toMatchObject({ format: "expenses-export/1", currency: "ILS", exportedAt: "2026-11-18T10:00:00.000Z" });
    expect(Object.keys(x.tables)).toEqual(expect.arrayContaining(["transactions", "transaction_allocations", "accounts", "audit_log", "month_closings", "closing_versions", "report_versions", "email_recipients"]));
    expect(Object.keys(x.tables)).not.toContain("jobs");
    expect((x.tables.transactions as { amount: number }[]).map((t) => t.amount)).toEqual([1250]);
    const text = JSON.stringify(x);
    expect(text).not.toContain(other.ctx.ownerId);
    expect(text).not.toMatch(/tokenHash|"pdf"|idempotencyKey|"token"/);
  });
});
