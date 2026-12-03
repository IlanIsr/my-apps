CREATE TABLE "fin"."statement_requirements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"source_key" text NOT NULL,
	"from" date NOT NULL,
	"to" date,
	CONSTRAINT "statement_requirements_owner_id_uq" UNIQUE("owner_id","id"),
	CONSTRAINT "statement_requirements_source_ck" CHECK ("fin"."statement_requirements"."source_key" ~ '^(acc|card):[0-9a-f-]{36}$'),
	CONSTRAINT "statement_requirements_range_ck" CHECK ("fin"."statement_requirements"."to" IS NULL OR "fin"."statement_requirements"."from" <= "fin"."statement_requirements"."to")
);
--> statement-breakpoint
ALTER TABLE "fin"."statement_lines" DROP CONSTRAINT "statement_lines_state_ck";--> statement-breakpoint
ALTER TABLE "fin"."statement_lines" ADD COLUMN "file_rank" integer;--> statement-breakpoint
CREATE UNIQUE INDEX "statement_requirements_open_uq" ON "fin"."statement_requirements" USING btree ("owner_id","source_key") WHERE "fin"."statement_requirements"."to" IS NULL;--> statement-breakpoint
CREATE INDEX "statement_requirements_owner_source_idx" ON "fin"."statement_requirements" USING btree ("owner_id","source_key");--> statement-breakpoint
-- existing requirements are kept: from their explicit start, else from the day the record was added (never an invented opening date)
INSERT INTO "fin"."statement_requirements" ("owner_id", "source_key", "from")
SELECT "owner_id", 'acc:' || "id", coalesce("statements_from", ("created_at" AT TIME ZONE 'Asia/Jerusalem')::date) FROM "fin"."accounts" WHERE "statements_required";--> statement-breakpoint
INSERT INTO "fin"."statement_requirements" ("owner_id", "source_key", "from")
SELECT "owner_id", 'card:' || "id", coalesce("statements_from", ("created_at" AT TIME ZONE 'Asia/Jerusalem')::date) FROM "fin"."cards" WHERE "statements_required";--> statement-breakpoint
ALTER TABLE "fin"."accounts" DROP COLUMN "statements_required";--> statement-breakpoint
ALTER TABLE "fin"."accounts" DROP COLUMN "statements_from";--> statement-breakpoint
ALTER TABLE "fin"."cards" DROP COLUMN "statements_required";--> statement-breakpoint
ALTER TABLE "fin"."cards" DROP COLUMN "statements_from";--> statement-breakpoint
ALTER TABLE "fin"."statement_lines" ADD CONSTRAINT "statement_lines_state_ck" CHECK ("fin"."statement_lines"."state" IN ('draft','applied','rolled_back','superseded'));--> statement-breakpoint
CREATE TRIGGER touch_updated_at BEFORE UPDATE ON fin.statement_requirements FOR EACH ROW EXECUTE FUNCTION fin.touch_updated_at();
