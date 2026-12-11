"use client";

/**
 * À vérifier (design FPAGES.review, spec §32): every open data-quality
 * point, grouped by type, most severe first, each with its link to where it
 * is fixed; acknowledging asks for a confirmation (optional note) and keeps
 * the point listed apart. No global score.
 */

import { Check, CircleCheck, Info, OctagonAlert, TriangleAlert } from "lucide-react";
import Link from "next/link";
import { useMemo, useState } from "react";

import { formatDay, formatMonth } from "@/domain/format";
import { type QualityItem, REVIEW_CATEGORIES, type ReviewAck, type ReviewSeverity } from "@/domain/quality";

import { PageHeader } from "../../_ui/PageHeader";
import { useClosingTexts } from "../../_ui/closing-texts";
import { Button, Field, Segmented, TextInput } from "../../_ui/controls";
import { Badge, ConfirmDialog, EmptyState } from "../../_ui/feedback";
import { Amount, type FigureTexts, usePrivacy } from "../../_ui/privacy";
import { Section } from "../../_ui/Section";
import { acknowledgeItemAction, reopenItemAction } from "../../statistics/closings/actions";
import { useRun } from "../../statistics/finances/_components/kit";
import type { CommonTexts } from "../../settings/_components/common";

const SEV_ICON = { critical: OctagonAlert, warning: TriangleAlert, info: Info } as const;
const SEV_TONE = { critical: "danger", warning: "warning", info: "info" } as const;

/** A quality point's title in the user's language (category subjects `#key` are default names). */
export function useItemTitle(categoryNames: Record<string, string>) {
  const t = useClosingTexts();
  const { locale } = usePrivacy();
  return (i: QualityItem, today: string) => {
    const subject = i.subject?.startsWith("#") ? (categoryNames[i.subject.slice(1)] ?? i.subject.slice(1)) : i.kind === "stale-closing" && i.subject ? i.subject : i.subject;
    return t.review.kinds[i.kind]({ subject, count: i.count, date: i.date ? formatDay(i.date, locale, { today }) : null });
  };
}

/**
 * One alert on one compact row (REAL-026): severity, what it says, then — on a second, quieter line — the period, the
 * day, the account / card or statement and the amount it is about (REAL-027), and its actions at the size of their
 * label. Stacks only on a narrow screen.
 */
export function ItemRow({ item, today, title, fig, acked, onAck, onReopen }: { item: QualityItem; today: string; title: string; fig: FigureTexts; acked?: ReviewAck; onAck?: () => void; onReopen?: () => void }) {
  const t = useClosingTexts();
  const { locale } = usePrivacy();
  const Icon = SEV_ICON[item.severity];
  const meta = [item.months.map((m) => formatMonth(m, locale)).join(", ") || null, item.date ? formatDay(item.date, locale, { today, year: true }) : null, item.context].filter(Boolean);
  return (
    <div className={`rv-item rv-item--${item.severity} ${acked ? "rv-item--acked" : ""}`} data-testid="review-item" data-key={item.key}>
      <Badge tone={SEV_TONE[item.severity]} icon={<Icon className="ex-ic ex-ic--sm" aria-hidden />}>
        {t.review.severities[item.severity]}
      </Badge>
      <div className="rv-item__main">
        <b className="rv-item__title">
          <bdi dir="auto">{title}</bdi>
        </b>
        <span className="rv-item__meta" data-testid="review-meta">
          {meta.map((m, i) => (
            <span key={i}>{m}</span>
          ))}
          {item.amount !== null ? <Amount value={item.amount} t={fig} /> : null}
          {item.parts?.pending ? (
            <span data-testid="review-part-pending">
              {t.review.parts.pending(item.parts.pending.count)} <Amount value={item.parts.pending.amount} t={fig} />
            </span>
          ) : null}
          {item.parts && item.parts.unlisted !== 0 ? (
            <span data-testid="review-part-unlisted">
              {t.review.parts.unlisted} <Amount value={item.parts.unlisted} t={fig} />
            </span>
          ) : null}
          {acked ? (
            <span>
              <Check className="ex-ic ex-ic--sm" aria-hidden /> {t.review.ackedOn(formatDay(acked.ackedAt.slice(0, 10), locale, { today }))}
              {acked.note ? ` · ${acked.note}` : ""}
            </span>
          ) : !item.ackable ? (
            <span>{t.review.notAckable}</span>
          ) : null}
        </span>
      </div>
      <div className="rv-item__act">
        <Link className="ex-btn ex-btn--secondary ex-btn--sm" href={item.href}>
          {t.review.open}
        </Link>
        {acked && onReopen ? (
          <Button variant="ghost" size="sm" onClick={onReopen}>
            {t.review.reopen}
          </Button>
        ) : item.ackable && onAck ? (
          <Button variant="ghost" size="sm" onClick={onAck}>
            {t.review.acknowledge}
          </Button>
        ) : null}
      </div>
    </div>
  );
}

export function ReviewView({ open, acknowledged, today, c, categoryNames }: { open: QualityItem[]; acknowledged: (QualityItem & { ack: ReviewAck })[]; today: string; c: CommonTexts; categoryNames: Record<string, string> }) {
  const t = useClosingTexts();
  const title = useItemTitle(categoryNames);
  const { run, pending, error, setError } = useRun(c);
  const [sev, setSev] = useState<"" | ReviewSeverity>("");
  const [acking, setAcking] = useState<QualityItem | null>(null);
  const [note, setNote] = useState("");
  const counts = { critical: open.filter((i) => i.severity === "critical").length, warning: open.filter((i) => i.severity === "warning").length, info: open.filter((i) => i.severity === "info").length };
  const shown = useMemo(() => open.filter((i) => !sev || i.severity === sev), [open, sev]);
  const groups = REVIEW_CATEGORIES.map((k) => [k, shown.filter((i) => i.category === k)] as const).filter(([, l]) => l.length);
  return (
    <div className="ex-stack">
      <PageHeader title={t.review.title} description={t.review.sub(counts.critical, counts.warning, counts.info)} />
      <div className="ex-row" style={{ gap: 8, flexWrap: "wrap" }}>
        <Segmented
          aria-label={t.review.title}
          value={sev || "all"}
          onChange={(v) => setSev(v === "all" ? "" : (v as ReviewSeverity))}
          options={[
            { value: "all", label: t.review.all },
            { value: "critical", label: `${t.review.severities.critical} · ${counts.critical}` },
            { value: "warning", label: `${t.review.severities.warning} · ${counts.warning}` },
            { value: "info", label: `${t.review.severities.info} · ${counts.info}` },
          ]}
        />
        <span className="ex-subtle" style={{ fontSize: 12 }}>
          {t.review.elsewhere}
        </span>
      </div>
      {groups.length ? (
        groups.map(([k, items]) => (
          <Section key={k} id={`rv-${k}`} title={t.review.categories[k]} count={items.length} flush>
            <div className="ex-stack" style={{ gap: 0 }}>
              {items.map((i) => (
                <ItemRow
                  key={i.key}
                  item={i}
                  today={today}
                  title={title(i, today)}
                  fig={c.figures}
                  onAck={() => {
                    setNote("");
                    setError(null);
                    setAcking(i);
                  }}
                />
              ))}
            </div>
          </Section>
        ))
      ) : (
        <div className="ex-card">
          <EmptyState icon={<CircleCheck className="ex-ic" aria-hidden />} title={t.review.nothing}>
            {t.review.nothingText}
          </EmptyState>
        </div>
      )}
      {acknowledged.length ? (
        <Section id="rv-acked" title={t.review.acknowledged} count={acknowledged.length} flush defaultClosed>
          <div className="ex-stack" style={{ gap: 0 }}>
            {acknowledged.map((i) => (
              <ItemRow key={i.key} item={i} today={today} title={title(i, today)} fig={c.figures} acked={i.ack} onReopen={() => void run(() => reopenItemAction(i.key), t.review.reopen)} />
            ))}
          </div>
        </Section>
      ) : null}
      <ConfirmDialog
        isOpen={!!acking}
        onClose={() => setAcking(null)}
        title={acking ? t.review.ackTitle(title(acking, today)) : ""}
        description={t.review.ackExplain}
        confirmLabel={t.review.acknowledge.replace("…", "")}
        cancelLabel={c.cancel}
        confirmDisabled={pending}
        error={error}
        onConfirm={async () => {
          if (!acking) return;
          const ok = await run(() => acknowledgeItemAction({ key: acking.key, fingerprint: acking.fingerprint, note }), t.review.acknowledged);
          if (ok) setAcking(null);
        }}
      >
        <Field label={t.review.note} optional={c.optional}>
          <TextInput value={note} onChange={setNote} placeholder={t.review.notePlaceholder} maxLength={300} />
        </Field>
      </ConfirmDialog>
    </div>
  );
}
