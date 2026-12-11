"use client";

import { PageError } from "../_ui/PageError";

export default function Error({ error, retry }: { error: Error & { digest?: string }; retry: () => void }) {
  return <PageError error={error} retry={retry} />;
}
