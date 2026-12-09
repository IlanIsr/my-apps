/**
 * Does a line of text carry a value of the private data? The pure part of the commit guard (`check-staged.mjs`),
 * tested in `tests/unit/privacy-match.test.ts`. Money is integer agorot; dates are `YYYY-MM-DD`.
 *
 * An index holds what the private files contain: `pairs` (date → amounts seen that day), `amounts` (every amount),
 * `ids` (long reference numbers), `phrases` (private wording, lower case) and `secrets` (credentials).
 * A leak is reported by its kind only — never by its value.
 */

/**
 * How telling an amount is — calibrated on the repository's own tests, which state hundreds of invented amounts:
 * small or round amounts collide with real ones all the time, so they only count from 50 ₪ and when two dates of the
 * line both carry them (a purchase day and its charge day); `plain` (from 100 ₪, not a multiple of 10 ₪) counts on the
 * very day it occurred; `rare` (a last digit that is not zero, from 20 ₪) and `large` (5 000 ₪ and more, not a
 * multiple of 500 ₪) count within three days; and `distinctive` ones count alone.
 */
const plain = (agorot) => agorot >= 100_00 && agorot % 1000 !== 0;
const rare = (agorot) => agorot >= 20_00 && agorot % 10 !== 0;
const large = (agorot) => agorot >= 5000_00 && agorot % 500_00 !== 0;
export const distinctive = (agorot) => (rare(agorot) && agorot >= 100_00) || large(agorot);

const ISO = /(?<!\d)(20\d\d)-(\d\d)-(\d\d)(?!\d)/g;
const DMY = /(?<!\d)(\d{1,2})[./-](\d{1,2})[./-](20\d\d|\d\d)(?!\d)/g;
// Written inside code and CSV rows: a comma may be a separator, so `x,731.43,y` and `[date, 73143, …]` must both be read.
const GROUPED = /(?<![\d.,])(\d{1,3}(?:,\d{3})+)\.(\d{2})(?!\d)/g;
const DOTTED = /(?<![\d.])(\d+)\.(\d{2})(?!\d|\.\d)/g;
const COMMA = /(?<![\d.,])(\d+),(\d{2})(?![\d.,])/g;
const INTEGER = /(?<![\d./-])\d{3,9}(?![\d/-]|\.\d)/g;

const iso = (y, m, d) => `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;

export function datesOf(line) {
  const out = new Set();
  for (const m of line.matchAll(ISO)) out.add(iso(m[1], m[2], m[3]));
  for (const m of line.matchAll(DMY)) out.add(iso(m[3].length === 2 ? `20${m[3]}` : m[3], m[2], m[1]));
  return [...out];
}

/** Amounts a line may state, in agorot: written with two decimals, or as a bare integer (agorot, or whole shekels). */
export function amountsOf(line) {
  const decimals = [GROUPED, DOTTED, COMMA].flatMap((re) => [...line.matchAll(re)].map((m) => Number(m[1].replace(/\D/g, "")) * 100 + Number(m[2])));
  const integers = [...line.matchAll(INTEGER)].map((m) => Number(m[0]));
  return { decimals: [...new Set(decimals)], integers: [...new Set(integers)] };
}

const around = (date, days) => {
  const t = Date.parse(`${date}T00:00:00Z`);
  if (Number.isNaN(t)) return [];
  return Array.from({ length: 2 * days + 1 }, (_, i) => new Date(t + (i - days) * 86_400_000).toISOString().slice(0, 10));
};

/**
 * The kinds of private value one line carries (empty = clean).
 * `testFile`: bare integers count as amounts there — fixtures state money in agorot.
 */
export function leaksIn(line, index, { testFile = false } = {}) {
  const kinds = new Set();
  const lower = line.toLowerCase();
  for (const s of index.secrets ?? []) if (line.includes(s)) kinds.add("credential");
  for (const p of index.phrases ?? []) if (lower.includes(p)) kinds.add("private text");
  for (const m of line.matchAll(/(?<!\d)\d{8,}(?!\d)/g)) if (index.ids?.has(m[0])) kinds.add("reference number");

  const { decimals, integers } = amountsOf(line);
  // a bare integer is agorot, or whole shekels when that makes a large amount
  const stated = [...decimals, ...integers, ...integers.map((n) => n * 100).filter(large)];
  const dates = datesOf(line);
  const daysOf = (a) => dates.filter((d) => index.pairs?.get(d)?.has(a)).length;
  if (stated.some((a) => (plain(a) && daysOf(a) >= 1) || (a >= 50_00 && daysOf(a) >= 2))) kinds.add("date with its amount");
  for (const date of dates) {
    for (const near of around(date, 3)) {
      const set = index.pairs?.get(near);
      if (set && stated.some((a) => (rare(a) || large(a)) && set.has(a))) kinds.add("date with its amount");
    }
  }
  const alone = testFile ? stated : decimals;
  if (alone.some((a) => distinctive(a) && index.amounts?.has(a))) kinds.add("amount");
  return [...kinds];
}

export const isTestFile = (path) => /(^|\/)(tests?|__tests__|fixtures|e2e)\//.test(path) || /\.(test|spec)\.[cm]?[jt]sx?$/.test(path);

/** `lines`: `{ file, line, text }` → `{ file, line, kinds }` for the lines that leak. */
export function findLeaks(lines, index) {
  const out = [];
  for (const l of lines) {
    const kinds = leaksIn(l.text, index, { testFile: isTestFile(l.file) });
    if (kinds.length) out.push({ file: l.file, line: l.line, kinds });
  }
  return out;
}

/** Added lines of a unified diff made with `-U0` → `{ file, line, text }`. */
export function addedLines(diff) {
  const out = [];
  let file = null;
  let n = 0;
  for (const row of diff.split("\n")) {
    if (row.startsWith("+++ ")) file = row.slice(4).replace(/^b\//, "");
    else if (row.startsWith("@@")) n = Number(/\+(\d+)/.exec(row)?.[1] ?? 0);
    else if (row.startsWith("+") && file && file !== "/dev/null") out.push({ file, line: n++, text: row.slice(1) });
  }
  return out;
}
