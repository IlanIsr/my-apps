import { describe, expect, it } from "vitest";

import { createTestDb } from "../support/pglite";

describe("migrations", () => {
  it("apply from scratch, including the fin schema and its triggers", async () => {
    const { client } = await createTestDb();
    const tables = await client.query<{ table_name: string }>(
      "select table_name from information_schema.tables where table_schema = 'fin' and table_type = 'BASE TABLE' order by 1",
    );
    expect(tables.rows.map((r) => r.table_name)).toEqual([
      "accounts", "audit_log", "balance_snapshots", "budget_versions", "budgets", "card_config_versions", "cards", "categories", "closing_versions", "commitment_balances",
      "commitment_rate_terms", "commitments", "coverage_periods", "dismissed_duplicates", "email_deliveries", "email_recipients", "envelope_categories", "envelope_closings", "envelope_versions", "envelopes",
      "equivalence_groups", "favorites", "goal_versions", "goals", "import_batches", "import_effects", "import_rejections", "import_rules", "jobs", "merchant_aliases",
      "merchants", "month_closings", "month_reviews", "payment_methods", "product_barcodes", "product_labels",
      "products", "receipt_items", "receipts", "recurring_occurrences", "recurring_rule_versions", "recurring_rules", "reference_rates", "report_versions", "review_acks", "saved_views",
      "savings_allocations", "shopping_items", "statement_lines", "statement_requirements", "stores", "transaction_allocations", "transaction_links", "transaction_settlements", "transactions",
      "user_preferences",
    ]);
    const views = await client.query<{ table_name: string }>("select table_name from information_schema.views where table_schema = 'fin' order by 1");
    expect(views.rows.map((r) => r.table_name)).toEqual(["personal_receipt_items", "price_observations"]);
    const triggers = await client.query<{ n: number }>(
      "select count(*)::int as n from information_schema.triggers where trigger_schema = 'fin'",
    );
    expect(triggers.rows[0]!.n).toBeGreaterThan(15);
  });
});
