import { CreditCard, Landmark } from "lucide-react";
import Link from "next/link";

import { monthOf } from "@/domain/dates";
import { formatDay } from "@/domain/format";
import { versionAt } from "@/domain/config-history";
import { v1Dictionary } from "@/i18n/v1";
import { v1Session } from "@/lib/v1/session";
import { cardNextDebits, listAccountsWithCards } from "@/server/accounts";
import { accountBalances } from "@/server/balances";

import { Alert, Badge } from "../../../_ui/feedback";
import { Amount } from "../../../_ui/privacy";
import { Section } from "../../../_ui/Section";
import { PageHead } from "../_components/head";
import { FreshnessBadge } from "../_components/kit";

/** Statistiques › Finances › Comptes et cartes (design FPAGES.accounts): declared, estimated, freshness; cards. */
export default async function AccountsPage() {
  const s = await v1Session();
  const all = v1Dictionary(s.locale);
  const t = all.finance;
  const fig = all.common.figures;
  const [balances, tree] = await Promise.all([accountBalances(s.db, s.ctx, s.today), listAccountsWithCards(s.db, s.ctx)]);
  // ST-FI-03: each card's next debit (estimated until the bank confirms it)
  const next = await cardNextDebits(s.db, s.ctx, tree.flatMap((a) => a.cards.map((c) => c.card.id)), s.today);
  const nextOf = (cardId: string) => next.get(cardId) ?? null;
  const day = (d: string) => formatDay(d, s.locale, { today: s.today });
  const shown = balances.filter((b) => !b.archived || b.declared);
  const liquid = balances.filter((b) => b.liquid && !b.archived && b.declared);
  const liquidTotal = liquid.reduce((x, b) => x + b.declared!.amount, 0);
  const cards = tree.flatMap((a) => a.cards.filter((c) => !c.card.archivedAt).map((c) => ({ ...c, account: a.account })));
  return (
    <div className="ex-page">
      <PageHead
        back={{ href: "/statistics", label: t.crumbs.finances }}
        crumbs={[t.crumbs.statistics, t.crumbs.finances]}
        title={t.accounts.title}
        icon={Landmark}
        sub={
          <>
            {t.accounts.sub(shown.length, cards.length)} · {t.accounts.liquidDeclared} <Amount value={liquidTotal} t={fig} /> ({t.accounts.liquidCount(liquid.length)})
          </>
        }
        actions={
          <Link href="/settings/accounts" className="ex-btn ex-btn--secondary ex-btn--sm">
            {t.accounts.manage}
          </Link>
        }
      />
      <Alert severity="info">
        <b>{t.accounts.explain.declared}</b> : {t.accounts.explain.declaredText} <b>{t.accounts.explain.estimated}</b> : {t.accounts.explain.estimatedText}{" "}
        <b>{t.accounts.explain.projected}</b> : {t.accounts.explain.projectedText}
      </Alert>
      <div style={{ height: 12 }} />
      <Section id="fin:acc-list" title={t.accounts.list} iconNode={<Landmark className="ex-ic ex-ic--sm" aria-hidden />} summary={t.accounts.count(shown.length)} flush>
        <div className="ov-tablewrap">
          <table className="ex-table cm-table">
            <thead>
              <tr>
                <th>{t.accounts.cols.account}</th>
                <th className="ex-num">{t.accounts.cols.declared}</th>
                <th>{t.accounts.cols.date}</th>
                <th>{t.accounts.cols.state}</th>
                <th className="ex-num v1-desktop-only">{t.accounts.cols.estimated}</th>
                <th className="v1-desktop-only">{t.accounts.cols.usage}</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((b) => (
                <tr key={b.accountId} className="cm-tr">
                  <td>
                    <Link href={`/statistics/finances/accounts/${b.accountId}`} style={{ fontWeight: 500 }}>
                      {b.name}
                    </Link>
                    <div className="ex-subtle" style={{ fontSize: 12 }}>
                      {t.accountTypes[b.type as keyof typeof t.accountTypes]}
                      {b.archived ? ` · ${t.accounts.archived}` : ""}
                    </div>
                  </td>
                  <td className="ex-num">
                    <Amount value={b.declared?.amount ?? null} t={fig} />
                  </td>
                  <td>{b.declared ? day(b.declared.date) : "—"}</td>
                  <td>
                    <FreshnessBadge status={b.estimate.freshness.status} ageDays={b.estimate.freshness.ageDays} />
                  </td>
                  <td className="ex-num v1-desktop-only">{b.estimate.estimated === null ? "—" : <Amount value={b.estimate.estimated} t={fig} estimated />}</td>
                  <td className="v1-desktop-only">{b.liquid ? <Badge tone="neutral">{t.accounts.liquid}</Badge> : <Badge tone="outline">{t.accounts.notLiquid}</Badge>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>
      <Section id="fin:acc-cards" title={t.accounts.cards} iconNode={<CreditCard className="ex-ic ex-ic--sm" aria-hidden />} summary={t.accounts.cardsCount(cards.length)} flush>
        {cards.length === 0 ? (
          <div style={{ padding: 16 }} className="ex-subtle">
            {t.accounts.noCard}
          </div>
        ) : (
          <div className="ov-tablewrap">
            <table className="ex-table cm-table">
              <thead>
                <tr>
                  <th>{t.accounts.cardCols.card}</th>
                  <th>{t.accounts.cardCols.account}</th>
                  <th>{t.accounts.cardCols.debit}</th>
                  <th className="ex-num">{t.accounts.cardCols.next}</th>
                </tr>
              </thead>
              <tbody>
                {cards.map((c) => {
                  const v = versionAt(c.versions, monthOf(s.today));
                  return (
                    <tr key={c.card.id}>
                      <td>
                        <b style={{ fontWeight: 500 }}>{c.card.name}</b> {c.card.last4 ? <span className="ex-subtle">••{c.card.last4}</span> : null}
                      </td>
                      <td>{c.account.name}</td>
                      <td>{v?.debitType === "deferred" && v.debitDay ? t.accounts.deferred(v.debitDay) : t.accounts.immediate}</td>
                      <td className="ex-num">
                        {(() => {
                          const n = nextOf(c.card.id);
                          if (!n) return <span className="ex-subtle">{t.accounts.noNext}</span>;
                          return (
                            <>
                              <Amount value={n.amount} t={fig} estimated={!n.confirmed} />
                              <div className="ex-subtle" style={{ fontSize: 12 }}>
                                {formatDay(n.date, s.locale, { today: s.today })} · <Badge tone={n.confirmed ? "success" : "warning"}>{n.confirmed ? t.accounts.confirmed : t.accounts.pending}</Badge>
                              </div>
                            </>
                          );
                        })()}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Section>
    </div>
  );
}
