/**
 * Phase 13 — credential isolation of a candidate branch: every other credential of the project (each environment's,
 * the real-data branch's, the rehearsal branches') presented to the candidate's endpoint is refused, and each of the
 * candidate's credentials presented to every other endpoint is refused. Connection attempts only ("select 1");
 * production is never opened with a production credential. Prints role names and pass / fail only.
 *
 *   node scripts/cutover/isolation.mjs --endpoint <candidate ep-id> --own <file>:<VAR> [--own …] --other <file>:<VAR> [--other …]
 */
import process from "node:process";

import { can, readUrl, ref } from "../credentials/lib.mjs";
import { KNOWN, TARGETS, arg, assertDisposable, endpointOf, run, say, stop } from "./lib.mjs";

const all = (name) => process.argv.flatMap((a, i) => (a === name ? [process.argv[i + 1]] : []));
const at = (url, endpoint) => {
  const u = new URL(url);
  u.hostname = u.hostname.replace(/^ep-[a-z0-9-]+?(?=(-pooler)?\.)/, endpoint);
  return u.href;
};

run(async () => {
  const endpoint = arg("--endpoint") ?? stop("usage: --endpoint <ep-id> --own … --other …");
  const own = all("--own").map((r) => readUrl(ref(r)));
  const others = all("--other").map((r) => ({ ref: r.split("/").pop(), url: readUrl(ref(r)) }));
  if (!own.length || !others.length) stop("--own and --other are required");
  for (const u of own) assertDisposable(u, endpoint);
  let ok = true;
  for (const u of own) {
    const opens = await can(u);
    say(opens, `candidate credential (${new URL(u).username}) opens the candidate`);
    ok &&= opens;
  }
  for (const o of others) {
    const refused = !(await can(at(o.url, endpoint)));
    say(refused, `${o.ref} (${new URL(o.url).username}, from ${KNOWN[endpointOf(o.url)] ?? "a rehearsal branch"}) is refused on the candidate`);
    ok &&= refused;
  }
  const endpoints = [...new Set([...Object.values(TARGETS).filter((t) => typeof t === "object").map((t) => t.endpointId), ...others.map((o) => endpointOf(o.url))])].filter((e) => e !== endpoint);
  for (const u of own) {
    for (const e of endpoints) {
      const refused = !(await can(at(u, e)));
      say(refused, `candidate credential (${new URL(u).username}) is refused on ${KNOWN[e] ?? e}`);
      ok &&= refused;
    }
  }
  return ok ? 0 : 1;
});
