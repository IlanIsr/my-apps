/** Shared server loader of the finance pages: session, texts and the dialog context. */
import "server-only";

import { and, asc, eq, isNull } from "drizzle-orm";

import { accounts } from "@/db/fin";
import { v1Dictionary } from "@/i18n/v1";
import { v1Session } from "@/lib/v1/session";

export async function financeContext() {
  const s = await v1Session();
  const all = v1Dictionary(s.locale);
  const accs = await s.db
    .select({ id: accounts.id, name: accounts.name, type: accounts.type })
    .from(accounts)
    .where(and(eq(accounts.ownerId, s.ctx.ownerId), isNull(accounts.archivedAt)))
    .orderBy(asc(accounts.position), asc(accounts.createdAt));
  return {
    s,
    all,
    t: all.finance,
    fig: all.common.figures,
    x: { t: all.finance, c: all.common, fig: all.common.figures, today: s.today, locale: s.locale, accounts: accs.map((a) => ({ id: a.id, name: a.name })) },
  };
}
