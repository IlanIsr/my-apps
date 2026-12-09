/**
 * Consolidated simulation (DECISIONS D-040), in an in-memory PGlite — no Neon database is opened:
 *   1. the one-time reconstruction of the legacy data (reconstruct.ts), verified as before;
 *   2. the two annual statements through the standard V1 import and reconciliation (annual.ts);
 *   3. the consolidated verification (consolidated.ts).
 * Run twice to prove it is deterministic. The private reports, the decision register, the ledger and the result
 * digest go to a NEW folder of the protected directory (earlier simulations are never touched); the terminal shows
 * the checks only (no amount, no name). `--verify <result.json>` compares the digest with a preserved simulation.
 *
 *   node --conditions=react-server --import tsx scripts/legacy-migration/simulate.ts [--verify <result.json>]
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import process from "node:process";

import type { Ctx } from "@/server/core";

import { importAnnual } from "./annual";
import { annualDecisions, buildConsolidated, countsOf, renderConsolidated } from "./consolidated";
import { buildRegister } from "./register";
import { buildReport, renderReport } from "./report";
import { loadSource, openDryRunDb, reconstruct, today } from "./reconstruct";
import { PROTECTED_DIR, sha256 } from "./source.mjs";

const args = process.argv.slice(2);
const src = loadSource();
const map = JSON.parse(readFileSync(`${PROTECTED_DIR}/phase12/owner-map.json`, "utf8")) as { source: { ownerId: string }; destinations: Record<string, { ownerId: string }> };
if (map.source.ownerId !== src.sourceOwner) throw new Error("the source owner is not the one of the owner mapping");
const ctx: Ctx = { ownerId: map.destinations["v1-real"]!.ownerId, origin: "restore", reason: "Migration unique depuis l'ancienne application (Phase 12)" };

async function once() {
  const { db, client } = await openDryRunDb();
  try {
    const run = await reconstruct(db, ctx, src);
    const stage1 = await buildReport(db, ctx, src, run);
    const before = await countsOf(db, ctx);
    const annual = await importAnnual(db, ctx, run);
    const built = await buildConsolidated(db, ctx, src, run, stage1, annual, before);
    return { run, stage1, annual, built, digest: sha256(JSON.stringify([stage1.summary, built.summary])) };
  } finally {
    await client.close();
  }
}

const first = await once();
const second = await once();
const deterministic = { name: "déterminisme : deux exécutions indépendantes donnent le même résultat", ok: first.digest === second.digest, detail: "empreinte du résultat sans identifiants" };
const stage1Checks = [...first.stage1.checks, deterministic];
const checks = [...first.built.checks, { name: `reconstruction des données de l'ancienne application : ${first.stage1.checks.filter((c) => c.ok).length} contrôles réussis sur ${first.stage1.checks.length} (rapport à part)`, ok: first.stage1.checks.every((c) => c.ok), detail: first.stage1.checks.filter((c) => !c.ok).map((c) => c.name.slice(0, 60)).join(" ; ") }, deterministic];
console.log("── reconstruction");
for (const c of first.stage1.checks) console.log(`${c.ok ? "pass" : "FAIL"}  ${c.name}`);
console.log("── relevés annuels, vérification consolidée");
for (const c of checks) console.log(`${c.ok ? "pass" : "FAIL"}  ${c.name}`);

const verify = args.includes("--verify") ? args[args.indexOf("--verify") + 1] : null;
if (verify) {
  const preserved = JSON.parse(readFileSync(verify, "utf8")) as { digest: string; today: string };
  const same = preserved.digest === first.digest && preserved.today === today;
  console.log(`\n${same ? "pass" : "FAIL"}  same result digest as the preserved simulation (reference date ${today}; system date ${new Date().toISOString().slice(0, 10)})`);
  process.exit(same && checks.every((c) => c.ok) ? 0 : 1);
}
const extra = annualDecisions(first.run, first.annual, first.built);
const register = buildRegister(src, first.run, first.stage1, extra);
const rotationFile = `${PROTECTED_DIR}/phase12/rotation-C/resultats.md`;
const rotation = existsSync(rotationFile) ? readFileSync(rotationFile, "utf8").trim().split("\n") : ["(résultats de la rotation : voir le dossier `rotation-C`)"];
const dir = `${PROTECTED_DIR}/phase12/simulation-${new Date().toISOString().replace(/[:.]/g, "-")}`;
mkdirSync(dir, { recursive: true, mode: 0o700 });
const put = (name: string, text: string) => writeFileSync(`${dir}/${name}`, text, { mode: 0o600, flag: "wx" });
const stamp = `\n\n---\n\nEmpreinte du résultat (sans identifiants) : \`${first.digest}\` — identique sur les deux exécutions : ${first.digest === second.digest ? "oui" : "NON"}.\n`;
put("rapport-consolide.md", `${renderConsolidated(first.run, first.stage1, first.annual, first.built, checks, rotation, extra)}${stamp}`);
put("rapport-reconstruction.md", `${renderReport(src, first.run, first.stage1, stage1Checks)}\n${register.sections}${stamp}`);
put("registre-decisions.md", `${register.register}\n`);
put("ledger.json", `${JSON.stringify({ map: first.run.ledger.map, issues: first.run.ledger.issues, decisions: first.run.decisions, annual: first.annual.log }, null, 2)}\n`);
put("result.json", `${JSON.stringify({ today, digest: first.digest, checks, reconstruction: stage1Checks, issues: first.run.ledger.issues.length }, null, 2)}\n`);
const failed = checks.filter((c) => !c.ok).length + first.stage1.checks.filter((c) => !c.ok).length;
console.log(`\nregister: ${register.counts.decisions} decisions`);
console.log(`simulation: ${checks.length + first.stage1.checks.length - failed} / ${checks.length + first.stage1.checks.length} checks passed — reports in the protected folder (${dir.split("/").pop()})`);
process.exit(failed ? 1 : 0);
