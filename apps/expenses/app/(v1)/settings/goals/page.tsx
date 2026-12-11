import { monthOf } from "@/domain/dates";
import { commitmentLabel } from "@/domain/commitments";
import { commitmentChoices } from "@/server/commitments";
import { goalsView } from "@/server/savings";

import { GoalsSettingsView } from "../_components/BudgetingSettings";
import { settingsContext } from "../_components/load";

/** Settings › Objectifs et épargne générale. */
export default async function GoalsSettingsPage() {
  const s = await settingsContext();
  const month = monthOf(s.today);
  const [v, commitments] = await Promise.all([goalsView(s.db, s.ctx, month, s.today), commitmentChoices(s.db, s.ctx)]);
  return (
    <GoalsSettingsView
      rows={v.goals.map((g) => ({ id: g.id, name: g.name, kind: g.kind, archived: g.archived, scope: g.scope, method: g.method, amount: g.amount, targetAmount: g.targetAmount, targetDate: g.targetDate, note: g.note }))}
      commitments={commitments.filter((x) => x.type !== "receivable").map((x) => ({ id: x.id, name: commitmentLabel(x.name, s.locale) }))}
      currentMonth={month}
      fig={s.t.common.figures}
      {...s.chrome}
    />
  );
}
