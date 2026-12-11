/**
 * Phase 12.6 (DECISIONS D-041) — verifies what the real-data branch actually holds, independently of the run that
 * wrote it: everything is read back from the persisted rows (persisted.ts), recalculated by the application's own
 * engines, and compared with (a) the sources themselves and (b) the approved result recomputed in memory.
 * READ ONLY on the real-data branch. The re-import check needs drafts, so it runs on a disposable copy of the branch
 * (`--copy <credential name> <endpoint id>`), never on the branch itself.
 *
 *   node --conditions=react-server --import tsx scripts/legacy-migration/verify-real.ts --out <final folder> [--copy <name> <endpoint>]
 *     [--write-baseline <private json> | --baseline <private json>] [--target <credential name> <endpoint> --production-owner]
 *
 * Phase 13 (D-1 option B): `--target` reads a production candidate (a branch of the real-data branch, never an
 * environment's endpoint) instead of the real-data branch; `--production-owner` reads it as the production identity
 * of the owner map — the identity its data was rewritten to.
 *
 * Phase 12.7: after the changes the user approved, the 12.6 reference (recomputed in memory) stays as it is; a second,
 * private baseline holds the approved state (`--write-baseline`, never overwritten: earlier ones are kept). With
 * `--baseline`, the persisted state must equal that approved state exactly, and every difference from the 12.6
 * reference must be one the baseline recorded as intentional — any other is reported as unexpected.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import process from "node:process";

import { sql } from "drizzle-orm";

import { reimportPreview } from "./annual";
import { manifestPath } from "./manifest.mjs";
import { persistedDifferences, persistedSummary } from "./persisted";
import { destinationCtx, openTarget, simulateReference } from "./pipeline";
import { money, table } from "./report";
import { CONFIG, loadSource, readStatement, today } from "./reconstruct";
import { DEFAULT_DUMP, sha256 } from "./source.mjs";
import { differences, invariantFailures, verificationSql } from "./verify-sql.mjs";

const args = process.argv.slice(2);
const out = args.includes("--out") ? args[args.indexOf("--out") + 1]! : null;
const copy = args.includes("--copy") ? { name: args[args.indexOf("--copy") + 1]!, endpoint: args[args.indexOf("--copy") + 2]! } : null;
if (!out) throw new Error("usage: --out <final folder> [--copy <name> <endpoint>] [--write-baseline <file> | --baseline <file>]");
const writeBaseline = args.includes("--write-baseline") ? args[args.indexOf("--write-baseline") + 1]! : null;
const baselinePath = args.includes("--baseline") ? args[args.indexOf("--baseline") + 1]! : null;
interface Baseline {
  at: string;
  /** The approved changes this state contains (private plans and their application reports). */
  approved: string[];
  /** The issuer's files imported since 12.6 (SHA-256). */
  files: string[];
  /** Families that differ from the 12.6 reference because of those changes — intentional overrides. */
  intentional: string[];
  summary: Awaited<ReturnType<typeof persistedSummary>>;
}
const baseline = baselinePath ? (JSON.parse(readFileSync(baselinePath, "utf8")) as Baseline) : null;
const targets = JSON.parse(readFileSync(new URL("../cli-targets.json", import.meta.url), "utf8")) as { real: { endpointId: string } };
const src = loadSource();
const target = args.includes("--target") ? { name: args[args.indexOf("--target") + 1]!, endpoint: args[args.indexOf("--target") + 2]! } : { name: "v1-real", endpoint: targets.real.endpointId };
const productionOwner = args.includes("--production-owner")
  ? (JSON.parse(readFileSync(`${homedir()}/expenses-backups/phase12/owner-map.json`, "utf8")) as { destinations: { production: { ownerId: string } } }).destinations.production.ownerId
  : null;
const ctx = productionOwner ? { ...destinationCtx(src), ownerId: productionOwner } : destinationCtx(src);
const checks: { name: string; ok: boolean; detail: string }[] = [];
const check = (name: string, ok: boolean, detail = "") => {
  checks.push({ name, ok, detail });
  console.log(`${ok ? "pass" : "FAIL"}  ${name}`);
};
const sum = (xs: readonly number[]) => xs.reduce((a, b) => a + b, 0);

console.log("reference: recomputing the approved result in memory…");
const reference = await simulateReference(src, ctx);
const { db, close } = openTarget(target.name, target.endpoint);
try {
  const q = async <T extends Record<string, unknown>>(text: string): Promise<T[]> => ((await db.execute(sql.raw(text))) as unknown as { rows: T[] }).rows;
  const real = await persistedSummary(db, ctx, today);
  const E = CONFIG.expectations;
  const { t } = src;

  // ── sources ──
  const manifest = JSON.parse(readFileSync(manifestPath(DEFAULT_DUMP), "utf8")) as { fingerprint: unknown };
  const [fp] = await q<{ r: unknown }>(verificationSql());
  const legacyDiff = differences(manifest.fingerprint, fp!.r).filter((x: string) => !["counts.migrations", "content.migrations"].includes(x));
  check("intégrité des sources : les tables de l'ancienne application dans la branche sont toujours identiques au manifeste de la sauvegarde (rien n'y a été modifié)", legacyDiff.length === 0 && invariantFailures(fp!.r).length === 0, legacyDiff.join(", "));
  const files = [await readStatement("card"), await readStatement("bank"), await readStatement("card", "annual"), await readStatement("bank", "annual")];
  const added = baseline?.files ?? [];
  check(
    "intégrité des sources : les relevés importés sont les originaux conservés (empreinte SHA-256 de chaque fichier enregistrée par l'import)",
    real.batches.length === 4 + added.length && files.every((f) => real.batches.some((b) => b[1] === f.sha && b[2] === "applied")) && added.every((sha) => real.batches.some((b) => b[1] === sha && b[2] === "applied")),
    `${real.batches.length} imports appliqués`,
  );

  // ── the persisted state against the approved result (12.6), or the approved state (12.7 baseline) ──
  const expected = baseline?.summary ?? reference.persisted;
  const diff = persistedDifferences(expected, real);
  const from126 = persistedDifferences(reference.persisted, real);
  if (baseline) {
    check("état persistant identique à l'état approuvé de référence 12.7 (toutes les tables, tous les totaux, sans identifiants)", diff.length === 0, diff.join(", "));
    const unexpected = from126.filter((k) => !baseline.intentional.includes(k));
    check("écarts avec la référence 12.6 : uniquement ceux que les changements approuvés expliquent (dérogations voulues) ; aucun écart inattendu", unexpected.length === 0, unexpected.length ? `inattendus : ${unexpected.join(", ")}` : `voulus : ${from126.join(", ")}`);
  } else check("état persistant identique au résultat approuvé recalculé en mémoire (toutes les tables, tous les totaux, sans identifiants)", diff.length === 0, diff.join(", "));
  check("nombre de lignes de chaque table V1 identique à la référence", JSON.stringify(real.tables) === JSON.stringify(expected.tables), `${Object.keys(real.tables).length} tables`);

  // ── counts: source → destination ──
  const personal = t.receipts.filter((r) => !r.from_friend);
  const rc = (kind: string) => real.receipts.filter((r) => r[0] === kind);
  if (baseline) check("tickets : ceux de la source, avec les seuls changements de type approuvés (payés par un tiers) ; chaque ticket personnel ou payé par un tiers porte sa transaction ; aucun ticket externe n'en porte", JSON.stringify(real.receipts) === JSON.stringify(expected.receipts) && sum(real.receipts.map((r) => Number(r[2]))) === t.receipts.length, real.receipts.map((r) => `${r[0]} ${r[2]}`).join(", "));
  else check("tickets : autant de tickets personnels et externes que dans la source ; chaque ticket personnel porte sa transaction ; aucun ticket externe n'en porte (exclus des dépenses)", sum(rc("personal").map((r) => Number(r[2]))) === personal.length && sum(rc("personal").map((r) => Number(r[3]))) === personal.length && sum(rc("external").map((r) => Number(r[2]))) === t.receipts.length - personal.length && sum(rc("external").map((r) => Number(r[3]))) === 0 && real.receipts.every((r) => r[1] === "final"), `${personal.length} personnels, ${t.receipts.length - personal.length} externes`);
  const paid = sum(t.receipt_items.map((i) => Math.round((i.quantity_milli * i.unit_price) / 1000) - i.discount + i.deposit));
  check("catalogue et historique des prix : produits, codes-barres, lignes de tickets et observations de prix identiques à la source, au centime", real.catalog.products === t.products.length && real.catalog.barcodes === t.products.filter((p) => p.barcode).length && real.catalog.items === t.receipt_items.length && real.catalog.observations === t.receipt_items.length && real.catalog.paid === paid, `${real.catalog.products} produits, ${real.catalog.observations} observations`);
  // every legacy operation that became a V1 operation keeps its key (the unsplit loan repayment stays a pending bank line: no operation)
  const legacyKeys = t.transactions.filter((x) => x.import_key && reference.run.core.v1Tx.has(x.id)).length;
  check("provenance : chaque clé d'import de l'ancienne application est conservée sur son opération", real.provenance === legacyKeys, `${real.provenance} clés`);

  // ── obligations, budgets ──
  const obligations = baseline ? expected.obligations : E.obligations;
  check("obligations de remise en espèces : exactement celles attendues par l'utilisateur" + (baseline ? " après les changements approuvés" : ""), real.obligations.count === obligations.count && real.obligations.total === obligations.total, `${real.obligations.count} obligations`);
  const budgetMonths = new Set(real.budgets.filter((b) => b[2] !== null).map((b) => b[1]));
  check("budgets historiques : un montant pour le seul mois de l'ancienne application ; plus rien ensuite", budgetMonths.size === 1 && budgetMonths.has(CONFIG.budgetsOnlyFor) && real.budgets.filter((b) => b[2] !== null).length === t.goals.filter((g) => g.scope === "category").length, [...budgetMonths].join(","));

  // ── income and expenses, recalculated by the V1 engine on the persisted rows ──
  const monthly = real.monthly as [string, number, number, number, number, number, number, number, number][];
  const month = (m: string) => monthly.find((x) => x[0] === m)!;
  const nov = month(CONFIG.budgetsOnlyFor);
  const dec = month(today.slice(0, 7));
  const incomeOf = (m: string) => sum(real.transactions.filter((x) => x[0] === "income" && x[1] === m).map((x) => Number(x[4])));
  check("revenus et dépenses de novembre et décembre : le moteur comptable, relancé sur les données persistées, donne les revenus d'une lecture directe des opérations", nov[1] === incomeOf(nov[0]) && dec[1] === incomeOf(dec[0]) && nov[1] === E.income.total, "");
  const confirmedSalary = CONFIG.annual.bank.rules.find((r) => r.group === "income-confirmed");
  check("décembre : le salaire confirmé par l'utilisateur est un revenu, rapproché de sa ligne de relevé", !!confirmedSalary && dec[1] === confirmedSalary.amount && !real.pending.some((x) => x[0] === "bank" && x[1] === confirmedSalary.date && x[2] === confirmedSalary.amount), "");

  // ── bank movements: statement = confirmed ledger + pending ──
  const bankSt = files[3]!;
  const months = [...new Set(bankSt.lines.map((l) => l.date.slice(0, 7)))].sort();
  const bankRows = await q<{ month: string; kind: string; amount: string }>(`select to_char(s.date, 'YYYY-MM') as month, t.kind, s.amount::text as amount from fin.transaction_settlements s join fin.transactions t on t.id = s.transaction_id join fin.accounts a on a.id = s.account_id where s.owner_id = '${ctx.ownerId}' and a.type = 'bank' and s.status = 'confirmed' and s.date is not null`);
  const IN = new Set(["income", "borrowing", "refund", "reimbursement", "collection"]);
  const flow = months.map((m) => {
    const st = bankSt.lines.filter((l) => l.date.startsWith(m)).map((l) => l.amount);
    const led = bankRows.filter((r) => r.month === m).map((r) => (IN.has(r.kind) ? 1 : -1) * Number(r.amount));
    const pend = real.pending.filter((x) => x[0] === "bank" && String(x[1]).startsWith(m)).map((x) => Number(x[2]));
    const io = (xs: number[]) => ({ in: sum(xs.filter((x) => x > 0)), out: -sum(xs.filter((x) => x < 0)) });
    return { m, statement: io(st), ledger: io(led), pending: { ...io(pend), n: pend.length } };
  });
  check("mouvements bancaires, mois par mois : lignes du relevé = mouvements confirmés du grand livre + lignes en attente, au centime", flow.every((f) => f.statement.in === f.ledger.in + f.pending.in && f.statement.out === f.ledger.out + f.pending.out), flow.filter((f) => f.statement.in !== f.ledger.in + f.pending.in || f.statement.out !== f.ledger.out + f.pending.out).map((f) => f.m).join(", "));

  // ── card settlements ──
  const bills = real.bills as [string, string, number, number, number, number][];
  const issuer = new RegExp(CONFIG.annual.bank.rules.find((r) => r.decision === "bill")!.pattern);
  const issuerLines = bankSt.lines.filter((l) => issuer.test(l.description));
  const confirmedBills = bills.filter((b) => b[1] === "confirmed");
  check("prélèvements de carte : chaque débit de l'émetteur au relevé bancaire est un prélèvement confirmé, à sa date et pour son montant, rapproché d'une seule ligne", confirmedBills.length === issuerLines.length && issuerLines.every((l) => confirmedBills.some((b) => b[0] === l.date && b[2] === -l.amount)) && confirmedBills.every((b) => b[5] === 1), `${confirmedBills.length} prélèvements confirmés, ${bills.length - confirmedBills.length} attendus`);

  // ── loans, instalments ──
  const loans = real.commitments.filter((c) => c.type === "loan");
  check("prêts : restant dû = déclaration de la banque à sa date, pour chaque prêt", loans.length === CONFIG.loans.length && CONFIG.loans.every((l) => loans.some((c) => c.outstanding === l.outstanding.amount && c.basis === "declared" && c.declared?.[0] === l.outstanding.date && c.declared?.[1] === l.outstanding.amount)), `${loans.length} prêts`);
  const plans = real.commitments.filter((c) => c.type === "installment");
  const remaining = sum(plans.map((c) => sum((c.schedule ?? []).filter((l) => l[2] !== "settled").map((l) => Number(l[1])))));
  const planned = sum(real.planned.map((p) => Number(p[3])));
  const overdue = plans.flatMap((c) => (c.schedule ?? []).filter((l) => l[2] === "due"));
  check("achats en plusieurs fois : reste à payer (échéanciers + coût de financement estimé) = total attendu par l'utilisateur ; aucune mensualité passée affichée comme due", plans.length === CONFIG.installmentPlans.length && (!E.installments || (remaining + planned === E.installments.allRemaining && planned === E.installments.financingEstimate)) && overdue.length === 0, `${plans.length} achats`);

  // ── balances ──
  const bankSnapshots = real.snapshots.filter((s) => s[0] === "bank");
  check("soldes déclarés : uniquement pour le compte courant, tous repris des soldes imprimés par les relevés ; aucun solde inventé pour les espèces ou Cibus", real.snapshots.length === bankSnapshots.length && bankSnapshots.length === reference.persisted.snapshots.length && real.accounts.filter((a) => a[0] !== "bank").every((a) => a[2] === null), `${bankSnapshots.length} soldes`);

  // ── isolation, duplicates, side effects ──
  const owners = await q<{ n: string }>(`select count(distinct owner_id)::text as n from fin.transactions`);
  check("isolation : toutes les lignes V1 appartiennent au seul propriétaire de destination", real.foreign === 0 && Number(owners[0]!.n) === 1, "");
  check("aucun doublon dans les données persistées : aucune ligne de relevé en double, aucun règlement ni opération rapproché deux fois, aucun brouillon d'import laissé", Object.values(real.duplicates).every((v) => v === 0), JSON.stringify(real.duplicates));
  const zero = ["month_closings", "closing_versions", "envelope_closings", "report_versions", "email_recipients", "email_deliveries", "jobs"].filter((k) => k in real.tables);
  check("aucun e-mail, aucun rapport, aucune clôture, aucune tâche planifiée", zero.length >= 4 && zero.every((k) => real.tables[k] === 0), zero.map((k) => `${k}=${real.tables[k]}`).join(" "));
  check("aucune donnée d'acceptation synthétique : la branche ne contient que les données de la source et ce que la reconstruction en a tiré (mêmes tables, mêmes nombres que la référence ; un seul propriétaire)", JSON.stringify(real.tables) === JSON.stringify(expected.tables) && real.foreign === 0, "");
  if (baseline) check("journal d'audit : exactement celui de l'état approuvé — rien n'a été écrit depuis", JSON.stringify(real.audit) === JSON.stringify(expected.audit), real.audit.map((a) => `${a[0]}=${a[1]}`).join(", "));
  else check("journal d'audit : origines « restore » et « import » uniquement", real.audit.every((a) => a[0] === "restore" || a[0] === "import"), real.audit.map((a) => `${a[0]}=${a[1]}`).join(", "));
  check("couverture : compte courant et carte sur la période imprimée par leurs relevés ; décembre incomplet ; rien pour les espèces ni Cibus", real.coverage.filter((c) => c[3]).every((c) => String(c[2]) < `${today.slice(0, 7)}-31`) && JSON.stringify(real.coverage) === JSON.stringify(expected.coverage), real.coverage.filter((c) => c[3]).map((c) => `${c[0]} ${c[1]} → ${c[2]}`).join(" ; "));

  // ── re-import, on a disposable copy only ──
  let reimport: Record<string, { lines: number; already: number; pendingAgain: number; wouldCreateOrMatch: number }> | null = null;
  if (copy) {
    const c = openTarget(copy.name, copy.endpoint);
    try {
      const before = await persistedSummary(c.db, ctx, today);
      const ids = await ((await c.db.execute(sql.raw(`select (select id from fin.cards where owner_id = '${ctx.ownerId}' limit 1) as card, (select id from fin.accounts where owner_id = '${ctx.ownerId}' and type = 'bank' limit 1) as bank`))) as unknown as { rows: { card: string; bank: string }[] }).rows[0]!;
      const periods = new Map(before.batches.map((b) => [String(b[1]), { from: String(b[3]), to: String(b[4]) }]));
      reimport = {};
      for (const [i, f] of files.entries()) reimport[["confirmedCard", "confirmedBank", "annualCard", "annualBank"][i]!] = await reimportPreview(c.db, ctx, i % 2 === 0 ? { kind: "card", cardId: ids.card } : { kind: "bank", accountId: ids.bank }, f, periods.get(f.sha)!);
      const after = await persistedSummary(c.db, ctx, today);
      const same = persistedDifferences(before, after).filter((k) => k !== "audit" && k !== "tables");
      check("réimport des quatre fichiers (sur une copie jetable de la branche) : chaque ligne est déjà connue ou toujours en attente ; aucune opération, aucun règlement, aucune ligne créés", Object.values(reimport).every((r) => r.wouldCreateOrMatch === 0 && r.already + r.pendingAgain === r.lines) && same.length === 0 && after.tables.transactions === before.tables.transactions && after.tables.transaction_settlements === before.tables.transaction_settlements && after.tables.statement_lines === before.tables.statement_lines, `${sum(Object.values(reimport).map((r) => r.lines))} lignes relues`);
      check("la copie jetable était identique à la branche vérifiée", persistedDifferences(before, real).length === 0, "");
    } finally {
      await c.close();
    }
  }

  // ── the private verification report ──
  const L: string[] = ["# Expenses V1 — Phase 12.6 : vérification des données réellement persistées (document privé)", "", `Branche \`v1-real\` (point d'accès ${targets.real.endpointId}), lue seule. Vérifié le ${new Date().toISOString()} ; date de référence ${today}. Tous les totaux ci-dessous sont recalculés à partir des lignes persistées, par les moteurs de l'application — aucun n'est repris d'un rapport précédent.`, ""];
  L.push(`**${checks.filter((c) => c.ok).length} contrôles réussis sur ${checks.length}.**`, "", table(["", "Contrôle", "Détail"], checks.map((c) => [c.ok ? "✅" : "❌", c.name, c.detail])), "");
  L.push("## Nombres : source → destination", "", table(["Élément", "Source (sauvegarde, relevés)", "Destination V1"], [
    ["Transactions de l'ancienne application", t.transactions.length, `${sum(real.transactions.filter((x) => x[0] === "expense").map((x) => Number(x[3])))} dépenses en tout (ancienne application + relevés annuels)`],
    ["Tickets personnels / externes", `${personal.length} / ${t.receipts.length - personal.length}`, `${sum(rc("personal").map((r) => Number(r[2])))} / ${sum(rc("external").map((r) => Number(r[2])))}`],
    ["Lignes de tickets ; observations de prix", t.receipt_items.length, `${real.catalog.items} ; ${real.catalog.observations}`],
    ["Produits ; codes-barres", `${t.products.length} ; ${t.products.filter((p) => p.barcode).length}`, `${real.catalog.products} ; ${real.catalog.barcodes}`],
    ["Lignes des quatre relevés", sum(files.map((f) => f.lines.length)), `${sum(real.lines.filter((l) => l[1] === "applied").map((l) => Number(l[4])))} lignes appliquées (dont déjà connues : ${sum(real.lines.filter((l) => l[1] === "applied" && l[2] === "already").map((l) => Number(l[4])))})`],
    ["Opérations V1 par nature", "—", [...real.transactions.reduce((m, x) => m.set(String(x[0]), (m.get(String(x[0])) ?? 0) + Number(x[3])), new Map<string, number>())].map(([k, v]) => `${k} ${v}`).join(" · ")],
  ]), "");
  L.push("## Totaux par mois (moteur comptable V1, données persistées)", "", table(["Mois", "Revenus", "Dépenses brutes", "Remboursements", "Dépenses nettes", "Flux externe confirmé", "Flux attendu"], monthly.map((x) => [x[0], money(x[1]), money(x[2]), money(x[3]), money(x[5]), money(x[6]), money(x[7])])), "");
  L.push("## Mouvements bancaires par mois", "", table(["Mois", "Entrées (relevé)", "Sorties (relevé)", "Entrées confirmées (V1)", "Sorties confirmées (V1)", "En attente (nb)", "Entrées en attente", "Sorties en attente"], flow.map((f) => [f.m, money(f.statement.in), money(f.statement.out), money(f.ledger.in), money(f.ledger.out), f.pending.n, money(f.pending.in), money(f.pending.out)])), "");
  L.push("## Prélèvements de carte", "", table(["Mois", "Confirmés (nb)", "Confirmés", "Opérations rattachées (net)", "Attendus"], [...new Set(bills.map((b) => b[0].slice(0, 7)))].sort().map((m) => { const c = bills.filter((b) => b[0].startsWith(m) && b[1] === "confirmed"); const e = bills.filter((b) => b[0].startsWith(m) && b[1] === "expected"); return [m, c.length, money(sum(c.map((b) => b[2]))), money(sum(c.map((b) => b[4]))), e.map((b) => `${money(b[2])} le ${b[0]}`).join(" ; ") || "—"]; })), "");
  L.push("## Prêts et achats en plusieurs fois", "", table(["Prêt (date de début)", "Capital initial", "Restant dû", "Déclaré le"], loans.map((c) => [String(c.start), money(c.principal), money(c.outstanding), String(c.declared?.[0] ?? "—")])), "");
  L.push(table(["Achat", "Montant", "Mensualités confirmées", "Mensualités attendues", "Reste dans l'échéancier"], plans.map((c) => { const s = c.schedule ?? []; return [String(c.purchase?.[0]), money(Number(c.purchase?.[1])), s.filter((l) => l[2] === "settled").length, s.filter((l) => l[2] !== "settled").length, money(sum(s.filter((l) => l[2] !== "settled").map((l) => Number(l[1]))))]; })), "");
  L.push(`Reste à payer pour les ${plans.length} achats : **${money(remaining + planned)}** = échéanciers ${money(remaining)} + coût de financement estimé ${money(planned)} (opération prévue, non confirmée).`, "");
  L.push("## Obligations, budgets, soldes", "", `- Obligations de remise en espèces : **${real.obligations.count}**, total **${money(real.obligations.total)}**.`, `- Budgets : ${real.budgets.filter((b) => b[2] !== null).length} montants, tous pour ${[...budgetMonths].join(", ")}.`, `- Soldes bancaires déclarés : ${bankSnapshots.length} ; dernier : ${money(Number(bankSnapshots.at(-1)?.[2]))} au ${bankSnapshots.at(-1)?.[1]}.`, `- Lignes de relevé en attente : ${real.pending.length} (${real.pending.filter((x) => x[0] === "bank").length} banque, ${real.pending.filter((x) => x[0] === "card").length} carte).`, "");
  if (reimport) L.push("## Réimport (copie jetable)", "", table(["Fichier", "Lignes", "Déjà connues", "Toujours en attente", "Nouvelles"], Object.entries(reimport).map(([k, r]) => [k, r.lines, r.already, r.pendingAgain, r.wouldCreateOrMatch])), "");
  L.push("## Écarts avec la simulation consolidée approuvée (61 contrôles)", "", diff.length === 0 ? "Aucun écart entre la base et le résultat approuvé recalculé avec les décisions finales. Par rapport à la simulation consolidée du 2026-12-09 (avant les décisions finales), deux différences voulues : le salaire de décembre est un revenu rapproché (il était en attente), et les paiements futurs de l'achat financé sont dans l'échéancier avec le coût de financement estimé en opération prévue (l'échéancier était partiel)." : `Parties différentes : ${diff.join(", ")}.`, "");
  writeFileSync(`${out}/verification-12.6.md`, `${L.join("\n")}\n`, { mode: 0o600, flag: "wx" });
  writeFileSync(`${out}/verification-12.6.json`, `${JSON.stringify({ today, endpoint: targets.real.endpointId, checks, persistedDigest: sha256(JSON.stringify(real)), referencePersistedDigest: sha256(JSON.stringify(reference.persisted)), differences: diff, reimport }, null, 2)}\n`, { mode: 0o600, flag: "wx" });
  if (writeBaseline) {
    const approved = args.includes("--approved") ? args[args.indexOf("--approved") + 1]!.split(",") : [];
    const known = new Set(files.map((f) => f.sha));
    const b: Baseline = { at: new Date().toISOString(), approved, files: real.batches.map((x) => String(x[1])).filter((sha) => !known.has(sha)), intentional: from126, summary: real };
    writeFileSync(writeBaseline, JSON.stringify(b), { mode: 0o600, flag: "wx" });
    console.log(`baseline written (${from126.length} intentional difference families recorded)`);
  }
  const failed = checks.filter((c) => !c.ok).length;
  console.log(`\nverification: ${checks.length - failed} / ${checks.length} checks passed — report written in ${out.split("/").pop()}`);
  process.exitCode = failed ? 1 : 0;
} finally {
  await close();
}
