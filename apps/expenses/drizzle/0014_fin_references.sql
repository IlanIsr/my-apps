CREATE TABLE "fin"."card_config_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"card_id" uuid NOT NULL,
	"effective_month" text NOT NULL,
	"debit_type" text NOT NULL,
	"debit_day" smallint,
	CONSTRAINT "card_config_versions_owner_id_uq" UNIQUE("owner_id","id"),
	CONSTRAINT "card_config_versions_month_uq" UNIQUE("owner_id","card_id","effective_month"),
	CONSTRAINT "card_config_versions_month_ck" CHECK ("fin"."card_config_versions"."effective_month" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
	CONSTRAINT "card_config_versions_debit_type_ck" CHECK ("fin"."card_config_versions"."debit_type" IN ('immediate','deferred')),
	CONSTRAINT "card_config_versions_debit_day_ck" CHECK (("fin"."card_config_versions"."debit_type" = 'deferred' AND "fin"."card_config_versions"."debit_day" IS NOT NULL AND "fin"."card_config_versions"."debit_day" >= 1 AND "fin"."card_config_versions"."debit_day" <= 31) OR ("fin"."card_config_versions"."debit_type" = 'immediate' AND "fin"."card_config_versions"."debit_day" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "fin"."user_preferences" (
	"owner_id" text PRIMARY KEY NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"prefs" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "fin"."cards" DROP CONSTRAINT "cards_debit_type_ck";--> statement-breakpoint
ALTER TABLE "fin"."cards" DROP CONSTRAINT "cards_debit_day_ck";--> statement-breakpoint
ALTER TABLE "fin"."transactions" DROP CONSTRAINT "transactions_store_merchant_fk";
--> statement-breakpoint
ALTER TABLE "fin"."categories" ADD COLUMN "recurring_default" boolean;--> statement-breakpoint
ALTER TABLE "fin"."card_config_versions" ADD CONSTRAINT "card_config_versions_card_fk" FOREIGN KEY ("owner_id","card_id") REFERENCES "fin"."cards"("owner_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fin"."transactions" ADD CONSTRAINT "transactions_store_merchant_fk" FOREIGN KEY ("owner_id","store_id","merchant_id") REFERENCES "fin"."stores"("owner_id","id","merchant_id") ON DELETE no action ON UPDATE cascade;--> statement-breakpoint
CREATE UNIQUE INDEX "merchants_active_name_uq" ON "fin"."merchants" USING btree ("owner_id","name_key") WHERE "fin"."merchants"."archived_at" IS NULL AND "fin"."merchants"."merged_into_id" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "stores_active_name_uq" ON "fin"."stores" USING btree ("owner_id","merchant_id","name_key") WHERE "fin"."stores"."archived_at" IS NULL AND "fin"."stores"."merged_into_id" IS NULL;--> statement-breakpoint
ALTER TABLE "fin"."cards" DROP COLUMN "debit_type";--> statement-breakpoint
ALTER TABLE "fin"."cards" DROP COLUMN "debit_day";--> statement-breakpoint
CREATE TRIGGER touch_updated_at BEFORE UPDATE ON fin.card_config_versions FOR EACH ROW EXECUTE FUNCTION fin.touch_updated_at();
--> statement-breakpoint
CREATE TRIGGER touch_updated_at BEFORE UPDATE ON fin.user_preferences FOR EACH ROW EXECUTE FUNCTION fin.touch_updated_at();
