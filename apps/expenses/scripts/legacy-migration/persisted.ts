/**
 * What a database holds for one owner, read back from the persisted rows only — no object of the migration
 * run is used. The same function is applied to the approved in-memory simulation and to the real-data branch:
 * their id-free summaries must be equal (Phase 12.6, DECISIONS D-041). Read-only.
 */
import { sql } from "drizzle-orm";

import { totals } from "@/domain/accounting";
import { monthEnd, monthStart } from "@/domain/dates";
import { accountBalances } from "@/server/balances";
import { listCommitments } from "@/server/commitments";
import type { Ctx, FinDb } from "@/server/core";
import { pendingReturns } from "@/server/envelopes";
import { postingsForRange } from "@/server/transactions";

type Row = Record<string, unknown>;

export async function persistedSummary(db: FinDb, ctx: Ctx, today: string) {
  const owner = `'${ctx.ownerId.replace(/'/g, "")}'`;
  const q = async <T extends Row = Row>(text: string): Promise<T[]> => ((await db.execute(sql.raw(text))) as unknown as { rows: T[] }).rows;
  const n = (v: unknown) => Number(v);

  // every table of the V1 schema: rows of this owner, rows of anyone else
  const tableNames = (await q<{ t: string }>(`select table_name as t from information_schema.columns where table_schema = 'fin' and column_name = 'owner_id' order by 1`)).map((r) => r.t);
  const tables: Record<string, number> = {};
  let foreign = 0;
  for (const t of tableNames) {
    const [r] = await q<{ mine: string; other: string }>(`select count(*) filter (where owner_id = ${owner})::text as mine, count(*) filter (where owner_id <> ${owner})::text as other from fin."${t}"`);
    tables[t] = n(r!.mine);
    foreign += n(r!.other);
  }

  const transactions = (await q(`select kind, to_char(date, 'YYYY-MM') as month, coalesce(method, '-') as method, count(*)::int as n, sum(amount)::text as total from fin.transactions where owner_id = ${owner} group by 1, 2, 3 order by 1, 2, 3`)).map((r) => [r.kind, r.month, r.method, n(r.n), n(r.total)]);
  const allocations = (await q(`select coalesce(c.default_key, case when a.category_id is null then '(none)' else '(custom)' end) as key, to_char(t.date, 'YYYY-MM') as month, count(*)::int as n, sum(a.amount)::text as total from fin.transaction_allocations a join fin.transactions t on t.id = a.transaction_id left join fin.categories c on c.id = a.category_id where a.owner_id = ${owner} group by 1, 2 order by 1, 2`)).map((r) => [r.key, r.month, n(r.n), n(r.total)]);
  const settlements = (await q(`select s.status, (s.via_card_bill_id is not null) as via, coalesce(a.type, '-') as account, coalesce(to_char(s.date, 'YYYY-MM'), '-') as month, count(*)::int as n, sum(s.amount)::text as total from fin.transaction_settlements s left join fin.accounts a on a.id = s.account_id where s.owner_id = ${owner} group by 1, 2, 3, 4 order by 1, 2, 3, 4`)).map((r) => [r.status, r.via, r.account, r.month, n(r.n), n(r.total)]);
  const bills = (await q(
    `select s.date::text as date, s.status, t.amount::text as amount,
            (select count(*) from fin.transaction_settlements x where x.via_card_bill_id = t.id)::int as linked,
            (select coalesce(sum(case when p.kind in ('expense', 'repayment', 'lending') then x.amount else -x.amount end), 0) from fin.transaction_settlements x join fin.transactions p on p.id = x.transaction_id where x.via_card_bill_id = t.id)::text as net,
            (select count(*) from fin.statement_lines l where l.transaction_id = t.id and l.state = 'applied')::int as debits
     from fin.transactions t join fin.transaction_settlements s on s.transaction_id = t.id where t.owner_id = ${owner} and t.kind = 'card_settlement' order by 1, 3`,
  )).map((r) => [r.date, r.status, n(r.amount), n(r.linked), n(r.net), n(r.debits)]);
  const batches = (await q(`select source_kind, file_sha256, status, period_from::text as f, period_to::text as t, line_count from fin.import_batches where owner_id = ${owner} order by 2, 1`)).map((r) => [r.source_kind, r.file_sha256, r.status, r.f, r.t, n(r.line_count)]);
  const lines = (await q(`select b.source_kind as source, l.state, l.outcome, to_char(l.date, 'YYYY-MM') as month, count(*)::int as n, sum(l.amount)::text as total from fin.statement_lines l join fin.import_batches b on b.id = l.batch_id where l.owner_id = ${owner} group by 1, 2, 3, 4 order by 1, 2, 3, 4`)).map((r) => [r.source, r.state, r.outcome, r.month, n(r.n), n(r.total)]);
  const pending = (await q(`select b.source_kind as source, l.date::text as date, l.amount::text as amount from fin.statement_lines l join fin.import_batches b on b.id = l.batch_id where l.owner_id = ${owner} and l.state = 'applied' and l.outcome = 'later' order by 1, 2, 3`)).map((r) => [r.source, r.date, n(r.amount)]);
  // duplicate prevention, from the rows themselves
  const duplicates = {
    sameIdentity: n((await q(`select count(*)::text as c from (select 1 from fin.statement_lines where owner_id = ${owner} and state = 'applied' and outcome <> 'already' group by source_key, fingerprint, occurrence having count(*) > 1) x`))[0]!.c),
    settlementTwice: n((await q(`select count(*)::text as c from (select 1 from fin.statement_lines where owner_id = ${owner} and state = 'applied' and settlement_id is not null and outcome in ('matched', 'created', 'bill', 'bill_created', 'occurrence') group by source_key, settlement_id having count(*) > 1) x`))[0]!.c),
    transactionTwice: n((await q(`select count(*)::text as c from (select 1 from fin.statement_lines l join fin.transactions t on t.id = l.transaction_id where l.owner_id = ${owner} and l.state = 'applied' and l.outcome in ('matched', 'created', 'bill', 'bill_created', 'occurrence') and t.commitment_type is distinct from 'installment' group by l.source_key, l.transaction_id having count(*) > 1) x`))[0]!.c),
    draftsLeft: n((await q(`select count(*)::text as c from fin.import_batches where owner_id = ${owner} and status = 'draft'`))[0]!.c),
  };

  // the V1 accounting engine, month by month
  const [range] = await q<{ a: string | null }>(`select to_char(min(date), 'YYYY-MM') as a from fin.transactions where owner_id = ${owner}`);
  const monthly: unknown[] = [];
  if (range?.a) {
    for (let y = Number(range.a.slice(0, 4)), mo = Number(range.a.slice(5)); `${y}-${String(mo).padStart(2, "0")}` <= today.slice(0, 7); mo === 12 ? ((y += 1), (mo = 1)) : (mo += 1)) {
      const m = `${y}-${String(mo).padStart(2, "0")}`;
      const e = totals((await postingsForRange(db, ctx, monthStart(m), monthEnd(m))).postings);
      monthly.push([m, e.income, e.grossExpense, e.refunds, e.reimbursements, e.netExpense, e.externalCash, e.expectedExternalCash, e.unknownExternalCash]);
    }
  }

  const commitments = (await listCommitments(db, ctx, today)).commitments
    .map((c) => ({
      type: c.type, start: c.startDate, principal: c.initialPrincipal, outstanding: c.outstanding.amount, basis: c.outstanding.basis, declared: c.lastDeclared ? [c.lastDeclared.date, c.lastDeclared.amount] : null,
      purchase: c.purchase ? [c.purchase.date, c.purchase.amount] : null,
      schedule: c.installments ? c.installments.lines.map((l) => [l.date, l.amount, l.state]) : null,
      repayments: c.repayments.length,
    }))
    .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  const repayments = (await q(`select date::text as date, amount::text as amount, coalesce(principal::text, '-') as principal, coalesce(interest::text, '-') as interest from fin.transactions where owner_id = ${owner} and kind = 'repayment' order by 1, 2`)).map((r) => [r.date, n(r.amount), r.principal, r.interest]);
  const planned = (await q(`select v.kind, v.anchor::text as anchor, r.end_date::text as end_date, v.amount::text as amount, v.amount_known as known, v.frequency from fin.recurring_rules r join fin.recurring_rule_versions v on v.rule_id = r.id where r.owner_id = ${owner} order by 2, 4`)).map((r) => [r.kind, r.anchor, r.end_date, n(r.amount), r.known, r.frequency]);

  const snapshots = (await q(`select a.type, s.date::text as date, s.amount::text as amount from fin.balance_snapshots s join fin.accounts a on a.id = s.account_id where s.owner_id = ${owner} order by 1, 2`)).map((r) => [r.type, r.date, n(r.amount)]);
  const accounts = (await accountBalances(db, ctx, today)).map((a) => [a.type, a.liquid, a.declared ? a.declared.date : null, a.declared ? a.declared.amount : null]).sort((a, b) => String(a[0]).localeCompare(String(b[0])));
  const returns = await pendingReturns(db, ctx);
  const obligations = { count: returns.length, total: returns.reduce((s, r) => s + r.amount, 0), rows: returns.map((r) => [r.date, r.amount]).sort((a, b) => String(a[0]).localeCompare(String(b[0])) || Number(a[1]) - Number(b[1])) };
  const budgets = (await q(`select c.default_key as key, v.effective_month as month, v.amount::text as amount from fin.budget_versions v join fin.budgets b on b.id = v.budget_id join fin.categories c on c.id = b.category_id where v.owner_id = ${owner} order by 1, 2`)).map((r) => [r.key, r.month, r.amount === null ? null : n(r.amount)]);
  const envelopes = (await q(`select c.default_key as key, (select count(*) from fin.transactions t where t.envelope_id = e.id)::int as operations from fin.envelopes e join fin.envelope_categories ec on ec.envelope_id = e.id join fin.categories c on c.id = ec.category_id where e.owner_id = ${owner} order by 1`)).map((r) => [r.key, n(r.operations)]);
  const receipts = (await q(
    `select r.kind, r.status, count(*)::int as n, count(t.id)::int as with_transaction, coalesce(sum(t.amount), 0)::text as paid,
            (select count(*) from fin.receipt_items i join fin.receipts x on x.id = i.receipt_id where x.owner_id = ${owner} and x.kind = r.kind)::int as items
     from fin.receipts r left join fin.transactions t on t.receipt_id = r.id where r.owner_id = ${owner} group by 1, 2 order by 1, 2`,
  )).map((r) => [r.kind, r.status, n(r.n), n(r.with_transaction), n(r.paid), n(r.items)]);
  const [catalog] = await q(`select (select count(*) from fin.products where owner_id = ${owner})::int as products, (select count(*) from fin.product_barcodes where owner_id = ${owner})::int as barcodes, (select count(*) from fin.price_observations where owner_id = ${owner})::int as observations, (select count(*) from fin.receipt_items where owner_id = ${owner})::int as items, (select coalesce(sum(paid), 0) from fin.receipt_items where owner_id = ${owner})::text as paid`);
  const coverage = (await q(`select b.source_kind as source, c."from"::text as f, c."to"::text as t, c.active from fin.coverage_periods c join fin.import_batches b on b.id = c.batch_id where c.owner_id = ${owner} order by 1, 2, 3`)).map((r) => [r.source, r.f, r.t, r.active]);
  const rules = (await q(`select origin, count(*)::int as n from fin.import_rules where owner_id = ${owner} group by 1 order by 1`)).map((r) => [r.origin, n(r.n)]);
  const audit = (await q(`select origin, count(*)::int as n from fin.audit_log where owner_id = ${owner} group by 1 order by 1`)).map((r) => [r.origin, n(r.n)]);
  const provenance = n((await q(`select count(*)::text as c from fin.transactions where owner_id = ${owner} and legacy_import_key is not null`))[0]!.c);

  return {
    tables, foreign, transactions, allocations, settlements, bills, batches, lines, pending, duplicates, monthly, commitments, repayments, planned, snapshots, accounts, obligations, budgets, envelopes, receipts,
    catalog: { products: n(catalog!.products), barcodes: n(catalog!.barcodes), observations: n(catalog!.observations), items: n(catalog!.items), paid: n(catalog!.paid) },
    coverage, rules, audit, provenance,
  };
}
export type Persisted = Awaited<ReturnType<typeof persistedSummary>>;

/** The top-level parts of two summaries that differ (empty = identical). */
export function persistedDifferences(a: Persisted, b: Persisted): string[] {
  return (Object.keys(a) as (keyof Persisted)[]).filter((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k]));
}
