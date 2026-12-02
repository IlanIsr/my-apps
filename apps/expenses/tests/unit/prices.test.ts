import { describe, expect, it } from "vitest";

import { type Observation, DEFAULT_FRESHNESS, freshness, normalizedPrice, priceMetrics, promoEligibility, referencePrice } from "@/domain/prices";

const today = "2026-11-30";
const obs = (over: Partial<Observation> = {}): Observation => ({
  productId: "milk",
  storeId: "s1",
  receiptId: "r",
  date: "2026-11-20",
  kind: "personal",
  unit: "unit",
  quantityMilli: 1000,
  listedPrice: 600,
  regularPrice: 600,
  effectivePrice: 600,
  paid: 600,
  promo: null,
  ...over,
});

describe("freshness (spec §18.2)", () => {
  it("0–30 days recent, 31–90 to verify, beyond old, configurable; unknown stays unknown", () => {
    expect(freshness("2026-10-31", today)).toBe("recent");
    expect(freshness("2026-10-30", today)).toBe("verify");
    expect(freshness("2026-09-01", today)).toBe("verify");
    expect(freshness("2026-08-31", today)).toBe("old");
    expect(freshness(null, today)).toBe("unknown");
    expect(freshness("2026-11-20", today, { recentDays: 7, verifyDays: 14 })).toBe("verify");
    expect(DEFAULT_FRESHNESS).toEqual({ recentDays: 30, verifyDays: 90 });
  });
});

describe("normalised price", () => {
  it("per kg for a weighed product, per L / kg from the package content, else per piece", () => {
    expect(normalizedPrice({ unit: "kg", contentMilli: null, contentUnit: null }, 4990)).toEqual({ price: 4990, per: "kg" });
    expect(normalizedPrice({ unit: "unit", contentMilli: 1500, contentUnit: "l" }, 690)).toEqual({ price: 460, per: "l" });
    expect(normalizedPrice({ unit: "unit", contentMilli: null, contentUnit: null }, 690)).toEqual({ price: 690, per: "unit" });
  });
});

describe("promotions (spec §18.3)", () => {
  const promo = (o: Partial<NonNullable<Observation["promo"]>>) => obs({ promo: { note: "2 pour 10", condition: "min_quantity", minQuantityMilli: 2000, endDate: "2026-12-05", ...o }, regularPrice: null, effectivePrice: 500 });
  it("usable only with a known end date not passed and a condition met for the intended quantity", () => {
    expect(promoEligibility(promo({}), 2000, today)).toEqual({ ok: true });
    expect(promoEligibility(promo({}), 1000, today)).toEqual({ ok: false, reason: "min-quantity" });
    expect(promoEligibility(promo({ endDate: null }), 2000, today)).toEqual({ ok: false, reason: "no-end-date" });
    expect(promoEligibility(promo({ endDate: "2026-11-29" }), 2000, today)).toEqual({ ok: false, reason: "expired" });
    expect(promoEligibility(promo({ condition: "unknown", minQuantityMilli: null }), 2000, today)).toEqual({ ok: false, reason: "condition-unknown" });
    expect(promoEligibility(promo({ condition: "none", minQuantityMilli: null }), 1000, today)).toEqual({ ok: true });
  });
});

describe("reference price at a store (spec §19.2)", () => {
  const history = [
    obs({ date: "2026-11-25", listedPrice: 500, regularPrice: null, effectivePrice: 500, paid: 1000, quantityMilli: 2000, promo: { note: "2 pour 10", condition: "min_quantity", minQuantityMilli: 2000, endDate: null } }),
    obs({ date: "2026-11-10", effectivePrice: 620, paid: 620, listedPrice: 620, regularPrice: 620 }),
    obs({ date: "2026-10-01", effectivePrice: 580, paid: 1740, quantityMilli: 3000 }),
  ];
  const cfg = { ref: "regular" as const, maxAgeDays: 90, usePromos: true, today, quantityMilli: 1000 };

  it("regular (default): the latest non-promotional price; the promotion without an end date is skipped and says why", () => {
    expect(referencePrice(history, cfg)).toMatchObject({ unitPrice: 620, source: "regular", date: "2026-11-10", promoSkipped: "no-end-date" });
  });

  it("latest: the latest effective price; average: total paid / total quantity — promotional observations only count when eligible", () => {
    expect(referencePrice(history, { ...cfg, ref: "latest" })).toMatchObject({ unitPrice: 620, source: "latest", date: "2026-11-10" });
    // (620 + 1740) / (1 + 3) = 590
    expect(referencePrice(history, { ...cfg, ref: "avg" })).toMatchObject({ unitPrice: 590, source: "avg", count: 2 });
  });

  it("an eligible promotion is used when it is cheaper", () => {
    const withEnd = [{ ...history[0]!, promo: { ...history[0]!.promo!, endDate: "2026-12-10" } }, ...history.slice(1)];
    expect(referencePrice(withEnd, { ...cfg, quantityMilli: 2000 })).toMatchObject({ unitPrice: 500, source: "promo" });
    expect(referencePrice(withEnd, cfg)).toMatchObject({ unitPrice: 620, promoSkipped: "min-quantity" });
  });

  it("too old or nothing regular: unknown with a reason, never zero", () => {
    expect(referencePrice(history, { ...cfg, today: "2027-06-01" })).toEqual({ unitPrice: null, reason: "stale", lastSeen: "2026-11-25" });
    expect(referencePrice([history[0]!], cfg)).toEqual({ unitPrice: null, reason: "no-regular-price", lastSeen: "2026-11-25" });
    expect(referencePrice([], cfg)).toEqual({ unitPrice: null, reason: "never-seen", lastSeen: null });
  });
});

describe("price metrics of a product (spec §18.4)", () => {
  it("latest paid, last regular, recent best, historical minimum, weighted average and latest by store; external receipts weigh the same", () => {
    const m = priceMetrics(
      [
        obs({ date: "2026-11-25", storeId: "s2", kind: "external", effectivePrice: 550, paid: 550 }),
        obs({ date: "2026-11-20", effectivePrice: 500, paid: 1000, quantityMilli: 2000, regularPrice: null, promo: { note: "promo", condition: "unknown", minQuantityMilli: null, endDate: null } }),
        obs({ date: "2026-06-01", effectivePrice: 450, paid: 450 }),
      ],
      { unit: "unit", contentMilli: 1000, contentUnit: "l" },
      today,
    );
    expect(m).toMatchObject({
      latestPaid: { unitPrice: 550, date: "2026-11-25", storeId: "s2" },
      lastRegular: { unitPrice: 600, date: "2026-11-25" },
      bestRecent: { unitPrice: 500, storeId: "s1" },
      historicalMin: { unitPrice: 450, date: "2026-06-01" },
      // (550 + 1000 + 450) / 4 = 500
      weightedAverage: 500,
      per: "l",
    });
    expect(m.byStore.map((s) => [s.storeId, s.unitPrice, s.freshness])).toEqual([
      ["s2", 550, "recent"],
      ["s1", 500, "recent"],
    ]);
  });
});
