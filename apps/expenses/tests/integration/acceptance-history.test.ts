/**
 * Phase 12.7 — P-4: statements required for a past year say what statements say, and nothing more.
 * A month whose required statements are all covered still names the accounts no statement vouches for (cash, a meal
 * card): « statements covered » is never « everything is known ». And the closing of such a month keeps its rules:
 * what is unknown is acknowledged, never set to zero; a statement line still waiting blocks it.
 * Invented data, dated outside any real period.
 */
import { beforeAll, describe, expect, it } from "vitest";

import type { Decision } from "@/domain/imports/impact";
import { closingSteps } from "@/domain/closing";
import { createAccount } from "@/server/accounts";
import { declareBalance } from "@/server/balances";
import { ensureDefaultCategories } from "@/server/categories";
import { closingView } from "@/server/closing";
import type { Ctx, FinDb } from "@/server/core";
import { createEntry } from "@/server/entry";
import { emptyDraft, type EntryDraft } from "@/domain/entry";
import { applyImport, createDraft, draftView, previewImport, requireStatements, updateDraft } from "@/server/imports";
import { frameSummary, statsFrame } from "@/server/stats";

import { createTestDb, newOwner } from "../support/pglite";

let db: FinDb;
beforeAll(async () => {
  db = (await createTestDb()).db as unknown as FinDb;
});

const today = "2031-06-20";
const enc = (s: string) => new TextEncoder().encode(s);
const BANK_HEAD = "תאריך,תאריך ערך,תיאור,אסמכתא,חובה,זכות";
const month = (m: string) => ({ period: { key: "pick" as const, month: m, from: null, to: null }, compare: "none" as const, perspective: "purchase" as const });

/** A bank account whose statements are required from 1 January and imported for April and May; a cash wallet and a meal-card account, which have no statement. */
async function history(mayLine: "later" | "ignore") {
  const ctx: Ctx = { ownerId: newOwner(), origin: "user" };
  await ensureDefaultCategories(db, ctx);
  const bank = await createAccount(db, ctx, { name: "Compte", type: "bank" }, today);
  await createAccount(db, ctx, { name: "Portefeuille", type: "cash" }, today);
  await createAccount(db, ctx, { name: "Titres-repas", type: "cibus" }, today);
  await declareBalance(db, ctx, { accountId: bank.id, date: "2031-05-31", amount: 500_000 }, today);
  await requireStatements(db, ctx, `acc:${bank.id}`, "2031-01-01");
  // an operation in January, so that the history reaches back to the year's start
  await createEntry(db, ctx, { draft: { ...emptyDraft("expense", "2031-01-05", "cash"), amount: "10", categoryId: null } as EntryDraft, merchantName: null }, today).catch(() => null);
  const id = await createDraft(db, ctx, { source: { kind: "bank", accountId: bank.id }, fileName: "releve.csv", bytes: enc(`${BANK_HEAD}\n02/04/2031,02/04/2031,frais,770001,12.00,\n15/05/2031,15/05/2031,retrait guichet,770002,200.00,\n`) }, today);
  const v = await draftView(db, ctx, id);
  const b = await updateDraft(db, ctx, id, v.batch.revision, { period: { from: "2031-04-01", to: "2031-05-31" } });
  const p = await previewImport(db, ctx, id, today);
  const decisions = p.lines.map((l) => ({ row: l.line.row, decision: { action: l.line.date === "2031-05-15" ? mayLine : "ignore" } as Decision }));
  await applyImport(db, ctx, id, { token: p.token, expectedRevision: b.revision, decisions }, today);
  return { ctx, bank };
}

describe("P-4 — statements required for a past year", () => {
  it("a month whose required statements are covered still names what no statement vouches for", async () => {
    const s = await history("ignore");
    const frame = frameSummary(await statsFrame(db, s.ctx, month("2031-05"), today));
    expect(frame.coverage).toMatchObject({ ratio: 1, missing: 0, undetermined: 0 });
    // cash and the meal card: outside every statement — the bank account is not listed
    expect(frame.outsideStatements).toEqual(["Portefeuille", "Titres-repas"]);
    // a month before the imported statements: required, not covered — missing, never « complete »
    expect(frameSummary(await statsFrame(db, s.ctx, month("2031-02"), today)).coverage).toMatchObject({ ratio: 0 });
  });

  it("closing such a month: unknown balances are acknowledged, never zero; a statement line still waiting blocks it", async () => {
    const clean = await history("ignore");
    const steps = (await closingView(db, clean.ctx, "2031-05", today)).steps;
    const step = (key: string, list = steps) => list.find((x) => x.key === key)!;
    expect(step("banks").state).toBe("done");
    expect(step("recon").blocks).toEqual([]);
    // the wallet and the meal card were never declared: a warning to acknowledge, naming them — not a zero, not a block
    expect(step("balances").state).toBe("warn");
    expect(step("balances").warnings.find((w) => w.kind === "missing-balance")!.names).toEqual(["Portefeuille", "Titres-repas"]);
    const waiting = await history("later");
    const blocked = (await closingView(db, waiting.ctx, "2031-05", today)).steps;
    expect(step("recon", blocked)).toMatchObject({ state: "block", blocks: ["unresolved-lines"] });
    expect(step("confirm", blocked).state).toBe("block");
    expect(closingSteps).toBeTypeOf("function");
  });
});
