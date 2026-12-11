import { describe, expect, it } from "vitest";

import { formatMonth } from "@/domain/format";
import { enClosing } from "@/i18n/v1/en-closing";
import { frBudgeting } from "@/i18n/v1/fr-budgeting";
import { frClosing } from "@/i18n/v1/fr-closing";
import { deMonth } from "@/i18n/v1/fr-grammar";
import { heClosing } from "@/i18n/v1/he-closing";

/** QA-FINAL-04 — « Clôture d’octobre », never « de octobre »; English and Hebrew unchanged. */
describe("French month phrases", () => {
  const months = Array.from({ length: 12 }, (_, i) => formatMonth(`2026-${String(i + 1).padStart(2, "0")}`, "fr"));
  it("elides before a vowel (avril, août, octobre), keeps « de » before a consonant", () => {
    expect(months.map((m) => deMonth(m))).toEqual([
      "de janvier 2026",
      "de février 2026",
      "de mars 2026",
      "d’avril 2026",
      "de mai 2026",
      "de juin 2026",
      "de juillet 2026",
      "d’août 2026",
      "de septembre 2026",
      "d’octobre 2026",
      "de novembre 2026",
      "de décembre 2026",
    ]);
  });

  it("the closing, the historical review, the report and the envelopes use it; English and Hebrew are unchanged", () => {
    const oct = formatMonth("2026-10", "fr");
    expect(frClosing.page.title(oct)).toBe("Clôture d’octobre 2026");
    expect(frClosing.historyReview.pageTitle(oct)).toBe("Revue de l’historique d’octobre 2026");
    expect(frClosing.reports.detailTitle(formatMonth("2026-08", "fr"), 2)).toBe("Rapport d’août 2026 · version 2");
    expect(frBudgeting.envelopes.close(formatMonth("2026-04", "fr"))).toBe("Clôturer les enveloppes d’avril 2026");
    expect(frClosing.page.title(formatMonth("2026-11", "fr"))).toBe("Clôture de novembre 2026");
    expect(enClosing.page.title("October 2026")).toBe("Closing of October 2026");
    expect(enClosing.historyReview.pageTitle("October 2026")).toBe("History review of October 2026");
    expect(heClosing.page.title("אוקטובר 2026")).toBe("סגירת אוקטובר 2026");
  });
});
