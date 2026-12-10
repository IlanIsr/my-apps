/**
 * The Expenses CLI (spec §39, DECISIONS D-024) — the same services as the
 * UI, nothing privileged:
 *
 * - explicit environment (`--env preprod|e2e|test|real|prod`, checked against
 *   the database endpoint) and owner (`--owner <Clerk user id>`);
 * - read-only by default: a command that changes data only describes what
 *   it would do, unless `--apply` is given;
 * - stale-plan protection: `closing preview --plan F` writes a plan (data
 *   revision and content hash of the closing it saw); `closing confirm
 *   --plan F --apply` refuses when the month changed since;
 * - every service rule applies (validation, locks, audit with origin
 *   `script`, or `claude_cli` with `--claude`, owner isolation, closing
 *   invalidation);
 * - output: JSON with `--json`, else short lines. By default no amount, no
 *   address, no credential. Amounts only when explicitly asked
 *   (`--amounts`, D-025): structured, owner-scoped financial output for a
 *   monthly review or a Claude-assisted analysis — the month from the
 *   canonical engines, the dry-run impact of a confirmation (envelope
 *   allocations, savings, new version or not), review items, the register.
 *   Each such output is recorded in the audit (what was asked, never the
 *   figures). Amounts are integer agorot (`moneyUnit`), as stored;
 * - operational messages and errors go to stderr, as codes only: never an
 *   amount, an address, a credential or a connection string.
 *
 * The CLI calls no AI itself: commands run as typed (an external Claude
 * session may run them, `--claude` then marks its changes in the history).
 */
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

import type { Locale } from "@/domain/format";
import { snapshotContent } from "@/domain/closing-snapshot";
import { REVIEW_STEPS, type ReviewStep } from "@/domain/closing";
import { potentialSavings } from "@/domain/savings";
import * as closing from "@/server/closing";
import type { Ctx, FinDb } from "@/server/core";
import { ServiceError, audit } from "@/server/core";
import { type MailProvider, appUrl } from "@/server/email";
import { exportJson, parseRegisterFilter, registerCsv, registerRows, registerXlsx } from "@/server/exports";
import { runJobs } from "@/server/jobs";
import type { PdfRenderer } from "@/server/pdf";
import { getPreferences } from "@/server/preferences";
import { reviewState } from "@/server/quality";
import { listReports, reportPdf } from "@/server/reports";
import { maintenanceMode } from "@/lib/v1/maintenance";

export interface CliDeps {
  db: FinDb;
  env: string;
  today: string;
  write: (line: string) => void;
  /** Operational messages (stderr in the entry point): codes only, never data. */
  log?: (line: string) => void;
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
      if (next !== undefined && !next.startsWith("--") && !["apply", "json", "confirm-prod", "unmasked", "claude", "amounts", "maintenance-override"].includes(key)) {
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
  // P13-2: during maintenance the CLI writes nothing, except for the cutover itself (explicit override)
  if (apply && maintenanceMode() !== "off" && flags["maintenance-override"] !== true) throw new CliError("refused: maintenance is on (--maintenance-override only for the cutover)");
  const owner = need(flags, "owner");
  if (!/^[A-Za-z0-9_]{3,100}$/.test(owner)) throw new CliError("invalid --owner");
  // `--claude`: the run is a Claude-assisted correction (spec FW-17) — recorded as such in the history
  const ctx: Ctx = { ownerId: owner, origin: flags.claude === true ? "claude_cli" : "script", sessionId: `cli:${deps.env}` };
  const out = (obj: Record<string, unknown>, line: string) => deps.write(json ? JSON.stringify(obj) : line);
  const db = deps.db;
  const [a, b] = cmd;
  // explicitly requested financial output: structured only, audited (what was asked, never the figures)
  const amounts = flags.amounts === true;
  if (amounts && !json) throw new CliError("--amounts needs --json (structured output)");
  const financial = async (command: string, scope: Record<string, unknown>, months: string[] = []) => {
    await audit(db, ctx, { entity: "cli", entityId: command, action: "financial-output", after: { env: deps.env, ...scope }, months });
  };
  const money = { currency: "ILS", moneyUnit: "agorot" } as const;

  if (a === "status") {
    const list = await closing.listClosings(db, ctx, deps.today);
    // --amounts: the validated headline figures of each closed version (from its frozen snapshot)
    const figures = amounts ? await validatedFigures(db, owner) : new Map<string, unknown>();
    if (amounts) await financial("status", {});
    out(
      { ...(amounts ? money : {}), months: list.map((m) => ({ month: m.month, state: m.kind, closedAs: m.closedAs, revision: m.revision, coverage: m.coverage, report: m.report?.status ?? null, ...(amounts ? { validated: figures.get(`${m.month}#${m.revision}`) ?? null } : {}) })) },
      list.map((m) => `${m.month}  ${m.kind}${m.closedAs ? ` (${m.closedAs})` : ""}${m.revision ? ` v${m.revision}` : ""}${m.report ? ` report:${m.report.status}` : ""}`).join("\n"),
    );
    return 0;
  }
  if (a === "month") {
    // the month for an analysis: the validated version (frozen) and the live computation (never presented as validated)
    if (!amounts) throw new CliError("month shows amounts: add --amounts --json");
    const month = b ?? need(flags, "month");
    const v = await closing.closingView(db, ctx, month, deps.today, { projection: true });
    const live = v.preview ? { snapshot: v.preview, partial: false } : v.facts.status === "closed" ? null : await closing.liveSnapshot(db, ctx, month, deps.today);
    await financial("month", { month }, [month]);
    out(
      {
        ...money,
        month,
        state: v.kind,
        validated: v.current ? { revision: v.current.revision, quality: v.current.quality, confirmedAt: v.current.confirmedAt, snapshot: v.current.snapshot } : null,
        live: live ? { validated: false, partial: live.partial, asOf: deps.today, snapshot: live.snapshot } : null,
        changesSinceValidation: v.diff,
      },
      "",
    );
    return 0;
  }
  if (a === "register") {
    // the operations of a period, one row per category line, for an analysis
    if (!amounts) throw new CliError("register shows amounts: add --amounts --json");
    const f = parseRegisterFilter({ from: str(flags, "from"), to: str(flags, "to"), perspective: str(flags, "perspective") });
    const prefs = await getPreferences(db, ctx);
    const rows = await registerRows(db, ctx, f, prefs.locale as Locale);
    await financial("register", { from: f.from, to: f.to, perspective: f.perspective, rows: rows.length });
    out({ ...money, from: f.from, to: f.to, perspective: f.perspective, rows }, "");
    return 0;
  }
  if (a === "quality") {
    const r = await reviewState(db, ctx, deps.today);
    if (amounts) await financial("quality", {});
    out(
      {
        ...(amounts ? money : {}),
        count: r.count,
        open: r.open.map((i) => ({ key: i.key, kind: i.kind, severity: i.severity, months: i.months, count: i.count, ...(amounts ? { amount: i.amount, subject: i.subject, date: i.date } : {}) })),
        acknowledged: r.acknowledged.length,
      },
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
      if (amounts) await financial("closing-preview", { month }, [month]);
      out(
        {
          month,
          state: v.kind,
          closable: v.facts.closable,
          steps: v.steps.map((s) => ({ key: s.key, state: s.state, blocks: s.blocks, warnings: s.warnings.map((w) => ({ key: w.key, kind: w.kind, count: w.count, ...(amounts ? { names: w.names, amount: w.amount, percent: w.percent } : {}) })) })),
          confirm: v.confirm,
          plan: planPath ? { path: planPath, dataRev: plan.dataRev, contentSha256: plan.contentSha256 } : null,
          ...(amounts ? { ...money, impact: confirmationImpact(v) } : {}),
        },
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
      if (!apply) {
        if (amounts) await financial("closing-confirm-dry-run", { month }, [month]);
        out({ dryRun: true, month, confirmable: true, ...(amounts ? { ...money, impact: confirmationImpact(v) } : {}) }, `${month} can be confirmed (add --apply)`);
        return 0;
      }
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

type View = Awaited<ReturnType<typeof closing.closingView>>;

/**
 * What confirming would do, in figures (dry run): a new version or the one
 * in force confirmed again, the envelope allocations it would record (virtual:
 * no transaction, no transfer), the change of allocated savings, the
 * deficits still needing a resolution, the frozen figures and what differs
 * from the version in force.
 */
function confirmationImpact(v: View) {
  const env = v.detail.envelopes;
  const newVersion = !v.current || !v.preview || sha(snapshotContent(v.current.snapshot)) !== sha(snapshotContent(v.preview));
  return {
    newVersion,
    revision: newVersion ? (v.row?.revision ?? 0) + 1 : (v.row?.revision ?? 0),
    report: newVersion ? "queued after confirmation" : "none (same content)",
    envelopes: env.preview.rows.map((r) => ({ ...r, name: env.envelopes.find((e) => e.id === r.envelopeId)?.name ?? null })),
    savingsDelta: env.preview.savingsDelta,
    needsResolution: env.preview.needsResolution,
    figures: v.preview?.figures ?? null,
    snapshot: v.preview,
    changesFromCurrent: v.diff,
  };
}

/** The headline figures of every validated version, by `month#revision` (frozen snapshots only). */
async function validatedFigures(db: FinDb, owner: string) {
  const { closingVersions } = await import("@/db/fin");
  const { eq } = await import("drizzle-orm");
  const rows = await db.select({ month: closingVersions.month, revision: closingVersions.revision, quality: closingVersions.quality, snapshot: closingVersions.snapshot }).from(closingVersions).where(eq(closingVersions.ownerId, owner));
  return new Map(
    rows.map((r) => {
      const f = (r.snapshot as { figures: Record<string, number | null> }).figures;
      // (canonical: the amount always; the rate only with income — D-027)
      const ps = potentialSavings(f.income ?? 0, f.net ?? 0);
      return [`${r.month}#${r.revision}`, { quality: r.quality, income: f.income, net: f.net, netFlow: f.netFlow, potentialSavings: f.potentialSavings, savingsRate: ps.rate, budgetBalance: f.budgetBalance }] as const;
    }),
  );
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
