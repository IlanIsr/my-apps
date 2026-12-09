import { CalendarRange, HandCoins, Handshake, Landmark, List, Percent, ReceiptText, Scale, Split, TrendingUp } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";

import { freshness } from "@/domain/balances";
import { commitmentLabel, commitmentDisplayName, formatRate } from "@/domain/commitments";
import { formatDay } from "@/domain/format";
import { getCommitment } from "@/server/commitments";

import { Alert, Badge } from "../../../../_ui/feedback";
import { Amount } from "../../../../_ui/privacy";
import { Section } from "../../../../_ui/Section";
import { ArchiveButton, DebtEditButton, DebtPayButton, LoanFormButton, LoanPayButton, MarkDebitedButton, OutstandingButton, PrimeButton, TermsButton } from "../../_components/dialogs";
import { Kpi, PageHead } from "../../_components/head";
import { financeContext } from "../../_components/load";

const UUID = /^[0-9a-f-]{36}$/;

/** One commitment (design FPAGES.loan / debt / inst). */
export default async function CommitmentPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  const { s, t, fig, x, all } = await financeContext();
  const got = await getCommitment(s.db, s.ctx, id, s.today).catch(() => null);
  if (!got) notFound();
  const { commitment: c, references } = got;
  const day = (d: string, year = false) => formatDay(d, s.locale, { today: s.today, year });
  const pct = (v: number | null) => (v === null ? t.commitments.unknownRate : formatRate(v, s.locale));
  const thresholds = { attentionDays: s.prefs.freshness.balanceAttentionDays, unreliableDays: s.prefs.freshness.balanceUnreliableDays };
  const fresh = freshness(c.lastDeclared ? { id: "", date: c.lastDeclared.date, amount: 0, supersededBy: null } : null, s.today, thresholds);
  const back = { href: "/statistics/finances/commitments", label: t.crumbs.commitments };
  const crumbs = [t.crumbs.statistics, t.crumbs.finances, t.crumbs.commitments];
  const archive = <ArchiveButton c={{ id: c.id, name: commitmentLabel(c.name, s.locale), archived: c.archived, history: c.movements.length, outstanding: c.outstanding.amount }} x={x} />;
  const archivedBadge = c.archived ? <Badge tone="outline">{t.loan.archivedBadge}</Badge> : null;

  if (c.type === "loan") {
    const L = t.loan;
    const tot = (k: "total" | "principal" | "interest" | "fees") => c.repayments.reduce((a, r) => a + r[k], 0);
    const nextPrincipal = c.monthlyPayment !== null && c.nextInterestEstimate !== null ? c.monthlyPayment - c.nextInterestEstimate : null;
    return (
      <div className="ex-page">
        <PageHead
          back={back}
          crumbs={crumbs}
          title={commitmentLabel(c.name, s.locale)}
          icon={Landmark}
          badges={
            <>
              <Badge tone={c.rate?.kind === "variable" ? "info" : "neutral"}>{c.rate?.kind === "fixed" ? L.fixed : L.variable}</Badge>
              {archivedBadge}
            </>
          }
          sub={L.sub(c.counterparty ?? "—", c.startDate ? day(c.startDate, true) : null, c.expectedEndDate ? day(c.expectedEndDate, true) : null)}
          actions={
            <>
              <LoanFormButton loan={{ ...c }} x={x} />
              {archive}
              {c.archived ? null : (
                <>
                  <OutstandingButton c={{ id: c.id, name: c.name, outstanding: c.outstanding.amount, lastDeclared: c.lastDeclared, after: c.outstanding.after }} kind="statement" x={x} />
                  <LoanPayButton loan={{ id: c.id, name: c.name, accountId: c.accountId, outstanding: c.outstanding.amount, monthly: c.monthlyPayment }} x={x} />
                </>
              )}
            </>
          }
        />
        <div className="cm-kpis">
          <Kpi label={L.kpis.initial} value={<Amount value={c.initialPrincipal} t={fig} whole />} meta={c.startDate ? day(c.startDate, true) : undefined} />
          <Kpi
            label={L.kpis.bank}
            value={<Amount value={c.lastDeclared?.amount ?? null} t={fig} />}
            meta={c.lastDeclared ? [day(c.lastDeclared.date, true), c.lastDeclared.source, fresh.status !== "recent" && fresh.ageDays !== null ? t.freshness.days(fresh.ageDays) : null].filter(Boolean).join(" · ") : undefined}
          />
          <Kpi label={L.kpis.estimated} value={<Amount value={c.outstanding.amount} t={fig} estimated />} meta={c.outstanding.unallocated ? L.upperBound(c.outstanding.unallocated.count) : L.kpis.estimatedMeta(c.outstanding.after)} />
          <Kpi label={L.kpis.monthly} value={<Amount value={c.monthlyPayment} t={fig} />} meta={L.kpis.monthlyMeta} />
          <Kpi
            label={L.kpis.rate}
            value={pct(c.rate?.rate ?? null)}
            meta={c.rate?.kind === "variable" ? L.kpis.rateMeta(pct(c.rate.reference), pct(c.rate.margin)) : L.kpis.fixedMeta}
          />
        </div>
        <div className="cm-grid">
          <Section id="fin:ln-rep" title={L.repayments} iconNode={<List className="ex-ic ex-ic--sm" aria-hidden />} summary={`${L.repaymentsCount(c.repayments.length)}${c.pendingDebits || c.unallocated.length ? ` · ${L.partial}` : ""}`} flush className="cm-span2">
            {c.unallocated.length ? (
              <div style={{ padding: "12px 16px 0" }} data-testid="loan-unallocated">
                <Alert severity="info" title={L.unallocatedTitle}>
                  {L.unallocatedNote(c.unallocated.length)}
                </Alert>
                <div className="ov-tablewrap" style={{ marginTop: 8 }}>
                  <table className="ex-table cm-table">
                    <thead>
                      <tr>
                        <th>{L.repCols.date}</th>
                        <th className="ex-num">{L.repCols.total}</th>
                        <th>{L.repCols.principal} · {L.repCols.interest}</th>
                        <th>
                          <span className="ex-sr">{L.unallocatedComplete}</span>
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {c.unallocated.map((u) => (
                        <tr key={u.lineId}>
                          <td>{day(u.date, true)}</td>
                          <td className="ex-num"><Amount value={u.amount} t={fig} /></td>
                          <td className="ex-subtle">{L.unallocatedSplit}</td>
                          <td>
                            <Link className="ex-btn ex-btn--link ex-btn--sm" href={`/transactions/imports/lines/${u.lineId}`}>
                              {L.unallocatedComplete}
                            </Link>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            ) : null}
            {c.pendingDebits ? (
              <div style={{ padding: "12px 16px 0" }}>
                <Alert
                  severity="warning"
                  title={L.pendingTitle}
                  data-testid="loan-history-partial"
                  actions={
                    <Link className="ex-btn ex-btn--sm" href={`/transactions/imports?source=${encodeURIComponent(`acc:${c.pendingDebits.accountId}`)}&from=${c.pendingDebits.from}&to=${c.pendingDebits.to}&sign=debit#pending`}>
                      {L.pendingLink}
                    </Link>
                  }
                >
                  {L.pendingNote(c.pendingDebits.count, day(c.pendingDebits.from, true), day(c.pendingDebits.to, true))}
                </Alert>
              </div>
            ) : null}
            {c.repayments.length === 0 ? (
              <div className="ex-subtle" style={{ padding: 16 }}>
                {L.noRepayment}
              </div>
            ) : (
              <div className="ov-tablewrap">
                <table className="ex-table cm-table">
                  <thead>
                    <tr>
                      <th>{L.repCols.date}</th>
                      <th className="ex-num">{L.repCols.total}</th>
                      <th className="ex-num">{L.repCols.principal}</th>
                      <th className="ex-num">{L.repCols.interest}</th>
                      <th className="ex-num">{L.repCols.fees}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {c.repayments.map((r) => (
                      <tr key={r.transactionId}>
                        <td>{day(r.date, true)}</td>
                        <td className="ex-num"><Amount value={r.total} t={fig} /></td>
                        <td className="ex-num"><Amount value={r.principal} t={fig} /></td>
                        <td className="ex-num"><Amount value={r.interest} t={fig} /></td>
                        <td className="ex-num"><Amount value={r.fees} t={fig} /></td>
                      </tr>
                    ))}
                    <tr className="cm-tfoot">
                      <td>{c.pendingDebits || c.unallocated.length ? L.totalPartial : L.totalTracked}</td>
                      <td className="ex-num"><Amount value={tot("total")} t={fig} /></td>
                      <td className="ex-num"><Amount value={tot("principal")} t={fig} /></td>
                      <td className="ex-num"><Amount value={tot("interest")} t={fig} /></td>
                      <td className="ex-num"><Amount value={tot("fees")} t={fig} /></td>
                    </tr>
                  </tbody>
                </table>
              </div>
            )}
            <div className="ex-subtle" style={{ fontSize: 12, padding: "8px 16px" }}>
              {L.repFoot}
            </div>
          </Section>
          <Section id="fin:ln-bal" title={L.statements} iconNode={<Scale className="ex-ic ex-ic--sm" aria-hidden />} summary={L.statementsCount(c.balances.length)} flush>
            <div className="ov-tablewrap">
              <table className="ex-table cm-table">
                <thead>
                  <tr>
                    <th>{L.stCols.date}</th>
                    <th className="ex-num">{L.stCols.amount}</th>
                    <th>{L.stCols.source}</th>
                    <th className="ex-num">{L.stCols.gap}</th>
                  </tr>
                </thead>
                <tbody>
                  {c.balances.map((b) => (
                    <tr key={b.id} className={b.superseded ? "fn-superseded" : ""}>
                      <td>{day(b.date, true)}</td>
                      <td className="ex-num"><Amount value={b.amount} t={fig} /></td>
                      <td>
                        {b.source ?? L.kinds[b.kind as keyof typeof L.kinds]}
                        {b.reason ? <div className="ex-subtle" style={{ fontSize: 12 }}>{b.reason}</div> : null}
                      </td>
                      <td className="ex-num">{b.gap === null ? "—" : <Amount value={b.gap} t={fig} sign="always" />}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Section>
          <Section id="fin:ln-rate" title={L.rate} iconNode={<Percent className="ex-ic ex-ic--sm" aria-hidden />} summary={pct(c.rate?.rate ?? null)}>
            <div className="ex-stack">
              <dl className="ov-dl">
                <dt>{L.rateType}</dt>
                <dd>{c.rate?.kind === "fixed" ? L.fixed : L.variable}</dd>
                {c.rate?.kind === "variable" ? (
                  <>
                    <dt>{L.reference}</dt>
                    <dd>Prime · {pct(c.rate.reference)}</dd>
                    <dt>{L.margin}</dt>
                    <dd>{pct(c.rate.margin)}</dd>
                  </>
                ) : null}
                <dt>{L.effective}</dt>
                <dd>
                  <b>{pct(c.rate?.rate ?? null)}</b>
                </dd>
              </dl>
              <div className="title-sm">{L.termsHistory}</div>
              <table className="ex-table">
                <tbody>
                  {[...c.terms].reverse().map((tm) => (
                    <tr key={tm.effectiveDate}>
                      <td>{L.termsFrom(day(tm.effectiveDate, true))}</td>
                      <td className="ex-num">{tm.kind === "fixed" ? `${L.fixed} · ${pct(tm.fixedRate)}` : `Prime ${tm.margin !== null && tm.margin >= 0 ? "+" : "−"} ${pct(Math.abs(tm.margin ?? 0))}`}</td>
                      <td>{tm.current ? <Badge tone="success">{L.current}</Badge> : null}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {c.rate?.kind === "variable" ? (
                <>
                  <div className="title-sm">{L.primeHistory}</div>
                  <table className="ex-table">
                    <tbody>
                      {references.map((r) => (
                        <tr key={r.effectiveDate}>
                          <td>{L.since(day(r.effectiveDate, true))}</td>
                          <td className="ex-num">{pct(r.rate)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </>
              ) : null}
              <div className="ex-row" style={{ gap: 8, flexWrap: "wrap" }}>
                {c.rate?.kind === "variable" ? <PrimeButton x={x} /> : null}
                <TermsButton loanId={c.id} x={x} />
              </div>
            </div>
          </Section>
          <Section id="fin:ln-proj" title={L.assumptions} iconNode={<TrendingUp className="ex-ic ex-ic--sm" aria-hidden />} summary={L.estimateTag} defaultClosed>
            <div className="ex-stack">
              <span className="ex-subtle" style={{ fontSize: 12 }}>
                {L.assumptionsText}
              </span>
              <dl className="ov-dl">
                <dt>{L.kpis.monthly}</dt>
                <dd>
                  <Amount value={c.monthlyPayment} t={fig} />
                </dd>
                <dt>{L.nextInterest}</dt>
                <dd>
                  <Amount value={c.nextInterestEstimate} t={fig} estimated />
                </dd>
                <dt>{L.nextPrincipal}</dt>
                <dd>
                  <Amount value={nextPrincipal} t={fig} estimated />
                </dd>
                <dt>{L.limit}</dt>
                <dd style={{ textAlign: "end" }}>{L.limitText}</dd>
              </dl>
            </div>
          </Section>
        </div>
      </div>
    );
  }

  if (c.type === "debt" || c.type === "receivable") {
    const D = t.debt;
    const owe = c.type === "debt";
    const who = c.counterparty ?? c.name;
    const original = c.movements.filter((m) => m.kind === "borrowing" || m.kind === "lending").reduce((a, m) => a + m.amount, 0);
    const start = [...c.movements].reverse()[0]?.date ?? c.startDate;
    return (
      <div className="ex-page">
        <PageHead
          back={back}
          crumbs={crumbs}
          title={owe ? D.titleOwe(who) : D.titleOwed(who)}
          icon={owe ? HandCoins : Handshake}
          badges={
            <>
              <span className={`ex-op ex-op--${owe ? "in" : "out"}`}>{owe ? D.iOwe : D.owedToMe}</span>
              {archivedBadge}
            </>
          }
          sub={[c.plan ?? D.noPlan, start ? D.since(day(start, true)) : null, c.expectedEndDate ? t.commitments.until(day(c.expectedEndDate, true)) : null].filter(Boolean).join(" · ")}
          actions={
            <>
              <DebtEditButton debt={{ id: c.id, revision: c.revision, who, plan: c.plan, end: c.expectedEndDate, start: c.startDate }} x={x} />
              {archive}
              {c.archived ? null : (
                <>
                  <OutstandingButton c={{ id: c.id, name: who, outstanding: c.outstanding.amount, lastDeclared: c.lastDeclared, after: c.outstanding.after }} kind="confirmation" x={x} />
                  <DebtPayButton debt={{ id: c.id, who, owe, outstanding: c.outstanding.amount, accountId: c.accountId }} x={x} />
                </>
              )}
            </>
          }
        />
        <div className="cm-kpis">
          <Kpi label={D.kpis.original} value={<Amount value={original || null} t={fig} />} meta={start ? day(start, true) : undefined} />
          <Kpi label={D.kpis.computed} value={<Amount value={c.outstanding.amount} t={fig} />} meta={D.kpis.computedMeta} />
          <Kpi
            label={D.kpis.lastConfirmed}
            value={c.lastDeclared ? <Amount value={c.lastDeclared.amount} t={fig} /> : D.kpis.never}
            meta={c.lastDeclared ? [day(c.lastDeclared.date, true), fresh.status !== "recent" && fresh.ageDays !== null ? t.freshness.days(fresh.ageDays) : null].filter(Boolean).join(" · ") : undefined}
          />
        </div>
        {fresh.status !== "recent" && (c.outstanding.amount ?? 0) > 0 ? (
          <div style={{ marginBottom: 12 }}>
            <Alert severity="warning">{D.notConfirmed(fresh.ageDays ?? 0)}</Alert>
          </div>
        ) : null}
        <Section id="fin:db-hist" title={D.movements} iconNode={<List className="ex-ic ex-ic--sm" aria-hidden />} summary={D.movementsCount(c.movements.length + c.balances.length)} flush>
          {[
            ...c.movements.map((m) => ({ key: m.transactionId, date: m.date, label: D.kinds[m.kind] ?? m.kind, amount: m.kind === "borrowing" || m.kind === "lending" ? m.amount : -(m.principal ?? m.amount), note: null as string | null })),
            ...c.balances.filter((b) => b.gap).map((b) => ({ key: b.id, date: b.date, label: D.adjustment, amount: b.gap!, note: b.reason })),
          ]
            .sort((a, b) => (a.date < b.date ? 1 : -1))
            .map((r) => (
              <div className="ov-li" key={r.key}>
                <span className="ov-li__main">
                  <span className="ov-li__t">{r.label}</span>
                  <span className="ex-subtle" style={{ fontSize: 12 }}>
                    {[day(r.date, true), r.note].filter(Boolean).join(" · ")}
                  </span>
                </span>
                <Amount value={r.amount} t={fig} sign="always" />
              </div>
            ))}
        </Section>
      </div>
    );
  }

  // instalment purchase (P14)
  const I = t.installment;
  const sc = c.installments;
  // QA11-08: a name the system generated is shown in the screen's language
  const planName = commitmentDisplayName(c.name, all.quickAdd.kinds.installment.label, (iso) => day(iso, true)).text;
  const settled = sc?.lines.filter((l) => l.state === "settled").length ?? 0;
  // REAL-012: a plan the statements name longer than what is recorded keeps its own numbering (« 12/12 », never « 1/1 »)
  const plan = c.installmentPlan;
  const numberOf = (index: number) => (plan?.partial && sc && plan.documented.length === sc.count ? `${plan.documented[index - 1]}/${plan.planned}` : `${index}/${sc?.count ?? 0}`);
  return (
    <div className="ex-page">
      <PageHead back={back} crumbs={crumbs} title={planName} icon={Split} sub={c.purchase ? day(c.purchase.date, true) : undefined} />
      <Alert severity="info" title={I.rule}>
        {I.ruleText}
      </Alert>
      {plan?.partial ? (
        <>
          <div style={{ height: 12 }} />
          <Alert severity="warning" title={I.partialTitle(plan.planned, sc?.count ?? 0)} data-testid="installment-partial">
            {I.partialNote(plan.documented.join(", "), plan.planned)}
          </Alert>
        </>
      ) : null}
      <div style={{ height: 12 }} />
      <div className="cm-kpis">
        <Kpi label={I.kpis.counted} value={<Amount value={c.purchase?.amount ?? null} t={fig} />} meta={c.purchase ? day(c.purchase.date, true) : undefined} />
        <Kpi label={I.kpis.settled} value={<Amount value={sc?.settled ?? null} t={fig} />} meta={I.kpis.settledMeta(settled, sc?.count ?? 0)} />
        <Kpi label={I.kpis.remaining} value={<Amount value={c.outstanding.amount} t={fig} />} meta={I.kpis.remainingMeta((sc?.count ?? 0) - settled)} />
        <Kpi label={I.kpis.fees} value={c.purchase?.feesTransactionId ? I.kpis.feesMeta : I.kpis.feesNone} />
      </div>
      <Section id="fin:in-sched" title={I.schedule} iconNode={<CalendarRange className="ex-ic ex-ic--sm" aria-hidden />} summary={I.scheduleCount(settled, sc?.count ?? 0)} flush>
        <div className="ov-tablewrap">
          <table className="ex-table cm-table">
            <thead>
              <tr>
                <th>{I.cols.n}</th>
                <th>{I.cols.due}</th>
                <th className="ex-num">{I.cols.amount}</th>
                <th>{I.cols.state}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {sc?.lines.map((l) => (
                <tr key={l.id}>
                  <td>{numberOf(l.index)}</td>
                  <td>{l.date ? day(l.date, true) : "—"}</td>
                  <td className="ex-num">
                    <Amount value={l.amount} t={fig} />
                  </td>
                  <td>
                    <Badge tone={l.state === "settled" ? "success" : l.state === "due" ? "warning" : "outline"}>{I.states[l.state]}</Badge>
                  </td>
                  <td>{l.state === "due" ? <MarkDebitedButton settlementId={l.id} x={x} /> : null}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="ex-subtle" style={{ fontSize: 12, padding: "8px 16px" }}>
          {I.foot}
        </div>
      </Section>
      {c.purchase ? (
        <Section id="fin:in-pur" title={I.purchase} iconNode={<ReceiptText className="ex-ic ex-ic--sm" aria-hidden />} flush>
          <div className="ov-li">
            <span className="ov-li__main">
              <span className="ov-li__t">{planName}</span>
              <span className="ex-subtle" style={{ fontSize: 12 }}>
                {day(c.purchase.date, true)}
              </span>
            </span>
            <Amount value={c.purchase.amount} t={fig} />
            <Link className="ex-btn ex-btn--ghost ex-btn--sm" href={`/transactions?from=${c.purchase.date}&to=${c.purchase.date}`}>
              {I.open}
            </Link>
          </div>
        </Section>
      ) : null}
    </div>
  );
}
