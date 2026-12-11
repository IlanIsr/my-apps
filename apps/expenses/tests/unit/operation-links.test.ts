/**
 * REAL-029 — a link to one operation opens that operation. Every screen builds it with `operationHref`: the register
 * opens the detail of `open=<id>`, with the filters that show the operation in its context (its day, its nature —
 * a card settlement is not a budgetary operation and is listed only when asked for).
 */
import { describe, expect, it } from "vitest";

import { operationHref } from "@/domain/stats/drill";

const id = "11111111-1111-4111-8111-111111111111";

describe("links to one operation", () => {
  it("opens the operation by its id — the parameter the register reads", () => {
    expect(operationHref(id)).toBe(`/transactions?open=${id}`);
  });

  it("with its context: the day, the perspective and the nature travel as register filters, then the operation to open", () => {
    const href = operationHref(id, { from: "2031-03-10", to: "2031-03-10", perspective: "settlement", kinds: ["card_bill"], card: "22222222-2222-4222-8222-222222222222" });
    const q = new URL(href, "http://x").searchParams;
    expect(Object.fromEntries(q)).toEqual({ from: "2031-03-10", to: "2031-03-10", perspective: "settlement", card: "22222222-2222-4222-8222-222222222222", kinds: "card_bill", open: id });
  });
});
