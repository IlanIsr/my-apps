/**
 * Phase 12.7 — applies the changes the user approved after the correction campaign to the real-data branch, and
 * nothing else. Temporary tooling (deleted with this folder). The values — rates, dates, the rule — come from a
 * private plan file; this file holds the mechanism only. Every change goes through the application's own service
 * (audited, origin « script », with the plan's reason); each step is skipped when already in the approved state, so
 * a second run changes nothing. Without `--apply` it only says what it would do.
 *
 *   node --conditions=react-server --import tsx scripts/legacy-migration/apply-acceptance.ts --plan <private json> --out <private folder> [--apply]
 *
 * The plan: { reason, referenceRates: [{ reference, effectiveDate, rate, note }], requirementsFrom: date,
 *   financingRule: { id, effectiveDate, reason }, statisticsPeriod: "month", legacyDefaults: { expected: n } }
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import process from "node:process";

import { and, asc, eq, isNull, sql } from "drizzle-orm";

import { accounts, cards, recurringRuleVersions, recurringRules, referenceRates, statementRequirements } from "@/db/fin";
import { addReferenceRate } from "@/server/commitments";
import type { Ctx, FinDb } from "@/server/core";
import { requireStatements } from "@/server/imports";
import { getPreferences, updatePreferences } from "@/server/preferences";
import { toVersion, updateRule } from "@/server/recurring";

import { openTarget } from "./pipeline";
import { PROTECTED_DIR } from "./source.mjs";

const args = process.argv.slice(2);
const arg = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const planPath = arg("--plan");
const out = arg("--out");
const apply = args.includes("--apply");
if (!planPath?.startsWith(`${PROTECTED_DIR}/`) || !out?.startsWith(`${PROTECTED_DIR}/`)) throw new Error("usage: --plan <private json> --out <private folder> [--apply] — both inside the protected directory");

interface Plan {
  reason: string;
  referenceRates: { reference: "prime"; effectiveDate: string; rate: number; note: string }[];
  requirementsFrom: string;
  financingRule: { id: string; effectiveDate: string; reason: string };
  statisticsPeriod: "month";
  legacyDefaults: { expected: number };
}
const plan = JSON.parse(readFileSync(planPath, "utf8")) as Plan;
const targets = JSON.parse(readFileSync(new URL("../cli-targets.json", import.meta.url), "utf8")) as { real: { endpointId: string } };
const map = JSON.parse(readFileSync(`${PROTECTED_DIR}/phase12/owner-map.json`, "utf8")) as { destinations: Record<string, { ownerId: string }> };
const ctx: Ctx = { ownerId: map.destinations["v1-real"]!.ownerId, origin: "script", reason: plan.reason };

const steps: { step: string; state: "done" | "already" | "would" | "refused"; detail: string; before?: unknown; after?: unknown }[] = [];
const note = (step: string, state: (typeof steps)[number]["state"], detail: string, before?: unknown, after?: unknown) => {
  steps.push({ step, state, detail, before, after });
  console.log(`${state.padEnd(8)} ${step}`);
};

const { db: target, close } = openTarget("v1-real", targets.real.endpointId);
const db = target as unknown as FinDb;
try {
  // ── reference rates: the shared history both loans read ──
  const existing = await db.select().from(referenceRates).where(eq(referenceRates.ownerId, ctx.ownerId)).orderBy(asc(referenceRates.effectiveDate));
  for (const r of plan.referenceRates) {
    const same = existing.find((x) => x.reference === r.reference && x.effectiveDate === r.effectiveDate);
    if (same && same.rate !== r.rate) note(`reference rate ${r.effectiveDate}`, "refused", "another value is recorded for that day — nothing is overwritten", same);
    else if (same) note(`reference rate ${r.effectiveDate}`, "already", "");
    else if (!apply) note(`reference rate ${r.effectiveDate}`, "would", "", null, r);
    else note(`reference rate ${r.effectiveDate}`, "done", "", null, await addReferenceRate(db, ctx, r));
  }

  // ── statements required from the approved day, for the bank account and its card only ──
  const banks = await db.select().from(accounts).where(and(eq(accounts.ownerId, ctx.ownerId), eq(accounts.type, "bank"), isNull(accounts.archivedAt)));
  const ownCards = await db.select().from(cards).where(and(eq(cards.ownerId, ctx.ownerId), isNull(cards.archivedAt)));
  if (banks.length !== 1 || ownCards.length !== 1) throw new Error("unexpected sources: exactly one bank account and one card are expected");
  for (const key of [`acc:${banks[0]!.id}`, `card:${ownCards[0]!.id}`]) {
    const rows = await db.select().from(statementRequirements).where(and(eq(statementRequirements.ownerId, ctx.ownerId), eq(statementRequirements.sourceKey, key)));
    const label = `statements required from ${plan.requirementsFrom} (${key.split(":")[0]})`;
    const before = rows.map((r) => ({ from: r.from, to: r.to, startConfirmed: r.startConfirmed }));
    if (rows.length === 1 && rows[0]!.from === plan.requirementsFrom && rows[0]!.to === null && rows[0]!.startConfirmed) note(label, "already", "", before);
    else if (rows.length !== 1 || rows[0]!.to !== null) note(label, "refused", "the source does not hold one open requirement", before);
    else if (!apply) note(label, "would", "", before);
    else {
      await requireStatements(db, ctx, key, plan.requirementsFrom);
      const after = await db.select().from(statementRequirements).where(and(eq(statementRequirements.ownerId, ctx.ownerId), eq(statementRequirements.sourceKey, key)));
      note(label, "done", "", before, after.map((r) => ({ from: r.from, to: r.to, startConfirmed: r.startConfirmed })));
    }
  }

  // ── the estimated financing adjustment: the same planned estimate, paid from the account on its day ──
  {
    const [rule] = await db.select().from(recurringRules).where(and(eq(recurringRules.ownerId, ctx.ownerId), eq(recurringRules.id, plan.financingRule.id)));
    const versions = rule ? await db.select().from(recurringRuleVersions).where(and(eq(recurringRuleVersions.ownerId, ctx.ownerId), eq(recurringRuleVersions.ruleId, rule.id))) : [];
    const v = versions.find((x) => x.effectiveDate === plan.financingRule.effectiveDate);
    const label = "estimated financing adjustment: payment means";
    if (!rule || versions.length !== 1 || !v) note(label, "refused", "the rule or its single version was not found as planned");
    else if (v.amountKnown) note(label, "refused", "the rule is no longer an estimate");
    else if (v.paymentKind === "account" && v.accountId === banks[0]!.id) note(label, "already", "", { paymentKind: v.paymentKind });
    else if (!apply) note(label, "would", "", { paymentKind: v.paymentKind });
    else {
      const t = toVersion(v);
      await updateRule(db, ctx, rule.id, rule.revision, {
        version: { effectiveDate: v.effectiveDate, reason: plan.financingRule.reason, template: { kind: t.kind, amount: t.amount, amountKnown: t.amountKnown, frequency: t.frequency, every: t.every, unit: t.unit, day: t.day, anchor: t.anchor, categoryId: t.categoryId, merchantId: t.merchantId, payment: { kind: "account", accountId: banks[0]!.id, cardId: null, methodId: null }, commitmentId: t.commitmentId } },
      });
      const [after] = await db.select().from(recurringRuleVersions).where(eq(recurringRuleVersions.id, v.id));
      note(label, "done", "", { paymentKind: v.paymentKind, cardId: v.cardId, accountId: v.accountId, reason: v.reason }, { paymentKind: after!.paymentKind, cardId: after!.cardId, accountId: after!.accountId, reason: after!.reason, amount: after!.amount, amountKnown: after!.amountKnown, anchor: after!.anchor });
    }
  }

  // ── the default statistics period, as it was before the verification clicks ──
  {
    const prefs = await getPreferences(db, ctx);
    if (prefs.statistics.period === plan.statisticsPeriod) note("default statistics period", "already", "", prefs.statistics);
    else if (!apply) note("default statistics period", "would", "", prefs.statistics);
    else note("default statistics period", "done", "", prefs.statistics, (await updatePreferences(db, ctx, { statistics: { period: plan.statisticsPeriod } })).statistics);
  }

  // ── the previous application's default categories created for the destination owner by a local visit ──
  {
    const rows = ((await db.execute(sql`SELECT * FROM public.categories WHERE owner_id = ${ctx.ownerId} ORDER BY position`)) as unknown as { rows: Record<string, unknown>[] }).rows;
    // nothing of the previous application may reference them: that owner holds nothing else there
    const others = ((await db.execute(sql`
      SELECT (SELECT count(*) FROM public.transactions WHERE owner_id = ${ctx.ownerId})::int AS transactions,
             (SELECT count(*) FROM public.receipts WHERE owner_id = ${ctx.ownerId})::int AS receipts,
             (SELECT count(*) FROM public.goals WHERE owner_id = ${ctx.ownerId})::int AS goals,
             (SELECT count(*) FROM public.category_rules WHERE owner_id = ${ctx.ownerId})::int AS rules,
             (SELECT count(*) FROM public.products WHERE owner_id = ${ctx.ownerId})::int AS products,
             (SELECT count(*) FROM public.stores WHERE owner_id = ${ctx.ownerId})::int AS stores,
             (SELECT count(*) FROM public.shopping_items WHERE owner_id = ${ctx.ownerId})::int AS shopping`)) as unknown as { rows: Record<string, number>[] }).rows[0]!;
    const untouched = rows.every((r) => r.name === null && r.budget === null && r.archived === false);
    const label = "previous application's default categories of the local user";
    if (rows.length === 0) note(label, "already", "none left");
    else if (rows.length !== plan.legacyDefaults.expected || !untouched || Object.values(others).some((n) => n !== 0)) note(label, "refused", `found ${rows.length}, untouched ${untouched}, other rows of that owner ${JSON.stringify(others)}`);
    else if (!apply) note(label, "would", `${rows.length} row(s)`);
    else {
      mkdirSync(out, { recursive: true, mode: 0o700 });
      // recovery: the rows as they were, to re-insert
      writeFileSync(`${out}/legacy-default-categories-removed.json`, JSON.stringify(rows, null, 1), { mode: 0o600, flag: "wx" });
      const removed = ((await db.execute(sql`DELETE FROM public.categories WHERE owner_id = ${ctx.ownerId} RETURNING id`)) as unknown as { rows: unknown[] }).rows.length;
      note(label, removed === rows.length ? "done" : "refused", `${removed} row(s) removed; copy kept beside this report`);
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
