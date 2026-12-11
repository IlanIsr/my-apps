/**
 * Phase 13 rehearsal only — a post-cutover write: one synthetic cash expense (an invented amount, today, a note
 * marking it as a rehearsal) recorded through the application's own service as the production identity, on a
 * rehearsal candidate. Refused on any environment's endpoint.
 *
 *   node --conditions=react-server --import tsx scripts/cutover/simulate-write.ts --endpoint <ep-id> --credential <file>:<VAR> [--mix] [--owner-map <json>]
 *
 * `--mix` (R4): also an update and a deletion — two expenses created, the first one's amount changed, the second one
 * deleted — so the recovery export is checked on every kind of change and on the operations' linked rows.
 */
import process from "node:process";

import { Pool } from "@neondatabase/serverless";
import { and, eq, isNull } from "drizzle-orm";
import { drizzle } from "drizzle-orm/neon-serverless";

import * as fin from "@/db/fin";
import { financialToday } from "@/domain/dates";
import { emptyDraft } from "@/domain/entry";
import type { FinDb } from "@/server/core";
import { createEntry, updateEntry } from "@/server/entry";
import { deleteTransaction } from "@/server/transactions";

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
  const draft = { ...emptyDraft("expense", today, "cash"), amount: "12,34", categoryId: category!.id, note: "Répétition de bascule — écriture simulée" };
  const r = await createEntry(db, ctx, { draft, merchantName: null }, today);
  console.log(`one synthetic expense recorded through the service (revision ${r.transaction.transaction.revision})`);
  if (process.argv.includes("--mix")) {
    const second = await createEntry(db, ctx, { draft: { ...draft, amount: "5,00" }, merchantName: null }, today);
    const first = r.transaction.transaction;
    await updateEntry(db, ctx, first.id, first.revision, { draft: { ...draft, amount: "56,78" }, merchantName: null }, today);
    await deleteTransaction(db, ctx, second.transaction.transaction.id, second.transaction.transaction.revision);
    console.log("mix: a second expense created then deleted; the first one's amount changed");
  }
} finally {
  await pool.end();
}
