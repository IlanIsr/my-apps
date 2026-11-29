CREATE TABLE IF NOT EXISTS "admins" (
	"email" text PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "pages" ADD COLUMN "transcription_reviewed" boolean DEFAULT false NOT NULL;--> statement-breakpoint
-- Pages translated before the steps existed already passed step 1.
UPDATE "pages" SET "transcription_reviewed" = true WHERE "translation" IS NOT NULL;
--> statement-breakpoint
INSERT INTO "admins" ("email") VALUES ('ilanbellaichepro@gmail.com'), ('alexabbaz0@gmail.com') ON CONFLICT DO NOTHING;
