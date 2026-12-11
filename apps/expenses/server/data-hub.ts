/**
 * The data administration centre (SET-17): one place listing what needs
 * attention across the data — statement lines still « later », À vérifier
 * points, duplicate suggestions (merchants, products), months to revalidate,
 * draft imports — each with its count; the screen links to the existing
 * workflows (no second implementation of any of them). Read-only.
 */
import "server-only";

import { and, eq, sql } from "drizzle-orm";

import { importBatches, monthClosings } from "@/db/fin";
import type { IsoDate } from "@/domain/dates";

import type { Ctx, Executor } from "./core";
import { pendingLines } from "./imports";
import { listDuplicateSuggestions } from "./merchants";
import { productDuplicateSuggestions } from "./products";
import { reviewState } from "./quality";

export async function dataHub(db: Executor, ctx: Ctx, today: IsoDate) {
  const [lines, review, merchantDup, productDup, revalidate, drafts] = await Promise.all([
    pendingLines(db, ctx),
    reviewState(db, ctx, today),
    listDuplicateSuggestions(db, ctx),
    productDuplicateSuggestions(db, ctx),
    db.select({ n: sql<number>`count(*)::int` }).from(monthClosings).where(and(eq(monthClosings.ownerId, ctx.ownerId), eq(monthClosings.status, "revalidate"))),
    db.select({ n: sql<number>`count(*)::int` }).from(importBatches).where(and(eq(importBatches.ownerId, ctx.ownerId), eq(importBatches.status, "draft"))),
  ]);
  return {
    pendingLines: lines.reduce((s, l) => s + l.n, 0),
    review: { open: review.count, critical: review.open.filter((i) => i.severity === "critical").length },
    duplicates: { merchants: merchantDup.length, products: productDup.length },
    toRevalidate: revalidate[0]?.n ?? 0,
    draftImports: drafts[0]?.n ?? 0,
  };
}
