CREATE TABLE "fin"."budget_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"budget_id" uuid NOT NULL,
	"effective_month" text NOT NULL,
	"amount" bigint,
	"pace" text DEFAULT 'linear' NOT NULL,
	"reason" text,
	CONSTRAINT "budget_versions_owner_id_uq" UNIQUE("owner_id","id"),
	CONSTRAINT "budget_versions_month_uq" UNIQUE("owner_id","budget_id","effective_month"),
	CONSTRAINT "budget_versions_month_ck" CHECK ("fin"."budget_versions"."effective_month" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
	CONSTRAINT "budget_versions_amount_ck" CHECK ("fin"."budget_versions"."amount" IS NULL OR "fin"."budget_versions"."amount" >= 0),
	CONSTRAINT "budget_versions_pace_ck" CHECK ("fin"."budget_versions"."pace" IN ('linear','scheduled','irregular','none')),
	CONSTRAINT "budget_versions_reason_ck" CHECK ("fin"."budget_versions"."reason" IS NULL OR char_length("fin"."budget_versions"."reason") BETWEEN 1 AND 300)
);
--> statement-breakpoint
CREATE TABLE "fin"."budgets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"category_id" uuid NOT NULL,
	"archived_at" timestamp with time zone,
	CONSTRAINT "budgets_owner_id_uq" UNIQUE("owner_id","id"),
	CONSTRAINT "budgets_owner_category_uq" UNIQUE("owner_id","category_id")
);
--> statement-breakpoint
CREATE TABLE "fin"."envelope_categories" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"envelope_id" uuid NOT NULL,
	"category_id" uuid NOT NULL,
	CONSTRAINT "envelope_categories_owner_id_uq" UNIQUE("owner_id","id"),
	CONSTRAINT "envelope_categories_category_uq" UNIQUE("owner_id","category_id")
);
--> statement-breakpoint
CREATE TABLE "fin"."envelope_closings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"month" text NOT NULL,
	"revision" integer NOT NULL,
	"effective" boolean NOT NULL,
	"envelope_id" uuid NOT NULL,
	"allocation" bigint NOT NULL,
	"carried_in" bigint NOT NULL,
	"spent" bigint NOT NULL,
	"rest" bigint NOT NULL,
	"surplus_policy" text NOT NULL,
	"deficit_policy" text NOT NULL,
	"to_savings" bigint NOT NULL,
	"carry_out" bigint NOT NULL,
	"released" bigint NOT NULL,
	"overspent" bigint NOT NULL,
	"deducted" bigint NOT NULL,
	"recorded" bigint NOT NULL,
	"resolution" text,
	CONSTRAINT "envelope_closings_owner_id_uq" UNIQUE("owner_id","id"),
	CONSTRAINT "envelope_closings_revision_uq" UNIQUE("owner_id","month","envelope_id","revision"),
	CONSTRAINT "envelope_closings_month_ck" CHECK ("fin"."envelope_closings"."month" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
	CONSTRAINT "envelope_closings_revision_ck" CHECK ("fin"."envelope_closings"."revision" >= 1),
	CONSTRAINT "envelope_closings_rest_ck" CHECK ("fin"."envelope_closings"."rest" = "fin"."envelope_closings"."allocation" + "fin"."envelope_closings"."carried_in" - "fin"."envelope_closings"."spent"),
	CONSTRAINT "envelope_closings_split_ck" CHECK ("fin"."envelope_closings"."to_savings" >= 0 AND "fin"."envelope_closings"."released" >= 0 AND "fin"."envelope_closings"."overspent" >= 0 AND "fin"."envelope_closings"."deducted" >= 0 AND "fin"."envelope_closings"."recorded" >= 0
          AND "fin"."envelope_closings"."overspent" = GREATEST(0, -"fin"."envelope_closings"."rest")
          AND "fin"."envelope_closings"."to_savings" + "fin"."envelope_closings"."released" + GREATEST(0, "fin"."envelope_closings"."carry_out") = GREATEST(0, "fin"."envelope_closings"."rest")
          AND "fin"."envelope_closings"."deducted" + "fin"."envelope_closings"."recorded" + GREATEST(0, -"fin"."envelope_closings"."carry_out") = "fin"."envelope_closings"."overspent"),
	CONSTRAINT "envelope_closings_resolution_ck" CHECK ("fin"."envelope_closings"."resolution" IS NULL OR "fin"."envelope_closings"."resolution" IN ('deduct_available','carry_deficit','record_only'))
);
--> statement-breakpoint
CREATE TABLE "fin"."envelope_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"envelope_id" uuid NOT NULL,
	"effective_month" text NOT NULL,
	"allocation" bigint NOT NULL,
	"surplus_policy" text DEFAULT 'savings' NOT NULL,
	"deficit_policy" text DEFAULT 'record_only' NOT NULL,
	"reason" text,
	CONSTRAINT "envelope_versions_owner_id_uq" UNIQUE("owner_id","id"),
	CONSTRAINT "envelope_versions_month_uq" UNIQUE("owner_id","envelope_id","effective_month"),
	CONSTRAINT "envelope_versions_month_ck" CHECK ("fin"."envelope_versions"."effective_month" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
	CONSTRAINT "envelope_versions_allocation_ck" CHECK ("fin"."envelope_versions"."allocation" >= 0),
	CONSTRAINT "envelope_versions_surplus_ck" CHECK ("fin"."envelope_versions"."surplus_policy" IN ('savings','carry_over','reset')),
	CONSTRAINT "envelope_versions_deficit_ck" CHECK ("fin"."envelope_versions"."deficit_policy" IN ('record_only','carry_deficit','deduct_from_savings')),
	CONSTRAINT "envelope_versions_reason_ck" CHECK ("fin"."envelope_versions"."reason" IS NULL OR char_length("fin"."envelope_versions"."reason") BETWEEN 1 AND 300)
);
--> statement-breakpoint
CREATE TABLE "fin"."envelopes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"name" text NOT NULL,
	"name_key" text NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"archived_at" timestamp with time zone,
	CONSTRAINT "envelopes_owner_id_uq" UNIQUE("owner_id","id"),
	CONSTRAINT "envelopes_name_ck" CHECK (char_length("fin"."envelopes"."name") BETWEEN 1 AND 60)
);
--> statement-breakpoint
CREATE TABLE "fin"."goal_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"goal_id" uuid NOT NULL,
	"effective_month" text NOT NULL,
	"amount" bigint,
	CONSTRAINT "goal_versions_owner_id_uq" UNIQUE("owner_id","id"),
	CONSTRAINT "goal_versions_month_uq" UNIQUE("owner_id","goal_id","effective_month"),
	CONSTRAINT "goal_versions_month_ck" CHECK ("fin"."goal_versions"."effective_month" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
	CONSTRAINT "goal_versions_amount_ck" CHECK ("fin"."goal_versions"."amount" IS NULL OR "fin"."goal_versions"."amount" >= 0)
);
--> statement-breakpoint
CREATE TABLE "fin"."goals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"scope" text,
	"method" text,
	"target_amount" bigint,
	"target_date" date,
	"commitment_id" uuid,
	"start_amount" bigint,
	"note" text,
	"archived_at" timestamp with time zone,
	CONSTRAINT "goals_owner_id_uq" UNIQUE("owner_id","id"),
	CONSTRAINT "goals_kind_ck" CHECK ("fin"."goals"."kind" IN ('spending','savings','debt','other')),
	CONSTRAINT "goals_name_ck" CHECK (char_length("fin"."goals"."name") BETWEEN 1 AND 80),
	CONSTRAINT "goals_shape_ck" CHECK (("fin"."goals"."kind" = 'spending' AND "fin"."goals"."scope" IN ('total','method') AND ("fin"."goals"."scope" = 'method') = ("fin"."goals"."method" IS NOT NULL))
          OR ("fin"."goals"."kind" = 'savings' AND "fin"."goals"."scope" IS NULL AND "fin"."goals"."target_amount" > 0)
          OR ("fin"."goals"."kind" = 'debt' AND "fin"."goals"."scope" IS NULL AND "fin"."goals"."commitment_id" IS NOT NULL AND "fin"."goals"."target_amount" >= 0)
          OR ("fin"."goals"."kind" = 'other' AND "fin"."goals"."scope" IS NULL AND char_length(coalesce("fin"."goals"."note", '')) BETWEEN 1 AND 300)),
	CONSTRAINT "goals_method_ck" CHECK ("fin"."goals"."method" IS NULL OR "fin"."goals"."method" IN ('cash','card','bank','cibus'))
);
--> statement-breakpoint
CREATE TABLE "fin"."savings_allocations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"month" text NOT NULL,
	"amount" bigint NOT NULL,
	"reason" text,
	CONSTRAINT "savings_allocations_owner_id_uq" UNIQUE("owner_id","id"),
	CONSTRAINT "savings_allocations_month_ck" CHECK ("fin"."savings_allocations"."month" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
	CONSTRAINT "savings_allocations_amount_ck" CHECK ("fin"."savings_allocations"."amount" <> 0),
	CONSTRAINT "savings_allocations_reason_ck" CHECK ("fin"."savings_allocations"."reason" IS NULL OR char_length("fin"."savings_allocations"."reason") BETWEEN 1 AND 300)
);
--> statement-breakpoint
ALTER TABLE "fin"."transactions" ADD COLUMN "envelope_id" uuid;--> statement-breakpoint
ALTER TABLE "fin"."transactions" ADD COLUMN "returned_on" date;--> statement-breakpoint
ALTER TABLE "fin"."budget_versions" ADD CONSTRAINT "budget_versions_budget_fk" FOREIGN KEY ("owner_id","budget_id") REFERENCES "fin"."budgets"("owner_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fin"."budgets" ADD CONSTRAINT "budgets_category_fk" FOREIGN KEY ("owner_id","category_id") REFERENCES "fin"."categories"("owner_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fin"."envelope_categories" ADD CONSTRAINT "envelope_categories_envelope_fk" FOREIGN KEY ("owner_id","envelope_id") REFERENCES "fin"."envelopes"("owner_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fin"."envelope_categories" ADD CONSTRAINT "envelope_categories_category_fk" FOREIGN KEY ("owner_id","category_id") REFERENCES "fin"."categories"("owner_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fin"."envelope_closings" ADD CONSTRAINT "envelope_closings_envelope_fk" FOREIGN KEY ("owner_id","envelope_id") REFERENCES "fin"."envelopes"("owner_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fin"."envelope_versions" ADD CONSTRAINT "envelope_versions_envelope_fk" FOREIGN KEY ("owner_id","envelope_id") REFERENCES "fin"."envelopes"("owner_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fin"."goal_versions" ADD CONSTRAINT "goal_versions_goal_fk" FOREIGN KEY ("owner_id","goal_id") REFERENCES "fin"."goals"("owner_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fin"."goals" ADD CONSTRAINT "goals_commitment_fk" FOREIGN KEY ("owner_id","commitment_id") REFERENCES "fin"."commitments"("owner_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "envelope_closings_effective_uq" ON "fin"."envelope_closings" USING btree ("owner_id","month","envelope_id") WHERE "fin"."envelope_closings"."effective";--> statement-breakpoint
CREATE INDEX "envelope_closings_month_idx" ON "fin"."envelope_closings" USING btree ("owner_id","month");--> statement-breakpoint
CREATE UNIQUE INDEX "envelopes_active_name_uq" ON "fin"."envelopes" USING btree ("owner_id","name_key") WHERE "fin"."envelopes"."archived_at" IS NULL;--> statement-breakpoint
ALTER TABLE "fin"."transactions" ADD CONSTRAINT "transactions_envelope_fk" FOREIGN KEY ("owner_id","envelope_id") REFERENCES "fin"."envelopes"("owner_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fin"."transactions" ADD CONSTRAINT "transactions_envelope_ck" CHECK (("fin"."transactions"."envelope_id" IS NULL OR ("fin"."transactions"."kind" IN ('expense','refund') AND "fin"."transactions"."funding" = 'personal')) AND ("fin"."transactions"."returned_on" IS NULL OR "fin"."transactions"."envelope_id" IS NOT NULL));--> statement-breakpoint
CREATE TRIGGER touch_updated_at BEFORE UPDATE ON fin.budgets FOR EACH ROW EXECUTE FUNCTION fin.touch_updated_at();--> statement-breakpoint
CREATE TRIGGER touch_updated_at BEFORE UPDATE ON fin.budget_versions FOR EACH ROW EXECUTE FUNCTION fin.touch_updated_at();--> statement-breakpoint
CREATE TRIGGER touch_updated_at BEFORE UPDATE ON fin.envelopes FOR EACH ROW EXECUTE FUNCTION fin.touch_updated_at();--> statement-breakpoint
CREATE TRIGGER touch_updated_at BEFORE UPDATE ON fin.envelope_versions FOR EACH ROW EXECUTE FUNCTION fin.touch_updated_at();--> statement-breakpoint
CREATE TRIGGER touch_updated_at BEFORE UPDATE ON fin.envelope_categories FOR EACH ROW EXECUTE FUNCTION fin.touch_updated_at();--> statement-breakpoint
CREATE TRIGGER touch_updated_at BEFORE UPDATE ON fin.envelope_closings FOR EACH ROW EXECUTE FUNCTION fin.touch_updated_at();--> statement-breakpoint
CREATE TRIGGER touch_updated_at BEFORE UPDATE ON fin.savings_allocations FOR EACH ROW EXECUTE FUNCTION fin.touch_updated_at();--> statement-breakpoint
CREATE TRIGGER touch_updated_at BEFORE UPDATE ON fin.goals FOR EACH ROW EXECUTE FUNCTION fin.touch_updated_at();--> statement-breakpoint
CREATE TRIGGER touch_updated_at BEFORE UPDATE ON fin.goal_versions FOR EACH ROW EXECUTE FUNCTION fin.touch_updated_at();
