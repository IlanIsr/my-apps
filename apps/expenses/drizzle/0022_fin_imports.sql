CREATE TABLE "fin"."coverage_periods" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"source_key" text NOT NULL,
	"batch_id" uuid,
	"from" date NOT NULL,
	"to" date NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	CONSTRAINT "coverage_periods_owner_id_uq" UNIQUE("owner_id","id"),
	CONSTRAINT "coverage_periods_range_ck" CHECK ("fin"."coverage_periods"."from" <= "fin"."coverage_periods"."to")
);
--> statement-breakpoint
CREATE TABLE "fin"."import_batches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"source_kind" text NOT NULL,
	"source_key" text NOT NULL,
	"account_id" uuid NOT NULL,
	"card_id" uuid,
	"file_name" text NOT NULL,
	"file_sha256" text NOT NULL,
	"file_size" integer NOT NULL,
	"format" text NOT NULL,
	"encoding" text,
	"header_row" integer DEFAULT 0 NOT NULL,
	"mapping" jsonb NOT NULL,
	"headers" jsonb NOT NULL,
	"skipped" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"period_from" date,
	"period_to" date,
	"status" text DEFAULT 'draft' NOT NULL,
	"line_count" integer DEFAULT 0 NOT NULL,
	"applied_at" timestamp with time zone,
	"rolled_back_at" timestamp with time zone,
	"revision" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "import_batches_owner_id_uq" UNIQUE("owner_id","id"),
	CONSTRAINT "import_batches_source_ck" CHECK (("fin"."import_batches"."source_kind" = 'bank' AND "fin"."import_batches"."card_id" IS NULL AND "fin"."import_batches"."source_key" = 'acc:' || "fin"."import_batches"."account_id"::text)
          OR ("fin"."import_batches"."source_kind" = 'card' AND "fin"."import_batches"."card_id" IS NOT NULL AND "fin"."import_batches"."source_key" = 'card:' || "fin"."import_batches"."card_id"::text)),
	CONSTRAINT "import_batches_status_ck" CHECK ("fin"."import_batches"."status" IN ('draft','applied','rolled_back')),
	CONSTRAINT "import_batches_format_ck" CHECK ("fin"."import_batches"."format" IN ('csv','xlsx')),
	CONSTRAINT "import_batches_period_ck" CHECK (("fin"."import_batches"."period_from" IS NULL) = ("fin"."import_batches"."period_to" IS NULL) AND ("fin"."import_batches"."period_from" IS NULL OR "fin"."import_batches"."period_from" <= "fin"."import_batches"."period_to")),
	CONSTRAINT "import_batches_applied_ck" CHECK ("fin"."import_batches"."status" = 'draft' OR ("fin"."import_batches"."period_from" IS NOT NULL AND "fin"."import_batches"."applied_at" IS NOT NULL)),
	CONSTRAINT "import_batches_sha_ck" CHECK ("fin"."import_batches"."file_sha256" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "import_batches_size_ck" CHECK ("fin"."import_batches"."file_size" > 0 AND "fin"."import_batches"."file_size" <= 5242880),
	CONSTRAINT "import_batches_name_ck" CHECK (char_length("fin"."import_batches"."file_name") BETWEEN 1 AND 200)
);
--> statement-breakpoint
CREATE TABLE "fin"."import_effects" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"batch_id" uuid NOT NULL,
	"line_id" uuid,
	"effect" text NOT NULL,
	"transaction_id" uuid NOT NULL,
	"settlement_id" uuid,
	"before" jsonb,
	"revision_after" integer NOT NULL,
	"rolled_back" boolean DEFAULT false NOT NULL,
	CONSTRAINT "import_effects_owner_id_uq" UNIQUE("owner_id","id"),
	CONSTRAINT "import_effects_effect_ck" CHECK ("fin"."import_effects"."effect" IN ('created','matched','bill_created','bill_matched','attached','occurrence','linked_to_bill'))
);
--> statement-breakpoint
CREATE TABLE "fin"."import_rejections" (
	"owner_id" text NOT NULL,
	"source_key" text NOT NULL,
	"line_key" text NOT NULL,
	"transaction_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "import_rejections_pk" PRIMARY KEY("owner_id","source_key","line_key","transaction_id")
);
--> statement-breakpoint
CREATE TABLE "fin"."import_rules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"pattern" text NOT NULL,
	"source_kind" text,
	"kind" text,
	"merchant_id" uuid,
	"category_id" uuid,
	"enabled" boolean DEFAULT true NOT NULL,
	"origin" text DEFAULT 'user' NOT NULL,
	"hits" integer DEFAULT 0 NOT NULL,
	"last_used_at" timestamp with time zone,
	"revision" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "import_rules_owner_id_uq" UNIQUE("owner_id","id"),
	CONSTRAINT "import_rules_pattern_ck" CHECK (char_length("fin"."import_rules"."pattern") BETWEEN 3 AND 120),
	CONSTRAINT "import_rules_source_ck" CHECK ("fin"."import_rules"."source_kind" IS NULL OR "fin"."import_rules"."source_kind" IN ('bank','card')),
	CONSTRAINT "import_rules_origin_ck" CHECK ("fin"."import_rules"."origin" IN ('user','legacy')),
	CONSTRAINT "import_rules_effect_ck" CHECK ("fin"."import_rules"."kind" IS NOT NULL OR "fin"."import_rules"."merchant_id" IS NOT NULL OR "fin"."import_rules"."category_id" IS NOT NULL)
);
--> statement-breakpoint
CREATE TABLE "fin"."statement_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"batch_id" uuid NOT NULL,
	"source_key" text NOT NULL,
	"row_index" integer NOT NULL,
	"raw" jsonb NOT NULL,
	"date" date NOT NULL,
	"charge_date" date,
	"amount" bigint NOT NULL,
	"description" text NOT NULL,
	"details" text DEFAULT '' NOT NULL,
	"category_text" text DEFAULT '' NOT NULL,
	"reference" text DEFAULT '' NOT NULL,
	"installment_k" smallint,
	"installment_n" smallint,
	"fingerprint" text NOT NULL,
	"occurrence" integer NOT NULL,
	"kind" text NOT NULL,
	"state" text DEFAULT 'draft' NOT NULL,
	"outcome" text,
	"transaction_id" uuid,
	"settlement_id" uuid,
	"decided_at" timestamp with time zone,
	CONSTRAINT "statement_lines_owner_id_uq" UNIQUE("owner_id","id"),
	CONSTRAINT "statement_lines_state_ck" CHECK ("fin"."statement_lines"."state" IN ('draft','applied','rolled_back')),
	CONSTRAINT "statement_lines_outcome_ck" CHECK (("fin"."statement_lines"."state" = 'draft' AND "fin"."statement_lines"."outcome" IS NULL) OR ("fin"."statement_lines"."state" <> 'draft' AND "fin"."statement_lines"."outcome" IN ('matched','created','bill','bill_created','occurrence','already','ignored','later'))),
	CONSTRAINT "statement_lines_link_ck" CHECK ("fin"."statement_lines"."settlement_id" IS NULL OR "fin"."statement_lines"."transaction_id" IS NOT NULL),
	CONSTRAINT "statement_lines_amount_ck" CHECK ("fin"."statement_lines"."amount" <> 0)
);
--> statement-breakpoint
ALTER TABLE "fin"."accounts" ADD COLUMN "statements_required" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "fin"."accounts" ADD COLUMN "statements_from" date;--> statement-breakpoint
ALTER TABLE "fin"."cards" ADD COLUMN "statements_required" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "fin"."cards" ADD COLUMN "statements_from" date;--> statement-breakpoint
ALTER TABLE "fin"."coverage_periods" ADD CONSTRAINT "coverage_periods_batch_fk" FOREIGN KEY ("owner_id","batch_id") REFERENCES "fin"."import_batches"("owner_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fin"."import_batches" ADD CONSTRAINT "import_batches_account_fk" FOREIGN KEY ("owner_id","account_id") REFERENCES "fin"."accounts"("owner_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fin"."import_batches" ADD CONSTRAINT "import_batches_card_fk" FOREIGN KEY ("owner_id","card_id","account_id") REFERENCES "fin"."cards"("owner_id","id","account_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fin"."import_effects" ADD CONSTRAINT "import_effects_batch_fk" FOREIGN KEY ("owner_id","batch_id") REFERENCES "fin"."import_batches"("owner_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fin"."import_rules" ADD CONSTRAINT "import_rules_merchant_fk" FOREIGN KEY ("owner_id","merchant_id") REFERENCES "fin"."merchants"("owner_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fin"."import_rules" ADD CONSTRAINT "import_rules_category_fk" FOREIGN KEY ("owner_id","category_id") REFERENCES "fin"."categories"("owner_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fin"."statement_lines" ADD CONSTRAINT "statement_lines_batch_fk" FOREIGN KEY ("owner_id","batch_id") REFERENCES "fin"."import_batches"("owner_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fin"."statement_lines" ADD CONSTRAINT "statement_lines_transaction_fk" FOREIGN KEY ("owner_id","transaction_id") REFERENCES "fin"."transactions"("owner_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fin"."statement_lines" ADD CONSTRAINT "statement_lines_settlement_fk" FOREIGN KEY ("owner_id","settlement_id") REFERENCES "fin"."transaction_settlements"("owner_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "coverage_periods_owner_source_idx" ON "fin"."coverage_periods" USING btree ("owner_id","source_key");--> statement-breakpoint
CREATE INDEX "import_batches_owner_source_idx" ON "fin"."import_batches" USING btree ("owner_id","source_key");--> statement-breakpoint
CREATE INDEX "import_effects_batch_idx" ON "fin"."import_effects" USING btree ("owner_id","batch_id");--> statement-breakpoint
CREATE INDEX "import_effects_transaction_idx" ON "fin"."import_effects" USING btree ("owner_id","transaction_id");--> statement-breakpoint
CREATE UNIQUE INDEX "import_rules_pattern_uq" ON "fin"."import_rules" USING btree ("owner_id","pattern",coalesce("source_kind", '*'));--> statement-breakpoint
CREATE UNIQUE INDEX "statement_lines_identity_uq" ON "fin"."statement_lines" USING btree ("owner_id","source_key","fingerprint","occurrence") WHERE "fin"."statement_lines"."state" = 'applied' AND "fin"."statement_lines"."outcome" <> 'already';--> statement-breakpoint
CREATE UNIQUE INDEX "statement_lines_settlement_uq" ON "fin"."statement_lines" USING btree ("owner_id","settlement_id") WHERE "fin"."statement_lines"."state" = 'applied' AND "fin"."statement_lines"."settlement_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "statement_lines_batch_idx" ON "fin"."statement_lines" USING btree ("owner_id","batch_id");--> statement-breakpoint
CREATE INDEX "statement_lines_transaction_idx" ON "fin"."statement_lines" USING btree ("owner_id","transaction_id");--> statement-breakpoint
-- coverage: bank accounts and cards are required by default for existing owners (adjustable in Settings › Comptes)
UPDATE fin.accounts SET statements_required = true WHERE type IN ('bank','joint');--> statement-breakpoint
UPDATE fin.cards SET statements_required = true;--> statement-breakpoint
CREATE TRIGGER touch_updated_at BEFORE UPDATE ON fin.import_batches FOR EACH ROW EXECUTE FUNCTION fin.touch_updated_at();--> statement-breakpoint
CREATE TRIGGER touch_updated_at BEFORE UPDATE ON fin.statement_lines FOR EACH ROW EXECUTE FUNCTION fin.touch_updated_at();--> statement-breakpoint
CREATE TRIGGER touch_updated_at BEFORE UPDATE ON fin.import_effects FOR EACH ROW EXECUTE FUNCTION fin.touch_updated_at();--> statement-breakpoint
CREATE TRIGGER touch_updated_at BEFORE UPDATE ON fin.coverage_periods FOR EACH ROW EXECUTE FUNCTION fin.touch_updated_at();--> statement-breakpoint
CREATE TRIGGER touch_updated_at BEFORE UPDATE ON fin.import_rules FOR EACH ROW EXECUTE FUNCTION fin.touch_updated_at();--> statement-breakpoint
CREATE TRIGGER bump_revision BEFORE UPDATE ON fin.import_batches FOR EACH ROW EXECUTE FUNCTION fin.bump_revision();--> statement-breakpoint
CREATE TRIGGER bump_revision BEFORE UPDATE ON fin.import_rules FOR EACH ROW EXECUTE FUNCTION fin.bump_revision();--> statement-breakpoint
-- a reconciled line's transaction and settlement belong to its own source: a card line to that card's purchases,
-- a bank line to a settlement on that account (checked when the line is applied)
CREATE OR REPLACE FUNCTION fin.check_statement_line() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE b record; t record; s record;
BEGIN
  IF NEW.state <> 'applied' OR NEW.transaction_id IS NULL THEN RETURN NULL; END IF;
  SELECT source_kind, account_id, card_id INTO b FROM fin.import_batches WHERE owner_id = NEW.owner_id AND id = NEW.batch_id;
  SELECT kind, funding, card_id, account_id INTO t FROM fin.transactions WHERE owner_id = NEW.owner_id AND id = NEW.transaction_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  -- external receipts have no transaction; a purchase paid by someone else never reconciles with the user's statements
  IF t.funding <> 'personal' THEN RAISE EXCEPTION 'fin:statement-third-party' USING ERRCODE = 'check_violation'; END IF;
  IF b.source_kind = 'card' AND t.kind <> 'card_settlement' AND t.card_id IS DISTINCT FROM b.card_id THEN
    RAISE EXCEPTION 'fin:statement-source' USING ERRCODE = 'check_violation';
  END IF;
  IF b.source_kind = 'bank' AND NEW.settlement_id IS NOT NULL THEN
    SELECT account_id, via_card_bill_id INTO s FROM fin.transaction_settlements WHERE owner_id = NEW.owner_id AND id = NEW.settlement_id AND transaction_id = NEW.transaction_id;
    IF NOT FOUND OR s.account_id IS DISTINCT FROM b.account_id THEN RAISE EXCEPTION 'fin:statement-source' USING ERRCODE = 'check_violation'; END IF;
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER check_statement_line AFTER INSERT OR UPDATE ON fin.statement_lines
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION fin.check_statement_line();
