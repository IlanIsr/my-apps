import { PRIVATE, errorResponse, withOwner } from "@/lib/v1/api";
import { exportJson, parseRegisterFilter, registerCsv, registerRows, registerXlsx } from "@/server/exports";
import { audit } from "@/server/core";
import { getPreferences } from "@/server/preferences";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Downloads an export: `kind=json` (everything) or `kind=csv|xlsx` with
 * `from`, `to`, `perspective`. Requires `confirm=1` — the explicit action of
 * the export screen (amounts are never masked in a file). Audited.
 */
export async function GET(req: Request) {
  const q = new URL(req.url).searchParams;
  if (q.get("confirm") !== "1") return errorResponse("confirm-required", 400);
  const kind = q.get("kind");
  if (kind !== "json" && kind !== "csv" && kind !== "xlsx") return errorResponse("invalid");
  return withOwner(async ({ db, ctx }) => {
    const stamp = new Date().toISOString().slice(0, 10);
    if (kind === "json") {
      const data = await exportJson(db, ctx);
      await audit(db, ctx, { entity: "export", entityId: "json", action: "download" });
      return new Response(JSON.stringify(data, null, 1), { headers: { ...PRIVATE, "Content-Type": "application/json; charset=utf-8", "Content-Disposition": `attachment; filename="expenses-export-${stamp}.json"` } });
    }
    const filter = parseRegisterFilter({ from: q.get("from"), to: q.get("to"), perspective: q.get("perspective") });
    const prefs = await getPreferences(db, ctx);
    const rows = await registerRows(db, ctx, filter, prefs.locale);
    await audit(db, ctx, { entity: "export", entityId: kind, action: "download", after: { from: filter.from, to: filter.to, perspective: filter.perspective, rows: rows.length } });
    const name = `expenses-register-${filter.from}-${filter.to}`;
    if (kind === "csv") return new Response(registerCsv(rows), { headers: { ...PRIVATE, "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${name}.csv"` } });
    return new Response(Buffer.from(await registerXlsx(rows)), {
      headers: { ...PRIVATE, "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "Content-Disposition": `attachment; filename="${name}.xlsx"` },
    });
  });
}
