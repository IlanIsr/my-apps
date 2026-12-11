import { and, eq, isNull } from "drizzle-orm";

import { accounts, cardConfigVersions, cards } from "@/db/fin";
import { versionAt } from "@/domain/config-history";
import { monthOf } from "@/domain/dates";
import { v1Dictionary } from "@/i18n/v1";
import { v1Session } from "@/lib/v1/session";
import { PageHeader } from "../../../_ui/PageHeader";

import { ImportStart } from "../_components/ImportStart";

export default async function NewImportPage() {
  const s = await v1Session();
  const t = v1Dictionary(s.locale);
  const [as, cs, vs] = await Promise.all([
    s.db
      .select()
      .from(accounts)
      .where(
        and(eq(accounts.ownerId, s.ctx.ownerId), isNull(accounts.archivedAt)),
      ),
    s.db
      .select()
      .from(cards)
      .where(and(eq(cards.ownerId, s.ctx.ownerId), isNull(cards.archivedAt))),
    s.db
      .select()
      .from(cardConfigVersions)
      .where(eq(cardConfigVersions.ownerId, s.ctx.ownerId)),
  ]);
  const m = monthOf(s.today);
  return (
    <div className="ov-page">
      <PageHeader band={false} title={t.imports.newImport} />
      <ImportStart
        c={t.common}
        sources={[
          ...as
            .filter((a) => a.type !== "cash" && a.type !== "cibus")
            .map((a) => ({
              kind: "bank" as const,
              id: a.id,
              label: `${t.imports.source.bank} · ${a.name}`,
            })),
          ...cs.map((c) => {
            const deferred =
              versionAt(
                vs.filter((v) => v.cardId === c.id),
                m,
              )?.debitType === "deferred";
            return {
              kind: "card" as const,
              id: c.id,
              label: `${t.imports.source.card} · ${c.name}${c.last4 ? ` ••${c.last4}` : ""}${deferred ? ` (${t.imports.source.deferred})` : ""}`,
            };
          }),
        ]}
      />
    </div>
  );
}
