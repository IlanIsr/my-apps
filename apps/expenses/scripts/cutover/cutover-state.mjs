/**
 * Phase 13 (R3) — reads the cutover's actual state and names the rollback branch of CUTOVER.md §5
 * (`rollback-rules.mjs`). Read-only everywhere: Git, the Vercel API (through the CLI), what production answers, and
 * the runtime roles' write privileges (a catalog query with the owner credentials, never a write).
 *
 *   node scripts/cutover/cutover-state.mjs state --candidate-sha <sha> --legacy-deployment <dpl id>
 *       --legacy-owner <file>:<VAR> --legacy-runtime <file>:<VAR> --candidate-owner <file>:<VAR> --candidate-runtime <file>:<VAR>
 *   node scripts/cutover/cutover-state.mjs merge-preflight --tag <tag> --sha <sha> --expected-main <sha>
 */
import { execFileSync } from "node:child_process";
import process from "node:process";

import { neon } from "@neondatabase/serverless";

import { readUrl, ref } from "../credentials/lib.mjs";
import { arg, run, say, stop } from "./lib.mjs";
import { cutoverState, mergePreflight, vercelRollbackAllowed } from "./rollback-rules.mjs";

const TEAM = "team_EbzpzYfMHxCbeCcmravapvZX";
const PROJECT = "prj_CDwmSaniAWBjOXaA7ClKB3OsSMKc";
const DOMAIN = "expenses.myappshub.dev";
const git = (...a) => execFileSync("git", a, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
const tryGit = (...a) => {
  try {
    return git(...a);
  } catch {
    return null;
  }
};
const api = (path) => JSON.parse(execFileSync("vercel", ["api", path, "--scope", TEAM], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 1 << 26 }));
const PRIVS = `select count(*)::int n from pg_class c join pg_namespace n on n.oid = c.relnamespace, aclexplode(c.relacl) p
  where c.relkind = 'r' and n.nspname in ('public', 'fin') and p.grantee = (select oid from pg_roles where rolname = $1)
  and p.privilege_type in ('INSERT', 'UPDATE', 'DELETE', 'TRUNCATE')`;
const writable = async (owner, runtime) => (await neon(readUrl(ref(owner))).query(PRIVS, [new URL(readUrl(ref(runtime))).username]))[0].n > 0;
const isAncestor = (a, b) => {
  try {
    execFileSync("git", ["merge-base", "--is-ancestor", a, b], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
};

/** What production answers: the maintenance page for every request (closed), for writes only (read-only), or the application (off). */
async function servingMode() {
  const read = await fetch(`https://${DOMAIN}/sign-in`, { redirect: "manual" });
  if (read.status === 503) return "closed";
  const write = await fetch(`https://${DOMAIN}/categories`, { method: "POST", redirect: "manual" });
  return write.status === 503 ? "read-only" : "off";
}

run(async () => {
  const [command] = process.argv.slice(2);
  if (command === "merge-preflight") {
    const tag = arg("--tag") ?? stop("--tag is required");
    git("fetch", "-q", "origin", "main", "--tags");
    const remote = tryGit("ls-remote", "origin", `refs/tags/${tag}^{}`)?.split(/\s/)[0] || null;
    const r = mergePreflight({
      tag,
      expectedSha: arg("--sha"),
      localTagSha: tryGit("rev-parse", `${tag}^{commit}`),
      remoteTagSha: remote,
      originMain: tryGit("rev-parse", "origin/main"),
      expectedMain: tryGit("rev-parse", arg("--expected-main") ?? stop("--expected-main is required")),
      localMain: tryGit("rev-parse", "main"),
      clean: git("status", "--porcelain", "--untracked-files=no") === "",
    });
    for (const p of r.problems) say(false, p);
    say(r.ok, r.ok ? `merge allowed: ${tag} = the accepted SHA locally and on GitHub; main exactly as expected; clean tree` : "STOP: do not merge");
    return r.ok ? 0 : 1;
  }
  if (command !== "state") stop("usage: state … | merge-preflight …");
  const sha = arg("--candidate-sha") ?? stop("--candidate-sha is required");
  git("fetch", "-q", "origin", "main");
  const merge = isAncestor(sha, "origin/main") ? "pushed" : isAncestor(sha, "main") ? "local" : "none";
  // the merge commit: the first commit of origin/main's first-parent line whose second parent is the candidate
  const mergeSha = merge === "pushed" ? (git("rev-list", "--first-parent", "--parents", "origin/main").split("\n").find((l) => l.split(" ")[2] === sha)?.split(" ")[0] ?? null) : null;
  const deployments = api(`/v6/deployments?projectId=${PROJECT}&target=production&limit=30`).deployments;
  const build = mergeSha ? deployments.find((d) => d.meta?.githubCommitSha === mergeSha) : null;
  const serving = api(`/v13/deployments/${DOMAIN}`);
  const previous = deployments.filter((d) => (d.readyState ?? d.state) === "READY" && d.uid !== serving.id && d.created < serving.createdAt).sort((x, y) => y.created - x.created)[0]?.uid ?? null;
  const facts = {
    merge,
    v1Build: build ? (build.readyState ?? build.state) : null,
    servingIsV1: !!build && serving.id === build.uid,
    servingMode: await servingMode(),
    candidateWritable: await writable(arg("--candidate-owner"), arg("--candidate-runtime")),
    legacyWritable: await writable(arg("--legacy-owner"), arg("--legacy-runtime")),
  };
  const s = cutoverState(facts);
  const rb = vercelRollbackAllowed({ recorded: arg("--legacy-deployment"), previous });
  console.log(JSON.stringify({ facts: { ...facts, mergeSha, v1Deployment: build?.uid ?? null, serving: { id: serving.id, sha: serving.meta?.githubCommitSha ?? null }, previousProduction: previous } }, null, 1));
  say(s.state !== "inconsistent", `state: ${s.state}${s.reason ? ` — ${s.reason}` : ""} (CUTOVER.md §5)`);
  if (s.unsafe) say(false, `UNSAFE: ${s.unsafe}`);
  console.log(`vercel rollback to the recorded legacy deployment: ${rb.ok ? "allowed" : `not allowed — ${rb.reason}`}`);
  return s.state === "inconsistent" || s.unsafe ? 1 : 0;
});
