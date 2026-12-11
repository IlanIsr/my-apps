"use client";

/**
 * Settings › Historique des modifications (FW-18 / SET-19): the audit trail,
 * newest first, filtered in the URL (period, record type, operation source,
 * financial month); each entry with its time, source, record, before →
 * after (amounts through the privacy-aware `Amount`: masked at the standard
 * and strict levels), reason and the closed months it touches.
 */

import { Lock } from "lucide-react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";

import { formatDay, formatMonth, plural } from "@/domain/format";
import { HISTORY_ORIGINS, type HistoryChange, type HistoryValue } from "@/domain/history";
import type { historyList } from "@/server/history";

import { useClosingTexts } from "../../_ui/closing-texts";
import { Field, Select, TextInput } from "../../_ui/controls";
import { Badge, Collapsible, EmptyState } from "../../_ui/feedback";
import { Amount, type FigureTexts, Sensitive, usePrivacy } from "../../_ui/privacy";
import type { CommonTexts } from "./common";
import type { ChangeKind } from "./registry";
import type { SettingsNavTexts } from "./SettingsNav";
import { type ChangeKindTexts, StHead } from "./StHead";
import { useAppRouter } from "../../_ui/navigation";

type Data = Awaited<ReturnType<typeof historyList>>;

export function HistoryView({ data, today, c, nav, kinds, fig }: { data: Data; today: string; c: CommonTexts; nav: SettingsNavTexts; kinds: Record<ChangeKind, ChangeKindTexts>; fig: FigureTexts }) {
  const t = useClosingTexts().history;
  const { locale } = usePrivacy();
  const router = useAppRouter();
  const path = usePathname();
  const sp = useSearchParams();
  const set = (k: string, v: string) => {
    const q = new URLSearchParams(sp.toString());
    if (v) q.set(k, v);
    else q.delete(k);
    q.delete("cursor");
    router.replace(`${path}${q.toString() ? `?${q}` : ""}`);
  };
  const time = (iso: string) => `${formatDay(iso.slice(0, 10), locale, { today })} ${new Intl.DateTimeFormat(locale === "he" ? "he-IL" : locale === "fr" ? "fr-FR" : "en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Jerusalem" }).format(new Date(iso))}`;
  const { level } = usePrivacy();
  const num = (n: number, digits = 0) => new Intl.NumberFormat(locale === "he" ? "he-IL" : locale === "fr" ? "fr-FR" : "en-GB", { maximumFractionDigits: digits }).format(n);
  const masked = <span className="ex-amt ex-amt--masked" role="img" aria-label={fig.masked} />;
  // QA11-01: every value is typed on the server; figures never render as text when privacy is on
  const value = (v: HistoryValue) => {
    if (v === null) return <span className="ex-subtle">{t.empty}</span>;
    switch (v.k) {
      case "money":
        return <Amount value={v.v} t={fig} />;
      case "qty":
        return <Sensitive t={fig}>{num(v.v / 1000, 3)}</Sensitive>;
      case "count":
        return <Sensitive t={fig}>{num(v.v)}</Sensitive>;
      case "figure":
        return level === "visible" ? num(v.v, 4) : masked;
      case "plain":
        return num(v.v);
      case "bool":
        return v.v ? t.yes : t.no;
      case "date":
        return formatDay(v.v, locale, { today });
      case "month":
        return formatMonth(v.v, locale);
      case "time":
        return time(v.v);
      case "code":
        return t.values[v.v] ?? <code>{v.v}</code>;
      case "id":
      case "hash":
        return <code className="ex-subtle">{v.v}</code>;
      default:
        return <bdi dir="auto">{v.v}</bdi>;
    }
  };
  const label = (path: string[]) =>
    path
      .map((seg) => (seg.startsWith("#") ? t.line(Number(seg.slice(1))) : seg.startsWith("@") ? `…${seg.slice(1)}` : (t.fields[seg] ?? seg)))
      .join(" › ");
  const table = (rows: HistoryChange[]) => (
    <div className="ov-tablewrap">
      <table className="ex-table" style={{ fontSize: 13 }}>
        <thead>
          <tr>
            <th>{t.field}</th>
            <th>{t.before}</th>
            <th>{t.after}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((ch) => (
            <tr key={ch.path.join("/")}>
              <td className="ex-subtle">{label(ch.path)}</td>
              <td style={{ overflowWrap: "anywhere" }}>{value(ch.before)}</td>
              <td style={{ overflowWrap: "anywhere" }}>{value(ch.after)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
  const SHOWN = 8;
  const next = data.next ? `${path}?${new URLSearchParams({ ...Object.fromEntries(sp.entries()), cursor: String(data.next) })}` : null;
  return (
    <div>
      <StHead page="history" nav={nav} kinds={kinds} sub={t.sub} />
      <div className="ex-card" style={{ marginBottom: 12 }}>
        <div className="ex-card__body ex-row" style={{ gap: 10, flexWrap: "wrap", alignItems: "flex-end" }} data-testid="history-filters">
          <Field label={t.from}>
            <TextInput type="date" value={sp.get("from") ?? ""} onChange={(v) => set("from", v)} />
          </Field>
          <Field label={t.to}>
            <TextInput type="date" value={sp.get("to") ?? ""} onChange={(v) => set("to", v)} />
          </Field>
          <Field label={t.record}>
            <Select aria-label={t.record} value={sp.get("entity") ?? ""} onChange={(v) => set("entity", v)} options={[{ key: "", label: t.all }, ...data.entities.map((e) => ({ key: e, label: t.entities[e] ?? e }))]} />
          </Field>
          <Field label={t.source}>
            <Select aria-label={t.source} value={sp.get("origin") ?? ""} onChange={(v) => set("origin", v)} options={[{ key: "", label: t.all }, ...HISTORY_ORIGINS.map((o) => ({ key: o, label: t.origins[o] }))]} />
          </Field>
          <Field label={t.month}>
            <TextInput value={sp.get("month") ?? ""} onChange={(v) => (/^\d{4}-\d{2}$/.test(v) || !v ? set("month", v) : undefined)} placeholder="AAAA-MM" />
          </Field>
        </div>
      </div>
      {data.rows.length === 0 ? (
        <EmptyState icon={null} title={t.none}>
          {t.noneHelp}
        </EmptyState>
      ) : (
        <ol className="ex-stack" style={{ listStyle: "none", margin: 0, padding: 0, gap: 8 }} data-testid="history-list">
          {data.rows.map((r) => (
            <li key={r.id} className="ex-card" data-testid="history-entry">
              <div className="ex-card__body ex-stack" style={{ gap: 6 }}>
                <div className="ex-row" style={{ gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                  <b>{t.entities[r.entity] ?? r.entity}</b>
                  <span>{t.actions[r.action] ?? r.action}</span>
                  <Badge tone={r.origin === "user" ? "neutral" : r.origin === "claude_cli" || r.origin === "script" ? "warning" : "info"}>{t.origins[r.origin as (typeof HISTORY_ORIGINS)[number]] ?? r.origin}</Badge>
                  <span className="ex-subtle" style={{ marginInlineStart: "auto", fontSize: 12 }}>
                    {time(r.at)}
                  </span>
                </div>
                {r.changes.length ? table(r.changes.slice(0, SHOWN)) : null}
                {r.changes.length > SHOWN ? (
                  <div data-testid="history-more">
                    <Collapsible title={t.more(r.changes.length - SHOWN)}>{table(r.changes.slice(SHOWN))}</Collapsible>
                  </div>
                ) : null}
                {r.technical.length ? (
                  <div data-testid="history-technical">
                    <Collapsible title={t.technical(r.technical.length)}>{table(r.technical)}</Collapsible>
                  </div>
                ) : null}
                {r.omitted ? <div className="ex-subtle" style={{ fontSize: 12 }}>{t.omitted(r.omitted)}</div> : null}
                <div className="ex-row" style={{ gap: 6, flexWrap: "wrap", fontSize: 12 }}>
                  {r.reason ? (
                    <span>
                      {t.reason} : <bdi dir="auto">{r.reason}</bdi>
                    </span>
                  ) : null}
                  {r.months.length ? <span className="ex-subtle">{plural(t.months, { n: r.months.length, list: r.months.join(", ") }, locale)}</span> : null}
                  {r.closedMonths.map((m) => (
                    <Link key={m.month} href={`/statistics/closings/${m.month}`}>
                      <Badge tone={m.status === "revalidate" ? "warning" : "success"} icon={<Lock className="ex-ic ex-ic--sm" aria-hidden />}>
                        {m.status === "revalidate" ? t.revalidate(m.month) : t.closed(m.month)}
                      </Badge>
                    </Link>
                  ))}
                </div>
              </div>
            </li>
          ))}
        </ol>
      )}
      {next ? (
        <div style={{ marginTop: 12 }}>
          <Link className="ex-btn ex-btn--secondary ex-btn--sm" href={next}>
            {t.older}
          </Link>
        </div>
      ) : null}
      <span className="sr-only">{c.saved}</span>
    </div>
  );
}
