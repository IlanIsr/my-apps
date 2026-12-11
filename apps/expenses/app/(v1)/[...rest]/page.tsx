import { notFound } from "next/navigation";

/**
 * QA11-05 — any address no page of the app answers (`/transactions/xyz`,
 * `/nothing`): the localized « page not found » of the app's shell (status
 * 404), never the framework's generic English page. More specific routes,
 * the legacy pages and the API always win over this catch-all.
 */
export default function UnknownPage(): never {
  notFound();
}
