import { createHash } from "node:crypto";

import type { Locale } from "@/domain/format";
import { PRIVATE, errorResponse, withOwner } from "@/lib/v1/api";
import { appUrl } from "@/server/email";
import { PdfError, chromiumDiagnostic } from "@/server/pdf";
import { diagnosticEnabled, sampleReportHtml } from "@/server/reports";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

const LOCALES: readonly Locale[] = ["fr", "en", "he"];

/**
 * PDF diagnostic of the deployed runtime (Phase 10 acceptance, D-025): prints
 * the synthetic report (fictional figures, no owner data, nothing written)
 * with the real Chromium, fonts and template, and reports the Chromium
 * version, launch / print times, pages, size, embedded fonts and blocked
 * requests, plus the region and the base URL of email links. Signed-in owner
 * only; enabled on Preview and locally, 404 on any other Vercel environment
 * (production included). No owner data, no secret: only the fixed fields
 * below. Deleted before the production cutover (PROGRESS, Phase 13).
 *
 * `?locale=fr|en|he` (default: all three); `&format=pdf` returns that PDF.
 */
export async function GET(req: Request) {
  if (!diagnosticEnabled()) return errorResponse("not-found", 404);
  return withOwner(async () => {
    const url = new URL(req.url);
    const asked = url.searchParams.get("locale");
    const locales = asked ? LOCALES.filter((l) => l === asked) : LOCALES;
    if (!locales.length) return errorResponse("invalid", 400);
    try {
      if (url.searchParams.get("format") === "pdf") {
        const r = await chromiumDiagnostic(await sampleReportHtml(locales[0]!));
        return new Response(Buffer.from(r.pdf), { headers: { ...PRIVATE, "Content-Type": "application/pdf", "Content-Disposition": `inline; filename="diagnostic-${locales[0]}.pdf"` } });
      }
      const started = Date.now();
      const runs = [];
      for (const locale of locales) {
        const r = await chromiumDiagnostic(await sampleReportHtml(locale));
        runs.push({ locale, pages: r.pages, bytes: r.pdf.byteLength, sha256: createHash("sha256").update(r.pdf).digest("hex"), ...r.diagnostics });
      }
      return Response.json(
        {
          runtime: { node: process.version, region: process.env.VERCEL_REGION ?? null, env: process.env.VERCEL_ENV ?? "local", vercel: !!process.env.VERCEL, rssMb: Math.round(process.memoryUsage().rss / 1048576), emailLinks: appUrl() },
          totalMs: Date.now() - started,
          runs,
        },
        { headers: PRIVATE },
      );
    } catch (e) {
      // preview-only, owner-only: the technical cause (stage + Chromium / puppeteer message, never the HTML)
      if (e instanceof PdfError) return Response.json({ error: `pdf-${e.code}`, stage: e.stage, detail: e.detail }, { status: 500, headers: PRIVATE });
      return errorResponse("unknown", 500);
    }
  });
}
