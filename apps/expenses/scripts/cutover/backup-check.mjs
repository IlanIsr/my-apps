/**
 * Phase 13 — the backup is usable: the encrypted dump decrypts with its key, its bytes are the ones its manifest
 * recorded (encrypted and plaintext SHA-256), and its content gives exactly the manifest's fingerprint. Prints
 * pass / fail only. The off-machine copy is checked by the user (CUTOVER.md).
 *
 *   node scripts/cutover/backup-check.mjs [dump.json.enc]
 */
import process from "node:process";
import { readFileSync } from "node:fs";

import { manifestPath } from "../legacy-migration/manifest.mjs";
import { DEFAULT_DUMP, readSource } from "../legacy-migration/source.mjs";
import { differences, expectedFingerprint } from "../legacy-migration/verify-sql.mjs";
import { run, say } from "./lib.mjs";

run(async () => {
  const dump = process.argv[2] ?? DEFAULT_DUMP;
  const manifest = JSON.parse(readFileSync(manifestPath(dump), "utf8"));
  const src = readSource(dump);
  const checks = [
    [src.file.sha256 === manifest.source.sha256, "the encrypted dump is the one the manifest recorded (SHA-256)"],
    [src.plaintext.sha256 === manifest.source.plaintext.sha256, "it decrypts with its key into the recorded plaintext (SHA-256)"],
    [differences(manifest.fingerprint, expectedFingerprint(src.tables)).length === 0, "its content gives exactly the manifest's fingerprint"],
  ];
  for (const [ok, text] of checks) say(ok, text);
  return checks.every(([ok]) => ok) ? 0 : 1;
});
