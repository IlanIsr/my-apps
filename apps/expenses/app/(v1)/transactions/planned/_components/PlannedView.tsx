"use client";

/**
 * Transactions › Opérations prévues (design `recurringView`): forecasts until
 * confirmed or matched. Four sections (à confirmer, à venir 30 jours,
 * confirmées ce mois-ci, ignorées) or a month calendar; each occurrence is
 * confirmed (a transaction is created after checking the amount), matched
 * to an existing transaction, ignored, or adjusted once.
 */

import { Drawer } from "@repo/ui/drawer";
import {
  CalendarCheck,
  CalendarClock,
  CalendarX,
  ChevronLeft,
  ChevronRight,
  CircleCheck,
  CircleSlash,
  Clock,
  Ellipsis,
  Info,
  Link2,
  Plus,
} from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState } from "react";

import { Dropdown, MenuPopover } from "@repo/ui/dropdown";

import { addDays, compareDates, daysInMonth, isoWeekday, monthOf, shiftMonth } from "@/domain/dates";
import { type Locale, formatDay, formatMonth } from "@/domain/format";
import type { OccurrenceState } from "@/domain/recurrence";

import { Button, Field, Segmented, TextInput } from "../../../_ui/controls";
import { Alert, Badge, ConfirmDialog, EmptyState } from "../../../_ui/feedback";
import { useIsMobile } from "../../../_ui/media";
import { Amount, type FigureTexts } from "../../../_ui/privacy";
import { usePlanningTexts } from "../../../_ui/planning-texts";
import { Section } from "../../../_ui/Section";
import type { CommonTexts } from "../../../settings/_components/common";
import { Kpi } from "../../../statistics/finances/_components/head";
import { MoneyInput, agorotOf, useRun } from "../../../statistics/finances/_components/kit";
import { adjustOccurrenceAction, candidatesAction, confirmOccurrenceAction, ignoreOccurrenceAction, matchOccurrenceAction, reopenOccurrenceAction } from "../actions";

export interface PlannedItem {
  ruleId: string;
  ruleName: string;
  dueDate: string;
  date: string;
  amount: number;
  amountKnown: boolean;
  state: OccurrenceState;
  overdueDays: number;
  adjusted: boolean;
  how: "created" | "matched" | null;
  kind: "expense" | "income" | "loan_pay" | "debt_pay" | "recv_pay";
  category: string | null;
  frequency: string;
  pay: string;
  reason: string | null;
  tx: { id: string; date: string; amount: number; label: string } | null;
  /** An unlinked transaction very probably is this occurrence: uncertain, to match by the user. */
  probable: boolean;
}

export interface PlannedTexts {
  states: Record<OccurrenceState, string>;
  late: (days: number) => string;
  kinds: Record<PlannedItem["kind"], string>;
  estimatedAmount: string;
  probable: string;
  adjusted: string;
  dueOn: (date: string) => string;
  on: (date: string) => string;
  kpis: { awaiting: string; awaitingMeta: (late: number) => string; upcoming: string; upcomingMeta: string; confirmed: string; confirmedMeta: string; ignored: string; ignoredMeta: string };
  list: string;
  calendar: string;
  newRule: string;
  rules: string;
  note: string;
  sections: { awaiting: string; upcoming: string; confirmed: string; ignored: string; count: (n: number) => string; nothing: string; none: string; pending: (n: number) => string };
  confirm: string;
  match: string;
  more: string;
  restore: string;
  unmatch: string;
  transaction: string;
  menu: { adjust: string; adjustSub: string; ignore: string; ignoreSub: string; rule: string; ruleSub: string };
  empty: { title: string; text: string; action: string };
  weekdays: string[];
  prevMonth: string;
  nextMonth: string;
  confirmPanel: {
    title: (name: string) => string;
    adjustTitle: (name: string) => string;
    due: (date: string) => string;
    known: string;
    estimated: string;
    info: string;
    adjustInfo: string;
    amount: string;
    gap: string;
    date: string;
    scope: string;
    once: string;
    rule: string;
    principal: string;
    interest: string;
    fees: string;
    splitError: string;
    type: string;
    category: string;
    account: string;
    ruleLabel: string;
    duplicateWarning: string;
    matchInstead: string;
    ignoreOnce: string;
    save: string;
    done: (date: string) => string;
    adjustSave: string;
    adjustClear: string;
    adjustDone: string;
    reason: string;
    invalid: string;
  };
  matchPanel: { title: (name: string) => string; context: (date: string) => string; text: string; score: string; reasons: Record<string, string>; action: string; emptyTitle: string; emptyText: string; confirmInstead: string; done: string; loading: string };
  ignoreDialog: { title: (name: string, date: string) => string; occurrence: string; ignored: string; rule: string; unchanged: string; projections: string; removed: string; reason: string; confirm: string; done: string };
  reopened: string;
  unmatched: string;
}

type Mode = { kind: "confirm" | "adjust" | "match"; item: PlannedItem } | null;

const STATE_TONE: Record<OccurrenceState, "warning" | "neutral" | "success" | "outline"> = { awaiting: "warning", upcoming: "neutral", confirmed: "success", ignored: "outline" };
const STATE_ICON = { awaiting: Clock, upcoming: CalendarClock, confirmed: CircleCheck, ignored: CircleSlash };
const fmtInput = (agorot: number) => (agorot / 100).toFixed(2).replace(".", ",");

export function PlannedView({
  items,
  today,
  month,
  view,
  locale,
  c,
  fig,
}: {
  items: PlannedItem[];
  today: string;
  month: string;
  view: "list" | "calendar";
  locale: Locale;
  c: CommonTexts;
  fig: FigureTexts;
}) {
  const t = usePlanningTexts().planned.page;
  const router = useRouter();
  const path = usePathname();
  const [mode, setMode] = useState<Mode>(null);
  const [ignoring, setIgnoring] = useState<PlannedItem | null>(null);
  const day = (d: string) => formatDay(d, locale, { today });
  const in30 = addDays(today, 30);
  const curMonth = monthOf(today);
  const awaiting = items.filter((o) => o.state === "awaiting");
  const upcoming = items.filter((o) => o.state === "upcoming" && compareDates(o.date, in30) <= 0);
  const confirmed = items.filter((o) => o.state === "confirmed" && monthOf(o.tx?.date ?? o.date) === curMonth);
  const ignored = items.filter((o) => o.state === "ignored");
  const out = upcoming.filter((o) => o.kind !== "income" && o.kind !== "recv_pay").reduce((a, o) => a + o.amount, 0);
  const go = (q: Record<string, string>) => router.replace(`${path}?${new URLSearchParams({ view, month, ...q })}`);
  const { run, error } = useRun(c);

  if (items.length === 0)
    return (
      <EmptyState
        icon={<CalendarClock className="ex-ic ex-ic--lg" />}
        title={t.empty.title}
        actions={
          <Link href="/settings/recurring/new" className="ex-btn ex-btn--primary">
            {t.empty.action}
          </Link>
        }
      >
        {t.empty.text}
      </EmptyState>
    );

  const row = (o: PlannedItem) => {
    const Icon = STATE_ICON[o.state];
    return (
      <div key={`${o.ruleId}:${o.dueDate}`} className={`ex-txn ${o.state === "confirmed" ? "" : "ex-txn--expected"} rc-row rc-row--${o.state}`} data-testid="occurrence">
        <span className="ex-txn__icon">
          <Icon className="ex-ic" aria-hidden />
        </span>
        <div className="ex-txn__main">
          <div className="ex-txn__title" dir="auto">{o.ruleName}</div>
          <div className="ex-txn__sub">
            <Badge tone={STATE_TONE[o.state]}>
              {t.states[o.state]}
              {o.state === "awaiting" && o.overdueDays > 0 ? ` · ${t.late(o.overdueDays)}` : ""}
            </Badge>
            {o.kind !== "expense" ? (
              <span className={`ex-op ex-op--${o.kind === "income" || o.kind === "recv_pay" ? "in" : "out"}`} style={{ height: 20 }}>
                {t.kinds[o.kind]}
              </span>
            ) : null}
            {o.category ? <span>{o.category}</span> : null}
            <span className="ex-dot-sep" />
            <span>{o.frequency}</span>
            {!o.amountKnown ? (
              <>
                <span className="ex-dot-sep" />
                <span>{t.estimatedAmount}</span>
              </>
            ) : null}
            {o.adjusted && o.state !== "confirmed" ? <Badge tone="warning">{t.adjusted}</Badge> : null}
            {o.probable ? <Badge tone="info">{t.probable}</Badge> : null}
            {o.tx ? (
              <>
                <span className="ex-dot-sep" />
                <span>
                  <Link2 className="ex-ic ex-ic--sm" aria-hidden /> {o.tx.label} · {day(o.tx.date)}
                </span>
              </>
            ) : null}
          </div>
        </div>
        <div className="ex-txn__end">
          {o.tx ? (
            <Amount value={o.tx.amount} t={fig} direction={o.kind === "income" || o.kind === "recv_pay" ? "in" : undefined} />
          ) : (
            <Amount value={o.amount} t={fig} estimated={!o.amountKnown} direction={o.kind === "income" || o.kind === "recv_pay" ? "in" : undefined} />
          )}
          <span className="ex-subtle" style={{ fontSize: 12 }}>
            {o.state === "confirmed" ? t.on(day(o.tx?.date ?? o.date)) : t.dueOn(day(o.date))}
          </span>
          <span className="ex-row" style={{ gap: 4 }}>
            {o.state === "awaiting" || o.state === "upcoming" ? (
              <>
                <Button size="sm" variant="secondary" onClick={() => setMode({ kind: "confirm", item: o })}>
                  {t.confirm}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setMode({ kind: "match", item: o })}>
                  {t.match}
                </Button>
                <Dropdown>
                  <Dropdown.Trigger className="ex-btn ex-btn--ghost ex-btn--icon ex-btn--sm" aria-label={t.more}>
                    <Ellipsis className="ex-ic ex-ic--sm" aria-hidden />
                  </Dropdown.Trigger>
                  <MenuPopover>
                    <Dropdown.Menu
                      aria-label={t.more}
                      onAction={(k) => {
                        if (k === "adjust") setMode({ kind: "adjust", item: o });
                        else if (k === "ignore") setIgnoring(o);
                        else router.push(`/settings/recurring/${o.ruleId}/edit`);
                      }}
                    >
                      <Dropdown.Item id="adjust" textValue={t.menu.adjust}>
                        <span>
                          {t.menu.adjust}
                          <span className="ex-menu__sub">{t.menu.adjustSub}</span>
                        </span>
                      </Dropdown.Item>
                      <Dropdown.Item id="ignore" textValue={t.menu.ignore}>
                        <span>
                          {t.menu.ignore}
                          <span className="ex-menu__sub">{t.menu.ignoreSub}</span>
                        </span>
                      </Dropdown.Item>
                      <Dropdown.Item id="rule" textValue={t.menu.rule}>
                        <span>
                          {t.menu.rule}
                          <span className="ex-menu__sub">{t.menu.ruleSub}</span>
                        </span>
                      </Dropdown.Item>
                    </Dropdown.Menu>
                  </MenuPopover>
                </Dropdown>
              </>
            ) : o.state === "ignored" ? (
              <Button size="sm" variant="ghost" onClick={() => void run(() => reopenOccurrenceAction(o.ruleId, o.dueDate), t.reopened)}>
                {t.restore}
              </Button>
            ) : o.how === "matched" ? (
              <Button size="sm" variant="ghost" onClick={() => void run(() => reopenOccurrenceAction(o.ruleId, o.dueDate), t.unmatched)}>
                {t.unmatch}
              </Button>
            ) : null}
          </span>
        </div>
      </div>
    );
  };

  const calendar = () => {
    const days = daysInMonth(month);
    const lead = isoWeekday(`${month}-01`) - 1;
    const cells = [];
    for (let i = 0; i < lead; i++) cells.push(<div key={`p${i}`} className="rc-cal__c rc-cal__c--pad" />);
    for (let d = 1; d <= days; d++) {
      const date = `${month}-${String(d).padStart(2, "0")}`;
      const its = items.filter((o) => (o.tx?.date ?? o.date) === date);
      cells.push(
        <div key={date} className={`rc-cal__c ${date === today ? "rc-cal__c--today" : ""}`}>
          <span className="rc-cal__d">{d}</span>
          {its.map((o) => {
            const Icon = STATE_ICON[o.state];
            return (
              <button
                key={`${o.ruleId}:${o.dueDate}`}
                type="button"
                className={`rc-cal__i rc-cal__i--${o.state}`}
                title={o.ruleName}
                onClick={() => (o.state === "awaiting" || o.state === "upcoming" ? setMode({ kind: "confirm", item: o }) : undefined)}
              >
                <Icon className="ex-ic ex-ic--sm" aria-hidden />
                <span>{o.ruleName}</span>
              </button>
            );
          })}
        </div>,
      );
    }
    return (
      <div className="ex-card">
        <div className="ex-card__head">
          <Button variant="ghost" size="sm" iconOnly label={t.prevMonth} icon={<ChevronLeft className="ex-ic ex-ic--sm ex-ic--flip" aria-hidden />} onClick={() => go({ month: shiftMonth(month, -1) })} />
          <span className="ex-card__title" style={{ textAlign: "center" }}>
            {formatMonth(month, locale)}
          </span>
          <Button variant="ghost" size="sm" iconOnly label={t.nextMonth} icon={<ChevronRight className="ex-ic ex-ic--sm ex-ic--flip" aria-hidden />} onClick={() => go({ month: shiftMonth(month, 1) })} />
        </div>
        <div className="ex-card__body">
          <div className="rc-cal">
            {t.weekdays.map((w) => (
              <div key={w} className="rc-cal__h">
                {w}
              </div>
            ))}
            {cells}
          </div>
          <div className="ex-row" style={{ gap: 14, fontSize: 12, marginTop: 10, flexWrap: "wrap" }}>
            {(Object.keys(t.states) as OccurrenceState[]).map((k) => (
              <span key={k} className="ex-row" style={{ gap: 4 }}>
                <span className={`rc-cal__i rc-cal__i--${k}`} style={{ width: 14, height: 14, padding: 0 }} />
                {t.states[k]}
              </span>
            ))}
          </div>
        </div>
      </div>
    );
  };

  return (
    <div className="ex-stack">
      <div className="ov-kpis" style={{ ["--n" as string]: 4 }}>
        <Kpi label={t.kpis.awaiting} value={awaiting.length} meta={t.kpis.awaitingMeta(awaiting.filter((o) => o.overdueDays > 0).length)} />
        <Kpi
          label={t.kpis.upcoming}
          value={upcoming.length}
          meta={
            <>
              {t.kpis.upcomingMeta} <Amount value={out} t={fig} estimated={upcoming.some((o) => !o.amountKnown)} />
            </>
          }
        />
        <Kpi label={t.kpis.confirmed} value={confirmed.length} meta={t.kpis.confirmedMeta} />
        <Kpi label={t.kpis.ignored} value={ignored.length} meta={t.kpis.ignoredMeta} />
      </div>
      <div className="ex-row" style={{ gap: 8, flexWrap: "wrap" }}>
        <Segmented
          value={view}
          onChange={(v) => go({ view: v })}
          options={[
            { value: "list", label: t.list },
            { value: "calendar", label: t.calendar },
          ]}
          aria-label={t.list}
        />
        <span style={{ flex: 1 }} />
        <Link href="/settings/recurring" className="ex-btn ex-btn--ghost ex-btn--sm">
          {t.rules}
        </Link>
        <Link href="/settings/recurring/new" className="ex-btn ex-btn--secondary ex-btn--sm">
          <Plus className="ex-ic ex-ic--sm" aria-hidden />
          {t.newRule}
        </Link>
      </div>
      <div className="ex-alert ex-alert--info ex-alert--inline">
        <Info className="ex-ic" aria-hidden />
        <div className="ex-alert__body">{t.note}</div>
      </div>
      {error ? <Alert severity="danger">{error}</Alert> : null}
      {view === "calendar" ? (
        calendar()
      ) : (
        <>
          <Section
            id="txn:rc-aw"
            title={t.sections.awaiting}
            icon={Clock}
            summary={t.sections.count(awaiting.length)}
            tools={awaiting.length ? <Badge tone="warning">{t.sections.pending(awaiting.length)}</Badge> : undefined}
            flush
          >
            {awaiting.length ? awaiting.map(row) : <div className="ex-subtle" style={{ padding: 16 }}>{t.sections.nothing}</div>}
          </Section>
          <Section id="txn:rc-up" title={t.sections.upcoming} icon={CalendarClock} summary={t.sections.count(upcoming.length)} flush>
            {upcoming.length ? upcoming.map(row) : <div className="ex-subtle" style={{ padding: 16 }}>{t.sections.none}</div>}
          </Section>
          <Section id="txn:rc-co" title={t.sections.confirmed} icon={CalendarCheck} summary={t.sections.count(confirmed.length)} flush>
            {confirmed.length ? confirmed.map(row) : <div className="ex-subtle" style={{ padding: 16 }}>{t.sections.none}</div>}
          </Section>
          <Section id="txn:rc-ig" title={t.sections.ignored} icon={CalendarX} summary={t.sections.count(ignored.length)} flush defaultClosed={ignored.length === 0}>
            {ignored.length ? ignored.map(row) : <div className="ex-subtle" style={{ padding: 16 }}>{t.sections.none}</div>}
          </Section>
        </>
      )}
      <OccurrencePanel mode={mode} setMode={setMode} onIgnore={(o) => setIgnoring(o)} today={today} locale={locale} t={t} c={c} fig={fig} />
      {ignoring ? (
        <IgnoreDialog item={ignoring} onClose={() => setIgnoring(null)} day={day} t={t} c={c} fig={fig} onDone={() => setMode(null)} />
      ) : null}
    </div>
  );
}

function IgnoreDialog({ item, onClose, onDone, day, t, c, fig }: { item: PlannedItem; onClose: () => void; onDone: () => void; day: (d: string) => string; t: PlannedTexts; c: CommonTexts; fig: FigureTexts }) {
  const k = t.ignoreDialog;
  const [reason, setReason] = useState("");
  const { run, error } = useRun(c);
  return (
    <ConfirmDialog
      isOpen
      onClose={onClose}
      title={k.title(item.ruleName, day(item.date))}
      confirmLabel={k.confirm}
      cancelLabel={c.cancel}
      error={error}
      onConfirm={async () => {
        if (await run(() => ignoreOccurrenceAction(item.ruleId, item.dueDate, reason.trim()), k.done)) {
          onClose();
          onDone();
        }
      }}
      impact={[
        { label: k.occurrence, note: <b>{k.ignored}</b> },
        { label: k.rule, note: <b>{k.unchanged}</b> },
        { label: k.projections, note: <b><Amount value={item.amount} t={fig} /> {k.removed}</b> },
      ]}
    >
      <Field label={k.reason} optional={c.optional}>
        <TextInput value={reason} onChange={setReason} maxLength={300} />
      </Field>
    </ConfirmDialog>
  );
}

function OccurrencePanel({
  mode,
  setMode,
  onIgnore,
  today,
  locale,
  t,
  c,
  fig,
}: {
  mode: Mode;
  setMode: (m: Mode) => void;
  onIgnore: (o: PlannedItem) => void;
  today: string;
  locale: Locale;
  t: PlannedTexts;
  c: CommonTexts;
  fig: FigureTexts;
}) {
  const mobile = useIsMobile();
  const o = mode?.item ?? null;
  const key = mode ? `${mode.kind}:${mode.item.ruleId}:${mode.item.dueDate}` : "none";
  return (
    <Drawer.Backdrop isOpen={!!mode} onOpenChange={(v: boolean) => !v && setMode(null)}>
      <Drawer.Content placement={mobile ? "bottom" : "right"}>
        <Drawer.Dialog aria-label={o?.ruleName ?? t.confirm} className="ex-panel-drawer">
          {mode && o ? (
            mode.kind === "match" ? (
              <MatchBody key={key} item={o} setMode={setMode} today={today} locale={locale} t={t} c={c} fig={fig} />
            ) : (
              <ConfirmBody key={key} item={o} adjust={mode.kind === "adjust"} setMode={setMode} onIgnore={onIgnore} today={today} locale={locale} t={t} c={c} />
            )
          ) : null}
        </Drawer.Dialog>
      </Drawer.Content>
    </Drawer.Backdrop>
  );
}

type Candidate = { id: string; score: number; reasons: string[]; date: string; amount: number };

/** Existing transactions that may already be this occurrence (null while loading). */
function useCandidates(o: PlannedItem | null): Candidate[] | null {
  const [found, setFound] = useState<{ key: string; list: Candidate[] } | null>(null);
  const key = o ? `${o.ruleId}:${o.dueDate}` : "";
  useEffect(() => {
    if (!o) return;
    let live = true;
    void candidatesAction(o.ruleId, o.dueDate).then((r) => {
      if (live) setFound({ key: `${o.ruleId}:${o.dueDate}`, list: r.ok ? r.data : [] });
    });
    return () => {
      live = false;
    };
  }, [o]);
  return found && found.key === key ? found.list : null;
}

function ConfirmBody({
  item: o,
  adjust,
  setMode,
  onIgnore,
  today,
  locale,
  t,
  c,
}: {
  item: PlannedItem;
  adjust: boolean;
  setMode: (m: Mode) => void;
  onIgnore: (o: PlannedItem) => void;
  today: string;
  locale: Locale;
  t: PlannedTexts;
  c: CommonTexts;
}) {
  const k = t.confirmPanel;
  const day = (d: string) => formatDay(d, locale, { today });
  const [amount, setAmount] = useState(fmtInput(o.amount));
  const [date, setDate] = useState(adjust ? o.date : compareDates(o.date, today) > 0 ? today : o.date);
  const [scope, setScope] = useState<"once" | "rule">("once");
  const [split, setSplit] = useState({ p: "", i: "", f: "" });
  const [reason, setReason] = useState("");
  const [tried, setTried] = useState(false);
  const found = useCandidates(adjust ? null : o);
  const cands = found?.length ?? 0;
  const { run, error, pending } = useRun(c);
  const value = agorotOf(amount);
  const P = agorotOf(split.p) ?? 0;
  const I = agorotOf(split.i) ?? 0;
  const F = agorotOf(split.f) ?? 0;
  const loan = o.kind === "loan_pay";
  const splitBad = loan && value !== null && P + I + F !== value;
  const confirm = async () => {
    setTried(true);
    if (value === null || !date || compareDates(date, today) > 0 || splitBad) return;
    const components = loan ? { principal: P, interest: I, fees: F } : null;
    if (await run(() => confirmOccurrenceAction({ ruleId: o.ruleId, dueDate: o.dueDate, amount: value, date, components, scope }), k.done(day(date)))) setMode(null);
  };
  const saveAdjust = async (clear: boolean) => {
    setTried(true);
    if (!clear && (value === null || !date)) return;
    const ok = await run(
      () => adjustOccurrenceAction(o.ruleId, o.dueDate, clear ? null : value === o.amount && !o.adjusted ? null : value, clear ? null : date === o.dueDate ? null : date, reason.trim()),
      k.adjustDone,
    );
    if (ok) setMode(null);
  };
  return (
    <>
      <Drawer.Header>
        <Drawer.Heading>{adjust ? k.adjustTitle(o.ruleName) : k.title(o.ruleName)}</Drawer.Heading>
        <Drawer.CloseTrigger aria-label={c.close} />
      </Drawer.Header>
      <Drawer.Body>
        <div className="ex-stack" style={{ padding: 16 }}>
          <div className="ex-row" style={{ gap: 8, flexWrap: "wrap" }}>
            <Badge tone="neutral">{k.due(day(o.dueDate))}</Badge>
            <Badge tone="outline">{o.amountKnown ? k.known : k.estimated}</Badge>
          </div>
          <Alert severity="info">{adjust ? k.adjustInfo : k.info}</Alert>
          <Field label={k.amount} error={tried && value === null ? k.invalid : null} help={value !== null && value !== o.amount ? `${k.gap} ${fmtInput(value - o.amount)}` : undefined}>
            <MoneyInput value={amount} onChange={setAmount} label={k.amount} invalid={tried && value === null} />
          </Field>
          <Field label={k.date} error={tried && !adjust && compareDates(date, today) > 0 ? k.invalid : null}>
            <TextInput type="date" value={date} onChange={setDate} max={adjust ? undefined : today} />
          </Field>
          {!adjust && value !== null && value !== o.amount ? (
            <Field label={k.scope}>
              <Segmented
                value={scope}
                onChange={setScope}
                options={[
                  { value: "once", label: k.once },
                  { value: "rule", label: k.rule },
                ]}
                aria-label={k.scope}
              />
            </Field>
          ) : null}
          {!adjust && loan ? (
            <div className="cm-form">
              <Field label={k.principal}>
                <MoneyInput value={split.p} onChange={(v) => setSplit({ ...split, p: v })} label={k.principal} />
              </Field>
              <Field label={k.interest}>
                <MoneyInput value={split.i} onChange={(v) => setSplit({ ...split, i: v })} label={k.interest} />
              </Field>
              <Field label={k.fees}>
                <MoneyInput value={split.f} onChange={(v) => setSplit({ ...split, f: v })} label={k.fees} />
              </Field>
            </div>
          ) : null}
          {!adjust && splitBad && tried ? <Alert severity="danger">{k.splitError}</Alert> : null}
          {adjust ? (
            <Field label={k.reason} optional={c.optional}>
              <TextInput value={reason} onChange={setReason} maxLength={300} />
            </Field>
          ) : null}
          <dl className="ov-dl">
            <dt>{k.type}</dt>
            <dd>{t.kinds[o.kind]}</dd>
            {o.category ? (
              <>
                <dt>{k.category}</dt>
                <dd>{o.category}</dd>
              </>
            ) : null}
            <dt>{k.account}</dt>
            <dd>{o.pay}</dd>
            <dt>{k.ruleLabel}</dt>
            <dd>{o.frequency}</dd>
          </dl>
          {!adjust && cands ? (
            <Alert severity="warning" actions={<Button variant="link" onClick={() => setMode({ kind: "match", item: o })}>{k.matchInstead}</Button>}>
              {k.duplicateWarning}
            </Alert>
          ) : null}
          {error ? <Alert severity="danger">{error}</Alert> : null}
        </div>
      </Drawer.Body>
      <Drawer.Footer>
        {adjust ? (
          <>
            {o.adjusted ? (
              <Button variant="ghost" size="sm" onClick={() => void saveAdjust(true)} disabled={pending}>
                {k.adjustClear}
              </Button>
            ) : null}
            <span style={{ flex: 1 }} />
            <Button variant="primary" size="sm" onClick={() => void saveAdjust(false)} disabled={pending}>
              {k.adjustSave}
            </Button>
          </>
        ) : (
          <>
            <Button variant="ghost" size="sm" onClick={() => onIgnore(o)}>
              {k.ignoreOnce}
            </Button>
            <span style={{ flex: 1 }} />
            <Button variant="primary" size="sm" onClick={() => void confirm()} disabled={pending}>
              {k.save}
            </Button>
          </>
        )}
      </Drawer.Footer>
    </>
  );
}

function MatchBody({ item: o, setMode, today, locale, t, c, fig }: { item: PlannedItem; setMode: (m: Mode) => void; today: string; locale: Locale; t: PlannedTexts; c: CommonTexts; fig: FigureTexts }) {
  const k = t.matchPanel;
  const day = (d: string) => formatDay(d, locale, { today });
  const cands = useCandidates(o);
  const { run, error, pending } = useRun(c);
  return (
    <>
      <Drawer.Header>
        <Drawer.Heading>{k.title(o.ruleName)}</Drawer.Heading>
        <Drawer.CloseTrigger aria-label={c.close} />
      </Drawer.Header>
      <Drawer.Body>
        <div className="ex-stack" style={{ padding: "12px 16px" }}>
          <span className="ex-subtle" style={{ fontSize: 12 }}>
            {k.context(day(o.date))} · <Amount value={o.amount} t={fig} />
          </span>
          <span className="ex-subtle" style={{ fontSize: 12 }}>
            {k.text}
          </span>
          {cands === null ? <span className="ex-subtle">{k.loading}</span> : null}
          {cands && cands.length === 0 ? (
            <EmptyState icon={<Link2 className="ex-ic ex-ic--lg" />} title={k.emptyTitle}>
              {k.emptyText}
            </EmptyState>
          ) : null}
          {cands?.map((x) => (
            <div className="ov-li" key={x.id}>
              <span className="rc-score" title={k.score}>
                {x.score}
              </span>
              <span className="ov-li__main">
                <span className="ov-li__t">{day(x.date)}</span>
                <span className="ex-subtle" style={{ fontSize: 12 }}>
                  {x.reasons.map((r) => k.reasons[r] ?? r).join(" · ")}
                </span>
              </span>
              <Amount value={x.amount} t={fig} />
              <Button
                variant="secondary"
                size="sm"
                disabled={pending}
                onClick={async () => {
                  if (await run(() => matchOccurrenceAction(o.ruleId, o.dueDate, x.id), k.done)) setMode(null);
                }}
              >
                {k.action}
              </Button>
            </div>
          ))}
          {error ? <Alert severity="danger">{error}</Alert> : null}
        </div>
      </Drawer.Body>
      <Drawer.Footer>
        <span style={{ flex: 1 }} />
        <Button variant="secondary" size="sm" onClick={() => setMode({ kind: "confirm", item: o })}>
          {k.confirmInstead}
        </Button>
      </Drawer.Footer>
    </>
  );
}
