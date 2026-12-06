import { createHash } from "node:crypto";

import type { Locale } from "@/domain/format";
import { PRIVATE, errorResponse, withOwner } from "@/lib/v1/api";
import { PdfError, chromiumDiagnostic } from "@/server/pdf";
import { sampleReportHtml } from "@/server/reports";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

const LOCALES: readonly Locale[] = ["fr", "en", "he"];

/**
 * PDF diagnostic of the deployed runtime (Phase 10 acceptance, D-025): prints
 * the synthetic report (fictional figures, no owner data, nothing written)
 * with the real Chromium, fonts and template, and reports the Chromium
 * version, launch / print times, pages, size, embedded fonts and blocked
 * requests. Signed-in owner only; never in production (404).
 *
 * `?locale=fr|en|he` (default: all three); `&format=pdf` returns that PDF.
 */
export async function GET(req: Request) {
  if (process.env.VERCEL_ENV === "production") return errorResponse("not-found", 404);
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
          runtime: { node: process.version, region: process.env.VERCEL_REGION ?? null, env: process.env.VERCEL_ENV ?? "local", vercel: !!process.env.VERCEL, rssMb: Math.round(process.memoryUsage().rss / 1048576) },
          totalMs: Date.now() - started,
          runs,
        },
        { headers: PRIVATE },
      );
    } catch (e) {
      return errorResponse(e instanceof PdfError ? `pdf-${e.code}` : "unknown", 500);
    }
  });
}
