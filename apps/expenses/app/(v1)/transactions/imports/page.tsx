import { eq } from "drizzle-orm";

import { accounts, cards } from "@/db/fin";
import { addDays, compareDates, isIsoMonth, monthOf, shiftMonth } from "@/domain/dates";
import { monthCoverage } from "@/domain/imports/coverage";
import { parsePendingFilters } from "@/domain/imports/pending";
import { v1Session } from "@/lib/v1/session";
import { v1Dictionary } from "@/i18n/v1";
import { coverageInputs, listImports, pendingLineList, pendingLines } from "@/server/imports";

import { ImportsView } from "./_components/ImportsView";

/** Months shown at a time in the coverage table. */
const WINDOW = 6;

/**
 * Transactions › Imports: statement coverage, pending lines and history. `?cov=YYYY-MM` moves the coverage table to
 * the six months ending there (REAL-035); the pending lines' filters travel in the query too (REAL-034).
 */
export default async function ImportsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const [s, sp] = await Promise.all([v1Session(), searchParams]);
  const [history, cov, as, cs, pend, lines] = await Promise.all([
    listImports(s.db, s.ctx),
    coverageInputs(s.db, s.ctx),
    s.db.select().from(accounts).where(eq(accounts.ownerId, s.ctx.ownerId)),
    s.db.select().from(cards).where(eq(cards.ownerId, s.ctx.ownerId)),
    pendingLines(s.db, s.ctx),
    pendingLineList(s.db, s.ctx),
  ]);
  const periodsOf = (key: string) => cov.requirements.filter((r) => r.key === key).map((r) => ({ from: r.from, to: r.to, startConfirmed: r.startConfirmed }));
  // statements imported for days before a start that only records when the source was added: the user is asked whether
  // statements were required then — an imported file never answers that by itself (REAL-003)
  const importedBefore = (key: string) => {
    const first = cov.requirements.filter((r) => r.key === key).sort((a, b) => compareDates(a.from, b.from))[0];
    if (!first || first.startConfirmed !== false) return null;
    const before = cov.periods.filter((p) => p.key === key && compareDates(p.from, first.from) < 0);
    if (!before.length) return null;
    const from = before.map((p) => p.from).sort(compareDates)[0]!;
    const lastDay = addDays(first.from, -1);
    const to = before.map((p) => (compareDates(p.to, lastDay) < 0 ? p.to : lastDay)).sort(compareDates).at(-1)!;
    return { from, to };
  };
  const pending: Record<string, number> = {};
  for (const p of pend) pending[p.month] = (pending[p.month] ?? 0) + p.n;
  const current = monthOf(s.today);
  // the history starts with the first day anything says something about: a requirement, a statement, a pending line
  const firstDay = [...cov.requirements.map((r) => r.from), ...cov.periods.map((p) => p.from), ...lines.map((l) => l.date)].sort(compareDates)[0];
  const firstMonth = firstDay ? monthOf(firstDay) : current;
  const asked = typeof sp.cov === "string" && isIsoMonth(sp.cov) ? sp.cov : current;
  const end = asked > current ? current : asked < firstMonth ? firstMonth : asked;
  const months = Array.from({ length: WINDOW }, (_, i) => shiftMonth(end, i - (WINDOW - 1)));
  // never further back than a window that starts with the first month of the history
  const floor = shiftMonth(firstMonth, WINDOW - 1);
  const earlier = months[0]! > firstMonth ? (shiftMonth(end, -WINDOW) < floor ? floor : shiftMonth(end, -WINDOW)) : null;
  const later = end < current ? (shiftMonth(end, WINDOW) > current ? current : shiftMonth(end, WINDOW)) : null;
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
      coverageNav={{ earlier, later }}
      outside={as.filter((a) => !a.archivedAt && !cov.requirements.some((r) => r.key === `acc:${a.id}`)).map((a) => a.name).sort((x, y) => x.localeCompare(y))}
      pending={pending}
      pendingLines={lines.map((l) => ({ id: l.id, date: l.date, chargeDate: l.chargeDate, amount: l.amount, description: l.description, sourceKey: l.sourceKey, kind: l.kind }))}
      pendingFilters={parsePendingFilters(sp)}
      fig={v1Dictionary(s.locale).common.figures}
      sources={[
        ...as.filter((a) => !a.archivedAt && a.type !== "cash" && a.type !== "cibus").map((a) => ({ key: `acc:${a.id}`, label: a.name, kind: "account" as const, periods: periodsOf(`acc:${a.id}`), importedBefore: importedBefore(`acc:${a.id}`) })),
        ...cs.filter((c) => !c.archivedAt).map((c) => ({ key: `card:${c.id}`, label: c.last4 ? `${c.name} ••${c.last4}` : c.name, kind: "card" as const, periods: periodsOf(`card:${c.id}`), importedBefore: importedBefore(`card:${c.id}`) })),
      ]}
    />
  );
}
