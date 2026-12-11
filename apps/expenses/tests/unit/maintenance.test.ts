/**
 * P13-2 — maintenance, enforced on the server. `closed`: nothing is served but the maintenance answer. `read-only`:
 * pages are consulted (GET), every other request — server actions, API writes — and the job routes are refused; the
 * action layer refuses too. Off: nothing changes.
 */
import { afterEach, describe, expect, it } from "vitest";

import { maintenanceGate, maintenanceMode } from "@/lib/v1/maintenance";
import { runAction } from "@/lib/v1/action";

describe("P13-2 — the maintenance mode", () => {
  it("reads one variable: off by default, closed, or read-only", () => {
    expect(maintenanceMode({})).toBe("off");
    expect(maintenanceMode({ EXPENSES_MAINTENANCE: "" })).toBe("off");
    expect(maintenanceMode({ EXPENSES_MAINTENANCE: "read-only" })).toBe("read-only");
    expect(maintenanceMode({ EXPENSES_MAINTENANCE: "closed" })).toBe("closed");
    // any other value closes: an unknown setting never opens writes
    expect(maintenanceMode({ EXPENSES_MAINTENANCE: "1" })).toBe("closed");
  });

  it("closed: every request is answered by the maintenance response (pages as a page, the API as JSON)", () => {
    expect(maintenanceGate("GET", "/statistics", "closed")).toEqual({ status: 503, kind: "page" });
    expect(maintenanceGate("GET", "/api/exports", "closed")).toEqual({ status: 503, kind: "json" });
    expect(maintenanceGate("POST", "/transactions", "closed")).toEqual({ status: 503, kind: "page" });
  });

  it("read-only: pages and read-only API answers are served; every write and every job route is refused", () => {
    expect(maintenanceGate("GET", "/statistics", "read-only")).toBeNull();
    expect(maintenanceGate("HEAD", "/", "read-only")).toBeNull();
    expect(maintenanceGate("GET", "/api/reports/abc", "read-only")).toBeNull();
    expect(maintenanceGate("GET", "/api/reports/abc/pdf", "read-only")).toBeNull();
    expect(maintenanceGate("GET", "/api/review/count", "read-only")).toBeNull();
    // server actions are POST requests to a page
    expect(maintenanceGate("POST", "/transactions", "read-only")).toEqual({ status: 503, kind: "page" });
    expect(maintenanceGate("PUT", "/api/exports", "read-only")).toEqual({ status: 503, kind: "json" });
    expect(maintenanceGate("DELETE", "/api/reports/abc", "read-only")).toEqual({ status: 503, kind: "json" });
    // jobs and the daily sweep write (reports, deliveries): refused whatever their method
    expect(maintenanceGate("GET", "/api/cron/jobs", "read-only")).toEqual({ status: 503, kind: "json" });
    expect(maintenanceGate("GET", "/api/jobs/run", "read-only")).toEqual({ status: 503, kind: "json" });
    // an export is a read, but it writes its audit entry: no persistent effect is allowed during maintenance
    expect(maintenanceGate("GET", "/api/exports", "read-only")).toEqual({ status: 503, kind: "json" });
    expect(maintenanceGate("GET", "/api/exports/", "read-only")).toEqual({ status: 503, kind: "json" });
  });

  it("read-only: signing in still works — the authentication flow's own requests on the sign-in page (no application data)", () => {
    expect(maintenanceGate("POST", "/sign-in", "read-only")).toBeNull();
    expect(maintenanceGate("POST", "/sign-in/factor-one", "read-only")).toBeNull();
    expect(maintenanceGate("POST", "/sign-inx", "read-only")).toEqual({ status: 503, kind: "page" });
    expect(maintenanceGate("POST", "/sign-in", "closed")).toEqual({ status: 503, kind: "page" });
  });

  it("off: nothing is refused", () => {
    expect(maintenanceGate("POST", "/transactions", "off")).toBeNull();
    expect(maintenanceGate("GET", "/api/cron/jobs", "off")).toBeNull();
    expect(maintenanceGate("GET", "/api/exports", "off")).toBeNull();
  });
});

describe("P13-2 — the action layer refuses too", () => {
  afterEach(() => {
    delete process.env.EXPENSES_MAINTENANCE;
  });
  it("any action during maintenance: refused before the session or the database is reached", async () => {
    process.env.EXPENSES_MAINTENANCE = "read-only";
    let ran = false;
    const r = await runAction(async () => {
      ran = true;
      return 1;
    });
    expect(r).toEqual({ ok: false, error: "maintenance" });
    expect(ran).toBe(false);
  });
});

describe("P13-2 — jobs and the CLI during maintenance", () => {
  afterEach(() => {
    delete process.env.EXPENSES_MAINTENANCE;
  });
  // a database that fails the test if anything touches it
  const untouchable = new Proxy({}, { get: () => { throw new Error("the database was reached during maintenance"); } });

  it("the job runner runs nothing — no report is generated, no email is sent", async () => {
    process.env.EXPENSES_MAINTENANCE = "closed";
    const { runJobs } = await import("@/server/jobs");
    const fail = () => { throw new Error("reached"); };
    const r = await runJobs(untouchable as never, { renderer: { render: fail } as never, mailer: { send: fail }, appUrl: "http://x" });
    expect(r).toEqual({ done: 0, retried: 0, errors: [], maintenance: true });
  });

  it("the CLI refuses --apply unless --maintenance-override is given; read-only commands still run", async () => {
    process.env.EXPENSES_MAINTENANCE = "closed";
    const { runCli } = await import("@/scripts/cli");
    await expect(runCli(["jobs", "run", "--owner", "user_test", "--apply"], { db: untouchable as never, env: "test", today: "2031-01-01", write: () => {} })).rejects.toThrow(/maintenance/);
  });
});

describe("P13-2 — no write while a page is read during maintenance", () => {
  afterEach(() => {
    delete process.env.EXPENSES_MAINTENANCE;
  });
  it("a new user's default categories are not created during maintenance (the first visit writes them otherwise)", async () => {
    process.env.EXPENSES_MAINTENANCE = "read-only";
    const { ensureDefaultCategories } = await import("@/server/categories");
    const untouchable = new Proxy({}, { get: () => { throw new Error("the database was reached during maintenance"); } });
    await expect(ensureDefaultCategories(untouchable as never, { ownerId: "user_x", origin: "user" })).resolves.toBeUndefined();
  });
});
