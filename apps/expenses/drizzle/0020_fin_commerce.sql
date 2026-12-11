CREATE TABLE "fin"."equivalence_groups" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"name" text NOT NULL,
	"per" text NOT NULL,
	"archived_at" timestamp with time zone,
	CONSTRAINT "equivalence_groups_owner_id_uq" UNIQUE("owner_id","id"),
	CONSTRAINT "equivalence_groups_per_ck" CHECK ("fin"."equivalence_groups"."per" IN ('unit','kg','l')),
	CONSTRAINT "equivalence_groups_name_ck" CHECK (char_length("fin"."equivalence_groups"."name") BETWEEN 1 AND 80)
);
--> statement-breakpoint
CREATE TABLE "fin"."product_barcodes" (
	"owner_id" text NOT NULL,
	"barcode" text NOT NULL,
	"product_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "product_barcodes_pk" PRIMARY KEY("owner_id","barcode"),
	CONSTRAINT "product_barcodes_ck" CHECK ("fin"."product_barcodes"."barcode" ~ '^[0-9]{3,32}$')
);
--> statement-breakpoint
CREATE TABLE "fin"."product_labels" (
	"owner_id" text NOT NULL,
	"merchant_id" uuid NOT NULL,
	"label_key" text NOT NULL,
	"product_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "product_labels_pk" PRIMARY KEY("owner_id","merchant_id","label_key")
);
--> statement-breakpoint
CREATE TABLE "fin"."products" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"name" text NOT NULL,
	"name_key" text NOT NULL,
	"unit" text DEFAULT 'unit' NOT NULL,
	"aisle" text,
	"default_category_id" uuid,
	"content_milli" integer,
	"content_unit" text,
	"group_id" uuid,
	"merged_into_id" uuid,
	"archived_at" timestamp with time zone,
	"revision" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "products_owner_id_uq" UNIQUE("owner_id","id"),
	CONSTRAINT "products_not_merged_into_self_ck" CHECK ("fin"."products"."merged_into_id" IS NULL OR "fin"."products"."merged_into_id" <> "fin"."products"."id"),
	CONSTRAINT "products_unit_ck" CHECK ("fin"."products"."unit" IN ('unit','kg')),
	CONSTRAINT "products_name_ck" CHECK (char_length("fin"."products"."name") BETWEEN 1 AND 120),
	CONSTRAINT "products_content_ck" CHECK (("fin"."products"."content_milli" IS NULL AND "fin"."products"."content_unit" IS NULL) OR ("fin"."products"."content_milli" > 0 AND "fin"."products"."content_milli" <= 1000000 AND "fin"."products"."content_unit" IN ('l','kg') AND "fin"."products"."unit" = 'unit'))
);
--> statement-breakpoint
CREATE TABLE "fin"."receipt_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"receipt_id" uuid NOT NULL,
	"position" smallint NOT NULL,
	"kind" text DEFAULT 'item' NOT NULL,
	"product_id" uuid,
	"barcode" text,
	"label" text NOT NULL,
	"unit" text DEFAULT 'unit' NOT NULL,
	"quantity_milli" integer NOT NULL,
	"unit_price" bigint NOT NULL,
	"discount" bigint DEFAULT 0 NOT NULL,
	"deposit" bigint DEFAULT 0 NOT NULL,
	"category_id" uuid,
	"regular_price" bigint,
	"promo_note" text,
	"promo_condition" text,
	"promo_min_quantity_milli" integer,
	"promo_end_date" date,
	"uncertain" boolean DEFAULT false NOT NULL,
	"paid" bigint,
	"effective_price" bigint,
	CONSTRAINT "receipt_items_owner_id_uq" UNIQUE("owner_id","id"),
	CONSTRAINT "receipt_items_position_uq" UNIQUE("owner_id","receipt_id","position"),
	CONSTRAINT "receipt_items_kind_ck" CHECK ("fin"."receipt_items"."kind" IN ('item','adjustment')),
	CONSTRAINT "receipt_items_unit_ck" CHECK ("fin"."receipt_items"."unit" IN ('unit','kg')),
	CONSTRAINT "receipt_items_label_ck" CHECK (char_length("fin"."receipt_items"."label") BETWEEN 1 AND 120),
	CONSTRAINT "receipt_items_quantity_ck" CHECK ("fin"."receipt_items"."quantity_milli" > 0 AND "fin"."receipt_items"."quantity_milli" <= 10000000),
	CONSTRAINT "receipt_items_amounts_ck" CHECK ("fin"."receipt_items"."unit_price" BETWEEN -100000000 AND 100000000 AND "fin"."receipt_items"."discount" BETWEEN 0 AND 100000000 AND "fin"."receipt_items"."deposit" BETWEEN 0 AND 100000000
          AND ("fin"."receipt_items"."kind" = 'adjustment' OR "fin"."receipt_items"."unit_price" >= 0) AND ("fin"."receipt_items"."regular_price" IS NULL OR "fin"."receipt_items"."regular_price" BETWEEN 0 AND 100000000)),
	CONSTRAINT "receipt_items_adjustment_ck" CHECK ("fin"."receipt_items"."kind" = 'item' OR ("fin"."receipt_items"."product_id" IS NULL AND "fin"."receipt_items"."discount" = 0 AND "fin"."receipt_items"."deposit" = 0)),
	CONSTRAINT "receipt_items_promo_ck" CHECK (("fin"."receipt_items"."promo_note" IS NULL AND "fin"."receipt_items"."promo_condition" IS NULL AND "fin"."receipt_items"."promo_min_quantity_milli" IS NULL AND "fin"."receipt_items"."promo_end_date" IS NULL)
          OR ("fin"."receipt_items"."promo_note" IS NOT NULL AND char_length("fin"."receipt_items"."promo_note") BETWEEN 1 AND 120 AND "fin"."receipt_items"."promo_condition" IN ('none','min_quantity','unknown')
              AND (("fin"."receipt_items"."promo_condition" = 'min_quantity') = ("fin"."receipt_items"."promo_min_quantity_milli" IS NOT NULL))))
);
--> statement-breakpoint
CREATE TABLE "fin"."receipts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"kind" text DEFAULT 'personal' NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"store_id" uuid,
	"merchant_id" uuid,
	"date" date,
	"declared_total" bigint,
	"global_discount" bigint DEFAULT 0 NOT NULL,
	"default_category_id" uuid,
	"payment" text,
	"payer" text,
	"note" text,
	"source" text DEFAULT 'manual' NOT NULL,
	"client_key" uuid,
	"finalized_at" timestamp with time zone,
	"revision" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "receipts_owner_id_uq" UNIQUE("owner_id","id"),
	CONSTRAINT "receipts_owner_id_kind_uq" UNIQUE("owner_id","id","kind"),
	CONSTRAINT "receipts_kind_ck" CHECK ("fin"."receipts"."kind" IN ('personal','third_party','external')),
	CONSTRAINT "receipts_status_ck" CHECK ("fin"."receipts"."status" IN ('draft','final')),
	CONSTRAINT "receipts_source_ck" CHECK ("fin"."receipts"."source" IN ('manual','photo','text','legacy')),
	CONSTRAINT "receipts_store_ck" CHECK (("fin"."receipts"."store_id" IS NULL) = ("fin"."receipts"."merchant_id" IS NULL)),
	CONSTRAINT "receipts_final_ck" CHECK ("fin"."receipts"."status" = 'draft' OR ("fin"."receipts"."store_id" IS NOT NULL AND "fin"."receipts"."date" IS NOT NULL AND "fin"."receipts"."finalized_at" IS NOT NULL)),
	CONSTRAINT "receipts_amounts_ck" CHECK (("fin"."receipts"."declared_total" IS NULL OR "fin"."receipts"."declared_total" BETWEEN -100000000 AND 100000000) AND "fin"."receipts"."global_discount" BETWEEN 0 AND 100000000),
	CONSTRAINT "receipts_note_ck" CHECK ("fin"."receipts"."note" IS NULL OR char_length("fin"."receipts"."note") <= 500),
	CONSTRAINT "receipts_payer_ck" CHECK ("fin"."receipts"."payer" IS NULL OR char_length("fin"."receipts"."payer") BETWEEN 1 AND 120)
);
--> statement-breakpoint
CREATE TABLE "fin"."shopping_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"product_id" uuid,
	"group_id" uuid,
	"quantity_milli" integer DEFAULT 1000 NOT NULL,
	"checked" boolean DEFAULT false NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "shopping_items_owner_id_uq" UNIQUE("owner_id","id"),
	CONSTRAINT "shopping_items_target_ck" CHECK (("fin"."shopping_items"."product_id" IS NULL) <> ("fin"."shopping_items"."group_id" IS NULL)),
	CONSTRAINT "shopping_items_quantity_ck" CHECK ("fin"."shopping_items"."quantity_milli" > 0 AND "fin"."shopping_items"."quantity_milli" <= 10000000)
);
--> statement-breakpoint
ALTER TABLE "fin"."transactions" ADD COLUMN "receipt_id" uuid;--> statement-breakpoint
ALTER TABLE "fin"."transactions" ADD COLUMN "receipt_kind" text;--> statement-breakpoint
ALTER TABLE "fin"."product_barcodes" ADD CONSTRAINT "product_barcodes_product_fk" FOREIGN KEY ("owner_id","product_id") REFERENCES "fin"."products"("owner_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fin"."product_labels" ADD CONSTRAINT "product_labels_merchant_fk" FOREIGN KEY ("owner_id","merchant_id") REFERENCES "fin"."merchants"("owner_id","id") ON DELETE no action ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "fin"."product_labels" ADD CONSTRAINT "product_labels_product_fk" FOREIGN KEY ("owner_id","product_id") REFERENCES "fin"."products"("owner_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fin"."products" ADD CONSTRAINT "products_category_fk" FOREIGN KEY ("owner_id","default_category_id") REFERENCES "fin"."categories"("owner_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fin"."products" ADD CONSTRAINT "products_group_fk" FOREIGN KEY ("owner_id","group_id") REFERENCES "fin"."equivalence_groups"("owner_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fin"."products" ADD CONSTRAINT "products_merged_fk" FOREIGN KEY ("owner_id","merged_into_id") REFERENCES "fin"."products"("owner_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fin"."receipt_items" ADD CONSTRAINT "receipt_items_receipt_fk" FOREIGN KEY ("owner_id","receipt_id") REFERENCES "fin"."receipts"("owner_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fin"."receipt_items" ADD CONSTRAINT "receipt_items_product_fk" FOREIGN KEY ("owner_id","product_id") REFERENCES "fin"."products"("owner_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fin"."receipt_items" ADD CONSTRAINT "receipt_items_category_fk" FOREIGN KEY ("owner_id","category_id") REFERENCES "fin"."categories"("owner_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fin"."receipts" ADD CONSTRAINT "receipts_store_merchant_fk" FOREIGN KEY ("owner_id","store_id","merchant_id") REFERENCES "fin"."stores"("owner_id","id","merchant_id") ON DELETE no action ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "fin"."receipts" ADD CONSTRAINT "receipts_category_fk" FOREIGN KEY ("owner_id","default_category_id") REFERENCES "fin"."categories"("owner_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fin"."shopping_items" ADD CONSTRAINT "shopping_items_product_fk" FOREIGN KEY ("owner_id","product_id") REFERENCES "fin"."products"("owner_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fin"."shopping_items" ADD CONSTRAINT "shopping_items_group_fk" FOREIGN KEY ("owner_id","group_id") REFERENCES "fin"."equivalence_groups"("owner_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "product_barcodes_product_idx" ON "fin"."product_barcodes" USING btree ("owner_id","product_id");--> statement-breakpoint
CREATE INDEX "products_owner_key_idx" ON "fin"."products" USING btree ("owner_id","name_key");--> statement-breakpoint
CREATE INDEX "receipt_items_product_idx" ON "fin"."receipt_items" USING btree ("owner_id","product_id");--> statement-breakpoint
CREATE UNIQUE INDEX "receipts_client_key_uq" ON "fin"."receipts" USING btree ("owner_id","client_key") WHERE "fin"."receipts"."client_key" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "receipts_owner_date_idx" ON "fin"."receipts" USING btree ("owner_id","date");--> statement-breakpoint
CREATE INDEX "receipts_owner_store_idx" ON "fin"."receipts" USING btree ("owner_id","store_id");--> statement-breakpoint
CREATE UNIQUE INDEX "shopping_items_product_uq" ON "fin"."shopping_items" USING btree ("owner_id","product_id") WHERE "fin"."shopping_items"."product_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "shopping_items_group_uq" ON "fin"."shopping_items" USING btree ("owner_id","group_id") WHERE "fin"."shopping_items"."group_id" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "fin"."transactions" ADD CONSTRAINT "transactions_receipt_fk" FOREIGN KEY ("owner_id","receipt_id","receipt_kind") REFERENCES "fin"."receipts"("owner_id","id","kind") ON DELETE no action ON UPDATE restrict;--> statement-breakpoint
CREATE UNIQUE INDEX "transactions_receipt_uq" ON "fin"."transactions" USING btree ("owner_id","receipt_id") WHERE "fin"."transactions"."receipt_id" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "fin"."transactions" ADD CONSTRAINT "transactions_receipt_ck" CHECK (("fin"."transactions"."receipt_id" IS NULL AND "fin"."transactions"."receipt_kind" IS NULL)
          OR ("fin"."transactions"."receipt_id" IS NOT NULL AND "fin"."transactions"."kind" = 'expense'
              AND (("fin"."transactions"."receipt_kind" = 'personal' AND "fin"."transactions"."funding" = 'personal') OR ("fin"."transactions"."receipt_kind" = 'third_party' AND "fin"."transactions"."funding" = 'third_party'))));--> statement-breakpoint
CREATE TRIGGER touch_updated_at BEFORE UPDATE ON fin.equivalence_groups FOR EACH ROW EXECUTE FUNCTION fin.touch_updated_at();--> statement-breakpoint
CREATE TRIGGER touch_updated_at BEFORE UPDATE ON fin.products FOR EACH ROW EXECUTE FUNCTION fin.touch_updated_at();--> statement-breakpoint
CREATE TRIGGER touch_updated_at BEFORE UPDATE ON fin.receipts FOR EACH ROW EXECUTE FUNCTION fin.touch_updated_at();--> statement-breakpoint
CREATE TRIGGER touch_updated_at BEFORE UPDATE ON fin.receipt_items FOR EACH ROW EXECUTE FUNCTION fin.touch_updated_at();--> statement-breakpoint
CREATE TRIGGER touch_updated_at BEFORE UPDATE ON fin.shopping_items FOR EACH ROW EXECUTE FUNCTION fin.touch_updated_at();--> statement-breakpoint
CREATE TRIGGER bump_revision BEFORE UPDATE ON fin.products FOR EACH ROW EXECUTE FUNCTION fin.bump_revision();--> statement-breakpoint
CREATE TRIGGER bump_revision BEFORE UPDATE ON fin.receipts FOR EACH ROW EXECUTE FUNCTION fin.bump_revision();--> statement-breakpoint

-- ── receipts: drafts carry nothing, final receipts are complete and funded as their kind says ──
CREATE OR REPLACE FUNCTION fin.assert_receipt(p_owner text, p_receipt uuid) RETURNS void LANGUAGE plpgsql AS $$
DECLARE r record; present boolean; n int;
BEGIN
  SELECT kind, status INTO r FROM fin.receipts WHERE owner_id = p_owner AND id = p_receipt;
  present := FOUND;
  SELECT count(*) INTO n FROM fin.transactions WHERE owner_id = p_owner AND receipt_id = p_receipt;
  IF NOT present THEN
    IF n > 0 THEN RAISE EXCEPTION 'fin:receipt-missing' USING ERRCODE = 'foreign_key_violation'; END IF;
    RETURN;
  END IF;
  -- a draft creates no transaction (spec §17.3)
  IF r.status = 'draft' AND n > 0 THEN RAISE EXCEPTION 'fin:receipt-draft-linked' USING ERRCODE = 'check_violation'; END IF;
  IF r.status = 'final' THEN
    -- personal / third-party: exactly one transaction; external: none (also guaranteed by the composite FK)
    IF r.kind <> 'external' AND n <> 1 THEN RAISE EXCEPTION 'fin:receipt-transaction-missing' USING ERRCODE = 'check_violation'; END IF;
    IF EXISTS (SELECT 1 FROM fin.receipt_items WHERE owner_id = p_owner AND receipt_id = p_receipt AND kind = 'item'
               AND (product_id IS NULL OR uncertain OR paid IS NULL OR effective_price IS NULL)) THEN
      RAISE EXCEPTION 'fin:receipt-final-incomplete' USING ERRCODE = 'check_violation';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM fin.receipt_items WHERE owner_id = p_owner AND receipt_id = p_receipt AND kind = 'item') THEN
      RAISE EXCEPTION 'fin:receipt-final-empty' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION fin.check_receipt() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'receipts' THEN
    IF TG_OP = 'DELETE' THEN PERFORM fin.assert_receipt(OLD.owner_id, OLD.id); ELSE PERFORM fin.assert_receipt(NEW.owner_id, NEW.id); END IF;
  ELSIF TG_TABLE_NAME = 'receipt_items' THEN
    IF TG_OP = 'DELETE' THEN PERFORM fin.assert_receipt(OLD.owner_id, OLD.receipt_id); ELSE PERFORM fin.assert_receipt(NEW.owner_id, NEW.receipt_id); END IF;
  ELSE
    IF TG_OP <> 'INSERT' AND OLD.receipt_id IS NOT NULL THEN PERFORM fin.assert_receipt(OLD.owner_id, OLD.receipt_id); END IF;
    IF TG_OP <> 'DELETE' AND NEW.receipt_id IS NOT NULL THEN PERFORM fin.assert_receipt(NEW.owner_id, NEW.receipt_id); END IF;
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER check_receipt AFTER INSERT OR UPDATE ON fin.receipts
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION fin.check_receipt();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER check_receipt AFTER INSERT OR UPDATE OR DELETE ON fin.receipt_items
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION fin.check_receipt();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER check_receipt AFTER INSERT OR UPDATE OR DELETE ON fin.transactions
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION fin.check_receipt();
--> statement-breakpoint

-- ── price observations: items of final receipts of every kind, same weight (spec §18.1) ──
CREATE VIEW fin.price_observations AS
  SELECT i.owner_id, i.id AS item_id, i.receipt_id, i.product_id, r.store_id, r.merchant_id, r.date, r.kind AS receipt_kind,
         i.unit, i.quantity_milli, i.unit_price AS listed_price,
         -- a printed price without a promotion is the regular price; a promotional one never is (domain priceObservations)
         coalesce(i.regular_price, CASE WHEN i.promo_note IS NULL THEN i.unit_price END) AS regular_price,
         i.effective_price, i.paid,
         i.promo_note, i.promo_condition, i.promo_min_quantity_milli, i.promo_end_date
    FROM fin.receipt_items i JOIN fin.receipts r ON r.owner_id = i.owner_id AND r.id = i.receipt_id
   WHERE r.status = 'final' AND i.kind = 'item' AND i.product_id IS NOT NULL;
--> statement-breakpoint
-- ── the user's own purchases (personal + paid by a third party): external receipts left out by construction ──
CREATE VIEW fin.personal_receipt_items AS
  SELECT i.owner_id, i.id AS item_id, i.receipt_id, i.product_id, r.store_id, r.merchant_id, r.date, r.kind AS receipt_kind,
         i.unit, i.quantity_milli, i.paid, i.category_id
    FROM fin.receipt_items i JOIN fin.receipts r ON r.owner_id = i.owner_id AND r.id = i.receipt_id
   WHERE r.status = 'final' AND r.kind IN ('personal','third_party') AND i.kind = 'item';
