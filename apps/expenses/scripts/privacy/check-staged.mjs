/**
 * Commit guard of the public repository: refuses what is about to be committed when a line carries a value of the
 * private data of this machine — a real amount, a real date with its amount, a reference number, private wording, an
 * account identifier or a credential. Prints where and which kind, never the value. Wired by `.githooks/`
 * (`git config core.hooksPath .githooks`, once per clone).
 *
 *   node scripts/privacy/check-staged.mjs                  the staged changes (pre-commit)
 *   node scripts/privacy/check-staged.mjs --message FILE   a commit message (commit-msg)
 *   node scripts/privacy/check-staged.mjs --tree           every tracked file (audit)
 *
 * A false alarm is fixed by changing the value — a fixture never needs a figure that exists in the real data.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import process from "node:process";

import { addedLines, findLeaks } from "./match.mjs";
import { privateIndex } from "./sources.mjs";

const git = (...args) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 1 << 30 });
const flag = (name) => process.argv.includes(name);

const index = await privateIndex();
if (!index) {
  console.log("privacy  skipped — no private data on this machine");
  process.exit(0);
}

let lines;
let what;
if (flag("--message")) {
  const file = process.argv[process.argv.indexOf("--message") + 1];
  lines = readFileSync(file, "utf8").split("\n").filter((t) => !t.startsWith("#")).map((text, i) => ({ file: "(commit message)", line: i + 1, text }));
  what = "the commit message";
} else if (flag("--tree")) {
  const root = git("rev-parse", "--show-toplevel").trim();
  lines = [];
  for (const file of git("-C", root, "ls-files", "-z").split("\0").filter(Boolean)) {
    let text;
    try {
      text = readFileSync(`${root}/${file}`, "utf8");
    } catch {
      continue;
    }
    if (text.includes("\0")) continue;
    text.split("\n").forEach((t, i) => lines.push({ file, line: i + 1, text: t }));
  }
  what = "the tracked files";
} else {
  lines = addedLines(git("diff", "--cached", "-U0", "--no-color", "--no-ext-diff", "--diff-filter=ACMR"));
  what = "the staged changes";
}

const leaks = findLeaks(lines, index);
if (!leaks.length) {
  console.log(`privacy  pass — ${what}: ${lines.length} line(s), nothing from the private data`);
  process.exit(0);
}
console.error(`privacy  REFUSED — ${what} carry private data (${leaks.length} line(s)):`);
for (const l of leaks.slice(0, 40)) console.error(`  ${l.file}:${l.line}  ${l.kinds.join(", ")}`);
if (leaks.length > 40) console.error(`  … and ${leaks.length - 40} more`);
console.error("Replace each value with an invented one, then commit again.");
process.exit(1);
