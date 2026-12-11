/**
 * Sets the value of an existing Vercel environment variable from a protected file. The value travels in the
 * request body through the CLI's standard input: never an argument, never printed. Values are never read back.
 *
 *   node scripts/credentials/vercel-env.mjs --name DATABASE_URL --targets preview,development --from <file>:<VAR>
 *
 * Production is refused unless `--production` is given (only with the user's approval of that phase).
 */
import { spawnSync } from "node:child_process";
import process from "node:process";

import { args, readUrl, ref, run, say, stop } from "./lib.mjs";

const PROJECT = "prj_CDwmSaniAWBjOXaA7ClKB3OsSMKc";
const TEAM = "team_EbzpzYfMHxCbeCcmravapvZX";

const api = (path, options = [], input) => {
  const r = spawnSync("vercel", ["api", `${path}${path.includes("?") ? "&" : "?"}teamId=${TEAM}`, "--raw", ...options], { encoding: "utf8", input, maxBuffer: 1 << 26 });
  if (r.status !== 0) stop(`failed: Vercel API (${path.split("?")[0].split("/").slice(0, 5).join("/")})`);
  return r.stdout;
};
const list = () => JSON.parse(api(`/v10/projects/${PROJECT}/env`)).envs.map((e) => ({ id: e.id, key: e.key, target: [e.target].flat(), type: e.type, gitBranch: e.gitBranch ?? null, updatedAt: e.updatedAt }));

run(async () => {
  const name = args("--name");
  const targets = String(args("--targets") ?? "").split(",").filter(Boolean);
  if (!name || !targets.length) stop("usage: --name <NAME> --targets <preview,development> --from <file>:<VAR>");
  if (targets.includes("production") && !process.argv.includes("--production")) stop("refused: production is not authorised");
  const value = readUrl(ref(args("--from")));
  const before = list().filter((e) => e.key === name && e.gitBranch === null);
  let ok = true;
  for (const t of targets) {
    const entries = before.filter((e) => e.target.includes(t));
    if (entries.length !== 1) stop(`refused: expected exactly one ${name} for ${t}, found ${entries.length}`);
    const e = entries[0];
    if (e.target.length !== 1) stop(`refused: the ${t} variable is shared with ${e.target.filter((x) => x !== t).join(", ")}`);
    const response = api(`/v9/projects/${PROJECT}/env/${e.id}`, ["-X", "PATCH", "--input", "-"], JSON.stringify({ value }));
    const leaked = response.includes(new URL(value).password);
    const after = list().find((x) => x.id === e.id);
    const changed = Boolean(after) && after.updatedAt > e.updatedAt;
    ok &&= changed;
    say(changed, `${name} (${t}, type ${after?.type ?? "?"}) updated on Vercel${leaked ? " — the API echoed the value (not shown)" : ""}`);
  }
  return ok ? 0 : 1;
});
