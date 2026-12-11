ALTER TABLE "fin"."statement_requirements" ADD COLUMN "start_confirmed" boolean DEFAULT true NOT NULL;--> statement-breakpoint
-- a requirement starting on the day its account / card was added only records that day, not an opening date (D-021)
UPDATE "fin"."statement_requirements" r SET "start_confirmed" = false
FROM "fin"."accounts" a
WHERE r."source_key" = 'acc:' || a."id" AND r."owner_id" = a."owner_id" AND r."from" = (a."created_at" AT TIME ZONE 'Asia/Jerusalem')::date;--> statement-breakpoint
UPDATE "fin"."statement_requirements" r SET "start_confirmed" = false
FROM "fin"."cards" c
WHERE r."source_key" = 'card:' || c."id" AND r."owner_id" = c."owner_id" AND r."from" = (c."created_at" AT TIME ZONE 'Asia/Jerusalem')::date;
