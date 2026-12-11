import { PRIVATE, errorResponse, withOwner } from "@/lib/v1/api";
import { reportHtml } from "@/server/reports";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** On-screen preview of a report (the same document the PDF is printed from), locked down by CSP. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) return errorResponse("invalid");
  return withOwner(async ({ db, ctx }) => {
    const html = await reportHtml(db, ctx, id, { fonts: true });
    return new Response(html, {
      headers: {
        ...PRIVATE,
        "Content-Type": "text/html; charset=utf-8",
        "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; font-src data:; img-src data:; frame-ancestors 'self'; base-uri 'none'; form-action 'none'",
      },
    });
  });
}
