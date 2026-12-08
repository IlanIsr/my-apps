/**
 * Writes the explicit, environment-specific owner mapping of the migration
 * (protected folder, refuses to overwrite). The same person has one Clerk id
 * per Clerk instance: production data belongs to the production id; the
 * local / Preview environments sign in on the development instance.
 *
 * - source owner: the single owner of the dump (never rewritten in the source);
 * - `v1-real` (local consultation): the development id that owns the accepted
 *   preprod data, checked against the Clerk development instance;
 * - `production` (cutover): identity — the source id is kept.
 *
 * Prints pass / fail only; ids and the email stay in the protected file / the environment.
 *
 *   node --env-file=.env --env-file=../../.env scripts/legacy-migration/owner-map.mjs --email <the user's address>
 */
import process from "node:process";
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";

import { neon } from "@neondatabase/serverless";

import { DEFAULT_DUMP, PROTECTED_DIR, readSource } from "./source.mjs";
import { endpointOf } from "./target.mjs";

const src = readSource(DEFAULT_DUMP);
const owners = [...new Set(Object.values(src.tables).flatMap((rows) => rows.map((r) => r.owner_id).filter(Boolean)))];
const ok = (label, pass) => (console.log(`${pass ? "pass" : "FAIL"}  ${label}`), pass);
let good = ok("the source has exactly one owner", owners.length === 1);

if (endpointOf(process.env.DATABASE_URL) !== "ep-icy-scene-b92ms1av") throw new Error("refused: DATABASE_URL is not preprod");
const [, devOwners] = await neon(process.env.DATABASE_URL).transaction((tx) => [tx`select 1`, tx`select distinct owner_id from fin.user_preferences`], { readOnly: true });
good = ok("the accepted preprod data has exactly one owner (the development id)", devOwners.length === 1) && good;
const dev = devOwners[0]?.owner_id;
good = ok("the development id differs from the production id", Boolean(dev) && dev !== owners[0]) && good;

const key = process.env.CLERK_SECRET_KEY ?? "";
if (!key.startsWith("sk_test_")) throw new Error("refused: not a Clerk development key");
const res = await fetch(`https://api.clerk.com/v1/users/${dev}`, { headers: { authorization: `Bearer ${key}` } });
const user = res.ok ? await res.json() : null;
const emails = (user?.email_addresses ?? []).map((e) => e.email_address.toLowerCase());
const expected = (process.argv.includes("--email") ? process.argv[process.argv.indexOf("--email") + 1] : "").toLowerCase();
const emailMatches = Boolean(expected) && emails.includes(expected);
good = ok("the development id exists on the Clerk development instance and carries the user's address", emailMatches) && good;

if (!good) process.exit(1);
const sha = (s) => createHash("sha256").update(s).digest("hex").slice(0, 12);
writeFileSync(
  `${PROTECTED_DIR}/phase12/owner-map.json`,
  `${JSON.stringify(
    {
      version: 1,
      writtenAt: new Date().toISOString(),
      source: { environment: "production (legacy)", clerkInstance: "production", ownerId: owners[0], rewrittenInSource: false },
      destinations: {
        "v1-real": { clerkInstance: "development", ownerId: dev, verified: "Clerk development API: the id exists and carries the user's address", purpose: "local consultation only" },
        production: { clerkInstance: "production", ownerId: owners[0], mapping: "identity (the cutover keeps the source id)" },
      },
      fingerprints: { source: sha(owners[0]), "v1-real": sha(dev) },
    },
    null,
    2,
  )}\n`,
  { mode: 0o600, flag: "wx" },
);
console.log("owner mapping written in the protected folder");
