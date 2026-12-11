/**
 * Phase 13 (R5) — the production deployments of every application of the repository, around the cutover's merge.
 * Uses the Vercel CLI's authenticated `vercel api` (no token handled here); prints identifiers and states only.
 *
 *   node scripts/cutover/deployments.mjs record --out <protected json>
 *       each project's production deployment now (id, URL, commit, automatic domain assignment) — the rollback targets
 *   node scripts/cutover/deployments.mjs check --before <protected json> --commit <merge sha>
 *       what each one became after the merge (`deployment-rules.mjs`); exit code 1 unless every project is settled
 */
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import process from "node:process";

import { deploymentOutcome } from "./deployment-rules.mjs";
import { arg, run, say, stop } from "./lib.mjs";

const TEAM = "team_EbzpzYfMHxCbeCcmravapvZX";
const REPO = "my-apps";
const api = (path) => JSON.parse(execFileSync("vercel", ["api", path, "--scope", TEAM], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 1 << 26 }));

/** Every Vercel project deployed from this repository, with what production serves. */
function projects() {
  return api("/v9/projects?limit=100")
    .projects.filter((p) => p.link?.repo === REPO)
    .map((p) => {
      const full = api(`/v9/projects/${p.id}`);
      // what production serves: the deployment behind the project's production domain (not the latest production
      // deployment, which may be a skipped or failed build, or older than the one a rollback points to)
      const domain = api(`/v9/projects/${p.id}/domains`).domains.find((d) => !d.redirect && !d.gitBranch)?.name;
      const t = domain ? api(`/v13/deployments/${domain}`) : null;
      return {
        project: p.name,
        projectId: p.id,
        rootDirectory: p.rootDirectory,
        autoAssign: full.autoAssignCustomDomains !== false,
        domain,
        production: t ? { id: t.id, url: t.url, sha: t.meta?.githubCommitSha ?? null, state: t.readyState } : null,
      };
    })
    .sort((a, b) => a.project.localeCompare(b.project));
}

run(async () => {
  const [command] = process.argv.slice(2);
  if (command === "record") {
    const out = arg("--out") ?? stop("--out <protected json> is required");
    const now = projects();
    writeFileSync(out, `${JSON.stringify({ recordedAt: new Date().toISOString(), projects: now }, null, 1)}\n`, { mode: 0o600 });
    for (const p of now) say(!!p.production && p.production.state === "READY" && p.autoAssign, `${p.project}: ${p.production?.id ?? "no production deployment"} (${p.production?.sha?.slice(0, 7) ?? "-"})${p.autoAssign ? "" : " — automatic domain assignment OFF"}`);
    console.log(`recorded ${now.length} project(s)`);
    return now.every((p) => p.production) ? 0 : 1;
  }
  if (command === "check") {
    const before = JSON.parse(readFileSync(arg("--before") ?? stop("--before <protected json> is required"), "utf8"));
    const commit = arg("--commit") ?? stop("--commit <merge sha> is required");
    if (!/^[0-9a-f]{40}$/.test(commit)) stop("--commit takes the full 40-character commit hash");
    let ok = true;
    for (const p of projects()) {
      const was = before.projects.find((x) => x.projectId === p.projectId);
      if (!was?.production || !p.production) stop(`${p.project}: missing from the record or without production deployment`);
      const [built] = api(`/v6/deployments?projectId=${p.projectId}&target=production&limit=20`).deployments.filter((d) => d.meta?.githubCommitSha === commit);
      const state = built ? (built.readyState ?? built.state) : null;
      const skipped = state === "CANCELED" && /skipping-unaffected-projects/.test(api(`/v13/deployments/${built.uid}`).errorLink ?? "");
      const r = deploymentOutcome({ before: was.production, current: p.production, built: built ? { id: built.uid, state, skipped } : null });
      ok &&= r.ok;
      say(r.ok, `${p.project}: ${r.status} — serving ${p.production.id}; rollback target ${was.production.id}`);
    }
    return ok ? 0 : 1;
  }
  stop("usage: record --out <file> | check --before <file> --commit <sha>");
});
