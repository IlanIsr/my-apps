"use client";

import { CircleCheck, Mail } from "lucide-react";
import Link from "next/link";
import { useState, useTransition } from "react";

import { useClosingTexts } from "../../../_ui/closing-texts";
import { Button } from "../../../_ui/controls";
import { Alert, EmptyState } from "../../../_ui/feedback";
import { verifyRecipientAction } from "../../../statistics/closings/actions";

export function VerifyRecipient({ token }: { token: string }) {
  const t = useClosingTexts().settings;
  const [state, setState] = useState<"idle" | "done" | "failed">("idle");
  const [pending, start] = useTransition();
  return (
    <div className="ex-card">
      <EmptyState
        icon={state === "done" ? <CircleCheck className="ex-ic" aria-hidden /> : <Mail className="ex-ic" aria-hidden />}
        title={state === "done" ? t.verifyDone : t.verifyTitle}
        actions={
          state === "done" ? (
            <Link className="ex-btn ex-btn--secondary" href="/settings/reports">
              {t.title}
            </Link>
          ) : (
            <Button variant="primary" disabled={pending || !token} onClick={() => start(async () => setState((await verifyRecipientAction(token)).ok ? "done" : "failed"))}>
              {t.verifyButton}
            </Button>
          )
        }
      >
        {state === "idle" ? t.verifyText : null}
        {state === "failed" ? <Alert severity="danger">{t.verifyFailed}</Alert> : null}
      </EmptyState>
    </div>
  );
}
