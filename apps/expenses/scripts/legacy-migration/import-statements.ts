/**
 * Phase 12.7 — imports card statements exported by the issuer into the real-data branch (or a disposable copy of it)
 * through the standard V1 import services: draft, period, preview, then — with `--apply` — the decisions below, and
 * nothing else. Temporary tooling (deleted with this folder). Files are read from the protected folder; the full
 * preview and every decision go to a private report; the terminal shows counts only.
 *
 * Decisions (the approved policies; anything else stays « later », never guessed):
 *   - already imported → nothing; a proven match (the engine's own proposal) → matched;
 *   - a possible duplicate (an identity imported before on a boundary day) whose day holds that line once in this
 *     complete statement → the same line (« skip »);
 *   - a new card purchase with no candidate → created with the category the approved issuer map gives (the
 *     migration's private map, first matching pattern), as the wizard would; never a rule learned;
 *   - a cash withdrawal (D-047) → a transfer to the wallet;
 *   - a money transfer through the card (the issuer's « later » categories), a credit, an instalment plan not known
 *     yet, an ambiguous line, anything the map does not name → « later ».
 * The statement's period is the dates of its own purchases (an instalment's original purchase date is not a period the
 * statement vouches for); coverage only ever adds periods.
 *
 *   node --conditions=react-server --import tsx scripts/legacy-migration/import-statements.ts --target <name> <endpoint> --card <id> --wallet <id> --out <private folder> <file>… [--apply]
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename } from "node:path";
import process from "node:process";

import { and, eq } from "drizzle-orm";

import { categories } from "@/db/fin";
import { type Decision, proposedDecision } from "@/domain/imports/impact";
import type { Ctx, FinDb } from "@/server/core";
import { applyImport, createDraft, draftView, previewImport, updateDraft } from "@/server/imports";

import { openTarget } from "./pipeline";
import { PROTECTED_DIR } from "./source.mjs";

const args = process.argv.slice(2);
const arg = (name: string, i = 1) => (args.includes(name) ? args[args.indexOf(name) + i] : undefined);
const [name, endpoint] = [arg("--target"), arg("--target", 2)];
const cardId = arg("--card");
const walletId = arg("--wallet");
const out = arg("--out");
const apply = args.includes("--apply");
const files = args.filter((a) => a.endsWith(".xlsx") || a.endsWith(".csv"));
if (!name || !endpoint || !cardId || !walletId || !out?.startsWith(`${PROTECTED_DIR}/`) || !files.length || files.some((f) => !f.startsWith(`${PROTECTED_DIR}/`)))
  throw new Error("usage: --target <name> <endpoint> --card <id> --wallet <id> --out <private folder> <private file>… [--apply]");
const map = JSON.parse(readFileSync(`${PROTECTED_DIR}/phase12/owner-map.json`, "utf8")) as { destinations: Record<string, { ownerId: string }> };
const ctx: Ctx = { ownerId: map.destinations["v1-real"]!.ownerId, origin: "import", reason: "Phase 12.7 — issuer's statements imported through the V1 services" };
const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jerusalem" }).format(new Date());
const config = JSON.parse(readFileSync(`${PROTECTED_DIR}/phase12/migration-config.json`, "utf8")) as { annual: { card: { issuerCategoryMap: [string, string][]; laterCategories: { pattern: string; group: string }[] } } };
const CASH_MACHINE = /כספומט/;
const issuerKey = (text: string) => config.annual.card.issuerCategoryMap.find(([pattern]) => text.includes(pattern))?.[1] ?? null;
const laterGroup = (text: string) => config.annual.card.laterCategories.find((x) => text.includes(x.pattern))?.group ?? null;

const { db: target, close } = openTarget(name, endpoint);
const db = target as unknown as FinDb;
mkdirSync(out, { recursive: true, mode: 0o700 });
const cats = await db.select().from(categories).where(and(eq(categories.ownerId, ctx.ownerId), eq(categories.kind, "expense")));
const categoryOf = (key: string | null) => (key ? (cats.find((c) => c.defaultKey === key && !c.archivedAt && !c.mergedIntoId)?.id ?? null) : null);
try {
  for (const file of files) {
    const bytes = new Uint8Array(readFileSync(file));
    const id = await createDraft(db, ctx, { source: { kind: "card", cardId }, fileName: basename(file), bytes }, today);
    const v = await draftView(db, ctx, id);
    const own = v.lines.filter((l) => !l.installment || l.installment.k === 1).map((l) => l.date).sort();
    const period = { from: own[0] ?? v.guess.from!, to: own.at(-1) ?? v.guess.to! };
    const b = await updateDraft(db, ctx, id, v.batch.revision, { period });
    const p = await previewImport(db, ctx, id, today);
    const decide = (l: (typeof p.lines)[number]): { decision: Decision; why: string } | null => {
      if (l.status === "already") return null;
      const d = l.line.description;
      const group = laterGroup(l.line.category);
      if (l.status === "match" || l.status === "occurrence") return { decision: proposedDecision(l)!, why: "proven match" };
      if (l.status === "duplicate") {
        const same = p.lines.filter((x) => x.line.date === l.line.date && x.line.amount === l.line.amount && x.line.description === d);
        return same.length === 1 ? { decision: { action: "skip" }, why: "the same line as imported before: once that day in this complete statement" } : { decision: { action: "later" }, why: "possible duplicate, several that day" };
      }
      if (l.line.amount < 0 && l.status === "new" && (group === "cash-withdrawal" || CASH_MACHINE.test(d)))
        return { decision: { action: "create", kind: "transfer", categoryId: null, merchantName: null, merchantId: null, counterAccountId: walletId }, why: "cash withdrawal → wallet (D-047)" };
      if (group) return { decision: { action: "later" }, why: `kept pending (${group})` };
      if (l.line.amount < 0 && l.kind === "purchase" && l.status === "new" && l.candidates.length === 0) {
        const prop = proposedDecision(l);
        const categoryId = categoryOf(issuerKey(l.line.category));
        if (prop && prop.action === "create" && categoryId) return { decision: { ...prop, categoryId }, why: "new purchase, category from the approved issuer map" };
      }
      return { decision: { action: "later" }, why: `kept pending (${l.status}/${l.kind})` };
    };
    const decided = p.lines.map((l) => ({ l, d: decide(l) }));
    const report = {
      file: basename(file),
      sha256: v.batch.fileSha256,
      skipped: v.skipped,
      period,
      guess: v.guess,
      lines: decided.map(({ l, d }) => ({ row: l.line.row, date: l.line.date, charge: l.line.chargeDate, amount: l.line.amount, description: l.line.description, issuerCategory: l.line.category, installment: l.line.installment ? `${l.line.installment.k}/${l.line.installment.n}` : null, kind: l.kind, status: l.status, candidates: l.candidates.length, decision: d?.decision.action ?? "already", why: d?.why ?? "already imported" })),
    };
    const counts = (k: string) => report.lines.filter((x) => x.decision === k).length;
    console.log(`${basename(file)}: ${report.lines.length} lines (${v.skipped.length} rows skipped) — already ${counts("already")}, match ${counts("match") + counts("occurrence")}, create ${counts("create")}, later ${counts("later")}`);
    if (apply) {
      const r = await applyImport(db, ctx, id, { token: p.token, expectedRevision: b.revision, decisions: decided.flatMap(({ l, d }) => (d ? [{ row: l.line.row, decision: d.decision }] : [])) }, today);
      (report as Record<string, unknown>).applied = { batch: id, result: r };
      console.log(`  applied (batch ${id.slice(0, 8)})`);
    }
    writeFileSync(`${out}/${basename(file)}.${apply ? "applied" : "preview"}.json`, JSON.stringify(report, null, 1), { mode: 0o600 });
  }
} finally {
  await close();
}
