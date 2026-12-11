import { and, eq, isNull } from "drizzle-orm";
import { notFound } from "next/navigation";
import { PageHeader } from "../../../_ui/PageHeader";

import { accounts, cardConfigVersions, cards, categories } from "@/db/fin";
import { versionAt } from "@/domain/config-history";
import { monthOf } from "@/domain/dates";
import { v1Dictionary } from "@/i18n/v1";
import { v1Session } from "@/lib/v1/session";
import { ServiceError } from "@/server/core";
import { draftView, importDetail } from "@/server/imports";

import { categoryLabel } from "../../../settings/_components/labels";
import { ImportDetail } from "../_components/ImportDetail";
import { ImportWizard } from "../_components/ImportWizard";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function ImportPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const [s, { id }] = await Promise.all([v1Session(), params]);
  if (!UUID.test(id)) notFound();
  const t = v1Dictionary(s.locale);
  const d = await importDetail(s.db, s.ctx, id).catch((e: unknown) => {
    if (e instanceof ServiceError && e.code === "not-found") notFound();
    throw e;
  });
  const [as, cs, vs, cats] = await Promise.all([
    s.db
      .select()
      .from(accounts)
      .where(
        and(eq(accounts.ownerId, s.ctx.ownerId), isNull(accounts.archivedAt)),
      ),
    s.db.select().from(cards).where(eq(cards.ownerId, s.ctx.ownerId)),
    s.db
      .select()
      .from(cardConfigVersions)
      .where(eq(cardConfigVersions.ownerId, s.ctx.ownerId)),
    s.db
      .select()
      .from(categories)
      .where(
        and(
          eq(categories.ownerId, s.ctx.ownerId),
          isNull(categories.archivedAt),
        ),
      ),
  ]);
  const b = d.batch;
  const sourceLabel =
    b.sourceKind === "bank"
      ? (as.find((a) => a.id === b.accountId)?.name ?? "—")
      : (cs.find((c) => c.id === b.cardId)?.name ?? "—");
  if (b.status === "draft") {
    const v = await draftView(s.db, s.ctx, id);
    const byId = new Map(cats.map((c) => [c.id, c]));
    const label = (c: (typeof cats)[number]) => {
      const p = c.parentId ? byId.get(c.parentId) : undefined;
      return p
        ? `${categoryLabel(p, t.categories.names)} › ${categoryLabel(c, t.categories.names)}`
        : categoryLabel(c, t.categories.names);
    };
    return (
      <div className="ov-page">
        <PageHeader band={false} title={t.imports.newImport} />
        <ImportWizard
          c={t.common}
          fig={t.common.figures}
          opts={{
            today: s.today,
            categories: cats
              .map((c) => ({ id: c.id, label: label(c), kind: c.kind }))
              .sort((x, y) => x.label.localeCompare(y.label)),
            accounts: as
              .filter((a) => a.id !== b.accountId)
              .map((a) => ({ id: a.id, label: a.name })),
            cards: cs
              .filter((c) => c.accountId === b.accountId && !c.archivedAt)
              .map((c) => ({
                id: c.id,
                label: c.last4 ? `${c.name} ••${c.last4}` : c.name,
                accountId: c.accountId,
                deferred:
                  versionAt(
                    vs.filter((x) => x.cardId === c.id),
                    monthOf(s.today),
                  )?.debitType === "deferred",
              })),
          }}
          draft={{
            id,
            revision: v.batch.revision,
            sourceKind: b.sourceKind,
            sourceLabel,
            fileName: b.fileName,
            headerRow: v.batch.headerRow,
            mapping: v.batch.mapping as never,
            periodFrom: v.batch.periodFrom,
            periodTo: v.batch.periodTo,
            rows: v.rows.slice(0, 20),
            header: v.header,
            lines: v.lines.map((l) => ({
              row: l.row,
              date: l.date,
              chargeDate: l.chargeDate,
              amount: l.amount,
              description: l.description,
              category: l.category,
            })),
            skipped: v.skipped,
            guess: v.guess,
            sameFile: v.sameFile.length > 0,
          }}
        />
      </div>
    );
  }
  return (
    <ImportDetail
      c={t.common}
      fig={t.common.figures}
      today={s.today}
      batch={{
        id,
        revision: b.revision,
        status: b.status,
        sourceLabel,
        fileName: b.fileName,
        fileSize: b.fileSize,
        fileSha256: b.fileSha256,
        periodFrom: b.periodFrom,
        periodTo: b.periodTo,
        appliedAt: b.appliedAt?.toISOString() ?? null,
      }}
      lines={d.lines.map((l) => ({
        id: l.id,
        row: l.rowIndex,
        date: l.date,
        amount: l.amount,
        description: l.description,
        kind: l.kind,
        outcome: l.outcome,
        transactionId: l.transactionId,
        state: l.state,
        resolvedLater: l.earlier.some((e) => e.outcome === "later"),
      }))}
    />
  );
}
