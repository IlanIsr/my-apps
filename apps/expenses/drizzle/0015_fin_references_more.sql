ALTER TABLE "fin"."accounts" DROP CONSTRAINT "accounts_type_ck";--> statement-breakpoint
ALTER TABLE "fin"."stores" ADD COLUMN "address" text;--> statement-breakpoint
ALTER TABLE "fin"."accounts" ADD CONSTRAINT "accounts_type_ck" CHECK ("fin"."accounts"."type" IN ('bank','joint','cash','savings','cibus','other'));