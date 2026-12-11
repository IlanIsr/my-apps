-- Expenses V1 — database-level invariants that CHECKs and FKs cannot express.
-- Locks: checks lock the rows they depend on FOR NO KEY UPDATE — the same
-- lock an UPDATE takes — so they serialise concurrent writers without
-- conflicting with the KEY SHARE locks foreign keys take (FOR UPDATE would
-- deadlock two writers that each hold a key-share on the parent).
-- Every error is raised as check_violation (23514) with a "fin:<rule>" message
-- the services map to stable error codes. See db/fin/*.ts for the rules.

-- ── updated_at, on every UPDATE, whoever writes ────────────────────────────
CREATE OR REPLACE FUNCTION fin.touch_updated_at() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END $$;
--> statement-breakpoint
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['categories','accounts','cards','merchants','merchant_aliases','stores','commitments',
                           'transactions','transaction_allocations','transaction_settlements'] LOOP
    EXECUTE format('CREATE TRIGGER touch_updated_at BEFORE UPDATE ON fin.%I FOR EACH ROW EXECUTE FUNCTION fin.touch_updated_at()', t);
  END LOOP;
END $$;
--> statement-breakpoint

-- ── transaction revision: bumped by any change to the row or its dependents ─
CREATE OR REPLACE FUNCTION fin.bump_revision() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.revision := OLD.revision + 1;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER bump_revision BEFORE UPDATE ON fin.transactions FOR EACH ROW EXECUTE FUNCTION fin.bump_revision();
--> statement-breakpoint
-- Touching the parent row also takes its row lock, which serialises concurrent
-- changes to the same transaction's allocations / settlements / links.
CREATE OR REPLACE FUNCTION fin.touch_transaction(p_owner text, p_id uuid) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF p_id IS NOT NULL THEN
    UPDATE fin.transactions SET revision = revision WHERE owner_id = p_owner AND id = p_id;
  END IF;
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION fin.touch_parent_of_child() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- (nested IFs: a record field is resolved when the expression runs, so a
  -- settlement-only column must never appear in an allocation's branch)
  IF TG_OP IN ('INSERT','UPDATE') THEN
    PERFORM fin.touch_transaction(NEW.owner_id, NEW.transaction_id);
    IF TG_TABLE_NAME = 'transaction_settlements' THEN
      PERFORM fin.touch_transaction(NEW.owner_id, NEW.via_card_bill_id);
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN
    PERFORM fin.touch_transaction(OLD.owner_id, OLD.transaction_id);
    IF TG_TABLE_NAME = 'transaction_settlements' THEN
      PERFORM fin.touch_transaction(OLD.owner_id, OLD.via_card_bill_id);
    END IF;
  ELSIF TG_OP = 'UPDATE' THEN
    IF OLD.transaction_id IS DISTINCT FROM NEW.transaction_id THEN
      PERFORM fin.touch_transaction(OLD.owner_id, OLD.transaction_id);
    END IF;
    IF TG_TABLE_NAME = 'transaction_settlements' THEN
      IF OLD.via_card_bill_id IS DISTINCT FROM NEW.via_card_bill_id THEN
        PERFORM fin.touch_transaction(OLD.owner_id, OLD.via_card_bill_id);
      END IF;
    END IF;
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE TRIGGER touch_parent AFTER INSERT OR UPDATE OR DELETE ON fin.transaction_allocations
  FOR EACH ROW EXECUTE FUNCTION fin.touch_parent_of_child();
--> statement-breakpoint
CREATE TRIGGER touch_parent AFTER INSERT OR UPDATE OR DELETE ON fin.transaction_settlements
  FOR EACH ROW EXECUTE FUNCTION fin.touch_parent_of_child();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION fin.touch_linked() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP IN ('INSERT','UPDATE') THEN
    PERFORM fin.touch_transaction(NEW.owner_id, NEW.from_id);
    PERFORM fin.touch_transaction(NEW.owner_id, NEW.to_id);
  END IF;
  IF TG_OP IN ('UPDATE','DELETE') THEN
    PERFORM fin.touch_transaction(OLD.owner_id, OLD.from_id);
    PERFORM fin.touch_transaction(OLD.owner_id, OLD.to_id);
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE TRIGGER touch_linked AFTER INSERT OR UPDATE OR DELETE ON fin.transaction_links
  FOR EACH ROW EXECUTE FUNCTION fin.touch_linked();
--> statement-breakpoint

-- ── category tree: depth ≤ 2, same kind as the parent, hence no cycle ───────
CREATE OR REPLACE FUNCTION fin.check_category_tree() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE p record;
BEGIN
  IF NEW.parent_id IS NOT NULL THEN
    SELECT parent_id, kind INTO p FROM fin.categories
      WHERE owner_id = NEW.owner_id AND id = NEW.parent_id FOR NO KEY UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'fin:category-parent-missing' USING ERRCODE = 'foreign_key_violation';
    END IF;
    IF p.parent_id IS NOT NULL THEN
      RAISE EXCEPTION 'fin:category-depth' USING ERRCODE = 'check_violation';
    END IF;
    IF p.kind <> NEW.kind THEN
      RAISE EXCEPTION 'fin:category-kind' USING ERRCODE = 'check_violation';
    END IF;
    IF EXISTS (SELECT 1 FROM fin.categories WHERE owner_id = NEW.owner_id AND parent_id = NEW.id) THEN
      RAISE EXCEPTION 'fin:category-depth' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.kind <> OLD.kind
     AND EXISTS (SELECT 1 FROM fin.categories WHERE owner_id = NEW.owner_id AND parent_id = NEW.id AND kind <> NEW.kind) THEN
    RAISE EXCEPTION 'fin:category-kind' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER check_category_tree BEFORE INSERT OR UPDATE OF parent_id, kind ON fin.categories
  FOR EACH ROW EXECUTE FUNCTION fin.check_category_tree();
--> statement-breakpoint

-- ── merges: no self-merge, merge chains of length 1, no cycles ──────────────
CREATE OR REPLACE FUNCTION fin.check_merge_target() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE target_merged uuid; found_target boolean;
BEGIN
  IF NEW.merged_into_id IS NULL THEN RETURN NEW; END IF;
  IF NEW.merged_into_id = NEW.id THEN
    RAISE EXCEPTION 'fin:merge-self' USING ERRCODE = 'check_violation';
  END IF;
  EXECUTE format('SELECT merged_into_id, true FROM %I.%I WHERE owner_id = $1 AND id = $2 FOR NO KEY UPDATE', TG_TABLE_SCHEMA, TG_TABLE_NAME)
    INTO target_merged, found_target USING NEW.owner_id, NEW.merged_into_id;
  IF found_target IS NULL THEN
    RAISE EXCEPTION 'fin:merge-target-missing' USING ERRCODE = 'foreign_key_violation';
  END IF;
  IF target_merged IS NOT NULL THEN
    RAISE EXCEPTION 'fin:merge-target-merged' USING ERRCODE = 'check_violation';
  END IF;
  EXECUTE format('SELECT true FROM %I.%I WHERE owner_id = $1 AND merged_into_id = $2 LIMIT 1', TG_TABLE_SCHEMA, TG_TABLE_NAME)
    INTO found_target USING NEW.owner_id, NEW.id;
  IF found_target THEN
    RAISE EXCEPTION 'fin:merge-source-is-target' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER check_merge_target BEFORE INSERT OR UPDATE OF merged_into_id ON fin.categories
  FOR EACH ROW EXECUTE FUNCTION fin.check_merge_target();
--> statement-breakpoint
CREATE TRIGGER check_merge_target BEFORE INSERT OR UPDATE OF merged_into_id ON fin.merchants
  FOR EACH ROW EXECUTE FUNCTION fin.check_merge_target();
--> statement-breakpoint
CREATE TRIGGER check_merge_target BEFORE INSERT OR UPDATE OF merged_into_id ON fin.stores
  FOR EACH ROW EXECUTE FUNCTION fin.check_merge_target();
--> statement-breakpoint

-- ── aggregate invariants, checked at commit under the transaction's row lock ─
-- Allocations add up exactly to the categorisable amount (interest + fees for
-- a repayment); kinds without categories have none.
CREATE OR REPLACE FUNCTION fin.assert_allocations(p_owner text, p_id uuid) RETURNS void LANGUAGE plpgsql AS $$
DECLARE t record; total numeric; n int;
BEGIN
  SELECT kind, amount, interest, fees INTO t FROM fin.transactions WHERE owner_id = p_owner AND id = p_id FOR NO KEY UPDATE;
  IF NOT FOUND THEN RETURN; END IF; -- deleted in this transaction
  SELECT count(*), coalesce(sum(amount), 0) INTO n, total FROM fin.transaction_allocations
    WHERE owner_id = p_owner AND transaction_id = p_id;
  IF n = 0 THEN RETURN; END IF;
  IF t.kind NOT IN ('income','expense','refund','reimbursement','repayment') THEN
    RAISE EXCEPTION 'fin:allocations-not-allowed' USING ERRCODE = 'check_violation';
  END IF;
  IF total <> (CASE WHEN t.kind = 'repayment' THEN t.interest + t.fees ELSE t.amount END) THEN
    RAISE EXCEPTION 'fin:allocations-total' USING ERRCODE = 'check_violation';
  END IF;
END $$;
--> statement-breakpoint
-- Settlements never exceed the amount (per leg for a transfer, including
-- cancelled instalments); a complete schedule adds up exactly; a card bill is
-- debited once; settlements paid through a confirmed bill are confirmed on its
-- debit date; no cash for a third-party purchase or a cancelling refund.
CREATE OR REPLACE FUNCTION fin.assert_settlements(p_owner text, p_id uuid) RETURNS void LANGUAGE plpgsql AS $$
DECLARE t record; total numeric; n int; leg record; bad int;
BEGIN
  SELECT * INTO t FROM fin.transactions WHERE owner_id = p_owner AND id = p_id FOR NO KEY UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT count(*), coalesce(sum(amount), 0) INTO n, total FROM fin.transaction_settlements
    WHERE owner_id = p_owner AND transaction_id = p_id;
  IF t.kind = 'transfer' THEN
    IF EXISTS (SELECT 1 FROM fin.transaction_settlements WHERE owner_id = p_owner AND transaction_id = p_id
               AND (account_id IS NULL OR account_id NOT IN (t.account_id, t.counter_account_id))) THEN
      RAISE EXCEPTION 'fin:settlement-transfer-leg' USING ERRCODE = 'check_violation';
    END IF;
    FOR leg IN SELECT account_id, sum(amount) AS s FROM fin.transaction_settlements
               WHERE owner_id = p_owner AND transaction_id = p_id GROUP BY account_id LOOP
      IF leg.s > t.amount OR (t.schedule_complete AND leg.s <> t.amount) THEN
        RAISE EXCEPTION 'fin:settlements-total' USING ERRCODE = 'check_violation';
      END IF;
    END LOOP;
    IF t.schedule_complete AND (SELECT count(DISTINCT account_id) FROM fin.transaction_settlements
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
CREATE OR REPLACE FUNCTION fin.check_child_aggregates() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE o text; i uuid; b uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN o := OLD.owner_id; i := OLD.transaction_id; ELSE o := NEW.owner_id; i := NEW.transaction_id; END IF;
  IF TG_TABLE_NAME = 'transaction_allocations' THEN
    PERFORM fin.assert_allocations(o, i);
    IF TG_OP = 'UPDATE' AND OLD.transaction_id <> NEW.transaction_id THEN PERFORM fin.assert_allocations(OLD.owner_id, OLD.transaction_id); END IF;
  ELSE
    PERFORM fin.assert_settlements(o, i);
    IF TG_OP = 'UPDATE' AND OLD.transaction_id <> NEW.transaction_id THEN PERFORM fin.assert_settlements(OLD.owner_id, OLD.transaction_id); END IF;
    IF TG_OP = 'DELETE' THEN b := OLD.via_card_bill_id; ELSE b := NEW.via_card_bill_id; END IF;
    IF b IS NOT NULL THEN PERFORM fin.assert_settlements(o, b); END IF;
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER check_aggregates AFTER INSERT OR UPDATE OR DELETE ON fin.transaction_allocations
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION fin.check_child_aggregates();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER check_aggregates AFTER INSERT OR UPDATE OR DELETE ON fin.transaction_settlements
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION fin.check_child_aggregates();
--> statement-breakpoint

-- ── refund / reimbursement totals never exceed the purchase ─────────────────
CREATE OR REPLACE FUNCTION fin.assert_link_totals(p_owner text, p_purchase uuid) RETURNS void LANGUAGE plpgsql AS $$
DECLARE pur record; refunded numeric; reimbursed numeric;
BEGIN
  SELECT amount, commitment_id INTO pur FROM fin.transactions WHERE owner_id = p_owner AND id = p_purchase FOR NO KEY UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT coalesce(sum(t.amount) FILTER (WHERE l.type = 'refund_of'), 0),
         coalesce(sum(t.amount) FILTER (WHERE l.type = 'reimbursement_of'), 0)
    INTO refunded, reimbursed
    FROM fin.transaction_links l JOIN fin.transactions t ON t.owner_id = l.owner_id AND t.id = l.from_id
    WHERE l.owner_id = p_owner AND l.to_id = p_purchase AND l.type IN ('refund_of','reimbursement_of');
  IF refunded > pur.amount OR reimbursed > pur.amount THEN
    RAISE EXCEPTION 'fin:link-total-exceeds-purchase' USING ERRCODE = 'check_violation';
  END IF;
  IF EXISTS (SELECT 1 FROM fin.transaction_links l JOIN fin.transactions t ON t.owner_id = l.owner_id AND t.id = l.from_id
             WHERE l.owner_id = p_owner AND l.to_id = p_purchase AND l.type = 'refund_of'
               AND t.cancels_installments AND t.commitment_id IS DISTINCT FROM pur.commitment_id) THEN
    RAISE EXCEPTION 'fin:refund-commitment-mismatch' USING ERRCODE = 'check_violation';
  END IF;
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION fin.check_link_totals() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP IN ('INSERT','UPDATE') THEN PERFORM fin.assert_link_totals(NEW.owner_id, NEW.to_id); END IF;
  IF TG_OP IN ('UPDATE','DELETE') THEN PERFORM fin.assert_link_totals(OLD.owner_id, OLD.to_id); END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER check_link_totals AFTER INSERT OR UPDATE OR DELETE ON fin.transaction_links
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION fin.check_link_totals();
--> statement-breakpoint

-- Changing a transaction's own figures re-checks everything that depends on them.
CREATE OR REPLACE FUNCTION fin.check_transaction_aggregates() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE l record;
BEGIN
  PERFORM fin.assert_allocations(NEW.owner_id, NEW.id);
  PERFORM fin.assert_settlements(NEW.owner_id, NEW.id);
  PERFORM fin.assert_link_totals(NEW.owner_id, NEW.id);
  FOR l IN SELECT to_id FROM fin.transaction_links WHERE owner_id = NEW.owner_id AND from_id = NEW.id LOOP
    PERFORM fin.assert_link_totals(NEW.owner_id, l.to_id);
  END LOOP;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER check_aggregates AFTER UPDATE ON fin.transactions
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION fin.check_transaction_aggregates();
--> statement-breakpoint

-- ── deletions never leave a financially inconsistent state behind ───────────
-- (refunds pointing to a purchase are protected by links_to_fk RESTRICT, a
-- card bill with linked settlements by settlements_card_bill_fk)
CREATE OR REPLACE FUNCTION fin.guard_transaction_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM fin.transaction_settlements
             WHERE owner_id = OLD.owner_id AND transaction_id = OLD.id AND via_card_bill_id IS NOT NULL) THEN
    RAISE EXCEPTION 'fin:delete-reconciled-with-card-bill' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.kind = 'expense' AND OLD.commitment_id IS NOT NULL
     AND EXISTS (SELECT 1 FROM fin.transactions
                 WHERE owner_id = OLD.owner_id AND commitment_id = OLD.commitment_id AND id <> OLD.id) THEN
    RAISE EXCEPTION 'fin:delete-commitment-in-use' USING ERRCODE = 'check_violation';
  END IF;
  RETURN OLD;
END $$;
--> statement-breakpoint
CREATE TRIGGER guard_delete BEFORE DELETE ON fin.transactions
  FOR EACH ROW EXECUTE FUNCTION fin.guard_transaction_delete();
--> statement-breakpoint

-- ── the audit log is append-only ────────────────────────────────────────────
CREATE OR REPLACE FUNCTION fin.audit_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'fin:audit-append-only' USING ERRCODE = 'check_violation';
END $$;
--> statement-breakpoint
CREATE TRIGGER audit_append_only BEFORE UPDATE OR DELETE ON fin.audit_log
  FOR EACH ROW EXECUTE FUNCTION fin.audit_append_only();
