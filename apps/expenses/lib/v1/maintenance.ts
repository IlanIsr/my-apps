/**
 * P13-2 — maintenance mode, read from one variable (`EXPENSES_MAINTENANCE`) and enforced on the server: by the proxy
 * for every request, by the action layer, the job runner and the CLI. During the production cutover the database's
 * runtime role is also switched to read-only (`CUTOVER.md`): that layer holds whatever the code does.
 *
 * - `off` (unset or empty): nothing changes.
 * - `read-only`: pages are consulted (GET / HEAD) and signing in works (its requests on the sign-in page); every other
 *   request — server actions are POST requests — is refused, and so is every GET route with a persistent effect: the
 *   job routes (they generate and deliver reports) and the exports (each download writes its audit entry).
 * - `closed` (or any other value: an unknown setting never opens writes): every request gets the maintenance answer.
 *
 * Pure and edge-safe (the proxy imports it).
 */
export type MaintenanceMode = "off" | "read-only" | "closed";

export function maintenanceMode(env: Record<string, string | undefined> = process.env): MaintenanceMode {
  const v = (env.EXPENSES_MAINTENANCE ?? "").trim();
  if (!v) return "off";
  return v === "read-only" ? "read-only" : "closed";
}

/** The sign-in page and its steps. */
const SIGN_IN = /^\/sign-in(\/|$)/;

/** Routes that write even on GET: the daily sweep, the job runner, the exports (their audit entry). */
const WRITING_GETS = /^\/api\/(cron|jobs|exports)(\/|$)/;

/** null = served; otherwise the maintenance answer (a page, or JSON for the API). */
export function maintenanceGate(method: string, pathname: string, mode: MaintenanceMode): { status: 503; kind: "page" | "json" } | null {
  if (mode === "off") return null;
  const kind = pathname.startsWith("/api/") ? "json" : "page";
  if (mode === "closed") return { status: 503, kind };
  const reading = method === "GET" || method === "HEAD";
  if (reading && !WRITING_GETS.test(pathname)) return null;
  // signing in completes with the authentication library's own server action on the sign-in page (no application data)
  if (SIGN_IN.test(pathname)) return null;
  return { status: 503, kind };
}

/** A route handler's own maintenance refusal (the proxy refuses first; this holds should a request reach the handler). */
export function maintenanceRefusal(): Response | null {
  const mode = maintenanceMode();
  if (mode === "off") return null;
  const { body, type } = maintenanceBody("json", mode);
  return new Response(body, { status: 503, headers: { "content-type": type, "retry-after": "300", "cache-control": "no-store" } });
}

/** The maintenance answer: a minimal page in the three languages (no data, no script), or JSON. */
export function maintenanceBody(kind: "page" | "json", mode: MaintenanceMode): { body: string; type: string } {
  if (kind === "json") return { body: JSON.stringify({ error: "maintenance", mode }), type: "application/json" };
  const page = `<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Expenses — maintenance</title><style>body{font-family:system-ui,sans-serif;max-width:34rem;margin:15vh auto;padding:0 1.5rem;line-height:1.5;color:#1f2937}h1{font-size:1.4rem}p{margin:.6rem 0}</style></head><body><h1>Expenses — maintenance</h1><p>L’application est en maintenance : aucune modification n’est possible pour le moment. Réessayez dans quelques minutes.</p><p lang="en">The application is under maintenance: no change can be made for now. Please try again in a few minutes.</p><p lang="he" dir="rtl">האפליקציה בתחזוקה: לא ניתן לבצע שינויים כרגע. נסו שוב בעוד כמה דקות.</p></body></html>`;
  return { body: page, type: "text/html; charset=utf-8" };
}
