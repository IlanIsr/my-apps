import { and, eq, inArray } from "drizzle-orm";
import { Calculator, CircleCheck, CreditCard, History, Landmark, TrendingUp } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";

import { merchants, transactions } from "@/db/fin";
import { versionAt } from "@/domain/config-history";
import { monthOf } from "@/domain/dates";
import { formatDay } from "@/domain/format";
import { v1Dictionary } from "@/i18n/v1";
import { v1Session } from "@/lib/v1/session";
import { listAccountsWithCards } from "@/server/accounts";
import { accountBalances } from "@/server/balances";

import { Alert, Badge } from "../../../../_ui/feedback";
import { Amount } from "../../../../_ui/privacy";
import { Section } from "../../../../_ui/Section";
import { objectActiveIn } from "@/domain/config-history";

import { CorrectButton, DeclareForm } from "../../_components/AccountClient";
import { PageHead } from "../../_components/head";
import { FreshnessBadge } from "../../_components/kit";

const UUID = /^[0-9a-f-]{36}$/;

/** The quick-add type that names an operation kind (for rows without a merchant or person). */
const KIND_ENTRY: Record<string, "expense" | "income" | "transfer" | "refund" | "reimbursement" | "loan_in" | "loan_pay" | "lent" | "recv_pay" | "adjust"> = {
  expense: "expense",
  income: "income",
  transfer: "transfer",
  refund: "refund",
  reimbursement: "reimbursement",
  borrowing: "loan_in",
  repayment: "loan_pay",
  lending: "lent",
  collection: "recv_pay",
  adjustment: "adjust",
};

/** One account (design FPAGES.account): the three balances, the gaps, declaring and correcting, history, cards. */
export default async function AccountPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ date?: string }> }) {
  const { id } = await params;
  // `?date=` pre-fills the declaration (e.g. a month-end balance asked by the closing, typed in afterwards)
  const { date: askedDate } = await searchParams;
  if (!UUID.test(id)) notFound();
  const s = await v1Session();
  const all = v1Dictionary(s.locale);
  const t = all.finance;
  const a = t.account;
  const fig = all.common.figures;
  const [[b], tree] = await Promise.all([accountBalances(s.db, s.ctx, s.today, undefined, id), listAccountsWithCards(s.db, s.ctx)]);
  if (!b) notFound();
  const node = tree.find((x) => x.account.id === id)!;
  const day = (d: string, year = false) => formatDay(d, s.locale, { today: s.today, year });
  const ids = [...new Set(b.moves.map((m) => m.sourceId))];
  const rows = ids.length
    ? await s.db
        .select({ id: transactions.id, kind: transactions.kind, counterparty: transactions.counterparty, merchant: merchants.name })
        .from(transactions)
        .leftJoin(merchants, and(eq(merchants.ownerId, transactions.ownerId), eq(merchants.id, transactions.merchantId)))
        .where(and(eq(transactions.ownerId, s.ctx.ownerId), inArray(transactions.id, ids)))
    : [];
  const labelOf = (sid: string) => {
    const r = rows.find((x) => x.id === sid);
    if (!r) return "—";
    if (r.merchant || r.counterparty) return (r.merchant ?? r.counterparty)!;
    if (r.kind === "card_settlement") return all.register.detail.cardBill;
    const k = KIND_ENTRY[r.kind];
    return k ? all.quickAdd.kinds[k].label : r.kind;
  };
  const e = b.estimate;
  const p = b.projection;
  const rel = a.reliability[e.reliability];
  const latestId = b.declared?.id ?? null;
  return (
    <div className="ex-page">
      <PageHead
        back={{ href: "/statistics/finances/accounts", label: t.crumbs.accounts }}
        crumbs={[t.crumbs.statistics, t.crumbs.finances, t.crumbs.accounts]}
        title={b.name}
        icon={Landmark}
        badges={
          <>
            <FreshnessBadge status={e.freshness.status} ageDays={e.freshness.ageDays} />
            {b.liquid ? null : <Badge tone="outline">{t.accounts.notLiquid}</Badge>}
          </>
        }
        sub={[t.accountTypes[b.type as keyof typeof t.accountTypes], node.account.institution, node.account.numberLast4 ? `••${node.account.numberLast4}` : null].filter(Boolean).join(" · ")}
        actions={
          <Link href="/settings/accounts" className="ex-btn ex-btn--secondary ex-btn--sm">
            {a.edit}
          </Link>
        }
      />
      <div className="fn-triple">
        <div className="fn-bal fn-bal--decl">
          <span className="ex-kpi__label">{a.declared}</span>
          <span className="ex-kpi__value">{b.declared ? <Amount value={b.declared.amount} t={fig} /> : <span className="ex-amt ex-amt--unknown">{a.neverDeclared}</span>}</span>
          <span className="ex-kpi__meta">{b.declared ? `${a.at(day(b.declared.date, true))} · ${a.sources[b.declared.source as keyof typeof a.sources]}` : a.declareHint}</span>
        </div>
        <div className="fn-bal fn-bal--est">
          <span className="ex-kpi__label">
            <Calculator className="ex-ic ex-ic--sm" aria-hidden /> {a.estimated}{" "}
            {e.estimated !== null ? <Badge tone={e.reliability === "complete" ? "success" : e.reliability === "partial" ? "warning" : "danger"}>{rel}</Badge> : null}
          </span>
          <span className="ex-kpi__value">{e.estimated === null ? "—" : <Amount value={e.estimated} t={fig} estimated />}</span>
          <span className="ex-kpi__meta">{e.estimated === null ? a.needsDeclared : a.estimatedMeta(e.included)}</span>
        </div>
        <div className="fn-bal fn-bal--proj">
          <span className="ex-kpi__label">
            <TrendingUp className="ex-ic ex-ic--sm" aria-hidden /> {a.projected}
          </span>
          <span className="ex-kpi__value">{p.projected === null ? "—" : <Amount value={p.projected} t={fig} estimated />}</span>
          <span className="ex-kpi__meta">
            {p.projected === null
              ? b.liquid
                ? a.needsDeclared
                : t.accounts.notLiquid
              : [a.projectedMeta(day(p.until), p.occurrences), p.awaitingExcluded ? a.awaitingExcluded(p.awaitingExcluded) : null, p.possiblyEntered ? a.possiblyEntered(p.possiblyEntered) : null, p.unknownExcluded ? a.unknownExcluded(p.unknownExcluded) : null]
                  .filter(Boolean)
                  .join(" · ")}
          </span>
        </div>
      </div>
      {e.estimated !== null ? (
        e.gaps.length === 0 ? (
          <div className="ex-subtle" style={{ fontSize: 12, marginTop: 6 }}>
            <CircleCheck className="ex-ic ex-ic--sm" aria-hidden /> {a.complete}
          </div>
        ) : (
          <div style={{ marginTop: 8 }}>
            <Alert severity={e.reliability === "unreliable" ? "danger" : "warning"} title={a.gapsTitle(e.reliability)}>
              <ul style={{ margin: "4px 0 4px 18px", padding: 0 }}>
                {e.gaps.map((g) => {
                  const x = a.gaps[g.kind](g.count, g.date ? day(g.date) : undefined);
                  return (
                    <li key={g.kind}>
                      <b style={{ fontWeight: 500 }}>{x.title}</b>
                      {g.amount ? (
                        <>
                          {" · "}
                          <Amount value={g.amount} t={fig} />
                        </>
                      ) : null}{" "}
                      — {x.text}
                    </li>
                  );
                })}
              </ul>
              {a.gapsFoot}
            </Alert>
          </div>
        )
      ) : null}
      <div className="cm-grid" style={{ marginTop: 14 }}>
        <div>{b.archived && !(askedDate && objectActiveIn(b.archivedAt, askedDate.slice(0, 7))) ? null : <DeclareForm accountId={b.accountId} today={s.today} initialDate={askedDate && /^\d{4}-\d{2}-\d{2}$/.test(askedDate) && askedDate <= s.today ? askedDate : undefined} c={all.common} />}</div>
        <Section id="fin:acc-est" title={a.detail} iconNode={<Calculator className="ex-ic ex-ic--sm" aria-hidden />} summary={e.estimated === null ? "—" : a.detailCount(b.moves.length)} flush>
          {b.moves.length === 0 ? (
            <div style={{ padding: "12px 16px" }} className="ex-subtle">
              {e.estimated === null ? a.declareHint : a.detailEmpty}
            </div>
          ) : (
            b.moves.map((m, i) => (
              <div className="ov-li" key={`${m.sourceId}-${i}`}>
                <span className="ov-li__main">
                  <span className="ov-li__t">{labelOf(m.sourceId)}</span>
                  <span className="ex-subtle" style={{ fontSize: 12 }}>
                    {a.debitOn(day(m.date))}
                  </span>
                </span>
                <Amount value={m.amount} t={fig} sign="always" direction={m.amount > 0 ? "in" : undefined} />
              </div>
            ))
          )}
          <div className="ex-subtle" style={{ fontSize: 12, padding: "8px 16px" }}>
            {a.detailFoot}
          </div>
        </Section>
      </div>
      <Section id="fin:acc-hist" title={a.history} iconNode={<History className="ex-ic ex-ic--sm" aria-hidden />} summary={a.historyCount(b.history.length)} flush>
        {b.history.length === 0 ? (
          <div style={{ padding: 16 }} className="ex-subtle">
            {a.noHistory}
          </div>
        ) : (
          <div className="ov-tablewrap">
            <table className="ex-table cm-table">
              <thead>
                <tr>
                  <th>{a.historyCols.date}</th>
                  <th className="ex-num">{a.historyCols.amount}</th>
                  <th>{a.historyCols.source}</th>
                  <th className="v1-desktop-only">{a.historyCols.entered}</th>
                  <th>{a.historyCols.note}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {b.history.map((h) => {
                  const replacement = h.supersededById ? b.history.find((x) => x.id === h.supersededById) : null;
                  return (
                    <tr key={h.id} className={h.supersededById ? "fn-superseded" : ""}>
                      <td>{day(h.date, true)}</td>
                      <td className="ex-num">
                        <Amount value={h.amount} t={fig} />
                      </td>
                      <td>{h.supersededById ? <Badge tone="outline">{a.corrected}</Badge> : a.sources[h.source as keyof typeof a.sources]}</td>
                      <td className="v1-desktop-only">{day(h.createdAt.slice(0, 10), true)}</td>
                      <td>
                        {h.note ?? ""}
                        {replacement?.reason ? (
                          <div className="ex-subtle" style={{ fontSize: 12 }}>
                            {a.replaced(replacement.reason)}
                          </div>
                        ) : null}
                      </td>
                      <td>
                        {h.supersededById || b.archived ? null : (
                          <CorrectButton
                            snapshot={{ id: h.id, amount: h.amount }}
                            accountName={b.name}
                            dateLabel={day(h.date, true)}
                            isLatest={h.id === latestId}
                            c={all.common}
                            fig={fig}
                          />
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Section>
      <Section id="fin:acc-cards" title={a.cards} iconNode={<CreditCard className="ex-ic ex-ic--sm" aria-hidden />} summary={t.accounts.cardsCount(node.cards.length)} flush>
        {node.cards.length === 0 ? (
          <div style={{ padding: 16 }} className="ex-subtle">
            {t.accounts.noCard}
          </div>
        ) : (
          node.cards.map((c) => {
            const v = versionAt(c.versions, monthOf(s.today));
            return (
              <div className="ov-li" key={c.card.id}>
                <span className="ov-li__main">
                  <span className="ov-li__t">
                    {c.card.name} {c.card.last4 ? `••${c.card.last4}` : ""}
                  </span>
                  <span className="ex-subtle" style={{ fontSize: 12 }}>
                    {v?.debitType === "deferred" && v.debitDay ? t.accounts.deferred(v.debitDay) : t.accounts.immediate}
                  </span>
                </span>
              </div>
            );
          })
        )}
      </Section>
    </div>
  );
}
