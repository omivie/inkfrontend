/**
 * Orders list — an invoiced sale's Profit comes from the INVOICE (ERR-411, 2026-11-30)
 * ===================================================================================
 *
 * The backend's shadow order for an invoice carries only the lines with a product, qty > 0 and a
 * line total ≥ 0 (`sync_invoice_shadow_order`). A credit, a return or a swap's returned item never
 * becomes an order item. So the column, which recomputed profit from the order items, showed
 * INV-3296 (4 toners + a −$958 credit) at +$111.36 while the invoice lost $836.21 — and the
 * November column summed to ~$1,266 against a dashboard net of −$811.53.
 *
 * The fix reads the invoice list's own `total_incl_gst` and `cost_excl_gst` (the backend's, with
 * returned goods put back, mig 235/236): revenue ex GST − cost − supplier freight. These fixtures
 * are the live INV-3296 numbers measured 2026-11-30.
 */

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ADMIN = path.resolve(__dirname, '..', 'inkcartridges', 'js', 'admin');
const read = (...p) => fs.readFileSync(path.join(ADMIN, ...p), 'utf8');

function stripEsm(src) {
  const exposed = new Set();
  let s = src.replace(/^\s*import\s+[^;]+;\s*$/gm, '').replace(/export\s+\{[^}]*\}\s*;?/g, '');
  s = s.replace(/export\s+(const|let|var|function|class)\s+([A-Za-z0-9_$]+)/gm, (_m, kw, id) => { exposed.add(id); return `${kw} ${id}`; });
  return '(function(){\n' + s + '\n;' + [...exposed].map((id) => `try { globalThis.${id} = ${id}; } catch(_) {}`).join('\n') + '\n})();';
}
const sandbox = { console, Math, Number, Object, Array, String, Boolean, JSON, Error, RegExp, Set, Map, Infinity };
sandbox.globalThis = sandbox;
const ctx = vm.createContext(sandbox);
for (const f of ['profitability.js', 'sourcing.js', 'supplier-freight.js', 'order-profit.js']) {
  vm.runInContext(stripEsm(read('utils', f)), ctx, { filename: f });
}
const { orderProfitFromDetail, invoiceOrderProfit, invoicesByOrderNumber, PROFIT_STATE } = sandbox;

// The shadow order of INV-3296: the four toners only — the −$958 credit is not an item.
const shadow = () => ({
  id: 'o-3296', order_number: 'INV-3296', status: 'paid', payment_method: 'invoice', total_amount: 155.71,
  items: [
    { sku: 'G312AC', sell_price: 292.8, qty: 1, supplier_cost_snapshot: 261.48 },
    { sku: 'G312AY', sell_price: 292.8, qty: 1, supplier_cost_snapshot: 261.48 },
    { sku: 'G312AM', sell_price: 292.8, qty: 1, supplier_cost_snapshot: 261.48 },
    { sku: 'G206XC', sell_price: 215, qty: 1, supplier_cost_snapshot: 187.17 },
  ],
});
const invoiceRow = (over = {}) => ({ invoice_number: 3296, total_incl_gst: 155.71, cost_excl_gst: 971.61, profit_excl_gst: -836.21, ...over });

test('negative control: the shadow order alone over-states INV-3296 (the bug)', () => {
  const r = orderProfitFromDetail(shadow());
  assert.equal(r.state, PROFIT_STATE.OK);
  assert.ok(r.netProfit > 100, `shadow figure ${r.netProfit} — the credit line is invisible to it`);
});

test('INV-3296 reads the invoice: 155.71/1.15 − 971.61 = −836.21', () => {
  const r = invoiceOrderProfit(shadow(), invoiceRow());
  assert.equal(r.state, PROFIT_STATE.OK);
  assert.equal(r.invoiceSource, true);
  assert.equal(r.isInvoice, true);
  assert.equal(r.netProfit, -836.21);
  assert.ok(r.netMarginPct < 0);
});

test('after the return is put back (cost 971.61 − 958 = 13.61) it reads +121.79', () => {
  assert.equal(invoiceOrderProfit(shadow(), invoiceRow({ cost_excl_gst: 13.61 })).netProfit, 121.79);
});

test('supplier freight on the shadow order still comes off', () => {
  const withFreight = { ...shadow(), supplier_freight: {
    applies: true, amount_incl_gst: 11.5, gst_component: 1.5, complete: true, unpriced_consignments: 0,
    consignments: [{ supplier: 'DSNZ', billed: true, reason: 'always_billed', amount_incl_gst: 11.5 }],
  } };
  const r = invoiceOrderProfit(withFreight, invoiceRow());
  assert.equal(r.supplierFreightApplies, true);
  assert.equal(r.netProfit, -846.21);
});

test('missing invoice or missing cost is UNKNOWN with a reason — never the shadow figure, never $0', () => {
  const gone = invoiceOrderProfit(shadow(), null);
  assert.equal(gone.state, PROFIT_STATE.UNKNOWN);
  assert.equal(gone.netProfit, null);
  assert.match(gone.invoiceUnknownReason, /not \$0/);
  const uncosted = invoiceOrderProfit(shadow(), invoiceRow({ cost_excl_gst: null, profit_excl_gst: null }));
  assert.equal(uncosted.state, PROFIT_STATE.UNKNOWN);
  assert.match(uncosted.invoiceUnknownReason, /INV-3296/);
});

test('a product-less invoice (no shadow items) still gets the invoice figure', () => {
  const r = invoiceOrderProfit({ ...shadow(), items: [] }, invoiceRow({ total_incl_gst: 98.34, cost_excl_gst: 85.51 }));
  assert.equal(r.state, PROFIT_STATE.OK);
  assert.equal(r.netProfit, 0);
});

test('a cancelled (void) invoice order stays CANCELLED', () => {
  assert.equal(invoiceOrderProfit({ ...shadow(), status: 'cancelled' }, invoiceRow()).state, PROFIT_STATE.CANCELLED);
});

test('invoicesByOrderNumber keys by INV-<n>', () => {
  const m = invoicesByOrderNumber([invoiceRow(), { invoice_number: 3289 }, null]);
  assert.equal(m.get('INV-3296').cost_excl_gst, 971.61);
  assert.ok(m.has('INV-3289'));
  assert.equal(m.size, 2);
});

test('orders.js: invoice rows go through profitFor → invoiceOrderProfit (list and modal)', () => {
  const src = read('pages', 'orders.js');
  assert.match(src, /_profitCache\.set\(row\.id, ok \? profitFor\(res\.value\)/);
  assert.match(src, /isInvoiceOrder\(order\)\s*\n?\s*\? invoiceOrderProfit\(order/);
  assert.match(src, /if \(info\.invoiceUnknownReason\)/);
  assert.match(src, /has credit or return lines this order copy does not list/);
  // a failed page of the list makes the whole map null — never a partial "not found"
  assert.match(src, /if \(!Array\.isArray\(list\)\) return null;/);
});

test('invoices.js round-trips return_to_stock (a re-save never resets it)', () => {
  const src = read('pages', 'invoices.js');
  assert.match(src, /returnTo: l\.return_to \?\? \(l\.return_to_stock === true \? 'stock' : null\)/);
  assert.match(src, /return_to_stock: isReturnLine\(l\)/);
});

// ─── Phase B: the editor's return / swap math equals the backend's (ERR-411) ─────────────────
const mathCtx = vm.createContext({ console, Math, Number, Object, Array, String, Boolean, JSON, Error, RegExp, Set, Map, Infinity, Intl });
mathCtx.globalThis = mathCtx;
for (const f of ['profitability.js', 'invoice-math.js']) vm.runInContext(stripEsm(read('utils', f)), mathCtx, { filename: f });
const { computeInvoiceCogs, computeInvoiceProfit, lineSupplierCost, isReturnLine, normalizeInvoice } = mathCtx;

const toner = (code, sell, cost) => ({ code, description: code, qty: 1, unitCost: sell, supplierCost: cost, costSource: 'auto' });
const INV3296 = (credit) => ({ freight: 0, lines: [
  toner('G312AC', 292.8, 261.48), toner('G312AY', 292.8, 261.48), toner('G312AM', 292.8, 261.48), toner('G206XC', 215, 187.17),
  credit,
] });

test('INV-3296 as saved today (plain credit) — the editor agrees with the list: −836.21', () => {
  const plainCredit = { code: '', description: 'HP 72 credit for 7 X #72', qty: 1, unitCost: -958, supplierCost: 0, costSource: 'auto' };
  assert.equal(computeInvoiceProfit(INV3296(plainCredit)), -836.21);
});

test('INV-3296 with the credit as a RETURN (supplier gave the same $958 back) — +121.79', () => {
  const ret = { code: 'G72BK', description: 'HP 72 — 7 cartridges returned', qty: 1, unitCost: -958, supplierCost: 958, costSource: 'manual', returnTo: 'stock' };
  assert.equal(isReturnLine(ret), true);
  assert.equal(lineSupplierCost(ret), 958, 'the credit-line-costs-0 rule must not erase what comes back');
  assert.equal(computeInvoiceCogs(INV3296(ret)).costExGst, 13.61);
  assert.equal(computeInvoiceProfit(INV3296(ret)), 121.79);
});

test('a SWAP (INV-3289 shape): 2 drums sold, 2 returned to the supplier at cost — profit is the difference', () => {
  const d = { freight: 0, lines: [
    { code: 'GDR3605BK', description: 'DR3605', qty: 2, unitCost: 244.57, supplierCost: 188.3, costSource: 'auto' },
    { code: 'GDR2225BK', description: 'DR2225 returned', qty: 2, unitCost: -198.12, supplierCost: 160, costSource: 'auto', returnTo: 'stock' },
  ] };
  // revenue 489.14 − 396.24 = 92.90; cost 376.60 − 320 = 56.60 ⇒ 36.30
  assert.equal(computeInvoiceProfit(d), 36.3);
  // same line NOT marked as a return: the backend ignores a credit line's cost ⇒ the old loss
  d.lines[1].returnTo = null;
  assert.equal(computeInvoiceProfit(d), -283.7);
});

test('a return with no figure in the cost box is UNKNOWN in the editor (the server uses cost_price on save)', () => {
  const r = computeInvoiceCogs({ lines: [{ code: 'GDR2225BK', description: 'x', qty: 2, unitCost: -198.12, supplierCost: null, costSource: 'auto', returnTo: 'stock' }] });
  assert.equal(r.allKnown, false);
  assert.equal(r.unknownReturns, 1);
});

test('normalizeInvoice reads return_to_stock off a SAVED record', () => {
  const n = normalizeInvoice({ line_items: [
    { product_code: 'A', quantity: 1, unit_cost_excl_gst: 100, supplier_cost_excl_gst: 60 },
    { product_code: 'B', quantity: 1, unit_cost_excl_gst: -50, supplier_cost_excl_gst: 30, return_to_stock: true },
  ] });
  assert.equal(n.costExGst, 30);
  assert.equal(n.profit, 20);
});

test('invoices.js: Return / swap button, the tick, the three server refusals, and the checks before save', () => {
  const src = read('pages', 'invoices.js');
  assert.match(src, /data-form-action="add-return"/);
  assert.match(src, /act === 'add-return'\) \{ addReturnLine\(\); \}/);
  assert.match(src, /data-lfield="returnTo"/);
  for (const code of ['CREDIT_RETURN_UNKNOWN_PRODUCT', 'CREDIT_RETURN_LINE_INVALID', 'CREDIT_RETURN_SOURCE_LINKED']) {
    assert.ok(src.includes(`err?.code === '${code}'`), code);
  }
  assert.match(src, /a returned item needs its product code/);
  assert.match(src, /a return needs a whole quantity above 0/);
  assert.match(src, /this invoice is linked to an order, so a return can’t be recorded/);
  // a return's credit is never re-priced by the volume ladder
  assert.match(src, /priceSource: isRet \? PRICE_MANUAL : PRICE_AUTO/);
});
