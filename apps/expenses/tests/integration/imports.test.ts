/**
 * Phase 7 services (PGlite, real migrations): statement drafts, plans,
 * apply, idempotence, the deferred-card lifecycle without double counting,
 * stale previews, conflict-aware rollback, explicit rules, protected
 * reconciled settlements. Synthetic statements only.
 */
import { and, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";

import { coveragePeriods, importRules, statementLines, statementRequirements, transactionSettlements, transactions } from "@/db/fin";
import { totals } from "@/domain/accounting";
import { emptyDraft } from "@/domain/entry";
import type { Decision } from "@/domain/imports/impact";
import { proposedDecision } from "@/domain/imports/impact";
import { createAccount, createCard } from "@/server/accounts";
import { activeCategories, ensureDefaultCategories } from "@/server/categories";
import { type Ctx, type FinDb, ServiceError } from "@/server/core";
import { createEntry, updateEntry } from "@/server/entry";
import { monthCoverage } from "@/domain/imports/coverage";
import {
  type ApplyInput,
  ImportRejected,
  applyImport,
  coverageInputs,
  createDraft,
  draftView,
  importDetail,
  listImports,
  endRequirement,
  manualCandidates,
  pendingLineList,
  pendingLineView,
  pendingLines,
  previewImport,
  resolvePendingLine,
  readStatementFile,
  requireStatements,
  rollbackImport,
  rollbackPreview,
  updateDraft,
} from "@/server/imports";
import { deleteTransaction, getTransaction, postingsForRange } from "@/server/transactions";
import { queryRegister } from "@/server/register";
import { registerRows } from "@/server/exports";

import { zipSync } from "fflate";
import writeXlsxFile from "write-excel-file/node";

import { createTestDb, newOwner } from "../support/pglite";

let db: FinDb;
beforeAll(async () => {
  db = (await createTestDb()).db as unknown as FinDb;
});

const today = "2026-12-20";
const enc = (s: string) => new TextEncoder().encode(s);
const cp1255 = (s: string) => Uint8Array.from([...s].map((ch) => (ch >= "א" && ch <= "ת" ? 0xe0 + ch.charCodeAt(0) - 0x5d0 : ch.charCodeAt(0))));
const CARD_HEAD = "תאריך עסקה,שם בית העסק,קטגוריה,סכום חיוב,תאריך חיוב";
const BANK_HEAD = "תאריך,תאריך ערך,תיאור,אסמכתא,חובה,זכות";
const rejects = async (p: Promise<unknown>, code: string, detail?: string) => {
  const e = await p.then(
    () => null,
    (x: unknown) => x,
  );
  expect(e).toBeInstanceOf(ServiceError);
  expect((e as ServiceError).code).toBe(code);
  if (detail) expect((e as ServiceError).detail).toContain(detail);
};

async function setup() {
  const ctx: Ctx = { ownerId: newOwner(), origin: "user" };
  await ensureDefaultCategories(db, ctx);
  const cats = await activeCategories(db, ctx);
  const cat = (key: string) => cats.find((c) => c.defaultKey === key)!.id;
  const bank = await createAccount(db, ctx, { name: "Leumi", type: "bank" }, today);
  const savings = await createAccount(db, ctx, { name: "Épargne", type: "savings" }, today);
  const { card: visa } = await createCard(db, ctx, { accountId: bank.id, name: "Visa", last4: "4821", config: { debitType: "deferred", debitDay: 10 }, effectiveFrom: { mode: "custom", month: "2026-01" } }, today);
  /** Draft → period → plan → decisions (proposed, plus `extra`) → apply. */
  const importFile = async (source: { kind: "bank"; accountId: string } | { kind: "card"; cardId: string }, text: string, extra: Record<number, Decision> = {}, opts: { bytes?: Uint8Array; period?: { from: string; to: string } } = {}) => {
    const id = await createDraft(db, ctx, { source, fileName: "releve.csv", bytes: opts.bytes ?? enc(text) }, today);
    const v = await draftView(db, ctx, id);
    const b = await updateDraft(db, ctx, id, v.batch.revision, { period: opts.period ?? { from: v.guess.from!, to: v.guess.to! } });
    const p = await previewImport(db, ctx, id, today);
    const decisions = p.lines
      .filter((l) => l.status !== "already")
      .flatMap((l) => {
        const decision = extra[l.line.row] ?? proposedDecision(l);
        return decision ? [{ row: l.line.row, decision }] : [];
      });
    return { id, preview: p, apply: (more: Partial<ApplyInput> = {}) => applyImport(db, ctx, id, { token: p.token, expectedRevision: b.revision, decisions, ...more }, today) };
  };
  return { ctx, cat, bank, savings, visa, importFile };
}

describe("reading statements", () => {
  it("a Windows-1255 card export: header found, mapping guessed, lines and skipped rows listed", async () => {
    const s = await setup();
    const text = `פירוט עסקאות\n${CARD_HEAD}\n05/11/2026,CAFE NOIR,מזון,45.00,10/12/2026\n,סהכ,,45.00,\n`;
    const id = await createDraft(db, s.ctx, { source: { kind: "card", cardId: s.visa.id }, fileName: "max.csv", bytes: cp1255(text) }, today);
    const v = await draftView(db, s.ctx, id);
    expect(v.batch).toMatchObject({ encoding: "windows-1255", headerRow: 1, format: "csv" });
    expect(v.lines.map((l) => [l.date, l.amount, l.chargeDate])).toEqual([["2026-11-05", -4500, "2026-12-10"]]);
    expect(v.skipped).toEqual([{ row: 2, reason: "date" }]);
  });
  it("a card that belongs to another owner, or a file over the limit, is refused", async () => {
    const s = await setup();
    const o = await setup();
    await rejects(createDraft(db, o.ctx, { source: { kind: "card", cardId: s.visa.id }, fileName: "x.csv", bytes: enc(CARD_HEAD) }, today), "invalid-reference");
    await rejects(createDraft(db, s.ctx, { source: { kind: "card", cardId: s.visa.id }, fileName: "x.csv", bytes: new Uint8Array(5 * 1024 * 1024 + 1) }, today), "invalid", "file-size");
  });
});

describe("the deferred-card lifecycle: purchases counted once, the bank debit once", () => {
  it("card statement → expected bill with linked purchases; bank debit → bill and purchases confirmed; re-imports change nothing", async () => {
    const s = await setup();
    // a purchase typed in before the statement
    const typed = await createEntry(db, s.ctx, { draft: { ...emptyDraft("expense", "2026-11-05", `card:${s.visa.id}`), amount: "45", categoryId: s.cat("restaurant") }, merchantName: "Cafe Noir" }, today);
    const cardText = `${CARD_HEAD}\n05/11/2026,CAFE NOIR TLV,מסעדות,45.00,10/12/2026\n06/11/2026,SUPER YUDA,מזון,120.50,10/12/2026\n`;
    const c = await s.importFile({ kind: "card", cardId: s.visa.id }, cardText, { 2: { action: "create", kind: "purchase", categoryId: s.cat("groceries"), merchantName: "Super Yuda", merchantId: null, counterAccountId: null } });
    expect(c.preview.lines.map((l) => [l.status, l.proposal.transactionId ?? null])).toEqual([
      ["match", typed.transaction.transaction.id],
      ["new", null],
    ]);
    await c.apply();
    const bills = await db.select().from(transactions).where(and(eq(transactions.ownerId, s.ctx.ownerId), eq(transactions.kind, "card_settlement")));
    expect(bills.map((b) => b.amount)).toEqual([16550]);
    const linked = await db.select().from(transactionSettlements).where(eq(transactionSettlements.viaCardBillId, bills[0]!.id));
    expect(linked.map((x) => [x.amount, x.status, x.date, x.accountId])).toEqual(
      expect.arrayContaining([
        [4500, "expected", "2026-12-10", null],
        [12050, "expected", "2026-12-10", null],
      ]),
    );
    expect(await db.select().from(coveragePeriods).where(eq(coveragePeriods.ownerId, s.ctx.ownerId))).toHaveLength(1);

    // the same file again: every line « already », nothing created
    const again = await s.importFile({ kind: "card", cardId: s.visa.id }, cardText);
    expect(again.preview.lines.map((l) => l.status)).toEqual(["already", "already"]);
    await again.apply();

    // the bank debit pays the bill: confirmed, its purchases confirmed on the debit date
    const b = await s.importFile({ kind: "bank", accountId: s.bank.id }, `${BANK_HEAD}\n10/12/2026,10/12/2026,ישראכרט,7001,165.50,\n`);
    expect(b.preview.lines[0]).toMatchObject({ kind: "card_bill", status: "bill", proposal: { transactionId: bills[0]!.id } });
    await b.apply();
    const after = await db.select().from(transactionSettlements).where(eq(transactionSettlements.viaCardBillId, bills[0]!.id));
    expect(after.every((x) => x.status === "confirmed" && x.date === "2026-12-10")).toBe(true);

    // accounting: 165.50 of expenses (once), 165.50 out of the bank account (once, the bill)
    const p = await postingsForRange(db, s.ctx, "2026-11-01", "2026-12-31");
    expect(totals(p.postings).grossExpense).toBe(16550);
    const cash = p.postings.filter((x) => x.measure === "account_cash" && x.accountId === s.bank.id && x.certainty === "confirmed").reduce((a, x) => a + x.amount, 0);
    expect(cash).toBe(-16550);
    expect(p.postings.filter((x) => x.measure === "external_cash" && x.unreconciled)).toHaveLength(0);
  });

  it("a debit of another amount: confirmed explicitly, authoritative for cash flow; purchases unchanged; the difference stays an unreconciled residual", async () => {
    const s = await setup();
    const cardText = `${CARD_HEAD}\n05/11/2026,CAFE NOIR TLV,מסעדות,45.00,10/12/2026\n`;
    await (await s.importFile({ kind: "card", cardId: s.visa.id }, cardText, { 1: { action: "create", kind: "purchase", categoryId: s.cat("restaurant"), merchantName: "Cafe Noir", merchantId: null, counterAccountId: null } })).apply();
    const [bill] = await db.select().from(transactions).where(and(eq(transactions.ownerId, s.ctx.ownerId), eq(transactions.kind, "card_settlement")));
    const b = await s.importFile({ kind: "bank", accountId: s.bank.id }, `${BANK_HEAD}\n10/12/2026,10/12/2026,ישראכרט,7001,49.50,\n`);
    // never automatic: shown with its difference, to confirm
    expect(b.preview.lines[0]).toMatchObject({ status: "ambiguous" });
    expect(proposedDecision(b.preview.lines[0]!)).toBeNull();
    const c = b.preview.lines[0]!.candidates[0]!;
    const id = b.id;
    const v = await draftView(db, s.ctx, id);
    await applyImport(db, s.ctx, id, { token: b.preview.token, expectedRevision: v.batch.revision, decisions: [{ row: 1, decision: { action: "bill", transactionId: c.transactionId, settlementId: c.settlementId! } }] }, today);
    const p = await postingsForRange(db, s.ctx, "2026-11-01", "2026-12-31");
    // the purchase keeps its recognised amount; the account is debited what the bank says
    expect(totals(p.postings).grossExpense).toBe(4500);
    const cash = p.postings.filter((x) => x.measure === "account_cash" && x.accountId === s.bank.id && x.certainty === "confirmed").reduce((a, x) => a + x.amount, 0);
    expect(cash).toBe(-4950);
    expect(p.postings.filter((x) => x.measure === "external_cash" && x.unreconciled).map((x) => [x.sourceId, x.amount])).toEqual([[bill!.id, -450]]);
  });

  it("the bank debit first: a new bill with the card's pending purchases attached; the card statement then links to it", async () => {
    const s = await setup();
    const typed = await createEntry(db, s.ctx, { draft: { ...emptyDraft("expense", "2026-11-05", `card:${s.visa.id}`), amount: "45", categoryId: s.cat("restaurant") }, merchantName: "Cafe Noir" }, today);
    const b = await s.importFile({ kind: "bank", accountId: s.bank.id }, `${BANK_HEAD}\n10/12/2026,10/12/2026,ישראכרט,7001,165.50,\n`);
    const pending = typed.transaction.settlements[0]!.id;
    expect(b.preview.lines[0]).toMatchObject({ status: "bill-new", proposal: { cardId: s.visa.id, attach: [pending] } });
    await b.apply();
    const [bill] = await db.select().from(transactions).where(and(eq(transactions.ownerId, s.ctx.ownerId), eq(transactions.kind, "card_settlement")));
    // the rest of the debit is shown as not yet justified (consolidated, never a second expense)
    let p = await postingsForRange(db, s.ctx, "2026-12-01", "2026-12-31");
    expect(p.postings.filter((x) => x.measure === "external_cash" && x.unreconciled).map((x) => x.amount)).toEqual([-12050]);
    const c = await s.importFile({ kind: "card", cardId: s.visa.id }, `${CARD_HEAD}\n05/11/2026,CAFE NOIR,מסעדות,45.00,10/12/2026\n06/11/2026,SUPER YUDA,מזון,120.50,10/12/2026\n`, {
      2: { action: "create", kind: "purchase", categoryId: s.cat("groceries"), merchantName: "Super Yuda", merchantId: null, counterAccountId: null },
    });
    await c.apply();
    const linked = await db.select().from(transactionSettlements).where(eq(transactionSettlements.viaCardBillId, bill!.id));
    expect(linked.map((x) => [x.amount, x.status]).sort()).toEqual([
      [12050, "confirmed"],
      [4500, "confirmed"],
    ]);
    expect(await db.select().from(transactions).where(and(eq(transactions.ownerId, s.ctx.ownerId), eq(transactions.kind, "card_settlement")))).toHaveLength(1);
    p = await postingsForRange(db, s.ctx, "2026-11-01", "2026-12-31");
    expect(totals(p.postings).grossExpense).toBe(16550);
    expect(p.postings.filter((x) => x.measure === "external_cash" && x.unreconciled)).toHaveLength(0);
  });
});

describe("statements as issuers really export them (annual exports)", () => {
  const purchase = (cat: string, name: string): Decision => ({ action: "create", kind: "purchase", categoryId: cat, merchantName: name, merchantId: null, counterAccountId: null });

  it("a workbook spread over sheets of the same columns is one statement; a sheet of other columns is not read", async () => {
    const s = await setup();
    const head = CARD_HEAD.split(",");
    const sheet = (rows: string[][]) => rows.map((r) => r.map((value) => ({ value })));
    const bytes = new Uint8Array(
      await writeXlsxFile([
        { data: sheet([["Transactions"], head, ["05/11/2026", "CAFE NOIR", "x", "45.00", "10/12/2026"], ["Total", "", "", "45.00", ""]]), sheet: "Domestic" },
        { data: sheet([["Transactions abroad"], ["2026"], head, ["07/11/2026", "BOOKS COM", "x", "30.25", "09/11/2026"]]), sheet: "Abroad" },
        { data: sheet([["Glossary", "Meaning"], ["x", "y"]]), sheet: "Help" },
      ] as never).toBuffer(),
    );
    const file = await readStatementFile(bytes, "export.xlsx");
    expect(file.sheets).toEqual({ read: 2, ignored: 1 });
    const id = await createDraft(db, s.ctx, { source: { kind: "card", cardId: s.visa.id }, fileName: "export.xlsx", bytes }, today);
    const v = await draftView(db, s.ctx, id);
    expect(v.lines.map((l) => [l.date, l.amount, l.chargeDate])).toEqual([
      ["2026-11-05", -4500, "2026-12-10"],
      ["2026-11-07", -3025, "2026-11-09"],
    ]);
    // the total row of the first sheet is reported, never dropped silently
    expect(v.skipped).toEqual([{ row: 2, reason: "date" }]);
  });

  it("charge dates one day apart (immediate debits) are separate bills, each matched by its own bank debit", async () => {
    const s = await setup();
    const cardText = `${CARD_HEAD}\n01/03/2026,ATM ONE,x,210.00,03/03/2026\n02/03/2026,SHOP TWO,x,64.00,04/03/2026\n03/03/2026,SHOP THREE,x,31.50,05/03/2026\n05/03/2026,CAFE NOIR,x,45.00,10/04/2026\n`;
    await (await s.importFile({ kind: "card", cardId: s.visa.id }, cardText, { 1: purchase(s.cat("other"), "Atm One"), 2: purchase(s.cat("other"), "Shop Two"), 3: purchase(s.cat("other"), "Shop Three"), 4: purchase(s.cat("restaurant"), "Cafe Noir") })).apply();
    const bills = async () => (await db.select({ t: transactions, s: transactionSettlements }).from(transactions).innerJoin(transactionSettlements, eq(transactionSettlements.transactionId, transactions.id)).where(and(eq(transactions.ownerId, s.ctx.ownerId), eq(transactions.kind, "card_settlement")))).map((x) => [x.s.date, x.t.amount, x.s.status]).sort();
    expect(await bills()).toEqual([
      ["2026-03-03", 21000, "expected"],
      ["2026-03-04", 6400, "expected"],
      ["2026-03-05", 3150, "expected"],
      ["2026-04-10", 4500, "expected"],
    ]);
    const b = await s.importFile({ kind: "bank", accountId: s.bank.id }, `${BANK_HEAD}\n03/03/2026,03/03/2026,ישראכרט,7001,210.00,\n04/03/2026,04/03/2026,ישראכרט,7002,64.00,\n05/03/2026,05/03/2026,ישראכרט,7003,31.50,\n`);
    expect(b.preview.lines.map((l) => l.status)).toEqual(["bill", "bill", "bill"]);
    await b.apply();
    expect((await bills()).map((x) => x[2])).toEqual(["confirmed", "confirmed", "confirmed", "expected"]);
    const p = await postingsForRange(db, s.ctx, "2026-03-01", "2026-04-30");
    expect(totals(p.postings).grossExpense).toBe(35050);
    expect(p.postings.filter((x) => x.measure === "external_cash" && x.unreconciled)).toHaveLength(0);
  });

  it("a later statement adding lines to a charge date raises its expected bill; undoing it restores the bill; a confirmed bill is never changed", async () => {
    const s = await setup();
    const first = `${CARD_HEAD}\n05/11/2026,CAFE NOIR,x,45.00,10/12/2026\n`;
    await (await s.importFile({ kind: "card", cardId: s.visa.id }, first, { 1: purchase(s.cat("restaurant"), "Cafe Noir") }, { period: { from: "2026-11-01", to: "2026-11-30" } })).apply();
    const bill = async () => (await db.select().from(transactions).where(and(eq(transactions.ownerId, s.ctx.ownerId), eq(transactions.kind, "card_settlement"))))[0]!;
    expect((await bill()).amount).toBe(4500);
    // the same month exported later: the first line is known, one purchase was added since
    const second = `${first}02/12/2026,SUPER YUDA,x,120.50,10/12/2026\n`;
    const c = await s.importFile({ kind: "card", cardId: s.visa.id }, second, { 2: purchase(s.cat("groceries"), "Super Yuda") }, { period: { from: "2026-11-01", to: "2026-12-06" } });
    expect(c.preview.lines.map((l) => l.status)).toEqual(["already", "new"]);
    await c.apply();
    expect((await bill()).amount).toBe(16550);
    const sets = await db.select().from(transactionSettlements).where(eq(transactionSettlements.transactionId, (await bill()).id));
    expect(sets.map((x) => [x.amount, x.status])).toEqual([[16550, "expected"]]);
    let p = await postingsForRange(db, s.ctx, "2026-11-01", "2026-12-31");
    expect(p.postings.filter((x) => x.measure === "external_cash" && x.unreconciled)).toHaveLength(0);
    // undone: the bill is the first statement's again
    const detail = await draftView(db, s.ctx, c.id);
    await rollbackImport(db, s.ctx, c.id, detail.batch.revision, []);
    expect((await bill()).amount).toBe(4500);
    // the bank debits it: confirmed; a statement imported afterwards never changes what the bank debited
    await (await s.importFile({ kind: "bank", accountId: s.bank.id }, `${BANK_HEAD}\n10/12/2026,10/12/2026,ישראכרט,7001,45.00,\n`)).apply();
    const third = `${first}03/12/2026,SHOP THREE,x,10.00,10/12/2026\n`;
    await (await s.importFile({ kind: "card", cardId: s.visa.id }, third, { 2: purchase(s.cat("other"), "Shop Three") }, { period: { from: "2026-11-01", to: "2026-12-07" } })).apply();
    const all = await db.select({ t: transactions, s: transactionSettlements }).from(transactions).innerJoin(transactionSettlements, eq(transactionSettlements.transactionId, transactions.id)).where(and(eq(transactions.ownerId, s.ctx.ownerId), eq(transactions.kind, "card_settlement")));
    // the same charge date: the purchase is linked to that bill, whose amount stays what the bank debited
    expect(all.map((x) => [x.t.amount, x.s.status])).toEqual([[4500, "confirmed"]]);
    p = await postingsForRange(db, s.ctx, "2026-11-01", "2026-12-31");
    expect(totals(p.postings).grossExpense).toBe(5500);
    const cash = p.postings.filter((x) => x.measure === "account_cash" && x.accountId === s.bank.id && x.certainty === "confirmed").reduce((acc, x) => acc + x.amount, 0);
    expect(cash).toBe(-4500);
  });

  it("an annual statement listing several instalments of two purchases of the same merchant and amount: each line on its own purchase and instalment", async () => {
    const s = await setup();
    const plan = async (date: string) =>
      (await createEntry(db, s.ctx, { draft: { ...emptyDraft("installment", date, `card:${s.visa.id}`), amount: "660", categoryId: s.cat("leisure"), installments: { count: "3", first: "2026-04-10", fees: "" } }, merchantName: "Toy Store" }, today)).transaction.transaction.id;
    const a = await plan("2026-03-05");
    const b = await plan("2026-03-12");
    const head = `${CARD_HEAD},הערות`;
    const charges = ["10/04/2026", "10/05/2026", "10/06/2026"];
    const row = (date: string, k: number) => `${date},TOY STORE,x,220.00,${charges[k - 1]},תשלום ${k} מתוך 3`;
    // a monthly statement first (one instalment of each), then the annual export with all of them
    const monthly = `${head}\n${row("05/03/2026", 2)}\n${row("12/03/2026", 2)}\n`;
    const m = await s.importFile({ kind: "card", cardId: s.visa.id }, monthly, {}, { period: { from: "2026-05-01", to: "2026-05-31" } });
    expect(m.preview.lines.map((l) => [l.status, l.proposal.transactionId])).toEqual([
      ["match", a],
      ["match", b],
    ]);
    await m.apply();
    const annual = `${head}\n${[1, 2, 3].map((n) => row("05/03/2026", n)).join("\n")}\n${[1, 2, 3].map((n) => row("12/03/2026", n)).join("\n")}\n`;
    const y = await s.importFile({ kind: "card", cardId: s.visa.id }, annual, {}, { period: { from: "2026-01-01", to: "2026-12-06" } });
    expect(y.preview.lines.map((l) => [l.status, l.proposal.transactionId ?? null])).toEqual([
      ["match", a],
      ["already", null],
      ["match", a],
      ["match", b],
      ["already", null],
      ["match", b],
    ]);
    await y.apply();
    for (const id of [a, b]) {
      const v = await getTransaction(db, s.ctx, id);
      // the three instalments of each purchase are linked to the bill of their own charge date
      expect(v.settlements.map((x) => [x.date, x.amount, !!x.viaCardBillId]).sort()).toEqual([
        ["2026-04-10", 22000, true],
        ["2026-05-10", 22000, true],
        ["2026-06-10", 22000, true],
      ]);
    }
    const bills = await db.select({ t: transactions, s: transactionSettlements }).from(transactions).innerJoin(transactionSettlements, eq(transactionSettlements.transactionId, transactions.id)).where(and(eq(transactions.ownerId, s.ctx.ownerId), eq(transactions.kind, "card_settlement")));
    expect(bills.map((x) => [x.s.date, x.t.amount]).sort()).toEqual([
      ["2026-04-10", 44000],
      ["2026-05-10", 44000],
      ["2026-06-10", 44000],
    ]);
    const p = await postingsForRange(db, s.ctx, "2026-03-01", "2026-12-31");
    expect(totals(p.postings).grossExpense).toBe(132000);
  });

  it("a charge date without its own debit never takes the place of a neighbouring debit, even one that is only partly explained", async () => {
    const s = await setup();
    // the bank debited 75.00 on the 4th; the statement then shows 64.00 charged that day and another purchase charged on the 6th (not debited yet)
    await (await s.importFile({ kind: "bank", accountId: s.bank.id }, `${BANK_HEAD}\n04/03/2026,04/03/2026,ישראכרט,7002,75.00,\n`)).apply();
    const cardText = `${CARD_HEAD}\n02/03/2026,SHOP TWO,x,64.00,04/03/2026\n04/03/2026,SHOP FOUR,x,9.00,06/03/2026\n`;
    await (await s.importFile({ kind: "card", cardId: s.visa.id }, cardText, { 1: purchase(s.cat("other"), "Shop Two"), 2: purchase(s.cat("other"), "Shop Four") })).apply();
    const all = await db.select({ t: transactions, s: transactionSettlements }).from(transactions).innerJoin(transactionSettlements, eq(transactionSettlements.transactionId, transactions.id)).where(and(eq(transactions.ownerId, s.ctx.ownerId), eq(transactions.kind, "card_settlement")));
    expect(all.map((x) => [x.s.date, x.t.amount, x.s.status]).sort()).toEqual([
      ["2026-03-04", 7500, "confirmed"],
      ["2026-03-06", 900, "expected"],
    ]);
    // what the debit of the 4th does not explain stays its own residual
    const p = await postingsForRange(db, s.ctx, "2026-03-01", "2026-04-30");
    expect(p.postings.filter((x) => x.measure === "external_cash" && x.unreconciled).map((x) => x.amount)).toEqual([-1100]);
  });

  it("an expense created from a bank line that carries a value date is a confirmed movement of the account, not an expected one", async () => {
    const s = await setup();
    const b = await s.importFile({ kind: "bank", accountId: s.bank.id }, `${BANK_HEAD}\n02/11/2026,01/11/2026,PHONE CO,9001,300.00,\n`, { 1: { action: "create", kind: "expense", categoryId: s.cat("telecom"), merchantName: "Phone Co", merchantId: null, counterAccountId: null } });
    await b.apply();
    const sets = await db.select().from(transactionSettlements).where(eq(transactionSettlements.ownerId, s.ctx.ownerId));
    expect(sets.map((x) => [x.amount, x.status, x.date, x.accountId])).toEqual([[30000, "confirmed", "2026-11-01", s.bank.id]]);
    const p = await postingsForRange(db, s.ctx, "2026-11-01", "2026-11-30");
    expect(p.postings.filter((x) => x.measure === "account_cash" && x.accountId === s.bank.id && x.certainty === "confirmed").reduce((acc, x) => acc + x.amount, 0)).toBe(-30000);
  });

  it("a debit posted a day after the statement's charge date still pays that charge date (no second bill)", async () => {
    const s = await setup();
    await (await s.importFile({ kind: "bank", accountId: s.bank.id }, `${BANK_HEAD}\n11/12/2026,11/12/2026,ישראכרט,7001,45.00,\n`)).apply();
    await (await s.importFile({ kind: "card", cardId: s.visa.id }, `${CARD_HEAD}\n05/11/2026,CAFE NOIR,x,45.00,10/12/2026\n`, { 1: purchase(s.cat("restaurant"), "Cafe Noir") })).apply();
    const all = await db.select({ t: transactions, s: transactionSettlements }).from(transactions).innerJoin(transactionSettlements, eq(transactionSettlements.transactionId, transactions.id)).where(and(eq(transactions.ownerId, s.ctx.ownerId), eq(transactions.kind, "card_settlement")));
    expect(all.map((x) => [x.s.date, x.t.amount, x.s.status])).toEqual([["2026-12-11", 4500, "confirmed"]]);
    const p = await postingsForRange(db, s.ctx, "2026-11-01", "2026-12-31");
    expect(p.postings.filter((x) => x.measure === "external_cash" && x.unreconciled)).toHaveLength(0);
  });
});

describe("idempotence and identical transactions", () => {
  it("two identical purchases stay two; an overlapping statement adds only what is new", async () => {
    const s = await setup();
    const r = (rows: string[]) => `${CARD_HEAD}\n${rows.join("\n")}\n`;
    const coffee = "07/11/2026,CAFE X,מסעדות,12.00,10/12/2026";
    const create = (row: number): Record<number, Decision> => ({ [row]: { action: "create", kind: "purchase", categoryId: s.cat("restaurant"), merchantName: "Cafe X", merchantId: null, counterAccountId: null } });
    const a = await s.importFile({ kind: "card", cardId: s.visa.id }, r([coffee, coffee]), { ...create(1), ...create(2) }, { period: { from: "2026-11-01", to: "2026-11-08" } });
    await a.apply();
    expect(await db.select().from(transactions).where(and(eq(transactions.ownerId, s.ctx.ownerId), eq(transactions.kind, "expense")))).toHaveLength(2);
    // overlapping statement: the two coffees again (reordered) plus a new line
    const b = await s.importFile({ kind: "card", cardId: s.visa.id }, r(["09/11/2026,BOOKS,ספרים,30.00,10/12/2026", coffee, coffee]), create(1), { period: { from: "2026-11-05", to: "2026-11-09" } });
    expect(b.preview.lines.map((l) => l.status)).toEqual(["new", "already", "already"]);
    await b.apply();
    expect(await db.select().from(transactions).where(and(eq(transactions.ownerId, s.ctx.ownerId), eq(transactions.kind, "expense")))).toHaveLength(3);
  });
});

describe("decisions, signed credits and rules", () => {
  it("an unknown bank credit must be decided; income created with its category; a rule only when confirmed explicitly", async () => {
    const s = await setup();
    const text = `${BANK_HEAD}\n01/12/2026,01/12/2026,SALARY ACME LTD,9001,,9000.00\n`;
    const a = await s.importFile({ kind: "bank", accountId: s.bank.id }, text);
    expect(a.preview.lines[0]).toMatchObject({ kind: "unknown", status: "review" });
    const err = await a.apply().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ImportRejected);
    const cats = await activeCategories(db, s.ctx);
    const salary = cats.find((c) => c.kind === "income")!.id;
    const b = await s.importFile({ kind: "bank", accountId: s.bank.id }, text, { 1: { action: "create", kind: "income", categoryId: salary, merchantName: null, merchantId: null, counterAccountId: null } });
    await b.apply();
    // a one-time decision: no rule was created
    expect(await db.select().from(importRules).where(eq(importRules.ownerId, s.ctx.ownerId))).toHaveLength(0);
    const [t] = await db.select().from(transactions).where(and(eq(transactions.ownerId, s.ctx.ownerId), eq(transactions.kind, "income")));
    expect([t!.amount, t!.accountId]).toEqual([900000, s.bank.id]);
    // the next salary with an explicit rule
    const c = await s.importFile({ kind: "bank", accountId: s.bank.id }, `${BANK_HEAD}\n01/01/2027,01/01/2027,SALARY ACME LTD,9002,,9000.00\n`, {
      1: { action: "create", kind: "income", categoryId: salary, merchantName: null, merchantId: null, counterAccountId: null },
    });
    await c.apply({ rules: [{ pattern: "salary acme", sourceKind: "bank", kind: "income", merchantId: null, categoryId: salary }] });
    const d = await s.importFile({ kind: "bank", accountId: s.bank.id }, `${BANK_HEAD}\n01/02/2027,01/02/2027,SALARY ACME LTD,9003,,9000.00\n`);
    expect(d.preview.lines[0]).toMatchObject({ kind: "income", status: "new", categoryId: salary });
  });

  it("a transfer between own accounts needs its counter account; it is one transfer, not an expense", async () => {
    const s = await setup();
    const a = await s.importFile({ kind: "bank", accountId: s.bank.id }, `${BANK_HEAD}\n03/12/2026,03/12/2026,העברה לחיסכון,9101,500.00,\n`, {
      1: { action: "create", kind: "transfer", categoryId: null, merchantName: null, merchantId: null, counterAccountId: s.savings.id },
    });
    await a.apply();
    const [t] = await db.select().from(transactions).where(and(eq(transactions.ownerId, s.ctx.ownerId), eq(transactions.kind, "transfer")));
    expect([t!.accountId, t!.counterAccountId, t!.amount]).toEqual([s.bank.id, s.savings.id, 50000]);
    const p = await postingsForRange(db, s.ctx, "2026-12-01", "2026-12-31");
    expect(totals(p.postings).grossExpense).toBe(0);
  });
});

describe("stale previews and protected reconciliation", () => {
  it("a candidate edited after the preview makes the plan stale; a reconciled settlement cannot be changed or deleted silently", async () => {
    const s = await setup();
    const typed = await createEntry(db, s.ctx, { draft: { ...emptyDraft("expense", "2026-12-02", `bank:${s.bank.id}`), amount: "80", categoryId: s.cat("groceries") }, merchantName: "Shufersal" }, today);
    const text = `${BANK_HEAD}\n02/12/2026,02/12/2026,SHUFERSAL DEAL,9201,80.00,\n`;
    const a = await s.importFile({ kind: "bank", accountId: s.bank.id }, text);
    expect(a.preview.lines[0]).toMatchObject({ status: "match" });
    // an edit between the preview and the apply
    const t0 = await getTransaction(db, s.ctx, typed.transaction.transaction.id);
    await updateEntry(db, s.ctx, t0.transaction.id, t0.transaction.revision, { draft: { ...emptyDraft("expense", "2026-12-02", `bank:${s.bank.id}`), amount: "80", categoryId: s.cat("restaurant") }, merchantName: "Shufersal" }, today);
    await rejects(a.apply(), "stale");
    const b = await s.importFile({ kind: "bank", accountId: s.bank.id }, text);
    await b.apply();
    const t1 = await getTransaction(db, s.ctx, t0.transaction.id);
    // the amount is verified by the statement now: changing it is refused, deleting it too
    await rejects(updateEntry(db, s.ctx, t1.transaction.id, t1.transaction.revision, { draft: { ...emptyDraft("expense", "2026-12-02", `bank:${s.bank.id}`), amount: "81", categoryId: s.cat("restaurant") }, merchantName: "Shufersal" }, today), "forbidden-state", "reconciled-settlement");
    await rejects(deleteTransaction(db, s.ctx, t1.transaction.id), "forbidden-state", "reconciled");
    // a category change keeps the settlement: allowed
    await updateEntry(db, s.ctx, t1.transaction.id, t1.transaction.revision, { draft: { ...emptyDraft("expense", "2026-12-02", `bank:${s.bank.id}`), amount: "80", categoryId: s.cat("groceries") }, merchantName: "Shufersal" }, today);
  });
});

describe("conflict-aware rollback", () => {
  it("created transactions are removed, matched ones restored; a later edit needs an explicit « keep »; lines stay as history", async () => {
    const s = await setup();
    const typed = await createEntry(db, s.ctx, { draft: { ...emptyDraft("expense", "2026-12-02", `bank:${s.bank.id}`), amount: "80", categoryId: s.cat("groceries") }, merchantName: "Shufersal" }, today);
    const before = (await getTransaction(db, s.ctx, typed.transaction.transaction.id)).settlements[0]!;
    const a = await s.importFile({ kind: "bank", accountId: s.bank.id }, `${BANK_HEAD}\n02/12/2026,03/12/2026,SHUFERSAL DEAL,9301,80.00,\n04/12/2026,04/12/2026,PHARM,9302,25.00,\n`, {
      2: { action: "create", kind: "expense", categoryId: s.cat("health"), merchantName: "Pharm", merchantId: null, counterAccountId: null },
    });
    const applied = await a.apply();
    const created = await db.select().from(statementLines).where(and(eq(statementLines.batchId, a.id), eq(statementLines.outcome, "created")));
    // a later edit of the created transaction (its category)
    const ct = await getTransaction(db, s.ctx, created[0]!.transactionId!);
    await db.update(transactions).set({ note: "edited later" }).where(eq(transactions.id, ct.transaction.id));
    const pv = await rollbackPreview(db, s.ctx, a.id);
    const conflicted = pv.items.filter((i) => i.conflicts.length);
    expect(conflicted.map((i) => [i.effect, i.conflicts])).toEqual([["created", ["edited"]]]);
    await rejects(rollbackImport(db, s.ctx, a.id, applied.batch.revision, []), "conflict", "rollback-conflicts");
    await rollbackImport(db, s.ctx, a.id, applied.batch.revision, conflicted.map((i) => i.effectId));
    // the edited one is kept; the matched settlement is back as it was; lines kept as history
    expect((await getTransaction(db, s.ctx, ct.transaction.id)).transaction.note).toBe("edited later");
    const restored = (await getTransaction(db, s.ctx, typed.transaction.transaction.id)).settlements[0]!;
    expect([restored.date, restored.status]).toEqual([before.date, before.status]);
    const lines = await db.select().from(statementLines).where(eq(statementLines.batchId, a.id));
    expect(lines.map((l) => l.state)).toEqual(["rolled_back", "rolled_back"]);
    expect(await db.select().from(coveragePeriods).where(and(eq(coveragePeriods.ownerId, s.ctx.ownerId), eq(coveragePeriods.active, true)))).toHaveLength(0);
    // after a rollback the same statement can be imported again
    const again = await s.importFile({ kind: "bank", accountId: s.bank.id }, `${BANK_HEAD}\n02/12/2026,03/12/2026,SHUFERSAL DEAL,9301,80.00,\n`);
    expect(again.preview.lines[0]!.status).not.toBe("already");
  });
});

describe("partial reconciliation, card credits, third-party purchases", () => {
  it("a card credit is a refund of its original (here a purchase of the same statement): money in, never income", async () => {
    const s = await setup();
    const a = await s.importFile({ kind: "card", cardId: s.visa.id }, `${CARD_HEAD}\n05/11/2026,ZARA,אופנה,200.00,10/12/2026\n08/11/2026,ZARA,אופנה,-50.00,10/12/2026\n`, {
      1: { action: "create", kind: "purchase", categoryId: s.cat("clothing"), merchantName: "Zara", merchantId: null, counterAccountId: null },
    });
    expect(a.preview.lines.map((l) => [l.kind, l.line.amount])).toEqual([
      ["purchase", -20000],
      ["refund", 5000],
    ]);
    expect(a.preview.lines[1]).toMatchObject({ status: "new", proposal: { linkedToRow: 1 } });
    const r = await a.apply();
    expect(r.impact.counts).toMatchObject({ created: 2 });
    const p = await postingsForRange(db, s.ctx, "2026-11-01", "2026-11-30");
    expect(totals(p.postings)).toMatchObject({ grossExpense: 20000, refunds: 5000, netExpense: 15000, income: 0 });
  });

  it("lines left « later » are applied as unresolved history (partial reconciliation)", async () => {
    const s = await setup();
    const a = await s.importFile({ kind: "card", cardId: s.visa.id }, `${CARD_HEAD}\n05/11/2026,ZARA,אופנה,200.00,10/12/2026\n06/11/2026,BOOKS,ספרים,30.00,10/12/2026\n`, {
      1: { action: "later" },
      2: { action: "create", kind: "purchase", categoryId: s.cat("books"), merchantName: "Books", merchantId: null, counterAccountId: null },
    });
    const r = await a.apply();
    expect(r.impact.counts).toMatchObject({ later: 1, created: 1 });
    const lines = await db.select().from(statementLines).where(eq(statementLines.batchId, a.id));
    expect(lines.map((l) => l.outcome).sort()).toEqual(["created", "later"]);
  });

  it("a purchase paid by someone else is never a candidate, and the database refuses to reconcile it", async () => {
    const s = await setup();
    await createEntry(db, s.ctx, { draft: { ...emptyDraft("thirdparty", "2026-12-02", "cash"), amount: "80", categoryId: s.cat("groceries"), counterparty: "Maman" }, merchantName: "Shufersal" }, today);
    const a = await s.importFile({ kind: "bank", accountId: s.bank.id }, `${BANK_HEAD}\n02/12/2026,02/12/2026,SHUFERSAL,9401,80.00,\n`, {
      1: { action: "create", kind: "expense", categoryId: s.cat("groceries"), merchantName: "Shufersal", merchantId: null, counterAccountId: null },
    });
    expect(a.preview.lines[0]).toMatchObject({ status: "new", candidates: [] });
    await a.apply();
    const [tp] = await db.select().from(transactions).where(and(eq(transactions.ownerId, s.ctx.ownerId), eq(transactions.funding, "third_party")));
    await expect(db.update(statementLines).set({ transactionId: tp!.id, settlementId: null }).where(eq(statementLines.batchId, a.id))).rejects.toThrow();
  });
});

describe("rollback of a card statement", () => {
  it("without later changes there is no conflict; everything is undone", async () => {
    const s = await setup();
    const typed = await createEntry(db, s.ctx, { draft: { ...emptyDraft("expense", "2026-11-05", `card:${s.visa.id}`), amount: "45", categoryId: s.cat("restaurant") }, merchantName: "Cafe Noir" }, today);
    const c = await s.importFile({ kind: "card", cardId: s.visa.id }, `${CARD_HEAD}\n05/11/2026,CAFE NOIR TLV,מסעדות,45.00,10/12/2026\n06/11/2026,SUPER YUDA,מזון,120.50,10/12/2026\n`, {
      2: { action: "create", kind: "purchase", categoryId: s.cat("groceries"), merchantName: "Super Yuda", merchantId: null, counterAccountId: null },
    });
    const applied = await c.apply();
    const pv = await rollbackPreview(db, s.ctx, c.id);
    expect(pv.items.filter((i) => i.conflicts.length).map((i) => [i.effect, i.conflicts])).toEqual([]);
    await rollbackImport(db, s.ctx, c.id, applied.batch.revision, []);
    expect(await db.select().from(transactions).where(and(eq(transactions.ownerId, s.ctx.ownerId), eq(transactions.kind, "card_settlement")))).toHaveLength(0);
    const t = await getTransaction(db, s.ctx, typed.transaction.transaction.id);
    expect(t.settlements.map((x) => [x.viaCardBillId, x.status, x.date])).toEqual([[null, "expected", "2026-12-10"]]);
  });
});

describe("statement requirements and coverage (D-019)", () => {
  it("effective-dated requirements: defaults from the day added, a movable start, an end, history kept, never overlapping", async () => {
    const s = await setup();
    const reqs = async () => (await db.select().from(statementRequirements).where(eq(statementRequirements.ownerId, s.ctx.ownerId))).map((r) => [r.sourceKey, r.from, r.to]).sort();
    // bank account and card required from the day they were added; a savings account is not
    expect(await reqs()).toEqual([
      [`acc:${s.bank.id}`, today, null],
      [`card:${s.visa.id}`, today, null],
    ]);
    await requireStatements(db, s.ctx, `card:${s.visa.id}`, "2026-11-01");
    await endRequirement(db, s.ctx, `card:${s.visa.id}`, "2026-11-30");
    await rejects(requireStatements(db, s.ctx, `card:${s.visa.id}`, "2026-11-20"), "invalid", "overlap");
    await requireStatements(db, s.ctx, `card:${s.visa.id}`, "2027-01-01");
    expect((await reqs()).filter((r) => r[0] === `card:${s.visa.id}`)).toEqual([
      [`card:${s.visa.id}`, "2026-11-01", "2026-11-30"],
      [`card:${s.visa.id}`, "2027-01-01", null],
    ]);
    const o = await setup();
    await rejects(requireStatements(db, o.ctx, `card:${s.visa.id}`, "2026-01-01"), "invalid-reference");
    // October: before the day the bank account was added — undetermined (D-021), never « missing »; December: the card is not applicable
    const cov = await coverageInputs(db, s.ctx);
    expect(monthCoverage("2026-10", cov.requirements, cov.periods, today).status).toBe("undetermined");
    const dec = monthCoverage("2026-12", cov.requirements, cov.periods, today);
    expect(dec.sources.map((x) => x.key)).toEqual([`acc:${s.bank.id}`]);
  });

  it("rollback withdraws only its own coverage; coverage supported by another valid import stays; reconciliation completeness is separate", async () => {
    const s = await setup();
    await requireStatements(db, s.ctx, `card:${s.visa.id}`, "2026-11-01");
    await endRequirement(db, s.ctx, `acc:${s.bank.id}`, today); // only the card for this test
    await db.delete(statementRequirements).where(and(eq(statementRequirements.ownerId, s.ctx.ownerId), eq(statementRequirements.sourceKey, `acc:${s.bank.id}`)));
    const nov = async () => {
      const c = await coverageInputs(db, s.ctx);
      return monthCoverage("2026-11", c.requirements, c.periods, today);
    };
    const a = await s.importFile({ kind: "card", cardId: s.visa.id }, `${CARD_HEAD}
03/11/2026,ZARA,אופנה,200.00,10/12/2026
`, { 1: { action: "later" } }, { period: { from: "2026-11-01", to: "2026-11-30" } });
    const ra = await a.apply();
    const b = await s.importFile(
      { kind: "card", cardId: s.visa.id },
      `${CARD_HEAD}
20/11/2026,BOOKS,ספרים,30.00,10/12/2026
`,
      { 1: { action: "create", kind: "purchase", categoryId: s.cat("books"), merchantName: "Books", merchantId: null, counterAccountId: null } },
      { period: { from: "2026-11-15", to: "2026-11-30" } },
    );
    await b.apply();
    expect(await nov()).toMatchObject({ status: "complete", ratio: 1 });
    expect(await pendingLines(db, s.ctx)).toEqual([{ month: "2026-11", sourceKey: `card:${s.visa.id}`, n: 1 }]);
    // undo the first import: its days are missing again, the second keeps the 15th → 30th; its pending line is gone
    const pa = await rollbackPreview(db, s.ctx, a.id);
    await rollbackImport(db, s.ctx, a.id, pa.batch.revision, []);
    const after = await nov();
    expect(after.status).toBe("incomplete");
    expect(after.sources[0]!.missing).toEqual([{ from: "2026-11-01", to: "2026-11-14" }]);
    expect(await pendingLines(db, s.ctx)).toEqual([]);
    // a rolled-back import alone never establishes completeness
    const pb = await rollbackPreview(db, s.ctx, b.id);
    await rollbackImport(db, s.ctx, b.id, pb.batch.revision, []);
    expect((await nov()).ratio).toBe(0);
    expect(ra.impact.counts.later).toBe(1);
  });
});

describe("deferred lines, possible duplicates and manual reconciliation (D-019)", () => {
  const books = (s: Awaited<ReturnType<typeof setup>>): Decision => ({ action: "create", kind: "purchase", categoryId: s.cat("books"), merchantName: "Books", merchantId: null, counterAccountId: null });
  const expenses = async (s: Awaited<ReturnType<typeof setup>>) => db.select().from(transactions).where(and(eq(transactions.ownerId, s.ctx.ownerId), eq(transactions.kind, "expense")));

  it("a « later » line stays actionable: processed by a re-import (once), pending again if that import is undone", async () => {
    const s = await setup();
    const text = `${CARD_HEAD}
06/11/2026,BOOKS,ספרים,30.00,10/12/2026
`;
    const period = { from: "2026-11-01", to: "2026-11-30" };
    await (await s.importFile({ kind: "card", cardId: s.visa.id }, text, { 1: { action: "later" } }, { period })).apply();
    const second = await s.importFile({ kind: "card", cardId: s.visa.id }, text, { 1: books(s) }, { period });
    expect(second.preview.lines[0]).toMatchObject({ deferredBefore: true });
    expect(second.preview.lines[0]!.status).not.toBe("already");
    await second.apply();
    expect(await expenses(s)).toHaveLength(1);
    expect(await pendingLines(db, s.ctx)).toEqual([]);
    const states = await db.select({ state: statementLines.state, outcome: statementLines.outcome }).from(statementLines).where(eq(statementLines.ownerId, s.ctx.ownerId));
    expect(states.map((x) => `${x.state}/${x.outcome}`).sort()).toEqual(["applied/created", "superseded/later"]);
    // a third import of the same statement: already processed, nothing applied twice
    const third = await s.importFile({ kind: "card", cardId: s.visa.id }, text, {}, { period });
    expect(third.preview.lines.map((l) => l.status)).toEqual(["already"]);
    // undoing the second import: the line is pending again, never lost
    const p2 = await rollbackPreview(db, s.ctx, second.id);
    await rollbackImport(db, s.ctx, second.id, p2.batch.revision, []);
    expect(await pendingLines(db, s.ctx)).toEqual([{ month: "2026-11", sourceKey: `card:${s.visa.id}`, n: 1 }]);
    expect(await expenses(s)).toHaveLength(0);
  });

  it("overlapping partial statements: an identical line on a boundary day is exposed, kept when it is another purchase, and a re-import stays idempotent", async () => {
    const s = await setup();
    const coffee = "15/11/2026,CAFE X,מסעדות,12.00,10/12/2026";
    const cafe: Decision = { action: "create", kind: "purchase", categoryId: s.cat("restaurant"), merchantName: "Cafe X", merchantId: null, counterAccountId: null };
    await (await s.importFile({ kind: "card", cardId: s.visa.id }, `${CARD_HEAD}
${coffee}
`, { 1: cafe }, { period: { from: "2026-11-01", to: "2026-11-15" } })).apply();
    // the next statement starts on the 15th: its coffee may be the same one or a second one
    const next = `${CARD_HEAD}
${coffee}
20/11/2026,BOOKS,ספרים,30.00,10/12/2026
`;
    const p = { from: "2026-11-15", to: "2026-11-30" };
    const b = await s.importFile({ kind: "card", cardId: s.visa.id }, next, { 2: books(s) }, { period: p });
    expect(b.preview.lines.map((l) => l.status)).toEqual(["duplicate", "new"]);
    // undecided → refused (never suppressed silently)
    await expect(b.apply()).rejects.toBeInstanceOf(ImportRejected);
    // the user says it is a second coffee: both kept
    const b2 = await s.importFile({ kind: "card", cardId: s.visa.id }, next, { 1: cafe, 2: books(s) }, { period: p });
    await b2.apply();
    expect(await expenses(s)).toHaveLength(3);
    // the same statement again: everything already imported
    const b3 = await s.importFile({ kind: "card", cardId: s.visa.id }, next, {}, { period: p });
    expect(b3.preview.lines.map((l) => l.status)).toEqual(["already", "already"]);
    // a third statement over the same boundary: its coffee is « the line already imported » by decision
    const c = await s.importFile({ kind: "card", cardId: s.visa.id }, `${CARD_HEAD}
${coffee}
`, { 1: { action: "skip" } }, { period: { from: "2026-11-15", to: "2026-11-16" } });
    expect(c.preview.lines.map((l) => l.status)).toEqual(["duplicate"]);
    const rc = await c.apply();
    expect(rc.impact.counts.already).toBe(1);
    expect(await expenses(s)).toHaveLength(3);
  });

  it("manual reconciliation outside the suggestion window is allowed and checked; an incompatible transaction is refused", async () => {
    const s = await setup();
    const typed = await createEntry(db, s.ctx, { draft: { ...emptyDraft("expense", "2026-10-01", `card:${s.visa.id}`), amount: "30", categoryId: s.cat("books") }, merchantName: "Old shop" }, today);
    const other = await createEntry(db, s.ctx, { draft: { ...emptyDraft("expense", "2026-11-20", `card:${s.visa.id}`), amount: "31", categoryId: s.cat("books") }, merchantName: "Other" }, today);
    const id = await createDraft(db, s.ctx, { source: { kind: "card", cardId: s.visa.id }, fileName: "r.csv", bytes: enc(`${CARD_HEAD}
25/11/2026,UNRELATED,ספרים,30.00,10/12/2026
`) }, today);
    const v = await draftView(db, s.ctx, id);
    const rb = await updateDraft(db, s.ctx, id, v.batch.revision, { period: { from: "2026-11-01", to: "2026-11-30" } });
    const pv = await previewImport(db, s.ctx, id, today);
    expect(pv.lines[0]!.candidates).toEqual([]);
    const found = await manualCandidates(db, s.ctx, id, 1, today);
    expect(found.map((f) => f.transactionId)).toEqual([typed.transaction.transaction.id]);
    const settlementId = found[0]!.settlementId;
    await expect(
      applyImport(db, s.ctx, id, { token: pv.token, expectedRevision: rb.revision, decisions: [{ row: 1, decision: { action: "match", transactionId: other.transaction.transaction.id, settlementId: null, manual: true } }] }, today),
    ).rejects.toBeInstanceOf(ImportRejected);
    await applyImport(db, s.ctx, id, { token: pv.token, expectedRevision: rb.revision, decisions: [{ row: 1, decision: { action: "match", transactionId: typed.transaction.transaction.id, settlementId, manual: true } }] }, today);
    const [l] = await db.select().from(statementLines).where(eq(statementLines.batchId, id));
    expect(l).toMatchObject({ outcome: "matched", transactionId: typed.transaction.transaction.id });
  });
});

describe("XLSX safety (D-019)", () => {
  it("a decompression bomb or a damaged workbook is refused before any parsing", async () => {
    const bomb = zipSync({ "[Content_Types].xml": new Uint8Array(10), "xl/sharedStrings.xml": new Uint8Array(30 * 1024 * 1024) }, { level: 9 });
    await rejects(readStatementFile(bomb, "x.xlsx"), "invalid", "file-expanded");
    await rejects(readStatementFile(new Uint8Array([0x50, 0x4b, 3, 4, 1, 2, 3]), "x.xlsx"), "invalid", "file-unreadable");
  });
});

describe("pending lines resolved one by one, without re-importing (Phase 11: FW-09)", () => {
  const card = (s: Awaited<ReturnType<typeof setup>>) =>
    s.importFile({ kind: "card", cardId: s.visa.id }, `${CARD_HEAD}\n05/11/2026,ZARA,אופנה,200.00,10/12/2026\n06/11/2026,BOOKS,ספרים,30.00,10/12/2026\n`, {
      1: { action: "later" },
      2: { action: "create", kind: "purchase", categoryId: s.cat("books"), merchantName: "Books", merchantId: null, counterAccountId: null },
    });

  it("deferred card: the line is created through the import's path, its card bill (estimated by the import) includes it; undoing the import undoes it too", async () => {
    const s = await setup();
    const a = await card(s);
    const applied = await a.apply();
    const billOf = async () => (await db.select().from(transactions).where(and(eq(transactions.ownerId, s.ctx.ownerId), eq(transactions.kind, "card_settlement")))).map((t) => t.amount);
    expect(await billOf()).toEqual([3000]);
    const [pending] = await pendingLineList(db, s.ctx);
    expect(pending).toMatchObject({ description: "ZARA", amount: -20000 });
    const v = await pendingLineView(db, s.ctx, pending!.id, today);
    expect(v.line).toMatchObject({ description: "ZARA", amount: -20000, kind: "purchase" });
    expect(v.batch.id).toBe(a.id);
    const r = await resolvePendingLine(db, s.ctx, pending!.id, { token: v.token, decision: { action: "create", kind: "purchase", categoryId: s.cat("clothing"), merchantName: "Zara", merchantId: null, counterAccountId: null } }, today);
    expect(r.outcome).toBe("created");
    // nothing pending; the old line kept as history; one bill including both purchases
    expect(await pendingLineList(db, s.ctx)).toEqual([]);
    const lines = await db.select().from(statementLines).where(eq(statementLines.batchId, a.id));
    expect(lines.map((l) => [l.description, l.state, l.outcome]).sort()).toEqual([
      ["BOOKS", "applied", "created"],
      ["ZARA", "applied", "created"],
      ["ZARA", "superseded", "later"],
    ]);
    expect(await billOf()).toEqual([23000]);
    const linked = await db.select().from(transactionSettlements).where(eq(transactionSettlements.transactionId, r.transactionId!));
    expect(linked[0]!.viaCardBillId).not.toBeNull();
    // resolving it again is refused (no longer pending)
    await rejects(resolvePendingLine(db, s.ctx, pending!.id, { token: v.token, decision: { action: "ignore" } }, today), "forbidden-state");
    // undoing the import: everything it did, including the resolution, goes; nothing comes back pending
    await rollbackImport(db, s.ctx, a.id, applied.batch.revision, []);
    expect(await pendingLineList(db, s.ctx)).toEqual([]);
    expect(await billOf()).toEqual([]);
    expect((await db.select().from(transactions).where(eq(transactions.ownerId, s.ctx.ownerId))).filter((t) => t.kind === "expense")).toEqual([]);
  });

  it("bank account: a pending line matched to the operation typed since, side by side with its criteria; a stale view is refused", async () => {
    const s = await setup();
    const a = await s.importFile({ kind: "bank", accountId: s.bank.id }, `${BANK_HEAD}\n02/12/2026,02/12/2026,SHUFERSAL,9401,80.00,\n`, { 1: { action: "later" } });
    await a.apply();
    const [pending] = await pendingLineList(db, s.ctx);
    const before = await pendingLineView(db, s.ctx, pending!.id, today);
    expect(before.candidates).toEqual([]);
    // the expense is typed afterwards: it becomes a candidate, with its criteria
    const t = await createEntry(db, s.ctx, { draft: { ...emptyDraft("expense", "2026-12-02", `bank:${s.bank.id}`), amount: "80", categoryId: s.cat("groceries") }, merchantName: "Shufersal" }, today);
    await rejects(resolvePendingLine(db, s.ctx, pending!.id, { token: before.token, decision: { action: "ignore" } }, today), "stale");
    const v = await pendingLineView(db, s.ctx, pending!.id, today);
    const c = v.candidates.find((x) => x.transactionId === t.transaction.transaction.id)!;
    expect(c).toMatchObject({ amount: 8000, date: "2026-12-02", evidence: { amount: "equal", dateDays: 0 } });
    const r = await resolvePendingLine(db, s.ctx, pending!.id, { token: v.token, decision: { action: "match", transactionId: c.transactionId, settlementId: c.settlementId } }, today);
    expect(r).toMatchObject({ outcome: "matched", transactionId: t.transaction.transaction.id });
    const [set] = await db.select().from(transactionSettlements).where(eq(transactionSettlements.transactionId, t.transaction.transaction.id));
    expect(set!.status).toBe("confirmed");
    // another owner sees nothing
    const o = await setup();
    await rejects(pendingLineView(db, o.ctx, pending!.id, today), "not-found");
  });
});

describe("QA11-04 — a line deferred then resolved: every read model agrees", () => {
  it("income matched at import, expense deferred then created on its own: one transaction, nothing to review, both reconciled in the register and the export; one detail line per source row", async () => {
    const s = await setup();
    const income = await createEntry(db, s.ctx, { draft: { ...emptyDraft("income", "2026-12-01", "cash"), amount: "300", categoryId: s.cat("salary"), accountId: s.bank.id } }, today);
    const a = await s.importFile({ kind: "bank", accountId: s.bank.id }, `${BANK_HEAD}\n01/12/2026,01/12/2026,EMPLOYER,9001,,300.00\n03/12/2026,03/12/2026,KIOSK,9002,19.00,\n`, { 2: { action: "later" } });
    const plan = a.preview.lines.find((l) => l.line.row === 1)!;
    const cand = plan.candidates.find((c) => c.transactionId === income.transaction.transaction.id)!;
    await a.apply({ decisions: [{ row: 1, decision: { action: "match", transactionId: cand.transactionId, settlementId: cand.settlementId } }, { row: 2, decision: { action: "later" } }] });
    const summaryOf = async () => (await listImports(db, s.ctx)).find((b) => b.id === a.id)!.counts;
    expect((await summaryOf()).later).toBe(1);

    const [pending] = await pendingLineList(db, s.ctx);
    const v = await pendingLineView(db, s.ctx, pending!.id, today);
    const r = await resolvePendingLine(db, s.ctx, pending!.id, { token: v.token, decision: { action: "create", kind: "expense", categoryId: s.cat("groceries"), merchantName: "Kiosk", merchantId: null, counterAccountId: null } }, today);
    expect(r.outcome).toBe("created");
    // exactly one 19 ILS expense, nothing pending, nothing left to review in the summary
    const expenses = (await db.select().from(transactions).where(and(eq(transactions.ownerId, s.ctx.ownerId), eq(transactions.kind, "expense")))).filter((t) => t.amount === 1900);
    expect(expenses).toHaveLength(1);
    expect(await pendingLineList(db, s.ctx)).toEqual([]);
    expect(await summaryOf()).toEqual({ matched: 1, created: 1 });
    // the detail: one line per source row, the deferred attempt kept as that row's history
    const d = await importDetail(db, s.ctx, a.id);
    expect(d.lines.map((l) => [l.rowIndex, l.outcome, l.earlier.map((e) => e.outcome)])).toEqual([
      [1, "matched", []],
      [2, "created", ["later"]],
    ]);
    // register and export say the same: both reconciled
    const reg = await queryRegister(db, s.ctx, { showIncoming: true }, (c) => c.name ?? c.defaultKey ?? "");
    const byId = Object.fromEntries(reg.lines.map((l) => [l.id, l.reconciliation]));
    expect(byId[income.transaction.transaction.id]).toBe("reconciled");
    expect(byId[r.transactionId!]).toBe("reconciled");
    const rows = await registerRows(db, s.ctx, { from: "2026-12-01", to: "2026-12-31", perspective: "purchase" }, "fr");
    expect(Object.fromEntries(rows.map((x) => [x.id, x.reconciled]))).toEqual({ [income.transaction.transaction.id]: "yes", [r.transactionId!]: "yes" });
  });
});

