/**
 * Dashboard "Products missing information" card (owner 2026-12-09)
 * ================================================================
 *
 * The owner asked for every product without information to be flagged on the admin
 * dashboard (new placeholder products such as the pigment LC436XL range are added
 * hidden at $0 until they are priced). The list comes from the backend:
 * GET /api/admin/products/diagnostics → `missing_info: { count, items, truncated }`.
 *
 * Fail-soft must be LOUD: a failed read, a backend that does not send the key yet,
 * or a null key must render a "could not load" card — never "Every product is
 * complete" with a count of 0.
 *
 * Run with: node --test tests/dashboard-missing-info-dec2026.test.js
 */

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ADMIN = path.join(__dirname, '..', 'inkcartridges', 'js', 'admin');
const alertsSrc = fs.readFileSync(path.join(ADMIN, 'utils', 'dash-alerts.js'), 'utf8');
const dashSrc = fs.readFileSync(path.join(ADMIN, 'pages', 'dashboard.js'), 'utf8');

/** Brace-match a top-level function out of a source file. */
function functionSource(source, name) {
  const start = source.search(new RegExp(`function\\s+${name}\\s*\\(`));
  assert.notEqual(start, -1, `${name}() not found — renamed?`);
  const open = source.indexOf('{', start);
  let depth = 0;
  for (let i = open; i < source.length; i++) {
    if (source[i] === '{') depth++;
    else if (source[i] === '}' && --depth === 0) return source.slice(start, i + 1);
  }
  throw new Error(`unbalanced ${name}`);
}

const computeMissingInfoAlert = new Function(`${functionSource(alertsSrc, 'computeMissingInfoAlert')}; return computeMissingInfoAlert;`)();

const ITEMS = [
  { sku: 'CLC436XLPBK', name: 'LC436XLBK Pigment Compatible Ink Cartridge for Brother LC436XL Black', is_active: false, missing: ['price', 'cost', 'image'] },
  { sku: 'GTN443BK', name: 'Brother Genuine TN443BK', is_active: true, missing: ['weight'] },
];

test('lists each product with what it is missing, linked to the product search', () => {
  const out = computeMissingInfoAlert({ data: { summary: {}, missing_info: { count: 2, items: ITEMS, truncated: false } } });
  assert.equal(out.error, undefined);
  assert.equal(out.count, 2);
  assert.equal(out.truncated, false);
  assert.match(out.items[0].label, /^CLC436XLPBK — LC436XLBK Pigment .* \(hidden\)$/);
  assert.equal(out.items[0].badge, 'price, cost, image');
  assert.equal(out.items[0].badgeCls, 'admin-badge--failed');
  assert.equal(out.items[0].href, 'products?search=CLC436XLPBK');
  assert.doesNotMatch(out.items[1].label, /hidden/);
  assert.equal(out.items[1].badge, 'weight');
});

test('a list cut at the cap is marked truncated', () => {
  const out = computeMissingInfoAlert({ missing_info: { count: 412, items: ITEMS, truncated: true } });
  assert.equal(out.count, 412);
  assert.equal(out.truncated, true);
});

test('a failed request is an error card, never zero', () => {
  assert.ok(computeMissingInfoAlert(null).error);
  assert.ok(computeMissingInfoAlert(undefined).error);
});

test('an old backend without the key says the deploy is pending, never zero', () => {
  const out = computeMissingInfoAlert({ data: { summary: { active_products: 5000 } } });
  assert.match(out.error, /deploy pending/);
});

test('a null key (backend read failed) is an error card, never zero', () => {
  assert.ok(computeMissingInfoAlert({ data: { missing_info: null } }).error);
});

test('the dashboard fetches the list and renders the card through failCard on error', () => {
  // slot 11 since the Today page (2026-12-21) dropped three dashboard-only requests
  assert.match(dashSrc, /AdminAPI\.getProductDiagnostics\(\),\s*\/\/ 11/);
  assert.match(dashSrc, /productDiag: val\(11\)/);
  assert.match(dashSrc, /computeMissingInfoAlert\(d\.productDiag\)/);
  assert.match(dashSrc, /missingInfo\.error\s*\?\s*todo\(null, failCard\('Products missing information'/);
});
