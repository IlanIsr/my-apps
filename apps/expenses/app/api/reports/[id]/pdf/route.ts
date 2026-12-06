import { PRIVATE, errorResponse, withOwner } from "@/lib/v1/api";
import { reportPdf } from "@/server/reports";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The archived PDF of one of the owner's reports (attachment; `?inline=1` to view). */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) return errorResponse("invalid");
  return withOwner(async ({ db, ctx }) => {
    const r = await reportPdf(db, ctx, id);
    if (!r) return errorResponse("not-ready", 409);
    const inline = new URL(req.url).searchParams.get("inline") === "1";
    return new Response(Buffer.from(r.pdf), {
      headers: { ...PRIVATE, "Content-Type": "application/pdf", "Content-Disposition": `${inline ? "inline" : "attachment"}; filename="${r.fileName}"`, ETag: `"${r.sha256}"` },
    });
  });
}
