/**
 * `GET /export?lang=fr` — every expense, receipt, goal and category of the
 * signed-in user as one JSON file (see `lib/export.ts`), to hand to an AI
 * assistant. Category names in `lang`.
 */

import { getDictionary } from "@/i18n/dictionaries";
import { DEFAULT_LOCALE, isLocale } from "@/i18n/config";
import {
  listCategories,
  listGoals,
  listTransactions,
} from "@/lib/expense-store";
import { buildExport } from "@/lib/export";
import { currentOwnerId } from "@/lib/owner";
import { listPricePoints, listProducts, listReceipts } from "@/lib/store";

export async function GET(request: Request) {
  const owner = await currentOwnerId();
  if (!owner) return new Response("Unauthorized", { status: 401 });
  const lang = new URL(request.url).searchParams.get("lang");
  const categories = await listCategories(owner);
  const [transactions, goals, receipts, points, products] = await Promise.all([
    listTransactions(owner),
    listGoals(owner),
    listReceipts(owner),
    listPricePoints(owner),
    listProducts(owner),
  ]);
  const now = new Date();
  const data = buildExport(
    { categories, transactions, goals, receipts, points, products },
    getDictionary(isLocale(lang) ? lang : DEFAULT_LOCALE),
    now,
  );
  return new Response(JSON.stringify(data, null, 1), {
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Disposition": `attachment; filename="expenses-${now.toISOString().slice(0, 10)}.json"`,
      "Cache-Control": "no-store",
    },
  });
}
