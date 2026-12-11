import { listListViews } from "@/server/list-views";
import { listViews } from "@/server/views";

import { settingsContext } from "../_components/load";
import { ViewsView } from "../_components/ViewsView";

export default async function ViewsSettingsPage() {
  const s = await settingsContext();
  const [views, products, receipts] = await Promise.all([listViews(s.db, s.ctx), listListViews(s.db, s.ctx, "products"), listListViews(s.db, s.ctx, "receipts")]);
  const cm = s.t.commerce;
  const summary = (v: (typeof products)[number]) => {
    const c = v.config as unknown as Record<string, string>;
    if (v.scope === "products") return [c.q ? `« ${c.q} »` : "", c.aisle ? (cm.products.aisles[c.aisle as keyof typeof cm.products.aisles] ?? c.aisle) : ""].filter(Boolean).join(" · ");
    return [c.kind !== "all" ? cm.receipts.kindsShort[c.kind as keyof typeof cm.receipts.kindsShort] : "", c.status !== "all" ? cm.receipts.status[c.status as keyof typeof cm.receipts.status] : ""].filter(Boolean).join(" · ");
  };
  return (
    <ViewsView
      views={views.map((v) => ({ id: v.id, name: v.name, config: v.config }))}
      lists={[...products, ...receipts].map((v) => ({ id: v.id, scope: v.scope, name: v.name, summary: summary(v) }))}
      t={s.t.views}
      {...s.chrome}
    />
  );
}
