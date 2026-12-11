/**
 * P13-1 — the database schema changes only through the guarded migration command, never inside an application build.
 * The journal of a database is compared with the code's, entry by entry (hash and date): current, pending (a strict
 * prefix of the code), or anything else — refused.
 */
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { buildDecision, migrationState } from "../../scripts/db/state.mjs";

const code = [
  { hash: "a", folderMillis: 1 },
  { hash: "b", folderMillis: 2 },
  { hash: "c", folderMillis: 3 },
];
const db = (...xs: [string, number][]) => xs.map(([hash, created_at]) => ({ hash, created_at: String(created_at) }));

describe("P13-1 — migration state", () => {
  it("current when the database holds exactly the code's migrations", () => {
    expect(migrationState(code, db(["a", 1], ["b", 2], ["c", 3]))).toEqual({ status: "current", applied: 3, pending: [] });
  });
  it("pending when the database holds a strict prefix of them", () => {
    expect(migrationState(code, db(["a", 1]))).toEqual({ status: "pending", applied: 1, pending: [2, 3] });
    expect(migrationState(code, [])).toEqual({ status: "pending", applied: 0, pending: [1, 2, 3] });
  });
  it("diverged when an applied migration differs from the code's (a changed file, another branch's migration)", () => {
    expect(migrationState(code, db(["a", 1], ["x", 2])).status).toBe("diverged");
    expect(migrationState(code, db(["a", 1], ["b", 9])).status).toBe("diverged");
  });
  it("ahead when the database holds migrations the code does not know (an older code against a newer database)", () => {
    expect(migrationState(code, db(["a", 1], ["b", 2], ["c", 3], ["d", 4])).status).toBe("ahead");
  });
});

describe("P13-1 — an application build never migrates", () => {
  it("the build only checks: it passes on a current database, fails on any other, and never writes", () => {
    expect(buildDecision({ status: "current", applied: 3, pending: [] })).toEqual({ ok: true, migrate: false });
    expect(buildDecision({ status: "pending", applied: 1, pending: [2, 3] })).toMatchObject({ ok: false, migrate: false });
    expect(buildDecision({ status: "diverged", applied: 1, pending: [] })).toMatchObject({ ok: false, migrate: false });
    expect(buildDecision({ status: "ahead", applied: 4, pending: [] })).toMatchObject({ ok: false, migrate: false });
  });
  it("the package's build script runs no migration command; the build check reads in a read-only transaction only", () => {
    const pkg = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as { scripts: Record<string, string> };
    expect(pkg.scripts.build).not.toMatch(/migrate|drizzle-kit/);
    expect(pkg.scripts.build).toMatch(/scripts\/db\/build-check\.mjs/);
    const check = readFileSync(new URL("../../scripts/db/build-check.mjs", import.meta.url), "utf8");
    expect(check).toMatch(/readOnly: true/);
    expect(check).not.toMatch(/\bmigrate\(|INSERT|UPDATE|DELETE|CREATE|ALTER|DROP/);
  });
});

describe("P13-1 / R3 — after a rollback, V1 can never be built against the legacy production database", () => {
  it("the legacy journal (the first 12 migrations of this code) is refused by the V1 build: nothing is applied", async () => {
    const { readMigrationFiles } = await import("drizzle-orm/migrator");
    const v1 = readMigrationFiles({ migrationsFolder: new URL("../../drizzle", import.meta.url).pathname });
    expect(v1).toHaveLength(34);
    const legacy = v1.slice(0, 12).map((m) => ({ hash: m.hash, created_at: String(m.folderMillis) }));
    const state = migrationState(v1, legacy);
    expect(state).toMatchObject({ status: "pending", applied: 12 });
    expect(buildDecision(state)).toMatchObject({ ok: false, migrate: false });
  });
});
