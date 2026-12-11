/**
 * Phase 13 — D-5: receipt photo reading, production readiness without a device. The reading only proposes lines
 * (nothing is saved until the user saves the receipt); it needs a session, is off unless explicitly enabled, rejects
 * anything that is not a JPEG / PNG / WebP image before any call, keeps no image (the call log has no image column),
 * and is refused during maintenance. Synthetic inputs only; the database and the AI gateway are never reached.
 */
import { getTableColumns } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const owner = vi.hoisted(() => ({ id: null as string | null }));
vi.mock("@/lib/owner", () => ({ currentOwnerId: async () => owner.id }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("ai", () => ({ generateText: () => { throw new Error("the AI gateway was reached"); }, Output: { object: () => ({}) } }));

import { aiCalls } from "@/db/schema";

const PIXEL = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

describe("D-5 — receipt photo reading", () => {
  const env = { ...process.env };
  beforeEach(() => {
    // a syntactically valid address nothing listens on: any database access would fail the test
    process.env.DATABASE_URL = "postgresql://nobody:nothing@127.0.0.1:1/none";
    delete process.env.AI_PHOTO_ENABLED;
    delete process.env.EXPENSES_MAINTENANCE;
  });
  afterEach(() => {
    process.env = { ...env };
    owner.id = null;
  });
  const read = async (photo: string) => (await import("@/app/(v1)/commerce/actions")).readReceiptPhotoAction(photo);

  it("needs a session", async () => {
    expect(await read(PIXEL)).toEqual({ ok: false, error: "not-signed-in" });
  });

  it("is off unless AI_PHOTO_ENABLED=1 — said to the user, nothing called", async () => {
    owner.id = "user_synthetic";
    expect(await read(PIXEL)).toEqual({ ok: true, data: { kind: "error", code: "photo-ai-off" } });
    process.env.AI_PHOTO_ENABLED = "true";
    expect(await read(PIXEL)).toEqual({ ok: true, data: { kind: "error", code: "photo-ai-off" } });
  });

  it("anything but a JPEG / PNG / WebP image is refused before any call", async () => {
    owner.id = "user_synthetic";
    process.env.AI_PHOTO_ENABLED = "1";
    for (const bad of ["", "not an image", "data:image/gif;base64,R0lGOD", "data:text/html;base64,PGgxPg==", "x".repeat(5_600_001)]) {
      expect(await read(bad)).toEqual({ ok: true, data: { kind: "error", code: "photo-unreadable" } });
    }
  });

  it("keeps no image: the call log holds a status and token counts only", () => {
    expect(Object.keys(getTableColumns(aiCalls)).sort()).toEqual(["createdAt", "id", "inputTokens", "outputTokens", "ownerId", "status"]);
  });

  it("is refused during maintenance", async () => {
    owner.id = "user_synthetic";
    process.env.AI_PHOTO_ENABLED = "1";
    process.env.EXPENSES_MAINTENANCE = "closed";
    expect(await read(PIXEL)).toEqual({ ok: false, error: "maintenance" });
  });
});
