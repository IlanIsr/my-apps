CREATE TABLE "fin"."favorites" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"name" text NOT NULL,
	"name_key" text NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"template" jsonb NOT NULL,
	CONSTRAINT "favorites_owner_id_uq" UNIQUE("owner_id","id"),
	CONSTRAINT "favorites_name_ck" CHECK (char_length("fin"."favorites"."name") BETWEEN 1 AND 60),
	CONSTRAINT "favorites_template_ck" CHECK (jsonb_typeof("fin"."favorites"."template") = 'object')
);
--> statement-breakpoint
CREATE TABLE "fin"."saved_views" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"scope" text NOT NULL,
	"name" text NOT NULL,
	"name_key" text NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"pinned" boolean DEFAULT false NOT NULL,
	"config" jsonb NOT NULL,
	CONSTRAINT "saved_views_owner_id_uq" UNIQUE("owner_id","id"),
	CONSTRAINT "saved_views_scope_ck" CHECK ("fin"."saved_views"."scope" IN ('transactions')),
	CONSTRAINT "saved_views_name_ck" CHECK (char_length("fin"."saved_views"."name") BETWEEN 1 AND 60),
	CONSTRAINT "saved_views_config_ck" CHECK (jsonb_typeof("fin"."saved_views"."config") = 'object')
);
--> statement-breakpoint
ALTER TABLE "fin"."transactions" ADD COLUMN "payment_method_id" uuid;--> statement-breakpoint
ALTER TABLE "fin"."transactions" ADD COLUMN "recurring" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "fin"."transactions" ADD COLUMN "cash_rounding" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "fin"."transactions" ADD COLUMN "counterparty" text;--> statement-breakpoint
CREATE UNIQUE INDEX "favorites_owner_name_uq" ON "fin"."favorites" USING btree ("owner_id","name_key");--> statement-breakpoint
CREATE INDEX "favorites_owner_idx" ON "fin"."favorites" USING btree ("owner_id","position");--> statement-breakpoint
CREATE UNIQUE INDEX "saved_views_owner_name_uq" ON "fin"."saved_views" USING btree ("owner_id","scope","name_key");--> statement-breakpoint
ALTER TABLE "fin"."payment_methods" ADD CONSTRAINT "payment_methods_owner_id_account_uq" UNIQUE("owner_id","id","account_id");--> statement-breakpoint
ALTER TABLE "fin"."transactions" ADD CONSTRAINT "transactions_payment_method_account_fk" FOREIGN KEY ("owner_id","payment_method_id","account_id") REFERENCES "fin"."payment_methods"("owner_id","id","account_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fin"."transactions" ADD CONSTRAINT "transactions_cash_rounding_ck" CHECK ("fin"."transactions"."cash_rounding" BETWEEN -5 AND 5 AND ("fin"."transactions"."cash_rounding" = 0 OR ("fin"."transactions"."method" = 'cash' AND "fin"."transactions"."kind" = 'expense')));--> statement-breakpoint
ALTER TABLE "fin"."transactions" ADD CONSTRAINT "transactions_payment_method_ck" CHECK ("fin"."transactions"."payment_method_id" IS NULL OR ("fin"."transactions"."account_id" IS NOT NULL AND "fin"."transactions"."card_id" IS NULL));--> statement-breakpoint
ALTER TABLE "fin"."transactions" ADD CONSTRAINT "transactions_counterparty_ck" CHECK ("fin"."transactions"."counterparty" IS NULL OR char_length("fin"."transactions"."counterparty") BETWEEN 1 AND 120);--> statement-breakpoint
CREATE TRIGGER touch_updated_at BEFORE UPDATE ON fin.favorites FOR EACH ROW EXECUTE FUNCTION fin.touch_updated_at();--> statement-breakpoint
CREATE TRIGGER touch_updated_at BEFORE UPDATE ON fin.saved_views FOR EACH ROW EXECUTE FUNCTION fin.touch_updated_at();
