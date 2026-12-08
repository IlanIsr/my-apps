/**
 * The source of the one-time legacy migration: the encrypted dump of the
 * legacy database. Decrypted in memory only (openssl → bytes → one UTF-8
 * decode: a chunked string read corrupts a multi-byte character at a chunk
 * boundary). Nothing here prints or writes a row.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";

export const HOME = homedir();
export const PROTECTED_DIR = `${HOME}/expenses-backups`;
export const DEFAULT_DUMP = `${PROTECTED_DIR}/expenses-prod-2026-12-01.json.enc`;
export const KEY_FILE = `${HOME}/.expenses-backup-key`;

export const sha256 = (x) => createHash("sha256").update(x).digest("hex");
export const md5 = (s) => createHash("md5").update(s, "utf8").digest("hex");

/** Tables of the legacy model, parents before children (insertion order). */
export const TABLES = [
  "stores",
  "products",
  "categories",
  "receipts",
  "receipt_items",
  "product_store_names",
  "shopping_items",
  "transactions",
  "category_rules",
  "product_distinct_pairs",
  "goals",
  "ai_calls",
];

const jerusalem = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jerusalem", year: "numeric", month: "2-digit", day: "2-digit" });
/**
 * A `date` column of the 2026-12-01 dump is an instant (local midnight in
 * Asia/Jerusalem, serialized in UTC): the calendar day is read back in that
 * zone. A dump that already holds `YYYY-MM-DD` is taken as is.
 */
export function day(v) {
  if (v == null) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return v;
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) throw new Error("unreadable date in the dump");
  const local = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Jerusalem", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).format(d);
  if (local !== "00:00:00") throw new Error("a date of the dump is not a local midnight in Asia/Jerusalem");
  return jerusalem.format(d);
}

const DATE_COLUMNS = { receipts: ["date"], transactions: ["date", "repaid_on"] };

/** Reads and decrypts the dump; returns the decoded dataset and the file facts. */
export function readSource(file = DEFAULT_DUMP) {
  const encrypted = readFileSync(file);
  const st = statSync(file);
  const r = spawnSync("openssl", ["enc", "-d", "-aes-256-cbc", "-pbkdf2", "-pass", `file:${KEY_FILE}`, "-in", file], { maxBuffer: 1 << 30 });
  if (r.status !== 0) throw new Error("decryption failed");
  const plain = r.stdout; // Buffer
  const json = JSON.parse(plain.toString("utf8"));
  const tables = {};
  for (const t of [...TABLES, "__drizzle_migrations"]) {
    const rows = json.tables?.[t];
    if (!Array.isArray(rows)) throw new Error(`the dump has no table ${t}`);
    tables[t] = rows.map((row) => {
      const out = { ...row };
      for (const c of DATE_COLUMNS[t] ?? []) out[c] = day(row[c]);
      return out;
    });
  }
  const unknown = Object.keys(json.tables).filter((t) => !(t in tables));
  if (unknown.length) throw new Error("the dump has a table this tooling does not know");
  return {
    file: { path: file, bytes: st.size, mtimeMs: st.mtimeMs, sha256: sha256(encrypted) },
    plaintext: { bytes: plain.length, sha256: sha256(plain) },
    takenAt: json.takenAt,
    tables,
  };
}
