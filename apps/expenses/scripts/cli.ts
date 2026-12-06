/**
 * The Expenses CLI (spec §39, DECISIONS D-024) — the same services as the
 * UI, nothing privileged:
 *
 * - explicit environment (`--env preprod|e2e|test|prod`, checked against
 *   the database endpoint) and owner (`--owner <Clerk user id>`);
 * - read-only by default: a command that changes data only describes what
 *   it would do, unless `--apply` is given;
 * - stale-plan protection: `closing preview --plan F` writes a plan (data
 *   revision and content hash of the closing it saw); `closing confirm
 *   --plan F --apply` refuses when the month changed since;
 * - every service rule applies (validation, locks, audit with origin
 *   `script`, owner isolation, closing invalidation);
 * - output: JSON with `--json`, else short lines; never an amount, an
 *   address or a credential (files are written only where `--out` says).
 *
 * No AI assistant is involved: commands run as typed.
 */
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

import type { Locale } from "@/domain/format";
import { snapshotContent } from "@/domain/closing-snapshot";
import { REVIEW_STEPS, type ReviewStep } from "@/domain/closing";
import * as closing from "@/server/closing";
import type { Ctx, FinDb } from "@/server/core";
import { ServiceError } from "@/server/core";
import { type MailProvider, appUrl } from "@/server/email";
import { exportJson, parseRegisterFilter, registerCsv, registerRows, registerXlsx } from "@/server/exports";
import { runJobs } from "@/server/jobs";
import type { PdfRenderer } from "@/server/pdf";
import { getPreferences } from "@/server/preferences";
import { reviewState } from "@/server/quality";
import { listReports, reportPdf } from "@/server/reports";

export interface CliDeps {
  db: FinDb;
  env: string;
  today: string;
  write: (line: string) => void;
  renderer?: PdfRenderer;
  mailer?: MailProvider;
}

export interface Parsed {
  cmd: string[];
  flags: Record<string, string | true>;
}

export function parseArgs(argv: readonly string[]): Parsed {
  const cmd: string[] = [];
  const flags: Record<string, string | true> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a.startsWith("--")) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith("--") && !["apply", "json", "confirm-prod", "unmasked", "claude"].includes(key)) {
        flags[key] = next;
        i++;
      } else flags[key] = true;
    } else cmd.push(a);
  }
  return { cmd, flags };
}

export class CliError extends Error {
  constructor(public readonly code: string) {
    super(code);
    this.name = "CliError";
  }
}

const str = (f: Parsed["flags"], k: string): string | null => (typeof f[k] === "string" ? (f[k] as string) : null);
const need = (f: Parsed["flags"], k: string): string => {
  const v = str(f, k);
  if (!v) throw new CliError(`missing --${k}`);
  return v;
};

export interface ClosingPlan {
  kind: "expenses-closing-plan/1";
  env: string;
  owner: string;
  month: string;
  dataRev: number;
  /** SHA-256 of the content the closing would freeze (no figure in the plan itself). */
  contentSha256: string;
  warnings: { key: string; fingerprint: string; kind: string }[];
  createdAt: string;
}

const sha = (s: string) => createHash("sha256").update(s).digest("hex");

/** Runs one command; returns the process exit code. */
export async function runCli(argv: readonly string[], deps: CliDeps): Promise<number> {
  const { cmd, flags } = parseArgs(argv);
  const json = flags.json === true;
  const apply = flags.apply === true;
  const owner = need(flags, "owner");
  if (!/^[A-Za-z0-9_]{3,100}$/.test(owner)) throw new CliError("invalid --owner");
  // `--claude`: the run is a Claude-assisted correction (spec FW-17) — recorded as such in the history
  const ctx: Ctx = { ownerId: owner, origin: flags.claude === true ? "claude_cli" : "script", sessionId: `cli:${deps.env}` };
  const out = (obj: Record<string, unknown>, line: string) => deps.write(json ? JSON.stringify(obj) : line);
  const db = deps.db;
  const [a, b] = cmd;

  if (a === "status") {
    const list = await closing.listClosings(db, ctx, deps.today);
    out({ months: list.map((m) => ({ month: m.month, state: m.kind, revision: m.revision, coverage: m.coverage, report: m.report?.status ?? null })) }, list.map((m) => `${m.month}  ${m.kind}${m.revision ? ` v${m.revision}` : ""}${m.report ? ` report:${m.report.status}` : ""}`).join("\n"));
    return 0;
  }
  if (a === "quality") {
    const r = await reviewState(db, ctx, deps.today);
    out(
      { count: r.count, open: r.open.map((i) => ({ key: i.key, kind: i.kind, severity: i.severity, months: i.months, count: i.count })), acknowledged: r.acknowledged.length },
      [`open: ${r.open.length} (header count ${r.count}), acknowledged: ${r.acknowledged.length}`, ...r.open.map((i) => `${i.severity.padEnd(8)} ${i.kind} ${i.months.join(",")}`)].join("\n"),
    );
    return 0;
  }
  if (a === "closing") {
    const month = cmd[2] ?? need(flags, "month");
    if (b === "preview") {
      const v = await closing.closingView(db, ctx, month, deps.today);
      const plan: ClosingPlan = {
        kind: "expenses-closing-plan/1",
        env: deps.env,
        owner,
        month,
        dataRev: v.row?.dataRev ?? 0,
        contentSha256: v.preview ? sha(snapshotContent(v.preview)) : "",
        warnings: v.steps.flatMap((s) => s.warnings.map((w) => ({ key: w.key, fingerprint: w.fingerprint, kind: w.kind }))),
        createdAt: new Date().toISOString(),
      };
      const planPath = str(flags, "plan");
      if (planPath) writeFileSync(planPath, JSON.stringify(plan, null, 1));
      out(
        { month, state: v.kind, closable: v.facts.closable, steps: v.steps.map((s) => ({ key: s.key, state: s.state, blocks: s.blocks, warnings: s.warnings.map((w) => ({ key: w.key, kind: w.kind, count: w.count })) })), confirm: v.confirm, plan: planPath ? { path: planPath, dataRev: plan.dataRev, contentSha256: plan.contentSha256 } : null },
        [`${month}: ${v.kind}`, ...v.steps.map((s) => `  ${s.key.padEnd(12)} ${s.state}${s.blocks.length ? ` [${s.blocks.join(",")}]` : ""}${s.warnings.length ? ` (${s.warnings.map((w) => w.kind).join(",")})` : ""}`), `confirmable: ${v.confirm.ok}`, planPath ? `plan written: ${planPath}` : ""].join("\n"),
      );
      return 0;
    }
    if (b === "review") {
      const steps = need(flags, "steps").split(",") as ReviewStep[];
      if (steps.some((s) => !(REVIEW_STEPS as readonly string[]).includes(s))) throw new CliError("invalid --steps");
      if (!apply) return out({ dryRun: true, review: steps }, `would mark reviewed: ${steps.join(", ")} (add --apply)`), 0;
      for (const step of steps) await closing.markReviewed(db, ctx, { month, step, reviewed: true }, deps.today);
      out({ reviewed: steps }, `reviewed: ${steps.join(", ")}`);
      return 0;
    }
    if (b === "notes") {
      const notes = need(flags, "text");
      if (!apply) return out({ dryRun: true }, "would set the closing notes (add --apply)"), 0;
      await closing.setClosingNotes(db, ctx, { month, notes }, deps.today);
      out({ notes: true }, "notes saved");
      return 0;
    }
    if (b === "ack" || b === "confirm") {
      const plan = readPlan(need(flags, "plan"), { env: deps.env, owner, month });
      if (b === "ack") {
        if (!apply) return out({ dryRun: true, acknowledge: plan.warnings.map((w) => w.key) }, `would acknowledge: ${plan.warnings.map((w) => w.kind).join(", ") || "nothing"} (add --apply)`), 0;
        for (const w of plan.warnings) await closing.acknowledgeWarning(db, ctx, { month, key: w.key, fingerprint: w.fingerprint }, deps.today);
        out({ acknowledged: plan.warnings.map((w) => w.key) }, `acknowledged: ${plan.warnings.length}`);
        return 0;
      }
      // stale-plan protection: the closing must be exactly the one the plan saw
      const v = await closing.closingView(db, ctx, month, deps.today);
      const now = v.preview ? sha(snapshotContent(v.preview)) : "";
      if ((v.row?.dataRev ?? 0) !== plan.dataRev || now !== plan.contentSha256) throw new CliError("stale plan: the month changed since the preview");
      if (!v.confirm.ok) throw new CliError(`not confirmable: blocking ${v.confirm.blocking.join(",") || "-"}, pending ${v.confirm.pending.join(",") || "-"}`);
      if (!apply) return out({ dryRun: true, month, confirmable: true }, `${month} can be confirmed (add --apply)`), 0;
      const r = await closing.confirmClosing(db, ctx, { month, dataRev: plan.dataRev }, deps.today);
      out({ month, changed: r.changed, revision: r.revision, reports: r.reportIds, dependent: r.dependent }, `${month}: ${r.changed ? `closed, revision ${r.revision}` : `unchanged, revision ${r.revision}`}`);
      return 0;
    }
    if (b === "revalidate") {
      if (!apply) return out({ dryRun: true }, `would reopen ${month} for a new version (add --apply)`), 0;
      await closing.beginRevalidation(db, ctx, { month, reason: str(flags, "reason") ?? "" }, deps.today);
      out({ month, status: "in_progress" }, `${month}: reopened`);
      return 0;
    }
    if (b === "start") {
      if (!apply) return out({ dryRun: true }, `would start the closing of ${month} (add --apply)`), 0;
      await closing.startClosing(db, ctx, month, deps.today);
      out({ month, status: "in_progress" }, `${month}: started`);
      return 0;
    }
    throw new CliError("unknown closing command");
  }
  if (a === "reports") {
    if (b === "list") {
      const list = await listReports(db, ctx);
      out({ reports: list.map((r) => ({ id: r.id, month: r.month, revision: r.revision, locale: r.locale, status: r.status, current: r.current, deliveries: r.deliveries.map((d) => ({ kind: d.kind, status: d.status })) })) }, list.map((r) => `${r.id} ${r.month} v${r.revision} ${r.locale} ${r.status}${r.current ? " (current)" : ""}`).join("\n"));
      return 0;
    }
    if (b === "run") {
      if (!deps.renderer || !deps.mailer) throw new CliError("no renderer");
      if (!apply) return out({ dryRun: true }, "would run this owner's due jobs (report PDFs, emails) (add --apply)"), 0;
      const r = await runJobs(db, { renderer: deps.renderer, mailer: deps.mailer, appUrl: appUrl() }, { ownerId: owner });
      out({ done: r.done, retried: r.retried, errors: r.errors }, `done ${r.done}, retried ${r.retried}${r.errors.length ? `, errors ${r.errors.join(",")}` : ""}`);
      return 0;
    }
    if (b === "download") {
      const id = need(flags, "id");
      const file = need(flags, "out");
      const r = await reportPdf(db, ctx, id);
      if (!r) throw new CliError("report not ready");
      writeFileSync(file, r.pdf);
      out({ file, sha256: r.sha256 }, `written ${file}`);
      return 0;
    }
    throw new CliError("unknown reports command");
  }
  if (a === "export") {
    // a file always holds unmasked amounts: explicit flag
    if (flags.unmasked !== true) throw new CliError("exports contain unmasked amounts: add --unmasked");
    const file = need(flags, "out");
    if (b === "json") {
      writeFileSync(file, JSON.stringify(await exportJson(db, ctx), null, 1));
    } else if (b === "csv" || b === "xlsx") {
      const prefs = await getPreferences(db, ctx);
      const rows = await registerRows(db, ctx, parseRegisterFilter({ from: str(flags, "from"), to: str(flags, "to"), perspective: str(flags, "perspective") }), prefs.locale as Locale);
      writeFileSync(file, b === "csv" ? registerCsv(rows) : await registerXlsx(rows));
    } else throw new CliError("unknown export format");
    out({ file }, `written ${file}`);
    return 0;
  }
  throw new CliError("unknown command");
}

function readPlan(path: string, expect: { env: string; owner: string; month: string }): ClosingPlan {
  let p: ClosingPlan;
  try {
    p = JSON.parse(readFileSync(path, "utf8")) as ClosingPlan;
  } catch {
    throw new CliError("unreadable plan");
  }
  if (p.kind !== "expenses-closing-plan/1" || p.env !== expect.env || p.owner !== expect.owner || p.month !== expect.month) throw new CliError("plan does not match --env / --owner / month");
  return p;
}

/** Maps errors to an exit code and a message without data. */
export function cliFailure(e: unknown, write: (s: string) => void): number {
  if (e instanceof CliError) write(`error: ${e.code}`);
  else if (e instanceof ServiceError) write(`refused: ${e.code}${e.detail ? ` (${e.detail})` : ""}`);
  else write(`failed: ${e instanceof Error ? e.name : "unknown"}`);
  return e instanceof CliError ? 2 : 1;
}
