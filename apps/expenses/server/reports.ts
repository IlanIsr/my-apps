/**
 * Monthly reports (spec §35–§36): one report per closing revision and
 * language, rendered from the revision's frozen snapshot only, printed to
 * PDF once and archived (immutable once ready). Downloads are owner-scoped.
 * Generation is recoverable: a failed report is retried by the job queue
 * and never undoes the closing.
 */
import "server-only";

import { createHash } from "node:crypto";

import { and, asc, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";

import { closingVersions, emailDeliveries, jobs, monthClosings, reportVersions } from "@/db/fin";
import type { ClosingSnapshot } from "@/domain/closing-snapshot";
import type { Locale } from "@/domain/format";
import { type ReportTexts, renderReport } from "@/domain/report/html";
import { sampleSnapshot } from "@/domain/report/sample";
import { v1Dictionary } from "@/i18n/v1";
import { enReport } from "@/i18n/v1/en-report";
import { frReport } from "@/i18n/v1/fr-report";
import { heReport } from "@/i18n/v1/he-report";

import { type Ctx, type Executor, type FinDb, ServiceError, audit, inTransaction } from "./core";
import { deliveriesOf, requestDelivery } from "./email";
import type { PdfRenderer } from "./pdf";
import { getPreferences } from "./preferences";
import { reportFontCss } from "./report-fonts";
import { parseInput as parse } from "./validate";

const TEXTS: Record<Locale, ReportTexts> = { fr: frReport, en: enReport, he: heReport };

const sha256 = (b: string | Uint8Array) => createHash("sha256").update(b).digest("hex");

async function reportWithVersion(db: Executor, ctx: Ctx, id: string) {
  const [r] = await db.select().from(reportVersions).where(and(eq(reportVersions.ownerId, ctx.ownerId), eq(reportVersions.id, id)));
  if (!r) throw new ServiceError("not-found", "report");
  const [v] = await db.select().from(closingVersions).where(and(eq(closingVersions.ownerId, ctx.ownerId), eq(closingVersions.id, r.closingVersionId)));
  return { r, v: v! };
}

/** The PDF diagnostic route runs on Preview and locally only (404 on any other Vercel environment, production included). */
export function diagnosticEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.VERCEL_ENV === "preview" || (!env.VERCEL && !env.VERCEL_ENV);
}

/** The synthetic report (fictional figures, no owner data) as the PDF diagnostic prints it — same template, fonts and texts as a real report. */
export async function sampleReportHtml(locale: Locale): Promise<string> {
  return renderReport({
    snapshot: sampleSnapshot(),
    meta: { revision: 1, quality: "limited", confirmedAt: "2026-11-03T08:05:00.000Z", generatedAt: "2026-11-03T08:06:00.000Z", reason: null },
    locale,
    t: TEXTS[locale],
    categoryNames: v1Dictionary(locale).categories.names as Record<string, string>,
    fontCss: await reportFontCss(),
  });
}

/** The report's HTML: from the frozen snapshot, the version's metadata and the language — deterministic for a given generation time. */
export async function reportHtml(db: Executor, ctx: Ctx, id: string, opts: { fonts: boolean; generatedAt?: Date } = { fonts: false }) {
  const { r, v } = await reportWithVersion(db, ctx, id);
  const generatedAt = opts.generatedAt ?? r.generatedAt ?? v.confirmedAt;
  return renderReport({
    snapshot: v.snapshot as ClosingSnapshot,
    meta: { revision: v.revision, quality: v.quality, confirmedAt: v.confirmedAt.toISOString(), generatedAt: generatedAt.toISOString(), reason: v.reason },
    locale: r.locale,
    t: TEXTS[r.locale],
    categoryNames: v1Dictionary(r.locale).categories.names as Record<string, string>,
    fontCss: opts.fonts ? await reportFontCss() : "",
  });
}

/**
 * Prints a queued report to PDF and archives it (idempotent: a ready
 * report is never printed again). Then, for the revision's own report,
 * the automatic email when the user turned it on (at most once per
 * version).
 */
export async function generateReport(db: FinDb, ctx: Ctx, id: string, renderer: PdfRenderer): Promise<"ready" | "already"> {
  const { r } = await reportWithVersion(db, ctx, id);
  if (r.status === "ready") return "already";
  const generatedAt = new Date();
  const html = await reportHtml(db, ctx, id, { fonts: true, generatedAt });
  const { pdf, pages } = await renderer.render(html);
  return inTransaction(db, async (tx) => {
    const [done] = await tx
      .update(reportVersions)
      .set({ status: "ready", pdf, pdfSha256: sha256(pdf), pdfBytes: pdf.byteLength, pages, htmlSha256: sha256(html), generatedAt, errorCode: null, attempts: r.attempts + 1 })
      .where(and(eq(reportVersions.ownerId, ctx.ownerId), eq(reportVersions.id, id), sql`${reportVersions.status} <> 'ready'`))
      .returning({ id: reportVersions.id });
    if (!done) return "already" as const;
    await audit(tx, ctx, { entity: "report", entityId: id, action: "generate", after: { month: r.month, revision: r.revision, locale: r.locale, pages, bytes: pdf.byteLength }, months: [r.month] });
    // automatic email of the revision's report (the one queued by the closing)
    const prefs = await getPreferences(tx, ctx);
    const [first] = await tx.select({ id: reportVersions.id }).from(reportVersions).where(and(eq(reportVersions.ownerId, ctx.ownerId), eq(reportVersions.closingVersionId, r.closingVersionId))).orderBy(asc(reportVersions.createdAt)).limit(1);
    if (prefs.reports.autoSend && first?.id === id) await requestDelivery(tx, ctx, id, r.revision > 1 ? "revised" : "auto");
    return "ready" as const;
  });
}

/** A job gave up on a report: marked failed (the closing stays valid; it can be generated again). */
export async function failReport(db: FinDb, ctx: Ctx, id: string, code: string, final: boolean) {
  await db
    .update(reportVersions)
    .set({ status: final ? "failed" : "queued", errorCode: code, attempts: sql`${reportVersions.attempts} + 1` })
    .where(and(eq(reportVersions.ownerId, ctx.ownerId), eq(reportVersions.id, id), sql`${reportVersions.status} <> 'ready'`));
}

export const localeInput = z.object({ closingVersionId: z.uuid(), locale: z.enum(["fr", "en", "he"]) }).strict();

/** The same frozen revision in another language (queued; idempotent). */
export async function requestReportLocale(db: FinDb, ctx: Ctx, raw: z.input<typeof localeInput>) {
  const input = parse(localeInput, raw);
  return inTransaction(db, async (tx) => {
    const [v] = await tx.select().from(closingVersions).where(and(eq(closingVersions.ownerId, ctx.ownerId), eq(closingVersions.id, input.closingVersionId)));
    if (!v) throw new ServiceError("not-found", "version");
    const [row] = await tx
      .insert(reportVersions)
      .values({ ownerId: ctx.ownerId, closingVersionId: v.id, month: v.month, revision: v.revision, locale: input.locale })
      .onConflictDoNothing()
      .returning({ id: reportVersions.id });
    const id = row?.id ?? (await tx.select({ id: reportVersions.id }).from(reportVersions).where(and(eq(reportVersions.ownerId, ctx.ownerId), eq(reportVersions.closingVersionId, v.id), eq(reportVersions.locale, input.locale))))[0]!.id;
    if (row) await tx.insert(jobs).values({ ownerId: ctx.ownerId, kind: "report", key: `report:${id}`, refId: id }).onConflictDoNothing();
    return { id, created: !!row };
  });
}

/** Generate again a failed report (a ready one never changes). */
export async function retryReport(db: FinDb, ctx: Ctx, id: string) {
  return inTransaction(db, async (tx) => {
    const [r] = await tx.select().from(reportVersions).where(and(eq(reportVersions.ownerId, ctx.ownerId), eq(reportVersions.id, id))).for("update");
    if (!r) throw new ServiceError("not-found", "report");
    if (r.status === "ready") return;
    await tx.update(reportVersions).set({ status: "queued", errorCode: null }).where(eq(reportVersions.id, id));
    await tx
      .insert(jobs)
      .values({ ownerId: ctx.ownerId, kind: "report", key: `report:${id}`, refId: id })
      .onConflictDoUpdate({ target: [jobs.ownerId, jobs.key], set: { status: "queued", attempts: 0, runAfter: new Date(), lockedUntil: null, errorCode: null } });
  });
}

/** The archive: every report, newest month first, with what is in force and its deliveries. */
export async function listReports(db: Executor, ctx: Ctx) {
  const [reports, closings, versions] = await Promise.all([
    db
      .select({ id: reportVersions.id, month: reportVersions.month, revision: reportVersions.revision, locale: reportVersions.locale, status: reportVersions.status, generatedAt: reportVersions.generatedAt, pages: reportVersions.pages, bytes: reportVersions.pdfBytes, errorCode: reportVersions.errorCode, closingVersionId: reportVersions.closingVersionId })
      .from(reportVersions)
      .where(eq(reportVersions.ownerId, ctx.ownerId))
      .orderBy(desc(reportVersions.month), desc(reportVersions.revision), asc(reportVersions.locale)),
    db.select({ month: monthClosings.month, revision: monthClosings.revision, status: monthClosings.status }).from(monthClosings).where(eq(monthClosings.ownerId, ctx.ownerId)),
    db.select({ id: closingVersions.id, quality: closingVersions.quality, confirmedAt: closingVersions.confirmedAt, reason: closingVersions.reason }).from(closingVersions).where(eq(closingVersions.ownerId, ctx.ownerId)),
  ]);
  const deliveries = await deliveriesOf(db, ctx, reports.map((r) => r.id));
  return reports.map((r) => {
    const c = closings.find((x) => x.month === r.month);
    const v = versions.find((x) => x.id === r.closingVersionId)!;
    return {
      ...r,
      generatedAt: r.generatedAt?.toISOString() ?? null,
      quality: v.quality,
      confirmedAt: v.confirmedAt.toISOString(),
      reason: v.reason,
      current: !!c && c.revision === r.revision,
      monthStatus: c?.status ?? null,
      deliveries: deliveries.filter((d) => d.reportId === r.id),
    };
  });
}

export async function reportDetail(db: Executor, ctx: Ctx, id: string) {
  const all = await listReports(db, ctx);
  const report = all.find((r) => r.id === id);
  if (!report) throw new ServiceError("not-found", "report");
  return { report, siblings: all.filter((r) => r.month === report.month && r.id !== id) };
}

/** The archived PDF (owner-scoped; null until generated). */
export async function reportPdf(db: Executor, ctx: Ctx, id: string) {
  const [r] = await db
    .select({ pdf: reportVersions.pdf, status: reportVersions.status, month: reportVersions.month, revision: reportVersions.revision, locale: reportVersions.locale, sha: reportVersions.pdfSha256 })
    .from(reportVersions)
    .where(and(eq(reportVersions.ownerId, ctx.ownerId), eq(reportVersions.id, id)));
  if (!r) throw new ServiceError("not-found", "report");
  if (r.status !== "ready" || !r.pdf) return null;
  return { pdf: r.pdf, fileName: `expenses-${r.month}-v${r.revision}-${r.locale}.pdf`, sha256: r.sha! };
}

/** Validity of the secure link in a report email (IMPLEMENTATION_REFERENCE §3.4). */
export const LINK_DAYS = 7;

/** Where a report email's link leads: its report while the link is valid (7 days after sending), else nowhere (expired). */
export async function reportLinkTarget(db: Executor, ctx: Ctx, deliveryId: string, now: Date = new Date()): Promise<{ reportId: string; expired: boolean }> {
  const [d] = await db.select({ reportId: emailDeliveries.reportVersionId, sentAt: emailDeliveries.sentAt, createdAt: emailDeliveries.createdAt }).from(emailDeliveries).where(and(eq(emailDeliveries.ownerId, ctx.ownerId), eq(emailDeliveries.id, deliveryId)));
  if (!d) throw new ServiceError("not-found", "delivery");
  return { reportId: d.reportId, expired: now.getTime() - (d.sentAt ?? d.createdAt).getTime() > LINK_DAYS * 86_400_000 };
}
