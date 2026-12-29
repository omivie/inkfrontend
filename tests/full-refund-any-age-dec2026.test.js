'use strict';
/**
 * ERR-428 (owner, 2026-12-29): a full refund is allowed at any order age, and
 * "No stock" is a refund reason. Both admin refund forms carried their own copy
 * of the old 10-minute rule and of the reason list, so both are pinned here.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const read = (page) => fs.readFileSync(path.join(__dirname, '../inkcartridges/js/admin/pages', page), 'utf8');
const between = (src, from, to) => {
  const start = src.indexOf(from);
  const end = src.indexOf(to, start);
  assert.ok(start !== -1 && end > start, `cannot find ${from}`);
  return src.slice(start, end);
};

const FORMS = {
  'orders.js': between(read('orders.js'), 'function showRefundModal(', 'async function handleExport('),
  'refunds.js': between(read('refunds.js'), 'function showCreateRefundFlow(', 'async function loadRefundAnalytics('),
};

for (const [page, form] of Object.entries(FORMS)) {
  test(`${page}: the refund form has no order-age limit`, () => {
    assert.doesNotMatch(form, /created_at|60000|10\s?min|canFull|partial refund only/i);
  });
  test(`${page}: the refund form offers "No stock" with the value the backend accepts`, () => {
    assert.match(form, /<option value="out_of_stock">No stock<\/option>/);
  });
}

test('orders.js: the amount starts at the order total and more than the total is still refused', () => {
  assert.match(FORMS['orders.js'], /max="\$\{total\}" value="\$\{total\}"/);
  assert.match(FORMS['orders.js'], /if \(amount > total\)/);
});
