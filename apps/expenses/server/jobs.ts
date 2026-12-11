/**
 * The durable job queue (`fin.jobs`): report generation, email delivery and
 * the closing check (D-025), queued in the transaction that needs them
 * (outbox; the closing check by the database itself), run by
 * `/api/jobs/run` (asked by the browser after a closing), the daily cron
 * sweep and the CLI. A job is claimed with SKIP LOCKED and a lease; a
 * crashed run is claimed again once its lease expires; failures back off
 * exponentially until `max_attempts`, then the job is dead and its report
 * or delivery is marked failed (the closing stays valid).
 */
import "server-only";

import { and, eq, sql } from "drizzle-orm";

import { type JobKind, jobs } from "@/db/fin";

import { financialToday } from "@/domain/dates";

import { checkDependentClosings } from "./closing";
import type { Ctx, FinDb } from "./core";
import { type DeliverDeps, giveUpDelivery, sendDelivery } from "./email";
import { PdfError, type PdfRenderer } from "./pdf";
import { failReport, generateReport } from "./reports";
import { maintenanceMode } from "@/lib/v1/maintenance";

export interface JobDeps extends DeliverDeps {
  renderer: PdfRenderer;
}

interface ClaimedJob {
  id: number;
  owner_id: string;
  kind: JobKind;
  ref_id: string | null;
  attempts: number;
  max_attempts: number;
}

const LEASE = "5 minutes";

async function claim(db: FinDb, ownerId: string | null, kinds: readonly JobKind[]): Promise<ClaimedJob | null> {
  const res = await db.execute(sql`
    UPDATE fin.jobs SET status = 'running', attempts = attempts + 1, locked_until = now() + ${LEASE}::interval
     WHERE id = (
       SELECT id FROM fin.jobs
        WHERE ((status IN ('queued','failed') AND run_after <= now()) OR (status = 'running' AND locked_until < now()))
          AND attempts < max_attempts
          AND kind IN (${sql.join(kinds.map((k) => sql`${k}`), sql`, `)})
          ${ownerId ? sql`AND owner_id = ${ownerId}` : sql``}
        ORDER BY id
        FOR UPDATE SKIP LOCKED
        LIMIT 1)
    RETURNING id, owner_id, kind, ref_id, attempts, max_attempts`);
  const rows = (Array.isArray(res) ? res : (res as { rows: unknown[] }).rows) as ClaimedJob[];
  return rows[0] ?? null;
}

// (only a job still running: one queued again meanwhile — the closing check — stays queued)
async function finish(db: FinDb, job: ClaimedJob, outcome: "done" | { retry: string }) {
  if (outcome === "done") {
    await db.update(jobs).set({ status: "done", lockedUntil: null, errorCode: null }).where(and(eq(jobs.id, job.id), eq(jobs.status, "running")));
    return;
  }
  const dead = job.attempts >= job.max_attempts;
  const backoffMin = Math.min(60, 2 ** job.attempts);
  await db
    .update(jobs)
    .set({ status: dead ? "dead" : "failed", lockedUntil: null, errorCode: outcome.retry, runAfter: sql`now() + ${`${backoffMin} minutes`}::interval` })
    .where(and(eq(jobs.id, job.id), eq(jobs.status, "running")));
  const ctx: Ctx = { ownerId: job.owner_id, origin: "closing" };
  if (job.kind === "report") await failReport(db, ctx, job.ref_id!, outcome.retry, dead);
  else if (job.kind === "email" && dead) await giveUpDelivery(db, ctx, job.ref_id!, outcome.retry);
}

export interface RunSummary {
  done: number;
  retried: number;
  /** Error codes only (never content). */
  errors: string[];
  /** P13-2: set when maintenance stopped the run before it reached the database. */
  maintenance?: true;
}

/**
 * Runs due jobs until none is left, `limit` is reached or `deadline`
 * passes. Scoped to one owner when given (the browser's request); all
 * owners for the cron sweep and the CLI.
 */
export async function runJobs(db: FinDb, deps: JobDeps, opts: { ownerId?: string | null; limit?: number; kinds?: JobKind[]; deadlineMs?: number } = {}): Promise<RunSummary> {
  // P13-2: during maintenance no job runs — no report generated, no email sent (the routes are refused by the proxy too)
  if (maintenanceMode() !== "off") return { done: 0, retried: 0, errors: [], maintenance: true };
  const out: RunSummary = { done: 0, retried: 0, errors: [] };
  const deadline = Date.now() + (opts.deadlineMs ?? 240_000);
  for (let i = 0; i < (opts.limit ?? 20) && Date.now() < deadline; i++) {
    const job = await claim(db, opts.ownerId ?? null, opts.kinds ?? ["report", "email", "closing_check"]);
    if (!job) break;
    const ctx: Ctx = { ownerId: job.owner_id, origin: "closing" };
    try {
      if (job.kind === "report") {
        await generateReport(db, ctx, job.ref_id!, deps.renderer);
        await finish(db, job, "done");
        out.done++;
      } else if (job.kind === "closing_check") {
        await checkDependentClosings(db, ctx, financialToday());
        await finish(db, job, "done");
        out.done++;
      } else {
        const r = await sendDelivery(db, ctx, job.ref_id!, deps);
        await finish(db, job, r === "done" ? "done" : { retry: "mail-retry" });
        if (r === "done") out.done++;
        else out.retried++;
      }
    } catch (e) {
      const code = e instanceof PdfError ? `pdf-${e.code}` : "error";
      out.errors.push(code);
      out.retried++;
      await finish(db, job, { retry: code });
    }
  }
  return out;
}

/** Due work of an owner (the screen polls it after a closing). */
export async function pendingJobs(db: FinDb, ownerId: string): Promise<number> {
  const [r] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(jobs)
    .where(and(eq(jobs.ownerId, ownerId), sql`${jobs.status} IN ('queued','running','failed')`));
  return r?.n ?? 0;
}
