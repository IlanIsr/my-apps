import { eq, sql } from "drizzle-orm";

import { importRejections, merchants } from "@/db/fin";
import { listRules } from "@/server/imports";

import { categoryOptions, settingsContext } from "../_components/load";
import { ImportRulesView } from "../_components/ImportRulesView";

/** Settings › Règles d'import. */
export default async function ImportRulesPage() {
  const s = await settingsContext();
  const [rules, cats, ms, [rej]] = await Promise.all([
    listRules(s.db, s.ctx),
    categoryOptions(s),
    s.db.select({ id: merchants.id, name: merchants.name }).from(merchants).where(eq(merchants.ownerId, s.ctx.ownerId)),
    s.db.select({ n: sql<number>`count(*)::int` }).from(importRejections).where(eq(importRejections.ownerId, s.ctx.ownerId)),
  ]);
  return (
    <ImportRulesView
      rules={rules.map((r) => ({
        id: r.id,
        pattern: r.pattern,
        sourceKind: r.sourceKind,
        kind: r.kind,
        category: cats.find((c) => c.id === r.categoryId)?.label ?? null,
        merchant: ms.find((m) => m.id === r.merchantId)?.name ?? null,
        enabled: r.enabled,
        hits: r.hits,
      }))}
      learning={s.prefs.learning.importRules}
      rejections={rej?.n ?? 0}
      {...s.chrome}
    />
  );
}
