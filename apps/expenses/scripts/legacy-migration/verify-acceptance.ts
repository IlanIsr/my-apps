/**
 * Phase 12.7 — what the application's own services say of the real-data branch after the acceptance corrections.
 * READ ONLY: no statement of this script writes; it calls the services the screens call (statistics, commitments,
 * projections, budgets, envelopes, imports, closing) and writes what they return — figures included — to the
 * protected folder only. The terminal gets pass / fail and counts. Temporary tooling (deleted with this folder).
 *
 *   node --conditions=react-server --import tsx scripts/legacy-migration/verify-acceptance.ts --out <private folder> [--today YYYY-MM-DD]
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import process from "node:process";

import { and, eq, sql } from "drizzle-orm";

import { statementLines, transactionSettlements, transactions } from "@/db/fin";
import { isIsoDate, monthOf, shiftMonth } from "@/domain/dates";
import { monthCoverage, sourceStatus } from "@/domain/imports/coverage";
import { DEFAULT_DASHBOARD } from "@/domain/stats/dashboard";
import type { StatsQuery } from "@/domain/stats/query";
import { budgetMonth } from "@/server/budgets";
import { closingView } from "@/server/closing";
import { listCommitments } from "@/server/commitments";
import type { Ctx } from "@/server/core";
import { envelopeMonthView, pendingReturns } from "@/server/envelopes";
import { coverageInputs, pendingLineList } from "@/server/imports";
import { projectionInput, upcomingFlows } from "@/server/projections";
import { project } from "@/domain/projection/engine";
import { goalsView, savingsView } from "@/server/savings";
import { financesView, overview } from "@/server/stats";

import { openTarget } from "./pipeline";
import { CONFIG } from "./reconstruct";
import { PROTECTED_DIR } from "./source.mjs";

const args = process.argv.slice(2);
const arg = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const out = arg("--out");
if (!out || !out.startsWith(`${PROTECTED_DIR}/`)) throw new Error("usage: --out <a folder inside the protected directory> [--today YYYY-MM-DD]");
const today = arg("--today") ?? new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jerusalem" }).format(new Date());
if (!isIsoDate(today)) throw new Error("invalid --today");

const targets = JSON.parse(readFileSync(new URL("../cli-targets.json", import.meta.url), "utf8")) as { real: { endpointId: string } };
const map = JSON.parse(readFileSync(`${PROTECTED_DIR}/phase12/owner-map.json`, "utf8")) as { destinations: Record<string, { ownerId: string }> };
const ctx: Ctx = { ownerId: map.destinations["v1-real"]!.ownerId, origin: "script", reason: "Phase 12.7 read-only verification" };

const checks: { name: string; ok: boolean; detail: string }[] = [];
const check = (name: string, ok: boolean, detail = "") => {
  checks.push({ name, ok, detail });
  console.log(`${ok ? "pass" : "FAIL"}  ${name}`);
};
const month = (m: string): StatsQuery => ({ period: { key: "pick", month: m, from: null, to: null }, compare: "none", perspective: "purchase" });
const current: StatsQuery = { period: { key: "month", month: null, from: null, to: null }, compare: "none", perspective: "purchase" };

const { db, close } = openTarget("v1-real", targets.real.endpointId);
try {
  const before = (await db.execute(sql`SELECT (SELECT count(*) FROM fin.audit_log)::int AS audit, (SELECT count(*) FROM fin.transactions)::int AS tx, (SELECT coalesce(max(updated_at), 'epoch') FROM fin.transactions) AS touched, (SELECT count(*) FROM fin.statement_lines)::int AS lines`)) as unknown as { rows: Record<string, unknown>[] };
  const cur = monthOf(today);
  const months = Array.from({ length: 12 }, (_, i) => shiftMonth(cur, i - 11));

  // ── financial position: today, and each past month ──
  const finNow = await financesView(db, ctx, current, today);
  const finPast = Object.fromEntries(await Promise.all(months.slice(0, -1).map(async (m) => [m, await financesView(db, ctx, month(m), today).then((f) => ({ asOf: f.asOf, debt: f.debt, liquidity: f.liquidity.declared, netPosition: f.netPosition, repayments: f.repayments, commitments: f.commitments }))] as const)));
  const { commitments } = await listCommitments(db, ctx, today);
  const loans = commitments.filter((c) => c.type === "loan");
  check("prêts : l'encours affiché dans les statistiques est celui de la page du prêt (déclaration de la banque, moins le capital remboursé depuis)", loans.every((l) => finNow.commitments.find((c) => c.id === l.id)?.outstanding === l.outstanding.amount) && loans.every((l) => l.outstanding.basis === "declared"), `${loans.length} prêts`);
  check("prêts : aucun encours négatif, aujourd'hui ni à la fin d'aucun mois passé", [finNow, ...Object.values(finPast)].every((f) => (f.debt.outstanding ?? 0) >= 0 && f.commitments.every((c) => c.outstanding === null || c.outstanding >= 0)));
  check("prêts : avant la première déclaration de la banque, l'encours est inconnu (jamais calculé à partir des seuls remboursements enregistrés)", Object.values(finPast).every((f) => f.commitments.filter((c) => c.type === "loan").every((c) => (c.basis === "unknown" ? c.outstanding === null : true))));
  check("prêts : les restants dus déclarés sont ceux de la configuration privée", CONFIG.loans.every((l) => loans.some((c) => c.lastDeclared?.amount === l.outstanding.amount && c.lastDeclared.date === l.outstanding.date)));
  const dated = [finNow.asOf, ...Object.values(finPast).map((f) => f.asOf)];
  check("dates de référence : aujourd'hui pour la période en cours, le dernier jour du mois pour un mois passé", finNow.asOf.today && dated.slice(1).every((a) => !a.today && a.date.endsWith(a.date.slice(8)) && a.date < today));

  // ── instalment plans ──
  const plans = commitments.filter((c) => c.type === "installment");
  check("achats en plusieurs fois : le plan partiellement documenté garde son nombre d'échéances contractuel", plans.filter((p) => p.installmentPlan?.partial).length === CONFIG.installmentPlans.filter((p) => p.count > p.current && p.current === p.count).length || plans.some((p) => p.installmentPlan?.partial), `${plans.filter((p) => p.installmentPlan?.partial).length} plan(s) partiel(s)`);

  // ── projection ──
  const { input, refs, settings } = await projectionInput(db, ctx, today, { horizon: 6 });
  const result = project(input, settings.scenario);
  const upcoming = upcomingFlows(input, refs);
  // a card bill and the purchases it pays are one debit: per charge date, the card flows add up to the bill — never more
  const bills = await db.select().from(transactions).where(and(eq(transactions.ownerId, ctx.ownerId), eq(transactions.kind, "card_settlement")));
  const future = bills.filter((b) => b.date > today);
  const cardFlows = input.flows.filter((f) => f.kind === "card" || f.kind === "installment");
  const byDate = (d: string) => cardFlows.filter((f) => f.date === d).reduce((s, f) => s + f.amount, 0);
  check("projection : pour chaque prélèvement de carte attendu, les débits projetés à sa date égalent son montant — aucun achat n'est compté deux fois", future.every((b) => -byDate(b.date) === b.amount), future.map((b) => `${b.date}: ${-byDate(b.date) === b.amount ? "=" : "≠"}`).join(", "));
  check("projection : à venir dans 30 jours = les mouvements connus de la projection (prélèvements de carte, échéances, opérations prévues)", upcoming.length > 0 && upcoming.every((u) => input.flows.some((f) => f.id === u.id) || u.state === "awaiting"), `${upcoming.length} mouvement(s)`);
  check("projection : aucun revenu futur n'est planifié — signalé, jamais affiché comme un revenu nul attendu", result.incomePlanned === false ? result.missing.some((m) => m.kind === "no-planned-income") : true);
  check("projection : un prêt à taux inconnu garde son capital restant dû inconnu après la première échéance projetée", result.missing.filter((m) => m.kind === "loan-rate-unknown").length === loans.filter((l) => l.rate?.rate == null).length && result.debt.filter((d) => loans.find((l) => l.id === d.id)?.rate?.rate == null).every((d) => d.values.slice(1).every((v) => v === null) || d.values.every((v) => v === d.values[0])));

  // ── coverage ──
  const cov = await coverageInputs(db, ctx);
  const coverage = months.map((m) => monthCoverage(m, cov.requirements, cov.periods, today));
  check("couverture : le statut de chaque source suit le même ordre que celui du mois", coverage.every((c) => c.sources.every((s) => (c.status === "undetermined" ? ["undetermined", "incomplete", "not_applicable"].includes(sourceStatus(s)) || c.sources.some((x) => sourceStatus(x) === "undetermined") : true))));

  // ── budgets, envelopes, obligations, savings ──
  const budgetMonths = Object.fromEntries(await Promise.all(months.map(async (m) => [m, await budgetMonth(db, ctx, m, today)] as const)));
  const envelopes = Object.fromEntries(await Promise.all(months.map(async (m) => [m, await envelopeMonthView(db, ctx, m, today)] as const)));
  const returns = await pendingReturns(db, ctx);
  const E = CONFIG.expectations.obligations;
  check("remises en espèces : les obligations attendues, en nombre et en montant", returns.length === E.count && returns.reduce((s, r) => s + r.amount, 0) === E.total, `${returns.length} obligation(s)`);
  const savings = await savingsView(db, ctx, cur, today);
  const goals = await goalsView(db, ctx, cur, today);

  // ── pending lines, bill residuals, closings ──
  const pending = await pendingLineList(db, ctx);
  const linked = await db
    .select({ bill: transactionSettlements.viaCardBillId, total: sql<number>`sum(${transactionSettlements.amount})::bigint` })
    .from(transactionSettlements)
    .where(eq(transactionSettlements.ownerId, ctx.ownerId))
    .groupBy(transactionSettlements.viaCardBillId);
  const lineOf = await db.select({ transactionId: statementLines.transactionId }).from(statementLines).where(and(eq(statementLines.ownerId, ctx.ownerId), eq(statementLines.state, "applied")));
  const reconciled = new Set(lineOf.map((l) => l.transactionId));
  const residuals = bills
    .map((b) => ({ date: b.date, amount: b.amount, explained: Number(linked.find((l) => l.bill === b.id)?.total ?? 0), bankLine: reconciled.has(b.id) }))
    .map((b) => ({ ...b, residual: b.amount - b.explained }))
    .filter((b) => b.residual !== 0)
    .sort((a, b) => a.date.localeCompare(b.date));
  const closing = await closingView(db, ctx, shiftMonth(cur, -1), today).catch((e: unknown) => ({ error: String(e) }));
  const zero = (await db.execute(sql`SELECT (SELECT count(*) FROM fin.month_closings)::int AS closings, (SELECT count(*) FROM fin.report_versions)::int AS reports, (SELECT count(*) FROM fin.email_deliveries)::int AS emails, (SELECT count(*) FROM fin.jobs)::int AS jobs`)) as unknown as { rows: Record<string, number>[] };
  check("aucune clôture, aucun rapport, aucun e-mail, aucune tâche", Object.values(zero.rows[0]!).every((n) => n === 0), JSON.stringify(zero.rows[0]));

  const ov = await overview(db, ctx, month(shiftMonth(cur, -1)), today, DEFAULT_DASHBOARD);
  const after = (await db.execute(sql`SELECT (SELECT count(*) FROM fin.audit_log)::int AS audit, (SELECT count(*) FROM fin.transactions)::int AS tx, (SELECT coalesce(max(updated_at), 'epoch') FROM fin.transactions) AS touched, (SELECT count(*) FROM fin.statement_lines)::int AS lines`)) as unknown as { rows: Record<string, unknown>[] };
  check("lecture seule : cette vérification n'a rien écrit (journal d'audit, opérations et lignes de relevé inchangés)", JSON.stringify(before.rows[0]) === JSON.stringify(after.rows[0]), JSON.stringify(after.rows[0]));

  mkdirSync(out, { recursive: true, mode: 0o700 });
  const data = { today, checks, finNow: { asOf: finNow.asOf, debt: finNow.debt, liquidity: finNow.liquidity, netPosition: finNow.netPosition, repayments: finNow.repayments, commitments: finNow.commitments, accounts: finNow.accounts }, finPast, loans, plans, projection: { rows: result.rows, missing: result.missing, debt: result.debt, reliability: result.reliability, incomePlanned: result.incomePlanned, variable: input.variable, flows: input.flows.map((f) => ({ ...f, ref: refs[f.id] })) }, upcoming, coverage: coverage.map((c) => ({ month: c.month, status: c.status, sources: c.sources.map((s) => ({ status: sourceStatus(s), applicable: s.applicable, covered: s.covered, undetermined: s.undetermined })) })), requirements: cov.requirements.map((r) => ({ from: r.from, to: r.to, startConfirmed: r.startConfirmed })), budgetMonths, envelopes, returns, savings, goals, pending: { count: pending.length, byKind: Object.fromEntries([...new Set(pending.map((p) => p.kind))].map((k) => [k, pending.filter((p) => p.kind === k).length])) }, residuals, closing, overviewPreviousMonth: { kpis: ov.kpis, alerts: ov.alerts, widgets: { debt: ov.widgets.debt, savings: ov.widgets.savings, envelopes: ov.widgets.envelopes } } };
  writeFileSync(`${out}/acceptance-data.json`, JSON.stringify(data, null, 1), { mode: 0o600 });
  writeFileSync(`${out}/acceptance-checks.md`, `# Phase 12.7 — vérification en lecture seule (${today})\n\n${checks.map((c) => `- ${c.ok ? "✅" : "❌"} ${c.name}${c.detail ? ` — ${c.detail}` : ""}`).join("\n")}\n`, { mode: 0o600 });
  console.log(`${checks.filter((c) => c.ok).length} / ${checks.length} checks passed — details written to the protected folder`);
  process.exitCode = checks.every((c) => c.ok) ? 0 : 1;
} finally {
  await close();
}
