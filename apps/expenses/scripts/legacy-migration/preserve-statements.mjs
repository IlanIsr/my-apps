/**
 * Keeps an encrypted copy of the user's original statement files next to the
 * dump (same key), without touching the originals: each copy is decrypted in
 * memory and compared with its original; sizes and SHA-256 go to a local
 * manifest. Refuses to overwrite: a later set of files gets its own manifest
 * (`--set <name>`), the earlier ones are never rewritten.
 *
 *   node scripts/legacy-migration/preserve-statements.mjs [--set <name>] <original file>...
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename } from "node:path";
import process from "node:process";

import { KEY_FILE, PROTECTED_DIR, sha256 } from "./source.mjs";

const dir = `${PROTECTED_DIR}/statements`;
mkdirSync(dir, { recursive: true, mode: 0o700 });
const argv = process.argv.slice(2);
const set = argv[0] === "--set" ? argv.splice(0, 2)[1] : null;
if (set !== null && !/^[a-z0-9-]+$/.test(set ?? "")) throw new Error("invalid set name");
const manifest = `${dir}/manifest${set ? `-${set}` : ""}.json`;
if (existsSync(manifest)) {
  console.error("refused: the statements are already preserved");
  process.exit(1);
}
const files = [];
for (const original of argv) {
  const before = statSync(original);
  const hash = sha256(readFileSync(original));
  const out = `${dir}/${basename(original)}.enc`;
  if (existsSync(out)) throw new Error("refused: an encrypted copy of that name exists");
  const enc = spawnSync("openssl", ["enc", "-aes-256-cbc", "-pbkdf2", "-salt", "-pass", `file:${KEY_FILE}`, "-in", original, "-out", out]);
  if (enc.status !== 0) throw new Error("encryption failed");
  spawnSync("chmod", ["600", out]);
  const dec = spawnSync("openssl", ["enc", "-d", "-aes-256-cbc", "-pbkdf2", "-pass", `file:${KEY_FILE}`, "-in", out], { maxBuffer: 1 << 28 });
  const after = statSync(original);
  const ok = dec.status === 0 && sha256(dec.stdout) === hash && after.size === before.size && after.mtimeMs === before.mtimeMs && sha256(readFileSync(original)) === hash;
  console.log(`${ok ? "pass" : "FAIL"}  encrypted copy verified, original unchanged (${files.length + 1})`);
  if (!ok) process.exit(1);
  files.push({ original: basename(original), bytes: before.size, modified: new Date(before.mtimeMs).toISOString(), sha256: hash, copy: basename(out), copySha256: sha256(readFileSync(out)) });
}
writeFileSync(manifest, `${JSON.stringify({ writtenAt: new Date().toISOString(), files }, null, 2)}\n`, { mode: 0o600, flag: "wx" });
