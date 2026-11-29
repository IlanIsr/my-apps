CREATE TABLE "product_store_names" (
	"owner_id" text NOT NULL,
	"product_id" uuid NOT NULL,
	"store_id" uuid NOT NULL,
	"name" text NOT NULL,
	CONSTRAINT "product_store_names_product_id_store_id_pk" PRIMARY KEY("product_id","store_id")
);
--> statement-breakpoint
ALTER TABLE "product_store_names" ADD CONSTRAINT "product_store_names_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_store_names" ADD CONSTRAINT "product_store_names_store_id_stores_id_fk" FOREIGN KEY ("store_id") REFERENCES "public"."stores"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "product_store_names_owner_idx" ON "product_store_names" USING btree ("owner_id","store_id");--> statement-breakpoint
-- Backfill: each product's name at each store = the label of its latest line there.
INSERT INTO "product_store_names" ("owner_id", "product_id", "store_id", "name")
SELECT DISTINCT ON (ri."product_id", r."store_id") r."owner_id", ri."product_id", r."store_id", ri."label"
FROM "receipt_items" ri
JOIN "receipts" r ON r."id" = ri."receipt_id"
ORDER BY ri."product_id", r."store_id", r."date" DESC, r."created_at" DESC, ri."position" DESC
ON CONFLICT DO NOTHING;
