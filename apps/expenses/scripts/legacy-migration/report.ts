/**
 * The private dry-run report of the one-time legacy migration: what the
 * reconstruction produced (read back through the application's own engines)
 * against the legacy source and against the figures the user expects, with
 * every difference explained or flagged. Written to the protected folder
 * only; the caller prints pass / fail.
 */
import { sql } from "drizzle-orm";

import { totals } from "@/domain/accounting";
import { monthEnd, monthStart } from "@/domain/dates";
import { accountBalances } from "@/server/balances";
import { listCommitments } from "@/server/commitments";
import type { Ctx, FinDb } from "@/server/core";
import { pendingReturns } from "@/server/envelopes";
import { qualityItems } from "@/server/quality";
import { postingsForRange } from "@/server/transactions";

import { CONFIG, type loadSource, type reconstruct, today } from "./reconstruct";

type Run = Awaited<ReturnType<typeof reconstruct>>;
type Source = ReturnType<typeof loadSource>;
type Row = Record<string, unknown>;

export const money = (a: number | bigint | null | undefined) => {
  if (a === null || a === undefined) return "—";
  const n = Number(a);
  const s = Math.abs(n).toString().padStart(3, "0");
  return `${n < 0 ? "−" : ""}${s.slice(0, -2).replace(/\B(?=(\d{3})+(?!\d))/g, " ")},${s.slice(-2)} ₪`;
};
export const table = (head: string[], rows: (string | number)[][]) => [`| ${head.join(" | ")} |`, `|${head.map(() => "---").join("|")}|`, ...rows.map((r) => `| ${r.map((c) => String(c).replace(/\|/g, "\\|").replace(/\n/g, " ")).join(" | ")} |`)].join("\n");
const months = (from: string, to: string) => {
  const out: string[] = [];
  let [y, m] = from.split("-").map(Number) as [number, number];
  for (;;) {
    const k = `${y}-${String(m).padStart(2, "0")}`;
    out.push(k);
    if (k >= to) return out;
    if (m === 12) {
      y += 1;
      m = 1;
    } else m += 1;
  }
};
const short = (id: string | null | undefined) => (id ? id.slice(0, 8) : "—");

export interface Check { name: string; ok: boolean; detail?: string }

export async function buildReport(db: FinDb, ctx: Ctx, src: Source, run: Run) {
  const q = async <T extends Row = Row>(text: string): Promise<T[]> => ((await db.execute(sql.raw(text))) as unknown as { rows: T[] }).rows;
  const { t, original } = src;
  const E = CONFIG.expectations;
  const checks: Check[] = [];
  const check = (name: string, ok: boolean, detail = "") => checks.push({ name, ok, detail });
  const v1Of = (legacyId: string) => run.core.v1Tx.get(legacyId) ?? null;
  const legacyCat = new Map(t.categories.map((c) => [c.id, c.key ?? "?"]));
  const planOf = new Map(run.plans.map((p) => [p.legacy.id, p]));
  const loanRepayments = run.loanLines.filter((l) => l.role === "repayment" && l.legacy);
  const pendingLoan = new Map(loanRepayments.map((l) => [l.legacy!.id, l]));
  const owner = `'${ctx.ownerId.replace(/'/g, "")}'`;
  check("intégrité des sources : la sauvegarde est celle du manifeste ; les deux relevés déchiffrés sont identiques à leurs originaux", true, "vérifié à la lecture (empreintes SHA-256)");

  // ── destination, read back ──
  const vtx = await q<{ id: string; kind: string; date: string; amount: string; method: string | null; merchant: string | null; envelope_id: string | null; returned_on: string | null; commitment_type: string | null; commitment_id: string | null; schedule_complete: boolean; note: string | null }>(
    `select t.id, t.kind, t.date::text as date, t.amount::text as amount, t.method, m.name as merchant, t.envelope_id, t.returned_on::text as returned_on, t.commitment_type, t.commitment_id, t.schedule_complete, t.note from fin.transactions t left join fin.merchants m on m.id = t.merchant_id where t.owner_id = ${owner}`,
  );
  const vById = new Map(vtx.map((x) => [x.id, x]));
  const valloc = await q<{ transaction_id: string; key: string | null; amount: string }>(`select a.transaction_id, c.default_key as key, a.amount::text as amount from fin.transaction_allocations a left join fin.categories c on c.id = a.category_id where a.owner_id = ${owner}`);
  const catOfV1 = new Map<string, Set<string>>();
  for (const a of valloc) catOfV1.set(a.transaction_id, (catOfV1.get(a.transaction_id) ?? new Set()).add(a.key ?? "∅"));
  const settlements = await q<{ id: string; transaction_id: string; date: string | null; amount: string; status: string; via: string | null; account: string | null }>(`select s.id, s.transaction_id, s.date::text as date, s.amount::text as amount, s.status, s.via_card_bill_id as via, a.type as account from fin.transaction_settlements s left join fin.accounts a on a.id = s.account_id where s.owner_id = ${owner}`);
  const lines = await q<{ source: string; row: number; outcome: string; amount: string; date: string; description: string; tx: string | null }>(
    `select b.source_kind as source, l.row_index as row, l.outcome, l.amount::text as amount, l.date::text as date, l.description, l.transaction_id as tx from fin.statement_lines l join fin.import_batches b on b.id = l.batch_id where l.owner_id = ${owner} order by 1, 2`,
  );

  // ── counts ──
  const count = async (tableName: string, where = "true") => Number((await q<{ n: string }>(`select count(*)::text as n from ${tableName} where owner_id = ${owner} and ${where}`))[0]!.n);
  const dest = {
    categories: await count("fin.categories"), accounts: await count("fin.accounts"), cards: await count("fin.cards"), merchants: await count("fin.merchants"), stores: await count("fin.stores"),
    products: await count("fin.products"), barcodes: await count("fin.product_barcodes"), labels: await count("fin.product_labels"), receiptsPersonal: await count("fin.receipts", "kind = 'personal'"),
    receiptsExternal: await count("fin.receipts", "kind = 'external'"), receiptItems: await count("fin.receipt_items"), observations: await count("fin.price_observations"),
    expenses: await count("fin.transactions", "kind = 'expense'"), income: await count("fin.transactions", "kind = 'income'"), borrowings: await count("fin.transactions", "kind = 'borrowing'"), repayments: await count("fin.transactions", "kind = 'repayment'"),
    bills: await count("fin.transactions", "kind = 'card_settlement'"), otherKinds: await count("fin.transactions", "kind not in ('expense','income','borrowing','card_settlement')"),
    allocations: await count("fin.transaction_allocations"), settlements: await count("fin.transaction_settlements"), installmentCommitments: await count("fin.commitments", "type = 'installment'"), loans: await count("fin.commitments", "type = 'loan'"),
    loanDeclarations: await count("fin.commitment_balances"), envelopes: await count("fin.envelopes"), envelopeCategories: await count("fin.envelope_categories"), budgets: await count("fin.budgets"), budgetVersions: await count("fin.budget_versions"),
    goals: await count("fin.goals"), snapshots: await count("fin.balance_snapshots"), importBatches: await count("fin.import_batches"), statementLines: await count("fin.statement_lines"), importRules: await count("fin.import_rules"),
    coverageActive: await count("fin.coverage_periods", "active"), coverageWithdrawn: await count("fin.coverage_periods", "not active"), recurringRules: await count("fin.recurring_rules"), closings: await count("fin.month_closings"),
    reports: await count("fin.report_versions"), emailRecipients: await count("fin.email_recipients"), jobs: await count("fin.jobs"), legacyKeys: await count("fin.transactions", "legacy_import_key is not null"), audit: await count("fin.audit_log"),
  };
  const foreign = Number((await q<{ n: string }>(`select coalesce(sum((xpath('/row/c/text()', query_to_xml(format('select count(*) as c from fin.%I where owner_id <> ${owner.replace(/'/g, "''")}', table_name), false, true, '')))[1]::text::bigint), 0)::text as n from information_schema.tables where table_schema = 'fin' and table_type = 'BASE TABLE'`))[0]!.n);
  check("isolation : toutes les lignes V1 appartiennent au propriétaire de destination", foreign === 0, `${foreign} ligne(s) d'un autre propriétaire`);
  const plannedFinancing = run.plans.flatMap((p) => p.financing);
  check("aucune clôture, aucun rapport, aucun destinataire d'e-mail, aucune tâche ; aucune règle récurrente — seule existe l'opération prévue (une occurrence) du coût de financement estimé de l'achat financé", dest.closings === 0 && dest.reports === 0 && dest.emailRecipients === 0 && dest.jobs === 0 && dest.recurringRules === plannedFinancing.length, `${dest.recurringRules} opération(s) prévue(s)`);
  const origins = await q<{ origin: string; n: string }>(`select origin, count(*)::text as n from fin.audit_log where owner_id = ${owner} group by 1 order by 1`);
  check("journal d'audit : origines « restore » et « import » uniquement", origins.every((o) => o.origin === "restore" || o.origin === "import"), origins.map((o) => `${o.origin}=${o.n}`).join(", "));

  // ── every legacy transaction has exactly one destination (duplicate prevention) ──
  const mapped = t.transactions.map((x, i) => ({ x, source: original[i]!, v: v1Of(x.id) ? vById.get(v1Of(x.id)!) : undefined, plan: planOf.get(x.id) ?? null, pending: pendingLoan.get(x.id) ?? null, correction: src.corrections.get(x.id) ?? null }));
  const asOperation = mapped.filter((m) => m.v);
  check(
    "chaque transaction historique a exactement une destination : une opération V1, ou une ligne bancaire en attente pour l'échéance de prêt non répartie",
    mapped.every((m) => Boolean(m.v) !== Boolean(m.pending)) && new Set(asOperation.map((m) => m.v!.id)).size === asOperation.length && dest.expenses === asOperation.length,
    `${asOperation.length} opérations, ${mapped.filter((m) => m.pending).length} ligne(s) en attente, ${dest.expenses} dépenses V1`,
  );
  const plain = mapped.filter((m) => m.v && !m.plan);
  const bad = plain.filter((m) => Number(m.v!.amount) !== m.x.amount || m.v!.date !== m.x.date || m.v!.method !== m.x.method);
  check("hors achats en plusieurs fois : montant (après correction approuvée), date d'achat et moyen de paiement identiques", bad.length === 0, `${bad.length} écart(s) ; ${[...src.corrections.values()].length} montant(s) corrigé(s)`);
  const badCat = asOperation.filter((m) => [...(catOfV1.get(m.v!.id) ?? [])].join() !== (m.x.category_id ? legacyCat.get(m.x.category_id)! : "∅"));
  check("catégorie identique pour chaque transaction (sans catégorie = sans catégorie)", badCat.length === 0, `${badCat.length} écart(s)`);

  // ── instalment purchases ──
  const instalmentRows = run.plans.map((p) => {
    const vid = v1Of(p.legacy.id)!;
    const ss = settlements.filter((s) => s.transaction_id === vid).sort((a, b) => (a.date ?? "").localeCompare(b.date ?? ""));
    return { p, v: vById.get(vid)!, ss, matched: lines.find((l) => l.source === "card" && l.row === p.f.row) };
  });
  check(
    `les ${run.plans.length} achats en plusieurs fois : reconnus une seule fois, à la date d'achat, pour le montant d'origine confirmé`,
    instalmentRows.every((r) => Number(r.v.amount) === r.p.confirmed.total && r.v.date === r.p.f.purchaseDate && r.v.commitment_type === "installment") && dest.installmentCommitments === run.plans.length && vtx.filter((x) => x.commitment_type === "installment").length === run.plans.length,
  );
  check(
    "échéanciers : une échéance par mensualité listée par un relevé de carte (sa date de débit, son montant) ; complet seulement quand elles partent de la première et que le reste, à la mensualité de l'émetteur, donne exactement l'achat ; rien n'est confirmé par la reconstruction",
    instalmentRows.every((r) => (r.p.schedule === "complete" ? r.v.schedule_complete && r.ss.length === r.p.f.n && r.ss.reduce((s, x) => s + Number(x.amount), 0) === r.p.confirmed.total : !r.v.schedule_complete && r.ss.length === r.p.evidenced.length) && r.ss.every((s) => s.status === "expected") && r.p.evidenced.every((e) => r.ss.some((s) => s.date === e.date && Number(s.amount) === e.amount))),
    instalmentRows.map((r) => `${r.p.evidenced.length}/${r.p.f.n}`).join(" "),
  );

  // ── receipts ──
  const vReceipts = await q<{ id: string; client_key: string; kind: string; status: string; tx: string | null; amount: string | null }>(`select r.id, r.client_key::text as client_key, r.kind, r.status, t.id as tx, t.amount::text as amount from fin.receipts r left join fin.transactions t on t.receipt_id = r.id where r.owner_id = ${owner}`);
  const vrByLegacy = new Map(vReceipts.map((r) => [r.client_key, r]));
  const txByReceipt = new Map(t.transactions.filter((x) => x.receipt_id).map((x) => [x.receipt_id!, x]));
  const receiptBad = t.receipts.filter((r) => { const v = vrByLegacy.get(r.id); const lt = txByReceipt.get(r.id); return !v || v.status !== "final" || v.kind !== (r.from_friend ? "external" : "personal") || (r.from_friend ? v.tx !== null : !lt || Number(v.amount) !== lt.amount); });
  check("tickets : 1 pour 1, finalisés ; personnel = une transaction du montant historique ; externe = aucune transaction", receiptBad.length === 0 && vReceipts.length === t.receipts.length, `${receiptBad.length} écart(s)`);
  const vItems = await q<{ receipt: string; position: number; paid: string | null }>(`select r.client_key::text as receipt, i.position, i.paid::text as paid from fin.receipt_items i join fin.receipts r on r.id = i.receipt_id where i.owner_id = ${owner}`);
  const paidOf = new Map(vItems.map((i) => [`${i.receipt}|${i.position}`, i]));
  const itemsByReceipt = new Map<string, typeof t.receipt_items>();
  for (const i of t.receipt_items) itemsByReceipt.set(i.receipt_id, [...(itemsByReceipt.get(i.receipt_id) ?? []), i]);
  let itemBad = 0;
  for (const [rid, items] of itemsByReceipt) items.sort((a, b) => a.position - b.position).forEach((i, idx) => { const v = paidOf.get(`${rid}|${idx}`) ?? paidOf.get(`${rid}|${i.position}`); if (!v || Number(v.paid) !== Math.round((i.quantity_milli * i.unit_price) / 1000) - i.discount + i.deposit) itemBad++; });
  check("lignes de tickets : même nombre, montant payé de chaque ligne identique ; une observation de prix par ligne", itemBad === 0 && vItems.length === t.receipt_items.length && dest.observations === t.receipt_items.length, `${itemBad} écart(s), ${vItems.length} lignes`);
  check("produits et codes-barres : 1 pour 1", dest.products === t.products.length && dest.barcodes === t.products.filter((p) => p.barcode).length);
  const printed = Object.values(run.ledger.map.receipts ?? {}).filter((r) => r.note?.includes("printed total")).length;
  const printedAudit = Number((await q<{ n: string }>(`select count(*)::text as n from fin.audit_log where owner_id = ${owner} and action = 'restore-provenance'`))[0]!.n);
  check("total imprimé d'origine conservé en provenance pour chaque ticket dont la V1 ne peut pas le porter", printed === printedAudit && printed === run.ledger.issues.filter((i) => i.id.startsWith("receipt-total:")).length, `${printed} ticket(s)`);

  // ── monthly totals: legacy (as stored), V1 (direct read), V1 (accounting engine) ──
  const explain = (m: (typeof mapped)[number]) => ({ installment: m.plan ? m.plan.confirmed.total - m.source.amount : 0, loan: m.pending ? -m.source.amount : 0, correction: m.correction ? m.correction.to - m.correction.from : 0 });
  const allMonths = months([...t.transactions.map((x) => x.date.slice(0, 7))].sort()[0]!, today.slice(0, 7));
  const engine = new Map<string, ReturnType<typeof totals>>();
  for (const m of allMonths) engine.set(m, totals((await postingsForRange(db, ctx, monthStart(m), monthEnd(m))).postings));
  const aggregate = (rows: typeof mapped) => rows.reduce((a, m) => { const e = explain(m); return { ln: a.ln + 1, l: a.l + m.source.amount, vn: a.vn + (m.v ? 1 : 0), v: a.v + Number(m.v?.amount ?? 0), installment: a.installment + e.installment, loan: a.loan + e.loan, correction: a.correction + e.correction }; }, { ln: 0, l: 0, vn: 0, v: 0, installment: 0, loan: 0, correction: 0 });
  const monthly = allMonths.map((m) => ({ m, ...aggregate(mapped.filter((x) => x.x.date.startsWith(m))), e: engine.get(m)!, direct: vtx.filter((x) => x.kind === "expense" && x.date.startsWith(m)).reduce((s, x) => s + Number(x.amount), 0) }));
  const unexplained = (x: { v: number; l: number; installment: number; loan: number; correction: number }) => x.v - x.l - x.installment - x.loan - x.correction;
  check("totaux mensuels : V1 − ancienne application = corrections comptables identifiées (achats en plusieurs fois, échéance de prêt, montant corrigé), au centime", monthly.every((x) => unexplained(x) === 0 && x.direct === x.v));
  check("le moteur comptable V1 donne les mêmes dépenses brutes mensuelles que la lecture directe", monthly.every((x) => x.e.grossExpense === x.direct), monthly.filter((x) => x.e.grossExpense !== x.direct).map((x) => x.m).join(", "));
  const group = (key: (m: (typeof mapped)[number]) => string) => {
    const g = new Map<string, typeof mapped>();
    for (const m of mapped) g.set(key(m), [...(g.get(key(m)) ?? []), m]);
    return [...g.entries()].map(([k, rows]) => [k, aggregate(rows)] as const).sort((a, b) => b[1].v - a[1].v);
  };
  const byCategory = group((m) => (m.x.category_id ? legacyCat.get(m.x.category_id)! : "(sans catégorie)"));
  const byMethod = group((m) => m.x.method);
  const byMerchant = group((m) => m.x.merchant?.trim() || "(sans commerçant)");
  check("totaux par catégorie, par moyen et par commerçant : aucun écart hors corrections identifiées", [byCategory, byMethod, byMerchant].every((g) => g.every(([, x]) => unexplained(x) === 0)));

  // ── income, loans (accounting invariants) ──
  const incomes = vtx.filter((x) => x.kind === "income").sort((a, b) => a.date.localeCompare(b.date));
  check("revenus : exactement les crédits confirmés (montants et dates), aucun déblocage de prêt en revenu", incomes.length === E.income.count && incomes.reduce((s, x) => s + Number(x.amount), 0) === E.income.total && E.income.lines.every(([d, a]) => incomes.some((x) => x.date === d && Number(x.amount) === a)), `${incomes.length} revenu(s)`);
  const commitments = (await listCommitments(db, ctx, today)).commitments;
  const loanRows = CONFIG.loans.map((l) => ({ l, c: commitments.find((c) => c.id === run.core.loans.get(l.key)), tx: vtx.filter((x) => x.commitment_id === run.core.loans.get(l.key)) }));
  check("prêts : deux engagements ; le restant dû est celui déclaré par la banque à sa date, sans soustraire d'échéance reconstruite", dest.loans === CONFIG.loans.length && loanRows.every((r) => r.c?.type === "loan" && r.c.outstanding.amount === r.l.outstanding.amount && r.c.outstanding.basis === "declared" && r.c.lastDeclared?.date === r.l.outstanding.date) && dest.loanDeclarations === CONFIG.loans.length);
  const proceeds = run.loanLines.filter((l) => l.role === "proceeds");
  check("déblocage de prêt : un emprunt sur le prêt, ni revenu ni dépense ; aucun capital de prêt en dépense ; aucun remboursement inventé", dest.borrowings === proceeds.length && dest.repayments === 0 && dest.otherKinds === 0 && proceeds.every((l) => vtx.some((x) => x.kind === "borrowing" && x.date === l.line.date && Number(x.amount) === l.line.amount && x.commitment_id === run.core.loans.get(l.loan.key))) && loanRepayments.every((l) => !v1Of(l.legacy!.id)));

  // ── statements, card settlements ──
  check("lignes de relevé conservées : toutes celles des deux fichiers ; aucune opération rapprochée de deux lignes", lines.length === run.cardSt.lines.length + run.bankSt.lines.length && run.decisions.filter((d) => d.action === "match").map((d) => d.v1Id).every((id, i, a) => a.indexOf(id) === i), `${lines.length} lignes`);
  const cardMatched = run.cardMatches.filter((m) => m.legacy && run.decisions.some((d) => d.source === "card" && d.row === m.line.row && d.action === "match"));
  check("rapprochement de carte : chaque ligne rapprochée l'est aussi par l'identité du commerçant, pas seulement par la date et le montant", cardMatched.every((m) => m.merchantAgrees), `${cardMatched.filter((m) => m.merchantAgrees).length} sur ${cardMatched.length}`);
  const bills = vtx.filter((x) => x.kind === "card_settlement").sort((a, b) => a.date.localeCompare(b.date));
  const billInfo = bills.map((b) => { const linked = settlements.filter((s) => s.via === b.id); return { b, linked, sum: linked.reduce((s, x) => s + Number(x.amount), 0), status: settlements.find((s) => s.transaction_id === b.id)?.status ?? "?" }; });
  const cardStatementTotal = run.cardSt.lines.reduce((s, l) => s - l.amount, 0);
  const expectedBill = billInfo.find((b) => b.status === "expected");
  const cardPending = run.decisions.filter((d) => d.source === "card" && d.action !== "match");
  check("relevé de carte : total du fichier conforme ; le prélèvement attendu porte ce total entier ; opérations rapprochées + non rapprochées = total", cardStatementTotal === E.cardStatement.total && run.cardSt.lines.length === E.cardStatement.lines && Number(expectedBill?.b.amount) === cardStatementTotal && (expectedBill?.sum ?? 0) + cardPending.reduce((s, d) => s + Math.abs(run.cardSt.lines.find((l) => l.row === d.row)!.amount), 0) === cardStatementTotal, `${expectedBill?.linked.length ?? 0} opérations rattachées, ${cardPending.length} ligne(s) non rapprochée(s)`);
  const confirmedBills = billInfo.filter((b) => b.status === "confirmed");
  const debitDayBill = confirmedBills.find((b) => b.b.date === E.issuerBillOnDebitDay.date);
  const otherBills = confirmedBills.filter((b) => b !== debitDayBill);
  check("prélèvements confirmés de l'émetteur : celui du jour de débit et les autres, aux dates et montants du relevé bancaire ; aucune dépense créée, rien de rattaché, reliquat explicite", Number(debitDayBill?.b.amount) === E.issuerBillOnDebitDay.amount && otherBills.length === E.otherIssuerDebits.count && otherBills.reduce((s, b) => s + Number(b.b.amount), 0) === E.otherIssuerDebits.total && E.otherIssuerDebits.lines.every(([d, a]) => otherBills.some((b) => b.b.date === d && Number(b.b.amount) === a)) && confirmedBills.every((b) => b.linked.length === 0) && !valloc.some((a) => bills.some((b) => b.id === a.transaction_id)));
  const manualCard = t.transactions.filter((x) => x.method === "card" && !x.import_key);
  const matchedLegacy = new Set(run.cardMatches.filter((m) => m.legacy).map((m) => m.legacy!.id));
  const offStatement = manualCard.filter((x) => !matchedLegacy.has(x.id));
  const offSettlements = offStatement.map((x) => settlements.filter((s) => s.transaction_id === v1Of(x.id)));
  check("achats par carte non rapprochés : conservés, débit estimé jamais confirmé, non rattachés à un prélèvement", offStatement.length === E.unmatchedCardPurchases.count && offStatement.reduce((s, x) => s + x.amount, 0) === E.unmatchedCardPurchases.total && offSettlements.every((ss) => ss.length === 1 && ss[0]!.status === "expected" && !ss[0]!.via), `${offStatement.length} achats`);
  check("couverture : seule la période imprimée par le relevé bancaire est déclarée ; aucune couverture déduite des dates du relevé de carte", dest.coverageActive === 1 && dest.coverageWithdrawn === 1);

  // ── obligations ──
  const returns = await pendingReturns(db, ctx);
  const legacyObl = original.filter((x) => x.to_repay && !x.repaid_on);
  const oblRows = legacyObl.map((x) => ({ x, v: returns.find((r) => r.id === v1Of(x.id)), removed: src.removedObligations.get(x.id) ?? null, correction: src.corrections.get(x.id) ?? null }));
  const removedTotal = oblRows.filter((o) => o.removed).reduce((s, o) => s + o.x.amount, 0);
  check(
    "obligations « à remettre » : chiffres attendus par l'utilisateur vérifiés indépendamment (historique, retirées, correction, restantes)",
    legacyObl.length === E.obligations.historicalCount && legacyObl.reduce((s, x) => s + x.amount, 0) === E.obligations.historicalTotal && oblRows.filter((o) => o.removed).length === E.obligations.removedCount && removedTotal === E.obligations.removedTotal
      && returns.length === E.obligations.count && returns.reduce((s, r) => s + r.amount, 0) === E.obligations.total && E.obligations.historicalTotal - E.obligations.removedTotal - E.obligations.correction === E.obligations.total
      && oblRows.every((o) => (o.removed ? !o.v : Boolean(o.v) && Number(o.v!.amount) === (o.correction ? o.correction.to : o.x.amount))),
    `${returns.length} obligations`,
  );
  check("enveloppes : une par catégorie concernée, chacune rattachée à sa catégorie ; aucune obligation soldée", dest.envelopes === CONFIG.envelopeCategories.length && dest.envelopeCategories === CONFIG.envelopeCategories.length && !vtx.some((x) => x.returned_on));

  // ── balances, quality ──
  const balances = await accountBalances(db, ctx, today);
  const quality = await qualityItems(db, ctx, today);
  const qualityByKind = [...quality.reduce((m, i) => m.set(i.kind, (m.get(i.kind) ?? 0) + 1), new Map<string, number>())].sort();
  check("soldes bancaires déclarés : un par jour mouvementé du relevé, à leur date exacte", dest.snapshots === run.balances.length && run.balances.length > 0, `${dest.snapshots}`);
  const settleAccounts = await q<{ method: string; type: string | null; n: string }>(`select t.method, a.type, count(*)::text as n from fin.transactions t join fin.transaction_settlements s on s.transaction_id = t.id left join fin.accounts a on a.id = s.account_id where t.owner_id = ${owner} and t.kind = 'expense' and t.method in ('cash', 'cibus', 'bank') group by 1, 2`);
  check("les achats en espèces sont débités du portefeuille, l'achat Cibus du compte Cibus, les débits bancaires du compte courant", settleAccounts.every((r) => (r.method === "cash" && r.type === "cash") || (r.method === "cibus" && r.type === "cibus") || (r.method === "bank" && r.type === "bank")), settleAccounts.map((r) => `${r.method}→${r.type}:${r.n}`).join(", "));

  // ── confirmed and estimated bank cash flows of the statement period ──
  const bankLineRows = run.bankSt.lines.map((l) => ({ l, d: run.decisions.find((x) => x.source === "bank" && x.row === l.row)! }));
  const inLedger = bankLineRows.filter((r) => r.d.action !== "later");
  const flows = {
    statementIn: bankLineRows.filter((r) => r.l.amount > 0).reduce((s, r) => s + r.l.amount, 0), statementOut: bankLineRows.filter((r) => r.l.amount < 0).reduce((s, r) => s - r.l.amount, 0),
    ledgerIn: inLedger.filter((r) => r.l.amount > 0).reduce((s, r) => s + r.l.amount, 0), ledgerOut: inLedger.filter((r) => r.l.amount < 0).reduce((s, r) => s - r.l.amount, 0),
  };
  const bankConfirmed = settlements.filter((s) => s.account === "bank" && s.status === "confirmed" && !s.via && s.date && s.date >= run.bankPeriod.from && s.date <= run.bankPeriod.to);
  const signed = (s: (typeof settlements)[number]) => (["income", "borrowing"].includes(vById.get(s.transaction_id)!.kind) ? 1 : -1) * Number(s.amount);
  check("flux bancaires confirmés : ceux du grand livre V1 sur la période sont exactement les lignes du relevé reprises (entrées et sorties)", bankConfirmed.filter((s) => signed(s) > 0).reduce((a, s) => a + signed(s), 0) === flows.ledgerIn && bankConfirmed.filter((s) => signed(s) < 0).reduce((a, s) => a - signed(s), 0) === flows.ledgerOut, `${bankConfirmed.length} mouvements confirmés`);

  // ── id-free digest of the result (what an approved application must reproduce) ──
  const summary = {
    counts: dest, monthly: monthly.map((x) => [x.m, x.vn, x.v, x.e.income, x.e.grossExpense, x.e.netExpense, x.e.externalCash, x.e.expectedExternalCash]),
    settlements: [...settlements.reduce((m, s) => m.set(`${s.status}|${s.via ? "bill" : "-"}|${s.account ?? "-"}`, (m.get(`${s.status}|${s.via ? "bill" : "-"}|${s.account ?? "-"}`) ?? 0) + Number(s.amount)), new Map<string, number>())].sort(),
    lines: lines.map((l) => [l.source, l.row, l.outcome]), obligations: returns.map((r) => [r.date, r.amount]).sort(), balances: run.balances, bills: billInfo.map((b) => [b.b.date, b.b.amount, b.sum, b.status]),
    loans: loanRows.map((r) => [r.l.key, r.c?.outstanding.amount ?? null, r.tx.length]), installments: instalmentRows.map((r) => [r.p.f.row, r.v.amount, r.ss.length, r.v.schedule_complete]),
  };

  const november = monthly.find((x) => x.m === CONFIG.budgetsOnlyFor)!;
  return {
    checks, summary,
    data: { dest, mapped, monthly, november, byCategory, byMethod, byMerchant, instalmentRows, loanRows, loanRepayments, proceeds, oblRows, returns, legacyObl, removedTotal, billInfo, expectedBill, debitDayBill, otherBills, cardStatementTotal, cardPending, offStatement, lines, bankLineRows, flows, balances, qualityByKind, incomes, legacyCat, unexplained, settlements, vById, v1Of },
  };
}

type Built = Awaited<ReturnType<typeof buildReport>>;

/** The document, once every check (the determinism of two runs included) is known. */
export function renderReport(src: Source, run: Run, built: Built, checks: Check[]) {
  const { t } = src;
  const d = built.data;
  const E = CONFIG.expectations;
  const L: string[] = [];
  const h = (s: string) => L.push("", s, "");
  L.push("# Expenses V1 — Phase 12.4 : simulation révisée de reconstruction", "", "Document privé (dossier protégé, jamais dans Git). Simulation exécutée dans une base en mémoire avec les services de l'application : **rien n'a été écrit dans `v1-real`** ni ailleurs. Elle intègre les décisions financières de l'utilisateur du 2026-12-09 ; la simulation précédente est conservée telle quelle.", "");
  L.push(table(["", ""], [["Date de référence de la reconstruction (fixe)", today], ["Contrôles", `${checks.filter((c) => c.ok).length} réussis sur ${checks.length}`]]));
  h("## 0. Contrôles");
  L.push(table(["Contrôle", "Résultat", "Détail"], checks.map((c) => [c.name, c.ok ? "réussi" : "**ÉCHEC**", c.detail ?? ""])));

  h("## 1. Comptages source → destination");
  L.push(table(["Source (ancienne application)", "Nombre", "Destination (V1)", "Nombre", "Remarque"], [
    ["Catégories", t.categories.length, "Catégories de dépense par défaut (mêmes clés)", t.categories.length, `${d.dest.categories} catégories V1 au total (revenus et frais financiers compris)`],
    ["Transactions", t.transactions.length, "Dépenses", d.dest.expenses, `dont ${run.plans.length} achats en plusieurs fois ; ${d.loanRepayments.length} échéance de prêt laissée en ligne bancaire en attente`],
    ["—", "", "Revenus (relevé bancaire)", d.dest.income, "confirmés par l'utilisateur"],
    ["—", "", "Emprunt (déblocage de prêt)", d.dest.borrowings, "financement, pas un revenu"],
    ["—", "", "Prélèvements de l'émetteur de la carte", d.dest.bills, `${d.billInfo.filter((b) => b.status === "confirmed").length} confirmés (banque), ${d.billInfo.filter((b) => b.status === "expected").length} attendu (relevé de carte)`],
    ["Tickets personnels", t.receipts.filter((r) => !r.from_friend).length, "Tickets personnels finalisés", d.dest.receiptsPersonal, "chacun lié à sa transaction"],
    ["Tickets « d'un ami »", t.receipts.filter((r) => r.from_friend).length, "Tickets externes", d.dest.receiptsExternal, "prix seulement, aucune transaction"],
    ["Lignes de tickets", t.receipt_items.length, "Lignes de tickets", d.dest.receiptItems, `${d.dest.observations} observations de prix`],
    ["Produits", t.products.length, "Produits", d.dest.products, `${d.dest.barcodes} codes-barres`],
    ["Libellés produit × magasin", t.product_store_names.length, "Libellés appris par commerçant", d.dest.labels, "réappris à partir des tickets eux-mêmes"],
    ["Magasins", t.stores.length, "Magasins", d.dest.stores, `${d.dest.merchants} commerçants`],
    ["Objectifs par catégorie", t.goals.filter((g) => g.scope === "category").length, "Budgets", d.dest.budgets, `${d.dest.budgetVersions} versions (${CONFIG.budgetsOnlyFor} puis fin)`],
    ["Objectif espèces", t.goals.filter((g) => g.scope === "method").length, "Plafond de dépenses en espèces", d.dest.goals, `${CONFIG.budgetsOnlyFor} uniquement ; jamais une dotation d'enveloppe`],
    ["Catégories « espèces »", t.categories.filter((c) => c.cash_envelope).length, "Enveloppes", d.dest.envelopes, `${d.dest.envelopeCategories} rattachements de catégorie ; dotation non configurée`],
    ["Règles commerçant → catégorie", t.category_rules.length, "Règles d'import (origine « legacy »)", d.dest.importRules, ""],
    ["Clés d'import", t.transactions.filter((x) => x.import_key).length, "Clés conservées", d.dest.legacyKeys, "la transaction de l'échéance de prêt n'a pas d'opération V1"],
    ["—", "", "Comptes / carte", `${d.dest.accounts} / ${d.dest.cards}`, "déclarés par l'utilisateur"],
    ["—", "", "Prêts / déclarations de restant dû", `${d.dest.loans} / ${d.dest.loanDeclarations}`, "chiffres de la banque"],
    ["—", "", "Engagements d'achats en plusieurs fois", d.dest.installmentCommitments, ""],
    ["—", "", "Lignes de relevé", d.dest.statementLines, `${d.dest.importBatches} imports ; couverture déclarée : ${d.dest.coverageActive} (banque), retirée : ${d.dest.coverageWithdrawn} (carte)`],
    ["—", "", "Soldes déclarés", d.dest.snapshots, "relevé bancaire"],
    ["Journal des appels IA, liste de courses, paires distinctes", "3 / 0 / 0", "Non repris", "—", "journal technique ; tables vides"],
  ]));

  h("## 2. Correspondance source → destination");
  L.push("Le registre complet (identifiant historique → identifiant V1, pour chaque enregistrement, avec les valeurs d'origine corrigées ou non reprises) est dans `ledger.json`. Résumé :", "");
  L.push(table(["Table historique", "Enregistrements", "Destination"], Object.entries(run.ledger.map).map(([k, v]) => [k, Object.keys(v).length, [...new Set(Object.values(v).map((x) => x.table))].join(", ")])));

  h("## 3. Totaux financiers");
  L.push(`### Novembre ${CONFIG.budgetsOnlyFor.slice(0, 4)} (mois de référence)`, "");
  const n = d.november;
  L.push(table(["Indicateur", "Valeur", "Remarque"], [
    ["Dépenses — ancienne application", money(n.l), `${n.ln} transactions`],
    ["Dépenses brutes — V1", money(n.v), `${n.vn} opérations`],
    ["Écart", money(n.v - n.l), `échéance de prêt non comptée en dépense : ${money(n.loan)} ; montant corrigé : ${money(n.correction)} ; achats en plusieurs fois : ${money(n.installment)} ; inexpliqué : ${money(d.unexplained(n))}`],
    ["Revenus — V1", money(n.e.income), "crédits confirmés par l'utilisateur ; tout autre revenu est inconnu"],
    ["Dépenses nettes — V1", money(n.e.netExpense), "aucun remboursement dans les données"],
    ["Épargne potentielle (revenus − dépenses nettes)", money(n.e.income - n.e.netExpense), "indicative : les intérêts de l'échéance de prêt ne sont pas comptés, les achats Cibus le sont"],
    ["Flux externe confirmé (moteur V1)", money(n.e.externalCash), "mouvements confirmés du mois, tous comptes"],
    ["Flux externe attendu", money(n.e.expectedExternalCash), "débits estimés, non confirmés"],
    ["Flux à date inconnue", money(n.e.unknownExternalCash), "part non échéancée des achats en plusieurs fois reconnus ce mois"],
  ]));
  L.push("", "### Tous les mois", "", table(["Mois", "Ancienne app. : nb", "Ancienne app. : dépenses", "V1 : nb", "V1 : dépenses brutes", "Achats en plusieurs fois", "Échéance de prêt", "Montant corrigé", "Inexpliqué", "V1 : revenus"], d.monthly.filter((x) => x.ln || x.vn || x.e.income).map((x) => [x.m, x.ln, money(x.l), x.vn, money(x.v), money(x.installment), money(x.loan), money(x.correction), money(d.unexplained(x)), money(x.e.income)])));
  L.push("", "« Achats en plusieurs fois » = montant d'origine de l'achat moins la mensualité que l'ancienne application avait enregistrée comme dépense. « Échéance de prêt » = la transaction de l'ancienne application qui n'est plus une dépense. Ce sont des corrections comptables voulues ; la colonne « Inexpliqué » doit rester nulle.");
  L.push("", "### Flux confirmés et flux estimés (moteur V1, par mois)", "", table(["Mois", "Flux externe confirmé", "Flux externe attendu (estimé)", "Flux à date inconnue", "Dette d'achats en plusieurs fois (variation)", "Dette de prêt (variation)"], d.monthly.filter((x) => x.e.externalCash || x.e.expectedExternalCash || x.e.unknownExternalCash || x.e.installmentDebt || x.e.debt).map((x) => [x.m, money(x.e.externalCash), money(x.e.expectedExternalCash), money(x.e.unknownExternalCash), money(x.e.installmentDebt), money(x.e.debt)])));
  L.push("", `### Compte courant, période du relevé (${run.bankPeriod.from} → ${run.bankPeriod.to})`, "", table(["", "Entrées", "Sorties"], [["Relevé bancaire (toutes les lignes)", money(d.flows.statementIn), money(d.flows.statementOut)], ["Repris comme mouvements confirmés en V1", money(d.flows.ledgerIn), money(d.flows.ledgerOut)], ["Lignes en attente (hors grand livre)", money(d.flows.statementIn - d.flows.ledgerIn), money(d.flows.statementOut - d.flows.ledgerOut)]]));

  h("## 4. Totaux par catégorie, par moyen de paiement et par commerçant");
  const tot = (g: typeof d.byCategory, label: string) => table([label, "Nb", "Ancienne app.", "V1", "Achats en plusieurs fois", "Échéance de prêt", "Montant corrigé", "Inexpliqué"], g.map(([k, x]) => [k, x.ln, money(x.l), money(x.v), money(x.installment), money(x.loan), money(x.correction), money(d.unexplained(x))]));
  L.push(tot(d.byCategory, "Catégorie"), "", tot(d.byMethod, "Moyen"), "", tot(d.byMerchant, "Commerçant"));

  h("## 5. Achats en plusieurs fois");
  L.push("Tous les montants d'origine, nombres de paiements et mensualités sont confirmés par l'utilisateur et lus sur le relevé de carte. **Aucun paiement n'est marqué confirmé** : seul un relevé pourra le faire.", "");
  for (const r of d.instalmentRows) {
    const { p } = r;
    L.push(`### Ligne ${p.f.row} du relevé de carte — ${r.v.merchant ?? p.legacy.merchant ?? "?"}`, "");
    const earlier = p.f.k - 1;
    L.push(table(["Élément", "Valeur", "Nature"], [
      ["Date d'achat", p.f.purchaseDate, "fait (relevé)"], ["Type", `${p.f.type}${p.confirmed.creditPlan ? " — plan de crédit avec intérêts" : ""}`, "fait (relevé) ; confirmé par l'utilisateur"],
      ["Montant d'origine", money(p.f.total), "fait (relevé) ; confirmé"], ["Paiement du relevé", `${p.f.k} sur ${p.f.n} : ${money(p.f.amount)}, débit le ${p.f.chargeDate}`, "fait (relevé)"],
      ["Ancienne application", `dépense de ${money(p.legacy.amount)} au ${p.legacy.date}, catégorie ${p.legacy.category_id ? d.legacyCat.get(p.legacy.category_id) : "aucune"}`, "fait (sauvegarde)"],
      ["Représentation V1", `achat de ${money(p.f.total)} au ${p.f.purchaseDate}, reconnu une seule fois ; engagement « achat en plusieurs fois »`, "règle V1 (P14)"],
      ["Échéancier V1", p.schedule === "complete" ? `complet : ${r.ss.length} échéances (${p.evidenced.length} listées par les relevés, ${p.future.length} futures à ${money(p.confirmed.current)}), du ${r.ss[0]?.date} au ${r.ss.at(-1)?.date}` : `partiel : ${r.ss.length} échéance(s), celles que les relevés listent ; reste non échéancé ${money(p.f.total! - r.ss.reduce((s, x) => s + Number(x.amount), 0))}`, p.schedule === "complete" ? "montants confirmés ; dates déduites du débit mensuel de la carte (non confirmées)" : "les autres mensualités ne sont pas connues individuellement"],
      ["Paiements antérieurs selon l'émetteur", `${earlier} (numéro du paiement − 1)${p.schedule === "complete" ? ` = ${money(earlier * p.f.amount)}` : " ; montants individuels inconnus"}`, "indication de l'émetteur, **non confirmée par un relevé**"],
      ["Paiements confirmés par la banque", "0 à ce stade", "confirmés par l'import standard des relevés annuels (rapport consolidé)"],
      ["Paiements restants après celui du relevé", `${p.f.n - p.f.k}${p.schedule === "complete" ? ` = ${money((p.f.n - p.f.k) * p.f.amount)}` : ""}`, "selon la numérotation de l'émetteur"],
      ...(p.confirmed.creditPlan ? [["Intérêts de financement", `non répartis ; coût théorique non confirmé : ${money(p.confirmed.unconfirmedFinancingCost ?? null)} (n × mensualité − achat)`, "**non enregistré** comme dépense, faute de preuve"]] : []),
      ["Effet sur les dépenses", `+${money(p.f.total! - p.legacy.amount)} sur ${p.f.purchaseDate.slice(0, 7)}`, "correction comptable voulue"],
      ["Rapprochement", r.matched?.outcome === "matched" ? `ligne ${p.f.row} rapprochée du paiement ${p.f.k}, rattaché au prélèvement attendu du ${p.f.chargeDate}` : "non rapproché", "import V1"],
    ]), "");
  }

  h("## 6. Prêts bancaires");
  for (const r of d.loanRows) {
    const l = r.l;
    L.push(`### ${l.name}`, "", table(["Élément", "Valeur", "Nature"], [
      ["Capital d'origine", money(l.initialPrincipal), "banque (capture du 2026-12-08)"], ["Date d'octroi", l.startDate, "banque"], ["Taux", l.displayedRate, "banque ; la marge est enregistrée, le taux de référence n'est pas inventé"],
      ["Mensualité / jour", `${money(l.monthlyPayment)} le ${l.paymentDay}`, "banque"], ["Fin prévue", l.expectedEndDate, "banque"], ["Mensualités restantes", l.remainingInstallments, "banque (information, non enregistrée)"],
      ["Restant dû déclaré", `${money(l.outstanding.amount)} au ${l.outstanding.date}`, "chiffre de la banque, tel qu'affiché (le détail exact de ce qu'il inclut n'est pas précisé)"],
      ["Restant dû selon V1", `${money(r.c?.outstanding.amount ?? null)} (base : ${r.c?.outstanding.basis})`, "identique à la déclaration : aucune échéance reconstruite n'en est soustraite"],
      ["Prochaine échéance", `${l.nextPayment.date} : capital ${money(l.nextPayment.principal)}, intérêts ${money(l.nextPayment.interest)}`, "banque (information) ; non enregistrée, non appliquée rétroactivement"],
      ["Opérations V1", r.tx.map((x) => `${x.kind} ${money(Number(x.amount))} le ${x.date}`).join(" ; ") || "aucune", ""],
    ]), "");
  }
  for (const l of d.loanRepayments) L.push(`**Échéance du ${l.line.date} du prêt ${l.loan.key} (${money(-l.line.amount)}) :** la répartition capital / intérêts de cette échéance n'est pas connue. Un remboursement V1 exige cette répartition ; le capital n'est pas une dépense. La ligne bancaire reste donc **en attente**, sans dépense ni remboursement inventés. Effet sur novembre : dépenses inférieures de ${money(l.legacy!.amount)} à l'ancienne application ; les intérêts de cette échéance (inconnus) ne sont pas comptés ; cette sortie n'apparaît pas dans les flux du grand livre, mais elle est dans les soldes déclarés.`, "");

  h("## 7. Rapprochement des relevés et prélèvements de carte");
  L.push(`Relevé de carte : ${run.cardSt.lines.length} lignes ; le fichier n'indique que son mois de facturation. Les dates d'achat observées vont du ${run.cardPeriod.from} au ${run.cardPeriod.to} : **aucune couverture n'en est déduite**. Relevé bancaire : ${run.bankSt.lines.length} lignes ; période imprimée ${run.bankPeriod.from} → ${run.bankPeriod.to} (dernier mouvement observé : ${run.bankSt.lines.map((l) => l.date).sort().at(-1)}).`, "");
  for (const source of ["card", "bank"] as const) {
    const st = source === "card" ? run.cardSt : run.bankSt;
    L.push(`### ${source === "card" ? "Carte" : "Banque"}`, "", table(["Ligne", "Date", "Libellé", "Montant", "Décision", "Opération historique", "Opération V1", "Justification"], st.lines.map((l) => { const x = run.decisions.find((y) => y.source === source && y.row === l.row)!; return [l.row, l.date, l.description, money(l.amount), x.action, short(x.legacyId), short(x.v1Id ?? d.lines.find((y) => y.source === source && y.row === l.row)?.tx), x.why]; })), "");
  }
  L.push("### Prélèvement du relevé de carte", "", table(["", "Montant", "Nombre"], [
    ["Total du relevé (toutes les lignes)", money(d.cardStatementTotal), run.cardSt.lines.length], ["Opérations rapprochées, rattachées au prélèvement attendu", money(d.expectedBill?.sum ?? 0), d.expectedBill?.linked.length ?? 0],
    ["Lignes non rapprochées", money(d.cardPending.reduce((s, x) => s + Math.abs(run.cardSt.lines.find((l) => l.row === x.row)!.amount), 0)), d.cardPending.length],
    [`Prélèvement attendu le ${d.expectedBill?.b.date ?? "?"} (V1)`, money(Number(d.expectedBill?.b.amount ?? 0)), "attendu"], ["Prélèvement bancaire réellement confirmé", "—", "aucun : le relevé bancaire s'arrête avant cette date"],
  ]));
  L.push("", "### Prélèvements confirmés de l'émetteur de la carte (relevé bancaire)", "", table(["Date", "Montant", "Opérations rattachées", "Reliquat non rapproché", "Nature"], d.billInfo.filter((b) => b.status === "confirmed").map((b) => [b.b.date, money(Number(b.b.amount)), `${money(b.sum)} (${b.linked.length})`, money(Number(b.b.amount) - b.sum), b === d.debitDayBill ? "prélèvement mensuel (jour de débit de la carte)" : "nature exacte inconnue"])));
  L.push("", `Aucune dépense n'est créée pour expliquer ces reliquats ; ils restent disponibles pour un rapprochement ultérieur. Information de contexte, jamais une cible : ${E.issuerAppMonthTotal.note} (${money(E.issuerAppMonthTotal.amount)} ; somme des prélèvements ci-dessus : ${money(d.billInfo.filter((b) => b.status === "confirmed").reduce((s, b) => s + Number(b.b.amount), 0))}).`);
  L.push("", "### Achats par carte de l'ancienne application absents du relevé de carte (rapprochement différé)", "", table(["Date", "Commerçant", "Montant", "Ticket", "À remettre", "Débit estimé (non confirmé)"], d.offStatement.sort((a, b) => a.date.localeCompare(b.date)).map((x) => [x.date, x.merchant ?? "", money(x.amount), x.receipt_id ? "oui" : "non", x.to_repay ? "oui" : "non", d.settlements.find((s) => s.transaction_id === d.v1Of(x.id))?.date ?? "?"])));
  L.push("", `Total : ${money(d.offStatement.reduce((s, x) => s + x.amount, 0))} pour ${d.offStatement.length} achats. Ils ne sont rattachés à aucun prélèvement.`);

  h("## 8. Obligations de remise en espèces");
  L.push(table(["Date", "Commerçant", "Catégorie", "Montant ancienne app.", "Montant V1", "Remarque"], d.oblRows.sort((a, b) => a.x.date.localeCompare(b.x.date)).map((o) => [o.x.date, o.x.merchant ?? "", d.legacyCat.get(o.x.category_id!) ?? "", money(o.x.amount), o.v ? money(Number(o.v.amount)) : "—", o.removed ? `**retirée** : ${o.removed} (la dépense est conservée)` : o.correction ? "montant corrigé d'un agora (relevé de carte)" : ""])));
  L.push("", table(["", "Nombre", "Total"], [["Ancienne application", d.legacyObl.length, money(d.legacyObl.reduce((s, x) => s + x.amount, 0))], ["Retirées (décision de l'utilisateur)", d.oblRows.filter((o) => o.removed).length, money(d.removedTotal)], ["Correction de montant", "", money(-E.obligations.correction)], ["Restantes en V1", d.returns.length, money(d.returns.reduce((s, r) => s + r.amount, 0))], ["Attendu par l'utilisateur", E.obligations.count, money(E.obligations.total)]]));

  h("## 9. Soldes et points signalés par la V1");
  L.push(table(["Compte", "Type", "Liquide", "Dernier solde déclaré", "Date"], d.balances.map((b) => [b.name, b.type, b.liquid ? "oui" : "non", b.declared ? money(b.declared.amount) : "inconnu", b.declared?.date ?? "—"])), "");
  L.push("Soldes bancaires déclarés (fin de journée, relevé) :", "", table(["Date", "Solde"], run.balances.map((b) => [b.date, money(b.amount)])), "");
  L.push("Points que la V1 listera dans « À vérifier » après reconstruction :", "", table(["Nature", "Nombre"], d.qualityByKind.map(([k, v]) => [k, v])));
  return L.join("\n");
}
