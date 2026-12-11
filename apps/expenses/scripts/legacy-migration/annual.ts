/**
 * The annual statements the user obtained after the reconstruction (DECISIONS D-040), imported through the
 * STANDARD V1 import — createDraft → period → previewImport → applyImport — and reconciled by the V1 engine.
 *
 * Nothing here is an import system: this file only plays the user's review of each line of two statements, with
 * a written policy (the engine's own proposals, plus the rules of the private configuration), so the result can
 * be simulated, verified and approved before it is applied. One-time tooling, deleted with the rest after the
 * cutover; the reconstruction of the legacy data (reconstruct.ts) stays a separate step.
 *
 * Policy, in short — a line is created only when its nature is explicit, matched only with evidence, and left
 * pending (« later ») otherwise:
 * - lines already imported from the confirmed statements are not applied again;
 * - a cash withdrawal or a money transfer by card is never an expense (pending);
 * - a debit by the declared card's issuer pays the bill of that charge date (its unexplained part stays a residual);
 * - a loan line is a repayment only when the bank names it principal or interest; proceeds are never income;
 * - a bank credit or transfer whose nature the statement does not state stays pending.
 */
import { and, eq, sql } from "drizzle-orm";

import * as fin from "@/db/fin";
import { emptyDraft } from "@/domain/entry";
import type { Decision } from "@/domain/imports/impact";
import { parseAmountText } from "@/domain/imports/parse";
import type { PlannedLine } from "@/domain/imports/plan";
import { toShekelsString } from "@/domain/money";
import { declareBalance } from "@/server/balances";
import type { Ctx, FinDb } from "@/server/core";
import { createEntry } from "@/server/entry";
import { applyImport, createDraft, deleteDraft, previewImport, updateDraft } from "@/server/imports";
import { getTransaction } from "@/server/transactions";

import { CONFIG, readStatement, type reconstruct, today } from "./reconstruct";

type Run = Awaited<ReturnType<typeof reconstruct>>;
type Statement = Awaited<ReturnType<typeof readStatement>>;
type Source = { kind: "bank"; accountId: string } | { kind: "card"; cardId: string };

/** How a line of an annual statement was decided (kept for the private report; amounts never reach the terminal). */
export interface AnnualDecision { source: "card" | "bank"; row: number; date: string; chargeDate: string | null; amount: number; status: string; action: string; group: string; why: string; transactionId: string | null }

const A = CONFIG.annual;
const key = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N} ]/gu, " ").replace(/\s+/g, " ").trim();
const tokens = (text: string) => new Set(key(text).split(" ").filter((w) => w.length >= 3));
const shares = (a: string, b: string) => {
  const t = tokens(a);
  return [...tokens(b)].some((w) => t.has(w));
};
const printedPeriod = (st: Statement, pattern: string, order: "ymd" | "dmy") => {
  const m = st.title.map((r) => r.join(" ")).join(" ").match(new RegExp(pattern));
  if (!m) throw new Error("the statement does not print its period");
  return order === "ymd" ? { from: `${m[1]}-${m[2]}-${m[3]}`, to: `${m[4]}-${m[5]}-${m[6]}` } : { from: `${m[3]}-${m[2]}-${m[1]}`, to: `${m[6]}-${m[5]}-${m[4]}` };
};

/** One statement through the V1 import: draft, period, plan, the reviewed decisions, apply. */
async function importStatement(db: FinDb, ctx: Ctx, source: Source, st: Statement, period: { from: string; to: string }, decide: (lines: PlannedLine[]) => Promise<{ row: number; decision: Decision }[]>) {
  const batch = (await createDraft(db, ctx, { source, fileName: st.name, bytes: st.bytes }, today)) as unknown as string;
  const [b0] = await db.select().from(fin.importBatches).where(eq(fin.importBatches.id, batch));
  await updateDraft(db, ctx, batch, b0!.revision, { period });
  const plan = await previewImport(db, ctx, batch, today);
  const decisions = await decide(plan.lines);
  const applied = await applyImport(db, ctx, batch, { token: plan.token, expectedRevision: plan.batch.revision, decisions, rules: [] }, today);
  return { batch, lines: plan.lines.length, statuses: plan.lines.reduce<Record<string, number>>((m, l) => ((m[l.status] = (m[l.status] ?? 0) + 1), m), {}), counts: applied.impact.counts };
}

/** What importing a file again would do: every line must be known already (or still pending) — nothing new. */
export async function reimportPreview(db: FinDb, ctx: Ctx, source: Source, st: Statement, period: { from: string; to: string }) {
  const batch = (await createDraft(db, ctx, { source, fileName: st.name, bytes: st.bytes }, today)) as unknown as string;
  const [b0] = await db.select().from(fin.importBatches).where(eq(fin.importBatches.id, batch));
  await updateDraft(db, ctx, batch, b0!.revision, { period });
  const plan = await previewImport(db, ctx, batch, today);
  const out = { lines: plan.lines.length, already: 0, pendingAgain: 0, wouldCreateOrMatch: 0 };
  for (const l of plan.lines) {
    if (l.status === "already" || l.status === "duplicate") out.already++;
    else if (l.deferredBefore) out.pendingAgain++;
    else out.wouldCreateOrMatch++;
  }
  await deleteDraft(db, ctx, batch);
  return out;
}

export async function importAnnual(db: FinDb, ctx: Ctx, run: Run) {
  const { card, bank, catByKey } = run.core;
  const log: AnnualDecision[] = [];
  const note = (source: "card" | "bank", l: PlannedLine, action: string, group: string, why: string, transactionId: string | null = null) =>
    log.push({ source, row: l.line.row, date: l.line.date, chargeDate: l.line.chargeDate, amount: l.line.amount, status: l.status, action, group, why, transactionId });
  const merchantName = async (id: string | null) => (id ? ((await db.select({ name: fin.merchants.name }).from(fin.merchants).where(and(eq(fin.merchants.ownerId, ctx.ownerId), eq(fin.merchants.id, id))))[0]?.name ?? "") : "");

  // ── the files, and whose they are ──────────────────────────────────────────────────────────────────────────
  const cardSt = await readStatement("card", "annual");
  const bankSt = await readStatement("bank", "annual");
  const last4Col = cardSt.header.findIndex((h) => String(h).startsWith(CONFIG.statements.card.last4Header));
  const ownership = {
    cardLines: cardSt.lines.length,
    cardOfDeclaredCard: cardSt.lines.filter((l) => String((l.raw as unknown[])[last4Col] ?? "").trim() === CONFIG.card.last4).length,
    // the bank statement names its account: it must be the one the confirmed November statement names
    bankSameAccount: (() => {
      const of = (st: Statement) => st.title.map((r) => r.join(" ")).join(" ").match(new RegExp(A.bank.accountPattern))?.[1] ?? null;
      const a = of(bankSt);
      return a !== null && a === of(run.bankSt);
    })(),
  };
  if (ownership.cardOfDeclaredCard !== ownership.cardLines) throw new Error("a line of the annual card statement is not of the declared card");
  if (!ownership.bankSameAccount) throw new Error("the annual bank statement is not of the account of the confirmed statement");
  const cardPeriod = printedPeriod(cardSt, A.card.periodPattern, "ymd");
  const bankPeriod = printedPeriod(bankSt, CONFIG.statements.bank.periodPattern, "dmy");

  // ── 1. the card statement ──────────────────────────────────────────────────────────────────────────────────
  const issuerCategory = (text: string) => A.card.issuerCategoryMap.find(([pattern]) => text.includes(pattern))?.[1] ?? null;
  const cardResult = await importStatement(db, ctx, { kind: "card", cardId: card.id }, cardSt, cardPeriod, async (lines) => {
    const out: { row: number; decision: Decision }[] = [];
    const usedSettlements = new Set<string>();
    const usedTx = new Set<string>();
    for (const l of lines) {
      const push = (decision: Decision) => out.push({ row: l.line.row, decision });
      const later = (group: string, why: string) => {
        push({ action: "later" });
        note("card", l, "later", group, why);
      };
      if (l.status === "already") {
        note("card", l, "already", "already", "ligne déjà importée du relevé confirmé : rien n'est appliqué");
        continue;
      }
      if (l.status === "duplicate") {
        // the annual export holds every line of the earlier statement: the same identity on a boundary day is that same line
        push({ action: "skip" });
        note("card", l, "skip", "already", "même ligne qu'au relevé confirmé (jour de bord de sa période) : rien n'est appliqué");
        continue;
      }
      const held = A.card.laterCategories.find((c) => l.line.category.includes(c.pattern));
      if (l.kind === "installment") {
        const c = l.candidates.find((x) => x.settlementId && !usedSettlements.has(x.settlementId));
        if ((l.status === "match" || l.status === "ambiguous") && c && l.candidates.filter((x) => x.transactionId !== c.transactionId).length === 0) {
          usedSettlements.add(c.settlementId!);
          push({ action: "match", transactionId: c.transactionId, settlementId: c.settlementId });
          note("card", l, "match", "installment", `paiement ${l.line.installment!.k} sur ${l.line.installment!.n} d'un achat en plusieurs fois reconstruit : même carte, même jour d'achat, même mensualité`, c.transactionId);
        } else later("installment-unknown", "mensualité d'un achat en plusieurs fois inconnu : à créer par l'utilisateur avant rapprochement");
        continue;
      }
      if (held) {
        later(held.group, held.why);
        continue;
      }
      if (l.status === "match" && l.proposal.transactionId && !usedTx.has(l.proposal.transactionId)) {
        usedTx.add(l.proposal.transactionId);
        push({ action: "match", transactionId: l.proposal.transactionId, settlementId: l.proposal.settlementId ?? null });
        note("card", l, "match", "match-existing", "opération existante proposée par le moteur V1 : même carte, même montant, commerçant reconnu", l.proposal.transactionId);
        continue;
      }
      if (l.status === "ambiguous") {
        // an operation entered by hand: the same day, the same amount and a merchant whose name the statement shares — else nothing is decided
        const same: typeof l.candidates = [];
        for (const c of l.candidates.filter((x) => x.evidence.dateDays === 0 && !usedTx.has(x.transactionId))) {
          const v = await getTransaction(db, ctx, c.transactionId);
          if (shares(await merchantName(v.transaction.merchantId), l.line.description)) same.push(c);
        }
        if (same.length === 1) {
          usedTx.add(same[0]!.transactionId);
          push({ action: "match", transactionId: same[0]!.transactionId, settlementId: same[0]!.settlementId });
          note("card", l, "match", "match-existing", "opération saisie à la main : même carte, même jour, même montant, nom du commerçant concordant", same[0]!.transactionId);
        } else later("ambiguous", "plusieurs opérations possibles, ou aucune avec un commerçant concordant : non décidé");
        continue;
      }
      if (l.kind === "refund" && (l.status === "new" || l.status === "review")) {
        // the engine's proposal; else the one earlier purchase of the same merchant for exactly that amount (a cancelled transaction)
        const exact = l.originals.filter((o) => o.amount === Math.abs(l.line.amount));
        const original = l.status === "new" && (l.proposal.linkedToRow || l.proposal.linkedTo) ? { row: l.proposal.linkedToRow, transactionId: l.proposal.linkedTo } : exact.length === 1 ? exact[0]! : null;
        if (original) {
          push({ action: "create", kind: "refund", categoryId: null, merchantName: l.merchantId ? null : l.line.description.slice(0, 80), merchantId: l.merchantId, counterAccountId: null, linkedTo: original.transactionId ?? null, linkedToRow: original.row ?? null });
          note("card", l, "create refund", "refund", "crédit de la carte : remboursement de l'achat d'origine (même commerçant), jamais un revenu");
          continue;
        }
      }
      if (l.status === "new" && l.kind === "purchase") {
        const fromIssuer = issuerCategory(l.line.category);
        const categoryId = l.categoryId ?? catByKey.get(fromIssuer ?? "other")!;
        push({ action: "create", kind: "purchase", categoryId, merchantName: l.merchantId ? null : l.line.description.slice(0, 80), merchantId: l.merchantId, counterAccountId: null });
        note("card", l, "create purchase", l.categoryId ? "purchase-rule" : fromIssuer ? "purchase-issuer-category" : "purchase-other", l.categoryId ? "achat ; catégorie de la règle apprise" : fromIssuer ? "achat ; catégorie d'après celle de l'émetteur" : "achat ; catégorie de l'émetteur sans équivalent : « Autre »");
        continue;
      }
      later(l.kind === "refund" ? "refund-without-original" : "review", l.kind === "refund" ? "crédit de la carte sans achat d'origine identifiable" : "ligne à revoir par l'utilisateur");
    }
    return out;
  });

  // ── 2. loan lines the bank itself names principal or interest: repayments, entered like the user would ──────────
  const rules = A.bank.rules.map((r) => ({ ...r, test: new RegExp(r.pattern) }));
  // first match wins; a rule may be limited to one movement (its date and amount) whose nature the user confirmed
  const ruleOf = (l: { description: string; date: string; amount: number }) => rules.find((r) => r.test.test(l.description.trim()) && (r.date === undefined || r.date === l.date) && (r.amount === undefined || r.amount === l.amount)) ?? null;
  const irregularMonths = new Set(bankSt.lines.filter((l) => new RegExp(A.bank.loanIrregularPattern).test(l.description)).map((l) => l.date.slice(0, 7)));
  const known = new Set(run.bankSt.lines.map((l) => `${l.date}|${l.amount}|${l.reference}|${l.description}`));
  const loanRepayments: { row: number; date: string; loan: string; part: string; amount: number; transactionId: string }[] = [];
  for (const l of bankSt.lines) {
    const rule = ruleOf(l);
    const m = rule?.decision.match(/^loan:([^:]+):(principal|interest)$/);
    if (!m || l.amount >= 0 || irregularMonths.has(l.date.slice(0, 7)) || known.has(`${l.date}|${l.amount}|${l.reference}|${l.description}`)) continue;
    const commitmentId = run.core.loans.get(m[1]!);
    if (!commitmentId) throw new Error("a loan rule names a loan that is not declared");
    const abs = toShekelsString(-l.amount);
    const e = await createEntry(
      db, ctx,
      { draft: { ...emptyDraft("loan_pay", l.date, "cash"), accountId: bank.id, commitmentId, components: m[2] === "principal" ? { principal: abs, interest: "0", fees: "0" } : { principal: "0", interest: abs, fees: "0" }, note: m[2] === "principal" ? "Capital (ligne du relevé bancaire)" : "Intérêts (ligne du relevé bancaire)" }, merchantName: null },
      today,
    );
    loanRepayments.push({ row: l.row, date: l.date, loan: m[1]!, part: m[2]!, amount: -l.amount, transactionId: e.transaction.transaction.id });
  }

  // ── 3. the bank statement ──────────────────────────────────────────────────────────────────────────────────
  const bankResult = await importStatement(db, ctx, { kind: "bank", accountId: bank.id }, bankSt, bankPeriod, async (lines) => {
    const out: { row: number; decision: Decision }[] = [];
    const usedBills = new Set<string>();
    const usedTx = new Set<string>();
    const suffix = (text: string, prefix: string) => text.slice(text.indexOf(prefix) + prefix.length).trim();
    for (const l of lines) {
      const push = (decision: Decision) => out.push({ row: l.line.row, decision });
      const later = (group: string, why: string) => {
        push({ action: "later" });
        note("bank", l, "later", group, why);
      };
      if (l.status === "already" || l.status === "duplicate") {
        if (l.status === "duplicate") push({ action: "skip" });
        note("bank", l, l.status === "duplicate" ? "skip" : "already", "already", "ligne déjà importée du relevé confirmé : rien n'est appliqué");
        continue;
      }
      const rule = ruleOf(l.line);
      const abs = Math.abs(l.line.amount);
      if (rule?.decision === "bill") {
        // the bill of that very day: the one the card statement announced (equal, or with a difference that stays visible)
        const sameDay = l.candidates.filter((c) => c.evidence.dateDays === 0 && c.settlementId && !usedBills.has(c.transactionId));
        // only the bill of that very day (every debit of this issuer is posted on its statement's charge date)
        const c = sameDay.length === 1 ? sameDay[0]! : undefined;
        if (c) {
          usedBills.add(c.transactionId);
          push({ action: "bill", transactionId: c.transactionId, settlementId: c.settlementId! });
          note("bank", l, "bill", c.difference ? "issuer-debit-with-residual" : "issuer-debit", c.difference ? `${rule.why} : le relevé de carte explique une partie de ce débit ; le reste (${toShekelsString(-c.difference)} ₪) reste un reliquat visible` : `${rule.why} : égal aux lignes du relevé de carte de ce jour de débit`, c.transactionId);
        } else if (sameDay.length === 0 && l.line.amount < 0) {
          // no bill for that day: what the card statement charges that day is not recorded as an operation (a cash withdrawal,
          // pending) — the debit is a confirmed movement without expense, its whole amount an explicit residual
          push({ action: "bill-new", cardId: card.id, attach: [] });
          note("bank", l, "bill-new", "issuer-debit-unexplained", `${rule.why} : aucune opération enregistrée pour ce jour de débit ; mouvement confirmé, sans dépense, reliquat entier`);
        } else later("issuer-debit-ambiguous", "prélèvement de l'émetteur : plusieurs prélèvements possibles, non décidé");
        continue;
      }
      if (rule?.decision.startsWith("income:") && l.line.amount > 0) {
        push({ action: "create", kind: "income", categoryId: catByKey.get(rule.decision.split(":")[1]!)!, merchantName: null, merchantId: null, counterAccountId: null });
        note("bank", l, "create income", rule.group, rule.why);
        continue;
      }
      const spend = rule?.decision.match(/^(expense|fee):(.+)$/);
      if (spend && l.line.amount < 0) {
        if (l.status === "match" && l.proposal.transactionId && !usedTx.has(l.proposal.transactionId)) {
          usedTx.add(l.proposal.transactionId);
          push({ action: "match", transactionId: l.proposal.transactionId, settlementId: l.proposal.settlementId ?? null });
          note("bank", l, "match", "match-existing", "opération existante proposée par le moteur V1", l.proposal.transactionId);
        } else if (l.status === "new") {
          const expense = spend[1] === "expense";
          push({ action: "create", kind: expense ? "expense" : "fee", categoryId: l.categoryId ?? catByKey.get(spend[2]!)!, merchantName: expense && !l.merchantId ? l.line.description.slice(0, 80) : null, merchantId: expense ? l.merchantId : null, counterAccountId: null });
          note("bank", l, expense ? "create expense" : "create fee", rule!.group, `${rule!.why}${l.categoryId ? " ; catégorie de la règle apprise" : ""}`);
        } else later("review", "débit à revoir : une opération proche existe, non décidé");
        continue;
      }
      if (rule?.decision.startsWith("loan:")) {
        const made = loanRepayments.find((r) => r.row === l.line.row);
        const c = made ? l.candidates.find((x) => x.transactionId === made.transactionId) : undefined;
        if (made && c) {
          push({ action: "match", transactionId: c.transactionId, settlementId: c.settlementId });
          note("bank", l, "match", rule.group, `${rule.why} : remboursement du prêt ${made.loan} (${made.part === "principal" ? "capital seul" : "intérêts seuls"})`, c.transactionId);
        } else later("loan-irregular-month", "ligne de prêt d'un mois irrégulier : aucune écriture, laissée en attente");
        continue;
      }
      if (rule?.decision === "rebate" && l.line.amount > 0) {
        // the interest line of the same statement that carries the same date and rate
        const tail = suffix(l.line.description, A.bank.rebatePair.rebate);
        const originals = lines.filter((x) => x.line.amount < 0 && x.line.description.includes(A.bank.rebatePair.interest) && x.line.description.trim().endsWith(tail) && x.line.date === l.line.date && -x.line.amount >= abs && x.status === "new");
        if (tail && originals.length === 1) {
          push({ action: "create", kind: "refund", categoryId: null, merchantName: null, merchantId: null, counterAccountId: null, linkedTo: null, linkedToRow: originals[0]!.line.row });
          note("bank", l, "create refund", rule.group, rule.why);
        } else later("interest-rebate-unpaired", "remise d'intérêts sans ligne d'intérêts correspondante : laissée en attente");
        continue;
      }
      if (rule?.decision === "later") {
        later(rule.group, rule.why);
        continue;
      }
      later(l.line.amount > 0 ? "credit-undetermined" : "debit-undetermined", l.line.amount > 0 ? "crédit dont le relevé n'établit pas la nature (jamais déduite du seul sens)" : "débit dont le relevé n'établit pas la nature");
    }
    return out;
  });

  // ── 4. balances the statement prints: the end of the last day with movements of each month ─────────────────────
  const balanceCol = bankSt.header.findIndex((h) => String(h).trim() === CONFIG.statements.bank.balanceHeader);
  const days = new Map<string, { sum: number; printed: number[] }>();
  for (const l of bankSt.lines) {
    const b = parseAmountText(String((l.raw as unknown[])[balanceCol] ?? ""));
    const d = days.get(l.date) ?? { sum: 0, printed: [] };
    d.sum += l.amount;
    if (b !== null) d.printed.push(b);
    days.set(l.date, d);
  }
  const ordered = [...days.entries()].sort(([a], [b]) => a.localeCompare(b));
  // within a day the file's order is not the bank's: the end-of-day balance is the printed balance that continues the chain
  const chainFrom = (first: number) => {
    const chain = [{ date: ordered[0]![0], amount: first }];
    for (const [date, d] of ordered.slice(1)) {
      const end = chain.at(-1)!.amount + d.sum;
      if (!d.printed.includes(end)) break;
      chain.push({ date, amount: end });
    }
    return chain;
  };
  const chains = [...new Set(ordered[0]?.[1].printed ?? [])].map(chainFrom).sort((a, b) => b.length - a.length);
  const chain = chains[0] ?? [];
  const chainComplete = chain.length === ordered.length && (chains[1]?.length ?? 0) < ordered.length;
  const declared = new Set((await db.select({ date: fin.balanceSnapshots.date }).from(fin.balanceSnapshots).where(and(eq(fin.balanceSnapshots.ownerId, ctx.ownerId), eq(fin.balanceSnapshots.accountId, bank.id)))).map((r) => r.date));
  const monthEnds = chainComplete ? chain.filter((b, i) => chain[i + 1]?.date.slice(0, 7) !== b.date.slice(0, 7)) : [];
  // a day both statements print must carry the same balance
  const disagreements = chain.filter((b) => run.balances.some((x) => x.date === b.date && x.amount !== b.amount)).length;
  const balances: { date: string; amount: number }[] = [];
  for (const b of monthEnds) {
    if (declared.has(b.date)) continue;
    await declareBalance(db, ctx, { accountId: bank.id, date: b.date, amount: b.amount, note: "Relevé bancaire annuel : solde en fin de journée" }, today);
    balances.push(b);
  }

  // ── 5. importing every file again changes nothing ──────────────────────────────────────────────────────────
  const counts = async () => (await db.execute(sql`select (select count(*) from fin.transactions where owner_id = ${ctx.ownerId})::int as t, (select count(*) from fin.transaction_settlements where owner_id = ${ctx.ownerId})::int as s`)) as unknown as { rows: { t: number; s: number }[] };
  const before = (await counts()).rows[0]!;
  const reimport = {
    confirmedCard: await reimportPreview(db, ctx, { kind: "card", cardId: card.id }, run.cardSt, run.cardPeriod),
    confirmedBank: await reimportPreview(db, ctx, { kind: "bank", accountId: bank.id }, run.bankSt, run.bankPeriod),
    annualCard: await reimportPreview(db, ctx, { kind: "card", cardId: card.id }, cardSt, cardPeriod),
    annualBank: await reimportPreview(db, ctx, { kind: "bank", accountId: bank.id }, bankSt, bankPeriod),
    unchanged: false,
  };
  const after = (await counts()).rows[0]!;
  reimport.unchanged = before.t === after.t && before.s === after.s;

  return { cardSt, bankSt, cardPeriod, bankPeriod, ownership, card: cardResult, bank: bankResult, log, loanRepayments, irregularMonths: [...irregularMonths], balances, balanceChain: { days: ordered.length, proven: chain.length, complete: chainComplete, disagreements, last: chain.at(-1) ?? null }, reimport };
}
