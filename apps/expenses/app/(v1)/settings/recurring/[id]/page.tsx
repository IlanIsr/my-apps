import { and, eq, inArray } from "drizzle-orm";
import { CalendarRange, CircleCheck, History, Pencil, Repeat } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";

import { merchants, transactions } from "@/db/fin";
import { formatDay } from "@/domain/format";

import { Badge } from "../../../_ui/feedback";
import { Amount } from "../../../_ui/privacy";
import { Section } from "../../../_ui/Section";
import { StHead } from "../../_components/StHead";
import { frequencyLabel } from "../../../transactions/planned/_components/labels";
import { rulesData } from "../load";

/** One rule (design `recDetail`): next occurrences, versions, the transactions it confirmed (never changed by an edit). */
export default async function RulePage({ params }: { params: Promise<{ id: string }> }) {
  const [{ id }, { s, rows, rules }] = await Promise.all([params, rulesData()]);
  const row = rows.find((r) => r.id === id);
  const full = rules.find((r) => r.id === id);
  if (!row || !full) notFound();
  const t = s.t.rules;
  const fig = s.t.common.figures;
  const day = (d: string) => formatDay(d, s.locale, { today: s.today, year: true });
  const txIds = full.confirmed.map((c) => c.transactionId);
  const txs = txIds.length
    ? await s.db
        .select({ id: transactions.id, date: transactions.date, amount: transactions.amount, merchant: merchants.name })
        .from(transactions)
        .leftJoin(merchants, and(eq(merchants.ownerId, transactions.ownerId), eq(merchants.id, transactions.merchantId)))
        .where(and(eq(transactions.ownerId, s.ctx.ownerId), inArray(transactions.id, txIds)))
    : [];
  const first = row.versions.reduce((a, v) => (v.effectiveDate < a ? v.effectiveDate : a), row.versions[0]!.effectiveDate);
  return (
    <div>
      <StHead
        page="recurring"
        nav={s.chrome.nav}
        kinds={s.chrome.kinds}
        record={row.name}
        title={row.name}
        sub={t.detail.sub(frequencyLabel(row.current, s.t.planned.frequency), row.current.amountKnown ? t.fixed : t.variable, day(first), row.endDate ? day(row.endDate) : null)}
        actions={
          <>
            <Link href="/transactions/planned" className="ex-btn ex-btn--ghost ex-btn--sm">
              {t.detail.planned}
            </Link>
            <Link href={`/settings/recurring/${row.id}/edit`} className="ex-btn ex-btn--secondary ex-btn--sm">
              <Pencil className="ex-ic ex-ic--sm" aria-hidden />
              {t.detail.edit}
            </Link>
          </>
        }
      />
      <Section id="set:rd-occ" title={t.detail.next} iconNode={<CalendarRange className="ex-ic ex-ic--sm" aria-hidden />} summary={t.detail.nextCount(full.upcoming.length)}>
        {full.upcoming.length === 0 ? (
          <span className="ex-subtle">{t.detail.noNext}</span>
        ) : (
          <div className="st-occ">
            {full.upcoming.map((o) => (
              <div key={o.dueDate} className={`st-occ__i ${o.adjusted ? "st-occ__i--adj" : ""}`}>
                <div>
                  <b style={{ fontWeight: 500 }}>{day(o.date)}</b>
                </div>
                <div>
                  <Amount value={o.amount} t={fig} estimated={!o.amountKnown} />
                </div>
                {o.adjusted ? <div className="st-meta">{t.adjusted}</div> : null}
              </div>
            ))}
          </div>
        )}
      </Section>
      <Section id="set:rd-ver" title={t.detail.versions} iconNode={<History className="ex-ic ex-ic--sm" aria-hidden />} summary={String(row.versions.length)} defaultClosed>
        <div className="st-ver">
          {[...row.versions].reverse().map((v) => (
            <div key={v.effectiveDate} className="st-ver__r">
              <span style={{ width: 150, flex: "none" }}>{t.detail.from(day(v.effectiveDate))}</span>
              <span style={{ flex: 1 }}>
                <Amount value={v.amount} t={fig} /> · {v.amountKnown ? t.fixed : t.variable} · {frequencyLabel(v, s.t.planned.frequency)}
              </span>
              <span className="ex-subtle" style={{ fontSize: 12 }}>
                {day(v.createdAt.slice(0, 10))}
                {v.reason ? ` · ${v.reason}` : ""}
              </span>
            </div>
          ))}
        </div>
      </Section>
      <Section id="set:rd-conf" title={t.detail.confirmed} iconNode={<CircleCheck className="ex-ic ex-ic--sm" aria-hidden />} summary={String(full.confirmed.length)} flush>
        {full.confirmed.length === 0 ? (
          <div className="ex-subtle" style={{ padding: 16 }}>
            {t.detail.noConfirmed}
          </div>
        ) : (
          full.confirmed.map((c) => {
            const tx = txs.find((x) => x.id === c.transactionId);
            return (
              <div className="ov-li" key={c.transactionId}>
                <Repeat className="ex-ic ex-ic--sm" aria-hidden />
                <span className="ov-li__main">
                  <span className="ov-li__t">
                    {tx?.merchant ?? row.name} · {tx ? day(tx.date) : day(c.dueDate)}
                  </span>
                  <span className="ex-subtle" style={{ fontSize: 12 }}>
                    {t.detail.confirmedNote}
                  </span>
                </span>
                <Badge tone="outline">{c.how === "created" ? t.detail.created : t.detail.matched}</Badge>
                <Amount value={tx?.amount ?? null} t={fig} />
              </div>
            );
          })
        )}
      </Section>
    </div>
  );
}
