import { eq } from "drizzle-orm";

import { accounts, cards } from "@/db/fin";
import { monthOf, shiftMonth } from "@/domain/dates";
import { monthCoverage } from "@/domain/imports/coverage";
import { v1Session } from "@/lib/v1/session";
import { v1Dictionary } from "@/i18n/v1";
import { coverageInputs, listImports, pendingLineList, pendingLines } from "@/server/imports";

import { ImportsView } from "./_components/ImportsView";

/** Transactions › Imports: history and statement coverage. */
export default async function ImportsPage() {
  const s = await v1Session();
  const [history, cov, as, cs, pend, lines] = await Promise.all([
    listImports(s.db, s.ctx),
    coverageInputs(s.db, s.ctx),
    s.db.select().from(accounts).where(eq(accounts.ownerId, s.ctx.ownerId)),
    s.db.select().from(cards).where(eq(cards.ownerId, s.ctx.ownerId)),
    pendingLines(s.db, s.ctx),
    pendingLineList(s.db, s.ctx),
  ]);
  const periodsOf = (key: string) => cov.requirements.filter((r) => r.key === key).map((r) => ({ from: r.from, to: r.to, startConfirmed: r.startConfirmed }));
  const pending: Record<string, number> = {};
  for (const p of pend) pending[p.month] = (pending[p.month] ?? 0) + p.n;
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
      coverage={months.map((m) => monthCoverage(m, cov.requirements, cov.periods, s.today))}
      pending={pending}
      pendingLines={lines.map((l) => ({ id: l.id, date: l.date, amount: l.amount, description: l.description, sourceKey: l.sourceKey }))}
      fig={v1Dictionary(s.locale).common.figures}
      sources={[
        ...as.filter((a) => !a.archivedAt && a.type !== "cash" && a.type !== "cibus").map((a) => ({ key: `acc:${a.id}`, label: a.name, kind: "account" as const, periods: periodsOf(`acc:${a.id}`) })),
        ...cs.filter((c) => !c.archivedAt).map((c) => ({ key: `card:${c.id}`, label: c.last4 ? `${c.name} ••${c.last4}` : c.name, kind: "card" as const, periods: periodsOf(`card:${c.id}`) })),
      ]}
    />
  );
}
