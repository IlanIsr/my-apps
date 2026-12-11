-- Expenses V1 — monthly closing integrity (Phase 10, DECISIONS D-024).
--
-- 1. Closing invalidation. Whoever writes (UI, imports, rollback, receipts,
--    settings, CLI, SQL), a change to a financial row of month M bumps
--    `data_rev` of every closing row of M and later (in progress, closed or to
--    revalidate) and turns every *closed* one into `revalidate` — `direct`
--    for M itself, `dependent` for the later months (carried envelopes,
--    balances and savings build on earlier months). It happens in the
--    writer's own transaction: atomic with the change. The closing service
--    itself sets `fin.closing = on` for its own writes (envelope closings).
--    Because the UPDATE takes the closing row's lock, a confirmation that
--    holds it (FOR UPDATE) and a concurrent change are serialised: the change
--    either commits before (the confirmation sees a new data_rev: stale) or
--    after (the new closed month is marked to revalidate).
-- 2. Immutability: a closing version is never updated or deleted; a ready
--    report keeps its PDF forever.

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
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION fin.month_of(d date) RETURNS text LANGUAGE sql IMMUTABLE AS $$ SELECT to_char(d, 'YYYY-MM') $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION fin.tx_month(p_owner text, p_id uuid) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT fin.month_of(date) FROM fin.transactions WHERE owner_id = p_owner AND id = p_id
$$;
--> statement-breakpoint
-- the earliest of the (non-null) months
CREATE OR REPLACE FUNCTION fin.first_month(VARIADIC ms text[]) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT min(m) FROM unnest(ms) AS m WHERE m IS NOT NULL
$$;
--> statement-breakpoint

-- ── transactions: the fields that move money or its classification ─────────
-- (a merchant / store / note / label change is not a financial change: the
-- frozen report keeps its version; D-024)
CREATE OR REPLACE FUNCTION fin.closing_on_transaction() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM fin.closing_touch(NEW.owner_id, fin.first_month(fin.month_of(NEW.date), fin.month_of(NEW.returned_on)), 'transactions');
  ELSIF TG_OP = 'DELETE' THEN
    PERFORM fin.closing_touch(OLD.owner_id, fin.first_month(fin.month_of(OLD.date), fin.month_of(OLD.returned_on)), 'transactions');
  ELSIF (OLD.kind, OLD.date, OLD.amount, OLD.funding, OLD.status, OLD.method, OLD.account_id, OLD.counter_account_id, OLD.card_id,
         OLD.payment_method_id, OLD.commitment_id, OLD.principal, OLD.interest, OLD.fees, OLD.direction, OLD.schedule_complete,
         OLD.cancelled_installments, OLD.cancels_installments, OLD.fixed_variable, OLD.recurring, OLD.cash_rounding, OLD.envelope_id,
         OLD.returned_on, OLD.receipt_kind)
        IS DISTINCT FROM
        (NEW.kind, NEW.date, NEW.amount, NEW.funding, NEW.status, NEW.method, NEW.account_id, NEW.counter_account_id, NEW.card_id,
         NEW.payment_method_id, NEW.commitment_id, NEW.principal, NEW.interest, NEW.fees, NEW.direction, NEW.schedule_complete,
         NEW.cancelled_installments, NEW.cancels_installments, NEW.fixed_variable, NEW.recurring, NEW.cash_rounding, NEW.envelope_id,
         NEW.returned_on, NEW.receipt_kind) THEN
    PERFORM fin.closing_touch(NEW.owner_id,
      fin.first_month(fin.month_of(OLD.date), fin.month_of(NEW.date), fin.month_of(OLD.returned_on), fin.month_of(NEW.returned_on)), 'transactions');
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE TRIGGER closing_on_transaction AFTER INSERT OR UPDATE OR DELETE ON fin.transactions FOR EACH ROW EXECUTE FUNCTION fin.closing_on_transaction();
--> statement-breakpoint

-- ── allocations (categories): the transaction's month ──────────────────────
CREATE OR REPLACE FUNCTION fin.closing_on_allocation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP IN ('INSERT','UPDATE') THEN
    IF TG_OP = 'INSERT' OR (OLD.transaction_id, OLD.category_id, OLD.amount) IS DISTINCT FROM (NEW.transaction_id, NEW.category_id, NEW.amount) THEN
      PERFORM fin.closing_touch(NEW.owner_id, fin.tx_month(NEW.owner_id, NEW.transaction_id), 'transaction_allocations');
      IF TG_OP = 'UPDATE' THEN
        PERFORM fin.closing_touch(OLD.owner_id, fin.tx_month(OLD.owner_id, OLD.transaction_id), 'transaction_allocations');
      END IF;
    END IF;
  ELSE
    -- (a cascade from a deleted transaction finds no month: the transaction's own trigger did it)
    PERFORM fin.closing_touch(OLD.owner_id, fin.tx_month(OLD.owner_id, OLD.transaction_id), 'transaction_allocations');
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE TRIGGER closing_on_allocation AFTER INSERT OR UPDATE OR DELETE ON fin.transaction_allocations FOR EACH ROW EXECUTE FUNCTION fin.closing_on_allocation();
--> statement-breakpoint

-- ── settlements: the cash month (an unknown date: the purchase's month) ────
CREATE OR REPLACE FUNCTION fin.closing_on_settlement() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM fin.closing_touch(NEW.owner_id, coalesce(fin.month_of(NEW.date), fin.tx_month(NEW.owner_id, NEW.transaction_id)), 'transaction_settlements');
  ELSIF TG_OP = 'DELETE' THEN
    PERFORM fin.closing_touch(OLD.owner_id, coalesce(fin.month_of(OLD.date), fin.tx_month(OLD.owner_id, OLD.transaction_id)), 'transaction_settlements');
  ELSIF (OLD.date, OLD.amount, OLD.status, OLD.account_id, OLD.via_card_bill_id) IS DISTINCT FROM (NEW.date, NEW.amount, NEW.status, NEW.account_id, NEW.via_card_bill_id) THEN
    PERFORM fin.closing_touch(NEW.owner_id,
      fin.first_month(coalesce(fin.month_of(OLD.date), fin.tx_month(OLD.owner_id, OLD.transaction_id)), coalesce(fin.month_of(NEW.date), fin.tx_month(NEW.owner_id, NEW.transaction_id))),
      'transaction_settlements');
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE TRIGGER closing_on_settlement AFTER INSERT OR UPDATE OR DELETE ON fin.transaction_settlements FOR EACH ROW EXECUTE FUNCTION fin.closing_on_settlement();
--> statement-breakpoint

-- ── links: a refund / reimbursement counts in its own month only (approved refund rule) ──
CREATE OR REPLACE FUNCTION fin.closing_on_link() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  j jsonb := CASE WHEN TG_OP = 'DELETE' THEN to_jsonb(OLD) ELSE to_jsonb(NEW) END;
  o text := j ->> 'owner_id';
BEGIN
  IF j ->> 'type' IN ('refund_of','reimbursement_of') THEN
    PERFORM fin.closing_touch(o, fin.tx_month(o, (j ->> 'from_id')::uuid), 'transaction_links');
  ELSE
    PERFORM fin.closing_touch(o, fin.first_month(fin.tx_month(o, (j ->> 'from_id')::uuid), fin.tx_month(o, (j ->> 'to_id')::uuid)), 'transaction_links');
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE TRIGGER closing_on_link AFTER INSERT OR DELETE ON fin.transaction_links FOR EACH ROW EXECUTE FUNCTION fin.closing_on_link();
--> statement-breakpoint

-- ── dated rows: their own date or month (old and new) ──────────────────────
-- TG_ARGV[0] = the column holding the date (d) or the month (m) — 'd:date', 'm:month', 'd:effective_date', 'm:effective_month'.
CREATE OR REPLACE FUNCTION fin.closing_on_dated() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  kind text := split_part(TG_ARGV[0], ':', 1);
  col text := split_part(TG_ARGV[0], ':', 2);
  o text;
  n text;
  oj jsonb;
  nj jsonb;
BEGIN
  IF TG_OP <> 'INSERT' THEN oj := to_jsonb(OLD); o := oj ->> col; END IF;
  IF TG_OP <> 'DELETE' THEN nj := to_jsonb(NEW); n := nj ->> col; END IF;
  IF kind = 'd' THEN o := left(o, 7); n := left(n, 7); END IF;
  IF TG_OP = 'UPDATE' AND (oj - 'updated_at') = (nj - 'updated_at') THEN
    RETURN NULL;
  END IF;
  PERFORM fin.closing_touch(coalesce(nj ->> 'owner_id', oj ->> 'owner_id'), fin.first_month(o, n), TG_TABLE_NAME);
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE TRIGGER closing_on_dated AFTER INSERT OR UPDATE OR DELETE ON fin.balance_snapshots FOR EACH ROW EXECUTE FUNCTION fin.closing_on_dated('d:date');
--> statement-breakpoint
CREATE TRIGGER closing_on_dated AFTER INSERT OR UPDATE OR DELETE ON fin.commitment_balances FOR EACH ROW EXECUTE FUNCTION fin.closing_on_dated('d:date');
--> statement-breakpoint
CREATE TRIGGER closing_on_dated AFTER INSERT OR UPDATE OR DELETE ON fin.commitment_rate_terms FOR EACH ROW EXECUTE FUNCTION fin.closing_on_dated('d:effective_date');
--> statement-breakpoint
CREATE TRIGGER closing_on_dated AFTER INSERT OR UPDATE OR DELETE ON fin.reference_rates FOR EACH ROW EXECUTE FUNCTION fin.closing_on_dated('d:effective_date');
--> statement-breakpoint
CREATE TRIGGER closing_on_dated AFTER INSERT OR UPDATE OR DELETE ON fin.budget_versions FOR EACH ROW EXECUTE FUNCTION fin.closing_on_dated('m:effective_month');
--> statement-breakpoint
CREATE TRIGGER closing_on_dated AFTER INSERT OR UPDATE OR DELETE ON fin.envelope_versions FOR EACH ROW EXECUTE FUNCTION fin.closing_on_dated('m:effective_month');
--> statement-breakpoint
CREATE TRIGGER closing_on_dated AFTER INSERT OR UPDATE OR DELETE ON fin.card_config_versions FOR EACH ROW EXECUTE FUNCTION fin.closing_on_dated('m:effective_month');
--> statement-breakpoint
CREATE TRIGGER closing_on_dated AFTER INSERT OR UPDATE OR DELETE ON fin.savings_allocations FOR EACH ROW EXECUTE FUNCTION fin.closing_on_dated('m:month');
--> statement-breakpoint
-- (the closing service writes these with fin.closing = on; any other writer invalidates the month)
CREATE TRIGGER closing_on_dated AFTER INSERT OR UPDATE OR DELETE ON fin.envelope_closings FOR EACH ROW EXECUTE FUNCTION fin.closing_on_dated('m:month');
--> statement-breakpoint
CREATE TRIGGER closing_on_dated AFTER INSERT OR UPDATE OR DELETE ON fin.recurring_occurrences FOR EACH ROW EXECUTE FUNCTION fin.closing_on_dated('d:due_date');
--> statement-breakpoint
CREATE TRIGGER closing_on_dated AFTER INSERT OR UPDATE OR DELETE ON fin.coverage_periods FOR EACH ROW EXECUTE FUNCTION fin.closing_on_dated('d:from');
--> statement-breakpoint
CREATE TRIGGER closing_on_dated AFTER INSERT OR UPDATE OR DELETE ON fin.statement_requirements FOR EACH ROW EXECUTE FUNCTION fin.closing_on_dated('d:from');
--> statement-breakpoint

-- ── statement lines: only applied history (a draft preview changes nothing) ──
CREATE OR REPLACE FUNCTION fin.closing_on_line() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.state <> 'draft' THEN PERFORM fin.closing_touch(NEW.owner_id, fin.month_of(NEW.date), 'statement_lines'); END IF;
  ELSIF TG_OP = 'DELETE' THEN
    IF OLD.state <> 'draft' THEN PERFORM fin.closing_touch(OLD.owner_id, fin.month_of(OLD.date), 'statement_lines'); END IF;
  ELSIF (OLD.state <> 'draft' OR NEW.state <> 'draft')
        AND (OLD.state, OLD.outcome, OLD.date, OLD.amount, OLD.transaction_id, OLD.settlement_id) IS DISTINCT FROM (NEW.state, NEW.outcome, NEW.date, NEW.amount, NEW.transaction_id, NEW.settlement_id) THEN
    PERFORM fin.closing_touch(NEW.owner_id, fin.first_month(fin.month_of(OLD.date), fin.month_of(NEW.date)), 'statement_lines');
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE TRIGGER closing_on_line AFTER INSERT OR UPDATE OR DELETE ON fin.statement_lines FOR EACH ROW EXECUTE FUNCTION fin.closing_on_line();
--> statement-breakpoint

-- ── envelope membership: from the envelope's first month ───────────────────
CREATE OR REPLACE FUNCTION fin.closing_on_envelope_category() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  j jsonb := CASE WHEN TG_OP = 'DELETE' THEN to_jsonb(OLD) ELSE to_jsonb(NEW) END;
BEGIN
  PERFORM fin.closing_touch(j ->> 'owner_id',
    (SELECT min(effective_month) FROM fin.envelope_versions WHERE owner_id = j ->> 'owner_id' AND envelope_id = (j ->> 'envelope_id')::uuid), 'envelope_categories');
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE TRIGGER closing_on_envelope_category AFTER INSERT OR DELETE ON fin.envelope_categories FOR EACH ROW EXECUTE FUNCTION fin.closing_on_envelope_category();
--> statement-breakpoint

-- ── structure: every closed month (a label-only rename never invalidates) ──
CREATE OR REPLACE FUNCTION fin.closing_on_structure() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  o jsonb := to_jsonb(OLD);
  n jsonb := to_jsonb(NEW);
  cols text[] := CASE TG_TABLE_NAME
    WHEN 'categories' THEN ARRAY['parent_id','kind','merged_into_id','fixed_variable']
    WHEN 'accounts' THEN ARRAY['type','liquid']
    ELSE ARRAY['account_id'] END;
BEGIN
  -- (fields read as jsonb: a record field missing from one of the tables must never be planned)
  IF EXISTS (SELECT 1 FROM unnest(cols) AS c WHERE o -> c IS DISTINCT FROM n -> c) THEN
    PERFORM fin.closing_touch(n ->> 'owner_id', '0000-01', TG_TABLE_NAME);
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE TRIGGER closing_on_structure AFTER UPDATE ON fin.categories FOR EACH ROW EXECUTE FUNCTION fin.closing_on_structure();
--> statement-breakpoint
CREATE TRIGGER closing_on_structure AFTER UPDATE ON fin.accounts FOR EACH ROW EXECUTE FUNCTION fin.closing_on_structure();
--> statement-breakpoint
CREATE TRIGGER closing_on_structure AFTER UPDATE ON fin.cards FOR EACH ROW EXECUTE FUNCTION fin.closing_on_structure();
--> statement-breakpoint

-- ── commitments: what past outstanding amounts depend on ───────────────────
CREATE OR REPLACE FUNCTION fin.closing_on_commitment() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND (OLD.type, OLD.start_date, OLD.initial_principal, OLD.plan, OLD.account_id) IS DISTINCT FROM (NEW.type, NEW.start_date, NEW.initial_principal, NEW.plan, NEW.account_id) THEN
    PERFORM fin.closing_touch(NEW.owner_id, fin.first_month(fin.month_of(OLD.start_date), fin.month_of(NEW.start_date), '9999-12'), 'commitments');
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE TRIGGER closing_on_commitment AFTER UPDATE ON fin.commitments FOR EACH ROW EXECUTE FUNCTION fin.closing_on_commitment();
--> statement-breakpoint

-- ── immutability ────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION fin.closing_version_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'fin:closing-version-immutable' USING ERRCODE = 'check_violation';
END $$;
--> statement-breakpoint
CREATE TRIGGER closing_version_immutable BEFORE UPDATE OR DELETE ON fin.closing_versions FOR EACH ROW EXECUTE FUNCTION fin.closing_version_immutable();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION fin.report_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status = 'ready' THEN RAISE EXCEPTION 'fin:report-immutable' USING ERRCODE = 'check_violation'; END IF;
    RETURN OLD;
  END IF;
  IF (OLD.closing_version_id, OLD.month, OLD.revision, OLD.locale) IS DISTINCT FROM (NEW.closing_version_id, NEW.month, NEW.revision, NEW.locale)
     OR (OLD.status = 'ready' AND (NEW.status <> 'ready' OR OLD.pdf IS DISTINCT FROM NEW.pdf OR OLD.pdf_sha256 IS DISTINCT FROM NEW.pdf_sha256 OR OLD.html_sha256 IS DISTINCT FROM NEW.html_sha256)) THEN
    RAISE EXCEPTION 'fin:report-immutable' USING ERRCODE = 'check_violation';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER report_immutable BEFORE UPDATE OR DELETE ON fin.report_versions FOR EACH ROW EXECUTE FUNCTION fin.report_immutable();
--> statement-breakpoint
CREATE TRIGGER touch_updated_at BEFORE UPDATE ON fin.month_closings FOR EACH ROW EXECUTE FUNCTION fin.touch_updated_at();
--> statement-breakpoint
CREATE TRIGGER touch_updated_at BEFORE UPDATE ON fin.email_deliveries FOR EACH ROW EXECUTE FUNCTION fin.touch_updated_at();
--> statement-breakpoint
CREATE TRIGGER touch_updated_at BEFORE UPDATE ON fin.email_recipients FOR EACH ROW EXECUTE FUNCTION fin.touch_updated_at();
--> statement-breakpoint
CREATE TRIGGER touch_updated_at BEFORE UPDATE ON fin.jobs FOR EACH ROW EXECUTE FUNCTION fin.touch_updated_at();
