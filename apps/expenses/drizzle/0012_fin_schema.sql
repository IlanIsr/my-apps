CREATE SCHEMA "fin";
--> statement-breakpoint
CREATE TABLE "fin"."accounts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"name" text NOT NULL,
	"type" text NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"archived_at" timestamp with time zone,
	CONSTRAINT "accounts_owner_id_uq" UNIQUE("owner_id","id"),
	CONSTRAINT "accounts_type_ck" CHECK ("fin"."accounts"."type" IN ('bank','cash','savings','cibus','other'))
);
--> statement-breakpoint
CREATE TABLE "fin"."cards" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"account_id" uuid NOT NULL,
	"name" text NOT NULL,
	"last4" text,
	"debit_type" text NOT NULL,
	"debit_day" smallint,
	"archived_at" timestamp with time zone,
	CONSTRAINT "cards_owner_id_uq" UNIQUE("owner_id","id"),
	CONSTRAINT "cards_owner_id_account_uq" UNIQUE("owner_id","id","account_id"),
	CONSTRAINT "cards_last4_ck" CHECK ("fin"."cards"."last4" IS NULL OR "fin"."cards"."last4" ~ '^[0-9]{4}$'),
	CONSTRAINT "cards_debit_type_ck" CHECK ("fin"."cards"."debit_type" IN ('immediate','deferred')),
	CONSTRAINT "cards_debit_day_ck" CHECK (("fin"."cards"."debit_type" = 'deferred' AND "fin"."cards"."debit_day" IS NOT NULL AND "fin"."cards"."debit_day" >= 1 AND "fin"."cards"."debit_day" <= 31) OR ("fin"."cards"."debit_type" = 'immediate' AND "fin"."cards"."debit_day" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "fin"."categories" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"parent_id" uuid,
	"kind" text NOT NULL,
	"default_key" text,
	"name" text,
	"icon" text DEFAULT '•' NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"fixed_variable" text,
	"merged_into_id" uuid,
	"archived_at" timestamp with time zone,
	CONSTRAINT "categories_owner_id_uq" UNIQUE("owner_id","id"),
	CONSTRAINT "categories_kind_ck" CHECK ("fin"."categories"."kind" IN ('expense','income')),
	CONSTRAINT "categories_fixed_variable_ck" CHECK ("fin"."categories"."fixed_variable" IS NULL OR "fin"."categories"."fixed_variable" IN ('fixed','variable')),
	CONSTRAINT "categories_not_own_parent_ck" CHECK ("fin"."categories"."parent_id" IS NULL OR "fin"."categories"."parent_id" <> "fin"."categories"."id"),
	CONSTRAINT "categories_not_merged_into_self_ck" CHECK ("fin"."categories"."merged_into_id" IS NULL OR "fin"."categories"."merged_into_id" <> "fin"."categories"."id")
);
--> statement-breakpoint
CREATE TABLE "fin"."commitments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"type" text NOT NULL,
	"name" text NOT NULL,
	"counterparty" text,
	"start_date" date,
	"expected_end_date" date,
	"archived_at" timestamp with time zone,
	"closed" boolean DEFAULT false NOT NULL,
	CONSTRAINT "commitments_owner_id_uq" UNIQUE("owner_id","id"),
	CONSTRAINT "commitments_owner_id_type_uq" UNIQUE("owner_id","id","type"),
	CONSTRAINT "commitments_type_ck" CHECK ("fin"."commitments"."type" IN ('loan','debt','receivable','installment')),
	CONSTRAINT "commitments_dates_ck" CHECK ("fin"."commitments"."expected_end_date" IS NULL OR "fin"."commitments"."start_date" IS NULL OR "fin"."commitments"."expected_end_date" >= "fin"."commitments"."start_date")
);
--> statement-breakpoint
CREATE TABLE "fin"."merchant_aliases" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"merchant_id" uuid NOT NULL,
	"alias" text NOT NULL,
	"alias_key" text NOT NULL,
	"source" text DEFAULT 'user' NOT NULL,
	CONSTRAINT "merchant_aliases_owner_id_uq" UNIQUE("owner_id","id"),
	CONSTRAINT "merchant_aliases_owner_key_uq" UNIQUE("owner_id","alias_key"),
	CONSTRAINT "merchant_aliases_source_ck" CHECK ("fin"."merchant_aliases"."source" IN ('user','legacy','import'))
);
--> statement-breakpoint
CREATE TABLE "fin"."merchants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"name" text NOT NULL,
	"name_key" text NOT NULL,
	"default_category_id" uuid,
	"merged_into_id" uuid,
	"archived_at" timestamp with time zone,
	CONSTRAINT "merchants_owner_id_uq" UNIQUE("owner_id","id"),
	CONSTRAINT "merchants_not_merged_into_self_ck" CHECK ("fin"."merchants"."merged_into_id" IS NULL OR "fin"."merchants"."merged_into_id" <> "fin"."merchants"."id")
);
--> statement-breakpoint
CREATE TABLE "fin"."stores" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"merchant_id" uuid NOT NULL,
	"name" text NOT NULL,
	"name_key" text NOT NULL,
	"kind" text DEFAULT 'physical' NOT NULL,
	"merged_into_id" uuid,
	"archived_at" timestamp with time zone,
	CONSTRAINT "stores_owner_id_uq" UNIQUE("owner_id","id"),
	CONSTRAINT "stores_owner_id_merchant_uq" UNIQUE("owner_id","id","merchant_id"),
	CONSTRAINT "stores_not_merged_into_self_ck" CHECK ("fin"."stores"."merged_into_id" IS NULL OR "fin"."stores"."merged_into_id" <> "fin"."stores"."id"),
	CONSTRAINT "stores_kind_ck" CHECK ("fin"."stores"."kind" IN ('physical','online'))
);
--> statement-breakpoint
CREATE TABLE "fin"."transaction_allocations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"transaction_id" uuid NOT NULL,
	"category_id" uuid,
	"amount" bigint NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"label" text,
	CONSTRAINT "transaction_allocations_owner_id_uq" UNIQUE("owner_id","id"),
	CONSTRAINT "allocations_amount_ck" CHECK ("fin"."transaction_allocations"."amount" > 0),
	CONSTRAINT "allocations_amount_safe_ck" CHECK ("fin"."transaction_allocations"."amount" IS NOT NULL AND "fin"."transaction_allocations"."amount" >= -9007199254740991 AND "fin"."transaction_allocations"."amount" <= 9007199254740991)
);
--> statement-breakpoint
CREATE TABLE "fin"."transaction_links" (
	"owner_id" text NOT NULL,
	"from_id" uuid NOT NULL,
	"from_kind" text NOT NULL,
	"to_id" uuid NOT NULL,
	"to_kind" text NOT NULL,
	"type" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "transaction_links_pk" PRIMARY KEY("owner_id","from_id","to_id","type"),
	CONSTRAINT "links_not_self_ck" CHECK ("fin"."transaction_links"."from_id" <> "fin"."transaction_links"."to_id"),
	CONSTRAINT "links_type_kinds_ck" CHECK (("fin"."transaction_links"."type" = 'refund_of' AND "fin"."transaction_links"."from_kind" = 'refund' AND "fin"."transaction_links"."to_kind" = 'expense')
          OR ("fin"."transaction_links"."type" = 'reimbursement_of' AND "fin"."transaction_links"."from_kind" = 'reimbursement' AND "fin"."transaction_links"."to_kind" = 'expense')
          OR ("fin"."transaction_links"."type" = 'related'))
);
--> statement-breakpoint
CREATE TABLE "fin"."transaction_settlements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"transaction_id" uuid NOT NULL,
	"date" date,
	"amount" bigint NOT NULL,
	"status" text NOT NULL,
	"account_id" uuid,
	"via_card_bill_id" uuid,
	"via_card_bill_kind" text,
	CONSTRAINT "transaction_settlements_owner_id_uq" UNIQUE("owner_id","id"),
	CONSTRAINT "settlements_amount_ck" CHECK ("fin"."transaction_settlements"."amount" > 0),
	CONSTRAINT "settlements_amount_safe_ck" CHECK ("fin"."transaction_settlements"."amount" IS NOT NULL AND "fin"."transaction_settlements"."amount" >= -9007199254740991 AND "fin"."transaction_settlements"."amount" <= 9007199254740991),
	CONSTRAINT "settlements_status_ck" CHECK ("fin"."transaction_settlements"."status" IN ('confirmed','expected')),
	CONSTRAINT "settlements_card_bill_ck" CHECK (("fin"."transaction_settlements"."via_card_bill_id" IS NULL AND "fin"."transaction_settlements"."via_card_bill_kind" IS NULL)
          OR ("fin"."transaction_settlements"."via_card_bill_id" IS NOT NULL AND "fin"."transaction_settlements"."via_card_bill_kind" IS NOT NULL AND "fin"."transaction_settlements"."via_card_bill_kind" = 'card_settlement' AND "fin"."transaction_settlements"."account_id" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "fin"."transactions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"kind" text NOT NULL,
	"date" date NOT NULL,
	"amount" bigint NOT NULL,
	"funding" text DEFAULT 'personal' NOT NULL,
	"status" text DEFAULT 'confirmed' NOT NULL,
	"method" text,
	"merchant_id" uuid,
	"store_id" uuid,
	"account_id" uuid,
	"counter_account_id" uuid,
	"card_id" uuid,
	"commitment_id" uuid,
	"commitment_type" text,
	"principal" bigint,
	"interest" bigint,
	"fees" bigint,
	"direction" text,
	"schedule_complete" boolean DEFAULT false NOT NULL,
	"cancelled_installments" bigint,
	"cancels_installments" boolean DEFAULT false NOT NULL,
	"fixed_variable" text,
	"liters_milli" integer,
	"price_per_liter" integer,
	"note" text,
	"legacy_import_key" text,
	"revision" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "transactions_owner_id_uq" UNIQUE("owner_id","id"),
	CONSTRAINT "transactions_owner_id_kind_uq" UNIQUE("owner_id","id","kind"),
	CONSTRAINT "transactions_amount_ck" CHECK ("fin"."transactions"."amount" > 0),
	CONSTRAINT "transactions_amount_safe_ck" CHECK ("fin"."transactions"."amount" IS NOT NULL AND "fin"."transactions"."amount" >= -9007199254740991 AND "fin"."transactions"."amount" <= 9007199254740991),
	CONSTRAINT "transactions_principal_safe_ck" CHECK ("fin"."transactions"."principal" IS NULL OR ("fin"."transactions"."principal" >= -9007199254740991 AND "fin"."transactions"."principal" <= 9007199254740991)),
	CONSTRAINT "transactions_interest_safe_ck" CHECK ("fin"."transactions"."interest" IS NULL OR ("fin"."transactions"."interest" >= -9007199254740991 AND "fin"."transactions"."interest" <= 9007199254740991)),
	CONSTRAINT "transactions_fees_safe_ck" CHECK ("fin"."transactions"."fees" IS NULL OR ("fin"."transactions"."fees" >= -9007199254740991 AND "fin"."transactions"."fees" <= 9007199254740991)),
	CONSTRAINT "transactions_cancelled_safe_ck" CHECK ("fin"."transactions"."cancelled_installments" IS NULL OR ("fin"."transactions"."cancelled_installments" >= -9007199254740991 AND "fin"."transactions"."cancelled_installments" <= 9007199254740991)),
	CONSTRAINT "transactions_kind_ck" CHECK ("fin"."transactions"."kind" IN ('income','expense','refund','reimbursement','transfer','borrowing','repayment','lending','collection','card_settlement','adjustment')),
	CONSTRAINT "transactions_funding_ck" CHECK ("fin"."transactions"."funding" = 'personal' OR ("fin"."transactions"."funding" = 'third_party' AND "fin"."transactions"."kind" = 'expense')),
	CONSTRAINT "transactions_status_ck" CHECK ("fin"."transactions"."status" = 'confirmed' OR ("fin"."transactions"."status" = 'pending' AND "fin"."transactions"."kind" IN ('refund','reimbursement'))),
	CONSTRAINT "transactions_method_ck" CHECK ("fin"."transactions"."method" IS NULL OR "fin"."transactions"."method" IN ('cash','card','bank','cibus','other')),
	CONSTRAINT "transactions_store_needs_merchant_ck" CHECK ("fin"."transactions"."store_id" IS NULL OR "fin"."transactions"."merchant_id" IS NOT NULL),
	CONSTRAINT "transactions_transfer_ck" CHECK (("fin"."transactions"."kind" = 'transfer' AND "fin"."transactions"."account_id" IS NOT NULL AND "fin"."transactions"."counter_account_id" IS NOT NULL AND "fin"."transactions"."account_id" <> "fin"."transactions"."counter_account_id")
          OR ("fin"."transactions"."kind" <> 'transfer' AND "fin"."transactions"."counter_account_id" IS NULL)),
	CONSTRAINT "transactions_repayment_ck" CHECK (("fin"."transactions"."kind" = 'repayment' AND "fin"."transactions"."principal" IS NOT NULL AND "fin"."transactions"."interest" IS NOT NULL AND "fin"."transactions"."fees" IS NOT NULL
            AND "fin"."transactions"."principal" >= 0 AND "fin"."transactions"."interest" >= 0 AND "fin"."transactions"."fees" >= 0
            AND "fin"."transactions"."principal" + "fin"."transactions"."interest" + "fin"."transactions"."fees" = "fin"."transactions"."amount")
          OR ("fin"."transactions"."kind" <> 'repayment' AND "fin"."transactions"."principal" IS NULL AND "fin"."transactions"."interest" IS NULL AND "fin"."transactions"."fees" IS NULL)),
	CONSTRAINT "transactions_adjustment_ck" CHECK (("fin"."transactions"."kind" = 'adjustment' AND "fin"."transactions"."direction" IS NOT NULL AND "fin"."transactions"."direction" IN ('in','out') AND "fin"."transactions"."account_id" IS NOT NULL)
          OR ("fin"."transactions"."kind" <> 'adjustment' AND "fin"."transactions"."direction" IS NULL)),
	CONSTRAINT "transactions_card_settlement_ck" CHECK ("fin"."transactions"."kind" <> 'card_settlement' OR ("fin"."transactions"."account_id" IS NOT NULL AND "fin"."transactions"."card_id" IS NOT NULL)),
	CONSTRAINT "transactions_commitment_kind_ck" CHECK (("fin"."transactions"."commitment_id" IS NULL AND "fin"."transactions"."commitment_type" IS NULL AND "fin"."transactions"."kind" NOT IN ('borrowing','repayment','lending','collection'))
          OR ("fin"."transactions"."commitment_id" IS NOT NULL AND "fin"."transactions"."commitment_type" IS NOT NULL AND (
                ("fin"."transactions"."kind" IN ('borrowing','repayment') AND "fin"."transactions"."commitment_type" IN ('loan','debt'))
             OR ("fin"."transactions"."kind" IN ('lending','collection') AND "fin"."transactions"."commitment_type" = 'receivable')
             OR ("fin"."transactions"."kind" IN ('expense','refund') AND "fin"."transactions"."commitment_type" = 'installment')))),
	CONSTRAINT "transactions_cancelled_installments_ck" CHECK ("fin"."transactions"."cancelled_installments" IS NULL OR ("fin"."transactions"."cancelled_installments" >= 0 AND "fin"."transactions"."kind" = 'expense' AND "fin"."transactions"."commitment_id" IS NOT NULL)),
	CONSTRAINT "transactions_cancels_installments_ck" CHECK ("fin"."transactions"."cancels_installments" = false OR ("fin"."transactions"."kind" = 'refund' AND "fin"."transactions"."commitment_id" IS NOT NULL)),
	CONSTRAINT "transactions_fixed_variable_ck" CHECK ("fin"."transactions"."fixed_variable" IS NULL OR "fin"."transactions"."fixed_variable" IN ('fixed','variable')),
	CONSTRAINT "transactions_liters_ck" CHECK (("fin"."transactions"."liters_milli" IS NULL AND "fin"."transactions"."price_per_liter" IS NULL) OR ("fin"."transactions"."liters_milli" IS NOT NULL AND "fin"."transactions"."price_per_liter" IS NOT NULL AND "fin"."transactions"."liters_milli" > 0 AND "fin"."transactions"."price_per_liter" > 0))
);
--> statement-breakpoint
CREATE TABLE "fin"."audit_log" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "fin"."audit_log_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"owner_id" text NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"entity" text NOT NULL,
	"entity_id" text NOT NULL,
	"action" text NOT NULL,
	"before" jsonb,
	"after" jsonb,
	"origin" text NOT NULL,
	"reason" text,
	"session_id" text,
	"months" text[] DEFAULT '{}'::text[] NOT NULL,
	CONSTRAINT "audit_log_owner_id_uq" UNIQUE("owner_id","id"),
	CONSTRAINT "audit_origin_ck" CHECK ("fin"."audit_log"."origin" IN ('user','import','reconciliation','script','claude_cli','closing','restore'))
);
--> statement-breakpoint
ALTER TABLE "fin"."cards" ADD CONSTRAINT "cards_account_fk" FOREIGN KEY ("owner_id","account_id") REFERENCES "fin"."accounts"("owner_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fin"."categories" ADD CONSTRAINT "categories_parent_fk" FOREIGN KEY ("owner_id","parent_id") REFERENCES "fin"."categories"("owner_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fin"."categories" ADD CONSTRAINT "categories_merged_fk" FOREIGN KEY ("owner_id","merged_into_id") REFERENCES "fin"."categories"("owner_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fin"."merchant_aliases" ADD CONSTRAINT "merchant_aliases_merchant_fk" FOREIGN KEY ("owner_id","merchant_id") REFERENCES "fin"."merchants"("owner_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fin"."merchants" ADD CONSTRAINT "merchants_category_fk" FOREIGN KEY ("owner_id","default_category_id") REFERENCES "fin"."categories"("owner_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fin"."merchants" ADD CONSTRAINT "merchants_merged_fk" FOREIGN KEY ("owner_id","merged_into_id") REFERENCES "fin"."merchants"("owner_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fin"."stores" ADD CONSTRAINT "stores_merchant_fk" FOREIGN KEY ("owner_id","merchant_id") REFERENCES "fin"."merchants"("owner_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fin"."stores" ADD CONSTRAINT "stores_merged_fk" FOREIGN KEY ("owner_id","merged_into_id") REFERENCES "fin"."stores"("owner_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fin"."transaction_allocations" ADD CONSTRAINT "allocations_transaction_fk" FOREIGN KEY ("owner_id","transaction_id") REFERENCES "fin"."transactions"("owner_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fin"."transaction_allocations" ADD CONSTRAINT "allocations_category_fk" FOREIGN KEY ("owner_id","category_id") REFERENCES "fin"."categories"("owner_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fin"."transaction_links" ADD CONSTRAINT "links_from_fk" FOREIGN KEY ("owner_id","from_id","from_kind") REFERENCES "fin"."transactions"("owner_id","id","kind") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fin"."transaction_links" ADD CONSTRAINT "links_to_fk" FOREIGN KEY ("owner_id","to_id","to_kind") REFERENCES "fin"."transactions"("owner_id","id","kind") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fin"."transaction_settlements" ADD CONSTRAINT "settlements_transaction_fk" FOREIGN KEY ("owner_id","transaction_id") REFERENCES "fin"."transactions"("owner_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fin"."transaction_settlements" ADD CONSTRAINT "settlements_account_fk" FOREIGN KEY ("owner_id","account_id") REFERENCES "fin"."accounts"("owner_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fin"."transaction_settlements" ADD CONSTRAINT "settlements_card_bill_fk" FOREIGN KEY ("owner_id","via_card_bill_id","via_card_bill_kind") REFERENCES "fin"."transactions"("owner_id","id","kind") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fin"."transactions" ADD CONSTRAINT "transactions_merchant_fk" FOREIGN KEY ("owner_id","merchant_id") REFERENCES "fin"."merchants"("owner_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fin"."transactions" ADD CONSTRAINT "transactions_store_merchant_fk" FOREIGN KEY ("owner_id","store_id","merchant_id") REFERENCES "fin"."stores"("owner_id","id","merchant_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fin"."transactions" ADD CONSTRAINT "transactions_account_fk" FOREIGN KEY ("owner_id","account_id") REFERENCES "fin"."accounts"("owner_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fin"."transactions" ADD CONSTRAINT "transactions_counter_account_fk" FOREIGN KEY ("owner_id","counter_account_id") REFERENCES "fin"."accounts"("owner_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fin"."transactions" ADD CONSTRAINT "transactions_card_fk" FOREIGN KEY ("owner_id","card_id") REFERENCES "fin"."cards"("owner_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fin"."transactions" ADD CONSTRAINT "transactions_card_account_fk" FOREIGN KEY ("owner_id","card_id","account_id") REFERENCES "fin"."cards"("owner_id","id","account_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fin"."transactions" ADD CONSTRAINT "transactions_commitment_fk" FOREIGN KEY ("owner_id","commitment_id","commitment_type") REFERENCES "fin"."commitments"("owner_id","id","type") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "accounts_owner_idx" ON "fin"."accounts" USING btree ("owner_id");--> statement-breakpoint
CREATE INDEX "cards_owner_idx" ON "fin"."cards" USING btree ("owner_id");--> statement-breakpoint
CREATE UNIQUE INDEX "categories_owner_default_key_uq" ON "fin"."categories" USING btree ("owner_id","default_key") WHERE "fin"."categories"."default_key" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "categories_owner_idx" ON "fin"."categories" USING btree ("owner_id");--> statement-breakpoint
CREATE INDEX "commitments_owner_idx" ON "fin"."commitments" USING btree ("owner_id");--> statement-breakpoint
CREATE INDEX "merchants_owner_key_idx" ON "fin"."merchants" USING btree ("owner_id","name_key");--> statement-breakpoint
CREATE INDEX "stores_owner_merchant_idx" ON "fin"."stores" USING btree ("owner_id","merchant_id");--> statement-breakpoint
CREATE INDEX "allocations_transaction_idx" ON "fin"."transaction_allocations" USING btree ("transaction_id");--> statement-breakpoint
CREATE INDEX "allocations_owner_category_idx" ON "fin"."transaction_allocations" USING btree ("owner_id","category_id");--> statement-breakpoint
CREATE UNIQUE INDEX "links_one_original_uq" ON "fin"."transaction_links" USING btree ("owner_id","from_id") WHERE "fin"."transaction_links"."type" IN ('refund_of','reimbursement_of');--> statement-breakpoint
CREATE INDEX "links_to_idx" ON "fin"."transaction_links" USING btree ("owner_id","to_id");--> statement-breakpoint
CREATE INDEX "settlements_transaction_idx" ON "fin"."transaction_settlements" USING btree ("transaction_id");--> statement-breakpoint
CREATE INDEX "settlements_owner_date_idx" ON "fin"."transaction_settlements" USING btree ("owner_id","date");--> statement-breakpoint
CREATE INDEX "settlements_card_bill_idx" ON "fin"."transaction_settlements" USING btree ("via_card_bill_id");--> statement-breakpoint
CREATE UNIQUE INDEX "transactions_owner_legacy_key_uq" ON "fin"."transactions" USING btree ("owner_id","legacy_import_key") WHERE "fin"."transactions"."legacy_import_key" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "transactions_owner_date_idx" ON "fin"."transactions" USING btree ("owner_id","date");--> statement-breakpoint
CREATE INDEX "transactions_owner_kind_date_idx" ON "fin"."transactions" USING btree ("owner_id","kind","date");--> statement-breakpoint
CREATE INDEX "audit_owner_at_idx" ON "fin"."audit_log" USING btree ("owner_id","at");--> statement-breakpoint
CREATE INDEX "audit_owner_entity_idx" ON "fin"."audit_log" USING btree ("owner_id","entity","entity_id");