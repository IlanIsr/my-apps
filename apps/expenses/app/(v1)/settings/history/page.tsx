import { ServiceError } from "@/server/core";
import { historyList } from "@/server/history";

import { HistoryView } from "../_components/HistoryView";
import { settingsContext } from "../_components/load";

const str = (v: string | string[] | undefined) => (typeof v === "string" && v ? v : null);

/** Settings › Historique des modifications (FW-18 / SET-19): filters in the URL. */
export default async function HistoryPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const [s, sp] = await Promise.all([settingsContext(), searchParams]);
  const cursor = Number(str(sp.cursor));
  const filter = { from: str(sp.from), to: str(sp.to), entity: str(sp.entity), origin: str(sp.origin), month: str(sp.month), cursor: Number.isInteger(cursor) && cursor > 0 ? cursor : null };
  // an invalid filter in the URL shows everything rather than an error page
  const data = await historyList(s.db, s.ctx, filter, s.locale).catch((e: unknown) => (e instanceof ServiceError ? historyList(s.db, s.ctx, {}, s.locale) : Promise.reject(e)));
  return <HistoryView data={data} today={s.today} {...s.chrome} fig={s.t.common.figures} />;
}
