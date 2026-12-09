import { HandCoins, Handshake, Landmark, Split } from "lucide-react";
import Link from "next/link";

import { commitmentLabel, commitmentDisplayName, formatRate } from "@/domain/commitments";
import { freshness } from "@/domain/balances";
import { formatDay } from "@/domain/format";
import { listCommitments } from "@/server/commitments";

import { Badge } from "../../../_ui/feedback";
import { Amount } from "../../../_ui/privacy";
import { Section } from "../../../_ui/Section";
import { DebtNewButton, LoanFormButton } from "../_components/dialogs";
import { PageHead } from "../_components/head";
import { financeContext } from "../_components/load";
import { ShowArchived } from "../_components/ShowArchived";

/** Statistiques › Finances › Prêts, dettes et créances (design FPAGES.commitments). */
export default async function CommitmentsPage({ searchParams }: { searchParams: Promise<{ archived?: string }> }) {
  const [{ s, t, fig, x, all }, sp] = await Promise.all([financeContext(), searchParams]);
  const showArchived = sp.archived === "1";
  const { commitments } = await listCommitments(s.db, s.ctx, s.today);
  const shown = commitments.filter((c) => showArchived || !c.archived);
  const loans = shown.filter((c) => c.type === "loan");
  const debts = shown.filter((c) => c.type === "debt" || c.type === "receivable");
  const plans = shown.filter((c) => c.type === "installment");
  const day = (d: string, year = false) => formatDay(d, s.locale, { today: s.today, year });
  // QA11-08: a name the system generated is shown in the screen's language
  const planName = (n: string) => commitmentDisplayName(n, all.quickAdd.kinds.installment.label, (iso) => day(iso, true)).text;
  const thresholds = { attentionDays: s.prefs.freshness.balanceAttentionDays, unreliableDays: s.prefs.freshness.balanceUnreliableDays };
  const k = t.commitments;
  return (
    <div className="ex-page">
      <PageHead
        back={{ href: "/statistics", label: t.crumbs.finances }}
        crumbs={[t.crumbs.statistics, t.crumbs.finances]}
        title={k.title}
        icon={HandCoins}
        sub={k.sub}
        actions={
          <>
            <LoanFormButton x={x} />
            <DebtNewButton x={x} />
          </>
        }
      />
      <div className="ex-row" style={{ justifyContent: "flex-end", marginBottom: 8 }}>
        <ShowArchived on={showArchived} label={k.showArchived} />
      </div>
      <Section id="fin:cm-loans" title={k.loans} iconNode={<Landmark className="ex-ic ex-ic--sm" aria-hidden />} summary={k.loansCount(loans.length)} flush>
        {loans.length === 0 ? <div className="ex-subtle" style={{ padding: 16 }}>{k.empty}</div> : null}
        {loans.map((l) => (
          <Link key={l.id} href={`/statistics/finances/commitments/${l.id}`} className="ov-li">
            <Landmark className="ex-ic" aria-hidden />
            <span className="ov-li__main">
              <span className="ov-li__t">
                {commitmentLabel(l.name, s.locale)} {l.archived ? <Badge tone="outline">{t.loan.archivedBadge}</Badge> : null}
              </span>
              <span className="ex-subtle" style={{ fontSize: 12 }}>
                {l.counterparty ?? "—"}
                {l.monthlyPayment ? (
                  <>
                    {" · "}
                    <Amount value={l.monthlyPayment} t={fig} />
                    {k.perMonth}
                  </>
                ) : null}
                {" · "}
                {k.rateIs(l.rate?.rate == null ? null : formatRate(l.rate.rate, s.locale))}
                {l.expectedEndDate ? ` · ${k.until(day(l.expectedEndDate, true))}` : ""}
              </span>
            </span>
            <span style={{ textAlign: "end" }}>
              <Amount value={l.outstanding.amount} t={fig} estimated />
              <div className="ex-subtle" style={{ fontSize: 12 }}>
                {k.estimatedOutstanding}
              </div>
            </span>
          </Link>
        ))}
      </Section>
      <Section id="fin:cm-debts" title={k.debts} iconNode={<Handshake className="ex-ic ex-ic--sm" aria-hidden />} summary={k.debtsCount(debts.length)} flush>
        {debts.length === 0 ? <div className="ex-subtle" style={{ padding: 16 }}>{k.empty}</div> : null}
        {debts.map((d) => {
          const owe = d.type === "debt";
          const st = freshness(d.lastDeclared ? { id: "", date: d.lastDeclared.date, amount: 0, supersededBy: null } : null, s.today, thresholds).status;
          return (
            <Link key={d.id} href={`/statistics/finances/commitments/${d.id}`} className="ov-li">
              {owe ? <HandCoins className="ex-ic" aria-hidden /> : <Handshake className="ex-ic" aria-hidden />}
              <span className="ov-li__main">
                <span className="ov-li__t">
                  {owe ? k.iOwe(d.counterparty ?? d.name) : k.owedToMe(d.counterparty ?? d.name)}{" "}
                  <span className={`ex-op ex-op--${owe ? "in" : "out"}`} style={{ height: 20 }}>
                    {owe ? k.debt : k.receivable}
                  </span>
                  {d.archived ? <Badge tone="outline">{t.loan.archivedBadge}</Badge> : null}
                </span>
                <span className="ex-subtle" style={{ fontSize: 12 }}>
                  {[d.plan, d.lastDeclared ? k.confirmedOn(day(d.lastDeclared.date)) : k.neverConfirmed].filter(Boolean).join(" · ")}
                </span>
              </span>
              <span style={{ textAlign: "end" }}>
                <Amount value={d.outstanding.amount} t={fig} />
                {st !== "recent" && (d.outstanding.amount ?? 0) > 0 ? (
                  <div>
                    <Badge tone="warning">{k.toConfirm}</Badge>
                  </div>
                ) : null}
              </span>
            </Link>
          );
        })}
      </Section>
      <Section id="fin:cm-inst" title={k.installments} iconNode={<Split className="ex-ic ex-ic--sm" aria-hidden />} summary={k.installmentsCount(plans.length)} flush>
        {plans.length === 0 ? <div className="ex-subtle" style={{ padding: 16 }}>{k.empty}</div> : null}
        {plans.map((p) => (
          <Link key={p.id} href={`/statistics/finances/commitments/${p.id}`} className="ov-li">
            <Split className="ex-ic" aria-hidden />
            <span className="ov-li__main">
              <span className="ov-li__t">{planName(p.name)}</span>
              <span className="ex-subtle" style={{ fontSize: 12 }}>
                <Amount value={p.purchase?.amount ?? null} t={fig} />{" "}
                {p.installmentPlan?.partial
                  ? k.installmentPartial(p.installmentPlan.planned, p.installments?.count ?? 0)
                  : k.installmentLine(p.installments?.count ?? 0, p.installments?.lines.filter((x) => x.state === "settled").length ?? 0)}
              </span>
            </span>
            <span style={{ textAlign: "end" }}>
              <Amount value={p.outstanding.amount} t={fig} />
              <div className="ex-subtle" style={{ fontSize: 12 }}>
                {k.remaining}
              </div>
            </span>
          </Link>
        ))}
      </Section>
    </div>
  );
}
