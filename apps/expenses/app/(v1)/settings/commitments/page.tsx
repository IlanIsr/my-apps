import { and, eq } from "drizzle-orm";
import { CalendarRange, Handshake, Landmark, Percent, Users } from "lucide-react";
import Link from "next/link";

import { referenceRates } from "@/db/fin";
import { commitmentLabel, formatRate } from "@/domain/commitments";
import { formatDay } from "@/domain/format";
import { listCommitments } from "@/server/commitments";

import { Badge } from "../../_ui/feedback";
import { Amount } from "../../_ui/privacy";
import { Section } from "../../_ui/Section";
import { ArchiveButton, DebtNewButton, LoanFormButton, PrimeButton } from "../../statistics/finances/_components/dialogs";
import { financeContext } from "../../statistics/finances/_components/load";
import { PrimeDelete } from "../../statistics/finances/_components/PrimeDelete";
import { ShowArchived } from "../../statistics/finances/_components/ShowArchived";
import { settingsContext } from "../_components/load";
import { StHead } from "../_components/StHead";

/** Settings › Prêts, dettes, créances et achats échelonnés (design SPAGES.commit). */
export default async function CommitmentsSettingsPage({ searchParams }: { searchParams: Promise<{ archived?: string }> }) {
  const [st, { s, x, fig }, sp] = await Promise.all([settingsContext(), financeContext(), searchParams]);
  const t = st.t.commitmentSettings;
  const f = st.t.finance;
  const showArchived = sp.archived === "1";
  const [{ commitments }, primes] = await Promise.all([
    listCommitments(s.db, s.ctx, s.today),
    s.db.select().from(referenceRates).where(and(eq(referenceRates.ownerId, s.ctx.ownerId), eq(referenceRates.reference, "prime"))),
  ]);
  const shown = commitments.filter((c) => showArchived || !c.archived);
  const loans = shown.filter((c) => c.type === "loan");
  const debts = shown.filter((c) => c.type === "debt" || c.type === "receivable");
  const plans = shown.filter((c) => c.type === "installment");
  const day = (d: string | null) => (d ? formatDay(d, s.locale, { today: s.today, year: true }) : "—");
  const pct = (v: number | null | undefined) => (v == null ? f.commitments.unknownRate : formatRate(v, s.locale));
  const open = (id: string) => (
    <Link href={`/statistics/finances/commitments/${id}`} className="ex-btn ex-btn--ghost ex-btn--sm">
      {t.open}
    </Link>
  );
  const people = new Map<string, string[]>();
  for (const c of commitments) {
    if (c.type === "installment" || !c.counterparty) continue;
    people.set(c.counterparty, [...(people.get(c.counterparty) ?? []), c.type === "loan" ? `${t.loan} · ${c.name}` : c.type === "debt" ? f.commitments.debt : f.commitments.receivable]);
  }
  return (
    <div>
      <StHead
        page="commitments"
        nav={st.chrome.nav}
        kinds={st.chrome.kinds}
        sub={t.sub}
        actions={
          <>
            <LoanFormButton x={x} />
            <DebtNewButton x={x} />
            <Link href="/statistics/finances/commitments" className="ex-btn ex-btn--ghost ex-btn--sm">
              {t.financeView}
            </Link>
          </>
        }
      />
      <div className="ex-row" style={{ marginBottom: 10, gap: 8 }}>
        <span className="ex-subtle" style={{ fontSize: 12, flex: 1 }}>
          {t.noAmortisation}
        </span>
        <ShowArchived on={showArchived} label={f.commitments.showArchived} />
      </div>
      <Section id="set:c-loans" title={f.commitments.loans} iconNode={<Landmark className="ex-ic ex-ic--sm" aria-hidden />} summary={f.commitments.loansCount(loans.length)} flush>
        <div className="ov-tablewrap">
          <table className="ex-table cm-table">
            <thead>
              <tr>
                <th>{t.cols.loan}</th>
                <th>{t.cols.rate}</th>
                <th className="ex-num">{t.cols.monthly}</th>
                <th>{t.cols.dates}</th>
                <th className="ex-num">{t.cols.outstanding}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {loans.map((l) => (
                <tr key={l.id} className={l.archived ? "fn-superseded" : ""}>
                  <td>
                    <b style={{ fontWeight: 500 }}>{commitmentLabel(l.name, s.locale)}</b> {l.archived ? <Badge tone="outline">{f.loan.archivedBadge}</Badge> : null}
                    <div className="st-meta">{l.counterparty ?? "—"}</div>
                  </td>
                  <td>{l.rate?.kind === "fixed" ? `${f.loan.fixed} · ${pct(l.rate.rate)}` : `${f.loan.variable} · Prime + ${pct(l.rate?.margin)} = ${pct(l.rate?.rate)}`}</td>
                  <td className="ex-num">
                    <Amount value={l.monthlyPayment} t={fig} />
                  </td>
                  <td>
                    {day(l.startDate)} → {day(l.expectedEndDate)}
                  </td>
                  <td className="ex-num">
                    <Amount value={l.outstanding.amount} t={fig} estimated />
                  </td>
                  <td>
                    <div className="ex-row" style={{ gap: 2, justifyContent: "flex-end" }}>
                      {open(l.id)}
                      <ArchiveButton c={{ id: l.id, name: commitmentLabel(l.name, s.locale), archived: l.archived, history: l.movements.length, outstanding: l.outstanding.amount }} x={x} />
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>
      <Section id="set:c-prime" title={t.prime} iconNode={<Percent className="ex-ic ex-ic--sm" aria-hidden />} summary={primes.length ? `Prime ${pct([...primes].sort((a, b) => (a.effectiveDate < b.effectiveDate ? 1 : -1))[0]!.rate)}` : "—"} flush>
        <div style={{ padding: "12px 16px" }} className="ex-subtle">
          {t.primeText}
        </div>
        <div className="ov-tablewrap">
          <table className="ex-table cm-table">
            <thead>
              <tr>
                <th>{t.cols.since}</th>
                <th>Prime</th>
                <th>{t.cols.source}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {[...primes]
                .sort((a, b) => (a.effectiveDate < b.effectiveDate ? 1 : -1))
                .map((p) => (
                  <tr key={p.id}>
                    <td>{day(p.effectiveDate)}</td>
                    <td>{pct(p.rate)}</td>
                    <td>{p.note ?? ""}</td>
                    <td>
                      <PrimeDelete id={p.id} label={f.dialogs.prime.remove} done={f.dialogs.prime.removed} c={st.t.common} />
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
        <div style={{ padding: "8px 16px 12px" }}>
          <PrimeButton x={x} label={f.loan.newPrime} />
        </div>
      </Section>
      <Section id="set:c-debts" title={f.commitments.debts} iconNode={<Handshake className="ex-ic ex-ic--sm" aria-hidden />} summary={f.commitments.debtsCount(debts.length)} flush>
        <div className="ov-tablewrap">
          <table className="ex-table cm-table">
            <thead>
              <tr>
                <th>{t.cols.person}</th>
                <th>{t.cols.direction}</th>
                <th className="ex-num">{t.cols.remaining}</th>
                <th>{t.cols.plan}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {debts.map((d) => (
                <tr key={d.id} className={d.archived ? "fn-superseded" : ""}>
                  <td>
                    <b style={{ fontWeight: 500 }}>{d.counterparty ?? d.name}</b> {d.archived ? <Badge tone="outline">{f.loan.archivedBadge}</Badge> : null}
                  </td>
                  <td>{d.type === "debt" ? <Badge tone="warning">{f.debt.iOwe}</Badge> : <Badge tone="info">{f.debt.owedToMe}</Badge>}</td>
                  <td className="ex-num">
                    <Amount value={d.outstanding.amount} t={fig} />
                  </td>
                  <td>
                    {d.plan ?? "—"}
                    {d.expectedEndDate ? <div className="st-meta">{f.commitments.until(day(d.expectedEndDate))}</div> : null}
                  </td>
                  <td>
                    <div className="ex-row" style={{ gap: 2, justifyContent: "flex-end" }}>
                      {open(d.id)}
                      <ArchiveButton c={{ id: d.id, name: d.counterparty ?? d.name, archived: d.archived, history: d.movements.length, outstanding: d.outstanding.amount }} x={x} />
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>
      <Section id="set:c-inst" title={f.commitments.installments} iconNode={<CalendarRange className="ex-ic ex-ic--sm" aria-hidden />} summary={f.commitments.installmentsCount(plans.length)} flush>
        <div className="ov-tablewrap">
          <table className="ex-table cm-table">
            <thead>
              <tr>
                <th>{t.cols.purchase}</th>
                <th>{t.cols.count}</th>
                <th className="ex-num">{t.cols.total}</th>
                <th className="ex-num">{t.cols.remaining}</th>
                <th>{t.cols.last}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {plans.map((p) => (
                <tr key={p.id}>
                  <td>
                    <b style={{ fontWeight: 500 }}>{commitmentLabel(p.name, s.locale)}</b>
                    <div className="st-meta">{day(p.purchase?.date ?? null)}</div>
                  </td>
                  <td>{p.installmentPlan?.partial ? f.commitments.installmentPartial(p.installmentPlan.planned, p.installments?.count ?? 0) : (p.installments?.count ?? "—")}</td>
                  <td className="ex-num">
                    <Amount value={p.purchase?.amount ?? null} t={fig} />
                  </td>
                  <td className="ex-num">
                    <Amount value={p.outstanding.amount} t={fig} />
                  </td>
                  <td>{day(p.installments?.lines.at(-1)?.date ?? null)}</td>
                  <td>{open(p.id)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div style={{ padding: "8px 16px 12px" }} className="ex-subtle">
          {f.installment.ruleText}
        </div>
      </Section>
      <Section id="set:c-who" title={t.people} iconNode={<Users className="ex-ic ex-ic--sm" aria-hidden />} summary={String(people.size)} defaultClosed flush>
        <div className="ov-tablewrap">
          <table className="ex-table cm-table">
            <tbody>
              {[...people].map(([who, list]) => (
                <tr key={who}>
                  <td>{who}</td>
                  <td>{list.join(" · ")}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>
    </div>
  );
}
