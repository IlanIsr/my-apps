/**
 * Finds, in the local tool histories, a connection that still opens the named endpoint and stores it in a
 * protected file — so that a credential which is not kept in any file can be replaced. Nothing is printed
 * but counts; the candidates never leave this process.
 *
 *   node scripts/credentials/locate-previous.mjs --env <name> --endpoint <ep-id> --to <protected file>:<VAR> [--production]
 */
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import process from "node:process";

import { args, assertTarget, can, endpointOf, ref, run, say, stop, writeEnv } from "./lib.mjs";

run(async () => {
  const env = args("--env");
  const endpoint = args("--endpoint");
  if (!env || !/^ep-[a-z0-9-]+$/.test(endpoint ?? "")) stop("usage: --env <name> --endpoint <ep-id> --to <file>:<VAR>");
  const to = ref(args("--to"));
  assertTarget(env, endpoint, { production: process.argv.includes("--production") });
  const walk = (dir, out = [], depth = 0) => {
    if (depth > 8 || !existsSync(dir)) return out;
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = `${dir}/${e.name}`;
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) walk(p, out, depth + 1);
      else if (e.isFile() && statSync(p).size < 400e6) out.push(p);
    }
    return out;
  };
  const pattern = new RegExp(`postgres(?:ql)?://[A-Za-z0-9_%.-]+:[A-Za-z0-9_%.~-]+@${endpoint}(?:-pooler)?\\.[a-z0-9.-]+/[A-Za-z0-9_-]+`, "g");
  const found = new Set();
  for (const f of walk(`${homedir()}/.claude/projects`)) for (const m of readFileSync(f, "utf8").matchAll(pattern)) found.add(m[0]);
  let kept = null;
  for (const c of found) {
    const url = `${c}?sslmode=require`;
    if (endpointOf(url) === endpoint && (await can(url))) {
      kept = url;
      break;
    }
  }
  if (!kept) stop(`failed: none of the ${found.size} connection(s) found in the histories opens this database`);
  writeEnv(to, kept);
  say(true, `${env}: a connection that opens the database was found in the local histories (${found.size} candidate(s)) and stored in the protected folder`);
  return 0;
});
