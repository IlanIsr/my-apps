import { eq } from "drizzle-orm";

import { accounts, cards } from "@/db/fin";
import { monthOf, shiftMonth } from "@/domain/dates";
import { monthCoverage } from "@/domain/imports/coverage";
import { v1Session } from "@/lib/v1/session";
import { coverageInputs, listImports } from "@/server/imports";

import { ImportsView } from "./_components/ImportsView";

/** Transactions › Imports: history and statement coverage. */
export default async function ImportsPage() {
  const s = await v1Session();
  const [history, cov, as, cs] = await Promise.all([
    listImports(s.db, s.ctx),
    coverageInputs(s.db, s.ctx),
    s.db.select().from(accounts).where(eq(accounts.ownerId, s.ctx.ownerId)),
    s.db.select().from(cards).where(eq(cards.ownerId, s.ctx.ownerId)),
  ]);
  const month = monthOf(s.today);
  const months = Array.from({ length: 6 }, (_, i) => shiftMonth(month, i - 5));
  return (
    <ImportsView
      today={s.today}
      history={history.map((h) => ({
        id: h.id,
        createdAt: h.createdAt.toISOString(),
        status: h.status,
        source: h.sourceKey,
        fileName: h.fileName,
        periodFrom: h.periodFrom,
        periodTo: h.periodTo,
        lineCount: h.lineCount,
        counts: h.counts,
      }))}
      coverage={months.map((m) => monthCoverage(m, cov.sources, cov.periods))}
      sources={[
        ...as.filter((a) => !a.archivedAt && a.type !== "cash" && a.type !== "cibus").map((a) => ({ key: `acc:${a.id}`, label: a.name, kind: "account" as const, required: a.statementsRequired })),
        ...cs.filter((c) => !c.archivedAt).map((c) => ({ key: `card:${c.id}`, label: c.last4 ? `${c.name} ••${c.last4}` : c.name, kind: "card" as const, required: c.statementsRequired })),
      ]}
    />
  );
}
