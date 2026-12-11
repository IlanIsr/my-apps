import { and, eq, sql } from "drizzle-orm";

import { receipts } from "@/db/fin";
import { v1Session } from "@/lib/v1/session";
import { productDuplicateSuggestions } from "@/server/products";

import { CommerceTabs } from "./_components/CommerceTabs";

export default async function CommerceLayout({ children }: { children: React.ReactNode }) {
  const s = await v1Session();
  const [[drafts], dupes] = await Promise.all([
    s.db.select({ n: sql<number>`count(*)::int` }).from(receipts).where(and(eq(receipts.ownerId, s.ctx.ownerId), eq(receipts.status, "draft"))),
    productDuplicateSuggestions(s.db, s.ctx),
  ]);
  return (
    <>
      <CommerceTabs drafts={drafts?.n ?? 0} duplicates={dupes.length} />
      {children}
    </>
  );
}
