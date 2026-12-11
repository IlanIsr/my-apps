"use client";

/**
 * The browser side of the job queue: asks `/api/jobs/run` to run the
 * owner's due jobs (report PDFs, emails, the closing check), then refreshes
 * the screen. Preview deployments have no cron, so the closing screens also
 * run due work once when they open (`useDueJobs`).
 */
import { useRouter } from "next/navigation";
import { useEffect, useRef } from "react";

export function useJobs() {
  const router = useRouter();
  return () =>
    void fetch("/api/jobs/run", { method: "POST" })
      .catch(() => undefined)
      .finally(() => router.refresh());
}

/** Runs the due jobs once when the screen opens with work waiting. */
export function useDueJobs(pending: number) {
  const run = useJobs();
  const started = useRef(false);
  useEffect(() => {
    if (pending > 0 && !started.current) {
      started.current = true;
      run();
    }
  }, [pending, run]);
}
