/**
 * How the local real-data application is started (Phase 12.7) — the pure part, tested in `tests/unit/dev-real.test.ts`.
 * Temporary tooling, deleted with the rest of this folder after the cutover.
 *
 * The host is the NAME `localhost`, never an IP literal. Next.js rewrites every loopback host to `localhost` in the URL
 * its proxy (middleware) sees, while the router compares a proxy rewrite with the host the server was started on. Started
 * on `127.0.0.1`, the two differ: the same-page rewrite Clerk returns for a signed-out visitor is taken for another
 * site, the request is forwarded to `localhost:<port>` — the server itself — in a loop until the socket hangs up, and
 * the sign-in page answers 500 (REAL-001). `localhost` still binds a loopback address only.
 */
export const DEV_HOST = "localhost";

/** Variables that could send or generate something from this environment: always blank here. */
export const BLANKED = ["RESEND_API_KEY", "CRON_SECRET", "AI_GATEWAY_API_KEY", "AI_PHOTO_ENABLED"];

export function devServerArgs(port) {
  if (!/^\d{4,5}$/.test(port ?? "")) throw new Error("invalid port");
  return ["dev", "-H", DEV_HOST, "-p", port];
}

/** The server's environment: the caller's, with the real-data connection and nothing able to send or generate. */
export function devServerEnv(base, databaseUrl) {
  return { ...base, DATABASE_URL: databaseUrl, ...Object.fromEntries(BLANKED.map((k) => [k, ""])), EXPENSES_REAL_DATA: "1" };
}

/** The machine's own non-loopback addresses (`os.networkInterfaces()`): the server must refuse a connection on each. */
export function externalAddresses(interfaces) {
  return Object.values(interfaces)
    .flat()
    .filter((a) => a && !a.internal && a.family === "IPv4")
    .map((a) => a.address);
}
