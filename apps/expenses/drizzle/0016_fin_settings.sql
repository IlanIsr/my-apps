CREATE TABLE "fin"."dismissed_duplicates" (
	"owner_id" text NOT NULL,
	"entity" text NOT NULL,
	"a_id" uuid NOT NULL,
	"b_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "dismissed_duplicates_pk" PRIMARY KEY("owner_id","entity","a_id","b_id"),
	CONSTRAINT "dismissed_duplicates_order_ck" CHECK ("fin"."dismissed_duplicates"."a_id" < "fin"."dismissed_duplicates"."b_id"),
	CONSTRAINT "dismissed_duplicates_entity_ck" CHECK ("fin"."dismissed_duplicates"."entity" IN ('merchant','store','product'))
);
--> statement-breakpoint
CREATE TABLE "fin"."payment_methods" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"name" text NOT NULL,
	"name_key" text NOT NULL,
	"account_id" uuid NOT NULL,
	"archived_at" timestamp with time zone,
	CONSTRAINT "payment_methods_owner_id_uq" UNIQUE("owner_id","id"),
	CONSTRAINT "payment_methods_no_number_ck" CHECK ("fin"."payment_methods"."name" !~ '[0-9]{5,}')
);
--> statement-breakpoint
ALTER TABLE "fin"."accounts" ADD COLUMN "institution" text;--> statement-breakpoint
ALTER TABLE "fin"."accounts" ADD COLUMN "number_last4" text;--> statement-breakpoint
ALTER TABLE "fin"."accounts" ADD COLUMN "liquid" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "fin"."merchants" ADD COLUMN "kind" text DEFAULT 'other' NOT NULL;--> statement-breakpoint
ALTER TABLE "fin"."merchants" ADD COLUMN "online" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "fin"."stores" ADD COLUMN "archived_with_merchant" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "fin"."payment_methods" ADD CONSTRAINT "payment_methods_account_fk" FOREIGN KEY ("owner_id","account_id") REFERENCES "fin"."accounts"("owner_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "payment_methods_active_name_uq" ON "fin"."payment_methods" USING btree ("owner_id","name_key") WHERE "fin"."payment_methods"."archived_at" IS NULL;--> statement-breakpoint
ALTER TABLE "fin"."accounts" ADD CONSTRAINT "accounts_number_ck" CHECK ("fin"."accounts"."number_last4" IS NULL OR "fin"."accounts"."number_last4" ~ '^[0-9]{4}$');--> statement-breakpoint
ALTER TABLE "fin"."merchants" ADD CONSTRAINT "merchants_kind_ck" CHECK ("fin"."merchants"."kind" IN ('supermarket','pharmacy','fuel','cafe','restaurant','online_delivery','market','department_store','other'));--> statement-breakpoint
CREATE TRIGGER touch_updated_at BEFORE UPDATE ON fin.payment_methods FOR EACH ROW EXECUTE FUNCTION fin.touch_updated_at();
