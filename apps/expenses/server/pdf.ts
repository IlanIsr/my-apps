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

import { existsSync } from "node:fs";
import { join } from "node:path";

import type { Browser } from "puppeteer-core";

export interface PdfResult {
  pdf: Uint8Array;
  pages: number;
}

export interface PdfRenderer {
  render(html: string): Promise<PdfResult>;
}

/** Where a print failed: starting Chromium, opening the page, loading the HTML, loading the fonts, printing. */
export type PdfStage = "launch" | "page" | "content" | "fonts" | "print";

export class PdfError extends Error {
  constructor(
    public readonly code: "no-browser" | "render-failed" | "timeout",
    /** Technical cause, safe to log: the stage, the error class and its message (capped, one line), never the HTML. */
    public readonly stage: PdfStage | null = null,
    public readonly detail: string | null = null,
  ) {
    super(code);
    this.name = "PdfError";
  }
}

/**
 * The technical message of a failure, for logs and the preview diagnostic:
 * one line, at most 600 characters. Chromium / puppeteer messages name
 * paths, libraries and protocol calls; the HTML (the only place report
 * figures exist) is never part of them, and it is never added here.
 */
export function pdfFailureDetail(e: unknown): string {
  const name = e instanceof Error ? e.name : typeof e;
  const message = e instanceof Error ? e.message : String(e);
  return `${name}: ${message}`.replace(/\s+/g, " ").trim().slice(0, 600);
}

const RENDER_TIMEOUT_MS = 90_000;

/**
 * Where the pinned @sparticuz/chromium archives (`chromium.br`, `fonts.tar.br`,
 * `swiftshader.tar.br`, `al2023.tar.br`) are at runtime: under the app root,
 * at the path `outputFileTracingIncludes` copies them to
 * (`./node_modules/@sparticuz/chromium/bin/**`, next.config.js). The package's
 * own default (`../bin` next to its real, pnpm-store path) is not shipped on
 * Vercel: the trace keeps the JS at its real path but the included archives
 * at the app's symlinked path (D-026). The app root is the working directory,
 * as for the report fonts. `scripts/check-pdf-trace.mjs` fails the build if
 * a printing route's trace does not hold them there.
 */
const CHROMIUM_BIN_PARTS = ["node_modules", "@sparticuz", "chromium", "bin"];
export const CHROMIUM_BIN = CHROMIUM_BIN_PARTS.join("/");

/**
 * Built from a spread on purpose: Turbopack's file tracing evaluates a literal
 * `join(process.cwd(), "node_modules/…")` and would ship the archives a second
 * time at their pnpm-store path (+64 MB); the include in next.config.js is the
 * one declaration of what ships (checked by `check-pdf-trace.mjs`).
 */
export function chromiumBinDir(appRoot: string = process.cwd()): string {
  return join(...[appRoot, ...CHROMIUM_BIN_PARTS]);
}

async function launch(): Promise<Browser> {
  const puppeteer = await import("puppeteer-core");
  if (process.env.VERCEL) {
    const bin = chromiumBinDir();
    if (!existsSync(join(bin, "chromium.br"))) throw new PdfError("no-browser", "launch", `Chromium archives missing from the app's ${CHROMIUM_BIN}`);
    const chromium = (await import("@sparticuz/chromium")).default;
    return puppeteer.launch({ executablePath: await chromium.executablePath(bin), args: chromium.args, headless: true, defaultViewport: null });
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

export interface PdfDiagnostics {
  /** Chromium's own version string. */
  browser: string;
  /** Launch (on Vercel: includes unpacking Chromium into /tmp on a cold start) and printing, in ms. */
  launchMs: number;
  renderMs: number;
  /** Requests the page tried and that were refused (anything but `data:`). */
  blocked: number;
  /** Font names embedded in the PDF (subset prefixes removed). */
  fonts: string[];
}

/** Embedded font names of a PDF (`/BaseFont /ABCDEF+IBMPlexSans-Regular` → `IBMPlexSans-Regular`). */
export function pdfFonts(pdf: Uint8Array): string[] {
  const text = Buffer.from(pdf).toString("latin1");
  return [...new Set([...text.matchAll(/\/BaseFont\s*\/(?:[A-Z]{6}\+)?([A-Za-z0-9-]+)/g)].map((m) => m[1]!))].sort();
}

async function print(html: string): Promise<PdfResult & { diagnostics: PdfDiagnostics }> {
  let browser: Browser | null = null;
  const timer = new Promise<never>((_, reject) => setTimeout(() => reject(new PdfError("timeout")), RENDER_TIMEOUT_MS).unref());
  let stage: PdfStage = "launch";
  try {
    const t0 = Date.now();
    browser = await launch();
    const t1 = Date.now();
    stage = "page";
    const page = await browser.newPage();
    let blocked = 0;
    await page.setRequestInterception(true);
    page.on("request", (r) => {
      const url = r.url();
      if (url.startsWith("data:") || url === "about:blank") void r.continue();
      else {
        blocked++;
        void r.abort("blockedbyclient");
      }
    });
    const work = (async () => {
      stage = "content";
      await page.setContent(html, { waitUntil: "load", timeout: RENDER_TIMEOUT_MS });
      stage = "fonts";
      // every bundled face loaded before printing (not only those already requested): under load a face still
      // loading would otherwise be replaced by the next family of the stack
      await page.evaluate(async () => {
        const faces: FontFace[] = [];
        document.fonts.forEach((f) => faces.push(f));
        await Promise.all(faces.map((f) => f.load().catch(() => undefined)));
        await document.fonts.ready;
        return true;
      });
      stage = "print";
      const out = await page.pdf({ printBackground: true, preferCSSPageSize: true, timeout: RENDER_TIMEOUT_MS });
      return new Uint8Array(out);
    })();
    const pdf = await Promise.race([work, timer]);
    const diagnostics: PdfDiagnostics = { browser: await browser.version(), launchMs: t1 - t0, renderMs: Date.now() - t1, blocked, fonts: pdfFonts(pdf) };
    return { pdf, pages: pdfPageCount(pdf), diagnostics };
  } catch (e) {
    const failure = e instanceof PdfError ? new PdfError(e.code, stage, e.detail ?? e.code) : new PdfError("render-failed", stage, pdfFailureDetail(e));
    console.error(`[expenses] pdf ${failure.code} at ${stage}: ${failure.detail}`);
    throw failure;
  } finally {
    if (browser) await browser.close().catch(() => undefined);
  }
}

export const chromiumRenderer: PdfRenderer = {
  async render(html: string): Promise<PdfResult> {
    const { pdf, pages } = await print(html);
    return { pdf, pages };
  },
};

/** The same printing, with its measurements (the preview-only diagnostic route). */
export function chromiumDiagnostic(html: string) {
  return print(html);
}
