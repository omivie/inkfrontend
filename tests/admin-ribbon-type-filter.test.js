/**
 * Admin Ribbons TYPE filter — Jul 2026 (supersedes admin-ribbon-source-filter)
 * ============================================================================
 *
 * The Products page needs one filter that shows every ribbon at once: printer
 * ribbons (82), typewriter ribbons (22) and correction tape (6).
 *
 * That umbrella already existed — in the WRONG dropdown. It was a fake value
 * ("ribbon") in `#source-filter`, which conflates two axes: source is
 * genuine/compatible/remanufactured, ribbon-ness is a product_type. It now lives
 * in `#type-filter` as `value="ribbons"`, a TYPE_FILTER_GROUPS key that expands
 * to `.in('product_type', RIBBON_PRODUCT_TYPES)`.
 *
 * The same commit fixed the type dropdown's two DEAD options. `drum` and `paper`
 * are /shop CATEGORY slugs, not product_type values — the columns say `drum_unit`
 * (182 products) and `photo_paper` (74). Neither had ever matched a row. A filter
 * value that isn't a real product_type doesn't error, it silently returns nothing,
 * so the bug was invisible for months and had been copy-pasted into a second page.
 * Hence: ONE vocabulary module, and a test that every option value is real.
 *
 * Run: node --test tests/admin-ribbon-type-filter.test.js
 */

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

const TYPES = read('inkcartridges/js/admin/utils/product-types.js');
const PRODUCTS = read('inkcartridges/js/admin/pages/products.js');
const PENDING = read('inkcartridges/js/admin/pages/pending-changes.js');

// ─────────────────────────────────────────────────────────────────────────────
// 1. One shared vocabulary
// ─────────────────────────────────────────────────────────────────────────────

test('RIBBON_PRODUCT_TYPES lists the three ribbon types', () => {
  const m = TYPES.match(/export const RIBBON_PRODUCT_TYPES\s*=\s*\[([^\]]+)\]/);
  assert.ok(m, 'utils/product-types.js must export RIBBON_PRODUCT_TYPES');
  for (const t of ['printer_ribbon', 'typewriter_ribbon', 'correction_tape']) {
    assert.ok(m[1].includes(`'${t}'`), `RIBBON_PRODUCT_TYPES must include '${t}'`);
  }
});

test('TYPE_FILTER_GROUPS maps "ribbons" to RIBBON_PRODUCT_TYPES', () => {
  assert.match(TYPES, /export const TYPE_FILTER_GROUPS\s*=\s*\{\s*ribbons:\s*RIBBON_PRODUCT_TYPES\s*\}/,
    'the "ribbons" filter value must expand to the ribbon type list');
});

test('both pages import the vocabulary rather than hand-rolling a dropdown', () => {
  for (const [name, src] of [['products.js', PRODUCTS], ['pending-changes.js', PENDING]]) {
    assert.match(src, /from\s+'\.\.\/utils\/product-types\.js'/,
      `${name} must import the shared type vocabulary`);
    assert.match(src, /typeFilterOptions\(/,
      `${name} must build its type <select> from typeFilterOptions() — a hand-written option list is how drum/paper drifted dead`);
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// 2. Every option value is REAL — the drum/paper regression guard
// ─────────────────────────────────────────────────────────────────────────────

test('every TYPE_FILTER_OPTIONS value is a real product_type or a group key', () => {
  const labels = TYPES.match(/export const PRODUCT_TYPE_LABELS\s*=\s*\{([\s\S]*?)\n\};/);
  assert.ok(labels, 'PRODUCT_TYPE_LABELS must exist');
  const realTypes = new Set([...labels[1].matchAll(/(\w+):\s*'/g)].map(m => m[1]));

  const groups = TYPES.match(/export const TYPE_FILTER_GROUPS\s*=\s*\{([^}]*)\}/);
  const groupKeys = new Set([...groups[1].matchAll(/(\w+):/g)].map(m => m[1]));

  const opts = TYPES.match(/export const TYPE_FILTER_OPTIONS\s*=\s*\[([\s\S]*?)\n\];/);
  assert.ok(opts, 'TYPE_FILTER_OPTIONS must exist');
  const values = [...opts[1].matchAll(/value:\s*'([^']*)'/g)].map(m => m[1]);

  assert.ok(values.length > 5, 'expected a populated type menu');
  for (const v of values) {
    if (v === '') continue;   // "All Types"
    assert.ok(realTypes.has(v) || groupKeys.has(v),
      `type filter value '${v}' is neither a real product_type nor a group key — it would match ZERO rows (this is exactly what 'drum' and 'paper' did)`);
  }
});

test('the dead "drum" and "paper" values are gone, and the real columns are offered', () => {
  const opts = TYPES.match(/export const TYPE_FILTER_OPTIONS\s*=\s*\[([\s\S]*?)\n\];/)[1];
  const values = [...opts.matchAll(/value:\s*'([^']*)'/g)].map(m => m[1]);
  assert.ok(!values.includes('drum'), "'drum' is a category slug, not a product_type — use drum_unit");
  assert.ok(!values.includes('paper'), "'paper' is a category slug, not a product_type — use photo_paper");
  assert.ok(values.includes('drum_unit'), 'drum_unit (182 products) must be filterable');
  assert.ok(values.includes('photo_paper'), 'photo_paper (74 products) must be filterable');
  assert.ok(values.includes('ribbons'), 'the "All Ribbons" umbrella must be offered');
});

// ─────────────────────────────────────────────────────────────────────────────
// 3. A grouped type queries with .in(), a single type with .eq()
// ─────────────────────────────────────────────────────────────────────────────

// ERR-406 (29 Nov 2026): the direct-Supabase leg that applied a group with
// .in('product_type', …) is DELETED — its select was refused (403) on every
// load. The group now reaches the list only as product_type_group (below).
test('the list has no direct products read left to apply a group in', () => {
  assert.doesNotMatch(PRODUCTS, /query\.in\(\s*'product_type'/);
  const load = PRODUCTS.match(/async function loadProducts\(\)[\s\S]+?\n\}/);
  assert.ok(load, 'loadProducts() must exist');
  assert.doesNotMatch(load[0], /from\('products'\)/, 'one route: /api/admin/products');
});

// Inverted 2026-09-25 (ERR-286): /api/admin/products gained
// `product_type_group`, which resolves a group through the storefront taxonomy
// (ribbons = 109 active rows, the same three types). A grouped type no longer
// has to force the Supabase leg; it crosses as its own param, and the backend
// leg is where the page actually runs (ERR-220). What must still hold: the
// group never collapses into ONE product_type.
test('a grouped type crosses to the backend as product_type_group, not one arm', () => {
  const builder = PRODUCTS.match(/function backendProductFilters\(\)[\s\S]+?\n\}/);
  assert.ok(builder, 'backendProductFilters() must exist');
  assert.match(builder[0], /if \(typeFilterGroup\(_typeFilter\)\) filters\.product_type_group = _typeFilter;\s*else if \(_typeFilter\) filters\.product_type = _typeFilter;/,
    'a group must go out as product_type_group, and only a single type as product_type');
});

test('image, stock and margin-sort still work under a grouped type', () => {
  // One builder carries them all beside product_type_group; the server applies
  // image (join-aware, ERR-091 lives there now), stock and the net margin sort.
  const builder = PRODUCTS.match(/function backendProductFilters\(\)[\s\S]+?\n\}/)[0];
  assert.match(builder, /_imageFilter === 'has-images'\) filters\.has_images = 'true'/);
  assert.match(builder, /_imageFilter === 'no-images'\) filters\.has_images = 'false'/);
  assert.match(builder, /if \(_stockFilter\) filters\.stock_status = _stockFilter;/);
  assert.match(builder, /sort: NET_SORT_KEY\[_sort\] \|\| _sort/);
});

// ─────────────────────────────────────────────────────────────────────────────
// 4. Export sees the same scope as the table
// ─────────────────────────────────────────────────────────────────────────────

// Inverted 2026-09-25 (ERR-286): the server export ignored every filter, so
// both exports are now built from backendProductFilters() — the grouped type
// reaches them by the same product_type_group key the table uses.
test('export sees a grouped type through the list\'s own builder', () => {
  const body = PRODUCTS.match(/async function\s+fetchFilteredProductsForExport\s*\([\s\S]+?\n\}/);
  assert.ok(body, 'fetchFilteredProductsForExport must exist');
  assert.match(body[0], /backendProductFilters\(\)/,
    'the export must use the same filters as the table, grouped type included');
});

// ─────────────────────────────────────────────────────────────────────────────
// 5. The fake "ribbon" SOURCE is gone from both pages
// ─────────────────────────────────────────────────────────────────────────────

test('#source-filter no longer offers a "Ribbon" option', () => {
  for (const [name, src] of [['products.js', PRODUCTS], ['pending-changes.js', PENDING]]) {
    assert.ok(!/<option\s+value="ribbon"[^>]*>Ribbon<\/option>/.test(src),
      `${name}: "Ribbon" is a product_type, not a source — the option belongs in #type-filter`);
  }
});

test('no .eq("source", "ribbon") anywhere — that was the original bug', () => {
  assert.ok(!/\.eq\(\s*['"]source['"]\s*,\s*['"]ribbon['"]\s*\)/.test(PRODUCTS),
    'source="ribbon" only ever matched the 34 legacy rows');
});

test('real source values still filter — as the backend source param (ERR-406)', () => {
  assert.match(PRODUCTS, /if \(_sourceFilter\) filters\.source = _sourceFilter;/,
    'genuine/compatible/remanufactured must still reach the server');
});

// ─────────────────────────────────────────────────────────────────────────────
// 6. Pending Changes filters clients-side — it must honour groups too
// ─────────────────────────────────────────────────────────────────────────────

test('pending-changes matches a grouped type through matchesTypeFilter', () => {
  assert.match(PENDING, /matchesTypeFilter\(\s*pf\.product_type\s*,\s*cached\.product_type\s*\)/,
    'a plain !== comparison would make "All Ribbons" match nothing on this page');
});
