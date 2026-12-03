import "server-only";

/**
 * Server helpers shared by the Statistics pages: the query from the URL
 * (defaults = the user's last choice) and display names for group keys
 * (categories translated, sub-categories as « Parent › Child »).
 */
import { parseStatsQuery } from "@/domain/stats/query";
import { v1Dictionary } from "@/i18n/v1";
import type { v1Session } from "@/lib/v1/session";
import { groupLabels } from "@/server/stats";

import { categoryLabel } from "../../settings/_components/labels";

type Session = Awaited<ReturnType<typeof v1Session>>;

export function queryOf(s: Session, sp: Record<string, string | string[] | undefined>) {
  return parseStatsQuery(sp, s.prefs.statistics);
}

/** Names of every group key a screen may show (`cat:<id>`, `merchant:<id>`, `store:<id>`, `account:<id>`, `card:<id>`, `pay:card:<id>`, `pay:pm:<id>`). */
export async function labelsOf(s: Session): Promise<Record<string, string>> {
  const t = v1Dictionary(s.locale);
  const l = await groupLabels(s.db, s.ctx);
  const out: Record<string, string> = {};
  const byId = new Map(l.categories.map((c) => [c.id, c]));
  for (const c of l.categories) {
    const own = categoryLabel(c, t.categories.names);
    const p = c.parentId ? byId.get(c.parentId) : undefined;
    out[`cat:${c.id}`] = p ? `${categoryLabel(p, t.categories.names)} › ${own}` : own;
  }
  for (const m of l.merchants) out[`merchant:${m.id}`] = m.name;
  for (const st of l.stores) {
    const m = l.merchants.find((x) => x.id === st.merchantId);
    out[`store:${st.id}`] = m ? `${m.name} · ${st.name}` : st.name;
  }
  for (const a of l.accounts) out[`account:${a.id}`] = a.name;
  for (const c of l.cards) {
    const name = c.last4 ? `${c.name} ••${c.last4}` : c.name;
    out[`card:${c.id}`] = name;
    out[`pay:card:${c.id}`] = name;
  }
  for (const m of l.methods) out[`pay:pm:${m.id}`] = m.name;
  return out;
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
