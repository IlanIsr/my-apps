/**
 * D-027 — the Phase 10 manual acceptance findings, on real services
 * (PGlite, real migrations), with the acceptance month rebuilt from synthetic
 * data: one cash expense of 150 ₪ on 1 November, no income, no account, no
 * statement source. Every module must say the same thing:
 *
 * - FIN-001: closed « sans relevé requis », never « entièrement rapproché »
 *   (closing view, list, report, CLI);
 * - FIN-002: potential savings −150 ₪ everywhere (KPI, snapshot, report,
 *   CLI); only its rate is not applicable;
 * - FIN-003: the projection cannot be computed (no account): negative
 *   periods unknown, never « none » (engine, snapshot, report).
 */
import { beforeAll, describe, expect, it } from "vitest";

import { formatMoney } from "@/domain/format";
import { emptyDraft, type EntryDraft } from "@/domain/entry";
import { DEFAULT_DASHBOARD } from "@/domain/stats/dashboard";
import type { ClosingSnapshot } from "@/domain/closing-snapshot";
import { activeCategories, ensureDefaultCategories } from "@/server/categories";
import { acknowledgeWarning, closingView, confirmClosing, listClosings, markReviewed, startClosing } from "@/server/closing";
import type { Ctx, FinDb } from "@/server/core";
import { createEntry } from "@/server/entry";
import { projection } from "@/server/projections";
import { reportHtml } from "@/server/reports";
import { overview } from "@/server/stats";

import { runCli } from "../../scripts/cli";
import { createTestDb, newOwner } from "../support/pglite";

let db: FinDb;
beforeAll(async () => {
  db = (await createTestDb()).db as unknown as FinDb;
});

const today = "2026-12-06";

async function acceptanceMonth() {
  const ctx: Ctx = { ownerId: newOwner("fin"), origin: "user" };
  await ensureDefaultCategories(db, ctx);
  const cats = await activeCategories(db, ctx);
  const groceries = cats.find((c) => c.defaultKey === "groceries")!.id;
  await createEntry(db, ctx, { draft: { ...emptyDraft("expense", today, "cash"), amount: "150", date: "2026-11-01", categoryId: groceries } as EntryDraft, merchantName: "Test Phase 10" }, today);
  await startClosing(db, ctx, "2026-11", today);
  for (const step of ["budgets", "envelopes", "allocations", "savings", "summary"] as const) await markReviewed(db, ctx, { month: "2026-11", step, reviewed: true }, today);
  const v = await closingView(db, ctx, "2026-11", today);
  for (const w of v.steps.flatMap((s) => s.warnings)) await acknowledgeWarning(db, ctx, { month: "2026-11", key: w.key, fingerprint: w.fingerprint }, today);
  const again = await closingView(db, ctx, "2026-11", today);
  const r = await confirmClosing(db, ctx, { month: "2026-11", dataRev: again.row!.dataRev }, today);
  return { ctx, warnings: v.steps.flatMap((s) => s.warnings), r };
}

function cli(args: string[]) {
  const lines: string[] = [];
  return runCli(args, { db, env: "test", today, write: (l) => lines.push(l) }).then(() => lines.filter((l) => l.startsWith("{")).map((l) => JSON.parse(l) as Record<string, unknown>));
}

describe("D-027 — the acceptance month, the same in every module", () => {
  it("FIN-001 / FIN-002 / FIN-003 across closing, list, snapshot, report, KPI and CLI", async () => {
    const s = await acceptanceMonth();
    // a valid cash-only month: nothing to acknowledge, no bank account or statement invented
    expect(s.warnings).toEqual([]);
    expect(s.r.changed).toBe(true);

    // FIN-001 — closing view and list
    const v = await closingView(db, s.ctx, "2026-11", today);
    expect(v.kind).toBe("closed");
    expect(v.closedAs).toBe("no-statements");
    const list = await listClosings(db, s.ctx, today);
    expect(list.find((m) => m.month === "2026-11")).toMatchObject({ kind: "closed", closedAs: "no-statements" });

    // frozen snapshot
    const snap = v.current!.snapshot as ClosingSnapshot;
    expect(snap.indicators.coverage.ratio).toBeNull();
    expect(snap.figures.potentialSavings).toBe(-15000);
    expect(snap.savings.potential).toBe(-15000);
    expect(snap.accounts).toEqual([]);
    expect(snap.projection!.horizons.length).toBeGreaterThan(0);
    for (const h of snap.projection!.horizons) {
      expect(h.negative).toEqual([]);
      expect(h.unknown!.length).toBe(h.months + 1);
    }

    // the report (FR) says the same
    const id = v.reports.find((r) => r.locale === "fr")!.id;
    const html = await reportHtml(db, s.ctx, id, { fonts: false });
    expect(html).toContain("Clôturé · aucun relevé requis");
    expect(html).not.toContain("entièrement rapproché");
    expect(html).not.toContain("importés et rapprochés");
    expect(html).toContain(formatMoney(-15000, "fr", { sign: "always" }));
    expect(html).toContain("taux non applicable : aucun revenu");
    expect(html).toContain("inconnues : projection non calculable");
    expect(html).not.toMatch(/<td class="rp-n">aucune<\/td>/);

    // FIN-002 — the dashboard KPI (canonical layer)
    const ov = await overview(db, s.ctx, { period: { key: "pick", month: "2026-11" }, compare: "none", perspective: "purchase" }, today, DEFAULT_DASHBOARD);
    const k = ov.kpis.find((x) => x.key === "savings")!;
    expect(k.value).toBe(-15000);
    expect(k.meta.rate).toBeNull();

    // FIN-003 — the live projection (dashboard / projections page)
    const p = await projection(db, s.ctx, today, { horizon: 12 });
    expect(p.result.outlook.status).toBe("unknown");
    expect(p.result.firstNegative).toBeNull();

    // CLI: same wording, same figures
    const [status] = await cli(["status", "--owner", s.ctx.ownerId, "--json", "--amounts"]);
    const m = (status!.months as Record<string, unknown>[]).find((x) => x.month === "2026-11")!;
    expect(m).toMatchObject({ state: "closed", closedAs: "no-statements", validated: { potentialSavings: -15000, savingsRate: null, income: 0 } });
  });
});
