CREATE TABLE "fin"."closing_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" text NOT NULL,
	"month" text NOT NULL,
	"revision" integer NOT NULL,
	"quality" text NOT NULL,
	"confirmed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"origin" text NOT NULL,
	"snapshot" jsonb NOT NULL,
	"snapshot_sha256" text NOT NULL,
	"reason" text,
	CONSTRAINT "closing_versions_owner_id_uq" UNIQUE("owner_id","id"),
	CONSTRAINT "closing_versions_revision_uq" UNIQUE("owner_id","month","revision"),
	CONSTRAINT "closing_versions_revision_ck" CHECK ("fin"."closing_versions"."revision" >= 1),
	CONSTRAINT "closing_versions_quality_ck" CHECK ("fin"."closing_versions"."quality" IN ('reconciled','limited')),
	CONSTRAINT "closing_versions_sha_ck" CHECK ("fin"."closing_versions"."snapshot_sha256" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE "fin"."email_deliveries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"report_version_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"attempt" integer DEFAULT 1 NOT NULL,
	"retry_of" uuid,
	"status" text DEFAULT 'queued' NOT NULL,
	"mode" text NOT NULL,
	"address" text,
	"provider_id" text,
	"error_code" text,
	"sending_at" timestamp with time zone,
	"sent_at" timestamp with time zone,
	CONSTRAINT "email_deliveries_owner_id_uq" UNIQUE("owner_id","id"),
	CONSTRAINT "email_deliveries_key_uq" UNIQUE("owner_id","idempotency_key"),
	CONSTRAINT "email_deliveries_kind_ck" CHECK ("fin"."email_deliveries"."kind" IN ('auto','revised','retry','manual')),
	CONSTRAINT "email_deliveries_status_ck" CHECK ("fin"."email_deliveries"."status" IN ('queued','sending','sent','failed','blocked','unknown')),
	CONSTRAINT "email_deliveries_mode_ck" CHECK ("fin"."email_deliveries"."mode" IN ('link','attachment')),
	CONSTRAINT "email_deliveries_retry_ck" CHECK (("fin"."email_deliveries"."kind" = 'retry') = ("fin"."email_deliveries"."retry_of" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "fin"."email_recipients" (
	"owner_id" text PRIMARY KEY NOT NULL,
	"address" text NOT NULL,
	"token_hash" text,
	"token_expires_at" timestamp with time zone,
	"verified_at" timestamp with time zone,
	"sent_in_window" integer DEFAULT 0 NOT NULL,
	"window_start" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "email_recipients_address_ck" CHECK ("fin"."email_recipients"."address" ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' AND length("fin"."email_recipients"."address") <= 254 AND "fin"."email_recipients"."address" = lower("fin"."email_recipients"."address")),
	CONSTRAINT "email_recipients_token_ck" CHECK (("fin"."email_recipients"."token_hash" IS NULL) = ("fin"."email_recipients"."token_expires_at" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "fin"."jobs" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "fin"."jobs_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"owner_id" text NOT NULL,
	"kind" text NOT NULL,
	"key" text NOT NULL,
	"ref_id" uuid NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"max_attempts" integer DEFAULT 5 NOT NULL,
	"run_after" timestamp with time zone DEFAULT now() NOT NULL,
	"locked_until" timestamp with time zone,
	"error_code" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "jobs_key_uq" UNIQUE("owner_id","key"),
	CONSTRAINT "jobs_kind_ck" CHECK ("fin"."jobs"."kind" IN ('report','email')),
	CONSTRAINT "jobs_status_ck" CHECK ("fin"."jobs"."status" IN ('queued','running','done','failed','dead'))
);
--> statement-breakpoint
CREATE TABLE "fin"."month_closings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"month" text NOT NULL,
	"status" text DEFAULT 'in_progress' NOT NULL,
	"revision" integer DEFAULT 0 NOT NULL,
	"data_rev" bigint DEFAULT 0 NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"closed_at" timestamp with time zone,
	"confirmed_at" timestamp with time zone,
	"invalidated_at" timestamp with time zone,
	"invalidation" text,
	"invalidation_sources" text[] DEFAULT '{}'::text[] NOT NULL,
	"notes" text,
	"acks" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"reviewed" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"resolutions" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"reason" text,
	CONSTRAINT "month_closings_owner_id_uq" UNIQUE("owner_id","id"),
	CONSTRAINT "month_closings_owner_month_uq" UNIQUE("owner_id","month"),
	CONSTRAINT "month_closings_month_ck" CHECK ("fin"."month_closings"."month" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
	CONSTRAINT "month_closings_status_ck" CHECK ("fin"."month_closings"."status" IN ('in_progress','closed','revalidate')),
	CONSTRAINT "month_closings_revision_ck" CHECK ("fin"."month_closings"."revision" >= 0),
	CONSTRAINT "month_closings_closed_ck" CHECK ("fin"."month_closings"."status" = 'in_progress' OR "fin"."month_closings"."revision" >= 1),
	CONSTRAINT "month_closings_notes_ck" CHECK ("fin"."month_closings"."notes" IS NULL OR length("fin"."month_closings"."notes") <= 4000),
	CONSTRAINT "month_closings_reason_ck" CHECK ("fin"."month_closings"."reason" IS NULL OR length("fin"."month_closings"."reason") <= 300),
	CONSTRAINT "month_closings_invalidation_ck" CHECK ("fin"."month_closings"."invalidation" IS NULL OR "fin"."month_closings"."invalidation" IN ('direct','dependent'))
);
--> statement-breakpoint
CREATE TABLE "fin"."report_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"closing_version_id" uuid NOT NULL,
	"month" text NOT NULL,
	"revision" integer NOT NULL,
	"locale" text NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"error_code" text,
	"html_sha256" text,
	"pdf" "bytea",
	"pdf_sha256" text,
	"pdf_bytes" integer,
	"pages" smallint,
	"generated_at" timestamp with time zone,
	CONSTRAINT "report_versions_owner_id_uq" UNIQUE("owner_id","id"),
	CONSTRAINT "report_versions_locale_uq" UNIQUE("owner_id","closing_version_id","locale"),
	CONSTRAINT "report_versions_locale_ck" CHECK ("fin"."report_versions"."locale" IN ('fr','en','he')),
	CONSTRAINT "report_versions_status_ck" CHECK ("fin"."report_versions"."status" IN ('queued','ready','failed')),
	CONSTRAINT "report_versions_ready_ck" CHECK ("fin"."report_versions"."status" <> 'ready' OR ("fin"."report_versions"."pdf" IS NOT NULL AND "fin"."report_versions"."pdf_sha256" IS NOT NULL AND "fin"."report_versions"."generated_at" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "fin"."review_acks" (
	"owner_id" text NOT NULL,
	"item_key" text NOT NULL,
	"fingerprint" text NOT NULL,
	"note" text,
	"acked_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "review_acks_pk" PRIMARY KEY("owner_id","item_key"),
	CONSTRAINT "review_acks_note_ck" CHECK ("fin"."review_acks"."note" IS NULL OR length("fin"."review_acks"."note") <= 300)
);
--> statement-breakpoint
ALTER TABLE "fin"."closing_versions" ADD CONSTRAINT "closing_versions_closing_fk" FOREIGN KEY ("owner_id","month") REFERENCES "fin"."month_closings"("owner_id","month") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fin"."email_deliveries" ADD CONSTRAINT "email_deliveries_report_fk" FOREIGN KEY ("owner_id","report_version_id") REFERENCES "fin"."report_versions"("owner_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fin"."email_deliveries" ADD CONSTRAINT "email_deliveries_retry_fk" FOREIGN KEY ("owner_id","retry_of") REFERENCES "fin"."email_deliveries"("owner_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fin"."report_versions" ADD CONSTRAINT "report_versions_closing_fk" FOREIGN KEY ("owner_id","closing_version_id") REFERENCES "fin"."closing_versions"("owner_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "email_deliveries_report_idx" ON "fin"."email_deliveries" USING btree ("owner_id","report_version_id");--> statement-breakpoint
CREATE INDEX "jobs_due_idx" ON "fin"."jobs" USING btree ("status","run_after");--> statement-breakpoint
CREATE INDEX "report_versions_month_idx" ON "fin"."report_versions" USING btree ("owner_id","month");