"use client";

/**
 * D-048: a month before active tracking — « Revu — historique incomplet ». What is known to be missing, the explicit
 * review (an immutable record), and its earlier revisions. Never a closing.
 */

import { History } from "lucide-react";
import { useState } from "react";

import { formatDay, formatPercent } from "@/domain/format";
import type { MonthReviewView } from "@/server/month-review";

import { useClosingTexts } from "../../../_ui/closing-texts";
import { Button, Field, TextInput } from "../../../_ui/controls";
import { Alert, Badge } from "../../../_ui/feedback";
import { usePrivacy } from "../../../_ui/privacy";
import { Section } from "../../../_ui/Section";
import type { CommonTexts } from "../../../settings/_components/common";
import { useRun } from "../../finances/_components/kit";
import { reviewMonthAction } from "../actions";

const TONE = { "not-reviewed": "outline", reviewed: "success", outdated: "warning" } as const;

export function ReviewBadge({ state }: { state: MonthReviewView["state"] }) {
  const t = useClosingTexts().historyReview;
  return (
    <Badge tone={TONE[state]} icon={<History className="ex-ic ex-ic--sm" aria-hidden />}>
      {t.state[state]}
    </Badge>
  );
}

export function HistoryReview({ r, c, today }: { r: MonthReviewView; c: CommonTexts; today: string }) {
  const t = useClosingTexts().historyReview;
  const { locale } = usePrivacy();
  const { run, pending, error } = useRun(c);
  const [note, setNote] = useState("");
  const f = r.facts;
  const lines = [
    f.pendingLines.count ? t.facts.pending(f.pendingLines.count) : null,
    f.unreconciled.count ? t.facts.unreconciled(f.unreconciled.count) : null,
    f.billResiduals.count ? t.facts.residuals(f.billResiduals.count) : null,
    f.unallocatedRepayments.count ? t.facts.unallocated(f.unallocatedRepayments.count) : null,
    f.coverage.missing ? t.facts.coverageMissing(f.coverage.missing) : null,
  ].filter((x): x is string => !!x);
  const named = [
    [t.facts.outside, f.outsideStatements],
    [t.facts.unknownBalances, f.unknownBalances],
    [t.facts.estimatedBalances, f.estimatedBalances],
  ] as const;
  return (
    <div className="ex-stack" data-testid="history-review" data-state={r.state}>
      <Alert severity="info" title={t.title}>
        {t.help} {t.notClosing}
      </Alert>
      {r.state === "outdated" ? <Alert severity="warning">{t.outdated}</Alert> : null}
      <Section id={`hist-review:${r.month}`} title={t.title} count={<ReviewBadge state={r.state} />}>
        <dl className="ov-dl" data-testid="history-review-facts">
          <dt>{t.facts.coverage}</dt>
          <dd>{f.coverage.ratio === null ? "—" : formatPercent(Math.floor(f.coverage.ratio * 100) / 100, locale)}</dd>
          {named.map(([label, names]) =>
            names.length ? (
              <div key={label} style={{ display: "contents" }}>
                <dt>{label}</dt>
                <dd>{names.join(", ")}</dd>
              </div>
            ) : null,
          )}
        </dl>
        {lines.length ? (
          <ul className="ex-stack" style={{ gap: 4, margin: 0, paddingInlineStart: 18, fontSize: 13 }} data-testid="history-review-missing">
            {lines.map((l) => (
              <li key={l}>{l}</li>
            ))}
          </ul>
        ) : (
          <p className="ex-subtle">{t.facts.none}</p>
        )}
        {r.reviewable ? (
          <div className="ex-stack">
            <Field label={t.note} optional={c.optional}>
              <TextInput value={note} onChange={setNote} maxLength={500} />
            </Field>
            {error ? <Alert severity="danger">{error}</Alert> : null}
            <div data-testid="history-review-action">
              <Button
                variant={r.state === "reviewed" ? "secondary" : "primary"}
                disabled={pending}
                onClick={() => void run(() => reviewMonthAction({ month: r.month, fingerprint: r.fingerprint, note: note.trim() || null }), t.done, () => setNote(""))}
              >
                {r.history.length ? t.again : t.action}
              </Button>
            </div>
          </div>
        ) : null}
      </Section>
      {r.history.length ? (
        <Section id={`hist-review-log:${r.month}`} title={t.recorded} count={r.history.length}>
          <ul className="ex-stack" style={{ gap: 4, margin: 0, paddingInlineStart: 18, fontSize: 13 }} data-testid="history-review-revisions">
            {r.history.map((h) => (
              <li key={h.revision}>
                {t.revision(h.revision, formatDay(h.reviewedAt.slice(0, 10), locale, { today }))}
                {h.note ? <span className="ex-subtle"> — {h.note}</span> : null}
              </li>
            ))}
          </ul>
        </Section>
      ) : null}
    </div>
  );
}
