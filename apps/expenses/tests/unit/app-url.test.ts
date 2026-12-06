import { describe, expect, it } from "vitest";

import { PRODUCTION_APP_URL, appUrl } from "@/server/email";
import { diagnosticEnabled } from "@/server/reports";

const branch = "expenses-git-expenses-v1-team.vercel.app";

describe("email link base (appUrl)", () => {
  it("production: the production domain, or EXPENSES_APP_URL when set", () => {
    expect(appUrl({ VERCEL: "1", VERCEL_ENV: "production", VERCEL_BRANCH_URL: branch })).toBe(PRODUCTION_APP_URL);
    expect(appUrl({ VERCEL: "1", VERCEL_ENV: "production", EXPENSES_APP_URL: "https://other.example/" })).toBe("https://other.example");
  });

  it("preview: the deployment's branch URL, never production", () => {
    expect(appUrl({ VERCEL: "1", VERCEL_ENV: "preview", VERCEL_BRANCH_URL: branch, VERCEL_URL: "x-123.vercel.app" })).toBe(`https://${branch}`);
    expect(appUrl({ VERCEL: "1", VERCEL_ENV: "preview", VERCEL_URL: "x-123.vercel.app" })).toBe("https://x-123.vercel.app");
  });

  it("preview: EXPENSES_APP_URL pointing at production is ignored; another value is used", () => {
    expect(appUrl({ VERCEL: "1", VERCEL_ENV: "preview", VERCEL_BRANCH_URL: branch, EXPENSES_APP_URL: "https://EXPENSES.myappshub.dev/" })).toBe(`https://${branch}`);
    expect(appUrl({ VERCEL: "1", VERCEL_ENV: "preview", VERCEL_BRANCH_URL: branch, EXPENSES_APP_URL: "https://preprod.example.test" })).toBe("https://preprod.example.test");
  });

  it("local: localhost", () => {
    expect(appUrl({})).toBe("http://localhost:3004");
  });
});

describe("PDF diagnostic route gate", () => {
  it("on for Preview and local only", () => {
    expect(diagnosticEnabled({ VERCEL: "1", VERCEL_ENV: "preview" })).toBe(true);
    expect(diagnosticEnabled({})).toBe(true);
    expect(diagnosticEnabled({ VERCEL: "1", VERCEL_ENV: "production" })).toBe(false);
    expect(diagnosticEnabled({ VERCEL: "1", VERCEL_ENV: "development" })).toBe(false);
    expect(diagnosticEnabled({ VERCEL: "1" })).toBe(false);
    expect(diagnosticEnabled({ VERCEL_ENV: "production" })).toBe(false);
  });
});
