/**
 * Guarded E2E environment. Loads (git-ignored) .env.e2e.local and the
 * repo-root .env (Clerk *development* keys), then refuses to continue unless:
 * - the database URL's Neon endpoint is exactly the `e2e` branch in target.json
 *   (never main, preprod or the integration-test branch);
 * - the Clerk keys are development keys (`sk_test_` / `pk_test_`).
 */
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../..", import.meta.url));
export const target = JSON.parse(readFileSync(`${root}/tests/e2e/target.json`, "utf8")) as {
  endpointId: string;
  forbiddenEndpointIds: string[];
  testUserExternalId: string;
};

for (const f of [`${root}/.env.e2e.local`, `${root}/../../.env`]) {
  if (existsSync(f)) process.loadEnvFile(f);
}

const endpointOf = (url: string) => new URL(url).hostname.split(".")[0]!.replace(/-pooler$/, "");

export function e2eEnv() {
  const url = process.env.EXPENSES_E2E_DATABASE_URL;
  if (!url) throw new Error("EXPENSES_E2E_DATABASE_URL is not set (apps/expenses/.env.e2e.local)");
  const ep = endpointOf(url);
  if (ep !== target.endpointId || target.forbiddenEndpointIds.includes(ep)) {
    throw new Error(`refusing to run E2E against ${ep}`);
  }
  const sk = process.env.CLERK_SECRET_KEY ?? "";
  const pk = process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY ?? "";
  if (!sk.startsWith("sk_test_") || !pk.startsWith("pk_test_")) {
    throw new Error("refusing to run E2E: Clerk keys must be development keys");
  }
  return { databaseUrl: url, secretKey: sk, publishableKey: pk };
}

/** Clerk Backend API (development instance only — e2eEnv() has checked the key). */
export async function clerkApi<T>(path: string, init: RequestInit = {}): Promise<T> {
  const { secretKey } = e2eEnv();
  const res = await fetch(`https://api.clerk.com/v1${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${secretKey}`, "Content-Type": "application/json", ...init.headers },
  });
  if (!res.ok) throw new Error(`Clerk API ${path}: HTTP ${res.status} ${await res.text()}`);
  return (await res.json()) as T;
}

/** A fresh single-use sign-in ticket for the E2E test user. */
export async function signInTicket(userId: string): Promise<string> {
  const t = await clerkApi<{ token: string }>("/sign_in_tokens", {
    method: "POST",
    body: JSON.stringify({ user_id: userId, expires_in_seconds: 300 }),
  });
  return t.token;
}
