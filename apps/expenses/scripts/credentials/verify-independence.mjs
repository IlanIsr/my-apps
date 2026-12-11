/**
 * Checks that the environments' credentials are independent: each protected credential opens its own
 * environment only, and (optionally) that a previous shared credential, read from a file, is refused everywhere
 * it must be and still accepted where it must stay valid. Prints pass / fail only.
 *
 *   node scripts/credentials/verify-independence.mjs <name>=<file>:<VAR>... [--previous <file>:<VAR> --still-valid <name>]
 */
import process from "node:process";

import { args, can, endpointOf, readUrl, ref, run, say, withPassword } from "./lib.mjs";

run(async () => {
  const envs = process.argv.slice(2).filter((a) => /^[a-z0-9-]+=/.test(a)).map((a) => ({ name: a.slice(0, a.indexOf("=")), url: readUrl(ref(a.slice(a.indexOf("=") + 1))) }));
  let ok = true;
  const check = (pass, text) => {
    ok &&= pass;
    say(pass, text);
  };
  const passwords = envs.map((e) => new URL(e.url).password);
  check(new Set(passwords).size === envs.length, `${envs.length} environments, ${new Set(passwords).size} distinct credentials`);
  check(new Set(envs.map((e) => endpointOf(e.url))).size === envs.length, "each credential file points at its own endpoint");
  for (const e of envs) check(await can(e.url), `${e.name}: its credential opens it`);
  let crossed = 0;
  for (const a of envs) for (const b of envs) if (a !== b && (await can(withPassword(b.url, new URL(a.url).password)))) crossed++;
  check(crossed === 0, `no credential opens another environment (${envs.length * (envs.length - 1)} combinations tried, ${crossed} accepted)`);
  const previous = args("--previous");
  if (previous) {
    const old = new URL(readUrl(ref(previous)));
    const keep = String(args("--still-valid") ?? "");
    check(!passwords.includes(old.password), "the previous shared credential is none of the new ones");
    let accepted = 0;
    for (const e of envs) if (await can(withPassword(e.url, old.password, old.username))) accepted++;
    check(accepted === 0, `the previous shared credential is refused by every rotated environment (${accepted} accepted)`);
    if (keep) check(await can(old.href), `the previous credential still opens ${keep} (it must stay valid until that environment's own transition)`);
  }
  return ok ? 0 : 1;
});
