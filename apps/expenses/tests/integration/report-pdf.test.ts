/**
 * Phase 10 — the real PDF (headless Chromium through puppeteer-core, the
 * same renderer as production; locally Playwright's Chromium): A4 pages,
 * running header / footer with « Page X sur N », Hebrew and mixed text
 * extractable, negative amounts kept, bundled fonts, and not a single
 * request leaving the page. Synthetic snapshot.
 */
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

import { chromium } from "@playwright/test";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { describe, expect, it } from "vitest";

import { formatMoney, type Locale } from "@/domain/format";
import { renderReport } from "@/domain/report/html";
import { v1Dictionary } from "@/i18n/v1";
import { enReport } from "@/i18n/v1/en-report";
import { frReport } from "@/i18n/v1/fr-report";
import { heReport } from "@/i18n/v1/he-report";
import { PdfError, chromiumDiagnostic, chromiumRenderer, pdfFailureDetail } from "@/server/pdf";
import { sampleReportHtml } from "@/server/reports";
import { reportFontCss } from "@/server/report-fonts";

import { sampleSnapshot } from "../support/snapshot";

const T = { fr: frReport, en: enReport, he: heReport };
// the same renderer as production, with Playwright's Chromium (on Vercel: @sparticuz/chromium)
process.env.EXPENSES_CHROME_PATH ??= chromium.executablePath();
const meta = { revision: 2, quality: "limited" as const, confirmedAt: "2026-11-03T08:05:00.000Z", generatedAt: "2026-11-03T08:06:00.000Z", reason: "achat oublié" };

async function html(locale: Locale, extra = "") {
  const doc = renderReport({ snapshot: sampleSnapshot(), meta, locale, t: T[locale], categoryNames: v1Dictionary(locale).categories.names as Record<string, string>, fontCss: await reportFontCss() });
  return doc.replace("</main>", `${extra}</main>`);
}

async function pdfText(pdf: Uint8Array) {
  const doc = await getDocument({ data: pdf, useSystemFonts: false }).promise;
  const pages: string[] = [];
  const sizes: [number, number][] = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const p = await doc.getPage(i);
    const vp = p.getViewport({ scale: 1 });
    sizes.push([Math.round(vp.width), Math.round(vp.height)]);
    const c = await p.getTextContent();
    pages.push(c.items.map((x) => ("str" in x ? x.str : "")).join(" "));
  }
  return { pages, sizes, count: doc.numPages };
}

describe("report PDF", { timeout: 120_000 }, () => {
  it("prints A4 pages with running header and page numbers, in French, English and Hebrew", async () => {
    for (const l of ["fr", "en", "he"] as const) {
      const { pdf, pages } = await chromiumRenderer.render(await html(l));
      // design review: REPORT_PDF_OUT=<folder> keeps the PDFs (synthetic data only)
      if (process.env.REPORT_PDF_OUT) (await import("node:fs")).writeFileSync(`${process.env.REPORT_PDF_OUT}/report-${l}.pdf`, pdf);
      const t = await pdfText(pdf);
      expect(t.count).toBe(pages);
      expect(t.count).toBeGreaterThanOrEqual(6);
      expect(t.sizes.every(([w, h]) => w === 595 && h === 842)).toBe(true);
      const all = t.pages.join("\n");
      if (l === "fr") {
        expect(all).toContain("Rapport financier mensuel");
        expect(t.pages[0]).toMatch(/Page\s*1\s*sur\s*\d+/);
        expect(all).toContain("Version 2");
        expect(all).toContain("Non déclaré");
        expect(all.replace(/\s/g, "")).toContain(formatMoney(-21_400, "fr", { sign: "always" }).replace(/\s/g, ""));
      }
      if (l === "en") expect(all).toContain("Monthly financial report");
      if (l === "he") {
        expect(all).toMatch(/דוח כספי חודשי|ידוח|חודשי/);
        expect(all).toContain("4821");
      }
      expect(all).toContain("Shufersal");
    }
  });

  it("blocks every request that is not inline data", async () => {
    let hits = 0;
    const server = createServer((_, res) => {
      hits++;
      res.end("x");
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as AddressInfo).port;
    try {
      const extra = `<img src="http://127.0.0.1:${port}/a.png"><link rel="stylesheet" href="http://127.0.0.1:${port}/b.css"><iframe src="http://127.0.0.1:${port}/c"></iframe>`;
      const { pdf } = await chromiumRenderer.render(await html("fr", extra));
      expect(pdf.byteLength).toBeGreaterThan(10_000);
      expect(hits).toBe(0);
    } finally {
      server.close();
    }
  });

  it("the diagnostic print (preview route): the bundled fonts are embedded, nothing was fetched, measured times", async () => {
    for (const l of ["fr", "en", "he"] as const) {
      const r = await chromiumDiagnostic(await sampleReportHtml(l));
      // only the bundled fonts: no glyph fell back to a font of the printing machine (Vercel has none)
      expect(r.diagnostics.fonts.filter((f) => !f.startsWith("IBMPlexSans"))).toEqual([]);
      expect(r.pages).toBeGreaterThanOrEqual(6);
      expect(r.diagnostics.blocked).toBe(0);
      expect(r.diagnostics.browser).toMatch(/Chrom/);
      // the document's own family: IBM Plex Sans for FR / EN, IBM Plex Sans Hebrew for HE
      expect(r.diagnostics.fonts.some((f) => f.startsWith(l === "he" ? "IBMPlexSansHebrew-" : "IBMPlexSans-"))).toBe(true);
      if (l === "he") expect(r.diagnostics.fonts.some((f) => f.startsWith("IBMPlexSansHebrew"))).toBe(true);
      expect(r.diagnostics.renderMs).toBeGreaterThan(0);
    }
  });

  it("a failure keeps its stage and technical cause (never the HTML), and is logged", async () => {
    const saved = process.env.EXPENSES_CHROME_PATH;
    const logged: string[] = [];
    const original = console.error;
    console.error = (...a: unknown[]) => void logged.push(a.map(String).join(" "));
    process.env.EXPENSES_CHROME_PATH = "/nonexistent/chromium-for-test";
    try {
      const e = await chromiumDiagnostic("<p>SECRET-FIGURE 12345</p>").catch((x: unknown) => x);
      expect(e).toBeInstanceOf(PdfError);
      const err = e as PdfError;
      expect(err.code).toBe("render-failed");
      expect(err.stage).toBe("launch");
      expect(err.detail).toMatch(/^\w*Error: /);
      expect(err.detail).not.toContain("SECRET-FIGURE");
      expect(logged.join("\n")).toContain("pdf render-failed at launch");
      expect(logged.join("\n")).not.toContain("SECRET-FIGURE");
    } finally {
      process.env.EXPENSES_CHROME_PATH = saved;
      console.error = original;
    }
  });

  it("failure details are one line and capped", () => {
    const d = pdfFailureDetail(new TypeError("line one\n  line two " + "x".repeat(2000)));
    expect(d.startsWith("TypeError: line one line two")).toBe(true);
    expect(d.length).toBeLessThanOrEqual(600);
    expect(d).not.toContain("\n");
  });
});
