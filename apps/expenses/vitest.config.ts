import { fileURLToPath } from "node:url";

import { defineConfig } from "vitest/config";

const root = fileURLToPath(new URL(".", import.meta.url));

/**
 * Three projects:
 * - `unit`: pure domain logic (no I/O).
 * - `integration-fast`: services against an in-process PGlite with the real
 *   drizzle migrations.
 * - `integration-db`: services against a real Neon `test` branch
 *   (`EXPENSES_TEST_DATABASE_URL`, guarded) — run explicitly with `test:db`.
 */
export default defineConfig({
  resolve: { alias: { "@": root, "server-only": `${root}/tests/support/server-only.ts` } },
  test: {
    projects: [
      {
        extends: true,
        test: { name: "unit", include: ["tests/unit/**/*.test.ts"], environment: "node" },
      },
      {
        extends: true,
        test: {
          name: "integration-fast",
          include: ["tests/integration/**/*.test.ts"],
          environment: "node",
          testTimeout: 30_000,
        },
      },
      {
        extends: true,
        test: {
          name: "integration-db",
          include: ["tests/db/**/*.test.ts"],
          environment: "node",
          testTimeout: 120_000,
          fileParallelism: false,
        },
      },
    ],
  },
});
