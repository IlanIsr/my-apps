import "server-only";

/**
 * Server helpers shared by the Statistics pages: the query from the URL
 * (defaults = the user's last choice) and display names for group keys
 * (categories translated, sub-categories as « Parent › Child »).
 */
import { parseStatsQuery } from "@/domain/stats/query";
import { v1Dictionary } from "@/i18n/v1";
import type { v1Session } from "@/lib/v1/session";
import { groupKeyLabels, groupLabels } from "@/server/stats";

import { categoryLabel } from "../../settings/_components/labels";

type Session = Awaited<ReturnType<typeof v1Session>>;

export function queryOf(s: Session, sp: Record<string, string | string[] | undefined>) {
  return parseStatsQuery(sp, s.prefs.statistics);
}

/** Names of every group key a screen may show (`cat:<id>`, `merchant:<id>`, `store:<id>`, `account:<id>`, `card:<id>`, `pay:card:<id>`, `pay:pm:<id>`). */
export async function labelsOf(s: Session): Promise<Record<string, string>> {
  return groupKeyLabels(s.db, s.ctx, s.locale);
}

/** Category picker options (analysis filters): every active category with its full name. */
export async function categoryOptions(s: Session) {
  const t = v1Dictionary(s.locale);
  const l = await groupLabels(s.db, s.ctx);
  const byId = new Map(l.categories.map((c) => [c.id, c]));
  return l.categories
    .filter((c) => c.kind === "expense")
    .map((c) => {
      const p = c.parentId ? byId.get(c.parentId) : undefined;
      return { id: c.id, label: p ? `${categoryLabel(p, t.categories.names)} › ${categoryLabel(c, t.categories.names)}` : categoryLabel(c, t.categories.names) };
    })
    .sort((a, b) => a.label.localeCompare(b.label));
}
