/**
 * What the private files of this machine contain, as an index for `match.mjs`. Read in memory at each run, never
 * written anywhere, never printed. Returns null on a machine without the protected folders: the guard then has nothing
 * to compare with.
 *
 * Sources: the statements kept in clear in the protected folder (every amount, every date with the amounts of its
 * row, long reference numbers), the private migration configuration (amounts, wording, names), the owner mapping
 * (account identifiers) and the credential files (the secret part of each connection).
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";

const HOME = homedir();
export const PRIVATE_DIR = `${HOME}/expenses-backups/phase12`;
const CREDENTIAL_DIRS = [`${HOME}/.config/my-apps/expenses`, PRIVATE_DIR];

/**
 * Configuration paths whose text is private wording. The others are formats, patterns, category keys and the
 * labels anyone would choose (account names, the placeholder address), which the application's own texts also use.
 */
const WORDING = /^(note|envelopePlaceholderReason|privateNotes\..+|loans\.(name|lender)|accounts\.bank\.institution|.+\.(merchantIncludes|why|reason|title))$/;

const isoOf = (cell) => {
  if (cell instanceof Date) return cell.toISOString().slice(0, 10);
  const m = typeof cell === "string" ? /^(\d{1,2})[./-](\d{1,2})[./-](\d{4})$/.exec(cell.trim()) : null;
  return m ? `${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}` : null;
};

function walk(value, path, visit) {
  if (Array.isArray(value)) value.forEach((v) => walk(v, path, visit));
  else if (value && typeof value === "object") for (const [k, v] of Object.entries(value)) walk(v, path ? `${path}.${k}` : k, visit);
  else visit(value, path);
}

export async function privateIndex() {
  if (!existsSync(PRIVATE_DIR)) return null;
  const index = { pairs: new Map(), amounts: new Set(), ids: new Set(), phrases: new Set(), secrets: new Set() };
  const add = (date, agorot) => {
    if (!index.pairs.has(date)) index.pairs.set(date, new Set());
    index.pairs.get(date).add(agorot);
  };

  const { default: readWorkbook } = await import("read-excel-file/node");
  for (const file of readdirSync(PRIVATE_DIR).filter((f) => f.endsWith(".xlsx"))) {
    index.phrases.add(file.toLowerCase());
    const book = await readWorkbook(`${PRIVATE_DIR}/${file}`);
    for (const { data } of book) {
      for (const row of data) {
        const dates = row.map(isoOf).filter(Boolean);
        for (const cell of row) {
          if (typeof cell === "number" && Number.isFinite(cell) && Math.abs(cell) >= 1 && Math.abs(cell) < 1e7) {
            const agorot = Math.round(Math.abs(cell) * 100);
            index.amounts.add(agorot);
            for (const d of dates) add(d, agorot);
          } else if (typeof cell === "string" && /^\d{8,}$/.test(cell.trim())) index.ids.add(cell.trim());
        }
      }
    }
  }

  const config = `${PRIVATE_DIR}/migration-config.json`;
  if (existsSync(config)) {
    walk(JSON.parse(readFileSync(config, "utf8")), "", (value, path) => {
      if (typeof value === "number" && value >= 10) for (const agorot of [Math.round(value), Math.round(value * 100)]) index.amounts.add(agorot);
      else if (typeof value === "string" && value.trim().length >= 6 && WORDING.test(path)) index.phrases.add(value.trim().toLowerCase());
    });
  }
  const owners = `${PRIVATE_DIR}/owner-map.json`;
  if (existsSync(owners)) walk(JSON.parse(readFileSync(owners, "utf8")), "", (value) => typeof value === "string" && /^user_[A-Za-z0-9]{10,}$/.test(value) && index.phrases.add(value.toLowerCase()));

  for (const dir of CREDENTIAL_DIRS.filter(existsSync)) {
    for (const file of readdirSync(dir).filter((f) => f.endsWith(".env"))) {
      for (const m of readFileSync(`${dir}/${file}`, "utf8").matchAll(/:\/\/[^:\s]+:([^@\s]+)@/g)) index.secrets.add(m[1]);
    }
  }
  return index;
}
