/**
 * P13-2 — the export route during maintenance. An export only reads, but every download writes its audit entry; the
 * read-only contract allows no persistent effect, so during maintenance the route answers with the maintenance
 * response before the session or the database is reached. Outside maintenance, the download is audited as before.
 * Synthetic: the session, the database and the export builders are stand-ins.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => ({ owner: 0, audit: [] as unknown[], db: 0 }));
vi.mock("@/lib/owner", () => ({
  currentOwnerId: async () => {
    calls.owner++;
    return "user_synthetic";
  },
}));
vi.mock("@/db/fin-client", () => ({
  finDb: () => {
    calls.db++;
    return {};
  },
}));
vi.mock("@/server/core", async (original) => ({
  ...(await original<typeof import("@/server/core")>()),
  audit: async (_db: unknown, _ctx: unknown, entry: unknown) => void calls.audit.push(entry),
}));
vi.mock("@/server/exports", () => ({
  exportJson: async () => ({ schema: "synthetic" }),
  parseRegisterFilter: () => ({}),
  registerCsv: () => "",
  registerRows: async () => [],
  registerXlsx: async () => new Uint8Array(),
}));
vi.mock("@/server/exports-more", () => ({}));
vi.mock("@/server/preferences", () => ({ getPreferences: async () => ({ locale: "fr" }) }));

const get = async () => (await import("@/app/api/exports/route")).GET(new Request("http://localhost/api/exports?kind=json&confirm=1"));

describe("P13-2 — GET /api/exports and maintenance", () => {
  afterEach(() => {
    delete process.env.EXPENSES_MAINTENANCE;
    calls.owner = 0;
    calls.db = 0;
    calls.audit = [];
  });

  for (const mode of ["read-only", "closed"]) {
    it(`${mode}: refused with the maintenance answer — no session read, no database, no audit entry`, async () => {
      process.env.EXPENSES_MAINTENANCE = mode;
      const res = await get();
      expect(res.status).toBe(503);
      expect(res.headers.get("retry-after")).toBe("300");
      expect(await res.json()).toEqual({ error: "maintenance", mode });
      expect(calls).toEqual({ owner: 0, db: 0, audit: [] });
    });
  }

  it("off: the download is served and audited, as before", async () => {
    const res = await get();
    expect(res.status).toBe(200);
    expect(res.headers.get("content-disposition")).toMatch(/^attachment; filename="expenses-export-/);
    expect(calls.audit).toEqual([{ entity: "export", entityId: "json", action: "download" }]);
  });
});
