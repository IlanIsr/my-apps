/**
 * HTML → PDF with headless Chromium (D-024, plan « PDF engine »):
 * puppeteer-core + @sparticuz/chromium on Vercel (Node runtime), a local
 * Chromium elsewhere (`EXPENSES_CHROME_PATH`). The page
 * may load nothing but `data:` URLs — every other request is aborted — and
 * the browser is closed whatever happens. Fonts are inlined in the HTML and
 * awaited before printing; the page size and margins come from the
 * document's `@page` rules.
 */
import "server-only";

import type { Browser } from "puppeteer-core";

export interface PdfResult {
  pdf: Uint8Array;
  pages: number;
}

export interface PdfRenderer {
  render(html: string): Promise<PdfResult>;
}

export class PdfError extends Error {
  constructor(public readonly code: "no-browser" | "render-failed" | "timeout") {
    super(code);
    this.name = "PdfError";
  }
}

const RENDER_TIMEOUT_MS = 90_000;

async function launch(): Promise<Browser> {
  const puppeteer = await import("puppeteer-core");
  if (process.env.VERCEL) {
    const chromium = (await import("@sparticuz/chromium")).default;
    return puppeteer.launch({ executablePath: await chromium.executablePath(), args: chromium.args, headless: true, defaultViewport: null });
  }
  // elsewhere (dev, tests, CLI): a local Chromium, e.g. Playwright's (`npx playwright install chromium`)
  const executablePath = process.env.EXPENSES_CHROME_PATH;
  if (!executablePath) throw new PdfError("no-browser");
  return puppeteer.launch({ executablePath, headless: true, args: ["--no-sandbox", "--disable-gpu", "--font-render-hinting=none"] });
}

/** Number of pages of a PDF (its page objects). */
export function pdfPageCount(pdf: Uint8Array): number {
  const text = Buffer.from(pdf).toString("latin1");
  return (text.match(/\/Type\s*\/Page(?![s\w])/g) ?? []).length;
}

export const chromiumRenderer: PdfRenderer = {
  async render(html: string): Promise<PdfResult> {
    let browser: Browser | null = null;
    const timer = new Promise<never>((_, reject) => setTimeout(() => reject(new PdfError("timeout")), RENDER_TIMEOUT_MS).unref());
    try {
      browser = await launch();
      const page = await browser.newPage();
      await page.setRequestInterception(true);
      page.on("request", (r) => {
        const url = r.url();
        if (url.startsWith("data:") || url === "about:blank") void r.continue();
        else void r.abort("blockedbyclient");
      });
      const work = (async () => {
        await page.setContent(html, { waitUntil: "load", timeout: RENDER_TIMEOUT_MS });
        await page.evaluate(() => document.fonts.ready.then(() => true));
        const out = await page.pdf({ printBackground: true, preferCSSPageSize: true, timeout: RENDER_TIMEOUT_MS });
        return new Uint8Array(out);
      })();
      const pdf = await Promise.race([work, timer]);
      return { pdf, pages: pdfPageCount(pdf) };
    } catch (e) {
      if (e instanceof PdfError) throw e;
      throw new PdfError("render-failed");
    } finally {
      if (browser) await browser.close().catch(() => undefined);
    }
  },
};
