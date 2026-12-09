/**
 * REAL-001 — the local real-data application (Phase 12.7, temporary tooling: this test goes with it after the cutover).
 * Started on an IP literal, the sign-in page answered 500: Next.js shows its proxy `localhost` for any loopback host
 * but compares a proxy rewrite with the host it was started on, so Clerk's same-page rewrite was forwarded to the
 * server itself in a loop. The launcher also checks the running server (sign-in page, redirect, loopback only).
 */
import { readdirSync } from "node:fs";
import { isIP } from "node:net";

import { describe, expect, it } from "vitest";

import { BLANKED, DEV_HOST, devServerArgs, devServerEnv, externalAddresses, realDataRedirects } from "@/scripts/legacy-migration/dev-real-options.mjs";

describe("local real-data application: how the server is started", () => {
  it("starts on the name localhost — the host Next.js shows its proxy — never on an IP literal", () => {
    const args = devServerArgs("3014");
    expect(args).toEqual(["dev", "-H", "localhost", "-p", "3014"]);
    expect(isIP(DEV_HOST)).toBe(0);
    // the very origin Next.js builds for a request the proxy receives on a loopback address
    expect(new URL(`http://${DEV_HOST}:3014/sign-in`).origin).toBe("http://localhost:3014");
  });

  it("always names a host: without one the server would listen on every interface", () => {
    const args = devServerArgs("3014");
    expect(args[args.indexOf("-H") + 1]).toBe(DEV_HOST);
    expect(() => devServerArgs("80")).toThrow();
    expect(() => devServerArgs("3014; rm")).toThrow();
  });

  it("gives the server the real-data connection and nothing able to send or generate", () => {
    const env = devServerEnv({ PATH: "/bin", DATABASE_URL: "other", RESEND_API_KEY: "k", CRON_SECRET: "s", AI_GATEWAY_API_KEY: "a", AI_PHOTO_ENABLED: "1" }, "target");
    expect(env.DATABASE_URL).toBe("target");
    for (const key of BLANKED) expect(env[key]).toBe("");
    expect(env.PATH).toBe("/bin");
  });

  it("lists the machine's non-loopback addresses the running server must refuse", () => {
    const list = externalAddresses({
      lo0: [{ address: "127.0.0.1", family: "IPv4", internal: true }, { address: "::1", family: "IPv6", internal: true }],
      en0: [{ address: "192.0.2.10", family: "IPv4", internal: false }, { address: "fe80::1", family: "IPv6", internal: false }],
      utun0: undefined,
    });
    expect(list).toEqual(["192.0.2.10"]);
  });
});

/**
 * The previous application's pages are still served by this branch (the home page among them), and their first visit
 * writes that application's default categories for whoever is signed in. Against the real-data branch that would
 * write into the very tables the migration was read from: there, none of those pages is reachable.
 */
describe("local real-data application: the previous application's pages are never run", () => {
  const matches = (source: string, path: string) => new RegExp(`^${source.replace("/:path*", "(/.*)?")}$`).test(path);

  it("every page of the previous application leads to the V1 statistics instead", () => {
    const redirects = realDataRedirects(devServerEnv({}, "target"));
    const legacy = readdirSync(new URL("../../app/(legacy)", import.meta.url), { recursive: true, encoding: "utf8" })
      .filter((f) => /(^|\/)(page\.tsx|route\.ts)$/.test(f) && !f.startsWith("sign-in"))
      .map((f) => `/${f.replace(/\/?(page\.tsx|route\.ts)$/, "")}`.replace(/\[[^\]]+\]/g, "x").replace(/\/$/, "") || "/");
    expect(legacy.length).toBeGreaterThan(5);
    for (const path of legacy) expect(redirects.filter((r) => matches(r.source, path)).map((r) => r.destination), path).toEqual(["/statistics"]);
    expect(redirects.every((r) => r.permanent === false)).toBe(true);
    // the V1 application and the sign-in page are untouched
    for (const path of ["/statistics", "/transactions", "/commerce/products", "/commerce/stores", "/settings/categories", "/review", "/sign-in"]) expect(redirects.some((r) => matches(r.source, path)), path).toBe(false);
  });

  it("anywhere else — previews, tests, production — nothing is redirected", () => {
    expect(realDataRedirects({})).toEqual([]);
    expect(realDataRedirects({ EXPENSES_REAL_DATA: "0" })).toEqual([]);
  });
});
