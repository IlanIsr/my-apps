/**
 * Phase 10 — the CLI on real services (PGlite): the same closing as the UI
 * (parity), read-only unless --apply, stale-plan protection, explicit owner,
 * audit origin `script`, no amount in its output, exports only with
 * --unmasked. Synthetic data only.
 */
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { and, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";

import { auditLog, closingVersions, monthClosings } from "@/db/fin";
import { emptyDraft, type EntryDraft } from "@/domain/entry";
import { createAccount } from "@/server/accounts";
import { declareBalance } from "@/server/balances";
import { activeCategories, ensureDefaultCategories } from "@/server/categories";
import { closingView } from "@/server/closing";
import type { Ctx, FinDb } from "@/server/core";
import { createEntry } from "@/server/entry";
import { confirmRequirementStart } from "@/server/imports";

import { CliError, runCli } from "../../scripts/cli";
import { createTestDb, newOwner } from "../support/pglite";

let db: FinDb;
beforeAll(async () => {
  db = (await createTestDb()).db as unknown as FinDb;
});

const today = "2026-11-18";
const dir = mkdtempSync(join(tmpdir(), "expenses-cli-"));

async function owner() {
  const ctx: Ctx = { ownerId: newOwner("cli"), origin: "user" };
  await ensureDefaultCategories(db, ctx);
  const cats = await activeCategories(db, ctx);
  const groceries = cats.find((c) => c.defaultKey === "groceries")!.id;
  const bank = await createAccount(db, ctx, { name: "Leumi", type: "bank" }, today);
  await confirmRequirementStart(db, ctx, `acc:${bank.id}`);
  const add = (date: string, amount: string) => createEntry(db, ctx, { draft: { ...emptyDraft("expense", today, "cash"), amount, date, categoryId: groceries } as EntryDraft, merchantName: null }, today);
  await add("2026-10-01", "120");
  await add("2026-10-12", "333.33");
  await declareBalance(db, ctx, { accountId: bank.id, date: "2026-10-31", amount: 480000 }, today);
  return { ctx, add };
}

function cli(args: string[]) {
  const lines: string[] = [];
  return runCli(args, { db, env: "test", today, write: (l) => lines.push(l) }).then((code) => ({ code, lines, json: lines.filter((l) => l.startsWith("{")).map((l) => JSON.parse(l) as Record<string, unknown>) }));
}

describe("CLI", () => {
  it("same closing as the UI: preview → plan, dry run writes nothing, --apply confirms with origin script; no amount printed", async () => {
    const s = await owner();
    const o = ["--owner", s.ctx.ownerId, "--json"];
    const plan = join(dir, `${s.ctx.ownerId}.json`);
    let r = await cli(["closing", "start", "2026-10", ...o]);
    expect(r.json[0]).toMatchObject({ dryRun: true });
    expect(await db.select().from(monthClosings).where(eq(monthClosings.ownerId, s.ctx.ownerId))).toHaveLength(0);
    await cli(["closing", "start", "2026-10", ...o, "--apply"]);
    await cli(["closing", "review", "2026-10", "--steps", "savings,summary", ...o, "--apply"]);
    r = await cli(["closing", "preview", "2026-10", "--plan", plan, ...o]);
    const ui = await closingView(db, { ...s.ctx, origin: "user" }, "2026-10", today);
    const preview = r.json[0] as { steps: { key: string; state: string }[]; confirm: { ok: boolean } };
    expect(preview.steps.map((x) => [x.key, x.state])).toEqual(ui.steps.map((x) => [x.key, x.state]));
    expect(preview.confirm.ok).toBe(true);
    expect(JSON.parse(readFileSync(plan, "utf8"))).toMatchObject({ kind: "expenses-closing-plan/1", env: "test", owner: s.ctx.ownerId, month: "2026-10" });
    // dry run of the confirmation: nothing written
    r = await cli(["closing", "confirm", "2026-10", "--plan", plan, ...o]);
    expect(r.json[0]).toMatchObject({ dryRun: true, confirmable: true });
    expect(await db.select().from(closingVersions).where(eq(closingVersions.ownerId, s.ctx.ownerId))).toHaveLength(0);
    r = await cli(["closing", "confirm", "2026-10", "--plan", plan, ...o, "--apply"]);
    expect(r.json[0]).toMatchObject({ month: "2026-10", changed: true, revision: 1 });
    const audits = await db.select().from(auditLog).where(and(eq(auditLog.ownerId, s.ctx.ownerId), eq(auditLog.entity, "month_closing"), eq(auditLog.action, "close")));
    expect(audits[0]).toMatchObject({ origin: "script", sessionId: "cli:test" });
    r = await cli(["status", ...o]);
    expect((r.json[0]!.months as { month: string; state: string }[]).find((m) => m.month === "2026-10")).toMatchObject({ state: "closed" });
    // nothing printed is an amount (45 333 agorot = 453,33)
    const all = (await Promise.all([cli(["status", ...o]), cli(["quality", ...o]), cli(["reports", "list", ...o]), cli(["closing", "preview", "2026-10", ...o])])).flatMap((x) => x.lines).join("\n");
    // (identifiers and hashes are random hex: they may contain these digits by chance)
    const text = all.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, "<id>").replace(/\b[0-9a-f]{40,64}\b/gi, "<hash>");
    expect(text).not.toMatch(/453|45333|₪|480000/);
  });

  it("a plan made before a change is refused (stale), as is a plan of another owner or environment", async () => {
    const s = await owner();
    const o = ["--owner", s.ctx.ownerId, "--json"];
    const plan = join(dir, `${s.ctx.ownerId}-stale.json`);
    await cli(["closing", "start", "2026-10", ...o, "--apply"]);
    await cli(["closing", "review", "2026-10", "--steps", "savings,summary", ...o, "--apply"]);
    await cli(["closing", "preview", "2026-10", "--plan", plan, ...o]);
    await s.add("2026-10-20", "10");
    await expect(cli(["closing", "confirm", "2026-10", "--plan", plan, ...o, "--apply"])).rejects.toMatchObject({ code: "stale plan: the month changed since the preview" });
    await expect(runCli(["closing", "confirm", "2026-10", "--plan", plan, "--owner", "someone_else"], { db, env: "test", today, write: () => undefined })).rejects.toBeInstanceOf(CliError);
    await expect(runCli(["closing", "confirm", "2026-10", "--plan", plan, "--owner", s.ctx.ownerId], { db, env: "preprod", today, write: () => undefined })).rejects.toMatchObject({ code: "plan does not match --env / --owner / month" });
    expect(await db.select().from(closingVersions).where(eq(closingVersions.ownerId, s.ctx.ownerId))).toHaveLength(0);
  });

  it("D-025: explicitly requested financial output (--amounts --json) — the month, the confirmation's dry-run impact, the register — audited without the figures", async () => {
    const s = await owner();
    const o = ["--owner", s.ctx.ownerId, "--json", "--amounts"];
    await expect(cli(["month", "2026-10", "--owner", s.ctx.ownerId, "--json"])).rejects.toMatchObject({ code: "month shows amounts: add --amounts --json" });
    await expect(cli(["month", "2026-10", "--owner", s.ctx.ownerId, "--amounts"])).rejects.toMatchObject({ code: "--amounts needs --json (structured output)" });
    // the month before any closing: the live computation only, never presented as validated
    let r = await cli(["month", "2026-10", ...o]);
    const m = r.json[0] as { moneyUnit: string; validated: unknown; live: { validated: boolean; partial: boolean; snapshot: { figures: { net: number } } } };
    expect(m).toMatchObject({ moneyUnit: "agorot", currency: "ILS", validated: null, live: { validated: false, partial: false } });
    expect(m.live.snapshot.figures.net).toBe(12000 + 33330);
    // the current month so far: partial
    r = await cli(["month", "2026-11", ...o]);
    expect(r.json[0]).toMatchObject({ live: { validated: false, partial: true } });
    // the dry-run impact of a confirmation, in figures
    await cli(["closing", "start", "2026-10", "--owner", s.ctx.ownerId, "--apply"]);
    await cli(["closing", "review", "2026-10", "--steps", "savings,summary", "--owner", s.ctx.ownerId, "--apply"]);
    const plan = join(dir, `${s.ctx.ownerId}-amounts.json`);
    r = await cli(["closing", "preview", "2026-10", "--plan", plan, ...o]);
    expect(r.json[0]).toMatchObject({ impact: { newVersion: true, revision: 1, savingsDelta: 0, needsResolution: [], figures: { net: 45330 } } });
    r = await cli(["closing", "confirm", "2026-10", "--plan", plan, ...o]);
    expect(r.json[0]).toMatchObject({ dryRun: true, impact: { newVersion: true } });
    expect(await db.select().from(closingVersions).where(eq(closingVersions.ownerId, s.ctx.ownerId))).toHaveLength(0);
    await cli(["closing", "confirm", "2026-10", "--plan", plan, "--owner", s.ctx.ownerId, "--apply"]);
    // after the closing: the validated version, and the status with its validated figures
    r = await cli(["month", "2026-10", ...o]);
    expect(r.json[0]).toMatchObject({ state: "closed", validated: { revision: 1, snapshot: { figures: { net: 45330 } } }, live: null });
    r = await cli(["status", ...o]);
    expect((r.json[0]!.months as { month: string; validated: unknown }[]).find((x) => x.month === "2026-10")).toMatchObject({ validated: { net: 45330 } });
    r = await cli(["register", "--from", "2026-10-01", "--to", "2026-10-31", ...o]);
    expect((r.json[0]!.rows as { amount: number }[]).map((x) => x.amount).sort((a, b) => a - b)).toEqual([12000, 33330]);
    // each financial output is in the history (what was asked), never its figures
    const logged = await db.select().from(auditLog).where(and(eq(auditLog.ownerId, s.ctx.ownerId), eq(auditLog.action, "financial-output")));
    expect(logged.map((x) => x.entityId).sort()).toEqual(["closing-confirm-dry-run", "closing-preview", "month", "month", "month", "register", "status"]);
    expect(logged.every((x) => x.origin === "script")).toBe(true);
    expect(JSON.stringify(logged.map((x) => x.after))).not.toMatch(/45330|33330|12000/);
  });

  it("errors are codes only (stderr in the entry point): no amount, address or credential", async () => {
    const msgs: string[] = [];
    const { cliFailure } = await import("../../scripts/cli");
    cliFailure(new CliError("stale plan: the month changed since the preview"), (l) => msgs.push(l));
    cliFailure(new Error("connect postgresql://user:secret@host/db failed with 45330"), (l) => msgs.push(l));
    expect(msgs).toEqual(["error: stale plan: the month changed since the preview", "failed: Error"]);
  });

  it("exports need --unmasked and an explicit file; an owner is always required", async () => {
    const s = await owner();
    await expect(cli(["export", "json", "--owner", s.ctx.ownerId, "--out", join(dir, "x.json")])).rejects.toMatchObject({ code: "exports contain unmasked amounts: add --unmasked" });
    await cli(["export", "csv", "--owner", s.ctx.ownerId, "--from", "2026-10-01", "--to", "2026-10-31", "--unmasked", "--out", join(dir, "r.csv")]);
    const csv = readFileSync(join(dir, "r.csv"), "utf8");
    expect(csv.split("\r\n")[0]).toContain("transaction_id,purchase_date");
    expect(csv).toContain(",333.30,33330,"); // cash rounded to 10 agorot (canonical amount)
    await expect(cli(["status"])).rejects.toMatchObject({ code: "missing --owner" });
  });
});
