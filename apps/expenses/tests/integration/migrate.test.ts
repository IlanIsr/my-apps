import { describe, expect, it } from "vitest";

import { createTestDb } from "../support/pglite";

describe("migrations", () => {
  it("apply from scratch, including the fin schema and its triggers", async () => {
    const { client } = await createTestDb();
    const tables = await client.query<{ table_name: string }>(
      "select table_name from information_schema.tables where table_schema = 'fin' order by 1",
    );
    expect(tables.rows.map((r) => r.table_name)).toEqual([
      "accounts", "audit_log", "balance_snapshots", "budget_versions", "budgets", "card_config_versions", "cards", "categories", "commitment_balances",
      "commitment_rate_terms", "commitments", "dismissed_duplicates", "envelope_categories", "envelope_closings", "envelope_versions", "envelopes", "favorites",
      "goal_versions", "goals", "merchant_aliases", "merchants", "payment_methods", "recurring_occurrences", "recurring_rule_versions", "recurring_rules",
      "reference_rates", "saved_views", "savings_allocations", "stores", "transaction_allocations", "transaction_links", "transaction_settlements", "transactions",
      "user_preferences",
    ]);
    const triggers = await client.query<{ n: number }>(
      "select count(*)::int as n from information_schema.triggers where trigger_schema = 'fin'",
    );
    expect(triggers.rows[0]!.n).toBeGreaterThan(15);
  });
});
