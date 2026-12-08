/**
 * Entry point of the Expenses CLI (see scripts/cli.ts and docs/v1/CLI.md):
 *
 *   pnpm --filter expenses cli <command> --env preprod --owner <user id> [--json] [--apply]
 *
 * The database is the one of `--env`, and only if its Neon endpoint is the
 * environment's (scripts/cli-targets.json). Production needs
 * `--env prod --confirm-prod` and `EXPENSES_PROD_DATABASE_URL`.
 */
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { financialToday } from "@/domain/dates";

import { CliError, cliFailure, parseArgs, runCli } from "./cli";

const root = fileURLToPath(new URL("..", import.meta.url));
const write = (s: string) => process.stdout.write(`${s}\n`);
// operational messages and errors: stderr, codes only (never data, credentials or connection strings)
const log = (s: string) => process.stderr.write(`${s}\n`);

interface Target {
  endpointId: string;
  urlVar: string;
  envFile?: string;
}

async function main(): Promise<number> {
  const argv = process.argv.slice(2);
  const { flags } = parseArgs(argv);
  const env = typeof flags.env === "string" ? flags.env : null;
  const targets = JSON.parse(readFileSync(`${root}/scripts/cli-targets.json`, "utf8")) as Record<string, Target | string>;
  const target = env ? targets[env] : undefined;
  if (!env || !target || typeof target === "string") throw new CliError("missing or unknown --env (preprod, e2e, test, real, prod)");
  if (env === "prod" && flags["confirm-prod"] !== true) throw new CliError("production needs --confirm-prod");
  if (target.envFile && existsSync(`${root}/${target.envFile}`) && !process.env[target.urlVar]) process.loadEnvFile(`${root}/${target.envFile}`);
  const url = process.env[target.urlVar];
  if (!url) throw new CliError(`${target.urlVar} is not set`);
  const endpoint = new URL(url).hostname.split(".")[0]!.replace(/-pooler$/, "");
  if (endpoint !== target.endpointId) throw new CliError(`the database of ${target.urlVar} is not the ${env} database`);
  process.env.DATABASE_URL = url;
  const { finDb, closeFinDb } = await import("@/db/fin-client");
  try {
    const needsBrowser = argv.includes("reports") && argv.includes("run");
    const renderer = needsBrowser ? (await import("@/server/pdf")).chromiumRenderer : undefined;
    const mailer = needsBrowser ? (await import("@/server/email")).resendProvider : undefined;
    return await runCli(argv, { db: finDb(), env, today: financialToday(), write, log, renderer, mailer });
  } finally {
    await closeFinDb();
  }
}

main().then(
  (code) => process.exit(code),
  (e) => process.exit(cliFailure(e, log)),
);
