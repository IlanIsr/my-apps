/**
 * Searches for every secret currently held in the protected folders: in the repository (tracked and
 * untracked), in the tool histories and in the temporary folders. Prints counts and locations only.
 *
 *   node scripts/credentials/scan.mjs [extra protected file]...
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import process from "node:process";

import { SECURE_DIR, say } from "./lib.mjs";

const home = homedir();
const files = [...(existsSync(SECURE_DIR) ? readdirSync(SECURE_DIR).map((f) => `${SECURE_DIR}/${f}`) : []), ...process.argv.slice(2)].filter((f) => existsSync(f) && statSync(f).isFile());
const secrets = new Map();
for (const f of files) for (const m of readFileSync(f, "utf8").matchAll(/:\/\/[^:\s]+:([^@\s]+)@/g)) secrets.set(m[1], f.split("/").pop());
if (!secrets.size) throw new Error("no secret found in the protected folders");
const repo = execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();
const walk = (dir, out = [], depth = 0) => {
  if (depth > 12) return out;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (["node_modules", ".next", ".git", ".turbo"].includes(e.name)) continue;
    const p = `${dir}/${e.name}`;
    if (e.isSymbolicLink()) continue;
    if (e.isDirectory()) walk(p, out, depth + 1);
    else if (e.isFile() && statSync(p).size < 300e6) out.push(p);
  }
  return out;
};
let total = 0;
for (const [label, root] of [["repository working tree (links not followed)", repo], ["tool histories (~/.claude)", `${home}/.claude`], ["temporary folders", "/private/tmp/claude-501"]]) {
  if (!existsSync(root)) continue;
  let hits = 0;
  for (const p of walk(root)) {
    const b = readFileSync(p);
    for (const s of secrets.keys()) if (b.includes(s)) hits++;
  }
  total += hits;
  say(hits === 0, `${label}: ${hits} occurrence(s) of the ${secrets.size} protected secret(s)`);
}
let history = 0;
for (const s of secrets.keys()) {
  try {
    history += execFileSync("git", ["log", "--all", "--oneline", "-S", s], { encoding: "utf8", cwd: repo }).split("\n").filter(Boolean).length;
  } catch {
    history += 1;
  }
}
say(history === 0, `git history, all refs: ${history} commit(s)`);
process.exit(total + history ? 1 : 0);
