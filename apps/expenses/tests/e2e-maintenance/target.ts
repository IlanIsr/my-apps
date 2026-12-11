/**
 * Where the maintenance journey runs.
 * - By default: the synthetic `e2e` branch (owner credential, guarded by `../e2e/env`).
 * - Frozen (Phase 13, R2): a disposable copy of `e2e` whose runtime role is write-frozen like the production candidate
 *   during the cutover. The server gets the frozen runtime credential (`EXPENSES_FROZEN_RUNTIME_URL`); the journey reads
 *   the state with that branch's owner credential (`EXPENSES_FROZEN_OWNER_URL`). Both must be on the same endpoint, and
 *   that endpoint must belong to no environment (never production, preprod, test, the real-data branch or `e2e`).
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { e2eEnv, target as e2eTarget } from "../e2e/env";

const root = fileURLToPath(new URL("../..", import.meta.url));
const endpointOf = (url: string) => new URL(url).hostname.split(".")[0]!.replace(/-pooler$/, "");

export function maintenanceTarget(): { serverUrl: string; stateUrl: string; frozen: boolean } {
  const env = e2eEnv(); // Clerk development keys and the e2e guard, in both modes
  const runtime = process.env.EXPENSES_FROZEN_RUNTIME_URL;
  const owner = process.env.EXPENSES_FROZEN_OWNER_URL;
  if (!runtime && !owner) return { serverUrl: env.databaseUrl, stateUrl: env.databaseUrl, frozen: false };
  if (!runtime || !owner) throw new Error("the frozen run needs both EXPENSES_FROZEN_RUNTIME_URL and EXPENSES_FROZEN_OWNER_URL");
  const ep = endpointOf(runtime);
  if (endpointOf(owner) !== ep) throw new Error("the frozen run's two credentials are not on the same endpoint");
  const targets = JSON.parse(readFileSync(`${root}/scripts/cli-targets.json`, "utf8")) as Record<string, { endpointId?: string }>;
  const known = [...Object.values(targets).flatMap((t) => (t && typeof t === "object" && t.endpointId ? [t.endpointId] : [])), e2eTarget.endpointId, ...e2eTarget.forbiddenEndpointIds];
  if (known.includes(ep)) throw new Error(`refusing the frozen run on ${ep}: it is an environment, not a disposable copy`);
  if (new URL(runtime).username === new URL(owner).username) throw new Error("the frozen run's server credential must be the runtime role, not the owner");
  return { serverUrl: runtime, stateUrl: owner, frozen: true };
}
