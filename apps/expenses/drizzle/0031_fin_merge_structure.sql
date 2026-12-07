-- Expenses V1 — QA11-07 (DECISIONS D-030 addendum): a category's `merged_into_id`
-- no longer invalidates every closed month. A merge's financial effects are
-- the allocations it moves (each move invalidates its transaction's month,
-- `closing_on_allocation`) and the budget versions it writes (`closing_on_dated`);
-- the merged pointer itself is read by no closing snapshot (like a rename or an
-- archive, D-025), so marking every closed month dependent was an unnecessary
-- invalidation the merge preview could not announce. `parent_id`, `kind` and
-- `fixed_variable` still change the classification of past months and stay
-- watched (every closed month dependent, re-checked automatically).
CREATE OR REPLACE FUNCTION fin.closing_on_structure() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  o jsonb := to_jsonb(OLD);
  n jsonb := to_jsonb(NEW);
  cols text[] := CASE TG_TABLE_NAME
    WHEN 'categories' THEN ARRAY['parent_id','kind','fixed_variable']
    WHEN 'accounts' THEN ARRAY['type','liquid']
    ELSE ARRAY['account_id'] END;
BEGIN
  -- (fields read as jsonb: a record field missing from one of the tables must never be planned)
  IF EXISTS (SELECT 1 FROM unnest(cols) AS c WHERE o -> c IS DISTINCT FROM n -> c) THEN
    PERFORM fin.closing_touch(n ->> 'owner_id', '0000-01', TG_TABLE_NAME);
  END IF;
  RETURN NULL;
END $$;
