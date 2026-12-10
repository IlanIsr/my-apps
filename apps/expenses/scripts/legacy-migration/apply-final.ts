/**
 * Phase 12.7 final campaign — applies the changes the user approved on 2026-12-10 to the real-data branch, and nothing
 * else. Temporary tooling (deleted with this folder). Identifiers, amounts and merchant labels come from a private plan
 * file; this file holds the mechanism only. Every change goes through the application's own services (audited, origin
 * « script », with the plan's reason); each step checks the record is the one planned (date, amount, source) and is
 * skipped when already in the approved state, so a second run changes nothing. Without `--apply`, a dry run.
 *
 *   node --conditions=react-server --import tsx scripts/legacy-migration/apply-final.ts --plan <private json> --out <private folder> [--apply]
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import process from "node:process";

import { and, eq, inArray, sql } from "drizzle-orm";

import { categories, receipts, statementLines, transactions } from "@/db/fin";
import { applyBulk, previewBulk } from "@/server/bulk";
import { addDefaultCategory } from "@/server/categories";
import { listCommitments } from "@/server/commitments";
import type { Ctx, FinDb } from "@/server/core";
import { draftFromTransaction } from "@/domain/entry";
import { storedOf, updateEntry } from "@/server/entry";
import { mergeIntoPurchase, pendingLineView, resolvePendingLine } from "@/server/imports";
import { getTransaction } from "@/server/transactions";
import { getPreferences, updatePreferences } from "@/server/preferences";
import { changeReceiptPayment, convertReceipt } from "@/server/receipts";

import { openTarget } from "./pipeline";
import { PROTECTED_DIR } from "./source.mjs";

const args = process.argv.slice(2);
const arg = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const planPath = arg("--plan");
const out = arg("--out");
const apply = args.includes("--apply");
if (!planPath?.startsWith(`${PROTECTED_DIR}/`) || !out?.startsWith(`${PROTECTED_DIR}/`)) throw new Error("usage: --plan <private json> --out <private folder> [--apply] — both inside the protected directory");
const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jerusalem" }).format(new Date());

interface Expect {
  date: string;
  amount: number;
  source?: string;
  descriptionIncludes?: string;
}
interface Plan {
  reason: string;
  trackingActiveFrom: string;
  defaultCategories: string[];
  loanPayment: { lineId: string; loanNameIncludes: string; expect: Expect };
  withdrawal: { lineId: string; walletId: string; expect: Expect };
  thirdParty: { transactionId: string; payer: string; expect: Expect }[];
  payments: { transactionId: string; payment: string; otherPart: { payment: "cash" | "cibus"; amount: number } | null; expect: Expect }[];
  reclassify: { group: string; to: string; from: string | null; merchants: string[]; expected: number; note?: string }[];
  merges?: { redundantTransactionId: string; into: string; expect: Expect }[];
  /** Second approval (adjustments): the reason recorded for these steps. */
  reasonAdjustments?: string;
  pendingPurchases?: { lineId: string | null; category: string; merchantFromLine: boolean; expect: Expect }[];
  thirdPartyEntries?: { transactionId: string; payer: string; expect: Expect }[];
  notes?: { transactionId: string; note: string; expect: Expect }[];
}
const plan = JSON.parse(readFileSync(planPath, "utf8")) as Plan;
const targets = JSON.parse(readFileSync(new URL("../cli-targets.json", import.meta.url), "utf8")) as { real: { endpointId: string } };
const map = JSON.parse(readFileSync(`${PROTECTED_DIR}/phase12/owner-map.json`, "utf8")) as { destinations: Record<string, { ownerId: string }> };
const ctx: Ctx = { ownerId: map.destinations["v1-real"]!.ownerId, origin: "script", reason: plan.reason };

const steps: { step: string; state: "done" | "already" | "would" | "refused"; detail: string; before?: unknown; after?: unknown }[] = [];
const note = (step: string, state: (typeof steps)[number]["state"], detail = "", before?: unknown, after?: unknown) => {
  steps.push({ step, state, detail, before, after });
  console.log(`${state.padEnd(8)} ${step}`);
};

const { db: target, close } = openTarget("v1-real", targets.real.endpointId);
const db = target as unknown as FinDb;
try {
  // ── D-048: active tracking starts with the approved month ──
  {
    const prefs = await getPreferences(db, ctx);
    if (prefs.tracking.activeFrom === plan.trackingActiveFrom) note("active tracking start", "already", "", prefs.tracking);
    else if (!apply) note("active tracking start", "would", "", prefs.tracking);
    else note("active tracking start", "done", "", prefs.tracking, (await updatePreferences(db, ctx, { tracking: { activeFrom: plan.trackingActiveFrom } })).tracking);
  }

  // ── P-6: a default category added since the owner was seeded ──
  for (const key of plan.defaultCategories) {
    const [had] = await db.select().from(categories).where(and(eq(categories.ownerId, ctx.ownerId), eq(categories.defaultKey, key)));
    if (had) note(`default category ${key}`, "already");
    else if (!apply) note(`default category ${key}`, "would");
    else note(`default category ${key}`, "done", "", null, { id: (await addDefaultCategory(db, ctx, key)).id });
  }

  // ── a pending statement line, checked against the plan before anything is decided ──
  const pendingLine = async (lineId: string, e: Expect) => {
    const [l] = await db.select().from(statementLines).where(and(eq(statementLines.ownerId, ctx.ownerId), eq(statementLines.id, lineId)));
    if (!l) return { line: null, problem: "not found" };
    const same = l.date === e.date && l.amount === e.amount && (!e.source || l.sourceKey === e.source) && (!e.descriptionIncludes || l.description.includes(e.descriptionIncludes));
    if (!same) return { line: l, problem: "the line is not the one planned" };
    return { line: l, problem: null };
  };
  // the line's successor (a resolved pending line is superseded by a new line of the same import)
  const successor = async (l: typeof statementLines.$inferSelect) =>
    (await db.select().from(statementLines).where(and(eq(statementLines.ownerId, ctx.ownerId), eq(statementLines.batchId, l.batchId), eq(statementLines.fingerprint, l.fingerprint), eq(statementLines.state, "applied"))))[0] ?? null;

  // ── D-046: the November payment of the loan, recorded without its split ──
  {
    const { line, problem } = await pendingLine(plan.loanPayment.lineId, plan.loanPayment.expect);
    const { commitments } = await listCommitments(db, ctx, today);
    const loans = commitments.filter((c) => c.type === "loan" && c.name.includes(plan.loanPayment.loanNameIncludes) && c.accountId && line?.sourceKey === `acc:${c.accountId}`);
    const label = "loan payment recorded without its split";
    if (problem || !line) note(label, "refused", problem ?? "");
    else if (loans.length !== 1) note(label, "refused", `loans matching the plan: ${loans.length}`);
    else if (line.state === "superseded") {
      const next = await successor(line);
      const [t] = next?.transactionId ? await db.select().from(transactions).where(eq(transactions.id, next.transactionId)) : [];
      note(label, t?.kind === "repayment" && t.commitmentId === loans[0]!.id && t.principal === null ? "already" : "refused", t ? "" : "superseded without the planned repayment");
    } else if (line.state !== "applied" || line.outcome !== "later") note(label, "refused", `line ${line.state}/${line.outcome}`);
    else if (!apply) note(label, "would", "", { line: line.id, loan: loans[0]!.id, monthly: loans[0]!.monthlyPayment });
    else {
      const view = await pendingLineView(db, ctx, line.id, today);
      const r = await resolvePendingLine(db, ctx, line.id, { token: view.token, decision: { action: "create", kind: "loan", categoryId: null, merchantName: null, merchantId: null, counterAccountId: null, commitmentId: loans[0]!.id, components: null, allocationUnknown: true } }, today);
      note(label, "done", "", { line: line.id }, r);
    }
  }

  // ── D-047: the November cash withdrawal, a transfer to the wallet ──
  {
    const { line, problem } = await pendingLine(plan.withdrawal.lineId, plan.withdrawal.expect);
    const label = "card cash withdrawal recorded as a transfer to the wallet";
    if (problem || !line) note(label, "refused", problem ?? "");
    else if (line.state === "superseded") {
      const next = await successor(line);
      const [t] = next?.transactionId ? await db.select().from(transactions).where(eq(transactions.id, next.transactionId)) : [];
      note(label, t?.kind === "transfer" && t.counterAccountId === plan.withdrawal.walletId ? "already" : "refused");
    } else if (line.state !== "applied" || line.outcome !== "later") note(label, "refused", `line ${line.state}/${line.outcome}`);
    else if (!apply) note(label, "would", "", { line: line.id });
    else {
      const view = await pendingLineView(db, ctx, line.id, today);
      if (!view.kinds.includes("transfer") || !view.accounts.some((a) => a.id === plan.withdrawal.walletId)) note(label, "refused", "the line does not offer a transfer to the wallet");
      else {
        const r = await resolvePendingLine(db, ctx, line.id, { token: view.token, decision: { action: "create", kind: "transfer", categoryId: null, merchantName: null, merchantId: null, counterAccountId: plan.withdrawal.walletId } }, today);
        note(label, "done", "", { line: line.id }, r);
      }
    }
  }

  // ── P-5: purchases checked against the plan (date, amount) and their receipt ──
  const purchase = async (id: string, e: Expect) => {
    const [t] = await db.select().from(transactions).where(and(eq(transactions.ownerId, ctx.ownerId), eq(transactions.id, id)));
    if (!t || t.date !== e.date || t.amount !== e.amount || !t.receiptId) return { t: null, r: null };
    const [r] = await db.select().from(receipts).where(and(eq(receipts.ownerId, ctx.ownerId), eq(receipts.id, t.receiptId)));
    return { t, r: r ?? null };
  };
  for (const x of plan.thirdParty) {
    const label = `purchase paid by another person (${x.expect.date})`;
    const { t, r } = await purchase(x.transactionId, x.expect);
    if (!t || !r) note(label, "refused", "not the planned purchase");
    else if (r.kind === "third_party" && t.funding === "third_party") note(label, "already");
    else if (r.kind !== "personal") note(label, "refused", `receipt ${r.kind}`);
    else if (!apply) note(label, "would", "", { funding: t.funding, envelope: !!t.envelopeId });
    else {
      const res = await convertReceipt(db, ctx, r.id, r.revision, "third_party", { transaction: "keep", payer: x.payer, resolutions: t.envelopeId ? { envelope: "clear" } : {} }, today);
      note(label, "done", "", { funding: t.funding, envelope: !!t.envelopeId }, res);
    }
  }
  for (const x of plan.payments) {
    const label = `payment of a purchase (${x.expect.date}) → ${x.payment}${x.otherPart ? ` + part in ${x.otherPart.payment}` : ""}`;
    const { t, r } = await purchase(x.transactionId, x.expect);
    if (!t || !r) note(label, "refused", "not the planned purchase");
    else if (r.payment === x.payment && (r.otherPayment ?? null) === (x.otherPart?.payment ?? null) && (r.otherAmount ?? null) === (x.otherPart?.amount ?? null)) note(label, "already");
    else if (r.kind !== "personal" || r.status !== "final") note(label, "refused", `receipt ${r.kind}/${r.status}`);
    else if (!apply) note(label, "would", "", { payment: r.payment });
    else note(label, "done", "", { payment: r.payment }, await changeReceiptPayment(db, ctx, r.id, r.revision, { payment: x.payment, otherPart: x.otherPart }, today));
  }

  // ── P-5: the card's line of a mixed purchase, taken first as a purchase of its own, moves onto its card part ──
  for (const m of plan.merges ?? []) {
    const label = `card line of a mixed purchase moved onto its card part (${m.expect.date})`;
    const [line] = await db.select().from(statementLines).where(and(eq(statementLines.ownerId, ctx.ownerId), eq(statementLines.state, "applied"), eq(statementLines.date, m.expect.date), eq(statementLines.amount, m.expect.amount), inArray(statementLines.transactionId, [m.redundantTransactionId, m.into])));
    const [into] = await db.select().from(transactions).where(and(eq(transactions.ownerId, ctx.ownerId), eq(transactions.id, m.into)));
    if (!line || !into) note(label, "refused", "line or purchase not found as planned");
    else if (line.transactionId === m.into) {
      note(label, "already");
      // a merge done before the service carried the previous application's import key: it follows the payment now
      const [kept] = await db.select({ key: transactions.legacyImportKey }).from(transactions).where(eq(transactions.id, m.into));
      const deleted = (await db.execute(sql`SELECT before->'transaction'->>'legacyImportKey' AS key FROM fin.audit_log WHERE owner_id = ${ctx.ownerId} AND entity = 'transaction' AND entity_id = ${m.redundantTransactionId} AND action = 'delete' AND after->>'mergedInto' = ${m.into}`)) as unknown as { rows: { key: string | null }[] };
      const key = deleted.rows[0]?.key ?? null;
      const plabel = "provenance of the merged purchase";
      if (!key || kept?.key === key) note(plabel, "already", key ? "" : "no key on the merged purchase");
      else if (kept?.key) note(plabel, "refused", "the kept purchase holds another key");
      else if (!apply) note(plabel, "would");
      else {
        await db.transaction(async (tx) => {
          await tx.update(transactions).set({ legacyImportKey: key }).where(and(eq(transactions.ownerId, ctx.ownerId), eq(transactions.id, m.into)));
          await tx.execute(sql`INSERT INTO fin.audit_log (owner_id, entity, entity_id, action, before, after, origin, reason, months) VALUES (${ctx.ownerId}, 'transaction', ${m.into}, 'provenance-carried', ${JSON.stringify({ legacyImportKey: null })}::jsonb, ${JSON.stringify({ legacyImportKey: key, from: m.redundantTransactionId })}::jsonb, 'script', ${plan.reason}, ARRAY[${m.expect.date.slice(0, 7)}]::text[])`);
        });
        note(plabel, "done");
      }
    }
    else if (!apply) note(label, "would", "", { line: line.id, from: m.redundantTransactionId });
    else note(label, "done", "", { line: line.id, from: m.redundantTransactionId }, await mergeIntoPurchase(db, ctx, { lineId: line.id, into: into.id, expectedRevision: into.revision }));
  }

  // ── P-6: only the reviewed operations, through the audited bulk edit (no rule is learned) ──
  const cats = await db.select().from(categories).where(eq(categories.ownerId, ctx.ownerId));
  const byKey = (k: string) => cats.find((c) => c.defaultKey === k && !c.mergedIntoId);
  for (const g of plan.reclassify) {
    const label = `reclassification ${g.group} → ${g.to}`;
    const to = byKey(g.to);
    const from = g.from ? byKey(g.from) : null;
    if (!to || (g.from && !from)) {
      note(label, apply ? "refused" : "would", "category not found yet");
      continue;
    }
    // the reviewed operations: those merchants (the review names them by the start of the statement's label), recorded
    // before the review, still filed as the review found them
    const rows = (await db.execute(sql`
      SELECT t.id, (SELECT array_agg(a.category_id) FROM fin.transaction_allocations a WHERE a.transaction_id = t.id) AS cats
      FROM fin.transactions t JOIN fin.merchants m ON m.id = t.merchant_id
      WHERE t.owner_id = ${ctx.ownerId} AND t.kind = 'expense' AND (${sql.join(g.merchants.map((n) => sql`starts_with(m.name, ${n})`), sql` OR `)}) AND t.created_at < '2026-12-10'`)) as unknown as { rows: { id: string; cats: (string | null)[] | null }[] };
    const isFrom = (c: (string | null)[] | null) => (from ? !!c && c.length === 1 && c[0] === from.id : !c || c.every((x) => x === null));
    const pending = rows.rows.filter((r) => isFrom(r.cats)).map((r) => r.id);
    const doneAlready = rows.rows.filter((r) => !!r.cats && r.cats.length === 1 && r.cats[0] === to.id).map((r) => r.id);
    // (two groups may share a label: those already filed under the target may belong to the other group)
    if (pending.length === 0 && doneAlready.length >= g.expected) note(label, "already", `${doneAlready.length}`);
    else if (pending.length !== g.expected) note(label, "refused", `found ${pending.length} to change and ${doneAlready.length} already under the target, planned ${g.expected}`);
    else {
      const p = await previewBulk(db, ctx, pending, { type: "category", categoryId: to.id });
      if (p.eligible.length !== g.expected) note(label, "refused", `eligible ${p.eligible.length}/${g.expected}: ${JSON.stringify(p.skipped.map((s) => s.reason))}`);
      else if (!apply) note(label, "would", `${p.eligible.length} operation(s)`, { total: p.total });
      else {
        const res = await applyBulk(db, ctx, pending, { type: "category", categoryId: to.id }, { eligible: p.eligible.length, total: p.total });
        if (g.note) {
          const n = await previewBulk(db, ctx, pending, { type: "note", value: g.note });
          await applyBulk(db, ctx, pending, { type: "note", value: g.note }, { eligible: n.eligible.length, total: n.total });
        }
        note(label, "done", `${res.eligible.length} operation(s)`, { from: g.from }, { to: g.to, ids: pending });
      }
    }
  }

  // ── adjustments approved afterwards (same rules: checked against the plan, through the services, idempotent) ──
  const actx: Ctx = { ...ctx, reason: plan.reasonAdjustments ?? plan.reason };
  for (const x of plan.pendingPurchases ?? []) {
    const label = `pending card line → purchase in ${x.category} (${x.expect.date})`;
    const candidates = await db.select().from(statementLines).where(and(eq(statementLines.ownerId, ctx.ownerId), eq(statementLines.date, x.expect.date), eq(statementLines.amount, x.expect.amount)));
    // (a resolved line is superseded by a new line of the same import: the planned one is found by its identity)
    const planned = x.lineId ? candidates.find((l) => l.id === x.lineId) : null;
    const lines = candidates.filter((l) => (!x.expect.descriptionIncludes || l.description.includes(x.expect.descriptionIncludes)) && (!planned || (l.batchId === planned.batchId && l.fingerprint === planned.fingerprint)));
    const open = lines.filter((l) => l.state === "applied" && l.outcome === "later");
    const done = lines.filter((l) => l.state === "applied" && l.outcome === "created" && l.transactionId);
    const cat = byKey(x.category);
    if (!cat) note(label, "refused", "category not found");
    else if (open.length === 0 && done.length === 1) {
      const [t] = await db.select().from(transactions).where(eq(transactions.id, done[0]!.transactionId!));
      note(label, t?.kind === "expense" && t.funding === "personal" ? "already" : "refused");
    } else if (open.length !== 1) note(label, "refused", `pending lines matching the plan: ${open.length}`);
    else if (!apply) note(label, "would", "", { line: open[0]!.id });
    else {
      const view = await pendingLineView(db, actx, open[0]!.id, today);
      if (!view.kinds.includes("purchase")) note(label, "refused", "the line does not offer a purchase");
      else {
        const r = await resolvePendingLine(db, actx, open[0]!.id, { token: view.token, decision: { action: "create", kind: "purchase", categoryId: cat.id, merchantName: x.merchantFromLine ? open[0]!.description.slice(0, 80) : null, merchantId: null, counterAccountId: null } }, today);
        note(label, "done", "", { line: open[0]!.id }, r);
      }
    }
  }
  for (const x of plan.thirdPartyEntries ?? []) {
    const label = `purchase paid by another person, without receipt (${x.expect.date})`;
    const [t] = await db.select().from(transactions).where(and(eq(transactions.ownerId, ctx.ownerId), eq(transactions.id, x.transactionId)));
    if (!t || t.date !== x.expect.date || t.amount !== x.expect.amount || t.kind !== "expense") note(label, "refused", "not the planned purchase");
    else if (t.funding === "third_party") note(label, "already");
    else if (t.receiptId || t.envelopeId) note(label, "refused", "receipt or envelope: not this path");
    else {
      const v = await getTransaction(db, actx, t.id);
      const d = draftFromTransaction(storedOf(v), "edit", today);
      if (!d) note(label, "refused", "no draft");
      else if (!apply) note(label, "would", "", { funding: t.funding });
      else {
        const res = await updateEntry(db, actx, t.id, t.revision, { draft: { ...d, kind: "thirdparty", counterparty: x.payer, otherPart: null }, merchantName: null }, today);
        note(label, "done", "", { funding: t.funding }, { funding: res.transaction.funding });
      }
    }
  }
  for (const x of plan.notes ?? []) {
    const label = `note on a purchase (${x.expect.date})`;
    const [t] = await db.select().from(transactions).where(and(eq(transactions.ownerId, ctx.ownerId), eq(transactions.id, x.transactionId)));
    if (!t || t.date !== x.expect.date || t.amount !== x.expect.amount) note(label, "refused", "not the planned purchase");
    else if (t.note?.includes(x.note)) note(label, "already");
    else if (!apply) note(label, "would", "", { note: t.note });
    else {
      const p = await previewBulk(db, actx, [t.id], { type: "note", value: x.note });
      await applyBulk(db, actx, [t.id], { type: "note", value: x.note }, { eligible: p.eligible.length, total: p.total });
      note(label, "done");
    }
  }

  mkdirSync(out, { recursive: true, mode: 0o700 });
  writeFileSync(`${out}/${apply ? "changes-applied" : "changes-planned"}.json`, JSON.stringify({ at: new Date().toISOString(), apply, plan, steps }, null, 1), { mode: 0o600, flag: "wx" });
  const count = (s: string) => steps.filter((x) => x.state === s).length;
  console.log(`${apply ? "applied" : "dry run"}: ${count("done")} done, ${count("would")} to do, ${count("already")} already in place, ${count("refused")} refused — details in the protected folder`);
  process.exitCode = count("refused") ? 1 : 0;
} finally {
  await close();
}
