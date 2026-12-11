CREATE TABLE "fin"."balance_snapshots" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"account_id" uuid NOT NULL,
	"date" date NOT NULL,
	"amount" bigint NOT NULL,
	"source" text DEFAULT 'manual' NOT NULL,
	"note" text,
	"corrects_id" uuid,
	"superseded_by_id" uuid,
	"reason" text,
	CONSTRAINT "balance_snapshots_owner_id_uq" UNIQUE("owner_id","id"),
	CONSTRAINT "balance_snapshots_source_ck" CHECK ("fin"."balance_snapshots"."source" IN ('manual','correction','import')),
	CONSTRAINT "balance_snapshots_correction_ck" CHECK (("fin"."balance_snapshots"."source" = 'correction') = ("fin"."balance_snapshots"."corrects_id" IS NOT NULL) AND ("fin"."balance_snapshots"."source" <> 'correction' OR char_length(coalesce("fin"."balance_snapshots"."reason", '')) BETWEEN 1 AND 300)),
	CONSTRAINT "balance_snapshots_self_ck" CHECK ("fin"."balance_snapshots"."superseded_by_id" IS DISTINCT FROM "fin"."balance_snapshots"."id" AND "fin"."balance_snapshots"."corrects_id" IS DISTINCT FROM "fin"."balance_snapshots"."id"),
	CONSTRAINT "balance_snapshots_note_ck" CHECK ("fin"."balance_snapshots"."note" IS NULL OR char_length("fin"."balance_snapshots"."note") BETWEEN 1 AND 300)
);
--> statement-breakpoint
CREATE TABLE "fin"."commitment_balances" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"commitment_id" uuid NOT NULL,
	"date" date NOT NULL,
	"amount" bigint NOT NULL,
	"kind" text NOT NULL,
	"estimate" bigint,
	"gap" bigint,
	"reason" text,
	"source" text,
	"superseded_by_id" uuid,
	CONSTRAINT "commitment_balances_owner_id_uq" UNIQUE("owner_id","id"),
	CONSTRAINT "commitment_balances_kind_ck" CHECK ("fin"."commitment_balances"."kind" IN ('declared','statement','confirmation')),
	CONSTRAINT "commitment_balances_amount_ck" CHECK ("fin"."commitment_balances"."amount" >= 0),
	CONSTRAINT "commitment_balances_gap_ck" CHECK (("fin"."commitment_balances"."gap" IS NULL OR "fin"."commitment_balances"."gap" = 0 OR char_length(coalesce("fin"."commitment_balances"."reason", '')) BETWEEN 1 AND 300) AND ("fin"."commitment_balances"."gap" IS NULL OR "fin"."commitment_balances"."estimate" IS NOT NULL)),
	CONSTRAINT "commitment_balances_text_ck" CHECK (("fin"."commitment_balances"."reason" IS NULL OR char_length("fin"."commitment_balances"."reason") <= 300) AND ("fin"."commitment_balances"."source" IS NULL OR char_length("fin"."commitment_balances"."source") <= 120))
);
--> statement-breakpoint
CREATE TABLE "fin"."commitment_rate_terms" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"commitment_id" uuid NOT NULL,
	"commitment_type" text DEFAULT 'loan' NOT NULL,
	"effective_date" date NOT NULL,
	"kind" text NOT NULL,
	"fixed_rate" integer,
	"margin" integer,
	"reference" text,
	"reason" text,
	CONSTRAINT "commitment_rate_terms_owner_id_uq" UNIQUE("owner_id","id"),
	CONSTRAINT "commitment_rate_terms_date_uq" UNIQUE("owner_id","commitment_id","effective_date"),
	CONSTRAINT "commitment_rate_terms_type_ck" CHECK ("fin"."commitment_rate_terms"."commitment_type" = 'loan'),
	CONSTRAINT "commitment_rate_terms_kind_ck" CHECK (("fin"."commitment_rate_terms"."kind" = 'fixed' AND "fin"."commitment_rate_terms"."fixed_rate" IS NOT NULL AND "fin"."commitment_rate_terms"."margin" IS NULL AND "fin"."commitment_rate_terms"."reference" IS NULL) OR ("fin"."commitment_rate_terms"."kind" = 'variable' AND "fin"."commitment_rate_terms"."fixed_rate" IS NULL AND "fin"."commitment_rate_terms"."margin" IS NOT NULL AND "fin"."commitment_rate_terms"."reference" IN ('prime'))),
	CONSTRAINT "commitment_rate_terms_range_ck" CHECK (coalesce("fin"."commitment_rate_terms"."fixed_rate", 0) BETWEEN 0 AND 1000000 AND coalesce("fin"."commitment_rate_terms"."margin", 0) BETWEEN -1000000 AND 1000000)
);
--> statement-breakpoint
CREATE TABLE "fin"."recurring_occurrences" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"rule_id" uuid NOT NULL,
	"due_date" date NOT NULL,
	"resolution" text,
	"how" text,
	"transaction_id" uuid,
	"amount_override" bigint,
	"date_override" date,
	"reason" text,
	"resolved_at" timestamp with time zone,
	CONSTRAINT "recurring_occurrences_owner_id_uq" UNIQUE("owner_id","id"),
	CONSTRAINT "recurring_occurrences_due_uq" UNIQUE("owner_id","rule_id","due_date"),
	CONSTRAINT "recurring_occurrences_resolution_ck" CHECK ("fin"."recurring_occurrences"."resolution" IS NULL OR "fin"."recurring_occurrences"."resolution" IN ('confirmed','ignored')),
	CONSTRAINT "recurring_occurrences_link_ck" CHECK (("fin"."recurring_occurrences"."resolution" IS NOT DISTINCT FROM 'confirmed') = ("fin"."recurring_occurrences"."transaction_id" IS NOT NULL) AND ("fin"."recurring_occurrences"."transaction_id" IS NULL) = ("fin"."recurring_occurrences"."how" IS NULL) AND ("fin"."recurring_occurrences"."how" IS NULL OR "fin"."recurring_occurrences"."how" IN ('created','matched'))),
	CONSTRAINT "recurring_occurrences_override_ck" CHECK ("fin"."recurring_occurrences"."amount_override" IS NULL OR "fin"."recurring_occurrences"."amount_override" > 0),
	CONSTRAINT "recurring_occurrences_reason_ck" CHECK ("fin"."recurring_occurrences"."reason" IS NULL OR char_length("fin"."recurring_occurrences"."reason") BETWEEN 1 AND 300)
);
--> statement-breakpoint
CREATE TABLE "fin"."recurring_rule_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"rule_id" uuid NOT NULL,
	"effective_date" date NOT NULL,
	"frequency" text NOT NULL,
	"anchor" date NOT NULL,
	"day" smallint,
	"every" smallint DEFAULT 1 NOT NULL,
	"unit" text DEFAULT 'month' NOT NULL,
	"kind" text NOT NULL,
	"amount" bigint NOT NULL,
	"amount_known" boolean DEFAULT true NOT NULL,
	"category_id" uuid,
	"merchant_id" uuid,
	"payment_kind" text NOT NULL,
	"account_id" uuid,
	"card_id" uuid,
	"payment_method_id" uuid,
	"commitment_id" uuid,
	"reason" text,
	CONSTRAINT "recurring_rule_versions_owner_id_uq" UNIQUE("owner_id","id"),
	CONSTRAINT "recurring_rule_versions_date_uq" UNIQUE("owner_id","rule_id","effective_date"),
	CONSTRAINT "recurring_rule_versions_frequency_ck" CHECK ("fin"."recurring_rule_versions"."frequency" IN ('w1','m1','m2','m3','y1','custom')),
	CONSTRAINT "recurring_rule_versions_interval_ck" CHECK ("fin"."recurring_rule_versions"."unit" IN ('day','week','month') AND "fin"."recurring_rule_versions"."every" BETWEEN 1 AND 99),
	CONSTRAINT "recurring_rule_versions_day_ck" CHECK ("fin"."recurring_rule_versions"."day" IS NULL OR "fin"."recurring_rule_versions"."day" BETWEEN 1 AND 31),
	CONSTRAINT "recurring_rule_versions_kind_ck" CHECK ("fin"."recurring_rule_versions"."kind" IN ('expense','income','loan_pay','debt_pay','recv_pay')),
	CONSTRAINT "recurring_rule_versions_amount_ck" CHECK ("fin"."recurring_rule_versions"."amount" > 0),
	CONSTRAINT "recurring_rule_versions_payment_ck" CHECK ("fin"."recurring_rule_versions"."payment_kind" IN ('account','card','pm','cash','cibus') AND ("fin"."recurring_rule_versions"."payment_kind" = 'card') = ("fin"."recurring_rule_versions"."card_id" IS NOT NULL) AND ("fin"."recurring_rule_versions"."payment_kind" = 'pm') = ("fin"."recurring_rule_versions"."payment_method_id" IS NOT NULL) AND ("fin"."recurring_rule_versions"."payment_kind" = 'account' OR "fin"."recurring_rule_versions"."account_id" IS NULL)),
	CONSTRAINT "recurring_rule_versions_income_ck" CHECK ("fin"."recurring_rule_versions"."kind" = 'expense' OR "fin"."recurring_rule_versions"."payment_kind" = 'account'),
	CONSTRAINT "recurring_rule_versions_commitment_ck" CHECK (("fin"."recurring_rule_versions"."kind" IN ('loan_pay','debt_pay','recv_pay')) = ("fin"."recurring_rule_versions"."commitment_id" IS NOT NULL)),
	CONSTRAINT "recurring_rule_versions_reason_ck" CHECK ("fin"."recurring_rule_versions"."reason" IS NULL OR char_length("fin"."recurring_rule_versions"."reason") BETWEEN 1 AND 300)
);
--> statement-breakpoint
CREATE TABLE "fin"."recurring_rules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"name" text NOT NULL,
	"end_date" date,
	"disabled_at" timestamp with time zone,
	"archived_at" timestamp with time zone,
	"revision" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "recurring_rules_owner_id_uq" UNIQUE("owner_id","id"),
	CONSTRAINT "recurring_rules_name_ck" CHECK (char_length("fin"."recurring_rules"."name") BETWEEN 1 AND 80)
);
--> statement-breakpoint
CREATE TABLE "fin"."reference_rates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"reference" text NOT NULL,
	"effective_date" date NOT NULL,
	"rate" integer NOT NULL,
	"note" text,
	CONSTRAINT "reference_rates_owner_id_uq" UNIQUE("owner_id","id"),
	CONSTRAINT "reference_rates_date_uq" UNIQUE("owner_id","reference","effective_date"),
	CONSTRAINT "reference_rates_reference_ck" CHECK ("fin"."reference_rates"."reference" IN ('prime')),
	CONSTRAINT "reference_rates_rate_ck" CHECK ("fin"."reference_rates"."rate" BETWEEN -1000000 AND 1000000),
	CONSTRAINT "reference_rates_note_ck" CHECK ("fin"."reference_rates"."note" IS NULL OR char_length("fin"."reference_rates"."note") BETWEEN 1 AND 200)
);
--> statement-breakpoint
ALTER TABLE "fin"."commitments" ADD COLUMN "initial_principal" bigint;--> statement-breakpoint
ALTER TABLE "fin"."commitments" ADD COLUMN "monthly_payment" bigint;--> statement-breakpoint
ALTER TABLE "fin"."commitments" ADD COLUMN "account_id" uuid;--> statement-breakpoint
ALTER TABLE "fin"."commitments" ADD COLUMN "plan" text;--> statement-breakpoint
ALTER TABLE "fin"."commitments" ADD COLUMN "revision" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "fin"."balance_snapshots" ADD CONSTRAINT "balance_snapshots_account_fk" FOREIGN KEY ("owner_id","account_id") REFERENCES "fin"."accounts"("owner_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fin"."balance_snapshots" ADD CONSTRAINT "balance_snapshots_corrects_fk" FOREIGN KEY ("owner_id","corrects_id") REFERENCES "fin"."balance_snapshots"("owner_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fin"."balance_snapshots" ADD CONSTRAINT "balance_snapshots_superseded_fk" FOREIGN KEY ("owner_id","superseded_by_id") REFERENCES "fin"."balance_snapshots"("owner_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fin"."commitment_balances" ADD CONSTRAINT "commitment_balances_commitment_fk" FOREIGN KEY ("owner_id","commitment_id") REFERENCES "fin"."commitments"("owner_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fin"."commitment_balances" ADD CONSTRAINT "commitment_balances_superseded_fk" FOREIGN KEY ("owner_id","superseded_by_id") REFERENCES "fin"."commitment_balances"("owner_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fin"."commitment_rate_terms" ADD CONSTRAINT "commitment_rate_terms_commitment_fk" FOREIGN KEY ("owner_id","commitment_id","commitment_type") REFERENCES "fin"."commitments"("owner_id","id","type") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fin"."recurring_occurrences" ADD CONSTRAINT "recurring_occurrences_rule_fk" FOREIGN KEY ("owner_id","rule_id") REFERENCES "fin"."recurring_rules"("owner_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fin"."recurring_occurrences" ADD CONSTRAINT "recurring_occurrences_transaction_fk" FOREIGN KEY ("owner_id","transaction_id") REFERENCES "fin"."transactions"("owner_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fin"."recurring_rule_versions" ADD CONSTRAINT "recurring_rule_versions_rule_fk" FOREIGN KEY ("owner_id","rule_id") REFERENCES "fin"."recurring_rules"("owner_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fin"."recurring_rule_versions" ADD CONSTRAINT "recurring_rule_versions_category_fk" FOREIGN KEY ("owner_id","category_id") REFERENCES "fin"."categories"("owner_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fin"."recurring_rule_versions" ADD CONSTRAINT "recurring_rule_versions_merchant_fk" FOREIGN KEY ("owner_id","merchant_id") REFERENCES "fin"."merchants"("owner_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fin"."recurring_rule_versions" ADD CONSTRAINT "recurring_rule_versions_account_fk" FOREIGN KEY ("owner_id","account_id") REFERENCES "fin"."accounts"("owner_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fin"."recurring_rule_versions" ADD CONSTRAINT "recurring_rule_versions_card_fk" FOREIGN KEY ("owner_id","card_id") REFERENCES "fin"."cards"("owner_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fin"."recurring_rule_versions" ADD CONSTRAINT "recurring_rule_versions_method_fk" FOREIGN KEY ("owner_id","payment_method_id") REFERENCES "fin"."payment_methods"("owner_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fin"."recurring_rule_versions" ADD CONSTRAINT "recurring_rule_versions_commitment_fk" FOREIGN KEY ("owner_id","commitment_id") REFERENCES "fin"."commitments"("owner_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "balance_snapshots_corrects_uq" ON "fin"."balance_snapshots" USING btree ("owner_id","corrects_id") WHERE "fin"."balance_snapshots"."corrects_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "balance_snapshots_account_idx" ON "fin"."balance_snapshots" USING btree ("owner_id","account_id","date");--> statement-breakpoint
CREATE INDEX "commitment_balances_idx" ON "fin"."commitment_balances" USING btree ("owner_id","commitment_id","date");--> statement-breakpoint
CREATE UNIQUE INDEX "recurring_occurrences_transaction_uq" ON "fin"."recurring_occurrences" USING btree ("owner_id","transaction_id") WHERE "fin"."recurring_occurrences"."transaction_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "recurring_rules_owner_idx" ON "fin"."recurring_rules" USING btree ("owner_id");--> statement-breakpoint
ALTER TABLE "fin"."commitments" ADD CONSTRAINT "commitments_account_fk" FOREIGN KEY ("owner_id","account_id") REFERENCES "fin"."accounts"("owner_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fin"."commitments" ADD CONSTRAINT "commitments_principal_ck" CHECK (("fin"."commitments"."initial_principal" IS NULL OR "fin"."commitments"."initial_principal" > 0) AND ("fin"."commitments"."monthly_payment" IS NULL OR "fin"."commitments"."monthly_payment" > 0));--> statement-breakpoint
ALTER TABLE "fin"."commitments" ADD CONSTRAINT "commitments_name_ck" CHECK (char_length("fin"."commitments"."name") BETWEEN 1 AND 120);--> statement-breakpoint
CREATE TRIGGER touch_updated_at BEFORE UPDATE ON fin.balance_snapshots FOR EACH ROW EXECUTE FUNCTION fin.touch_updated_at();--> statement-breakpoint
CREATE TRIGGER touch_updated_at BEFORE UPDATE ON fin.reference_rates FOR EACH ROW EXECUTE FUNCTION fin.touch_updated_at();--> statement-breakpoint
CREATE TRIGGER touch_updated_at BEFORE UPDATE ON fin.commitment_rate_terms FOR EACH ROW EXECUTE FUNCTION fin.touch_updated_at();--> statement-breakpoint
CREATE TRIGGER touch_updated_at BEFORE UPDATE ON fin.commitment_balances FOR EACH ROW EXECUTE FUNCTION fin.touch_updated_at();--> statement-breakpoint
CREATE TRIGGER touch_updated_at BEFORE UPDATE ON fin.recurring_rules FOR EACH ROW EXECUTE FUNCTION fin.touch_updated_at();--> statement-breakpoint
CREATE TRIGGER touch_updated_at BEFORE UPDATE ON fin.recurring_rule_versions FOR EACH ROW EXECUTE FUNCTION fin.touch_updated_at();--> statement-breakpoint
CREATE TRIGGER touch_updated_at BEFORE UPDATE ON fin.recurring_occurrences FOR EACH ROW EXECUTE FUNCTION fin.touch_updated_at();--> statement-breakpoint
CREATE TRIGGER bump_revision BEFORE UPDATE ON fin.recurring_rules FOR EACH ROW EXECUTE FUNCTION fin.bump_revision();--> statement-breakpoint
CREATE TRIGGER bump_revision BEFORE UPDATE ON fin.commitments FOR EACH ROW EXECUTE FUNCTION fin.bump_revision();
