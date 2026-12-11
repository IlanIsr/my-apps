CREATE TABLE "fin"."month_reviews" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"month" text NOT NULL,
	"revision" integer NOT NULL,
	"reviewed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"facts" jsonb NOT NULL,
	"fingerprint" text NOT NULL,
	"note" text,
	CONSTRAINT "month_reviews_owner_id_uq" UNIQUE("owner_id","id"),
	CONSTRAINT "month_reviews_revision_uq" UNIQUE("owner_id","month","revision"),
	CONSTRAINT "month_reviews_month_ck" CHECK ("fin"."month_reviews"."month" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
	CONSTRAINT "month_reviews_revision_ck" CHECK ("fin"."month_reviews"."revision" > 0),
	CONSTRAINT "month_reviews_note_ck" CHECK ("fin"."month_reviews"."note" IS NULL OR char_length("fin"."month_reviews"."note") BETWEEN 1 AND 500)
);
--> statement-breakpoint
ALTER TABLE "fin"."transactions" DROP CONSTRAINT "transactions_repayment_ck";--> statement-breakpoint
ALTER TABLE "fin"."statement_lines" DROP CONSTRAINT "statement_lines_commitment_ck";--> statement-breakpoint
ALTER TABLE "fin"."statement_lines" DROP CONSTRAINT "statement_lines_commitment_fk";
--> statement-breakpoint
DROP INDEX "fin"."statement_lines_commitment_idx";--> statement-breakpoint
ALTER TABLE "fin"."receipts" ADD COLUMN "other_payment" text;--> statement-breakpoint
ALTER TABLE "fin"."receipts" ADD COLUMN "other_amount" bigint;--> statement-breakpoint
ALTER TABLE "fin"."statement_lines" DROP COLUMN "commitment_id";--> statement-breakpoint
ALTER TABLE "fin"."transactions" ADD CONSTRAINT "transactions_repayment_ck" CHECK (("fin"."transactions"."kind" = 'repayment' AND "fin"."transactions"."principal" IS NOT NULL AND "fin"."transactions"."interest" IS NOT NULL AND "fin"."transactions"."fees" IS NOT NULL
            AND "fin"."transactions"."principal" >= 0 AND "fin"."transactions"."interest" >= 0 AND "fin"."transactions"."fees" >= 0
            AND "fin"."transactions"."principal" + "fin"."transactions"."interest" + "fin"."transactions"."fees" = "fin"."transactions"."amount")
          OR ("fin"."transactions"."kind" = 'repayment' AND "fin"."transactions"."commitment_type" = 'loan' AND "fin"."transactions"."principal" IS NULL AND "fin"."transactions"."interest" IS NULL AND "fin"."transactions"."fees" IS NULL)
          OR ("fin"."transactions"."kind" <> 'repayment' AND "fin"."transactions"."principal" IS NULL AND "fin"."transactions"."interest" IS NULL AND "fin"."transactions"."fees" IS NULL));--> statement-breakpoint
ALTER TABLE "fin"."receipts" ADD CONSTRAINT "receipts_other_payment_ck" CHECK (("fin"."receipts"."other_payment" IS NULL AND "fin"."receipts"."other_amount" IS NULL) OR ("fin"."receipts"."kind" = 'personal' AND "fin"."receipts"."other_payment" IN ('cash','cibus') AND "fin"."receipts"."other_amount" > 0 AND "fin"."receipts"."other_amount" <= 100000000));--> statement-breakpoint
-- D-047: cash withdrawn with a card is a transfer whose out leg is paid through the card's debit — a settlement
-- without account, linked to a card bill, on a transfer that carries its card. Every other rule of the legs is kept:
-- a leg belongs to one of the two accounts, never exceeds the amount, and a complete schedule has both.
CREATE OR REPLACE FUNCTION fin.assert_settlements(p_owner text, p_id uuid) RETURNS void LANGUAGE plpgsql AS $$
DECLARE t record; total numeric; n int; leg record; bad int;
BEGIN
  SELECT * INTO t FROM fin.transactions WHERE owner_id = p_owner AND id = p_id FOR NO KEY UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT count(*), coalesce(sum(amount), 0) INTO n, total FROM fin.transaction_settlements
    WHERE owner_id = p_owner AND transaction_id = p_id;
  IF t.kind = 'transfer' THEN
    IF EXISTS (SELECT 1 FROM fin.transaction_settlements WHERE owner_id = p_owner AND transaction_id = p_id
               AND ((account_id IS NULL AND (via_card_bill_id IS NULL OR t.card_id IS NULL))
                    OR (account_id IS NOT NULL AND account_id NOT IN (t.account_id, t.counter_account_id)))) THEN
      RAISE EXCEPTION 'fin:settlement-transfer-leg' USING ERRCODE = 'check_violation';
    END IF;
    FOR leg IN SELECT coalesce(account_id, t.account_id) AS account_id, sum(amount) AS s FROM fin.transaction_settlements
               WHERE owner_id = p_owner AND transaction_id = p_id GROUP BY coalesce(account_id, t.account_id) LOOP
      IF leg.s > t.amount OR (t.schedule_complete AND leg.s <> t.amount) THEN
        RAISE EXCEPTION 'fin:settlements-total' USING ERRCODE = 'check_violation';
      END IF;
    END LOOP;
    IF t.schedule_complete AND (SELECT count(DISTINCT coalesce(account_id, t.account_id)) FROM fin.transaction_settlements
                                WHERE owner_id = p_owner AND transaction_id = p_id) <> 2 THEN
      RAISE EXCEPTION 'fin:settlements-total' USING ERRCODE = 'check_violation';
    END IF;
  ELSE
    IF total + coalesce(t.cancelled_installments, 0) > t.amount
       OR (t.schedule_complete AND total + coalesce(t.cancelled_installments, 0) <> t.amount) THEN
      RAISE EXCEPTION 'fin:settlements-total' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF n > 0 AND (t.funding = 'third_party' OR t.cancels_installments OR t.status = 'pending' OR t.kind = 'adjustment') THEN
    RAISE EXCEPTION 'fin:settlements-not-allowed' USING ERRCODE = 'check_violation';
  END IF;
  IF t.kind = 'card_settlement' AND n > 1 THEN
    RAISE EXCEPTION 'fin:card-bill-debited-once' USING ERRCODE = 'check_violation';
  END IF;
  -- settlements of this transaction paid through a bill, and settlements paid through this bill
  SELECT count(*) INTO bad FROM fin.transaction_settlements s
    LEFT JOIN fin.transaction_settlements b
      ON b.owner_id = s.owner_id AND b.transaction_id = s.via_card_bill_id
    WHERE s.owner_id = p_owner AND (s.transaction_id = p_id OR s.via_card_bill_id = p_id)
      AND s.via_card_bill_id IS NOT NULL AND s.status = 'confirmed'
      AND (s.date IS NULL OR b.id IS NULL OR b.status <> 'confirmed' OR b.date IS DISTINCT FROM s.date);
  IF bad > 0 THEN
    RAISE EXCEPTION 'fin:card-bill-date' USING ERRCODE = 'check_violation';
  END IF;
END $$;
--> statement-breakpoint
-- D-048: a month's review is a record of what was acknowledged as it stood — never edited, never deleted.
CREATE OR REPLACE FUNCTION fin.month_review_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'fin:month-review-immutable' USING ERRCODE = 'check_violation';
END $$;
--> statement-breakpoint
CREATE TRIGGER month_review_immutable BEFORE UPDATE OR DELETE ON fin.month_reviews FOR EACH ROW EXECUTE FUNCTION fin.month_review_immutable();
