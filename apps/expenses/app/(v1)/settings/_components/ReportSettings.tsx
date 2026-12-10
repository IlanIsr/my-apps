"use client";

/**
 * Settings › Rapports et e-mail (spec §37): the verified recipient, the
 * automatic send after each closing, link or — only with an explicit opt-in —
 * the PDF attached, and the report language.
 */

import { CircleCheck, Clock, TriangleAlert } from "lucide-react";
import { useState } from "react";

import type { Preferences } from "@/domain/preferences";

import { useClosingTexts } from "../../_ui/closing-texts";
import { Button, Checkbox, ChoiceCards, Field, Select, TextInput, Toggle } from "../../_ui/controls";
import { Alert, Badge } from "../../_ui/feedback";
import { Section } from "../../_ui/Section";
import { removeRecipientAction, saveReportPrefsAction, setRecipientAction } from "../../statistics/closings/actions";
import { useRun } from "../../statistics/finances/_components/kit";
import type { CommonTexts } from "./common";
import type { ChangeKind } from "./registry";
import type { SettingsNavTexts } from "./SettingsNav";
import { type ChangeKindTexts, StHead } from "./StHead";

export function ReportSettingsView({
  prefs,
  recipient,
  mailAvailable,
  c,
  nav,
  kinds,
}: {
  prefs: Preferences["reports"];
  recipient: { address: string; verified: boolean; pending: boolean } | null;
  /** D-4: false while this deployment has no email provider — said up front; the reports stay available as PDF. */
  mailAvailable: boolean;
  c: CommonTexts;
  nav: SettingsNavTexts;
  kinds: Record<ChangeKind, ChangeKindTexts>;
}) {
  const t = useClosingTexts().settings;
  const r = useClosingTexts().reports;
  const { run, pending, error, setError } = useRun(c);
  const [cfg, setCfg] = useState(prefs);
  const [address, setAddress] = useState(recipient?.address ?? "");
  const [mailError, setMailError] = useState<string | null>(null);
  const valid = /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(address.trim());
  return (
    <div>
      <StHead page="reports" nav={nav} kinds={kinds} sub={t.sub} />
      <Section id="set:rep-recipient" title={t.recipient}>
        <div className="ex-stack" style={{ gap: 10 }}>
          {mailAvailable ? null : (
            <Alert severity="info" data-testid="mail-off">
              {t.mailOff}
            </Alert>
          )}
          {recipient ? (
            <div className="ex-row" style={{ gap: 8, alignItems: "center", flexWrap: "wrap" }}>
              <b>{recipient.address}</b>
              {recipient.verified ? (
                <Badge tone="success" icon={<CircleCheck className="ex-ic ex-ic--sm" aria-hidden />}>
                  {t.verified}
                </Badge>
              ) : recipient.pending ? (
                <Badge tone="info" icon={<Clock className="ex-ic ex-ic--sm" aria-hidden />}>
                  {t.pending}
                </Badge>
              ) : (
                <Badge tone="warning" icon={<TriangleAlert className="ex-ic ex-ic--sm" aria-hidden />}>
                  {t.unverified}
                </Badge>
              )}
              <Button variant="ghost" size="sm" disabled={pending} onClick={() => void run(() => removeRecipientAction(), t.remove)}>
                {t.remove}
              </Button>
            </div>
          ) : null}
          <Field label={t.address}>
            <TextInput value={address} onChange={setAddress} maxLength={254} invalid={!!address && !valid} />
          </Field>
          <Button
            variant="secondary"
            disabled={!valid || pending}
            onClick={() => {
              setMailError(null);
              setError(null);
              void run(() => setRecipientAction(address.trim()), t.linkSent, (d) => {
                if (!d.sent) setMailError(t.mailErrors[d.code ?? "mail-unavailable"] ?? t.mailErrors["mail-unavailable"]!);
              });
            }}
          >
            {t.sendLink}
          </Button>
          {mailError ? <Alert severity="warning">{mailError}</Alert> : null}
          <span className="ex-help">{t.providerNote}</span>
        </div>
      </Section>
      <Section id="set:rep-send" title={t.auto}>
        <div className="ex-stack" style={{ gap: 12 }}>
          <Toggle checked={cfg.autoSend} onChange={(v) => setCfg({ ...cfg, autoSend: v })} pending={pending}>
            {t.auto}
          </Toggle>
          <span className="ex-help">{t.autoHelp}</span>
          <div className="ex-field">
            <span className="ex-label">{t.mode}</span>
            <ChoiceCards
              aria-label={t.mode}
              value={cfg.mode}
              onChange={(v) => setCfg({ ...cfg, mode: v, attachOptIn: v === "attachment" ? cfg.attachOptIn : false })}
              options={(["link", "attachment"] as const).map((m) => ({ value: m, label: t.modes[m], description: t.modeHelp[m] }))}
            />
          </div>
          {cfg.mode === "attachment" ? (
            <>
              <Checkbox checked={cfg.attachOptIn} onChange={(v) => setCfg({ ...cfg, attachOptIn: v })}>
                {t.optIn}
              </Checkbox>
            </>
          ) : null}
          <span className="ex-help">{t.optInHelp}</span>
          <Field label={t.language}>
            <Select
              aria-label={t.language}
              value={cfg.locale ?? ""}
              onChange={(v) => setCfg({ ...cfg, locale: (v || null) as Preferences["reports"]["locale"] })}
              options={[{ key: "", label: t.sameAsApp }, ...(["fr", "en", "he"] as const).map((l) => ({ key: l, label: r.languages[l] }))]}
            />
          </Field>
        </div>
      </Section>
      {error ? <Alert severity="danger">{error}</Alert> : null}
      <div className="ex-row" style={{ gap: 10, marginTop: 12, justifyContent: "flex-end" }}>
        <Button variant="primary" disabled={pending || (cfg.mode === "attachment" && !cfg.attachOptIn)} onClick={() => void run(() => saveReportPrefsAction(cfg), t.saved)}>
          {t.save}
        </Button>
      </div>
    </div>
  );
}
