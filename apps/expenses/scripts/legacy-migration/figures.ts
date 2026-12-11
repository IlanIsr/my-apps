/**
 * Phase 12.7 — the figures of the before/after reconciliation, read through the application's services on the
 * real-data branch, inside a READ ONLY transaction (nothing can be written). Temporary tooling (deleted with this
 * folder). The figures go to a private file only; the terminal says where.
 *
 *   node --conditions=react-server --import tsx scripts/legacy-migration/figures.ts --out <private json> [--today YYYY-MM-DD]
 */
import { readFileSync, writeFileSync } from "node:fs";
import process from "node:process";

import { sql } from "drizzle-orm";

import { totals } from "@/domain/accounting";
import type { StatsQuery } from "@/domain/stats/query";
import { closingView } from "@/server/closing";
import { listCommitments } from "@/server/commitments";
import type { Ctx, FinDb } from "@/server/core";
import { envelopeMonthView, pendingReturns } from "@/server/envelopes";
import { monthStatementCoverage } from "@/server/month-facts";
import { pendingLineList } from "@/server/imports";
import { budgetMonth } from "@/server/budgets";
import { qualityItems } from "@/server/quality";
import { postingsForRange } from "@/server/transactions";
import { statsFrame } from "@/server/stats";

import { openTarget } from "./pipeline";
import { PROTECTED_DIR } from "./source.mjs";

const args = process.argv.slice(2);
const arg = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const out = arg("--out");
if (!out?.startsWith(`${PROTECTED_DIR}/`)) throw new Error("usage: --out <private json> — inside the protected directory");
const today = arg("--today") ?? new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jerusalem" }).format(new Date());
const targets = JSON.parse(readFileSync(new URL("../cli-targets.json", import.meta.url), "utf8")) as { real: { endpointId: string } };
const map = JSON.parse(readFileSync(`${PROTECTED_DIR}/phase12/owner-map.json`, "utf8")) as { destinations: Record<string, { ownerId: string }> };
const ctx: Ctx = { ownerId: map.destinations["v1-real"]!.ownerId, origin: "script", reason: "Phase 12.7 read-only figures" };
const months = ["2026-10", "2026-11", "2026-12"];
const q = (m: string): StatsQuery => ({ period: { key: "pick", month: m, from: null, to: null }, compare: "none", perspective: "purchase" });

const { db, close } = openTarget("v1-real", targets.real.endpointId);
const figures: Record<string, unknown> = { today };
try {
  await db.transaction(async (tx) => {
    await tx.execute(sql`SET TRANSACTION READ ONLY`);
    const r = tx as unknown as FinDb;
    const rows = async <T,>(q: ReturnType<typeof sql>) => ((await r.execute(q)) as unknown as { rows: T[] }).rows;
    for (const m of months) {
      const from = `${m}-01`;
      const to = new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5)), 0)).toISOString().slice(0, 10);
      const postings = (await postingsForRange(r, ctx, from, to)).postings;
      const t = totals(postings);
      const cash = new Map<string, number>();
      for (const p of postings.filter((x) => x.measure === "account_cash")) cash.set(`${p.accountId}|${p.certainty}`, (cash.get(`${p.accountId}|${p.certainty}`) ?? 0) + p.amount);
      const [tp] = (await rows<{ amount: string; n: number }>(sql`SELECT coalesce(sum(amount), 0)::bigint AS amount, count(*)::int AS n FROM fin.transactions WHERE owner_id = ${ctx.ownerId} AND funding = 'third_party' AND date BETWEEN ${from} AND ${to}`));
      const thirdParty = { amount: Number(tp!.amount), count: tp!.n };
      const env = await envelopeMonthView(r, ctx, m, today);
      const budgets = await budgetMonth(r, ctx, m, today);
      const frame = await statsFrame(r, ctx, q(m), today);
      const cov = await monthStatementCoverage(r, ctx, m, today);
      const closing = await closingView(r, ctx, m, today);
      figures[m] = {
        totals: t,
        thirdPartyConsumption: thirdParty,
        accountCash: Object.fromEntries(cash),
        envelopes: env.envelopes.map((e) => ({ name: e.name, spent: e.spent, toReturn: e.toReturn, carriedIn: e.carriedIn, carryPending: e.carryPending })),
        budgets: budgets.lines.map((l) => ({ categoryId: l.categoryId, amount: l.amount, spent: l.spent })),
        frame: { state: frame.state, coverage: frame.coverage, outside: frame.outsideStatements, extra: Object.fromEntries(Object.entries(frame).filter(([k]) => k === "pendingLines" || k === "month")) },
        coverage: { ratio: cov.ratio, missing: cov.missing, unknown: cov.unknown },
        closing: { closable: closing.facts.closable, confirm: closing.confirm, blocks: closing.steps.flatMap((s) => s.blocks), warnings: closing.steps.flatMap((s) => s.warnings.map((w) => w.kind)), unresolved: closing.facts.unresolvedLines, unreconciled: closing.facts.unreconciled, residuals: closing.facts.billResiduals },
      };
    }
    const { commitments } = await listCommitments(r, ctx, today);
    figures.commitments = commitments.map((c) => ({ name: c.name, type: c.type, outstanding: c.outstanding, unallocated: (c as { unallocated?: unknown }).unallocated ?? null, repayments: c.repayments?.length ?? null }));
    figures.pendingReturns = (await pendingReturns(r, ctx)).reduce((s, x) => s + Number(x.amount), 0);
    const pending = (await pendingLineList(r, ctx)) as unknown as { date: string }[];
    figures.pendingLines = { count: pending.length, byMonth: Object.fromEntries([...new Set(pending.map((l) => l.date.slice(0, 7)))].sort().map((m) => [m, pending.filter((l) => l.date.startsWith(m)).length])) };
    const quality = await qualityItems(r, ctx, today);
    figures.cardResiduals = quality.filter((i) => i.kind === "card-bill-residual").map((i) => ({ date: i.date, amount: i.amount }));
    figures.cardBills = await rows(sql`SELECT s.date::text AS debit, t.amount, s.status, (SELECT count(*) FROM fin.transaction_settlements x WHERE x.via_card_bill_id = t.id)::int AS linked FROM fin.transactions t JOIN fin.transaction_settlements s ON s.transaction_id = t.id WHERE t.owner_id = ${ctx.ownerId} AND t.kind = 'card_settlement' AND s.date >= '2026-10-01' ORDER BY s.date`);
    figures.counts = (await rows(sql`SELECT (SELECT count(*) FROM fin.transactions WHERE owner_id = ${ctx.ownerId})::int AS transactions, (SELECT count(*) FROM fin.statement_lines WHERE owner_id = ${ctx.ownerId} AND state = 'applied')::int AS lines, (SELECT count(*) FROM fin.audit_log WHERE owner_id = ${ctx.ownerId})::int AS audit`))[0];
  });
  writeFileSync(out, JSON.stringify(figures, null, 2), { mode: 0o600 });
  console.log(`figures written to the protected folder (${Object.keys(figures).length} sections)`);
} finally {
  await close();
}
