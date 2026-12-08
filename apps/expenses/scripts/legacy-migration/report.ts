/**
 * The private dry-run report of the one-time legacy migration: what the
 * reconstruction produced (read back through the application's own engines)
 * against the legacy source, with every difference explained or flagged.
 * Written to the protected folder only; the caller prints pass / fail.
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
const table = (head: string[], rows: (string | number)[][]) => [`| ${head.join(" | ")} |`, `|${head.map(() => "---").join("|")}|`, ...rows.map((r) => `| ${r.map((c) => String(c).replace(/\|/g, "\\|").replace(/\n/g, " ")).join(" | ")} |`)].join("\n");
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

export async function buildReport(db: FinDb, ctx: Ctx, src: Source, run: Run, opts: { installmentObligations: "attach" | "omit" }) {
  const q = async <T extends Row = Row>(text: string): Promise<T[]> => ((await db.execute(sql.raw(text))) as unknown as { rows: T[] }).rows;
  const { t } = src;
  const checks: Check[] = [];
  const check = (name: string, ok: boolean, detail = "") => checks.push({ name, ok, detail });
  const v1Of = (legacyId: string) => run.core.v1Tx.get(legacyId) ?? null;
  const legacyCat = new Map(t.categories.map((c) => [c.id, c.key ?? "?"]));
  const rebuilt = run.plans.filter((p) => p.rebuild);
  const rebuiltByLegacy = new Map(rebuilt.map((p) => [p.legacy!.id, p]));
  const owner = `'${ctx.ownerId.replace(/'/g, "")}'`;

  // ── destination, read back ──
  const vtx = await q<{ id: string; kind: string; date: string; amount: string; method: string | null; merchant: string | null; envelope_id: string | null; returned_on: string | null; commitment_type: string | null; receipt_id: string | null; note: string | null }>(
    `select t.id, t.kind, t.date::text as date, t.amount::text as amount, t.method, m.name as merchant, t.envelope_id, t.returned_on::text as returned_on, t.commitment_type, t.receipt_id, t.note from fin.transactions t left join fin.merchants m on m.id = t.merchant_id where t.owner_id = ${owner}`,
  );
  const vById = new Map(vtx.map((x) => [x.id, x]));
  const valloc = await q<{ transaction_id: string; key: string | null; amount: string }>(`select a.transaction_id, c.default_key as key, a.amount::text as amount from fin.transaction_allocations a left join fin.categories c on c.id = a.category_id where a.owner_id = ${owner}`);
  const catOfV1 = new Map<string, Set<string>>();
  for (const a of valloc) catOfV1.set(a.transaction_id, (catOfV1.get(a.transaction_id) ?? new Set()).add(a.key ?? "∅"));
  const settlements = await q<{ id: string; transaction_id: string; date: string | null; amount: string; status: string; via: string | null }>(`select id, transaction_id, date::text as date, amount::text as amount, status, via_card_bill_id as via from fin.transaction_settlements where owner_id = ${owner}`);

  // ── 1. counts ──
  const count = async (table: string, where = "true") => Number((await q<{ n: string }>(`select count(*)::text as n from ${table} where owner_id = ${owner} and ${where}`))[0]!.n);
  const dest = {
    categories: await count("fin.categories"), accounts: await count("fin.accounts"), cards: await count("fin.cards"), merchants: await count("fin.merchants"), stores: await count("fin.stores"),
    products: await count("fin.products"), barcodes: await count("fin.product_barcodes"), labels: await count("fin.product_labels"), receiptsPersonal: await count("fin.receipts", "kind = 'personal'"),
    receiptsExternal: await count("fin.receipts", "kind = 'external'"), receiptItems: await count("fin.receipt_items"), observations: await count("fin.price_observations"),
    expenses: await count("fin.transactions", "kind = 'expense'"), income: await count("fin.transactions", "kind = 'income'"), bills: await count("fin.transactions", "kind = 'card_settlement'"),
    allocations: await count("fin.transaction_allocations"), settlements: await count("fin.transaction_settlements"), commitments: await count("fin.commitments"), envelopes: await count("fin.envelopes"),
    budgets: await count("fin.budgets"), budgetVersions: await count("fin.budget_versions"), goals: await count("fin.goals"), snapshots: await count("fin.balance_snapshots"), importBatches: await count("fin.import_batches"),
    statementLines: await count("fin.statement_lines"), importRules: await count("fin.import_rules"), coverage: await count("fin.coverage_periods"), closings: await count("fin.month_closings"), reports: await count("fin.report_versions"),
    emailRecipients: await count("fin.email_recipients"), jobs: await count("fin.jobs"), audit: await count("fin.audit_log"),
  };
  const foreign = Number((await q<{ n: string }>(`select coalesce(sum((xpath('/row/c/text()', query_to_xml(format('select count(*) as c from fin.%I where owner_id <> ${owner.replace(/'/g, "''")}', table_name), false, true, '')))[1]::text::bigint), 0)::text as n from information_schema.tables where table_schema = 'fin' and table_type = 'BASE TABLE'`))[0]!.n);
  check("toutes les lignes V1 appartiennent au propriétaire de destination", foreign === 0, `${foreign} ligne(s) d'un autre propriétaire`);
  check("aucune clôture, aucun rapport, aucun destinataire d'e-mail, aucune tâche créés", dest.closings === 0 && dest.reports === 0 && dest.emailRecipients === 0 && dest.jobs === 0);
  const origins = await q<{ origin: string; n: string }>(`select origin, count(*)::text as n from fin.audit_log where owner_id = ${owner} group by 1 order by 1`);
  check("journal d'audit : origines « restore » et « import » uniquement", origins.every((o) => o.origin === "restore" || o.origin === "import"), origins.map((o) => `${o.origin}=${o.n}`).join(", "));

  // ── transactions one to one ──
  const mapped = t.transactions.map((x) => ({ x, v: v1Of(x.id) ? vById.get(v1Of(x.id)!) : undefined }));
  check("chaque transaction historique a exactement une opération V1", mapped.every((m) => m.v) && new Set(mapped.map((m) => m.v?.id)).size === t.transactions.length && dest.expenses === t.transactions.length, `${dest.expenses} dépenses V1 pour ${t.transactions.length} transactions historiques`);
  const plain = mapped.filter((m) => !rebuiltByLegacy.has(m.x.id));
  const bad = plain.filter((m) => !m.v || Number(m.v.amount) !== m.x.amount || m.v.date !== m.x.date || m.v.method !== m.x.method);
  check("hors achats en plusieurs fois : montant, date d'achat et moyen de paiement identiques", bad.length === 0, `${bad.length} écart(s)`);
  const badCat = mapped.filter((m) => m.v && [...(catOfV1.get(m.v.id) ?? [])].join() !== (m.x.category_id ? legacyCat.get(m.x.category_id)! : "∅"));
  check("catégorie identique pour chaque transaction (sans catégorie = sans catégorie)", badCat.length === 0, `${badCat.length} écart(s)`);
  const badInst = rebuilt.filter((p) => { const v = vById.get(v1Of(p.legacy!.id)!); return !v || Number(v.amount) !== p.f.total || v.date !== p.f.purchaseDate || v.commitment_type !== "installment"; });
  check("achats en plusieurs fois reconstruits : montant d'origine, date d'achat, engagement", badInst.length === 0);

  const settleAccounts = await q<{ method: string; type: string | null; n: string }>(`select t.method, a.type, count(*)::text as n from fin.transactions t join fin.transaction_settlements s on s.transaction_id = t.id left join fin.accounts a on a.id = s.account_id where t.owner_id = ${owner} and t.kind = 'expense' and t.method in ('cash', 'cibus', 'bank') group by 1, 2`);
  check("les achats en espèces sont débités du portefeuille, l'achat Cibus du compte Cibus, les débits bancaires du compte courant", settleAccounts.every((r) => (r.method === "cash" && r.type === "cash") || (r.method === "cibus" && r.type === "cibus") || (r.method === "bank" && r.type === "bank")), settleAccounts.map((r) => `${r.method}→${r.type}:${r.n}`).join(", "));

  // ── receipts ──
  const vReceipts = await q<{ id: string; client_key: string; kind: string; status: string; tx: string | null; amount: string | null }>(`select r.id, r.client_key::text as client_key, r.kind, r.status, t.id as tx, t.amount::text as amount from fin.receipts r left join fin.transactions t on t.receipt_id = r.id where r.owner_id = ${owner}`);
  const vrByLegacy = new Map(vReceipts.map((r) => [r.client_key, r]));
  const txByReceipt = new Map(t.transactions.filter((x) => x.receipt_id).map((x) => [x.receipt_id!, x]));
  const receiptBad = t.receipts.filter((r) => { const v = vrByLegacy.get(r.id); const lt = txByReceipt.get(r.id); return !v || v.status !== "final" || v.kind !== (r.from_friend ? "external" : "personal") || (r.from_friend ? v.tx !== null : !lt || Number(v.amount) !== lt.amount); });
  check("tickets : 1 pour 1, finalisés ; personnel = une transaction du montant historique ; externe = aucune transaction", receiptBad.length === 0 && vReceipts.length === t.receipts.length, `${receiptBad.length} écart(s)`);
  const vItems = await q<{ receipt: string; position: number; paid: string | null; label: string }>(`select r.client_key::text as receipt, i.position, i.paid::text as paid, i.label from fin.receipt_items i join fin.receipts r on r.id = i.receipt_id where i.owner_id = ${owner}`);
  const paidOf = new Map(vItems.map((i) => [`${i.receipt}|${i.position}`, i]));
  const itemsByReceipt = new Map<string, typeof t.receipt_items>();
  for (const i of t.receipt_items) itemsByReceipt.set(i.receipt_id, [...(itemsByReceipt.get(i.receipt_id) ?? []), i]);
  let itemBad = 0;
  for (const [rid, items] of itemsByReceipt) items.sort((a, b) => a.position - b.position).forEach((i, idx) => { const v = paidOf.get(`${rid}|${idx}`) ?? paidOf.get(`${rid}|${i.position}`); if (!v || Number(v.paid) !== Math.round((i.quantity_milli * i.unit_price) / 1000) - i.discount + i.deposit) itemBad++; });
  check("lignes de tickets : même nombre, montant payé de chaque ligne identique", itemBad === 0 && vItems.length === t.receipt_items.length, `${itemBad} écart(s), ${vItems.length} lignes`);
  check("observations de prix : une par ligne de ticket finalisé", dest.observations === t.receipt_items.length, `${dest.observations}`);
  check("produits et codes-barres : 1 pour 1", dest.products === t.products.length && dest.barcodes === t.products.filter((p) => p.barcode).length);

  // ── 3. monthly totals: legacy, V1 (SQL), V1 (engine) ──
  const allMonths = months([...t.transactions.map((x) => x.date.slice(0, 7))].sort()[0]!, today.slice(0, 7));
  const engine = new Map<string, ReturnType<typeof totals>>();
  for (const m of allMonths) engine.set(m, totals((await postingsForRange(db, ctx, monthStart(m), monthEnd(m))).postings));
  const monthly = allMonths.map((m) => {
    const L = t.transactions.filter((x) => x.date.startsWith(m));
    const V = vtx.filter((x) => x.kind === "expense" && x.date.startsWith(m));
    const corr = rebuilt.filter((p) => p.f.purchaseDate.startsWith(m)).reduce((s, p) => s + p.f.total! - p.f.amount, 0);
    const l = L.reduce((s, x) => s + x.amount, 0);
    const v = V.reduce((s, x) => s + Number(x.amount), 0);
    return { m, ln: L.length, l, vn: V.length, v, corr, unexplained: v - l - corr, e: engine.get(m)! };
  });
  check("totaux mensuels : V1 − ancienne application = correction des achats en plusieurs fois, au centime", monthly.every((x) => x.unexplained === 0 && x.ln === x.vn));
  check("le moteur comptable V1 donne les mêmes dépenses brutes mensuelles que la lecture directe", monthly.every((x) => x.e.grossExpense === x.v), monthly.filter((x) => x.e.grossExpense !== x.v).map((x) => x.m).join(", "));

  // ── 4. category / method / merchant totals ──
  const group = <K extends string>(keyL: (x: (typeof t.transactions)[number]) => K) => {
    const m = new Map<string, { ln: number; l: number; v: number; corr: number }>();
    for (const { x, v } of mapped) {
      const g = m.get(keyL(x)) ?? { ln: 0, l: 0, v: 0, corr: 0 };
      g.ln++; g.l += x.amount; g.v += Number(v?.amount ?? 0);
      const p = rebuiltByLegacy.get(x.id);
      if (p) g.corr += p.f.total! - p.f.amount;
      m.set(keyL(x), g);
    }
    return [...m.entries()].sort((a, b) => b[1].v - a[1].v);
  };
  const byCategory = group((x) => (x.category_id ? legacyCat.get(x.category_id)! : "(sans catégorie)"));
  const byMethod = group((x) => x.method);
  const byMerchant = group((x) => x.merchant?.trim() || "(sans commerçant)");
  check("totaux par catégorie, par moyen et par commerçant : écart = correction des achats en plusieurs fois", [byCategory, byMethod, byMerchant].every((g) => g.every(([, x]) => x.v - x.l - x.corr === 0)));

  // ── 5. instalments ──
  const commitments = (await listCommitments(db, ctx, today)).commitments;
  const instalmentRows = run.plans.map((p) => {
    const vid = p.legacy ? v1Of(p.legacy.id) : null;
    const ss = settlements.filter((s) => s.transaction_id === vid).sort((a, b) => (a.date ?? "").localeCompare(b.date ?? ""));
    return { p, vid, ss, confirmed: ss.filter((s) => s.status === "confirmed"), expected: ss.filter((s) => s.status === "expected") };
  });
  check("achats en plusieurs fois : la somme de l'échéancier égale le montant de l'achat, le paiement du relevé est à sa place", instalmentRows.filter((r) => r.p.rebuild).every((r) => r.ss.reduce((s, x) => s + Number(x.amount), 0) === r.p.f.total && Number(r.ss[r.p.f.k - 1]?.amount) === r.p.f.amount && r.ss[r.p.f.k - 1]?.date === r.p.f.chargeDate && r.ss.length === r.p.f.n));

  // ── 6. statements ──
  const lines = await q<{ source: string; row: number; outcome: string; amount: string; date: string; description: string; tx: string | null }>(
    `select b.source_kind as source, l.row_index as row, l.outcome, l.amount::text as amount, l.date::text as date, l.description, l.transaction_id as tx from fin.statement_lines l join fin.import_batches b on b.id = l.batch_id where l.owner_id = ${owner} order by 1, 2`,
  );
  check("lignes de relevé conservées : toutes celles des deux fichiers", lines.length === run.cardSt.lines.length + run.bankSt.lines.length, `${lines.length}`);
  const usedTwice = run.decisions.filter((d) => d.action === "match").map((d) => d.v1Id).filter((id, i, a) => a.indexOf(id) !== i);
  check("aucune opération rapprochée de deux lignes de relevé", usedTwice.length === 0);
  const bills = vtx.filter((x) => x.kind === "card_settlement").sort((a, b) => a.date.localeCompare(b.date));
  const billInfo = bills.map((b) => { const linked = settlements.filter((s) => s.via === b.id); return { b, linked, sum: linked.reduce((s, x) => s + Number(x.amount), 0), status: settlements.find((s) => s.transaction_id === b.id)?.status ?? "?" }; });
  const cardStatementTotal = run.cardSt.lines.reduce((s, l) => s - l.amount, 0);
  const manualCard = t.transactions.filter((x) => x.method === "card" && !x.import_key);
  const matchedLegacy = new Set(run.cardMatches.filter((m) => m.legacy).map((m) => m.legacy!.id));
  const offStatement = manualCard.filter((x) => !matchedLegacy.has(x.id));
  const twins = run.cardMatches.filter((m) => m.twins.length);

  // ── 7. obligations ──
  const returns = await pendingReturns(db, ctx);
  const legacyObl = t.transactions.filter((x) => x.to_repay && !x.repaid_on);
  const oblRows = legacyObl.map((x) => { const v = returns.find((r) => r.id === v1Of(x.id)); return { x, v, plan: rebuiltByLegacy.get(x.id) ?? null }; });
  const expectedObl = opts.installmentObligations === "attach" ? legacyObl.length : legacyObl.filter((x) => !rebuiltByLegacy.has(x.id)).length;
  check(`obligations « à remettre » : ${legacyObl.length} dans l'ancienne application, toutes non soldées ; ${expectedObl} visibles en V1 (option « ${opts.installmentObligations} »)`, returns.length === expectedObl && oblRows.filter((o) => o.v).every((o) => Number(o.v!.amount) === (o.plan ? o.plan.f.total : o.x.amount)), `${returns.length} en V1`);

  // ── balances, quality ──
  const balances = await accountBalances(db, ctx, today);
  const quality = await qualityItems(db, ctx, today);
  const qualityByKind = [...quality.reduce((m, i) => m.set(i.kind, (m.get(i.kind) ?? 0) + 1), new Map<string, number>())].sort();
  check("soldes bancaires déclarés : un par jour mouvementé du relevé", dest.snapshots === run.balances.length && run.balances.length > 0, `${dest.snapshots}`);

  // ── id-free digest of the result (what an approved application must reproduce) ──
  const summary = {
    counts: dest, monthly: monthly.map((x) => [x.m, x.vn, x.v, x.e.income, x.e.grossExpense, x.e.netExpense]),
    settlements: [...settlements.reduce((m, s) => m.set(`${s.status}|${s.via ? "bill" : "-"}`, (m.get(`${s.status}|${s.via ? "bill" : "-"}`) ?? 0) + Number(s.amount)), new Map<string, number>())].sort(),
    lines: lines.map((l) => [l.source, l.row, l.outcome]), obligations: returns.map((r) => [r.date, r.amount]).sort(), balances: run.balances, bills: billInfo.map((b) => [b.b.date, b.b.amount, b.sum, b.status]),
  };

  // ── the document ──
  const L: string[] = [];
  const h = (s: string) => L.push("", s, "");
  L.push("# Expenses V1 — Phase 12.4 : simulation de reconstruction", "", "Document privé (dossier protégé, jamais dans Git). Simulation exécutée dans une base en mémoire avec les services de l'application : **rien n'a été écrit dans `v1-real`** ni ailleurs.", "");
  L.push(table(["", ""], [["Date de référence de la simulation", today], ["Option obligations sur achat en plusieurs fois", opts.installmentObligations], ["Contrôles", `${checks.filter((c) => c.ok).length} réussis sur ${checks.length}`]]));
  h("## 0. Contrôles");
  L.push(table(["Contrôle", "Résultat", "Détail"], checks.map((c) => [c.name, c.ok ? "réussi" : "**ÉCHEC**", c.detail ?? ""])));

  h("## 1. Comptages source → destination");
  L.push(table(["Source (ancienne application)", "Nombre", "Destination (V1)", "Nombre", "Remarque"], [
    ["Catégories", t.categories.length, "Catégories de dépense par défaut (mêmes clés)", t.categories.length, `${dest.categories} catégories V1 au total (revenus et frais financiers compris)`],
    ["Transactions", t.transactions.length, "Dépenses", dest.expenses, `dont ${rebuilt.length} achats en plusieurs fois reconstruits`],
    ["—", "", "Revenus (relevé bancaire)", dest.income, "proposés d'après les libellés de la banque"],
    ["—", "", "Relevés de carte (prélèvements)", dest.bills, "un confirmé (banque), un attendu (relevé de carte)"],
    ["Tickets personnels", t.receipts.filter((r) => !r.from_friend).length, "Tickets personnels finalisés", dest.receiptsPersonal, "chacun lié à sa transaction"],
    ["Tickets « d'un ami »", t.receipts.filter((r) => r.from_friend).length, "Tickets externes", dest.receiptsExternal, "prix seulement, aucune transaction"],
    ["Lignes de tickets", t.receipt_items.length, "Lignes de tickets", dest.receiptItems, `${dest.observations} observations de prix`],
    ["Produits", t.products.length, "Produits", dest.products, `${dest.barcodes} codes-barres`],
    ["Libellés produit × magasin", t.product_store_names.length, "Libellés appris par commerçant", dest.labels, "réappris à partir des tickets eux-mêmes"],
    ["Magasins", t.stores.length, "Magasins", dest.stores, `${dest.merchants} commerçants (magasins + commerçants des transactions)`],
    ["Objectifs par catégorie", t.goals.filter((g) => g.scope === "category").length, "Budgets", dest.budgets, `${dest.budgetVersions} versions (${CONFIG.budgetsOnlyFor} puis fin)`],
    ["Objectif espèces", t.goals.filter((g) => g.scope === "method").length, "Plafond de dépenses en espèces", dest.goals, `${CONFIG.budgetsOnlyFor} uniquement`],
    ["Catégories « espèces » + obligations", t.categories.filter((c) => c.cash_envelope).length, "Enveloppes", dest.envelopes, "dotation 0 à définir par vous"],
    ["Règles commerçant → catégorie", t.category_rules.length, "Règles d'import (origine « legacy »)", dest.importRules, ""],
    ["Clés d'import (transactions importées)", t.transactions.filter((x) => x.import_key).length, "Clés conservées", (await count("fin.transactions", "legacy_import_key is not null")), ""],
    ["—", "", "Comptes / carte", `${dest.accounts} / ${dest.cards}`, "déclarés par vous"],
    ["—", "", "Lignes de relevé", dest.statementLines, `${dest.importBatches} imports, ${dest.coverage} périodes de couverture`],
    ["—", "", "Soldes déclarés", dest.snapshots, "relevé bancaire"],
    ["—", "", "Engagements (achats en plusieurs fois)", dest.commitments, ""],
    ["Journal des appels IA, liste de courses, paires distinctes", "3 / 0 / 0", "Non repris", "—", "journal technique ; tables vides"],
  ]));

  h("## 2. Correspondance source → destination");
  L.push("Le registre complet (identifiant historique → identifiant V1, pour chaque enregistrement) est dans `ledger.json`, à côté de ce rapport. Résumé :", "");
  L.push(table(["Table historique", "Enregistrements", "Destination"], Object.entries(run.ledger.map).map(([k, v]) => [k, Object.keys(v).length, [...new Set(Object.values(v).map((x) => x.table))].join(", ")])));

  h("## 3. Totaux mensuels avant / après");
  L.push(table(["Mois", "Ancienne app. : nb", "Ancienne app. : dépenses", "V1 : nb", "V1 : dépenses brutes", "Correction achats en plusieurs fois", "Écart inexpliqué", "V1 : revenus", "V1 : dépenses nettes"], monthly.filter((x) => x.ln || x.vn || x.e.income).map((x) => [x.m, x.ln, money(x.l), x.vn, money(x.v), money(x.corr), money(x.unexplained), money(x.e.income), money(x.e.netExpense)])));
  L.push("", "« Correction » = pour chaque achat en plusieurs fois reconstruit, montant d'origine de l'achat moins la mensualité que l'ancienne application avait enregistrée comme dépense à la date d'achat. C'est une correction comptable voulue, pas une perte ni un doublon.");
  L.push("", "Flux et dette selon le moteur V1 :", "", table(["Mois", "Flux externe confirmé", "Flux externe attendu", "Flux à date inconnue", "Dette d'achats en plusieurs fois (variation)"], monthly.filter((x) => x.e.externalCash || x.e.expectedExternalCash || x.e.unknownExternalCash || x.e.installmentDebt).map((x) => [x.m, money(x.e.externalCash), money(x.e.expectedExternalCash), money(x.e.unknownExternalCash), money(x.e.installmentDebt)])));

  h("## 4. Totaux par catégorie, par moyen de paiement et par commerçant");
  const tot = (g: ReturnType<typeof group>, label: string) => table([label, "Nb", "Ancienne app.", "V1", "Correction achats en plusieurs fois", "Écart inexpliqué"], g.map(([k, x]) => [k, x.ln, money(x.l), money(x.v), money(x.corr), money(x.v - x.l - x.corr)]));
  L.push(tot(byCategory, "Catégorie"), "", tot(byMethod, "Moyen"), "", tot(byMerchant, "Commerçant"));

  h("## 5. Achats en plusieurs fois");
  for (const r of instalmentRows) {
    const { p } = r;
    const v = r.vid ? vById.get(r.vid) : undefined;
    L.push(`### Ligne ${p.f.row} du relevé de carte — ${v?.merchant ?? p.legacy?.merchant ?? "?"} — ${p.rebuild ? "reconstruit" : "**non reconstruit**"}`, "");
    L.push(table(["Élément", "Valeur", "Nature"], [
      ["Date d'achat", p.f.purchaseDate, "fait (relevé)"], ["Type", p.f.type, "fait (relevé)"], ["Montant d'origine", money(p.f.total), "fait (relevé)"], ["Paiement", `${p.f.k} sur ${p.f.n}, ${money(p.f.amount)}, débité le ${p.f.chargeDate}`, "fait (relevé)"],
      ["Ancienne application", p.legacy ? `dépense de ${money(p.legacy.amount)} au ${p.legacy.date}, catégorie ${p.legacy.category_id ? legacyCat.get(p.legacy.category_id) : "aucune"}${p.legacy.to_repay ? ", « à remettre »" : ""}` : "aucune opération", "fait (sauvegarde)"],
      ...(p.rebuild ? [
        ["Premier paiement", `${money(p.firstAmount)} le ${p.firstDebit}`, p.firstAmount === p.f.amount ? "déduit : paiements égaux, total exact" : "déduit : le premier paiement porte le reste (convention de l'émetteur)"],
        ["Paiements déjà débités", `${r.confirmed.length} (${money(r.confirmed.reduce((s, x) => s + Number(x.amount), 0))}), dates : ${r.confirmed.map((x) => x.date).join(", ") || "—"}`, "déduit : l'émetteur numérote ce paiement, échéances mensuelles"],
        ["Paiements à venir", `${r.expected.length} (${money(r.expected.reduce((s, x) => s + Number(x.amount), 0))}), dates : ${r.expected.map((x) => x.date).join(", ") || "—"}`, "déduit"],
        ["Représentation V1", `dépense de ${money(p.f.total)} au ${p.f.purchaseDate}, reconnue une seule fois ; engagement « achat en plusieurs fois »`, "règle V1 (P14)"],
        ["Effet sur les dépenses", `+${money(p.f.total! - p.f.amount)} sur ${p.f.purchaseDate.slice(0, 7)}`, "correction comptable"],
      ] : [["Pourquoi non reconstruit", p.reasons.join(" ; "), "ambiguïté"], ["Représentation V1 retenue", `dépense de ${money(p.legacy?.amount)} au ${p.legacy?.date} (forme de l'ancienne application), débit attendu le ${p.f.chargeDate} ; ligne de relevé laissée en attente`, "à décider"], ["Écart paiements × nombre − montant d'origine", money(p.f.total !== null ? p.f.amount * p.f.n - p.f.total : null), "calcul (intérêts probables, non établis)"]]),
    ]), "");
  }
  L.push("Engagements V1 créés :", "", table(["Nom", "Type", "Reste dû selon V1"], commitments.map((c) => [c.name, c.type, money((c.outstanding as unknown as { amount?: number | null }).amount ?? null)])));

  h("## 6. Rapprochement des relevés");
  L.push(`Relevé de carte : ${run.cardSt.lines.length} lignes, période de couverture déclarée ${run.cardPeriod.from} → ${run.cardPeriod.to} (plage des dates d'achat du fichier, hors mensualités). Relevé bancaire : ${run.bankSt.lines.length} lignes, période ${run.bankPeriod.from} → ${run.bankPeriod.to} (indiquée par le fichier).`, "");
  for (const source of ["card", "bank"] as const) {
    const st = source === "card" ? run.cardSt : run.bankSt;
    L.push(`### ${source === "card" ? "Carte" : "Banque"}`, "", table(["Ligne", "Date", "Libellé", "Montant", "Décision", "Opération historique", "Opération V1", "Justification"], st.lines.map((l) => { const d = run.decisions.find((x) => x.source === source && x.row === l.row)!; return [l.row, l.date, l.description, money(l.amount), d.action, short(d.legacyId), short(d.v1Id ?? lines.find((x) => x.source === source && x.row === l.row)?.tx), d.why]; })), "");
  }
  L.push("### Relevés de carte (prélèvements) créés", "", table(["Date", "État", "Montant", "Dont opérations rattachées", "Reste non expliqué"], billInfo.map((b) => [b.b.date, b.status, money(Number(b.b.amount)), `${money(b.sum)} (${b.linked.length})`, money(Number(b.b.amount) - b.sum)])));
  L.push("", `Total des ${run.cardSt.lines.length} lignes du relevé de carte : ${money(cardStatementTotal)}.`);
  L.push("", "### Achats par carte de l'ancienne application absents du relevé de carte", "", table(["Date", "Commerçant", "Montant", "Ticket", "À remettre"], offStatement.sort((a, b) => a.date.localeCompare(b.date)).map((x) => [x.date, x.merchant ?? "", money(x.amount), x.receipt_id ? "oui" : "non", x.to_repay ? "oui" : "non"])));
  L.push("", "### Doublons possibles (même jour, même montant)", "", table(["Ligne de relevé", "Date", "Montant", "Opération rapprochée", "Autre(s) opération(s) identique(s)"], twins.map((m) => [m.line.row, m.line.date, money(m.line.amount), short(m.legacy?.id), m.twins.map((x) => `${short(x.id)} (${x.method}${x.to_repay ? ", à remettre" : ""})`).join(", ")])));

  h("## 7. Obligations de remise en espèces");
  L.push(table(["Date", "Commerçant", "Catégorie", "Montant ancienne app.", "Montant V1", "Remarque"], oblRows.sort((a, b) => a.x.date.localeCompare(b.x.date)).map((o) => [o.x.date, o.x.merchant ?? "", legacyCat.get(o.x.category_id!) ?? "", money(o.x.amount), o.v ? money(Number(o.v.amount)) : "non visible en V1", o.plan ? "achat en plusieurs fois : l'ancienne app. ne portait qu'une mensualité — **à décider**" : !CONFIG.envelopeNames[legacyCat.get(o.x.category_id!)!] ? "" : t.categories.find((c) => c.id === o.x.category_id)?.cash_envelope ? "" : "catégorie non « espèces » : enveloppe sans catégorie rattachée"])));
  L.push("", table(["", "Nombre", "Total"], [["Ancienne application", legacyObl.length, money(legacyObl.reduce((s, x) => s + x.amount, 0))], ["V1 (cette simulation)", returns.length, money(returns.reduce((s, r) => s + r.amount, 0))]]));

  h("## 8. Soldes et points signalés par la V1");
  L.push(table(["Compte", "Type", "Liquide", "Dernier solde déclaré", "Date"], balances.map((b) => [b.name, b.type, b.liquid ? "oui" : "non", b.declared ? money(b.declared.amount) : "inconnu", b.declared?.date ?? "—"])), "");
  L.push("Soldes bancaires déclarés (fin de journée, relevé) :", "", table(["Date", "Solde"], run.balances.map((b) => [b.date, money(b.amount)])), "");
  L.push("Points que la V1 listera dans « À vérifier » après reconstruction :", "", table(["Nature", "Nombre"], qualityByKind.map(([k, n]) => [k, n])));

  return { markdown: L.join("\n"), checks, summary, data: { monthly, byCategory, byMethod, byMerchant, instalmentRows, oblRows, billInfo, offStatement, twins, balances, qualityByKind, dest, legacyObl, returns, cardStatementTotal } };
}
