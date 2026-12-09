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

/**
 * This branch still serves the previous application's pages (its home page is `/`), and the first visit of each
 * signed-in user writes that application's default categories. Against the real-data branch that is a write into the
 * tables the migration was read from — so there (and only there: `EXPENSES_REAL_DATA`, set by `devServerEnv`) every
 * one of those pages leads to the V1 statistics. Read by `next.config.js`; removed with this folder at the cutover.
 */
const LEGACY_SOURCES = ["/", "/categories", "/export", "/goals", "/import", "/products/:path*", "/receipts/:path*", "/shopping", "/stats", "/stores"];

export function realDataRedirects(env) {
  return env.EXPENSES_REAL_DATA === "1" ? LEGACY_SOURCES.map((source) => ({ source, destination: "/statistics", permanent: false })) : [];
}
