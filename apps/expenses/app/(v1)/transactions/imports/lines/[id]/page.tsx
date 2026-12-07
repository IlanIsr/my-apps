import { and, eq, isNull } from "drizzle-orm";
import { notFound } from "next/navigation";

import { categories } from "@/db/fin";
import { creatableKinds, NEEDS_CATEGORY } from "@/domain/imports/impact";
import { v1Dictionary } from "@/i18n/v1";
import { v1Session } from "@/lib/v1/session";
import { ServiceError } from "@/server/core";
import { pendingLineView } from "@/server/imports";

import { categoryLabel } from "../../../../settings/_components/labels";
import { PendingLineView } from "../../_components/PendingLineView";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Transactions › Imports › a pending statement line, side by side with its possible operations (FW-09). */
export default async function PendingLinePage({ params }: { params: Promise<{ id: string }> }) {
  const [s, { id }] = await Promise.all([v1Session(), params]);
  if (!UUID.test(id)) notFound();
  const t = v1Dictionary(s.locale);
  // a line of another owner, or one already resolved, is not found here (the list shows what is pending)
  const v = await pendingLineView(s.db, s.ctx, id, s.today).catch((e: unknown) => {
    if (e instanceof ServiceError && (e.code === "not-found" || e.code === "forbidden-state")) notFound();
    throw e;
  });
  const cats = await s.db.select().from(categories).where(and(eq(categories.ownerId, s.ctx.ownerId), isNull(categories.archivedAt)));
  const byId = new Map(cats.map((c) => [c.id, c]));
  const label = (c: (typeof cats)[number]) => {
    const p = c.parentId ? byId.get(c.parentId) : undefined;
    return p ? `${categoryLabel(p, t.categories.names)} › ${categoryLabel(c, t.categories.names)}` : categoryLabel(c, t.categories.names);
  };
  // kinds created from a line with a category only (a transfer needs its counter account, a refund its original: matched instead)
  const kinds = creatableKinds({ amount: v.line.amount }, v.source.kind).filter((k) => NEEDS_CATEGORY.has(k));
  return (
    <PendingLineView
      view={v}
      today={s.today}
      fig={t.common.figures}
      cancel={t.common.cancel}
      kinds={kinds}
      categories={cats.map((c) => ({ id: c.id, label: label(c), kind: c.kind })).sort((x, y) => x.label.localeCompare(y.label))}
    />
  );
}
