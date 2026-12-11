"use client";

import { PageNotFound } from "./_ui/PageError";

/** QA11-05: unknown addresses get the app's own localized page, inside the shell. */
export default function NotFound() {
  return <PageNotFound />;
}
