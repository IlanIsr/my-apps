-- The new default categories (modelled on the card company's), added after
-- the existing ones for every user who already has categories. A key the
-- user already has is skipped.
INSERT INTO "categories" ("owner_id", "key", "icon", "position")
SELECT o."owner_id", n."key", n."icon", o."last" + n."rank"
FROM (
  SELECT "owner_id", max("position") AS "last" FROM "categories" GROUP BY "owner_id"
) o
CROSS JOIN (VALUES
  ('fuel', '⛽', 1),
  ('home', '🛋️', 2),
  ('government', '🏛️', 3),
  ('insurance', '🛡️', 4),
  ('telecom', '📱', 5),
  ('beauty', '💇', 6),
  ('electronics', '🔌', 7),
  ('children', '🧸', 8),
  ('education', '🎓', 9),
  ('books', '📚', 10),
  ('sport', '⚽', 11),
  ('travel', '✈️', 12),
  ('gifts', '🎁', 13),
  ('donations', '🤲', 14),
  ('pets', '🐾', 15),
  ('bank', '🏦', 16)
) AS n("key", "icon", "rank")
WHERE NOT EXISTS (
  SELECT 1 FROM "categories" c WHERE c."owner_id" = o."owner_id" AND c."key" = n."key"
);
