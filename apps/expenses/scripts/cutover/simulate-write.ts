/**
 * Phase 13 rehearsal only — a post-cutover write: one synthetic cash expense (an invented amount, today, a note
 * marking it as a rehearsal) recorded through the application's own service as the production identity, on a
 * rehearsal candidate. Refused on any environment's endpoint.
 *
 *   node --conditions=react-server --import tsx scripts/cutover/simulate-write.ts --endpoint <ep-id> --credential <file>:<VAR>
 */
import process from "node:process";

import { Pool } from "@neondatabase/serverless";
import { and, eq, isNull } from "drizzle-orm";
import { drizzle } from "drizzle-orm/neon-serverless";

import * as fin from "@/db/fin";
import { financialToday } from "@/domain/dates";
import { emptyDraft } from "@/domain/entry";
import type { FinDb } from "@/server/core";
import { createEntry } from "@/server/entry";

import { readUrl, ref } from "../credentials/lib.mjs";
import { assertDisposable, owners } from "./lib.mjs";

const arg = (n: string) => process.argv[process.argv.indexOf(n) + 1]!;
const url = readUrl(ref(arg("--credential")));
assertDisposable(url, arg("--endpoint"));
const pool = new Pool({ connectionString: url });
try {
  const db = drizzle(pool, { schema: fin }) as unknown as FinDb;
  const ctx = { ownerId: owners().production, origin: "user" as const };
  const today = financialToday();
  const [category] = await db.select({ id: fin.categories.id }).from(fin.categories).where(and(eq(fin.categories.ownerId, ctx.ownerId), eq(fin.categories.kind, "expense"), isNull(fin.categories.archivedAt))).limit(1);
  const r = await createEntry(db, ctx, { draft: { ...emptyDraft("expense", today, "cash"), amount: "12,34", categoryId: category!.id, note: "Répétition de bascule — écriture simulée" }, merchantName: null }, today);
  console.log(`one synthetic expense recorded through the service (revision ${r.transaction.transaction.revision})`);
} finally {
  await pool.end();
}
