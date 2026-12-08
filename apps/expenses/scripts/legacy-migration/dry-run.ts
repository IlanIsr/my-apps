/**
 * Dry run of the one-time legacy migration: the whole reconstruction in an
 * in-memory PGlite (twice, to prove it is deterministic), read back and
 * verified. No Neon database is opened. The private report, the source →
 * destination ledger and the result digest go to the protected folder; the
 * terminal shows the checks only (no amount, no name).
 *
 * Every date-dependent rule uses the fixed migration reference date of the private configuration, never the
 * system clock. `--verify <result.json>` runs the reconstruction and only compares its result digest with a
 * preserved dry run (nothing is written).
 *
 *   node --conditions=react-server --import tsx scripts/legacy-migration/dry-run.ts [--installment-obligations attach|omit] [--verify <result.json>]
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import process from "node:process";

import type { Ctx } from "@/server/core";

import { buildRegister } from "./register";
import { buildReport } from "./report";
import { loadSource, openDryRunDb, reconstruct, today } from "./reconstruct";
import { PROTECTED_DIR, sha256 } from "./source.mjs";

const args = process.argv.slice(2);
const obligations = (args.includes("--installment-obligations") ? args[args.indexOf("--installment-obligations") + 1] : "attach") as "attach" | "omit";
const src = loadSource();
const map = JSON.parse(readFileSync(`${PROTECTED_DIR}/phase12/owner-map.json`, "utf8")) as { source: { ownerId: string }; destinations: Record<string, { ownerId: string }> };
if (map.source.ownerId !== src.sourceOwner) throw new Error("the source owner is not the one of the owner mapping");
const ctx: Ctx = { ownerId: map.destinations["v1-real"]!.ownerId, origin: "restore", reason: "Migration unique depuis l'ancienne application (Phase 12)" };

async function once() {
  const { db, client } = await openDryRunDb();
  try {
    const run = await reconstruct(db, ctx, src, { installmentObligations: obligations });
    const report = await buildReport(db, ctx, src, run, { installmentObligations: obligations });
    return { run, report, register: buildRegister(src, run, report, { installmentObligations: obligations }), digest: sha256(JSON.stringify(report.summary)) };
  } finally {
    await client.close();
  }
}

const first = await once();
const second = await once();
const checks = [...first.report.checks, { name: "deux exécutions indépendantes donnent le même résultat (déterministe)", ok: first.digest === second.digest, detail: "" }];
for (const c of checks) console.log(`${c.ok ? "pass" : "FAIL"}  ${c.name}`);

const verify = args.includes("--verify") ? args[args.indexOf("--verify") + 1] : null;
if (verify) {
  const preserved = JSON.parse(readFileSync(verify, "utf8")) as { digest: string; obligations: string; today: string };
  const same = preserved.digest === first.digest && preserved.obligations === obligations && preserved.today === today;
  console.log(`\n${same ? "pass" : "FAIL"}  same result digest as the preserved dry run (reference date ${today}; system date ${new Date().toISOString().slice(0, 10)})`);
  process.exit(same && checks.every((c) => c.ok) ? 0 : 1);
}
const dir = `${PROTECTED_DIR}/phase12/dry-run-${new Date().toISOString().replace(/[:.]/g, "-")}`;
mkdirSync(dir, { recursive: true, mode: 0o700 });
const put = (name: string, text: string) => writeFileSync(`${dir}/${name}`, text, { mode: 0o600, flag: "wx" });
put("rapport.md", `${first.report.markdown}\n${first.register.sections}\n\n---\n\nEmpreinte du résultat (sans identifiants) : \`${first.digest}\` — identique sur les deux exécutions : ${first.digest === second.digest ? "oui" : "NON"}.\n`);
put("registre-decisions.md", `${first.register.register}\n`);
put("ledger.json", `${JSON.stringify({ map: first.run.ledger.map, issues: first.run.ledger.issues, decisions: first.run.decisions }, null, 2)}\n`);
put("result.json", `${JSON.stringify({ today, obligations, digest: first.digest, checks, issues: first.run.ledger.issues.length }, null, 2)}\n`);
const failed = checks.filter((c) => !c.ok).length;
console.log(`\nregister: ${first.register.counts.decisions} decisions (${first.register.counts.approved} already approved, ${first.register.counts.interp} proposed interpretations, ${first.register.counts.open} unresolved)`);
console.log(`dry run: ${checks.length - failed} / ${checks.length} checks passed — report in the protected folder (${dir.split("/").pop()})`);
process.exit(failed ? 1 : 0);
