import { notFound } from "next/navigation";

import { RuleEditor } from "../../../_components/RulesView";
import { rulesData } from "../../load";

export default async function EditRulePage({ params }: { params: Promise<{ id: string }> }) {
  const [{ id }, { s, rows, rules, opts }] = await Promise.all([params, rulesData()]);
  const rule = rows.find((r) => r.id === id);
  if (!rule) notFound();
  const confirmed = rules.find((r) => r.id === id)!.confirmed.length;
  return <RuleEditor key={`${rule.id}:${rule.revision}`} rule={rule} opts={opts} confirmedCount={confirmed} today={s.today} locale={s.locale} t={s.t.rules} fig={s.t.common.figures} {...s.chrome} />;
}
