/**
 * REAL-001 — the local real-data application (Phase 12.7, temporary tooling: this test goes with it after the cutover).
 * Started on an IP literal, the sign-in page answered 500: Next.js shows its proxy `localhost` for any loopback host
 * but compares a proxy rewrite with the host it was started on, so Clerk's same-page rewrite was forwarded to the
 * server itself in a loop. The launcher also checks the running server (sign-in page, redirect, loopback only).
 */
import { isIP } from "node:net";

import { describe, expect, it } from "vitest";

import { BLANKED, DEV_HOST, devServerArgs, devServerEnv, externalAddresses } from "@/scripts/legacy-migration/dev-real-options.mjs";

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
