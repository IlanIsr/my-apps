import { and, eq, isNull } from "drizzle-orm";
import { notFound } from "next/navigation";

import { categories } from "@/db/fin";
import { filterPending, parsePendingFilters, pendingNeighbours, pendingQuery } from "@/domain/imports/pending";
import { v1Dictionary } from "@/i18n/v1";
import { v1Session } from "@/lib/v1/session";
import { ServiceError } from "@/server/core";
import { pendingLineList, pendingLineView } from "@/server/imports";

import { categoryLabel } from "../../../../settings/_components/labels";
import { PendingLineView } from "../../_components/PendingLineView";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Transactions › Imports › a pending statement line, side by side with its possible operations (FW-09). */
export default async function PendingLinePage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const [s, { id }, sp] = await Promise.all([v1Session(), params, searchParams]);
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
  // the list this line was opened from — same filters, same order — gives its rank, the previous and the next line (REAL-037)
  const filters = parsePendingFilters(sp);
  const here = pendingNeighbours(filterPending(await pendingLineList(s.db, s.ctx), filters), id);
  return (
    <PendingLineView
      view={v}
      today={s.today}
      fig={t.common.figures}
      cancel={t.common.cancel}
      nav={{ query: pendingQuery(filters), index: here.index, total: here.total, previous: here.previous?.id ?? null, next: here.next?.id ?? null }}
      categories={cats.map((c) => ({ id: c.id, label: label(c), kind: c.kind })).sort((x, y) => x.label.localeCompare(y.label))}
    />
  );
}
