"use client";

/** Statistiques › Clôtures mensuelles (design FPAGES.closings): every month of the history with its closing state. */

import { FileText, Lock } from "lucide-react";
import Link from "next/link";

import type { ClosedAs, ClosingKind } from "@/domain/closing";
import { formatDay, formatMonth, formatPercent } from "@/domain/format";

import { useClosingTexts } from "../../../_ui/closing-texts";
import { Badge } from "../../../_ui/feedback";
import { PageHeader } from "../../../_ui/PageHeader";
import { usePrivacy } from "../../../_ui/privacy";
import type { ClosingListItem } from "@/server/closing";

import { useDueJobs } from "./jobs";

export const KIND_TONE: Record<ClosingKind | "not-closable", "neutral" | "info" | "success" | "warning" | "outline"> = {
  open: "neutral",
  progress: "info",
  closed: "success",
  closed_lim: "success",
  revalidate: "warning",
  "not-closable": "outline",
};

/** A month's state; a closed month is worded by `as` (D-027: « entièrement rapproché » only when statements were required). */
export function StateBadge({ kind, as }: { kind: ClosingKind | "not-closable"; as?: ClosedAs | null }) {
  const t = useClosingTexts();
  const closed = kind === "closed" || kind === "closed_lim";
  return (
    <Badge tone={KIND_TONE[kind]} icon={closed ? <Lock className="ex-ic ex-ic--sm" aria-hidden /> : undefined}>
      {closed && as ? t.closedAs[as] : t.states[kind]}
    </Badge>
  );
}

/** D-048: a month before active tracking — reviewed or not (whether a review is still current shows on its page). */
function HistoryBadge({ reviewed }: { reviewed: boolean }) {
  const t = useClosingTexts().historyReview;
  return <Badge tone={reviewed ? "success" : "outline"}>{t.state[reviewed ? "reviewed" : "not-reviewed"]}</Badge>;
}

export function ClosingsList({ months, today, pendingJobs = 0 }: { months: ClosingListItem[]; today: string; pendingJobs?: number }) {
  const t = useClosingTexts();
  // (no cron on preview deployments: due reports, emails and the closing check run when this screen opens)
  useDueJobs(pendingJobs);
  const { locale } = usePrivacy();
  const day = (iso: string) => formatDay(iso.slice(0, 10), locale, { today });
  return (
    <div className="ex-stack">
      <PageHeader
        title={t.list.title}
        description={t.list.sub}
        actions={
          <Link className="ex-btn ex-btn--secondary ex-btn--sm" href="/statistics/reports">
            <FileText className="ex-ic ex-ic--sm" aria-hidden />
            {t.list.archive}
          </Link>
        }
      />
      <div className="ex-card">
        <div className="ov-tablewrap">
          <table className="ex-table cm-table" data-testid="closings-table">
            <thead>
              <tr>
                <th>{t.list.cols.month}</th>
                <th>{t.list.cols.state}</th>
                <th>{t.list.cols.closing}</th>
                <th>{t.list.cols.report}</th>
                <th className="ex-num">{t.list.cols.coverage}</th>
              </tr>
            </thead>
            <tbody>
              {months.map((m) => (
                <tr key={m.month} className="cm-tr" data-month={m.month}>
                  <td>
                    {m.kind === "not-closable" && m.reason !== "not-over" && m.reason !== "historical" ? (
                      <b>{formatMonth(m.month, locale)}</b>
                    ) : (
                      <Link href={`/statistics/closings/${m.month}`}>
                        <b>{formatMonth(m.month, locale)}</b>
                      </Link>
                    )}
                  </td>
                  <td>
                    {m.reason === "historical" ? <HistoryBadge reviewed={!!m.review} /> : <StateBadge kind={m.kind} as={m.closedAs} />}
                  </td>
                  <td className="ex-subtle" style={{ fontSize: 13 }}>
                    {m.closedAt ? t.list.closedOn(day(m.closedAt)) : m.reason ? t.notClosable[m.reason] : t.list.open}
                    {m.confirmedAt && m.closedAt && m.confirmedAt !== m.closedAt ? <div style={{ fontSize: 12 }}>{t.list.confirmedOn(day(m.confirmedAt))}</div> : null}
                  </td>
                  <td>{m.report ? <Link href={`/statistics/reports/${m.report.id}`}>{t.list.reportVersion(m.revision)}</Link> : t.list.noReport}</td>
                  <td className="ex-num">{m.coverage === null ? "—" : formatPercent(Math.floor(m.coverage * 100) / 100, locale)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
