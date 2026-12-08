/**
 * Writes the manifest of an encrypted dump (file and plaintext SHA-256, the
 * fingerprint a faithful copy must have) in the protected folder. Refuses to
 * overwrite: a manifest is written once, when the dump is verified.
 *
 *   node scripts/legacy-migration/manifest.mjs [dump.json.enc]
 */
import process from "node:process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { basename } from "node:path";

import { DEFAULT_DUMP, PROTECTED_DIR, readSource } from "./source.mjs";
import { expectedFingerprint, invariantFailures } from "./verify-sql.mjs";

export const manifestPath = (dump) => `${PROTECTED_DIR}/phase12/manifest-${basename(dump).replace(/\.json\.enc$/, "")}.json`;

if (import.meta.url === `file://${process.argv[1]}`) {
  const dump = process.argv[2] ?? DEFAULT_DUMP;
  const out = manifestPath(dump);
  if (existsSync(out)) {
    console.error("refused: the manifest already exists");
    process.exit(1);
  }
  const src = readSource(dump);
  const fingerprint = expectedFingerprint(src.tables);
  const bad = invariantFailures(fingerprint);
  if (bad.length) {
    console.error(`refused: the source breaks ${bad.length} invariant(s): ${bad.join(", ")}`);
    process.exit(1);
  }
  mkdirSync(`${PROTECTED_DIR}/phase12`, { recursive: true, mode: 0o700 });
  writeFileSync(out, `${JSON.stringify({ version: 1, writtenAt: new Date().toISOString(), source: { file: basename(dump), bytes: src.file.bytes, sha256: src.file.sha256, plaintext: src.plaintext, takenAt: src.takenAt }, fingerprint }, null, 2)}\n`, { mode: 0o600, flag: "wx" });
  console.log(`manifest written (${Object.keys(fingerprint.counts).length} tables, 1 owner, invariants hold)`);
}
