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

/** Import the real AdminAPI on a fake window.API that answers `reply` to everything. */
async function adminApi(reply) {
  const answer = async () => reply;
  globalThis.window = { API: { get: answer, post: answer, put: answer, delete: answer } };
  globalThis.DebugLog ??= { log() {}, warn() {}, error() {}, info() {} };
  return (await import('file://' + path.join(__dirname, '../inkcartridges/js/admin/api.js'))).AdminAPI;
}

test('a refund that the backend refuses is an error, never a success', async () => {
  const refusal = { ok: false, error: { code: 'REFUND_EXCEEDS_ORDER_TOTAL', message: 'More than the order total' } };
  const calls = [['createRefund', 'o1', {}], ['updateRefundStatus', 'r1', 'processed'], ['deleteRefund', 'r1']];
  for (const [name, ...args] of calls) {
    const refused = await adminApi(refusal);
    await assert.rejects(() => refused[name](...args), /More than the order total/, name);
    const accepted = await adminApi({ ok: true, data: { id: 'r1' } });
    assert.deepEqual(await accepted[name](...args), { id: 'r1' }, name);
  }
});

test('the refund list keeps the full count, so page 2 can be opened', async () => {
  const api = await adminApi({ ok: true, data: { refunds: [{ id: 'r1' }] }, meta: { total: 45, page: 1, limit: 20 } });
  const list = await api.getRefunds({}, 1, 20);
  assert.equal(list.refunds.length, 1);
  assert.equal(list.pagination.total, 45);
  assert.equal(await (await adminApi({ ok: false, error: { message: 'down' } })).getRefunds({}, 1, 20), null);
});

test('refunds.js: a failed load is shown as an error, and a new refund goes to page 1', () => {
  const load = between(read('refunds.js'), 'async function loadRefunds(', 'function renderContent(');
  assert.match(load, /if \(!data\) \{[^}]*setError\([^}]*return;/);
  assert.match(FORMS['refunds.js'], /_page = 1;[^\n]*\n\s*loadRefunds\(\);/);
});
