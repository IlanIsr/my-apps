ALTER TABLE "fin"."jobs" DROP CONSTRAINT "jobs_kind_ck";--> statement-breakpoint
ALTER TABLE "fin"."jobs" ALTER COLUMN "ref_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "fin"."jobs" ADD CONSTRAINT "jobs_ref_ck" CHECK (("fin"."jobs"."kind" = 'closing_check') = ("fin"."jobs"."ref_id" IS NULL));--> statement-breakpoint
ALTER TABLE "fin"."jobs" ADD CONSTRAINT "jobs_kind_ck" CHECK ("fin"."jobs"."kind" IN ('report','email','closing_check'));--> statement-breakpoint
-- Expenses V1 — closing dependencies and invalidation scope (Phase 10 acceptance, DECISIONS D-025).
--
-- 1. A later closed month is still marked « dependent » at once (conservative:
--    carries, savings, balances, comparisons and positions build on earlier
--    months), but the change now also queues the owner's closing check
--    (`fin.jobs`, kind `closing_check`, one per owner): it recomputes each
--    dependent month with the canonical engines and restores « closed » only
--    when the validated content is identical (same content hash) — the actual
--    dependency, verified rather than guessed. Queued again by every change,
--    also while a check runs.
-- 2. Reassigning a transaction to another merchant changes the validated
--    merchant breakdown: it now invalidates the month. A store change within
--    the same merchant, a note, a counterparty or fuel details change no
--    validated figure (the snapshot has no store or note dimension) and do not.
-- 3. Envelope membership (category → envelope) is only the default envelope
--    proposed at entry — each purchase records its own envelope — so changing
--    it (or archiving an envelope) no longer invalidates closed months.

CREATE OR REPLACE FUNCTION fin.queue_closing_check(p_owner text) RETURNS void LANGUAGE sql AS $$
  INSERT INTO fin.jobs (owner_id, kind, key, ref_id) VALUES (p_owner, 'closing_check', 'closing-check', NULL)
  ON CONFLICT (owner_id, key) DO UPDATE SET status = 'queued', attempts = 0, run_after = now(), error_code = NULL
   WHERE fin.jobs.status <> 'queued' OR fin.jobs.run_after > now()
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION fin.closing_touch(p_owner text, p_month text, p_source text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF p_owner IS NULL OR p_month IS NULL OR coalesce(current_setting('fin.closing', true), '') = 'on' THEN
    RETURN;
  END IF;
  UPDATE fin.month_closings
     SET data_rev = data_rev + 1,
         status = CASE WHEN status = 'closed' THEN 'revalidate' ELSE status END,
         invalidated_at = CASE WHEN status = 'closed' THEN now() ELSE invalidated_at END,
         invalidation = CASE
           WHEN status = 'closed' THEN CASE WHEN month = p_month THEN 'direct' ELSE 'dependent' END
           WHEN status = 'revalidate' AND month = p_month THEN 'direct'
           ELSE invalidation END,
         invalidation_sources = CASE
           WHEN status IN ('closed','revalidate') AND NOT (p_source = ANY (invalidation_sources)) THEN array_append(invalidation_sources, p_source)
           ELSE invalidation_sources END
   WHERE owner_id = p_owner AND month >= p_month;
  IF EXISTS (SELECT 1 FROM fin.month_closings WHERE owner_id = p_owner AND month > p_month AND status = 'revalidate' AND invalidation = 'dependent') THEN
    PERFORM fin.queue_closing_check(p_owner);
  END IF;
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION fin.closing_on_transaction() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM fin.closing_touch(NEW.owner_id, fin.first_month(fin.month_of(NEW.date), fin.month_of(NEW.returned_on)), 'transactions');
  ELSIF TG_OP = 'DELETE' THEN
    PERFORM fin.closing_touch(OLD.owner_id, fin.first_month(fin.month_of(OLD.date), fin.month_of(OLD.returned_on)), 'transactions');
  ELSIF (OLD.kind, OLD.date, OLD.amount, OLD.funding, OLD.status, OLD.method, OLD.account_id, OLD.counter_account_id, OLD.card_id,
         OLD.payment_method_id, OLD.commitment_id, OLD.principal, OLD.interest, OLD.fees, OLD.direction, OLD.schedule_complete,
         OLD.cancelled_installments, OLD.cancels_installments, OLD.fixed_variable, OLD.recurring, OLD.cash_rounding, OLD.envelope_id,
         OLD.returned_on, OLD.receipt_kind, OLD.merchant_id)
        IS DISTINCT FROM
        (NEW.kind, NEW.date, NEW.amount, NEW.funding, NEW.status, NEW.method, NEW.account_id, NEW.counter_account_id, NEW.card_id,
         NEW.payment_method_id, NEW.commitment_id, NEW.principal, NEW.interest, NEW.fees, NEW.direction, NEW.schedule_complete,
         NEW.cancelled_installments, NEW.cancels_installments, NEW.fixed_variable, NEW.recurring, NEW.cash_rounding, NEW.envelope_id,
         NEW.returned_on, NEW.receipt_kind, NEW.merchant_id) THEN
    PERFORM fin.closing_touch(NEW.owner_id,
      fin.first_month(fin.month_of(OLD.date), fin.month_of(NEW.date), fin.month_of(OLD.returned_on), fin.month_of(NEW.returned_on)), 'transactions');
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS closing_on_envelope_category ON fin.envelope_categories;
--> statement-breakpoint
DROP FUNCTION IF EXISTS fin.closing_on_envelope_category();
