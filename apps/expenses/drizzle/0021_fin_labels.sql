ALTER TABLE "fin"."product_labels" ADD COLUMN "uses" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "fin"."product_labels" ADD COLUMN "disabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "fin"."product_labels" ADD COLUMN "updated_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "fin"."product_labels" DROP CONSTRAINT "product_labels_pk";
--> statement-breakpoint
ALTER TABLE "fin"."product_labels" ADD CONSTRAINT "product_labels_pk" PRIMARY KEY("owner_id","merchant_id","label_key","product_id");--> statement-breakpoint
ALTER TABLE "fin"."product_labels" ADD CONSTRAINT "product_labels_uses_ck" CHECK ("fin"."product_labels"."uses" >= 1);--> statement-breakpoint
CREATE TRIGGER touch_updated_at BEFORE UPDATE ON fin.product_labels FOR EACH ROW EXECUTE FUNCTION fin.touch_updated_at();
