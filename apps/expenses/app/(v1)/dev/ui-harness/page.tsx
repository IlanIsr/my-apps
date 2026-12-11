/**
 * Test bench of the shared `@repo/ui` primitives (Phase 11, Playwright
 * `ui-primitives.spec.ts`): each one alone, with its value and the number of
 * change events shown, so a test proves « one interaction = one change ».
 * Exists only when the E2E server sets `EXPENSES_UI_HARNESS=1` — 404
 * everywhere else, production included. No data, no service call.
 */
import { notFound } from "next/navigation";

import { Harness } from "./Harness";

export const dynamic = "force-dynamic";

export default function Page() {
  if (process.env.EXPENSES_UI_HARNESS !== "1" || process.env.VERCEL_ENV === "production") notFound();
  return <Harness />;
}
