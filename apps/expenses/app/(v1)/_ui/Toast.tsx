"use client";

/**
 * Transient confirmations ("Préférence enregistrée"), design `flash()`: one at
 * a time, role=status.
 *
 * UI-025: the region lives in the top layer — a portal at the end of the
 * page marked `data-react-aria-top-layer`, above dialogs — so a confirmation
 * given while a dialog stays open (« Ajouter et continuer ») is both seen
 * (never under the dialog's backdrop) and announced (React Aria hides
 * everything outside an open dialog from assistive technology, except the
 * top layer). Each message is a new announcement, even the same text twice
 * in a row; it stays 5 s (longer with an action) and can offer one action
 * (« Voir l'opération »). Messages never carry amounts.
 */

import Link from "next/link";
import { createContext, useCallback, useContext, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";

export interface ToastOptions {
  /** One follow-up link, e.g. to the created operation. */
  action?: { label: string; href: string };
}

type Show = (message: string, opts?: ToastOptions) => void;
const ToastContext = createContext<Show>(() => {});

const subscribe = () => () => {};

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toast, setToast] = useState<{ id: number; message: string; action?: ToastOptions["action"] } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const seq = useRef(0);
  const mounted = useSyncExternalStore(subscribe, () => true, () => false);
  const show = useCallback<Show>((message, opts) => {
    seq.current += 1;
    setToast({ id: seq.current, message, action: opts?.action });
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setToast(null), opts?.action ? 8000 : 5000);
  }, []);
  const region = (
    <div
      aria-live="polite"
      data-react-aria-top-layer="true"
      data-testid="toast-region"
      className="pointer-events-none fixed inset-x-0 bottom-6 z-[200] flex justify-center px-4 max-[719px]:bottom-[calc(var(--fab)+var(--space-6))]"
    >
      {toast ? (
        // a new key per message: the same text twice is announced twice
        <div key={toast.id} className="ex-toast pointer-events-auto" role="status">
          <span>{toast.message}</span>
          {toast.action ? (
            <Link className="ex-toast__action" href={toast.action.href} onClick={() => setToast(null)}>
              {toast.action.label}
            </Link>
          ) : null}
        </div>
      ) : null}
    </div>
  );
  return (
    <ToastContext.Provider value={show}>
      {children}
      {mounted ? createPortal(region, document.body) : null}
    </ToastContext.Provider>
  );
}

export const useToast = () => useContext(ToastContext);
