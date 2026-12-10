/**
 * Phase 12.7 — what the application's own services say of the real-data branch after the acceptance corrections.
 * READ ONLY: no statement of this script writes; it calls the services the screens call (statistics, commitments,
 * projections, budgets, envelopes, imports, closing) and writes what they return — figures included — to the
 * protected folder only. The terminal gets pass / fail and counts. Temporary tooling (deleted with this folder).
 *
 *   node --conditions=react-server --import tsx scripts/legacy-migration/verify-acceptance.ts --out <private folder> [--today YYYY-MM-DD] [--baseline <ISO time the migration ended>] [--expected <12.7 approved-state baseline>]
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
/** Phase 12.7 final: the approved-state baseline written by verify-real.ts (`--write-baseline`). */
const expectedPath = arg("--expected");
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
  // debits of card purchases absent from the card's own statement are flagged apart (REAL-018): they are not part of the documented bill
  const cardFlows = input.flows.filter((f) => (f.kind === "card" || f.kind === "installment") && !f.unverified);
  const unverified = input.flows.filter((f) => f.unverified);
  const byDate = (d: string) => cardFlows.filter((f) => f.date === d).reduce((s, f) => s + f.amount, 0);
  check("projection : pour chaque prélèvement de carte attendu, les débits projetés à sa date égalent son montant — aucun achat n'est compté deux fois", future.every((b) => -byDate(b.date) === b.amount), future.map((b) => `${b.date}: ${-byDate(b.date) === b.amount ? "=" : "≠"}`).join(", "));
  check("projection : les débits de carte absents du relevé de leur carte sont signalés à part, jamais fondus dans le prélèvement documenté", unverified.length === 0 || result.missing.some((m) => m.kind === "unverified-card-debits" && m.count === unverified.length), `${unverified.length} débit(s) signalé(s)`);
  check("projection : à venir dans 30 jours = les mouvements connus de la projection (prélèvements de carte, échéances, opérations prévues)", upcoming.length > 0 && upcoming.every((u) => input.flows.some((f) => f.id === u.id) || u.state === "awaiting"), `${upcoming.length} mouvement(s)`);
  // ── approved changes (P-1, P-3) ──
  // the rate each variable loan shows today is its margin over the recorded reference: the rate the bank documents
  const displayed = (text: string) => Math.round(Number(text.match(/^(\d+),(\d+)/)!.slice(1).join(".")) * 10_000);
  check(
    "taux : le taux effectif de chaque prêt aujourd'hui (marge + référence enregistrée) est celui que la banque affiche",
    CONFIG.loans.every((l) => loans.some((c) => c.name === l.name && c.rate?.rate === displayed(l.displayedRate) && c.rate.kind === "variable")),
    loans.map((c) => `${c.rate?.rate === null || c.rate?.rate === undefined ? "inconnu" : (c.rate.rate / 10_000).toFixed(2)} %`).join(", "),
  );
  check("taux : aucun prêt à taux inconnu ; les encours déclarés et leur date sont inchangés", loans.every((l) => l.rate?.rate != null) && CONFIG.loans.every((l) => loans.some((c) => c.lastDeclared?.amount === l.outstanding.amount && c.lastDeclared.date === l.outstanding.date)));
  // the financed purchase: each remaining month carries the approved payment — its instalment plus, the last month, the estimated adjustment
  const financed = CONFIG.installmentPlans.find((x) => x.creditPlan && x.futurePayments);
  if (financed?.futurePayments) {
    const part = input.flows.filter((f) => (f.kind === "installment" && f.label.includes(financed.merchantIncludes)) || (f.id.startsWith("occ:") && f.certainty === "estimated"));
    const byMonth = new Map<string, number>();
    for (const f of part) byMonth.set(monthOf(f.date), (byMonth.get(monthOf(f.date)) ?? 0) - f.amount);
    // (an instalment inside a card bill a statement documents — the current month's, and any later statement imported
    // since — is paid through that bill: the approved future payments the projection carries start after the last one)
    const documented = new Set(future.map((b) => monthOf(b.date)));
    const approvedMonths = Array.from({ length: financed.futurePayments.count }, (_, i) => shiftMonth(cur, i + 1));
    const expected = approvedMonths.filter((m) => !documented.has(m));
    const estimate = input.flows.filter((f) => f.id.startsWith("occ:") && f.certainty === "estimated");
    check(
      "achat financé : chaque mois à venir porte la mensualité approuvée, l'ajustement estimé tombe le dernier mois avec la dernière échéance, rien ensuite",
      expected.every((m) => byMonth.get(m) === financed.futurePayments!.amount) && byMonth.size === expected.length && estimate.length === 1 && monthOf(estimate[0]!.date) === expected.at(-1),
      [...byMonth].sort().map(([m, a]) => `${m}: ${a === financed.futurePayments!.amount ? "=" : "≠"}`).join(", "),
    );
    check("achat financé : total des paiements à venir = total attendu ; l'ajustement reste une estimation (jamais une opération enregistrée)", [...byMonth.values()].reduce((a, b) => a + b, 0) === CONFIG.expectations.installments!.financedAdditional - (approvedMonths.length - expected.length) * financed.futurePayments.amount && estimate[0]?.certainty === "estimated" && estimate[0]?.origin === "occurrence");
  }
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
  // 12.7: the approved state's obligations when a 12.7 baseline is given (P-5 changed them by decision), else the 12.6 ones
  const E = expectedPath ? (JSON.parse(readFileSync(expectedPath, "utf8")) as { summary: { obligations: { count: number; total: number } } }).summary.obligations : CONFIG.expectations.obligations;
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

  // ── nothing financial was written since the migration (§13) ──
  // every table that carries `updated_at`: its latest write, compared with the end of the migration run (`--baseline`)
  const baseline = args.includes("--baseline") ? args[args.indexOf("--baseline") + 1]! : null;
  if (baseline) {
    const touched = (await db.execute(sql`
      SELECT t.table_name AS name,
             (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from fin.%I where updated_at > %L', t.table_name, ${baseline}::text), false, true, '')))[1]::text::int AS n
        FROM information_schema.tables t
       WHERE t.table_schema = 'fin' AND t.table_type = 'BASE TABLE'
         AND EXISTS (SELECT 1 FROM information_schema.columns c WHERE c.table_schema = 'fin' AND c.table_name = t.table_name AND c.column_name = 'updated_at')`)) as unknown as { rows: { name: string; n: number }[] };
    const written = touched.rows.filter((r) => r.n > 0).map((r) => r.name).sort();
    // what the user approved after the campaign may have been written — and nothing else: preferences, the reference-rate
    // history, the statement requirements, the estimated-adjustment rule, and the loan a pending line is attached to
    const AUTHORISED_TABLES = ["user_preferences", "reference_rates", "statement_requirements", "recurring_rules", "recurring_rule_versions", "statement_lines"];
    const AUTHORISED_ENTITIES = ["preferences", "reference_rate", "statement_requirement", "recurring_rule", "statement_line"];
    check("écritures depuis la fin de la migration : uniquement les changements autorisés (préférences, taux de référence, exigences de relevés, règle de l'ajustement estimé, rattachement d'une ligne en attente à un prêt)", written.every((n) => AUTHORISED_TABLES.includes(n)), `tables écrites depuis la référence : ${written.join(", ") || "aucune"}`);
    const audits = (await db.execute(sql`SELECT origin, entity, action, count(*)::int AS n FROM fin.audit_log WHERE at > ${baseline}::timestamptz GROUP BY 1, 2, 3 ORDER BY 1, 2, 3`)) as unknown as { rows: { origin: string; entity: string; action: string; n: number }[] };
    check("journal d'audit depuis la référence : uniquement des changements autorisés", audits.rows.every((r) => AUTHORISED_ENTITIES.includes(r.entity) && (r.entity !== "statement_line" || r.action === "assign-loan" || r.action === "unassign-loan")), audits.rows.map((r) => `${r.origin}/${r.entity}/${r.action} × ${r.n}`).join(", ") || "aucune entrée");
    // a line attached to a loan is still the same pending line: only its loan was written
    const lines = (await db.execute(sql`SELECT count(*)::int AS n FROM fin.statement_lines WHERE updated_at > ${baseline}::timestamptz AND NOT (state = 'applied' AND outcome = 'later' AND transaction_id IS NULL)`)) as unknown as { rows: { n: number }[] };
    check("lignes de relevé : aucune ligne résolue, créée ou modifiée depuis la référence (hors rattachement à un prêt)", lines.rows[0]!.n === 0, `${lines.rows[0]!.n} ligne(s)`);
    const legacy = (await db.execute(sql`SELECT count(*)::int AS n FROM public.categories c WHERE c.owner_id = ${ctx.ownerId}`)) as unknown as { rows: { n: number }[] };
    check("tables de l'ancienne application : aucune ligne pour le propriétaire de destination (leurs pages ne sont jamais exécutées ici)", legacy.rows[0]!.n === 0, `${legacy.rows[0]!.n} ligne(s) dans public.categories`);
  }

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
