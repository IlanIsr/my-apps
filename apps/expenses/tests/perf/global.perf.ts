/** Perf setup: Clerk's testing token only — the `e2e` branch keeps the synthetic data the journeys left (no reset). */
import { clerkSetup } from "@clerk/testing/playwright";

import { e2eEnv } from "../e2e/env";

export default async function globalSetup() {
  e2eEnv();
  await clerkSetup();
}
