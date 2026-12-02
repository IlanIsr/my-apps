import { RulesView } from "../_components/RulesView";
import { rulesData } from "./load";

export default async function RecurringSettingsPage({ searchParams }: { searchParams: Promise<{ archived?: string }> }) {
  const [{ s, rows }, sp] = await Promise.all([rulesData(), searchParams]);
  return <RulesView rules={rows} showArchived={sp.archived === "1"} today={s.today} locale={s.locale} t={s.t.rules} ft={s.t.planned.frequency} fig={s.t.common.figures} {...s.chrome} />;
}
