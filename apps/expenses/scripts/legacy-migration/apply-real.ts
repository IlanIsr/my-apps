/**
 * Phase 12.5 (DECISIONS D-041) — applies the approved sequence to the dedicated real-data branch: the one-time
 * reconstruction, then the statements through the standard V1 import. Temporary tooling, deleted after the cutover.
 *
 * Guards, all checked before the first write:
 * - the database is the `real` target of scripts/cli-targets.json, named by its protected credential file — never an
 *   endpoint of production, preprod, e2e or test;
 * - a recovery checkpoint (a Neon branch taken from the destination) is named explicitly;
 * - the V1 schema of the destination is empty, for every owner;
 * - no email, scheduled-job or AI credential is present in the environment;
 * - the approved result is recomputed first in memory and all its checks pass.
 * After the writes, what the database holds is read back and compared with that reference (id-free summary).
 * A failure never retries: the destination is restored from the checkpoint first (RESTORE.md §7).
 *
 *   node --conditions=react-server --import tsx scripts/legacy-migration/apply-real.ts --checkpoint <branch id> [--apply]
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import process from "node:process";

import { sql } from "drizzle-orm";

import { annualDecisions, renderConsolidated } from "./consolidated";
import { persistedDifferences, persistedSummary } from "./persisted";
import { destinationCtx, openTarget, runPipeline, simulateReference } from "./pipeline";
import { buildRegister } from "./register";
import { money, renderReport, table } from "./report";
import { loadSource, today } from "./reconstruct";
import { PROTECTED_DIR, sha256 } from "./source.mjs";

const args = process.argv.slice(2);
const checkpoint = args.includes("--checkpoint") ? args[args.indexOf("--checkpoint") + 1] : null;
const apply = args.includes("--apply");
const say = (ok: boolean, text: string) => console.log(`${ok ? "pass" : "FAIL"}  ${text}`);
const stop = (text: string): never => {
  console.error(`refused: ${text}`);
  process.exit(2);
};
if (!checkpoint || !/^br-[a-z0-9-]+$/.test(checkpoint)) stop("name the recovery checkpoint: --checkpoint <branch id>");
for (const v of ["RESEND_API_KEY", "CRON_SECRET", "AI_GATEWAY_API_KEY", "AI_PHOTO_ENABLED", "DATABASE_URL"]) if (process.env[v]) stop(`the environment holds ${v}: nothing but the protected credential file may configure this run`);

const targets = JSON.parse(readFileSync(new URL("../cli-targets.json", import.meta.url), "utf8")) as { real: { endpointId: string } };
const src = loadSource();
const ctx = destinationCtx(src);
const { db, close } = openTarget("v1-real", targets.real.endpointId);
const started = Date.now();
const elapsed = () => `${Math.round((Date.now() - started) / 1000)} s`;
let wrote = false;
try {
  // the destination: every V1 table empty (any owner); the journal complete
  const rows = (await db.execute(sql.raw(`select coalesce(sum((xpath('/row/c/text()', query_to_xml(format('select count(*) as c from fin.%I', table_name), false, true, '')))[1]::text::bigint), 0)::int as n, count(*)::int as tables from information_schema.tables where table_schema = 'fin' and table_type = 'BASE TABLE'`))) as unknown as { rows: { n: number; tables: number }[] };
  const journal = ((await db.execute(sql.raw(`select count(*)::int as n from drizzle.__drizzle_migrations`))) as unknown as { rows: { n: number }[] }).rows[0]!.n;
  const expected = (JSON.parse(readFileSync(new URL("../../drizzle/meta/_journal.json", import.meta.url), "utf8")) as { entries: unknown[] }).entries.length;
  say(rows.rows[0]!.tables > 0 && rows.rows[0]!.n === 0, `destination: the V1 schema exists and holds no row (${rows.rows[0]!.tables} tables)`);
  say(journal === expected, `destination: the journal holds every migration (${journal} / ${expected})`);
  if (rows.rows[0]!.n !== 0 || rows.rows[0]!.tables === 0 || journal !== expected) stop("the destination is not the empty V1 schema this run requires");

  // the approved result, recomputed in memory: every check must pass before anything is written
  console.log("reference: recomputing the approved result in memory…");
  const reference = await simulateReference(src, ctx);
  const referenceChecks = [...reference.stage1.checks, ...reference.built.checks];
  say(referenceChecks.every((c) => c.ok), `reference: ${referenceChecks.filter((c) => c.ok).length} / ${referenceChecks.length} checks of the approved sequence pass in memory (${elapsed()})`);
  if (!referenceChecks.every((c) => c.ok)) stop("the approved sequence does not pass its checks in memory: nothing written");
  if (!apply) {
    console.log("\npre-flight only: nothing written (add --apply)");
    process.exit(0);
  }

  // ── the writes ──
  wrote = true;
  const p = await runPipeline(db, ctx, src, (stage) => console.log(`apply: ${stage}… (${elapsed()})`));
  const checks = [...p.built.checks, { name: `reconstruction des données de l'ancienne application : ${p.stage1.checks.filter((c) => c.ok).length} contrôles réussis sur ${p.stage1.checks.length}`, ok: p.stage1.checks.every((c) => c.ok), detail: p.stage1.checks.filter((c) => !c.ok).map((c) => c.name.slice(0, 60)).join(" ; ") }];
  const persisted = await persistedSummary(db, ctx, today);
  const diff = persistedDifferences(reference.persisted, persisted);
  checks.push({ name: "état persistant : ce que la base contient, relu indépendamment de l'exécution, est identique au résultat approuvé recalculé en mémoire (résumé sans identifiants)", ok: diff.length === 0, detail: diff.join(", ") });
  checks.push({ name: "résultat de l'exécution identique à celui de la simulation (empreinte des deux rapports)", ok: p.digest === reference.digest, detail: "" });
  for (const c of p.stage1.checks) say(c.ok, `reconstruction — ${c.name}`);
  for (const c of checks) say(c.ok, c.name);

  // ── private deliverables ──
  const extra = annualDecisions(p.run, p.annual, p.built);
  const register = buildRegister(src, p.run, p.stage1, extra);
  const dir = `${PROTECTED_DIR}/phase12/final-${new Date().toISOString().replace(/[:.]/g, "-")}`;
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const put = (name: string, text: string) => writeFileSync(`${dir}/${name}`, text, { mode: 0o600, flag: "wx" });
  const head = [`Écrit dans la branche de données réelles \`v1-real\` (point d'accès ${targets.real.endpointId}) le ${new Date().toISOString()} ; date de référence ${today} ; point de reprise : branche Neon \`${checkpoint}\`.`, ""];
  const stamp = `\n\n---\n\nEmpreinte du résultat (sans identifiants) : \`${p.digest}\` — identique à la simulation approuvée recalculée en mémoire : ${p.digest === reference.digest ? "oui" : "NON"}.\n`;
  const rotationFile = `${PROTECTED_DIR}/phase12/rotation-C/resultats.md`;
  const rotation = readFileSync(rotationFile, "utf8").trim().split("\n");
  put("rapport-reconstruction.md", `${head.join("\n")}\n${renderReport(src, p.run, p.stage1, p.stage1.checks)}\n${register.sections}${stamp}`);
  put("rapport-rapprochement.md", `${head.join("\n")}\n${renderConsolidated(p.run, p.stage1, p.annual, p.built, checks, rotation, extra)}${stamp}`);
  put("registre-decisions.md", `${register.register}\n`);
  put("ledger.json", `${JSON.stringify({ destination: "v1-real", map: p.run.ledger.map, issues: p.run.ledger.issues, decisions: p.run.decisions, annual: p.annual.log }, null, 2)}\n`);
  const d = p.built.data;
  put(
    "operations-en-attente.md",
    [
      "# Opérations non résolues, par type (document privé)", "", "Toutes restent en attente dans la V1, avec leur ligne de relevé d'origine ; aucune n'est une dépense ni un revenu tant que vous ne l'avez pas décidée.", "",
      table(["Relevé", "Groupe", "Lignes", "Mois", "Du", "Au", "Entrées", "Sorties", "Pourquoi"], d.groups.map((g) => [g.source === "card" ? "carte" : "banque", g.group, g.n, g.months, g.from, g.to, money(g.in), money(g.out), g.why])), "",
      `Achats « carte » de l'ancienne application absents des relevés de la carte déclarée : ${d.legacyUnmatched.length - d.legacyNowMatched.length} (${money(d.legacyUnmatched.filter((u) => !d.legacyNowMatched.includes(u)).reduce((s, u) => s + u.x.amount, 0))}).`, "",
      "## Détail des lignes en attente", "", table(["Relevé", "Groupe", "Date", "Montant"], d.groups.flatMap((g) => g.ds.map((x) => [g.source === "card" ? "carte" : "banque", g.group, x.date, money(x.amount)]))),
    ].join("\n") + "\n",
  );
  put("verification-application.json", `${JSON.stringify({ today, destination: "v1-real", endpoint: targets.real.endpointId, checkpoint, digest: p.digest, referenceDigest: reference.digest, persistedDigest: sha256(JSON.stringify(persisted)), referencePersistedDigest: sha256(JSON.stringify(reference.persisted)), persistedDifferences: diff, checks, reconstruction: p.stage1.checks, seconds: Math.round((Date.now() - started) / 1000) }, null, 2)}\n`);
  const failed = checks.filter((c) => !c.ok).length + p.stage1.checks.filter((c) => !c.ok).length;
  console.log(`\napplied in ${elapsed()}: ${checks.length + p.stage1.checks.length - failed} / ${checks.length + p.stage1.checks.length} checks passed — deliverables in the protected folder (${dir.split("/").pop()})`);
  process.exitCode = failed ? 1 : 0;
} catch (e) {
  const err = e as { code?: string; name?: string; detail?: string; message?: string };
  console.error(`\nFAILED after ${elapsed()}: ${err.code ?? err.name ?? "error"}${err.detail ? ` (${String(err.detail).slice(0, 120)})` : ""}`);
  if (wrote) console.error(`The destination may be partially written. Do NOT run again: restore the destination from the checkpoint ${checkpoint} first (RESTORE.md §7).`);
  process.exitCode = 1;
} finally {
  await close();
}
