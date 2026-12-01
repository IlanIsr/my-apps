import { describe, expect, it } from "vitest";

import { formatDay, formatMoney, formatMonth, formatPercent } from "@/domain/format";

// normalise the narrow / regular no-break spaces Intl uses, for readable assertions
const n = (s: string) => s.replace(/[\u00a0\u202f]/g, " ");

describe("formatMoney (handoff §2.4)", () => {
  it("French: 1 234,50 ₪", () => {
    expect(n(formatMoney(123450, "fr"))).toBe("1 234,50 ₪");
  });

  it("English: ₪1,234.50", () => {
    expect(formatMoney(123450, "en")).toBe("₪1,234.50");
  });

  it("Hebrew: 1,234.50 ₪, without bidi control marks", () => {
    const s = formatMoney(123450, "he");
    expect(n(s)).toBe("1,234.50 ₪");
    expect(/[‎‏؜]/.test(s)).toBe(false);
  });

  it("negative amounts use the true minus sign before the amount", () => {
    expect(n(formatMoney(-48630, "fr"))).toBe("−486,30 ₪");
    expect(formatMoney(-48630, "en")).toBe("−₪486.30");
    expect(n(formatMoney(-48630, "he"))).toBe("−486.30 ₪");
  });

  it("signed display for mixed lists", () => {
    expect(n(formatMoney(1000, "fr", { sign: "always" }))).toBe("+10,00 ₪");
    expect(n(formatMoney(-1000, "fr", { sign: "always" }))).toBe("−10,00 ₪");
    expect(n(formatMoney(0, "fr", { sign: "always" }))).toBe("0,00 ₪");
  });

  it("KPIs round to the shekel", () => {
    expect(n(formatMoney(123450, "fr", { whole: true }))).toBe("1 235 ₪");
    expect(formatMoney(-149, "en", { whole: true })).toBe("−₪1");
  });

  it("handles large amounts exactly", () => {
    expect(formatMoney(900719925474099, "en")).toBe("₪9,007,199,254,740.99");
  });
});

describe("formatPercent (README: no decimals unless under 10 %)", () => {
  it("French uses a narrow no-break space before %", () => {
    expect(n(formatPercent(0.12, "fr"))).toBe("12 %");
    expect(n(formatPercent(0.045, "fr"))).toBe("4,5 %");
  });

  it("English and Hebrew have no space", () => {
    expect(formatPercent(0.12, "en")).toBe("12%");
    expect(formatPercent(0.045, "he")).toBe("4.5%");
  });

  it("signed deltas", () => {
    expect(formatPercent(0.08, "en", { sign: "always" })).toBe("+8%");
    expect(formatPercent(-0.08, "en", { sign: "always" })).toBe("−8%");
  });
});

describe("formatDay / formatMonth (handoff §2.4)", () => {
  it("short dates without the year in the current year", () => {
    expect(formatDay("2026-11-18", "fr", { today: "2026-12-01" })).toBe("18 nov.");
    expect(formatDay("2026-11-18", "en", { today: "2026-12-01" })).toBe("18 Nov");
  });

  it("adds the year across years", () => {
    expect(formatDay("2025-11-18", "fr", { today: "2026-12-01" })).toBe("18 nov. 2025");
    expect(formatDay("2025-11-18", "en", { today: "2026-12-01" })).toBe("18 Nov 2025");
  });

  it("never shifts the date through a time zone", () => {
    expect(formatDay("2026-01-01", "en", { today: "2026-12-01", year: true })).toBe("1 Jan 2026");
  });

  it("months", () => {
    expect(formatMonth("2026-11", "fr")).toBe("novembre 2026");
    expect(formatMonth("2026-11", "en")).toBe("November 2026");
  });
});
