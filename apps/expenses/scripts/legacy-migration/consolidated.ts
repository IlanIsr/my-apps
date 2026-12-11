/**
 * Consolidated verification of the simulation (DECISIONS D-040): the reconstruction of the legacy data, then the
 * two annual statements imported and reconciled by the standard V1 services — read back through the application's
 * own engines and checked against the statements themselves. Private report (amounts) for the protected folder
 * only; the caller prints pass / fail.
 */
import { sql } from "drizzle-orm";

import { totals } from "@/domain/accounting";
import { monthEnd, monthStart } from "@/domain/dates";
import { accountBalances } from "@/server/balances";
import { listCommitments } from "@/server/commitments";
import type { Ctx, FinDb } from "@/server/core";
import { coverageInputs } from "@/server/imports";
import { qualityItems } from "@/server/quality";
import { postingsForRange } from "@/server/transactions";

import type { importAnnual } from "./annual";
import { CONFIG, type loadSource, type reconstruct, today } from "./reconstruct";
import type { Decision } from "./register";
import { type Check, type buildReport, money, table } from "./report";

type Run = Awaited<ReturnType<typeof reconstruct>>;
type Annual = Awaited<ReturnType<typeof importAnnual>>;
type Stage1 = Awaited<ReturnType<typeof buildReport>>;
type Source = ReturnType<typeof loadSource>;
type Row = Record<string, unknown>;

const IN_KINDS = new Set(["income", "borrowing", "refund", "reimbursement", "collection"]);
const sum = (xs: readonly number[]) => xs.reduce((a, b) => a + b, 0);
/** Sentences that state facts of this dataset come from the private configuration, never from this repository. */
const note = (key: string) => CONFIG.privateNotes?.[key] ?? "";

/** Record counts (no amount): taken before and after the annual imports. */
export async function countsOf(db: FinDb, ctx: Ctx) {
  const owner = `'${ctx.ownerId.replace(/'/g, "")}'`;
  const q = async <T extends Row = Row>(text: string): Promise<T[]> => ((await db.execute(sql.raw(text))) as unknown as { rows: T[] }).rows;
  const one = async (text: string) => Number((await q<{ n: string }>(`select count(*)::text as n from ${text}`))[0]!.n);
  const kinds = await q<{ kind: string; n: string }>(`select kind, count(*)::text as n from fin.transactions where owner_id = ${owner} group by 1 order by 1`);
  const outcomes = await q<{ k: string; n: string }>(`select b.source_kind || ':' || l.outcome as k, count(*)::text as n from fin.statement_lines l join fin.import_batches b on b.id = l.batch_id where l.owner_id = ${owner} and l.state = 'applied' group by 1 order by 1`);
  return {
    transactions: Object.fromEntries(kinds.map((k) => [k.kind, Number(k.n)])) as Record<string, number>,
    settlements: await one(`fin.transaction_settlements where owner_id = ${owner}`),
    allocations: await one(`fin.transaction_allocations where owner_id = ${owner}`),
    merchants: await one(`fin.merchants where owner_id = ${owner}`),
    statementLines: Object.fromEntries(outcomes.map((o) => [o.k, Number(o.n)])) as Record<string, number>,
    imports: await one(`fin.import_batches where owner_id = ${owner} and status = 'applied'`),
    commitments: await one(`fin.commitments where owner_id = ${owner}`),
    balanceDeclarations: await one(`fin.balance_snapshots where owner_id = ${owner}`),
    coverageActive: await one(`fin.coverage_periods where owner_id = ${owner} and active`),
    closings: await one(`fin.month_closings where owner_id = ${owner}`),
    reports: await one(`fin.report_versions where owner_id = ${owner}`),
    emailRecipients: await one(`fin.email_recipients where owner_id = ${owner}`),
    recurringRules: await one(`fin.recurring_rules where owner_id = ${owner}`),
  };
}
type Counts = Awaited<ReturnType<typeof countsOf>>;

export async function buildConsolidated(db: FinDb, ctx: Ctx, src: Source, run: Run, stage1: Stage1, annual: Annual, before: Counts) {
  const owner = `'${ctx.ownerId.replace(/'/g, "")}'`;
  const q = async <T extends Row = Row>(text: string): Promise<T[]> => ((await db.execute(sql.raw(text))) as unknown as { rows: T[] }).rows;
  const checks: Check[] = [];
  const check = (name: string, ok: boolean, detail = "") => checks.push({ name, ok, detail });
  const after = await countsOf(db, ctx);
  const bankId = run.core.bank.id;
  const cardKey = `card:${run.core.card.id}`;
  const bankKey = `acc:${bankId}`;
  const A = annual;

  // ── sources ──
  check("sources : les deux relevés annuels déchiffrés sont identiques à leurs originaux ; toutes les lignes de carte portent la carte déclarée ; le relevé bancaire nomme le même compte que le relevé confirmé", A.ownership.cardOfDeclaredCard === A.ownership.cardLines && A.ownership.bankSameAccount, `${A.ownership.cardLines} lignes de carte, ${A.bankSt.lines.length} lignes bancaires`);
  check("lecture : les deux feuilles du relevé de carte sont lues ; aucune ligne datée n'est écartée (seules les lignes de total le sont)", A.cardSt.sheets.read === 2 && A.cardSt.sheets.ignored === 0 && A.bankSt.skipped.length === 0, `carte : ${A.cardSt.lines.length} lignes, ${A.cardSt.skipped.length} ligne(s) de total écartée(s) ; banque : ${A.bankSt.lines.length} lignes`);
  check("périodes : celles que les relevés impriment ; aucune date de ligne en dehors", A.cardSt.lines.every((l) => l.date >= A.cardPeriod.from && l.date <= A.cardPeriod.to) && A.bankSt.lines.every((l) => l.date >= A.bankPeriod.from && l.date <= A.bankPeriod.to), `carte ${A.cardPeriod.from} → ${A.cardPeriod.to} ; banque ${A.bankPeriod.from} → ${A.bankPeriod.to}`);

  // ── overlap with the confirmed statements: found again, applied once ──
  const idOf = (l: { date: string; amount: number; description: string; installment: { k: number; n: number } | null }) => `${l.date}|${l.amount}|${l.description.trim()}|${l.installment ? `${l.installment.k}/${l.installment.n}` : ""}`;
  const multiset = (lines: readonly Parameters<typeof idOf>[0][]) => lines.reduce((m, l) => m.set(idOf(l), (m.get(idOf(l)) ?? 0) + 1), new Map<string, number>());
  const overlapOf = (old: readonly Parameters<typeof idOf>[0][], annualLines: readonly Parameters<typeof idOf>[0][]) => {
    const have = multiset(annualLines);
    let found = 0;
    const absent: Parameters<typeof idOf>[0][] = [];
    for (const l of old) {
      const n = have.get(idOf(l)) ?? 0;
      if (n > 0) {
        have.set(idOf(l), n - 1);
        found++;
      } else absent.push(l);
    }
    return { found, absent };
  };
  const cardOverlap = overlapOf(run.cardSt.lines, A.cardSt.lines);
  const bankOverlap = overlapOf(run.bankSt.lines, A.bankSt.lines);
  const cardAlready = A.log.filter((d) => d.source === "card" && d.group === "already").length;
  const bankAlready = A.log.filter((d) => d.source === "bank" && d.group === "already").length;
  const bankPendingBefore = run.decisions.filter((d) => d.source === "bank" && d.action === "later").length;
  check(
    "recouvrement : chaque ligne des relevés confirmés de novembre présente dans les exports annuels est reconnue et n'est pas appliquée une seconde fois",
    cardAlready === cardOverlap.found && bankAlready + bankPendingBefore === bankOverlap.found && bankOverlap.absent.length === 0 && cardOverlap.absent.every((l) => l.date < A.cardPeriod.from),
    `carte : ${cardOverlap.found} retrouvées, ${cardOverlap.absent.length} absente(s) de l'export (achat antérieur à sa période) ; banque : ${bankOverlap.found} retrouvées`,
  );

  // ── statement lines and the operations they reconcile ──
  const lines = await q<{ id: string; source: string; batch: string; row: number; date: string; charge: string | null; amount: string; outcome: string; tx: string | null; settlement: string | null; fp: string; occ: number; k: number | null }>(
    `select l.id, b.source_kind as source, l.batch_id as batch, l.row_index as row, l.date::text as date, l.charge_date::text as charge, l.amount::text as amount, l.outcome, l.transaction_id as tx, l.settlement_id as settlement, l.fingerprint as fp, l.occurrence as occ, l.installment_k as k from fin.statement_lines l join fin.import_batches b on b.id = l.batch_id where l.owner_id = ${owner} and l.state = 'applied'`,
  );
  const vtx = await q<{ id: string; kind: string; date: string; amount: string; method: string | null; commitment_type: string | null; commitment_id: string | null; schedule_complete: boolean; card: string | null }>(`select id, kind, date::text as date, amount::text as amount, method, commitment_type, commitment_id, schedule_complete, card_id as card from fin.transactions where owner_id = ${owner}`);
  const vById = new Map(vtx.map((x) => [x.id, x]));
  const sets = await q<{ id: string; tx: string; date: string | null; amount: string; status: string; via: string | null; account: string | null }>(`select id, transaction_id as tx, date::text as date, amount::text as amount, status, via_card_bill_id as via, account_id as account from fin.transaction_settlements where owner_id = ${owner}`);
  const setsOf = new Map<string, typeof sets>();
  for (const s of sets) setsOf.set(s.tx, [...(setsOf.get(s.tx) ?? []), s]);
  const reconciling = lines.filter((l) => l.tx && l.outcome !== "already" && l.outcome !== "later");
  const perSourceTx = new Map<string, typeof lines>();
  for (const l of reconciling) perSourceTx.set(`${l.source}|${l.tx}`, [...(perSourceTx.get(`${l.source}|${l.tx}`) ?? []), l]);
  const twice = [...perSourceTx.values()].filter((ls) => ls.length > 1 && !(vById.get(ls[0]!.tx!)?.commitment_type === "installment" && new Set(ls.map((l) => l.settlement)).size === ls.length));
  const identities = new Map<string, number>();
  for (const l of lines.filter((x) => x.outcome !== "already")) identities.set(`${l.source}|${l.fp}|${l.occ}`, (identities.get(`${l.source}|${l.fp}|${l.occ}`) ?? 0) + 1);
  check("aucun doublon : une opération n'est rapprochée que d'une ligne par relevé (un achat en plusieurs fois : une ligne par mensualité) ; une même ligne n'existe qu'une fois", twice.length === 0 && [...identities.values()].every((n) => n === 1), `${reconciling.length} lignes rapprochées ou créées`);
  // legitimate repeated purchases: identical lines of the annual card file each have their own operation
  const repeated = [...lines.filter((l) => l.source === "card" && l.outcome === "created").reduce((m, l) => m.set(l.fp, [...(m.get(l.fp) ?? []), l]), new Map<string, typeof lines>()).values()].filter((ls) => ls.length > 1);
  check("achats répétés légitimes conservés : des lignes identiques (même jour, même montant, même commerçant) ont chacune leur opération", repeated.every((ls) => new Set(ls.map((l) => l.tx)).size === ls.length), `${repeated.length} groupe(s) de lignes identiques, ${sum(repeated.map((ls) => ls.length))} opérations`);
  // legacy operations never doubled by the annual import
  const legacyUnmatched = stage1.data.offStatement.map((x) => ({ x, v: stage1.data.v1Of(x.id)! }));
  const createdCard = lines.filter((l) => l.source === "card" && l.outcome === "created");
  const possibleTwins = legacyUnmatched.filter((u) => createdCard.some((l) => l.date === u.x.date && -Number(l.amount) === u.x.amount));
  const legacyNowMatched = legacyUnmatched.filter((u) => lines.some((l) => l.source === "card" && l.tx === u.v && l.outcome === "matched"));
  check("transactions de l'ancienne application : aucune n'est créée une seconde fois par les imports annuels (même jour et même montant qu'un achat par carte non rapproché)", possibleTwins.length === 0, `${legacyUnmatched.length} achats par carte toujours sans ligne de relevé, ${legacyNowMatched.length} rapproché(s) par l'export annuel`);
  check("réimporter les quatre fichiers ne crée rien : chaque ligne est déjà connue, ou toujours en attente", A.reimport.unchanged && [A.reimport.confirmedCard, A.reimport.confirmedBank, A.reimport.annualCard, A.reimport.annualBank].every((r) => r.wouldCreateOrMatch === 0 && r.already + r.pendingAgain === r.lines), `${sum([A.reimport.confirmedCard, A.reimport.confirmedBank, A.reimport.annualCard, A.reimport.annualBank].map((r) => r.lines))} lignes relues`);

  // ── card bills ──
  const bills = vtx.filter((x) => x.kind === "card_settlement").map((b) => {
    const own = setsOf.get(b.id)![0]!;
    const linked = sets.filter((s) => s.via === b.id);
    const net = sum(linked.map((s) => (["expense", "repayment", "lending"].includes(vById.get(s.tx)!.kind) ? 1 : -1) * Number(s.amount)));
    const debit = lines.filter((l) => l.source === "bank" && l.tx === b.id && l.outcome !== "already");
    const pending = A.log.filter((d) => d.source === "card" && d.action === "later" && d.chargeDate === own.date);
    const pendingNet = sum(pending.map((d) => -d.amount));
    return { b, date: own.date!, status: own.status, amount: Number(b.amount), linked: linked.length, net, residual: Number(b.amount) - net, debit, pending, pendingNet, monthly: false };
  }).sort((a, b) => a.date.localeCompare(b.date));
  // the monthly bill of a month: the largest one dated on the card's debit day (or the next day, when the bank posts it then)
  for (const m of new Set(bills.map((b) => b.date.slice(0, 7)))) {
    const onDay = bills.filter((b) => b.date.startsWith(m) && [CONFIG.card.debitDay, CONFIG.card.debitDay + 1].includes(Number(b.date.slice(8)))).sort((a, b) => b.amount - a.amount)[0];
    if (onDay) onDay.monthly = true;
  }
  const confirmedBills = bills.filter((b) => b.status === "confirmed");
  const issuerLines = A.bankSt.lines.filter((l) => new RegExp(CONFIG.annual.bank.rules.find((r) => r.decision === "bill")!.pattern).test(l.description));
  check("prélèvements de l'émetteur : chaque débit bancaire est un prélèvement confirmé, à sa date et pour son montant ; aucun n'est une dépense", confirmedBills.length === issuerLines.length && issuerLines.every((l) => confirmedBills.some((b) => b.date === l.date && b.amount === -l.amount)) && confirmedBills.every((b) => b.debit.length === 1 && b.debit[0]!.date === b.date), `${issuerLines.length} débits, ${confirmedBills.length} prélèvements confirmés`);
  // every operation paid through a bill is on the bill of the charge date its statement line states
  const cardLinked = lines.filter((l) => l.source === "card" && l.tx && (l.outcome === "matched" || l.outcome === "created"));
  const misdated = cardLinked.filter((l) => {
    const candidates = setsOf.get(l.tx!) ?? [];
    const s = l.settlement ? candidates.find((x) => x.id === l.settlement) : candidates[0];
    const bill = s?.via ? bills.find((b) => b.b.id === s.via) : null;
    // a credit of a day on which nothing is debited has no bill: it stays reconciled on its own
    if (s && !s.via && Number(l.amount) > 0) return false;
    return !s || !bill || (l.charge !== null && bill.date !== l.charge) || s.date !== bill.date || s.status !== bill.status;
  });
  check("chaque opération de carte est rattachée au prélèvement du jour de débit que son relevé indique, avec la certitude de ce prélèvement", misdated.length === 0, `${cardLinked.length} lignes de carte rattachées, ${misdated.length} écart(s)`);
  check("aucun prélèvement n'explique plus que ce que la banque a débité, une fois comptées les lignes de carte en attente de ce jour de débit (un crédit en attente réduit le débit)", confirmedBills.every((b) => b.residual - b.pendingNet >= 0), `${confirmedBills.filter((b) => b.residual !== 0).length} prélèvement(s) avec un reliquat visible, dont ${confirmedBills.filter((b) => b.residual < 0).length} où un crédit de carte en attente dépasse le reste`);
  const immediate = confirmedBills.filter((b) => !b.monthly);
  check("débits immédiats : chaque prélèvement est expliqué au centime par les lignes du relevé de carte de ce jour — opérations enregistrées et lignes en attente (retraits d'espèces)", immediate.every((b) => b.residual === b.pendingNet), `${immediate.length} prélèvements, dont ${immediate.filter((b) => b.pendingNet > 0).length} avec un retrait en attente`);
  const expectedBills = bills.filter((b) => b.status === "expected");
  check("prélèvements attendus : seulement après le dernier mouvement du relevé bancaire ; chacun vaut exactement les lignes de carte de son jour de débit", expectedBills.every((b) => b.date > A.balanceChain.last!.date && b.residual === 0), expectedBills.map((b) => b.date).join(", "));

  // ── bank cash flows: statement = ledger + pending, month by month ──
  const bankLines = lines.filter((l) => l.source === "bank" && l.outcome !== "already");
  const monthsOfYear = [...new Set(A.bankSt.lines.map((l) => l.date.slice(0, 7)))].sort();
  const confirmedBank = sets.filter((s) => s.account === bankId && s.status === "confirmed" && s.date);
  const flow = monthsOfYear.map((m) => {
    const st = A.bankSt.lines.filter((l) => l.date.startsWith(m));
    const mine = bankLines.filter((l) => l.date.startsWith(m));
    const recorded = mine.filter((l) => l.outcome !== "later");
    const pending = mine.filter((l) => l.outcome === "later");
    const ledger = confirmedBank.filter((s) => s.date!.startsWith(m)).map((s) => (IN_KINDS.has(vById.get(s.tx)!.kind) ? 1 : -1) * Number(s.amount));
    const io = (xs: number[]) => ({ in: sum(xs.filter((x) => x > 0)), out: -sum(xs.filter((x) => x < 0)) });
    return { m, lines: st.length, statement: io(st.map((l) => l.amount)), recorded: io(recorded.map((l) => Number(l.amount))), pending: { ...io(pending.map((l) => Number(l.amount))), n: pending.length }, ledger: io(ledger) };
  });
  check("flux bancaires, mois par mois : lignes du relevé = mouvements enregistrés + lignes en attente, au centime (entrées et sorties)", flow.every((f) => f.statement.in === f.recorded.in + f.pending.in && f.statement.out === f.recorded.out + f.pending.out), `${monthsOfYear.length} mois`);
  check("flux bancaires, mois par mois : les mouvements confirmés du grand livre V1 sur le compte sont exactement les lignes de relevé enregistrées", flow.every((f) => f.ledger.in === f.recorded.in && f.ledger.out === f.recorded.out), flow.filter((f) => f.ledger.in !== f.recorded.in || f.ledger.out !== f.recorded.out).map((f) => f.m).join(", "));

  // ── balances ──
  const snapshots = await q<{ date: string; amount: string }>(`select date::text as date, amount::text as amount from fin.balance_snapshots where owner_id = ${owner} and account_id = '${bankId}' order by date`);
  const accounts = await accountBalances(db, ctx, today);
  const bankBalance = accounts.find((a) => a.accountId === bankId)!;
  check("soldes : la chaîne des soldes de fin de journée du relevé annuel est prouvée jour par jour ; elle redonne les soldes déjà déclarés ; le dernier solde déclaré est celui du dernier jour mouvementé", A.balanceChain.complete && A.balanceChain.disagreements === 0 && snapshots.at(-1)?.date === A.balanceChain.last?.date && Number(snapshots.at(-1)?.amount) === A.balanceChain.last?.amount && bankBalance.declared?.date === A.balanceChain.last?.date, `${A.balanceChain.proven} jours prouvés, ${snapshots.length} soldes déclarés`);

  // ── monthly income and expenses (the V1 accounting engine) ──
  const firstMonth = vtx.map((x) => x.date.slice(0, 7)).sort()[0]!;
  const allMonths: string[] = [];
  for (let y = Number(firstMonth.slice(0, 4)), mo = Number(firstMonth.slice(5)); `${y}-${String(mo).padStart(2, "0")}` <= today.slice(0, 7); mo === 12 ? ((y += 1), (mo = 1)) : (mo += 1)) allMonths.push(`${y}-${String(mo).padStart(2, "0")}`);
  const monthly = [];
  for (const m of allMonths) {
    const e = totals((await postingsForRange(db, ctx, monthStart(m), monthEnd(m))).postings);
    const ops = vtx.filter((x) => x.date.startsWith(m));
    // gross expenses read directly: the purchases of the month, plus the interest of the loan lines recorded that month
    const interest = sum(A.loanRepayments.filter((r) => r.part === "interest" && r.date.startsWith(m)).map((r) => r.amount));
    monthly.push({ m, e, expenses: ops.filter((x) => x.kind === "expense").length, direct: sum(ops.filter((x) => x.kind === "expense").map((x) => Number(x.amount))) + interest, incomeDirect: sum(ops.filter((x) => x.kind === "income").map((x) => Number(x.amount))) });
  }
  check("le moteur comptable V1 lit toute la période sans erreur ; ses dépenses brutes et ses revenus mensuels sont ceux d'une lecture directe (achats + intérêts de prêt explicites)", monthly.every((x) => x.e.grossExpense === x.direct && x.e.income === x.incomeDirect), `${monthly.length} mois${monthly.filter((x) => x.e.grossExpense !== x.direct || x.e.income !== x.incomeDirect).map((x) => ` ${x.m}`).join("")}`);
  const s1Nov = stage1.data.november;
  const nov = monthly.find((x) => x.m === CONFIG.budgetsOnlyFor)!;
  const novCreated = lines.filter((l) => (l.outcome === "created") && l.date.startsWith(CONFIG.budgetsOnlyFor) && l.tx && vById.get(l.tx)?.kind === "expense" && !stage1.data.vById.has(l.tx));
  const novInterest = sum(A.loanRepayments.filter((r) => r.part === "interest" && r.date.startsWith(CONFIG.budgetsOnlyFor)).map((r) => r.amount));
  check("novembre : dépenses après imports = dépenses de la reconstruction + achats du relevé annuel absents de l'ancienne application, au centime", nov.e.grossExpense === s1Nov.e.grossExpense + sum(novCreated.map((l) => Number(vById.get(l.tx!)!.amount))) + novInterest, `${novCreated.length} achat(s) ajouté(s)`);

  // ── income ──
  const incomes = vtx.filter((x) => x.kind === "income");
  const incomeRule = (d: (typeof A.log)[number]) => d.action === "create income";
  check("revenus : uniquement les crédits que le relevé nomme salaire ou allocations (nature confirmée pour novembre) ; aucun déblocage de prêt, aucun crédit de nature indéterminée", incomes.length === stage1.data.incomes.length + A.log.filter(incomeRule).length && !incomes.some((x) => x.commitment_id), `${incomes.length} revenus, ${A.log.filter((d) => d.group === "credit-undetermined").length} crédit(s) laissé(s) en attente`);

  // ── instalment purchases ──
  const commitments = (await listCommitments(db, ctx, today)).commitments;
  const lastBank = A.balanceChain.last!.date;
  const plans = run.plans.map((p) => {
    const id = stage1.data.v1Of(p.legacy.id)!;
    const ss = (setsOf.get(id) ?? []).sort((a, b) => (a.date ?? "").localeCompare(b.date ?? ""));
    const c = commitments.find((x) => x.purchase?.transactionId === id);
    const confirmed = ss.filter((s) => s.status === "confirmed");
    const expected = ss.filter((s) => s.status === "expected");
    const scheduled = sum(ss.map((s) => Number(s.amount)));
    return { p, id, ss, c, confirmed, expected, unscheduled: p.confirmed.total - scheduled, overdue: expected.filter((s) => s.date && s.date <= lastBank) };
  });
  check(
    "achats en plusieurs fois : reconnus une fois pour leur montant d'origine ; chaque mensualité listée par un relevé de carte est rapprochée de sa ligne ; celles dont le prélèvement est débité par la banque sont confirmées, les autres attendues",
    plans.every((r) => Number(vById.get(r.id)!.amount) === r.p.confirmed.total && r.p.evidenced.every((e) => r.ss.some((s) => Number(s.amount) === e.amount && s.via && (e.date <= lastBank ? s.status === "confirmed" : s.status === "expected")))),
    plans.map((r) => `${r.confirmed.length}+${r.expected.length}/${r.p.f.n}`).join(" "),
  );
  check("aucune mensualité passée n'est affichée comme due : rien d'attendu à une date que le relevé bancaire couvre déjà", plans.every((r) => r.overdue.length === 0), `dernier mouvement bancaire : ${lastBank}`);
  check("dette d'achats en plusieurs fois selon la V1 = mensualités non encore débitées (jamais les paiements passés)", plans.every((r) => r.c?.outstanding.amount === sum(r.expected.map((s) => Number(s.amount)))), money(sum(plans.map((r) => r.c?.outstanding.amount ?? 0))));

  // ── loans ──
  const loans = CONFIG.loans.map((l) => {
    const c = commitments.find((x) => x.id === run.core.loans.get(l.key));
    const repayments = A.loanRepayments.filter((r) => r.loan === l.key);
    return { l, c, repayments, pending: A.log.filter((d) => d.source === "bank" && d.action === "later" && (d.group === "loan-unsplit" || d.group === "loan-irregular-month")) };
  });
  check("prêts : le restant dû reste celui que la banque a déclaré à sa date ; les remboursements historiques enregistrés ne sont pas soustraits une seconde fois", loans.every((r) => r.c?.outstanding.amount === r.l.outstanding.amount && r.c.outstanding.basis === "declared" && r.c.lastDeclared?.date === r.l.outstanding.date), loans.map((r) => `${r.l.key} : ${r.repayments.length} ligne(s) de capital ou d'intérêts enregistrée(s)`).join(" ; "));
  const repaymentTx = vtx.filter((x) => x.kind === "repayment");
  check("prêts : un remboursement n'existe que pour une ligne que la banque nomme capital ou intérêts ; aucune échéance sans répartition n'est une dépense ; le déblocage reste un emprunt", repaymentTx.length === A.loanRepayments.length && repaymentTx.every((x) => lines.some((l) => l.source === "bank" && l.tx === x.id && l.outcome === "matched")) && (after.transactions.borrowing ?? 0) === (before.transactions.borrowing ?? 0), `${repaymentTx.length} remboursements, ${A.log.filter((d) => d.group === "loan-unsplit").length} échéance(s) sans répartition en attente, ${A.log.filter((d) => d.group === "loan-irregular-month").length} ligne(s) d'un mois irrégulier en attente`);

  // ── cash withdrawals, transfers: never expenses ──
  const heldCard = A.log.filter((d) => d.source === "card" && d.action === "later");
  check("retraits d'espèces et transferts d'argent par carte : aucune dépense créée ; lignes en attente, leur débit bancaire reste un mouvement confirmé", heldCard.every((d) => !lines.some((l) => l.source === "card" && l.row === d.row && l.batch === A.card.batch && l.tx)), `${heldCard.filter((d) => d.group === "cash-withdrawal").length} retraits, ${heldCard.filter((d) => d.group === "card-transfer").length} transferts`);

  // ── coverage, closings ──
  const cov = await coverageInputs(db, ctx);
  check("couverture : compte courant et carte, chacun sur la seule période que son relevé imprime ; rien pour les espèces ni Cibus ; décembre n'est pas complet", cov.periods.every((p) => p.key === bankKey || p.key === cardKey) && cov.periods.filter((p) => p.key === cardKey).every((p) => p.from === A.cardPeriod.from && p.to === A.cardPeriod.to) && cov.periods.every((p) => p.to < monthEnd(today.slice(0, 7))), cov.periods.map((p) => `${p.key === bankKey ? "banque" : "carte"} ${p.from} → ${p.to}`).join(" ; "));
  const plannedFinancing = run.plans.flatMap((p) => p.financing);
  const planned = await q<{ name: string; end_date: string | null; amount: string; anchor: string; kind: string; known: boolean }>(`select r.name, r.end_date::text as end_date, v.amount::text as amount, v.anchor::text as anchor, v.kind, v.amount_known as known from fin.recurring_rules r join fin.recurring_rule_versions v on v.rule_id = r.id where r.owner_id = ${owner}`);
  check("aucun mois clôturé, aucun rapport, aucun destinataire d'e-mail ; aucune règle récurrente de revenu ; seule opération prévue : le coût de financement estimé de l'achat financé (une occurrence, montant marqué « estimé », jamais une dépense enregistrée)", after.closings === 0 && after.reports === 0 && after.emailRecipients === 0 && planned.length === plannedFinancing.length && planned.every((r) => r.kind === "expense" && !r.known && r.end_date === r.anchor && plannedFinancing.some((f) => f.date === r.anchor && f.amount === Number(r.amount))), `${planned.length} opération(s) prévue(s)`);
  // the remaining payments of the instalment purchases, as the user computed them
  const X = CONFIG.expectations.installments;
  const financedPlans = plans.filter((r) => r.p.financed);
  const remainingAll = sum(plans.map((r) => sum(r.expected.map((s) => Number(s.amount))))) + sum(plannedFinancing.map((f) => f.amount));
  if (X) check(
    "achat financé : les paiements futurs approuvés sont dans l'échéancier (ils soldent l'achat) et le coût de financement estimé dans les opérations prévues ; restes à payer attendus par l'utilisateur vérifiés indépendamment (achat financé, supplément approuvé, estimation, total des six achats)",
    financedPlans.length === 1 && sum(financedPlans[0]!.expected.map((s) => Number(s.amount))) + sum(plannedFinancing.map((f) => f.amount)) === X.financedRemainingWithCurrent && sum(financedPlans[0]!.p.future.map((f) => f.amount)) + sum(plannedFinancing.map((f) => f.amount)) === X.financedAdditional && sum(plannedFinancing.map((f) => f.amount)) === X.financingEstimate && remainingAll === X.allRemaining && financedPlans[0]!.unscheduled === 0,
    `${financedPlans[0]?.p.financed?.count ?? 0} paiements futurs`,
  );
  const origins = await q<{ origin: string; n: string }>(`select origin, count(*)::text as n from fin.audit_log where owner_id = ${owner} group by 1 order by 1`);
  check("journal d'audit : origines « restore » et « import » uniquement", origins.every((o) => o.origin === "restore" || o.origin === "import"), origins.map((o) => `${o.origin}=${o.n}`).join(", "));
  const foreign = Number((await q<{ n: string }>(`select coalesce(sum((xpath('/row/c/text()', query_to_xml(format('select count(*) as c from fin.%I where owner_id <> ${owner.replace(/'/g, "''")}', table_name), false, true, '')))[1]::text::bigint), 0)::text as n from information_schema.tables where table_schema = 'fin' and table_type = 'BASE TABLE'`))[0]!.n);
  check("isolation : toutes les lignes V1 appartiennent au propriétaire de destination", foreign === 0);

  const quality = await qualityItems(db, ctx, today);
  const qualityByKind = [...quality.reduce((m, i) => m.set(i.kind, (m.get(i.kind) ?? 0) + 1), new Map<string, number>())].sort();
  const groups = [...A.log.filter((d) => d.action === "later").reduce((m, d) => m.set(`${d.source}|${d.group}`, [...(m.get(`${d.source}|${d.group}`) ?? []), d]), new Map<string, typeof A.log>())].map(([k, ds]) => ({ source: k.split("|")[0]!, group: k.split("|")[1]!, n: ds.length, in: sum(ds.filter((d) => d.amount > 0).map((d) => d.amount)), out: -sum(ds.filter((d) => d.amount < 0).map((d) => d.amount)), from: ds.map((d) => d.date).sort()[0]!, to: ds.map((d) => d.date).sort().at(-1)!, why: ds[0]!.why, months: new Set(ds.map((d) => d.date.slice(0, 7))).size, ds })).sort((a, b) => a.source.localeCompare(b.source) || b.out + b.in - a.out - a.in);
  const actions = [...A.log.reduce((m, d) => m.set(`${d.source}|${d.action}|${d.group}`, [...(m.get(`${d.source}|${d.action}|${d.group}`) ?? []), d]), new Map<string, typeof A.log>())].map(([k, ds]) => ({ source: k.split("|")[0]!, action: k.split("|")[1]!, group: k.split("|")[2]!, n: ds.length, total: sum(ds.map((d) => Math.abs(d.amount))), why: ds[0]!.why })).sort((a, b) => a.source.localeCompare(b.source) || b.n - a.n);

  const summary = {
    before, after, monthly: monthly.map((x) => [x.m, x.expenses, x.e.income, x.e.grossExpense, x.e.refunds, x.e.netExpense, x.e.externalCash, x.e.expectedExternalCash, x.e.unknownExternalCash]),
    flow: flow.map((f) => [f.m, f.statement.in, f.statement.out, f.recorded.in, f.recorded.out, f.pending.n]), bills: bills.map((b) => [b.date, b.status, b.amount, b.net, b.linked]),
    plans: plans.map((r) => [r.p.f.n, r.confirmed.length, r.expected.length, r.unscheduled]), planned: planned.map((r) => [r.anchor, r.amount, r.known]).sort(), loans: loans.map((r) => [r.l.key, r.c?.outstanding.amount ?? null, r.repayments.length]), snapshots,
    groups: groups.map((g) => [g.source, g.group, g.n, g.in, g.out]), coverage: cov.periods.map((p) => [p.key === bankKey ? "bank" : "card", p.from, p.to]).sort(), reimport: A.reimport,
    log: A.log.map((d) => [d.source, d.row, d.action, d.group]),
  };
  return { checks, summary, data: { plannedFinancing, remainingAll, before, after, cardOverlap, bankOverlap, bills, confirmedBills, expectedBills, immediate, flow, snapshots, bankBalance, accounts, monthly, nov, plans, loans, cov, groups, actions, qualityByKind, legacyUnmatched, legacyNowMatched, incomes, repeated, lastBank, novCreated, bankKey, cardKey } };
}
type Built = Awaited<ReturnType<typeof buildConsolidated>>;

/** The private consolidated report (French; amounts). */
export function renderConsolidated(run: Run, stage1: Stage1, annual: Annual, built: Built, checks: Check[], rotation: string[], decisions: Decision[]) {
  const d = built.data;
  const A = annual;
  const L: string[] = [];
  const h = (s: string) => L.push("", s, "");
  const failed = checks.filter((c) => !c.ok).length;
  L.push("# Expenses V1 — Phase 12 : vérification financière consolidée", "", `Document privé (dossier protégé, jamais dans Git). Date de référence ${today}. Simulation dans une base en mémoire, avec les services de l'application : **rien n'a été écrit dans \`v1-real\`** ni ailleurs. Deux étapes distinctes : (1) la reconstruction unique des données de l'ancienne application (rapport à part) ; (2) les deux relevés annuels, importés et rapprochés par l'import standard de la V1.`, "");
  L.push(`**${checks.length - failed} contrôles réussis sur ${checks.length}.**`, "");

  h("## 1. Rotation des identifiants (phase C)");
  L.push(...rotation);

  h("## 2. Fichiers sources vérifiés");
  L.push(table(["Fichier", "Nature", "Période imprimée", "Lignes", "Vérifications"], [
    [run.cardSt.name, "Carte — relevé confirmé (novembre)", "mois de facturation seul", run.cardSt.lines.length, "copie chiffrée = original (SHA-256)"],
    [run.bankSt.name, "Compte — relevé confirmé (novembre)", `${run.bankPeriod.from} → ${run.bankPeriod.to}`, run.bankSt.lines.length, "copie chiffrée = original"],
    [A.cardSt.name, "Carte — export annuel", `${A.cardPeriod.from} → ${A.cardPeriod.to}`, A.cardSt.lines.length, `copie chiffrée = original ; ${A.cardSt.sheets.read} feuilles ; toutes les lignes portent la carte déclarée`],
    [A.bankSt.name, "Compte — export annuel", `${A.bankPeriod.from} → ${A.bankPeriod.to}`, A.bankSt.lines.length, "copie chiffrée = original ; même numéro de compte que le relevé confirmé ; soldes prouvés jour par jour"],
  ]));
  L.push("", `Les originaux ne sont pas modifiés ; leurs copies chiffrées et leurs empreintes sont dans \`~/expenses-backups/statements/\` (manifeste \`manifest-annual-2026.json\` ; le manifeste des relevés de novembre est inchangé). Dernier mouvement bancaire : ${d.lastBank}. Dernier achat par carte : ${A.cardSt.lines.map((l) => l.date).sort().at(-1)}.`);

  h("## 3. Contrôles");
  L.push(table(["", "Contrôle", "Détail"], checks.map((c) => [c.ok ? "✅" : "❌", c.name, c.detail ?? ""])));

  h("## 4. Compatibilité de l'import V1 avec les formats réels");
  L.push(table(["Sujet", "Résultat"], [
    ["Classeur à plusieurs feuilles", `Corrigé dans le moteur : les feuilles de mêmes colonnes sont lues comme un seul relevé (${A.cardSt.sheets.read} feuilles lues, ${A.cardSt.sheets.ignored} ignorée) ; auparavant seule la première l'était`],
    ["Libellés en hébreu, en-têtes, colonnes", "Reconnus sans réglage (date d'achat, date de débit, commerçant, montant débité, catégorie, notes ; débit / crédit / référence / date de valeur pour la banque)"],
    ["Date d'achat et date de débit", "Les deux sont lues ; l'achat est reconnu à sa date, le débit par le prélèvement de son jour"],
    ["Débits immédiats de la carte", `Corrigé dans le moteur : un prélèvement par jour de débit (des jours voisins ne sont plus confondus). ${d.immediate.length} prélèvements immédiats, tous expliqués au centime`],
    ["Prélèvements mensuels", `${d.confirmedBills.length - d.immediate.length} confirmés par la banque ; le reliquat que l'export n'explique pas reste visible (section 8)`],
    ["Relevés successifs sur un même jour de débit", "Corrigé dans le moteur : un prélèvement attendu est porté au total des lignes connues ; un prélèvement confirmé n'est jamais modifié"],
    ["Opérations en devises", "Importées pour leur montant débité en shekels (seconde feuille) ; la devise d'origine et le taux restent dans la ligne de relevé conservée"],
    ["Remboursements de carte", `${A.log.filter((x) => x.source === "card" && x.action === "create refund").length} rattaché(s) à leur achat d'origine ; ${A.log.filter((x) => x.group === "refund-without-original").length} en attente (achat d'origine non identifiable)`],
    ["Achats en plusieurs fois", "Corrigé dans le moteur : plusieurs mensualités d'un même achat dans un seul relevé ; deux achats identiques du même commerçant distingués par leur jour d'achat"],
    ["Retraits d'espèces par carte", "**Non pris en charge par la V1** : aucun moyen d'enregistrer un retrait par carte comme transfert vers le portefeuille via le prélèvement. Lignes en attente, jamais en dépense (section 11)"],
    ["Frais, intérêts, remises", "Créés d'après le libellé explicite de la banque ; une remise d'intérêts est rattachée à la ligne d'intérêts de même date et de même taux"],
    ["Prêts", "Déblocage = emprunt ; capital et intérêts seulement quand la banque les nomme ; les échéances sans répartition restent en attente"],
    ["Virements, chèques, crédits divers", "Jamais classés d'après leur seul sens : en attente, regroupés (section 11)"],
    ["Soldes historiques", `Chaîne des soldes de fin de journée prouvée sur ${A.balanceChain.proven} jours ; ${A.balances.length} soldes de fin de mois déclarés en plus de ceux de novembre`],
    ["Périodes qui se recouvrent", `Lignes de novembre reconnues : ${d.cardOverlap.found} (carte), ${d.bankOverlap.found} (banque) ; aucune appliquée deux fois`],
    ["Autres émetteurs de cartes", "Limite : le moteur propose la seule carte déclarée pour tout prélèvement d'émetteur. Ici ces débits sont laissés en attente (section 11)"],
    ["Catégories", "La V1 ne propose une catégorie que par règle apprise ; pour cette simulation, à défaut de règle, la catégorie de l'émetteur est traduite comme le faisait l'ancienne application"],
  ]));

  h("## 5. Nombre d'enregistrements avant et après les imports annuels");
  const kinds = [...new Set([...Object.keys(d.before.transactions), ...Object.keys(d.after.transactions)])].sort();
  L.push(table(["Enregistrements", "Après reconstruction", "Après imports annuels"], [
    ...kinds.map((k) => [`Opérations « ${k} »`, d.before.transactions[k] ?? 0, d.after.transactions[k] ?? 0]),
    ["Règlements", d.before.settlements, d.after.settlements], ["Commerçants", d.before.merchants, d.after.merchants], ["Imports appliqués", d.before.imports, d.after.imports],
    ...[...new Set([...Object.keys(d.before.statementLines), ...Object.keys(d.after.statementLines)])].sort().map((k) => [`Lignes de relevé « ${k} »`, d.before.statementLines[k] ?? 0, d.after.statementLines[k] ?? 0]),
    ["Engagements (prêts, achats en plusieurs fois)", d.before.commitments, d.after.commitments], ["Soldes déclarés", d.before.balanceDeclarations, d.after.balanceDeclarations], ["Périodes de couverture actives", d.before.coverageActive, d.after.coverageActive], ["Clôtures / rapports", d.before.closings + d.before.reports, d.after.closings + d.after.reports],
  ]));
  h("### Décisions par groupe");
  L.push(table(["Relevé", "Décision", "Groupe", "Lignes", "Montant", "Règle"], d.actions.map((a) => [a.source === "card" ? "carte" : "banque", a.action, a.group, a.n, money(a.total), a.why])));

  h("## 6. Revenus et dépenses par mois (moteur comptable V1)");
  L.push(table(["Mois", "Dépenses (nb)", "Revenus", "Dépenses brutes", "Remboursements", "Dépenses nettes", "Revenus − dépenses nettes"], d.monthly.map((x) => [x.m, x.expenses, money(x.e.income), money(x.e.grossExpense), money(x.e.refunds), money(x.e.netExpense), x.e.income ? money(x.e.income - x.e.netExpense) : "revenus inconnus"])));
  L.push("", "Lecture : les dépenses sont reconnues à la date d'achat. Les revenus ne comprennent que les salaires et allocations ; les autres crédits sont en attente (section 11), donc « revenus − dépenses » est indicatif. Les dépenses ne comprennent ni les retraits d'espèces, ni ce qui a été payé en espèces avant novembre (inconnu), ni les prélèvements d'autres émetteurs de cartes, ni les virements et chèques en attente. Avant novembre, aucune dépense en espèces n'est connue.");
  h("### Novembre et décembre");
  const s1 = stage1.data.november;
  L.push(table(["Indicateur", "Novembre", "Remarque"], [
    ["Dépenses — ancienne application", money(s1.l), `${s1.ln} transactions`],
    ["Dépenses brutes — après reconstruction", money(s1.e.grossExpense), "simulation révisée approuvée"],
    ["Achats du relevé annuel absents de l'ancienne application", money(d.nov.e.grossExpense - s1.e.grossExpense), `${d.novCreated.length} ligne(s) créée(s)`],
    ["Dépenses brutes — après imports annuels", money(d.nov.e.grossExpense), ""],
    ["Revenus", money(d.nov.e.income), "salaire et allocations"],
    ["Dépenses nettes", money(d.nov.e.netExpense), ""],
    ["Revenus − dépenses nettes", money(d.nov.e.income - d.nov.e.netExpense), "indicatif (échéance de prêt non répartie, retraits et crédits en attente)"],
  ]));
  const dec = d.monthly.find((x) => x.m === today.slice(0, 7));
  // a pending credit of the current month equal to an income recorded the month before: very likely the same income under another label — never decided here
  const previousIncomes = new Set(d.incomes.filter((x) => x.date.slice(0, 7) === d.monthly.at(-2)?.m).map((x) => Number(x.amount)));
  const sameAsIncome = A.log.filter((x) => x.source === "bank" && x.action === "later" && x.amount > 0 && x.date.startsWith(today.slice(0, 7)) && previousIncomes.has(x.amount));
  if (dec) L.push("", table(["Indicateur", "Décembre (jusqu'au dernier relevé)", "Remarque"], [
    ["Dépenses brutes", money(dec.e.grossExpense), `${dec.expenses} opération(s) ; mois incomplet : relevés arrêtés au ${A.bankPeriod.to}`],
    ["Revenus", money(dec.e.income), sameAsIncome.length ? `**${sameAsIncome.length} crédit(s) en attente du même montant qu'un revenu du mois précédent** (${sameAsIncome.map((x) => `${money(x.amount)} le ${x.date}`).join(", ")}) : libellé différent, nature à confirmer par vous` : "revenus enregistrés d'après le libellé du relevé"],
    ["Flux attendu (prélèvements à venir)", money(dec.e.expectedExternalCash), "dont le prélèvement mensuel de la carte"],
  ]));

  h("## 7. Flux bancaires par mois");
  L.push(table(["Mois", "Lignes", "Entrées (relevé)", "Sorties (relevé)", "Entrées enregistrées", "Sorties enregistrées", "En attente (nb)", "Entrées en attente", "Sorties en attente"], d.flow.map((f) => [f.m, f.lines, money(f.statement.in), money(f.statement.out), money(f.recorded.in), money(f.recorded.out), f.pending.n, money(f.pending.in), money(f.pending.out)])));
  L.push("", "« Enregistrées » = mouvements confirmés du grand livre V1 ; « en attente » = lignes dont le relevé n'établit pas la nature, conservées et à traiter dans la V1. Les soldes déclarés, eux, tiennent compte de toutes les lignes.");

  h("## 8. Prélèvements de la carte par mois");
  const billMonths = [...new Set(d.bills.map((b) => b.date.slice(0, 7)))].sort();
  L.push(table(["Mois", "Débits immédiats (nb)", "Débits immédiats", "Prélèvement mensuel", "Lignes du relevé", "Reliquat du mensuel", "dont lignes de carte en attente", "Reliquat non expliqué par l'export"], billMonths.map((m) => {
    const im = d.bills.filter((b) => b.date.startsWith(m) && !b.monthly && b.status === "confirmed");
    const mo = d.bills.find((b) => b.date.startsWith(m) && b.monthly);
    return [m, im.length, money(sum(im.map((b) => b.amount))), mo ? `${money(mo.amount)} (${mo.status === "confirmed" ? `confirmé le ${mo.date}` : `attendu le ${mo.date}`})` : "—", mo ? `${mo.linked} · ${money(mo.net)}` : "—", mo && mo.status === "confirmed" ? money(mo.residual) : "—", mo ? money(mo.pendingNet) : "—", mo && mo.status === "confirmed" ? money(mo.residual - mo.pendingNet) : "—"];
  })));
  const unexplained = d.confirmedBills.filter((b) => b.monthly).map((b) => ({ date: b.date, rest: b.residual - b.pendingNet }));
  const prePeriod = run.plans.filter((p) => p.f.purchaseDate < A.cardPeriod.from);
  L.push("", `Le reliquat non expliqué des prélèvements mensuels vient de ce que l'export annuel ne liste que les achats de sa période : ${prePeriod.length} achat en plusieurs fois antérieur (mensualité ${prePeriod.map((p) => money(p.f.amount)).join(", ")}) n'y figure pas. Ce reliquat vaut exactement cette mensualité pour ${unexplained.filter((u) => prePeriod.some((p) => p.f.amount === u.rest)).length} prélèvement(s) (${unexplained.filter((u) => prePeriod.some((p) => p.f.amount === u.rest)).map((u) => u.date.slice(0, 7)).join(", ")}) — concordance constatée, non enregistrée comme paiement confirmé. Les autres mois, il la dépasse : ${unexplained.filter((u) => !prePeriod.some((p) => p.f.amount === u.rest)).map((u) => `${u.date.slice(0, 7)} ${money(u.rest)}`).join(" ; ")} (autres achats ou mensualités antérieurs à ${A.cardPeriod.from}, absents de l'export).`);
  h("### Prélèvements attendus");
  L.push(table(["Date", "Montant attendu", "Opérations rattachées", "Lignes de carte en attente ce jour-là", "Statut"], d.expectedBills.map((b) => [b.date, money(b.amount), b.linked, `${b.pending.length} · ${money(b.pendingNet)}`, "attendu — le relevé bancaire s'arrête avant"])));
  L.push("", "Le montant attendu ne compte que les opérations enregistrées : les lignes de carte en attente du même jour de débit s'y ajouteront au débit réel.");

  h("## 9. Achats en plusieurs fois et dette restante");
  L.push(table(["Achat", "Montant d'origine", "Mensualités", "Listées par les relevés", "Confirmées par la banque", "Attendues", "Dette selon la V1", "Non échéancé", "Échéancier"], d.plans.map((r) => [r.p.f.purchaseDate, money(r.p.confirmed.total), r.p.f.n, r.p.evidenced.map((e) => e.k).join(","), `${r.confirmed.length} · ${money(sum(r.confirmed.map((s) => Number(s.amount))))}`, `${r.expected.length} · ${money(sum(r.expected.map((s) => Number(s.amount))))}`, money(r.c?.outstanding.amount ?? null), money(r.unscheduled), r.p.schedule === "complete" ? "complet" : "partiel"])));
  L.push("", `**Reste à payer pour les ${d.plans.length} achats : ${money(d.remainingAll)}** = échéanciers des achats ${money(sum(d.plans.map((r) => r.c?.outstanding.amount ?? 0)))} (capital restant, la « dette » qu'affiche la V1) + coût de financement estimé ${money(sum(d.plannedFinancing.map((f) => f.amount)))} (opération prévue, non confirmée).`);
  L.push("", `Dette d'achats en plusieurs fois selon la V1 : **${money(sum(d.plans.map((r) => r.c?.outstanding.amount ?? 0)))}** (mensualités non encore débitées). Preuves distinguées : une mensualité « listée » figure sur un relevé de carte avec sa date de débit ; elle n'est « confirmée » que si la banque a débité le prélèvement de ce jour-là.`);
  L.push("", ...d.plans.filter((r) => r.p.financed).map((r) => {
    const estimate = sum(r.p.financing.map((f) => f.amount));
    const expected = sum(r.expected.map((s) => Number(s.amount)));
    return `- Achat du ${r.p.f.purchaseDate} (financé) : ${r.p.evidenced.length} mensualités de ${money(r.p.f.amount)} listées par les relevés ; ${r.p.financed!.count} paiements futurs de ${money(r.p.financed!.amount)} approuvés le ${r.p.financed!.approved} (${r.p.future[0]?.date} → ${r.p.financing.at(-1)?.date ?? r.p.future.at(-1)?.date}), soit ${money(r.p.financed!.count * r.p.financed!.amount)}. Reste à payer, mensualité de décembre comprise : **${money(expected + estimate)}**, dont capital restant ${money(expected)} (échéancier de l'achat) et coût de financement estimé ${money(estimate)} (opération prévue le ${r.p.financing.map((f) => f.date).join(", ")}, montant marqué « estimé », jamais une dépense tant que vous ne la confirmez pas). **Limite du modèle** : la V1 ne laisse pas l'échéancier d'un achat dépasser son montant, et rien ne répartit un paiement entre capital et intérêts ; les paiements soldent donc l'achat jusqu'au dernier, dont l'excédent est l'estimation. Chaque mois reçoit bien ${money(r.p.financed!.amount)} dans les projections ; la répartition réelle par paiement reste inconnue.`;
  }));
  L.push("", ...d.plans.filter((r) => r.p.schedule === "partial").map((r) => r.p.f.purchaseDate < A.cardPeriod.from
    ? `- Achat du ${r.p.f.purchaseDate} (antérieur à l'export annuel) : seule sa mensualité ${r.p.f.k} sur ${r.p.f.n} est listée (relevé confirmé de novembre) ; les ${r.p.f.k - 1} précédentes ne figurent dans aucun fichier. Elles ne sont ni dues ni confirmées dans la V1 : leur part (${money(r.unscheduled)}) reste « non échéancée ». D'après l'émetteur, rien ne reste à payer après le ${r.expected.at(-1)?.date ?? "—"}.`
    : `- Achat du ${r.p.f.purchaseDate} : échéancier partiel (${r.p.evidenced.length} mensualités listées) ; ${money(r.unscheduled)} « non échéancé ».`));

  h("## 10. Prêts et solde bancaire");
  L.push(table(["Prêt", "Capital initial", "Restant dû (V1)", "Base", "Déclaré le", "Capital enregistré (lignes explicites)", "Intérêts enregistrés"], d.loans.map((r) => [r.l.key, money(r.l.initialPrincipal), money(r.c?.outstanding.amount ?? null), r.c?.outstanding.basis === "declared" ? "déclaration de la banque" : String(r.c?.outstanding.basis), r.c?.lastDeclared?.date ?? "—", `${r.repayments.filter((x) => x.part === "principal").length} · ${money(sum(r.repayments.filter((x) => x.part === "principal").map((x) => x.amount)))}`, `${r.repayments.filter((x) => x.part === "interest").length} · ${money(sum(r.repayments.filter((x) => x.part === "interest").map((x) => x.amount)))}`])));
  L.push("", `Les remboursements enregistrés sont antérieurs aux déclarations : le restant dû n'est pas diminué une seconde fois. Mois irrégulier laissé entièrement en attente : ${A.irregularMonths.join(", ") || "aucun"}${note("annual.irregularMonth") ? ` (${note("annual.irregularMonth")})` : ""}.`);
  L.push("", `**Dernier solde bancaire confirmé : ${money(Number(d.snapshots.at(-1)?.amount))} au ${d.snapshots.at(-1)?.date}** (fin de journée, relevé). ${d.snapshots.length} soldes déclarés :`, "", table(["Date", "Solde"], d.snapshots.map((s) => [s.date, money(Number(s.amount))])));
  L.push("", table(["Compte", "Type", "Dernier solde déclaré", "Date"], d.accounts.map((b) => [b.name, b.type, b.declared ? money(b.declared.amount) : "inconnu", b.declared?.date ?? "—"])));

  h("## 11. Opérations non rapprochées ou ambiguës (regroupées)");
  L.push(table(["Relevé", "Groupe", "Lignes", "Mois", "Du", "Au", "Entrées", "Sorties", "Pourquoi en attente"], d.groups.map((g) => [g.source === "card" ? "carte" : "banque", g.group, g.n, g.months, g.from, g.to, money(g.in), money(g.out), g.why])));
  L.push("", `S'y ajoutent : ${d.legacyUnmatched.length - d.legacyNowMatched.length} achat(s) par carte de l'ancienne application absents de l'export annuel de la carte déclarée (${money(sum(d.legacyUnmatched.filter((u) => !d.legacyNowMatched.includes(u)).map((u) => u.x.amount)))}) — autre carte ou autre moyen de paiement, ou montant saisi différemment (aucune ligne du même montant chez le même commerçant) ; et la ligne bancaire de l'échéance de prêt de novembre (M-51).`);
  L.push("", "Points signalés par la V1 (« À vérifier ») :", "", table(["Nature", "Nombre"], d.qualityByKind.map(([k, n]) => [k, n])));

  h("## 12. Couverture et rapprochement");
  L.push(table(["Source", "Période couverte", "Origine"], d.cov.periods.map((p) => [p.key === d.bankKey ? "Compte courant" : "Carte", `${p.from} → ${p.to}`, "période imprimée par le relevé"]).sort()));
  L.push("", "Aucune couverture pour les espèces ni pour Cibus. La couverture du relevé de carte de novembre reste retirée (M-31). Décembre n'est pas complet : les relevés s'arrêtent avant la fin du mois. Aucun mois n'est clôturé.");
  L.push("", table(["Rapprochement", "Carte", "Banque"], [
    ["Lignes des exports annuels", A.card.lines, A.bank.lines],
    ["Déjà importées (novembre)", A.log.filter((x) => x.source === "card" && x.group === "already").length, A.log.filter((x) => x.source === "bank" && x.group === "already").length],
    ["Rapprochées d'une opération existante", A.log.filter((x) => x.source === "card" && x.action === "match").length, A.log.filter((x) => x.source === "bank" && (x.action === "match" || x.action === "bill")).length],
    ["Créées", A.log.filter((x) => x.source === "card" && x.action.startsWith("create")).length, A.log.filter((x) => x.source === "bank" && (x.action.startsWith("create") || x.action === "bill-new")).length],
    ["En attente", A.log.filter((x) => x.source === "card" && x.action === "later").length, A.log.filter((x) => x.source === "bank" && x.action === "later").length],
  ]));

  h("## 13. Prévention des doublons");
  L.push([
    `- Lignes de novembre présentes dans les exports annuels : ${d.cardOverlap.found} (carte) et ${d.bankOverlap.found} (banque) — reconnues par leur identité (référence bancaire, ou date + montant + libellé + mensualité, et rang parmi les lignes identiques), jamais appliquées une seconde fois.`,
    `- Ligne de novembre absente de l'export annuel : ${d.cardOverlap.absent.length} (mensualité d'un achat antérieur à la période de l'export) — conservée telle qu'importée.`,
    `- Achats répétés légitimes : ${d.repeated.length} groupe(s) de lignes identiques, chacune avec sa propre opération.`,
    `- Transactions de l'ancienne application : chacune garde une seule destination ; aucune n'est recréée par les imports annuels.`,
    `- Réimport des quatre fichiers : ${sum([A.reimport.confirmedCard, A.reimport.confirmedBank, A.reimport.annualCard, A.reimport.annualBank].map((r) => r.already))} lignes déjà connues, ${sum([A.reimport.confirmedCard, A.reimport.confirmedBank, A.reimport.annualCard, A.reimport.annualBank].map((r) => r.pendingAgain))} toujours en attente, ${sum([A.reimport.confirmedCard, A.reimport.confirmedBank, A.reimport.annualCard, A.reimport.annualBank].map((r) => r.wouldCreateOrMatch))} nouvelle ; nombre d'opérations et de règlements inchangé.`,
  ].join("\n"));

  h("## 14. Décisions nouvelles et points à trancher");
  L.push(table(["Id", "Décision", "Approbation"], decisions.map((x) => [x.id, x.title, x.approval])));
  L.push("", "Le détail de chaque décision (sources, représentation, raison, preuves, alternatives, effet, incertitude, retour arrière) est dans `registre-decisions.md`.");
  L.push("", "**Points qui demandent votre attention (aucun ne bloque) :**", "", [
    sameAsIncome.length ? `- **Décembre** : ${sameAsIncome.length} crédit du ${sameAsIncome.map((x) => x.date).join(", ")} du même montant qu'un revenu de novembre, sous un autre libellé — en attente. S'il s'agit du salaire, les revenus de décembre sont à ce montant.` : null,
    `- **Crédits, virements et chèques de nature indéterminée** : ${["credit-undetermined", "bank-transfer", "cheque"].map((k) => { const x = d.groups.find((y) => y.group === k); return x ? `${x.n} (${money(x.in + x.out)})` : "0"; }).join(" ; ")} — à qualifier par vous dans la V1 ; tant qu'ils sont en attente, revenus et dépenses de ces mois sont incomplets.`,
    `- **Autres émetteurs de cartes** : ${d.groups.find((y) => y.group === "other-card-issuer")?.n ?? 0} débits — une ou plusieurs autres cartes ont existé en 2026 ; ${d.legacyUnmatched.length - d.legacyNowMatched.length} achats « carte » de l'ancienne application ne sont sur aucun relevé de la carte déclarée.`,
    `- **Retraits d'espèces par carte** : ${d.groups.find((y) => y.group === "cash-withdrawal")?.n ?? 0} (${money(d.groups.find((y) => y.group === "cash-withdrawal")?.out ?? 0)}) — jamais en dépense ; la V1 doit apprendre à les enregistrer comme transferts vers le portefeuille.`,
    `- **Prêts** : ${d.groups.find((y) => y.group === "loan-unsplit")?.n ?? 0} échéances sans répartition (dont celle de novembre, M-51) et un mois irrégulier en attente — le tableau d'amortissement de la banque permettrait de les enregistrer.`,
    "- **Catégories des achats importés** : traduites des catégories de l'émetteur ; à revoir à votre rythme.",
  ].filter(Boolean).join("\n"));
  return L.join("\n");
}

/** The register entries of the annual statements (M-52 and following): one per group of lines decided the same way. */
export function annualDecisions(run: Run, annual: Annual, built: Built): Decision[] {
  const d = built.data;
  const A = annual;
  const n = (source: "card" | "bank", f: (x: Annual["log"][number]) => boolean) => A.log.filter((x) => x.source === source && f(x));
  const total = (xs: Annual["log"]) => money(sum(xs.map((x) => Math.abs(x.amount))));
  const g = (group: string) => d.groups.find((x) => x.group === group);
  const pend = (group: string) => (g(group) ? `${g(group)!.n} ligne(s), ${money(g(group)!.in + g(group)!.out)}` : "aucune");
  const purchases = n("card", (x) => x.action === "create purchase");
  const USER = "Oui — approuvé le 2026-12-09 (simulation consolidée et autorisation d'exécution)";
  const CHOICE = "Oui — choix de mise en œuvre accepté le 2026-12-09";
  const MAY_WAIT = "Peut rester en attente (décision du 2026-12-09) : à résoudre par l'utilisateur dans la V1, sans bloquer la migration";
  const financed = d.plans.filter((r) => r.p.financed);
  const estimate = sum(d.plannedFinancing.map((f) => f.amount));
  const confirmedIncome = n("bank", (x) => x.group === "income-confirmed");
  const std = { confidence: "élevée" as const, reversal: "Retour arrière de l'import (service V1) ; modifier l'opération" };
  const withResidual = d.confirmedBills.filter((b) => b.residual > 0);
  return [
    { id: "M-52", title: "Relevés annuels : import standard, distinct de la reconstruction", nature: ["user", "tech"], sources: `${A.cardSt.lines.length} lignes de carte, ${A.bankSt.lines.length} lignes bancaires`, original: "Fichiers d'export de l'émetteur et de la banque", v1: "Importés par l'import standard de la V1 (brouillon, période, plan, décisions, application), après la reconstruction. Le script ne fait que tenir le rôle de l'utilisateur qui relit chaque ligne, selon des règles écrites", reason: "Votre décision : distinguer reconstruction unique, import standard et rapprochement standard ; ne pas étendre l'outillage de migration", evidence: "Lots d'import, lignes de relevé et effets enregistrés par le service V1 ; retour arrière standard possible", alternatives: "Insérer les lignes par le script de reconstruction (écarté)", impact: "Historique 2026 nettement plus complet", uncertainty: "Les lignes laissées en attente restent à traiter dans la V1", approval: USER, ...std },
    { id: "M-53", title: "Périodes et couverture des relevés annuels", nature: ["fact"], sources: "Les deux fichiers", original: "Période imprimée par chaque fichier", v1: `Compte : ${A.bankPeriod.from} → ${A.bankPeriod.to}. Carte : ${A.cardPeriod.from} → ${A.cardPeriod.to}. Chaque import déclare la couverture de sa propre période imprimée`, reason: "Votre consigne : déterminer la couverture indépendamment pour chaque compte, carte et période ; ne pas marquer décembre complet", evidence: "En-têtes des fichiers ; toutes les dates de ligne sont dans ces périodes", alternatives: "Déduire la couverture des dates observées (écarté, M-31)", impact: "Décembre reste incomplet ; rien pour les espèces ni Cibus", uncertainty: "Un achat des derniers jours peut n'apparaître que dans un export ultérieur (l'import le reconnaîtra comme nouveau, sans doublon)", approval: USER, ...std },
    { id: "M-54", title: "Recouvrement avec les relevés confirmés de novembre", nature: ["tech"], sources: `${d.cardOverlap.found} lignes de carte, ${d.bankOverlap.found} lignes bancaires`, original: "Lignes déjà importées", v1: "Reconnues par leur identité (référence bancaire ; sinon date, montant, libellé, mensualité et rang parmi les lignes identiques) : rien n'est appliqué une seconde fois. Sur un jour de bord de période, la V1 demande une décision : c'est la même ligne (l'export annuel contient toutes celles du relevé antérieur)", reason: "Votre consigne : aucune double reconnaissance ; date, montant et commerçant identiques ne suffisent pas à prouver un doublon", evidence: "Contrôles de recouvrement et de réimport", alternatives: "—", impact: "Aucun doublon", uncertainty: `${d.cardOverlap.absent.length} ligne de novembre absente de l'export annuel (achat antérieur à sa période) : conservée`, approval: USER, ...std },
    { id: "M-55", title: "Achats par carte de l'export annuel", nature: ["fact", "interp"], sources: `${purchases.length} lignes (${total(purchases)})`, original: "Lignes d'achat du relevé", v1: `Une dépense par ligne, à la date d'achat, payée par la carte et rattachée au prélèvement de son jour de débit. Catégorie : règle apprise (${n("card", (x) => x.group === "purchase-rule").length}), sinon catégorie de l'émetteur traduite comme le faisait l'ancienne application (${n("card", (x) => x.group === "purchase-issuer-category").length}), sinon « Autre » (${n("card", (x) => x.group === "purchase-other").length}). Commerçant : celui que la V1 reconnaît, sinon le libellé du relevé`, reason: "Historique 2026 ; la V1 exige une catégorie pour créer une dépense", evidence: "Relevé de l'émetteur", alternatives: "Tout laisser en attente (historique vide) ; tout classer « Autre »", impact: `Dépenses 2026 hors novembre désormais présentes`, uncertainty: "Catégories à revoir par vous (la traduction des catégories de l'émetteur est approximative) ; commerçants non regroupés", approval: CHOICE, confidence: "moyenne", reversal: std.reversal },
    { id: "M-56", title: "Prélèvements de l'émetteur de la carte sur l'année", nature: ["fact", "user"], sources: `${d.confirmedBills.length} débits bancaires`, original: "Écartés par l'ancien import", v1: `Chaque débit est rapproché du prélèvement du même jour annoncé par le relevé de carte : ${n("bank", (x) => x.group === "issuer-debit").length} égaux au centime, ${n("bank", (x) => x.group === "issuer-debit-with-residual").length} avec un reliquat visible, ${n("bank", (x) => x.group === "issuer-debit-unexplained").length} sans opération enregistrée ce jour-là. Les opérations rattachées sont confirmées à la date du débit. Les prélèvements sans contenu de novembre (M-39) reçoivent les lignes que l'export annuel liste`, reason: "Votre décision M-39 : conserver les prélèvements confirmés sans inventer de dépense, et les résoudre par les relevés annuels quand c'est possible", evidence: "Débit de l'émetteur et lignes de carte du même jour de débit", alternatives: "—", impact: "Sorties de compte confirmées ; aucun double compte (l'achat est la dépense)", uncertainty: `${withResidual.length} prélèvement(s) gardent un reliquat : retraits d'espèces en attente (M-57) et, pour les mensuels, achats ou mensualités antérieurs à l'export`, approval: USER, ...std },
    { id: "M-57", title: "Retraits d'espèces par la carte", nature: ["user", "open"], sources: pend("cash-withdrawal"), original: "Lignes « retrait d'espèces » du relevé de carte, débitées immédiatement", v1: "Jamais une dépense. La V1 ne sait pas encore enregistrer un retrait par carte comme transfert vers le portefeuille via le prélèvement de la carte : les lignes restent en attente ; leur débit bancaire est un prélèvement confirmé dont le reliquat est exactement le retrait", reason: "Votre règle : un retrait d'espèces n'est pas une dépense de consommation", evidence: "Catégorie de l'émetteur ; débit bancaire égal au centime", alternatives: "Dépense (faux) ; ajustement du portefeuille (détournerait une opération)", impact: "Sorties bancaires confirmées ; le portefeuille n'est pas crédité (son solde est de toute façon inconnu)", uncertainty: "Évolution de la V1 nécessaire (ticket de backlog)", approval: CHOICE, confidence: "élevée", reversal: "Traiter les lignes en attente quand la V1 le permettra" },
    { id: "M-58", title: "Transferts d'argent à des personnes par la carte", nature: ["open"], sources: pend("card-transfer"), original: "Lignes « transfert d'argent » du relevé de carte", v1: "En attente : ni dépense ni autre nature", reason: "Votre consigne : ne pas déduire la nature d'un transfert de son seul sens", evidence: "Le relevé nomme un bénéficiaire, pas l'objet", alternatives: "Dépense « Autre » ; cadeau ; remboursement d'une dette", impact: "Hors dépenses jusqu'à votre décision ; comptés dans le reliquat du prélèvement mensuel", uncertainty: "Nature de chaque transfert", approval: CHOICE, confidence: "élevée", reversal: "Traiter les lignes en attente dans Imports" },
    { id: "M-59", title: "Crédits de la carte", nature: ["fact"], sources: `${n("card", (x) => x.action === "create refund").length} rattaché(s), ${g("refund-without-original")?.n ?? 0} en attente`, original: "Lignes de crédit du relevé de carte", v1: "Remboursement rattaché à son achat d'origine (même commerçant, même montant, une seule possibilité) ; sinon en attente. Jamais un revenu", reason: "Règle V1 (D-001) : un remboursement est toujours lié à son achat", evidence: "Lignes du même relevé", alternatives: "Revenu (faux)", impact: "Réduit les dépenses nettes du mois du crédit", uncertainty: "Achat d'origine des crédits en attente", approval: USER, ...std },
    { id: "M-60", title: "Revenus de l'année", nature: ["user", "fact"], sources: `${n("bank", (x) => x.action === "create income").length} lignes (${total(n("bank", (x) => x.action === "create income"))})`, original: "Crédits ignorés par l'ancien import", v1: "Revenu (salaire ou allocations) pour les seuls crédits portant exactement le libellé dont vous avez confirmé la nature pour novembre ; aucune règle récurrente", reason: "Même payeur, même libellé", evidence: "Relevé bancaire", alternatives: "Laisser en attente", impact: "Revenus mensuels connus pour ces deux natures", uncertainty: "Tout autre crédit reste en attente (M-65)", approval: CHOICE, confidence: "élevée", reversal: std.reversal },
    { id: "M-61", title: "Prélèvements et virements dont le libellé nomme l'objet", nature: ["fact", "interp"], sources: `${n("bank", (x) => x.action === "create expense").length} lignes (${total(n("bank", (x) => x.action === "create expense"))})`, original: "Débits du compte", v1: `Dépenses payées par le compte, au jour du relevé${note("annual.directDebits") ? ` (${note("annual.directDebits")})` : ""} — catégorie de la règle apprise, sinon celle que le libellé désigne`, reason: "Libellé explicite ; mêmes opérations que celles de novembre", evidence: "Relevé bancaire", alternatives: "En attente", impact: "Charges prélevées sur le compte présentes sur l'année", uncertainty: "Catégories à confirmer", approval: CHOICE, confidence: "élevée", reversal: std.reversal },
    { id: "M-62", title: "Frais bancaires, intérêts et remises", nature: ["fact"], sources: `${n("bank", (x) => x.action === "create fee").length} frais ou intérêts, ${n("bank", (x) => x.action === "create refund").length} remise(s) rattachée(s), ${g("interest-rebate-unpaired")?.n ?? 0} remise(s) en attente`, original: "Lignes de frais, d'intérêts et de remise", v1: `Frais et intérêts prélevés par la banque${note("annual.bankInterest") ? ` (${note("annual.bankInterest")})` : ""} : dépenses (frais bancaires, frais financiers). Une remise d'intérêts est un remboursement rattaché à la ligne d'intérêts de même date et de même taux ; sans ligne correspondante, elle reste en attente`, reason: "Libellés explicites de la banque", evidence: "Relevé bancaire", alternatives: "Remises en revenu (faux)", impact: "Coût réel des intérêts bancaires, période par période", uncertainty: "Remises sans ligne d'intérêts", approval: USER, ...std },
    { id: "M-63", title: "Lignes de prêt du relevé annuel", nature: ["fact", "open"], sources: `${A.loanRepayments.length} lignes explicites ; ${pend("loan-unsplit")} sans répartition ; ${pend("loan-irregular-month")} d'un mois irrégulier`, original: "Débits et crédits de prêt", v1: `Une ligne que la banque nomme « capital » est un remboursement de capital seul ; une ligne « intérêts sur prêt », un remboursement d'intérêts seuls (dépense). Les échéances d'un seul tenant restent en attente (comme M-51). Le mois irrégulier (${A.irregularMonths.join(", ") || "aucun"}${note("annual.irregularMonth") ? ` : ${note("annual.irregularMonth")}` : ""}) est laissé entièrement en attente`, reason: "Votre consigne : identifier les mouvements de prêt quand la preuve suffit ; ne pas inventer de répartition ; ne pas classer une échéance entière en dépense ou en capital", evidence: "Libellés de la banque ; un seul prêt existait à ces dates", alternatives: "Tout laisser en attente ; déduire la répartition du restant dû (non retenu)", impact: "Intérêts explicites comptés en dépenses ; restant dû inchangé (déclarations postérieures)", uncertainty: "Répartition des échéances d'un seul tenant ; rattachement des lignes sans numéro au prêt existant", approval: CHOICE, confidence: "moyenne", reversal: std.reversal },
    { id: "M-64", title: "Prélèvements d'autres émetteurs de cartes", nature: ["open"], sources: pend("other-card-issuer"), original: "Débits au nom d'autres émetteurs", v1: "En attente : aucune carte correspondante n'est déclarée ; rien n'est rattaché à la carte déclarée", reason: "Votre consigne : ne pas supposer que le compte et la carte déclarés décrivent tous les moyens de paiement de 2026", evidence: "Libellés du relevé bancaire", alternatives: "Les rattacher à la carte déclarée (faux) ; créer une carte (non déclarée par vous)", impact: "Sorties absentes du grand livre (présentes dans les soldes déclarés) ; les dépenses payées par ces cartes sont inconnues", uncertainty: "Cartes concernées, encore actives ou non", approval: MAY_WAIT, confidence: "élevée", reversal: "Déclarer la carte puis traiter les lignes en attente" },
    { id: "M-65", title: "Virements, chèques et crédits de nature indéterminée", nature: ["open"], sources: `virements : ${pend("bank-transfer")} ; chèques : ${pend("cheque")} ; crédits : ${pend("credit-undetermined")}`, original: "Lignes du relevé bancaire", v1: "En attente, regroupés", reason: "Votre consigne : ne pas déduire la nature d'un virement ou d'un crédit de son seul sens", evidence: "Le relevé ne nomme ni l'objet ni, souvent, le tiers", alternatives: "Revenus / dépenses « Autre »", impact: "Revenus et dépenses de ces mois incomplets d'autant ; flux bancaires enregistrés incomplets (soldes déclarés exacts)", uncertainty: "Nature de chaque ligne", approval: MAY_WAIT, confidence: "élevée", reversal: "Traiter les lignes en attente dans Imports" },
    { id: "M-66", title: "Soldes bancaires de l'année", nature: ["fact"], sources: `${A.balanceChain.proven} jours mouvementés`, original: "Colonne « solde » du relevé annuel", v1: `${A.balances.length} soldes de fin de mois déclarés (dernier jour mouvementé de chaque mois), en plus de ceux de novembre ; dernier : ${A.balanceChain.last?.date}`, reason: "Soldes historiques prouvés, sans alourdir l'historique d'un solde par jour", evidence: "Chaque fin de journée = veille + mouvements du jour, sur toute l'année ; mêmes valeurs que les soldes de novembre déjà déclarés", alternatives: "Un solde par jour mouvementé", impact: "Solde du compte connu à chaque fin de mois de 2026", uncertainty: "Aucune", approval: USER, ...std, confidence: "certaine" },
    { id: "M-67", title: "Achats par carte de l'ancienne application absents de l'export annuel", nature: ["open"], sources: `${d.legacyUnmatched.length - d.legacyNowMatched.length} transaction(s)`, original: "Achats saisis à la main, moyen « carte »", v1: "Conservés, débit estimé, non rapprochés ; aucune ligne de l'export annuel ne leur correspond (même carte, même montant, à trois jours près)", reason: "Aucune preuve de débit sur la carte déclarée", evidence: "Export annuel de la carte", alternatives: "Les supprimer (perte de données) ; les rattacher à une ligne proche (non prouvé)", impact: "Dépenses de novembre comptées, mais non confirmées par un relevé ; leur débit estimé n'aura peut-être jamais lieu sur cette carte", uncertainty: "Autre carte (M-64), montant saisi différemment, ou autre moyen de paiement", approval: MAY_WAIT, confidence: "moyenne", reversal: "Corriger le moyen de paiement ou le montant" },
    { id: "M-68", title: "Corrections du moteur d'import V1", nature: ["tech"], sources: "Formats réels des deux exports", original: "—", v1: "Quatre corrections de l'application (testées) : classeur à plusieurs feuilles lu en entier ; un prélèvement par jour de débit (jours voisins non confondus) ; prélèvement attendu porté au total quand un relevé ultérieur ajoute des lignes ; plusieurs mensualités d'un même achat dans un seul relevé, et deux achats identiques distingués par leur jour d'achat", reason: "Sans elles l'export annuel de la carte ne pouvait pas être importé fidèlement", evidence: "Tests d'intégration ajoutés ; suite complète verte", alternatives: "Découper ou retoucher les fichiers (écarté : les originaux ne sont pas modifiés)", impact: "Aucun sur les données existantes de preprod", uncertainty: "Retraits par carte et autres émetteurs : non traités (M-57, M-64 ; tickets de backlog)", approval: CHOICE, confidence: "élevée", reversal: "Annuler le commit" },
    { id: "M-69", title: "Paiements futurs de l'achat financé", nature: ["user", "interp"], sources: `${financed.length} achat financé ; ${financed[0]?.p.financed?.count ?? 0} paiements futurs`, original: "Non représentés (simulation consolidée : échéancier partiel)", v1: `Les ${financed[0]?.p.financed?.count ?? 0} paiements futurs de ${money(financed[0]?.p.financed?.amount ?? null)} sont dans l'échéancier de l'achat jusqu'à le solder (${money(sum((financed[0]?.p.future ?? []).map((f) => f.amount)))}) ; l'excédent (${money(estimate)}) est une opération prévue une seule fois, au montant marqué « estimé » : présente dans l'échéancier des opérations prévues et dans les projections, jamais une dépense enregistrée`, reason: "Votre décision du 2026-12-09 : inclure ces paiements dans l'échéancier et les projections ; ne pas enregistrer d'intérêts non vérifiés comme dépense ; ne pas dupliquer l'achat ; ne pas inventer de répartition", evidence: "Mensualités déjà listées par les relevés (même montant) ; nombre de paiements de l'émetteur ; votre approbation", alternatives: "Laisser l'échéancier partiel (dette et projections sous-évaluées) ; frais de financement enregistrés en dépense (écarté : non vérifiés) ; répartir chaque paiement entre capital et intérêts (écarté : inventé)", impact: `Reste à payer de cet achat : ${money(sum((financed[0]?.expected ?? []).map((s) => Number(s.amount))) + estimate)} ; total des six achats : ${money(d.remainingAll)}`, uncertainty: "Répartition réelle capital / intérêts de chaque paiement : inconnue. Limite du modèle : l'échéancier d'un achat ne peut pas dépasser son montant, donc les paiements soldent l'achat jusqu'au dernier, dont l'excédent est l'estimation", approval: "Oui — décision du 2026-12-09", confidence: "élevée", reversal: "Modifier l'échéancier de l'achat ; supprimer ou confirmer l'opération prévue quand le coût réel est connu" },
    { id: "M-70", title: CONFIG.privateNotes?.["M-70.title"] ?? "Revenu confirmé pour un crédit au libellé différent", nature: ["user"], sources: `${confirmedIncome.length} ligne (${total(confirmedIncome)})`, original: "Crédit en attente dans la simulation consolidée (libellé différent des mois précédents)", v1: "Revenu « salaire » à la date du relevé, rapproché de sa ligne ; règle limitée à ce seul mouvement (date et montant) ; aucune règle récurrente", reason: "Votre confirmation du 2026-12-09", evidence: "Ligne du relevé bancaire ; même montant que le salaire du mois précédent", alternatives: "—", impact: "Revenus de décembre connus pour ce montant", uncertainty: "Aucune", approval: "Oui — décision du 2026-12-09", confidence: "certaine", reversal: std.reversal },
  ];
}
