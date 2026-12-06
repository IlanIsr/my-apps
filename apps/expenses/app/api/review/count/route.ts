import { financialToday } from "@/domain/dates";
import { PRIVATE, withOwner } from "@/lib/v1/api";
import { reviewState } from "@/server/quality";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The header's À vérifier count (open critical points and warnings). */
export async function GET() {
  return withOwner(async ({ db, ctx }) => Response.json({ count: (await reviewState(db, ctx, financialToday())).count }, { headers: PRIVATE }));
}
