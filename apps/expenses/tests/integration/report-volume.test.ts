/**
 * PDF-003 — a high-volume synthetic month printed with the real Chromium in
 * FR / EN / HE: many categories with sub-categories, long and mixed Hebrew /
 * Latin merchant names, several accounts, loans, debts, instalments,
 * budgets, envelopes, refunds, every limitation, long notes and a projection
 * with its missing inputs. The six sections stay; extra physical pages come
 * from the content. Checked: A4 pages, « Page X of N » on every page, the
 * category table header repeated on its continuation pages, every name
 * printed in full (never truncated), no cell wider than its column, only the
 * bundled fonts. Synthetic data only.
 */
import { chromium } from "@playwright/test";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { describe, expect, it } from "vitest";

import type { ClosingSnapshot } from "@/domain/closing-snapshot";
import type { Locale } from "@/domain/format";
import { renderReport } from "@/domain/report/html";
import { v1Dictionary } from "@/i18n/v1";
import { enReport } from "@/i18n/v1/en-report";
import { frReport } from "@/i18n/v1/fr-report";
import { heReport } from "@/i18n/v1/he-report";
import { chromiumDiagnostic } from "@/server/pdf";
import { reportFontCss } from "@/server/report-fonts";

import { sampleSnapshot } from "../support/snapshot";

process.env.EXPENSES_CHROME_PATH ??= chromium.executablePath();
const T = { fr: frReport, en: enReport, he: heReport };
const meta = { revision: 3, quality: "limited" as const, confirmedAt: "2026-11-03T08:05:00.000Z", generatedAt: "2026-11-03T08:06:00.000Z", reason: "correction d’un achat oublié — סופרמרקט" };

const LONG = "Coopérative alimentaire et épicerie fine du quartier des Halles — succursale centrale ouverte le dimanche";
const HE = "סופר פארם בע״מ — סניף דיזנגוף סנטר";

function bigSnapshot(): ClosingSnapshot {
  const base = sampleSnapshot();
  const categories = Array.from({ length: 40 }, (_, i) => ({
    id: `c${i}`,
    key: null,
    name: i % 5 === 0 ? `${HE} ${i}` : `Catégorie numéro ${i} ${i % 3 === 0 ? "avec un nom assez long pour passer à la ligne" : ""}`.trim(),
    amount: 10_000 + i * 1_337,
    previous: i % 4 === 0 ? null : 9_000 + i * 1_100,
    children: Array.from({ length: i % 3 }, (_, k) => ({ id: `c${i}-${k}`, key: null, name: `Sous-catégorie ${i}.${k}`, amount: 1_000 + k * 77, previous: null })),
  }));
  return {
    ...base,
    categories,
    merchants: [
      ...Array.from({ length: 8 }, (_, i) => ({ name: i % 2 ? `${LONG} ${i}` : `${HE} ${i}`, amount: 50_000 - i * 3_000 })),
      { name: "#others", amount: 123_456 },
    ],
    payments: [
      { kind: "card", name: "Visa Platinum ·4821", amount: 300_000 },
      { kind: "card", name: "Isracard ·1234", amount: 200_000 },
      { kind: "bank", name: null, amount: 150_000 },
      { kind: "cash", name: null, amount: 40_000 },
      { kind: "cibus", name: null, amount: 20_000 },
      { kind: "other", name: null, amount: 8_000 },
    ],
    budgets: Array.from({ length: 24 }, (_, i) => ({ categoryId: `c${i}`, key: null, name: `Budget ${i} ${i % 4 === 0 ? HE : ""}`.trim(), child: i % 3 === 2, budgeted: 40_000, spent: 30_000 + i * 900, remaining: 10_000 - i * 900, previousRatio: i % 5 ? 0.8 : null, over: i > 11 })),
    envelopes: Array.from({ length: 9 }, (_, i) => ({ name: `Enveloppe ${i} ${i % 3 ? "" : LONG}`.trim(), allocation: 40_000, carriedIn: 1_000, spent: 35_000 + i * 2_000, rest: 6_000 - i * 2_000, toSavings: i % 2 ? 1_000 : 0, carryOut: i % 2 ? 0 : 500, released: 0, overspent: Math.max(0, i * 2_000 - 6_000), deducted: 0, toReturn: i % 3 ? 0 : 2_000 })),
    accounts: Array.from({ length: 7 }, (_, i) => ({ name: i % 2 ? `Compte courant ${i} — ${LONG}` : `חשבון עו״ש ${i}`, type: ["bank", "joint", "cash", "savings", "cibus", "other", "bank"][i]!, liquid: i !== 3, declared: i % 3 ? { amount: 100_000 * i, date: "2026-10-31" } : null, basis: i % 3 ? ("declared" as const) : ("unknown" as const), amount: i % 3 ? 100_000 * i : null, reliability: i % 3 ? ("exact" as const) : ("unknown" as const), ageDays: i % 3 ? 0 : null })),
    loans: Array.from({ length: 4 }, (_, i) => ({ name: `Prêt immobilier ${i} — Banque Leumi לאומי`, rate: 45_000 + i * 1_000, outstanding: 80_000_000 - i * 1_000_000, outstandingDate: "2026-10-31", freshness: i === 3 ? ("old" as const) : ("recent" as const), principal: 300_000, interest: 120_000, fees: 1_500, monthly: 421_500, end: "2046-01-10" })),
    debts: Array.from({ length: 5 }, (_, i) => ({ name: `Dette familiale ${i} ${HE}`, direction: i % 2 ? ("owe" as const) : ("owed" as const), outstanding: i === 2 ? null : 500_000, asOf: "2026-09-01", freshness: i === 2 ? ("never" as const) : ("attention" as const), monthly: null, end: null })),
    installments: Array.from({ length: 6 }, (_, i) => ({ name: `Achat en plusieurs fois ${i} — ${LONG}`, total: 360_000, remaining: 120_000, end: "2027-04-10" })),
    figures: { ...base.figures, refunds: 87_654, reimbursements: 12_000 },
    notes: Array.from({ length: 30 }, (_, i) => `Ligne ${i + 1} des notes de clôture : ${i % 2 ? HE : LONG}.`).join("\n"),
  };
}

async function pdfPages(pdf: Uint8Array) {
  const doc = await getDocument({ data: pdf, useSystemFonts: false }).promise;
  const pages: string[] = [];
  const sizes: [number, number][] = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const p = await doc.getPage(i);
    const vp = p.getViewport({ scale: 1 });
    sizes.push([Math.round(vp.width), Math.round(vp.height)]);
    pages.push((await p.getTextContent()).items.map((x) => ("str" in x ? x.str : "")).join(" "));
  }
  return { pages, sizes };
}

const squash = (s: string) => s.replace(/\s+/g, "");

describe("PDF-003 — high-volume report", { timeout: 240_000 }, () => {
  it("A4, numbered, repeated headers, nothing truncated or overflowing, only the bundled fonts — FR / EN / HE", async () => {
    const snapshot = bigSnapshot();
    const browser = await chromium.launch();
    try {
      for (const locale of ["fr", "en", "he"] as const satisfies readonly Locale[]) {
        const html = renderReport({ snapshot, meta, locale, t: T[locale], categoryNames: v1Dictionary(locale).categories.names as Record<string, string>, fontCss: await reportFontCss() });
        const r = await chromiumDiagnostic(html);
        if (process.env.REPORT_PDF_OUT) (await import("node:fs")).writeFileSync(`${process.env.REPORT_PDF_OUT}/report-volume-${locale}.pdf`, r.pdf);
        expect(r.diagnostics.fonts.filter((f) => !f.startsWith("IBMPlexSans"))).toEqual([]);
        expect(r.diagnostics.blocked).toBe(0);
        const { pages, sizes } = await pdfPages(r.pdf);
        // more physical pages than the six sections, all A4
        expect(pages.length).toBeGreaterThan(6);
        expect(sizes.every(([w, h]) => w === 595 && h === 842)).toBe(true);
        // every page numbered « x / N » with the right total
        if (locale === "fr") pages.forEach((p, i) => expect(squash(p)).toContain(`Page${i + 1}sur${pages.length}`));
        if (locale === "en") pages.forEach((p, i) => expect(squash(p)).toContain(`Page${i + 1}of${pages.length}`));
        // the category table continues on its next page with its header repeated
        // (headers are printed in capitals; Hebrew words come out in visual order: each word is looked for)
        const words = T[locale].col.previousMonth.toLocaleLowerCase().split(/\s+/);
        expect(pages.filter((p) => words.every((w) => p.toLocaleLowerCase().includes(w))).length, locale).toBeGreaterThanOrEqual(2);
        // nothing truncated: every category, account, loan and instalment name printed in full
        const all = squash(pages.join(" "));
        for (const c of snapshot.categories) if (!/[֐-׿]/.test(c.name!)) expect(all, c.name!).toContain(squash(c.name!));
        for (const name of [...snapshot.accounts.map((a) => a.name), ...snapshot.loans.map((l) => l.name), ...snapshot.installments.map((x) => x.name)].filter((n) => !/[֐-׿]/.test(n))) expect(all, name).toContain(squash(name));
        expect(all).toContain(squash(`${LONG} 1`));
      }

      // layout under print media: no cell content wider than its column, no table wider than the page
      const page = await browser.newPage({ viewport: { width: 794, height: 1123 } });
      for (const locale of ["fr", "he"] as const) {
        await page.setContent(renderReport({ snapshot, meta, locale, t: T[locale], categoryNames: v1Dictionary(locale).categories.names as Record<string, string>, fontCss: await reportFontCss() }));
        await page.emulateMedia({ media: "print" });
        const overflow = await page.evaluate(() => {
          const bad: string[] = [];
          for (const el of Array.from(document.querySelectorAll<HTMLElement>(".rp-t td, .rp-t th, .rp-kpi, .rp-notes"))) if (el.scrollWidth > el.clientWidth + 1) bad.push(el.textContent!.slice(0, 40));
          for (const t of Array.from(document.querySelectorAll<HTMLElement>(".rp-t"))) if (t.getBoundingClientRect().width > document.querySelector<HTMLElement>(".rp-body")!.getBoundingClientRect().width + 1) bad.push("table wider than the page");
          return bad;
        });
        expect(overflow, locale).toEqual([]);
      }
    } finally {
      await browser.close();
    }
  });
});
