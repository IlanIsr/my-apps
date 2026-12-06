import { v1Dictionary } from "@/i18n/v1";
import { v1Session } from "@/lib/v1/session";
import { reviewState } from "@/server/quality";

import { ReviewView } from "./_components/ReviewView";

/** À vérifier (spec §32): the open data-quality points and the acknowledged ones. */
export default async function ReviewPage() {
  const s = await v1Session();
  const t = v1Dictionary(s.locale);
  const { open, acknowledged } = await reviewState(s.db, s.ctx, s.today);
  return (
    <div className="ex-page">
      <ReviewView open={open} acknowledged={acknowledged} today={s.today} c={t.common} categoryNames={t.categories.names as Record<string, string>} />
    </div>
  );
}
