import { describe, expect, it } from "vitest";

import { merchantDuplicates, pairKey } from "@/domain/duplicates";

const m = (id: string, name: string, aliases: string[] = [], archived = false) => ({ id, name, aliases, archived });
const s = (id: string, merchantId: string, name: string, address: string | null, kind: "physical" | "online" = "physical", archived = false) => ({
  id,
  merchantId,
  name,
  address,
  kind,
  archived,
});

describe("merchantDuplicates (design: Settings › Commerçants, doublons possibles)", () => {
  it("names that contain each other", () => {
    const r = merchantDuplicates([m("1", "Rami Levy"), m("2", "Rami Levy Online")], [], new Set());
    expect(r).toEqual([expect.objectContaining({ entity: "merchant", reason: "names" })]);
  });

  it("a shared alias, or an alias containing the other's name", () => {
    expect(merchantDuplicates([m("1", "Shufersal", ["SHUFERSAL DEAL"]), m("2", "Deal Market", ["shufersal deal"])], [], new Set())[0]?.reason).toBe("alias");
    expect(merchantDuplicates([m("1", "Osher Ad", ["OSHER AD TALPIOT"]), m("2", "Talpiot")], [], new Set())[0]?.reason).toBe("aliasName");
  });

  it("ignores names under 3 characters, archived merchants and dismissed pairs", () => {
    expect(merchantDuplicates([m("1", "AM"), m("2", "AM PM")], [], new Set())).toEqual([]);
    expect(merchantDuplicates([m("1", "Rami Levy"), m("2", "Rami Levy 2", [], true)], [], new Set())).toEqual([]);
    expect(merchantDuplicates([m("1", "Rami Levy"), m("2", "Rami Levy Online")], [], new Set([pairKey("merchant", "2", "1")]))).toEqual([]);
  });

  it("stores of one merchant at the same physical address", () => {
    const r = merchantDuplicates(
      [m("1", "Rami Levy")],
      [s("a", "1", "Talpiot", "Ha-Uman 18, Jérusalem"), s("b", "1", "Talpiyot", "ha uman 18 jerusalem"), s("c", "1", "Online", "ha uman 18 jerusalem", "online")],
      new Set(),
    );
    expect(r).toEqual([expect.objectContaining({ entity: "store", aId: "a", bId: "b", reason: "address" })]);
  });

  it("works with Hebrew names and is deterministic", () => {
    const list = [m("2", "רמי לוי שיווק"), m("1", "רמי לוי")];
    const a = merchantDuplicates(list, [], new Set());
    expect(a).toHaveLength(1);
    expect(merchantDuplicates([...list].reverse(), [], new Set())).toEqual(a);
  });

  it("pairKey is order-independent", () => {
    expect(pairKey("store", "b", "a")).toBe(pairKey("store", "a", "b"));
  });
});
