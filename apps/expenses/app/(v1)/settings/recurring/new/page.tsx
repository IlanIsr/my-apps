import { RuleEditor } from "../../_components/RulesView";
import { rulesData } from "../load";

export default async function NewRulePage() {
  const { s, opts } = await rulesData();
  return <RuleEditor rule={null} opts={opts} confirmedCount={0} today={s.today} locale={s.locale} t={s.t.rules} fig={s.t.common.figures} {...s.chrome} />;
}
