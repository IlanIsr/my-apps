/**
 * Phase 13 — what a running deployment answers under each maintenance mode, request by request (status codes only):
 * pages and API, reads and writes (a server action is a POST carrying `Next-Action`), the job routes.
 *
 *   node scripts/cutover/http-check.mjs --base <url> --expect closed|read-only|off [--v1]
 */
import process from "node:process";

import { arg, flag, run, say, stop } from "./lib.mjs";

run(async () => {
  const base = arg("--base") ?? stop("usage: --base <url> --expect closed|read-only|off");
  const expect = arg("--expect");
  if (!["closed", "read-only", "off"].includes(expect)) stop("--expect closed|read-only|off");
  const v1 = flag("--v1");
  const probes = [
    ["GET", v1 ? "/statistics" : "/", "read"],
    ["HEAD", v1 ? "/transactions" : "/stats", "read"],
    ["POST", v1 ? "/transactions" : "/", "write"],
    ["POST", v1 ? "/settings/general" : "/categories", "write"],
    ["PUT", "/api/exports", "write"],
    ["DELETE", "/api/reports/x", "write"],
    ...(v1 ? [["GET", "/api/cron/jobs", "job"], ["POST", "/api/jobs/run", "job"]] : []),
  ];
  let ok = true;
  for (const [method, path, nature] of probes) {
    const res = await fetch(`${base}${path}`, { method, redirect: "manual", headers: method === "POST" ? { "Next-Action": "0".repeat(40), "content-type": "text/plain;charset=UTF-8" } : {}, body: method === "POST" ? "[]" : undefined });
    const blocked = res.status === 503 && (res.headers.get("content-type") ?? "").match(/text\/html|application\/json/) && res.headers.get("retry-after") === "300";
    const shouldBlock = expect === "closed" || (expect === "read-only" && nature !== "read");
    const pass = shouldBlock ? !!blocked : !blocked;
    say(pass, `${method} ${path} (${nature}) → ${res.status}${shouldBlock ? " — maintenance answer" : " — reaches the application"}`);
    ok &&= pass;
  }
  return ok ? 0 : 1;
});
