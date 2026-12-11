/**
 * Runs the migration step of a build (`drizzle-kit migrate`) exactly as a given Git revision would, with the
 * credential of a protected file — to know whether a role is enough for that build. The migration files are
 * exported from the revision into a temporary folder; the connection is passed through the environment,
 * never as an argument; the tool's output is checked for the secret and never shown.
 *
 *   node scripts/credentials/verify-build-migrate.mjs --revision <git revision> --url <file>:<VAR> [--expect ok|refused]
 */
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import process from "node:process";

import { APP_ROOT, args, readUrl, ref, run, say, stop } from "./lib.mjs";

run(async () => {
  const revision = args("--revision");
  const expect = args("--expect") ?? "ok";
  if (!revision) stop("usage: --revision <git revision> --url <file>:<VAR>");
  const url = readUrl(ref(args("--url")));
  const dir = mkdtempSync(`${tmpdir()}/build-migrate-`);
  try {
    const list = execFileSync("git", ["ls-tree", "-r", "--full-tree", "--name-only", revision, "--", "apps/expenses/drizzle"], { encoding: "utf8", cwd: APP_ROOT }).split("\n").filter((f) => f.endsWith(".sql") || f.endsWith("_journal.json"));
    for (const f of list) {
      const out = `${dir}/${f.replace("apps/expenses/drizzle/", "drizzle/")}`;
      mkdirSync(out.slice(0, out.lastIndexOf("/")), { recursive: true });
      writeFileSync(out, execFileSync("git", ["show", `${revision}:${f}`], { cwd: APP_ROOT, maxBuffer: 1 << 26 }));
    }
    writeFileSync(`${dir}/drizzle.config.mjs`, `export default { out: ${JSON.stringify(`${dir}/drizzle`)}, dialect: "postgresql", dbCredentials: { url: process.env.BUILD_MIGRATE_URL } };\n`);
    const r = spawnSync(`${APP_ROOT}/node_modules/.bin/drizzle-kit`, ["migrate", "--config", `${dir}/drizzle.config.mjs`], { cwd: APP_ROOT, env: { ...process.env, BUILD_MIGRATE_URL: url, DATABASE_URL: "" }, encoding: "utf8" });
    const output = `${r.stdout}\n${r.stderr}`;
    if (!list.some((f) => f.endsWith(".sql"))) stop("no migration file found at that revision");
    const password = new URL(url).password;
    say(!output.includes(password) && !output.includes(encodeURIComponent(password)), "the migration tool's output does not contain the credential");
    const ok = r.status === 0;
    const denied = /permission denied|42501/i.test(output);
    // the reason: the tool's last lines, already checked to hold no credential
    if (!ok && process.argv.includes("--reason")) for (const l of output.split("\n").map((x) => x.trim()).filter(Boolean).slice(-6)) console.log(`      ${l.replace(/postgres(ql)?:\/\/\S+/g, "<url>").slice(0, 170)}`);
    say(expect === "ok" ? ok : !ok && denied, `${list.filter((f) => f.endsWith(".sql")).length} migration file(s) of ${revision}: the build's migration step ${ok ? "succeeds" : denied ? "is refused (permission denied)" : "fails"} with this role`);
    return (expect === "ok" ? ok : !ok && denied) ? 0 : 1;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
