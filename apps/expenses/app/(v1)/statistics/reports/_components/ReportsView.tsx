"use client";

/**
 * Archive des rapports (design FPAGES.reports, spec §36): every frozen
 * report version, the one in force per month, its language, generation
 * state and deliveries; a report's detail with its preview, download, other
 * languages and email history (resend / retry).
 */

import { Download, FileText, Lock, RefreshCw } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef } from "react";

import { formatDay, formatMonth } from "@/domain/format";
import type { listReports } from "@/server/reports";

import { useClosingTexts } from "../../../_ui/closing-texts";
import { Button, Select } from "../../../_ui/controls";
import { Alert, Badge, EmptyState } from "../../../_ui/feedback";
import { usePrivacy } from "../../../_ui/privacy";
import { Section } from "../../../_ui/Section";
import type { CommonTexts } from "../../../settings/_components/common";
import { deliveryAction, requestReportLocaleAction, retryReportAction } from "../../closings/actions";
import { useJobs } from "../../closings/_components/ClosingView";
import { useRun } from "../../finances/_components/kit";

type Report = Awaited<ReturnType<typeof listReports>>[number];

function StatusBadge({ r }: { r: Report }) {
  const t = useClosingTexts();
  return <Badge tone={r.status === "ready" ? "success" : r.status === "failed" ? "danger" : "info"}>{t.reports.status[r.status]}</Badge>;
}

/** Asks the job queue once when something is still waiting (the screen refreshes after). */
function useKick(reports: Report[]) {
  const jobs = useJobs();
  const asked = useRef(false);
  useEffect(() => {
    if (asked.current) return;
    if (reports.some((r) => r.status === "queued" || r.deliveries.some((d) => d.status === "queued"))) {
      asked.current = true;
      jobs();
    }
  }, [reports, jobs]);
}

export function ReportsArchive({ reports, today }: { reports: Report[]; today: string }) {
  const t = useClosingTexts();
  const { locale } = usePrivacy();
  useKick(reports);
  return (
    <div className="ex-stack">
      <div className="ov-pagehead">
        <nav className="ex-subtle" style={{ fontSize: 12 }}>
          <Link href="/statistics/closings">{t.list.title}</Link>
        </nav>
        <h1 className="title-lg">{t.reports.title}</h1>
        <p className="ex-subtle" style={{ margin: "4px 0 10px" }}>
          {t.reports.sub}
        </p>
      </div>
      {reports.length ? (
        <div className="ex-card">
          <div className="ov-tablewrap">
            <table className="ex-table cm-table" data-testid="reports-table">
              <thead>
                <tr>
                  <th>{t.reports.cols.month}</th>
                  <th>{t.reports.cols.version}</th>
                  <th>{t.reports.cols.language}</th>
                  <th>{t.reports.cols.status}</th>
                  <th>{t.reports.cols.generated}</th>
                  <th>{t.reports.cols.email}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {reports.map((r) => (
                  <tr key={r.id} className="cm-tr">
                    <td>
                      <Link href={`/statistics/reports/${r.id}`}>
                        <b>{formatMonth(r.month, locale)}</b>
                      </Link>
                    </td>
                    <td>
                      v{r.revision} {r.current ? <Badge tone="brand">{t.reports.current}</Badge> : <Badge tone="outline">{t.reports.archived}</Badge>}
                    </td>
                    <td>{t.reports.languages[r.locale]}</td>
                    <td>
                      <StatusBadge r={r} />
                    </td>
                    <td className="ex-subtle">{r.generatedAt ? formatDay(r.generatedAt.slice(0, 10), locale, { today }) : "—"}</td>
                    <td className="ex-subtle">{r.deliveries[0] ? t.reports.deliveryStatus[r.deliveries[0].status] : "—"}</td>
                    <td>
                      {r.status === "ready" ? (
                        <a className="ex-btn ex-btn--ghost ex-btn--sm" href={`/api/reports/${r.id}/pdf`} aria-label={t.reports.download}>
                          <Download className="ex-ic ex-ic--sm" aria-hidden />
                        </a>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        <div className="ex-card">
          <EmptyState icon={<FileText className="ex-ic" aria-hidden />} title={t.reports.title}>
            {t.reports.empty}
          </EmptyState>
        </div>
      )}
    </div>
  );
}

export function ReportDetail({ report: r, siblings, today, c }: { report: Report; siblings: Report[]; today: string; c: CommonTexts }) {
  const t = useClosingTexts();
  const { locale } = usePrivacy();
  const { run, pending, error } = useRun(c);
  useKick([r, ...siblings]);
  const sameRevision = siblings.filter((x) => x.revision === r.revision);
  const missing = (["fr", "en", "he"] as const).filter((l) => l !== r.locale && !sameRevision.some((x) => x.locale === l));
  const day = (iso: string) => formatDay(iso.slice(0, 10), locale, { today });
  const pendingSend = r.deliveries.some((d) => d.status === "queued" || d.status === "sending");
  return (
    <div className="ex-stack">
      <div className="ov-pagehead">
        <nav className="ex-subtle" style={{ fontSize: 12 }}>
          <Link href="/statistics/reports">{t.reports.title}</Link> ›{" "}
          <Link href={`/statistics/closings/${r.month}`}>{formatMonth(r.month, locale)}</Link>
        </nav>
        <div className="ex-row" style={{ gap: 8, flexWrap: "wrap", alignItems: "center" }}>
          <h1 className="title-lg" style={{ flex: 1 }}>
            {t.reports.detailTitle(formatMonth(r.month, locale), r.revision)}
          </h1>
          <StatusBadge r={r} />
          {r.current ? <Badge tone="brand">{t.reports.current}</Badge> : <Badge tone="outline">{t.reports.archived}</Badge>}
        </div>
        <p className="ex-subtle" style={{ margin: "4px 0 10px", fontSize: 13 }}>
          <Lock className="ex-ic ex-ic--sm" aria-hidden /> {t.reports.immutable}
        </p>
      </div>
      {error ? <Alert severity="danger">{error}</Alert> : null}
      <div className="ex-row" style={{ gap: 8, flexWrap: "wrap" }}>
        {r.status === "ready" ? (
          <a className="ex-btn ex-btn--primary" href={`/api/reports/${r.id}/pdf`} data-testid="report-download">
            <Download className="ex-ic ex-ic--sm" aria-hidden /> {t.reports.download}
          </a>
        ) : r.status === "failed" ? (
          <Button variant="primary" icon={<RefreshCw className="ex-ic ex-ic--sm" aria-hidden />} disabled={pending} onClick={() => void run(() => retryReportAction(r.id), t.reports.retry)}>
            {t.reports.retry}
          </Button>
        ) : (
          <span className="ex-subtle">{t.reports.generating}</span>
        )}
        {missing.length ? (
          <Select
            aria-label={t.reports.otherLanguage}
            value=""
            onChange={(l) => (l ? void run(() => requestReportLocaleAction({ closingVersionId: r.closingVersionId, locale: l as "fr" | "en" | "he" }), t.reports.generating) : undefined)}
            options={[{ key: "", label: t.reports.otherLanguage }, ...missing.map((l) => ({ key: l, label: t.reports.generateIn(t.reports.languages[l]) }))]}
          />
        ) : null}
        {sameRevision.map((x) => (
          <Link key={x.id} className="ex-btn ex-btn--ghost ex-btn--sm" href={`/statistics/reports/${x.id}`}>
            {t.reports.languages[x.locale]}
          </Link>
        ))}
      </div>
      <Section id="rep-deliveries" title={t.reports.deliveries}>
        <div className="ex-stack" style={{ gap: 6 }}>
          {r.deliveries.length ? (
            r.deliveries.map((d) => (
              <div key={d.id} className={`ov-li ${d.status === "failed" || d.status === "blocked" || d.status === "unknown" ? "ov-li--warn" : ""}`} data-testid="report-delivery">
                <span className="ov-li__main">
                  <span className="ov-li__t">
                    {t.reports.deliveryKinds[d.kind]} · {t.reports.deliveryStatus[d.status]}
                  </span>
                  <span className="ex-subtle" style={{ fontSize: 12 }}>
                    {day(d.createdAt)}
                    {d.address ? ` · ${d.address}` : ""}
                    {d.errorCode ? ` · ${t.reports.deliveryErrors[d.errorCode] ?? d.errorCode}` : ""}
                  </span>
                </span>
                {(d.status === "failed" || d.status === "unknown") && !pendingSend ? (
                  <Button variant="secondary" size="sm" disabled={pending} onClick={() => void run(() => deliveryAction({ reportId: r.id, kind: "retry", retryOf: d.id }), t.reports.resendDone)}>
                    {t.reports.retrySend}
                  </Button>
                ) : null}
              </div>
            ))
          ) : (
            <span className="ex-subtle">{t.reports.noDeliveries}</span>
          )}
          {r.status === "ready" ? (
            <Button variant="secondary" size="sm" disabled={pending} onClick={() => void run(() => deliveryAction({ reportId: r.id, kind: "manual", retryOf: null }), t.reports.resendDone)}>
              {t.reports.resend}
            </Button>
          ) : null}
        </div>
      </Section>
      <Section id="rep-preview" title={t.reports.view}>
        <iframe title={t.reports.view} src={`/api/reports/${r.id}/html`} sandbox="" style={{ width: "100%", height: 900, border: "1px solid var(--border)", borderRadius: 8, background: "#fff" }} />
      </Section>
    </div>
  );
}
