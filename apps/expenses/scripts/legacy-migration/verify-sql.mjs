/**
 * One verification statement, run unchanged on every copy of the legacy data
 * (in-memory PGlite, a Neon branch), and the same fingerprint computed from
 * the dump itself. Everything sensitive is hashed inside the database: the
 * statement returns digests and counts of checks, never a value.
 */
import { md5 } from "./source.mjs";

const ts = (c) => `to_char(${c} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;
const n = (c) => `coalesce(${c}::text, '~')`;
const row = (...cols) => `md5(concat_ws('|', ${cols.join(", ")}))`;
const digest = (table, rowExpr, order) => `(select md5(coalesce(string_agg(${rowExpr}, '' order by ${order}), '')) from ${table})`;
const lines = (query, line, order) => `(select md5(coalesce(string_agg(${line}, E'\\n' order by ${order}), '')) from (${query}) q)`;
const count = (from) => `(select count(*)::int from ${from})`;
const C = `collate "C"`;

const KEYS = {
  stores: `id::text`,
  products: `id::text`,
  categories: `id::text`,
  receipts: `id::text`,
  receipt_items: `id::text`,
  product_store_names: `product_id::text || '|' || store_id::text`,
  shopping_items: `owner_id || '|' || product_id::text`,
  transactions: `id::text`,
  category_rules: `owner_id || '|' || merchant_key`,
  product_distinct_pairs: `owner_id || '|' || product_a::text || '|' || product_b::text`,
  goals: `id::text`,
  ai_calls: `id::text`,
};

const CONTENT = {
  stores: row(`id::text`, `owner_id`, `name`, ts(`created_at`)),
  products: row(`id::text`, `owner_id`, `name`, n(`barcode`), `unit`, n(`aisle`), n(`content_milli`), n(`content_unit`), ts(`created_at`)),
  categories: row(`id::text`, `owner_id`, n(`key`), n(`name`), `icon`, `position::text`, n(`budget`), `cash_envelope::text`, `archived::text`),
  receipts: row(`id::text`, `owner_id`, `store_id::text`, `date::text`, `method`, n(`declared_total`), n(`note`), `from_friend::text`, ts(`created_at`), ts(`updated_at`)),
  receipt_items: row(`id::text`, `receipt_id::text`, `product_id::text`, `position::text`, `label`, `quantity_milli::text`, `unit_price::text`, `discount::text`, `deposit::text`),
  product_store_names: row(`owner_id`, `product_id::text`, `store_id::text`, `name`),
  shopping_items: row(`owner_id`, `product_id::text`, `quantity_milli::text`),
  transactions: row(
    `id::text`, `owner_id`, `date::text`, `amount::text`, n(`category_id`), n(`merchant`), `method`, n(`note`), n(`receipt_id`), n(`import_key`), n(`liters_milli`), n(`price_per_liter`),
    n(`jsonb_array_length(items)`),
    `coalesce((select string_agg((e->>'label') || '=' || (e->>'amount'), ';' order by o) from jsonb_array_elements(items) with ordinality x(e, o)), '~')`,
    `to_repay::text`, n(`repaid_on`), ts(`created_at`),
  ),
  category_rules: row(`owner_id`, `merchant_key`, `category_id::text`),
  product_distinct_pairs: row(`owner_id`, `product_a::text`, `product_b::text`),
  goals: row(`id::text`, `owner_id`, `month`, `scope`, n(`category_id`), n(`method`), `amount::text`, n(`name`), ts(`created_at`)),
  ai_calls: row(`id::text`, `owner_id`, `status`, n(`input_tokens`), n(`output_tokens`), ts(`created_at`)),
};

const obj = (entries) => `jsonb_build_object(${Object.entries(entries).map(([k, v]) => `'${k}', ${v}`).join(", ")})`;
const tables = Object.keys(KEYS);

/** The statement: one row, one jsonb column `r`. `withSchema` adds the (non-sensitive) signature of the `public` schema. */
export function verificationSql() {
  return `select ${obj({
    counts: obj(Object.fromEntries([...tables.map((t) => [t, count(t)]), ["migrations", count(`drizzle.__drizzle_migrations`)]])),
    ids: obj(Object.fromEntries(tables.map((t) => [t, digest(t, KEYS[t], `${KEYS[t]} ${C}`)]))),
    content: obj(
      Object.fromEntries([
        ...tables.map((t) => [t, digest(t, CONTENT[t], `${KEYS[t]} ${C}`)]),
        ["migrations", `(select md5(coalesce(string_agg(id::text || '|' || hash || '|' || created_at::text, E'\\n' order by id), '')) from drizzle.__drizzle_migrations)`],
      ]),
    ),
    owners: obj({
      count: `(select count(distinct o)::int from (select owner_id o from stores union all select owner_id from products union all select owner_id from categories union all select owner_id from receipts union all select owner_id from transactions union all select owner_id from goals union all select owner_id from category_rules union all select owner_id from product_store_names union all select owner_id from shopping_items union all select owner_id from product_distinct_pairs union all select owner_id from ai_calls) x)`,
      digest: `(select md5(coalesce(string_agg(o, ',' order by o ${C}), '')) from (select distinct owner_id o from (select owner_id from stores union all select owner_id from products union all select owner_id from categories union all select owner_id from receipts union all select owner_id from transactions union all select owner_id from goals union all select owner_id from category_rules union all select owner_id from product_store_names union all select owner_id from shopping_items union all select owner_id from product_distinct_pairs union all select owner_id from ai_calls) y) x)`,
    }),
    aggregates: obj({
      tx_month_method: lines(
        `select to_char(date, 'YYYY-MM') m, method, count(*) c, sum(amount) s from transactions group by 1, 2`,
        `m || '|' || method || '|' || c || '|' || s`,
        `m ${C}, method ${C}`,
      ),
      tx_category: lines(`select ${n(`category_id`)} k, count(*) c, sum(amount) s from transactions group by 1`, `k || '|' || c || '|' || s`, `k ${C}`),
      tx_flags: `(select md5(concat_ws('|',
        count(*) filter (where to_repay), coalesce(sum(amount) filter (where to_repay), 0),
        count(*) filter (where repaid_on is not null),
        count(*) filter (where import_key is not null), coalesce(sum(amount) filter (where import_key is not null), 0),
        count(*) filter (where receipt_id is not null), coalesce(sum(amount) filter (where receipt_id is not null), 0),
        count(*) filter (where liters_milli is not null), coalesce(sum(liters_milli), 0),
        count(*) filter (where items is not null), count(*), coalesce(sum(amount), 0))) from transactions)`,
      receipts: lines(
        `select from_friend::text f, method, count(*) c, coalesce(sum(declared_total), 0) s, count(*) filter (where declared_total is null) z from receipts group by 1, 2`,
        `f || '|' || method || '|' || c || '|' || s || '|' || z`,
        `f ${C}, method ${C}`,
      ),
      items: lines(
        `select r.from_friend::text f, count(*) c, sum(i.quantity_milli) q, sum(i.unit_price) p, sum(i.discount) d, sum(i.deposit) e, sum(i.quantity_milli::bigint * i.unit_price) qp from receipt_items i join receipts r on r.id = i.receipt_id group by 1`,
        `f || '|' || c || '|' || q || '|' || p || '|' || d || '|' || e || '|' || qp`,
        `f ${C}`,
      ),
      goals: lines(`select month, scope, count(*) c, sum(amount) s from goals group by 1, 2`, `month || '|' || scope || '|' || c || '|' || s`, `month ${C}, scope ${C}`),
    }),
    relations: obj({
      tx_with_receipt: count(`transactions where receipt_id is not null`),
      personal_receipts: count(`receipts where not from_friend`),
      personal_receipts_without_tx: count(`receipts r where not from_friend and not exists (select 1 from transactions t where t.receipt_id = r.id)`),
      external_receipts: count(`receipts where from_friend`),
      external_receipts_with_tx: count(`receipts r where from_friend and exists (select 1 from transactions t where t.receipt_id = r.id)`),
      receipts_with_several_tx: count(`(select receipt_id from transactions where receipt_id is not null group by 1 having count(*) > 1) x`),
      receipt_tx_date_mismatch: count(`transactions t join receipts r on r.id = t.receipt_id where r.date <> t.date`),
      receipt_tx_method_mismatch: count(`transactions t join receipts r on r.id = t.receipt_id where r.method <> t.method`),
      receipt_tx_owner_mismatch: count(`transactions t join receipts r on r.id = t.receipt_id where r.owner_id <> t.owner_id`),
      receipts_without_items: count(`receipts r where not exists (select 1 from receipt_items i where i.receipt_id = r.id)`),
    }),
    orphans: obj({
      items_receipt: count(`receipt_items i where not exists (select 1 from receipts r where r.id = i.receipt_id)`),
      items_product: count(`receipt_items i where not exists (select 1 from products p where p.id = i.product_id)`),
      receipts_store: count(`receipts r where not exists (select 1 from stores s where s.id = r.store_id)`),
      tx_category: count(`transactions t where category_id is not null and not exists (select 1 from categories c where c.id = t.category_id)`),
      tx_receipt: count(`transactions t where receipt_id is not null and not exists (select 1 from receipts r where r.id = t.receipt_id)`),
      rules_category: count(`category_rules x where not exists (select 1 from categories c where c.id = x.category_id)`),
      goals_category: count(`goals g where category_id is not null and not exists (select 1 from categories c where c.id = g.category_id)`),
      names_product: count(`product_store_names x where not exists (select 1 from products p where p.id = x.product_id)`),
      names_store: count(`product_store_names x where not exists (select 1 from stores s where s.id = x.store_id)`),
      shopping_product: count(`shopping_items x where not exists (select 1 from products p where p.id = x.product_id)`),
      pairs_product: count(`product_distinct_pairs x where not exists (select 1 from products p where p.id = x.product_a) or not exists (select 1 from products p where p.id = x.product_b)`),
    }),
  })} as r`;
}

/**
 * Signature of the `public` schema (structure only — the schema itself is in this repository).
 * NOT NULL constraints are left out of the constraint list: Postgres 18+ (PGlite) catalogues them,
 * Postgres 17 (Neon) does not; nullability is already in the column signature.
 */
export function schemaSql() {
  return `select ${obj({
    columns: `(select md5(coalesce(string_agg(table_name || '.' || column_name || ':' || data_type || ':' || udt_name || ':' || is_nullable || ':' || coalesce(column_default, '~'), E'\\n' order by table_name ${C}, ordinal_position), '')) from information_schema.columns where table_schema = 'public')`,
    column_count: `(select count(*)::int from information_schema.columns where table_schema = 'public')`,
    constraints: `(select md5(coalesce(string_agg(r.relname || ':' || c.conname || ':' || pg_get_constraintdef(c.oid), E'\\n' order by r.relname ${C}, c.conname ${C}), '')) from pg_constraint c join pg_class r on r.oid = c.conrelid where c.connamespace = 'public'::regnamespace and c.contype <> 'n')`,
    constraint_count: `(select count(*)::int from pg_constraint c where c.connamespace = 'public'::regnamespace and c.conrelid <> 0 and c.contype <> 'n')`,
    indexes: `(select md5(coalesce(string_agg(indexdef, E'\\n' order by indexname ${C}), '')) from pg_indexes where schemaname = 'public')`,
    index_count: `(select count(*)::int from pg_indexes where schemaname = 'public')`,
    tables: `(select coalesce(string_agg(table_name, ',' order by table_name ${C}), '') from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE')`,
  })} as r`;
}

// ── the same fingerprint, computed from the dump ─────────────────────────────

const N = (v) => (v == null ? "~" : String(v));
const byKey = (rows, key) => rows.map((r) => [key(r), r]).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
const KEY_JS = {
  stores: (r) => r.id,
  products: (r) => r.id,
  categories: (r) => r.id,
  receipts: (r) => r.id,
  receipt_items: (r) => r.id,
  product_store_names: (r) => `${r.product_id}|${r.store_id}`,
  shopping_items: (r) => `${r.owner_id}|${r.product_id}`,
  transactions: (r) => r.id,
  category_rules: (r) => `${r.owner_id}|${r.merchant_key}`,
  product_distinct_pairs: (r) => `${r.owner_id}|${r.product_a}|${r.product_b}`,
  goals: (r) => r.id,
  ai_calls: (r) => r.id,
};
const itemsText = (items) => {
  if (items == null) return ["~", "~"];
  for (const i of items) if (Object.keys(i).sort().join("+") !== "amount+label") throw new Error("a detail line of the dump has an unexpected shape");
  return [String(items.length), items.length ? items.map((i) => `${i.label}=${i.amount}`).join(";") : "~"];
};
const CONTENT_JS = {
  stores: (r) => [r.id, r.owner_id, r.name, r.created_at],
  products: (r) => [r.id, r.owner_id, r.name, N(r.barcode), r.unit, N(r.aisle), N(r.content_milli), N(r.content_unit), r.created_at],
  categories: (r) => [r.id, r.owner_id, N(r.key), N(r.name), r.icon, r.position, N(r.budget), r.cash_envelope, r.archived],
  receipts: (r) => [r.id, r.owner_id, r.store_id, r.date, r.method, N(r.declared_total), N(r.note), r.from_friend, r.created_at, r.updated_at],
  receipt_items: (r) => [r.id, r.receipt_id, r.product_id, r.position, r.label, r.quantity_milli, r.unit_price, r.discount, r.deposit],
  product_store_names: (r) => [r.owner_id, r.product_id, r.store_id, r.name],
  shopping_items: (r) => [r.owner_id, r.product_id, r.quantity_milli],
  transactions: (r) => [r.id, r.owner_id, r.date, r.amount, N(r.category_id), N(r.merchant), r.method, N(r.note), N(r.receipt_id), N(r.import_key), N(r.liters_milli), N(r.price_per_liter), ...itemsText(r.items), r.to_repay, N(r.repaid_on), r.created_at],
  category_rules: (r) => [r.owner_id, r.merchant_key, r.category_id],
  product_distinct_pairs: (r) => [r.owner_id, r.product_a, r.product_b],
  goals: (r) => [r.id, r.owner_id, r.month, r.scope, N(r.category_id), N(r.method), r.amount, N(r.name), r.created_at],
  ai_calls: (r) => [r.id, r.owner_id, r.status, N(r.input_tokens), N(r.output_tokens), r.created_at],
};
const group = (rows, keyOf, init, add) => {
  const m = new Map();
  for (const r of rows) {
    const k = keyOf(r);
    if (!m.has(k)) m.set(k, init());
    add(m.get(k), r);
  }
  return [...m.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
};
const linesDigest = (ls) => md5(ls.join("\n"));
const sum = (rows, f) => rows.reduce((a, r) => a + BigInt(f(r) ?? 0), 0n);

/** The fingerprint the verification statement must return for a faithful copy of `tables`. */
export function expectedFingerprint(tables) {
  const T = tables;
  const tx = T.transactions;
  const rc = T.receipts;
  const receiptById = new Map(rc.map((r) => [r.id, r]));
  const txByReceipt = new Map();
  for (const t of tx) if (t.receipt_id) txByReceipt.set(t.receipt_id, [...(txByReceipt.get(t.receipt_id) ?? []), t]);
  const ids = (name) => new Set(T[name].map((r) => r.id));
  const [stores, products, categories, receipts] = [ids("stores"), ids("products"), ids("categories"), ids("receipts")];
  const owners = [...new Set(Object.keys(KEY_JS).flatMap((t) => T[t].map((r) => r.owner_id)).filter((o) => o != null))].sort();
  const linked = tx.filter((t) => t.receipt_id && receiptById.has(t.receipt_id));
  return {
    counts: { ...Object.fromEntries(Object.keys(KEY_JS).map((t) => [t, T[t].length])), migrations: T.__drizzle_migrations.length },
    ids: Object.fromEntries(Object.keys(KEY_JS).map((t) => [t, md5(byKey(T[t], KEY_JS[t]).map(([k]) => k).join(""))])),
    content: {
      ...Object.fromEntries(Object.keys(KEY_JS).map((t) => [t, md5(byKey(T[t], KEY_JS[t]).map(([, r]) => md5(CONTENT_JS[t](r).join("|"))).join(""))])),
      migrations: md5(T.__drizzle_migrations.slice().sort((a, b) => a.id - b.id).map((m) => `${m.id}|${m.hash}|${m.created_at}`).join("\n")),
    },
    owners: { count: owners.length, digest: md5(owners.join(",")) },
    aggregates: {
      tx_month_method: linesDigest(group(tx, (r) => `${r.date.slice(0, 7)}|${r.method}`, () => ({ c: 0, s: 0n }), (a, r) => ((a.c += 1), (a.s += BigInt(r.amount)))).map(([k, a]) => `${k}|${a.c}|${a.s}`)),
      tx_category: linesDigest(group(tx, (r) => N(r.category_id), () => ({ c: 0, s: 0n }), (a, r) => ((a.c += 1), (a.s += BigInt(r.amount)))).map(([k, a]) => `${k}|${a.c}|${a.s}`)),
      tx_flags: md5(
        [
          tx.filter((t) => t.to_repay).length, sum(tx.filter((t) => t.to_repay), (t) => t.amount),
          tx.filter((t) => t.repaid_on != null).length,
          tx.filter((t) => t.import_key != null).length, sum(tx.filter((t) => t.import_key != null), (t) => t.amount),
          tx.filter((t) => t.receipt_id != null).length, sum(tx.filter((t) => t.receipt_id != null), (t) => t.amount),
          tx.filter((t) => t.liters_milli != null).length, sum(tx, (t) => t.liters_milli),
          tx.filter((t) => t.items != null).length, tx.length, sum(tx, (t) => t.amount),
        ].join("|"),
      ),
      receipts: linesDigest(
        group(rc, (r) => `${r.from_friend}|${r.method}`, () => ({ c: 0, s: 0n, z: 0 }), (a, r) => ((a.c += 1), (a.s += BigInt(r.declared_total ?? 0)), (a.z += r.declared_total == null ? 1 : 0))).map(([k, a]) => `${k}|${a.c}|${a.s}|${a.z}`),
      ),
      items: linesDigest(
        group(
          T.receipt_items.filter((i) => receiptById.has(i.receipt_id)),
          (i) => String(receiptById.get(i.receipt_id).from_friend),
          () => ({ c: 0, q: 0n, p: 0n, d: 0n, e: 0n, qp: 0n }),
          (a, i) => ((a.c += 1), (a.q += BigInt(i.quantity_milli)), (a.p += BigInt(i.unit_price)), (a.d += BigInt(i.discount)), (a.e += BigInt(i.deposit)), (a.qp += BigInt(i.quantity_milli) * BigInt(i.unit_price))),
        ).map(([k, a]) => `${k}|${a.c}|${a.q}|${a.p}|${a.d}|${a.e}|${a.qp}`),
      ),
      goals: linesDigest(group(T.goals, (g) => `${g.month}|${g.scope}`, () => ({ c: 0, s: 0n }), (a, g) => ((a.c += 1), (a.s += BigInt(g.amount)))).map(([k, a]) => `${k}|${a.c}|${a.s}`)),
    },
    relations: {
      tx_with_receipt: tx.filter((t) => t.receipt_id != null).length,
      personal_receipts: rc.filter((r) => !r.from_friend).length,
      personal_receipts_without_tx: rc.filter((r) => !r.from_friend && !txByReceipt.has(r.id)).length,
      external_receipts: rc.filter((r) => r.from_friend).length,
      external_receipts_with_tx: rc.filter((r) => r.from_friend && txByReceipt.has(r.id)).length,
      receipts_with_several_tx: [...txByReceipt.values()].filter((a) => a.length > 1).length,
      receipt_tx_date_mismatch: linked.filter((t) => receiptById.get(t.receipt_id).date !== t.date).length,
      receipt_tx_method_mismatch: linked.filter((t) => receiptById.get(t.receipt_id).method !== t.method).length,
      receipt_tx_owner_mismatch: linked.filter((t) => receiptById.get(t.receipt_id).owner_id !== t.owner_id).length,
      receipts_without_items: rc.filter((r) => !T.receipt_items.some((i) => i.receipt_id === r.id)).length,
    },
    orphans: {
      items_receipt: T.receipt_items.filter((i) => !receipts.has(i.receipt_id)).length,
      items_product: T.receipt_items.filter((i) => !products.has(i.product_id)).length,
      receipts_store: rc.filter((r) => !stores.has(r.store_id)).length,
      tx_category: tx.filter((t) => t.category_id != null && !categories.has(t.category_id)).length,
      tx_receipt: tx.filter((t) => t.receipt_id != null && !receipts.has(t.receipt_id)).length,
      rules_category: T.category_rules.filter((x) => !categories.has(x.category_id)).length,
      goals_category: T.goals.filter((g) => g.category_id != null && !categories.has(g.category_id)).length,
      names_product: T.product_store_names.filter((x) => !products.has(x.product_id)).length,
      names_store: T.product_store_names.filter((x) => !stores.has(x.store_id)).length,
      shopping_product: T.shopping_items.filter((x) => !products.has(x.product_id)).length,
      pairs_product: T.product_distinct_pairs.filter((x) => !products.has(x.product_a) || !products.has(x.product_b)).length,
    },
  };
}

/** Leaf-by-leaf comparison; returns the paths that differ (paths only, never the values). */
export function differences(expected, actual, path = "") {
  if (expected !== null && typeof expected === "object") {
    const keys = new Set([...Object.keys(expected), ...Object.keys(actual ?? {})]);
    return [...keys].flatMap((k) => differences(expected[k], actual?.[k], path ? `${path}.${k}` : k));
  }
  return String(expected) === String(actual) ? [] : [path];
}

/** What a sound copy must satisfy besides equality with the source. */
export function invariantFailures(f) {
  const out = [];
  for (const [k, v] of Object.entries(f.orphans)) if (v !== 0) out.push(`orphans.${k}`);
  if (f.owners.count !== 1) out.push("owners.count");
  if (f.relations.external_receipts_with_tx !== 0) out.push("relations.external_receipts_with_tx");
  if (f.relations.personal_receipts_without_tx !== 0) out.push("relations.personal_receipts_without_tx");
  if (f.relations.receipts_with_several_tx !== 0) out.push("relations.receipts_with_several_tx");
  if (f.relations.tx_with_receipt !== f.relations.personal_receipts) out.push("relations.tx_with_receipt");
  if (f.relations.receipt_tx_owner_mismatch !== 0) out.push("relations.receipt_tx_owner_mismatch");
  return out;
}
