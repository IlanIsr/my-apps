import { VerifyRecipient } from "./VerifyRecipient";

/**
 * The verification link of the report address: opened while signed in as
 * the owner (the proxy asks to sign in first); verifying is an explicit
 * click (no change on a simple GET).
 */
export default async function VerifyPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { token } = await searchParams;
  return (
    <div className="ex-page">
      <VerifyRecipient token={token ?? ""} />
    </div>
  );
}
