/**
 * Phase 10 — the report document (pure): six pages from a frozen snapshot,
 * three languages (Hebrew RTL, amounts LTR), user text escaped and kept as
 * written, unknown never shown as 0, estimates marked, deterministic, no
 * external resource; report emails without any amount.
 */
import { describe, expect, it } from "vitest";

import { canonicalJson, snapshotContent, snapshotDiff } from "@/domain/closing-snapshot";
import { type Locale, formatMoney } from "@/domain/format";
import { reportMail, verificationMail } from "@/domain/report/email";
import { REPORT_CSS, renderReport } from "@/domain/report/html";
import { v1Dictionary } from "@/i18n/v1";
import { enReport } from "@/i18n/v1/en-report";
import { frReport } from "@/i18n/v1/fr-report";
import { heReport } from "@/i18n/v1/he-report";

import { sampleSnapshot } from "../support/snapshot";

const T = { fr: frReport, en: enReport, he: heReport };
const meta = { revision: 1, quality: "limited" as const, confirmedAt: "2026-11-03T08:05:00.000Z", generatedAt: "2026-11-03T08:06:00.000Z", reason: null };
const render = (locale: Locale, over: Partial<Parameters<typeof renderReport>[0]> = {}) =>
  renderReport({ snapshot: sampleSnapshot(), meta, locale, t: T[locale], categoryNames: v1Dictionary(locale).categories.names as Record<string, string>, fontCss: "", ...over });

describe("report document", () => {
  it("six page sections, language and direction, deterministic, nothing external", () => {
    for (const l of ["fr", "en", "he"] as const) {
      const html = render(l);
      expect(html.match(/<section class="rp-page"/g)).toHaveLength(6);
      expect(html).toContain(`<html lang="${l}" dir="${l === "he" ? "rtl" : "ltr"}">`);
      expect(render(l)).toBe(html);
      expect(html).not.toMatch(/https?:\/\/|<script|<img|<link|@import/);
      expect(html).toContain("counter(pages)");
    }
    expect(render("fr")).toContain("Rapport financier mensuel");
    expect(render("en")).toContain("Monthly financial report");
    expect(render("he")).toContain("דוח כספי חודשי");
  });

  it("figures, statuses and observations as the snapshot says; default category names in the report language", () => {
    const fr = render("fr");
    expect(fr).toContain("octobre 2026");
    // status symbols are drawn (inline SVG): no glyph outside the bundled fonts
    expect(fr).toMatch(/aria-label="◐"><circle[^]*?<\/svg> Clôturé avec limites acquittées/);
    expect(fr).toContain(formatMoney(1_234_567, "fr"));
    expect(fr).toContain("Dépenses nettes en hausse de");
    expect(fr).toContain("au-dessus du budget");
    expect(fr).toContain(v1Dictionary("fr").categories.names.groceries);
    expect(render("en")).toContain(v1Dictionary("en").categories.names.groceries);
    expect(fr).toContain("2 limites acquittées explicitement — détail en page 6");
    // revised version: second badge and the reason as written
    const v2 = render("fr", { meta: { ...meta, revision: 2, reason: "achat <oublié>" } });
    expect(v2).toMatch(/aria-label="↻">[^]*?<\/svg> Rapport révisé · v2/);
    expect(v2).toContain("achat &lt;oublié&gt;");
  });

  it("every symbol outside the bundled fonts is drawn, never left to a fallback font (the PDF must not depend on the printing machine)", () => {
    for (const l of ["fr", "en", "he"] as const) {
      const text = render(l, { meta: { ...meta, revision: 2 } })
        .replace(/<style>[^]*?<\/style>/g, "")
        .replace(/<[^>]+>/g, "");
      expect(text).not.toMatch(/[≈●◐↻▲→]/);
    }
  });

  it("month-end balances (D-025): declared for the last day vs estimated from an earlier declaration, with reliability; stale debts stay shown as uncertain", () => {
    const fr = render("fr");
    expect(fr).toContain("Solde fin de mois");
    expect(fr).toContain("estimé depuis le solde du 27 oct.");
    expect(fr).toContain("partiel");
    expect(fr).toContain("déclaré pour le 31 oct.");
    expect(fr).toContain("dont 1 compte estimé");
    expect(fr).toContain("à confirmer — dernière confirmation le 2 août");
    expect(fr).toContain(formatMoney(50_000, "fr"));
    expect(render("en")).toContain("estimated from the balance of");
    expect(render("he")).toContain("משוערת מהיתרה של");
    // a schema-1 snapshot (before D-025) renders as it did: the latest declaration and its date
    const v1 = sampleSnapshot();
    const old = render("fr", { snapshot: { ...v1, schema: "expenses.closing/1", accounts: v1.accounts.map(({ name, type, liquid, declared }) => ({ name, type, liquid, declared })) } });
    expect(old).not.toContain("Solde fin de mois");
    expect(old).toContain("Solde déclaré");
  });

  it("« label: value » punctuation follows the language (I18N): a narrow no-break space before the colon in French only", () => {
    expect(render("en")).toMatch(/Statements: /);
    expect(render("en")).not.toMatch(/Statements : /);
    expect(render("fr")).toMatch(/Relevés\u202f: /);
    expect(render("he")).not.toMatch(/ : /);
  });

  it("unknown stays unknown (never 0), estimates carry ≈, user text is escaped and kept, amounts stay LTR in Hebrew", () => {
    const fr = render("fr");
    expect(fr).toMatch(/Compte joint<\/bdi><\/td><td>Compte joint<\/td><td class="rp-n"><span class="rp-unk">Non déclaré<\/span>/);
    expect(fr).toContain("rp-est");
    expect(fr).toContain('aria-label="≈"');
    expect(fr).toContain("&lt;b&gt;pas du HTML&lt;/b&gt;");
    expect(fr).not.toContain("<b>pas du HTML</b>");
    expect(fr).toContain('<div class="rp-notes" dir="auto">');
    const he = render("he");
    expect(he).toContain('<bdi dir="ltr">Visa ·4821</bdi>');
    expect(he).toContain("rp-amt");
  });

  it("the content hash ignores the projection day, acknowledgement times and the audit excerpt, not the figures", () => {
    const a = sampleSnapshot();
    const b = sampleSnapshot({ projection: { ...a.projection!, asOf: "2026-11-20" }, adjustments: [], limitations: a.limitations.map((l) => ({ ...l, at: "2026-12-01T00:00:00.000Z" })) });
    expect(snapshotContent(a)).toBe(snapshotContent(b));
    const c = sampleSnapshot({ figures: { ...a.figures, net: a.figures.net + 1 } });
    expect(snapshotContent(c)).not.toBe(snapshotContent(a));
    expect(snapshotDiff(a, c)).toEqual([{ key: "figure:net", label: null, before: a.figures.net, after: a.figures.net + 1 }]);
    expect(canonicalJson({ b: 1, a: [2, { d: 1, c: null }] })).toBe('{"a":[2,{"c":null,"d":1}],"b":1}');
  });
});

describe("report emails", () => {
  it("never carry an amount; link or attachment wording; three languages", () => {
    for (const locale of ["fr", "en", "he"] as const) {
      for (const revised of [false, true])
        for (const attachment of [false, true]) {
          const m = reportMail({ locale, month: "2026-10", version: revised ? 2 : 1, revised, attachment, link: "https://app.test/r/x" });
          expect(m.subject + m.text + m.html).not.toMatch(/₪|ILS/);
          expect(m.subject).not.toMatch(/₪|\d[\d\s.,]*\s?(₪|ILS)/);
          expect(m.text.includes("https://app.test/r/x")).toBe(!attachment);
        }
      expect(verificationMail({ locale, link: "https://app.test/v?token=abc" }).text).toContain("token=abc");
    }
    expect(reportMail({ locale: "fr", month: "2026-10", version: 2, revised: true, attachment: false, link: "x" }).subject).toBe("Rapport révisé — octobre 2026 (version 2)");
  });
});

describe("report fonts (D-026)", () => {
  it("every font stack of the print stylesheet names both bundled families: no text, Hebrew or Latin, falls back to a font of the printing machine", () => {
    // on Vercel the running header « גרסה 2 » was drawn with Chromium's Open Sans: its stack lacked IBM Plex Sans Hebrew
    const stacks = [...REPORT_CSS.matchAll(/font(?:-family)?\s*:\s*([^;}]+)/g)].map((m) => m[1]!);
    expect(stacks.length).toBeGreaterThan(5);
    for (const s of stacks) {
      if (/^\s*(inherit|initial)\b/.test(s)) continue;
      expect(s, s).toContain('"IBM Plex Sans Hebrew"');
      expect(s.replace('"IBM Plex Sans Hebrew"', ""), s).toContain('"IBM Plex Sans"');
    }
  });
});

/** The acceptance month (D-027): one cash expense, no income, no account, no statement source, nothing to acknowledge. */
const cashOnly = () =>
  sampleSnapshot({
    indicators: { coverage: { ratio: null, missing: 0, unknown: 0 }, reconciliation: { unresolvedLines: 0, unreconciled: 0, unreconciledAmount: 0, billResiduals: 0 }, validation: "reconciled" },
    figures: { income: 0, gross: 15_000, refunds: 0, reimbursements: 0, net: 15_000, thirdParty: 0, purchases: 1, principal: 0, interest: 0, fees: 0, netFlow: -15_000, potentialSavings: -15_000, budgetBalance: null },
    previous: null,
    income: [],
    payments: [{ kind: "cash", name: null, amount: 15_000 }],
    budgets: [],
    envelopes: [],
    accounts: [],
    position: { liquidity: null, cash: null, savings: null, receivables: null, debt: null, net: null, undeclared: 0, estimated: 0 },
    loans: [],
    debts: [],
    installments: [],
    limitations: [],
    projection: {
      asOf: "2026-12-06",
      scenario: "realistic",
      start: null,
      startComplete: false,
      income: 0,
      variable: null,
      loans: 0,
      horizons: [3, 6, 12].map((h) => ({ months: h, end: null, low: null, lowMonth: null, negative: [], unknown: Array.from({ length: h + 1 }, (_, i) => `2027-${String(i + 1).padStart(2, "0")}`) })),
      missing: 1,
      missingInputs: [{ kind: "history", usable: 1, minMonths: 2, fallback: "none" }],
      endings: [],
      reliability: "unreliable",
    },
  });
const reconciledMeta = { ...meta, quality: "reconciled" as const };

describe("D-027 — closing status, potential savings and negative periods (FIN-001/002/003)", () => {
  it("FIN-001: a cash-only month is « closed · no statement required », never « entièrement rapproché », and claims no import", () => {
    const fr = render("fr", { snapshot: cashOnly(), meta: reconciledMeta });
    expect(fr).toContain("Clôturé · aucun relevé requis");
    expect(fr).not.toContain("entièrement rapproché");
    expect(fr).not.toContain("importés et rapprochés");
    expect(fr).toContain("aucun relevé requis pour ce mois (aucun relevé importé ni attendu)");
    expect(fr).toContain("non applicable : aucun relevé à rapprocher");
    expect(fr).toContain("aucun compte déclaré : liquidités et soldes inconnus");
    expect(render("en", { snapshot: cashOnly(), meta: reconciledMeta })).toContain("Closed · no statement required");
    expect(render("he", { snapshot: cashOnly(), meta: reconciledMeta })).toContain("נסגר · לא נדרש דף חשבון");
  });

  it("FIN-001: required statements fully reconciled → « entièrement rapproché »; acknowledged limitations stay « avec limites »", () => {
    const full = sampleSnapshot({ indicators: { coverage: { ratio: 1, missing: 0, unknown: 0 }, reconciliation: { unresolvedLines: 0, unreconciled: 0, unreconciledAmount: 0, billResiduals: 0 }, validation: "reconciled" }, limitations: [] });
    const fr = render("fr", { snapshot: full, meta: reconciledMeta });
    expect(fr).toContain("Clôturé et entièrement rapproché");
    expect(fr).toContain("relevés requis importés pour tous les jours du mois");
    expect(fr).toContain("toutes les opérations des sources requises sont rapprochées");
    const lim = render("fr");
    expect(lim).toContain("Clôturé avec limites acquittées");
    expect(lim).toContain("obligation de relevé indéterminée pour 1 jour");
    expect(lim).toContain("2 opérations sans ligne de relevé");
  });

  it("FIN-002: with no income the potential savings amount stays known (−150 ₪); only its rate is not applicable", () => {
    const fr = render("fr", { snapshot: cashOnly(), meta: reconciledMeta });
    expect(fr).toContain(formatMoney(-15_000, "fr", { sign: "always" }));
    expect(fr).toContain("taux non applicable : aucun revenu");
    // with income: amount and rate
    const withIncome = render("fr");
    expect(withIncome).toContain(formatMoney(627_433, "fr", { sign: "always" }));
    expect(withIncome).toMatch(/\d+(,\d+)?\s?% des revenus/);
  });

  it("FIN-003: an uncomputable projection never reports « no negative period »; partial and known horizons say so", () => {
    const fr = render("fr", { snapshot: cashOnly(), meta: reconciledMeta });
    expect(fr).not.toContain(">aucune<");
    expect(fr).toContain("inconnues : projection non calculable");
    const base = cashOnly().projection!;
    const partial = render("fr", { snapshot: sampleSnapshot({ projection: { ...base, horizons: [{ months: 3, end: null, low: 120_000, lowMonth: "2027-01", negative: [], unknown: ["2027-03"] }] } }) });
    expect(partial).toContain("aucune sur les mois calculables ; inconnues pour mars 2027");
    const known = render("fr", { snapshot: sampleSnapshot({ projection: { ...base, horizons: [{ months: 3, end: 500_000, low: 120_000, lowMonth: "2027-01", negative: [], unknown: [] }] } }) });
    expect(known).toMatch(/<td>aucune<\/td>/);
    // a snapshot frozen before D-027 (no `unknown`): an unknown end is not « none »
    const legacy = render("fr", { snapshot: sampleSnapshot({ projection: { ...base, horizons: [{ months: 3, end: null, low: null, lowMonth: null, negative: [] }] } }) });
    expect(legacy).toContain("inconnues : projection non calculable");
  });

  it("PDF-001 / PDF-002 / PDF-004: explicit empty states, no orphaned table header, missing projection inputs explained", () => {
    const fr = render("fr", { snapshot: cashOnly(), meta: reconciledMeta });
    expect(fr).toContain("Aucun revenu enregistré ce mois.");
    expect(fr).toContain("Aucun compte configuré : soldes inconnus.");
    expect(fr).not.toContain(">Solde fin de mois<");
    expect(fr).toContain("Aucune enveloppe pour ce mois.");
    expect(fr).toContain("Aucun prêt, dette, créance ni achat en plusieurs fois enregistré.");
    expect(fr).toContain("Historique utilisable insuffisant (1 mois sur 2 requis) : dépenses variables inconnues.");
    expect(fr).not.toMatch(/<p class="rp-muted">—<\/p>/);
    for (const l of ["en", "he"] as const) expect(render(l, { snapshot: cashOnly(), meta: reconciledMeta })).not.toMatch(/<p class="rp-muted">—<\/p>/);
  });
});


describe("QA11-08 / I18N-002 system labels and unknown values in the report's language", () => {
  it("an instalment purchase named by the system is localized; a typed name stays as typed", async () => {
    const { commitmentDisplayName } = await import("@/domain/commitments");
    const fmt = (iso: string) => `[${iso}]`;
    expect(commitmentDisplayName("Achat en plusieurs fois · 2027-01-10", "Instalment purchase", fmt)).toEqual({ text: "Instalment purchase · [2027-01-10]", system: true });
    expect(commitmentDisplayName("Achat en plusieurs fois · 2027-01-10", "רכישה בתשלומים", fmt)).toEqual({ text: "רכישה בתשלומים · [2027-01-10]", system: true });
    expect(commitmentDisplayName("Canapé Achat en plusieurs fois", "Instalment purchase", fmt)).toEqual({ text: "Canapé Achat en plusieurs fois", system: false });
  });
  it("unknown starting point and variable expenses agree in each language and drop « per month »", async () => {
    const [{ heReport }, { frReport }, { enReport }] = await Promise.all([import("@/i18n/v1/he-report"), import("@/i18n/v1/fr-report"), import("@/i18n/v1/en-report")]);
    const p = { scenario: "x", start: null, date: "d", income: "1", variable: null, loans: "0" };
    expect(heReport.rps.proj(p)).toContain("נקודת התחלה לא ידועה");
    expect(heReport.rps.proj(p)).toContain("הוצאות משתנות משוערות לא ידועות");
    expect(frReport.rps.proj(p)).toContain("dépenses variables estimées inconnues");
    expect(enReport.rps.proj(p)).not.toMatch(/unknown \/ month/);
  });
});

describe("QA11-09 projection table layout (Hebrew page 6)", () => {
  it("the horizon never breaks inside « n months », headings may wrap instead of being cut, the negative-period cell is text", () => {
    const he = render("he");
    expect(he).toMatch(/<td class="rp-nw">\d+ חודשים<\/td>/);
    expect(REPORT_CSS).toContain(".rp-t th.rp-n { white-space: normal;");
    expect(REPORT_CSS).toContain(".rp-t .rp-nw { white-space: nowrap; }");
  });
});

describe("QA11-08 follow-up — historical system labels in every commitment list of the report", () => {
  it("a snapshot frozen before the correction (French system name in instalments AND projection endings) renders in EN and HE; a typed name stays", () => {
    const base = sampleSnapshot();
    const sys = "Achat en plusieurs fois · 2026-12-07";
    const snapshot = {
      ...base,
      installments: [...base.installments, { name: sys, total: 120_000, remaining: 110_000, end: "2027-11-07" }],
      projection: { ...base.projection!, endings: [...base.projection!.endings, { name: sys, date: "2027-11-07" }] },
    };
    for (const [locale, label] of [["en", "Instalment purchase"], ["he", "רכישה בתשלומים"], ["fr", "Achat en plusieurs fois"]] as const) {
      const html = render(locale, { snapshot });
      expect(html).toContain(label);
      if (locale !== "fr") expect(html, locale).not.toContain("Achat en plusieurs fois");
      // the typed names are never translated
      expect(html).toContain("Réfrigérateur");
      expect(html).toContain("Prêt auto");
    }
  });

  it("one display function for screens: system labels per language, equal to the quick-add labels; typed names untouched", async () => {
    const { commitmentLabel, SYSTEM_INSTALLMENT_LABEL } = await import("@/domain/commitments");
    for (const l of ["fr", "en", "he"] as const) expect(SYSTEM_INSTALLMENT_LABEL[l]).toBe(v1Dictionary(l).quickAdd.kinds.installment.label);
    expect(commitmentLabel("Achat en plusieurs fois · 2026-12-07", "en")).toMatch(/^Instalment purchase · 7 Dec 2026$/);
    expect(commitmentLabel("Instalment purchase · 2026-12-07", "fr")).toMatch(/^Achat en plusieurs fois · 7 déc\.? 2026$/);
    expect(commitmentLabel("רכישה בתשלומים · 2026-12-07", "he")).toContain("רכישה בתשלומים · ");
    for (const typed of ["Prêt maison", "Achat en plusieurs fois chez Ikea", "Achat en plusieurs fois · demain"]) expect(commitmentLabel(typed, "en")).toBe(typed);
  });
});
