import { versionAt } from "@/domain/config-history";
import { monthOf } from "@/domain/dates";
import { loadEnvelopes } from "@/server/envelopes";

import { type EnvelopeRow, EnvelopesSettingsView } from "../_components/BudgetingSettings";
import { categoryOptions, settingsContext } from "../_components/load";

/** Settings › Enveloppes: allocation and both month-end policies by effective month, funded categories. */
export default async function EnvelopesSettingsPage() {
  const s = await settingsContext();
  const month = monthOf(s.today);
  const [list, cats] = await Promise.all([loadEnvelopes(s.db, s.ctx), categoryOptions(s, "expense")]);
  const rows: EnvelopeRow[] = list.map((e) => {
    const v = versionAt(e.versions, month) ?? e.versions.at(-1) ?? null;
    return {
      id: e.envelope.id,
      name: e.envelope.name,
      archived: !!e.envelope.archivedAt,
      categoryIds: e.categoryIds,
      current: v ? { allocation: v.allocation, surplus: v.surplusPolicy, deficit: v.deficitPolicy, since: v.effectiveMonth } : null,
      versions: e.versions.map((x) => ({ effectiveMonth: x.effectiveMonth, allocation: x.allocation, surplus: x.surplusPolicy, deficit: x.deficitPolicy, reason: x.reason })),
    };
  });
  const owner = new Map(list.flatMap((e) => e.categoryIds.map((id) => [id, e.envelope.id] as const)));
  return (
    <EnvelopesSettingsView
      rows={rows}
      categories={cats.map((c) => ({ id: c.id, label: c.label, envelopeId: owner.get(c.id) ?? null }))}
      currentMonth={month}
      locale={s.locale}
      fig={s.t.common.figures}
      {...s.chrome}
    />
  );
}
