import { v1Dictionary } from "@/i18n/v1";
import { v1Session } from "@/lib/v1/session";

import { PageHead } from "../../../statistics/finances/_components/head";
import { editorOptions } from "../../_components/load";
import { ReceiptEditor } from "../../_components/ReceiptEditor";

export default async function NewReceiptPage() {
  const s = await v1Session();
  const t = v1Dictionary(s.locale);
  const opts = await editorOptions(s);
  return (
    <div className="ov-page cm-page">
      <PageHead back={{ href: "/commerce/stores?view=receipts", label: t.commerce.crumbs.receipts }} crumbs={[t.commerce.crumbs.commerce, t.commerce.crumbs.receipts]} title={t.commerce.editor.newTitle} />
      <ReceiptEditor opts={opts} initial={null} c={t.common} fig={t.common.figures} />
    </div>
  );
}
