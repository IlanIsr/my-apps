/**
 * Phase 13 — D-4: production may launch without email. The application says so up front (report settings), and the
 * reports stay available as PDF in the application; nothing is sent while no provider is configured.
 */
import { afterEach, describe, expect, it } from "vitest";

import { mailAvailable } from "@/server/email";

describe("D-4 — email availability", () => {
  const saved = process.env.RESEND_API_KEY;
  afterEach(() => {
    if (saved === undefined) delete process.env.RESEND_API_KEY;
    else process.env.RESEND_API_KEY = saved;
  });
  it("unavailable without a provider key, available with one", () => {
    delete process.env.RESEND_API_KEY;
    expect(mailAvailable()).toBe(false);
    process.env.RESEND_API_KEY = "";
    expect(mailAvailable()).toBe(false);
    process.env.RESEND_API_KEY = "configured";
    expect(mailAvailable()).toBe(true);
  });
});
