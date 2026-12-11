/** QA11-10 — the JSON export is an explicit allowlist: every table and column of the schema is either exported or excluded with a reason. */
import { getTableColumns, getTableName, is } from "drizzle-orm";
import { PgTable } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";

import * as fin from "@/db/fin";
import { EXPORT_COLUMNS, EXPORT_EXCLUDED_COLUMNS, EXPORT_EXCLUDED_TABLES, auditExportValue } from "@/domain/export-schema";

const schema = (Object.values(fin) as unknown[])
  .filter((t): t is PgTable => is(t, PgTable))
  .map((t) => ({ name: getTableName(t), columns: Object.keys(getTableColumns(t)) }));

describe("JSON export allowlist (QA11-10)", () => {
  it("every table is exported or explicitly excluded; nothing listed that does not exist", () => {
    for (const t of schema) expect(t.name in EXPORT_COLUMNS || t.name in EXPORT_EXCLUDED_TABLES, `table ${t.name} is not classified`).toBe(true);
    const names = new Set(schema.map((t) => t.name));
    for (const n of [...Object.keys(EXPORT_COLUMNS), ...Object.keys(EXPORT_EXCLUDED_TABLES)]) expect(names.has(n), `unknown table ${n}`).toBe(true);
  });

  it("every column of an exported table is exported or explicitly excluded (a new column fails until classified)", () => {
    for (const t of schema) {
      if (t.name in EXPORT_EXCLUDED_TABLES) continue;
      const allowed = new Set(EXPORT_COLUMNS[t.name]);
      const excluded = EXPORT_EXCLUDED_COLUMNS[t.name] ?? {};
      for (const c of t.columns) if (c !== "ownerId") expect(allowed.has(c) || c in excluded, `${t.name}.${c} is not classified`).toBe(true);
      for (const c of allowed) expect(t.columns.includes(c), `${t.name}.${c} does not exist`).toBe(true);
    }
  });

  it("secrets, provider keys, binaries and the owner are never in the allowlist", () => {
    const all = Object.entries(EXPORT_COLUMNS).flatMap(([t, cs]) => cs.map((c) => `${t}.${c}`));
    for (const forbidden of ["email_recipients.tokenHash", "email_recipients.tokenExpiresAt", "email_deliveries.idempotencyKey", "report_versions.pdf"]) expect(all).not.toContain(forbidden);
    expect(all.some((c) => c.endsWith(".ownerId"))).toBe(false);
    expect(EXPORT_COLUMNS.jobs).toBeUndefined();
  });

  it("audit values lose the technical keys at any depth, nothing else", () => {
    const v = { token: "f".repeat(32), plan: { pairs: [{ token: "x", amount: 100 }] }, idempotencyKey: "k", amount: 15000 };
    expect(auditExportValue(v)).toEqual({ plan: { pairs: [{ amount: 100 }] }, amount: 15000 });
    expect(v.token).toBe("f".repeat(32)); // the stored value itself is not modified
  });
});
