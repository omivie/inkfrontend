/**
 * dashboard-pass-through-freight-nov2026.test.js — ERR-404
 *
 * Owner rule 2026-11-29: an invoice with no product lines (freight passed straight through)
 * makes $0 profit. The backend sends a NULL profit bucket for it (outbox 11-26 §7), which ended
 * the All-time cumulative profit + total-cost lines at 28 Aug. `fillPassThroughProfit` fills that
 * bucket from dashboard-summary's series minus the invoice's own cost.
 *
 * Numbers are the live 2026-08-28 bucket, measured READ-ONLY 2026-11-29:
 *   bundle gross/net null; summary gross 188.28, net 97.99; INV-3275 cost_excl_gst 85.51.
 *
 * Run with: node --test tests/dashboard-pass-through-freight-nov2026.test.js
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const SRC = fs.readFileSync(path.join(__dirname, '..', 'inkcartridges', 'js', 'admin', 'utils', 'dash-charts.js'), 'utf8');

// Lift the REAL shipped declarations (the module imports browser code, so it can't load whole).
function lift(name) {
  const m = SRC.match(new RegExp(`\\n(?:export )?(?:const ${name} =|function ${name}\\()`));
  assert.ok(m, `${name} not found in dash-charts.js — renamed?`);
  const start = m.index + 1;
  // Body brace = the first `) {` / `) => {` (a destructured parameter list opens with `{` too).
  const body = /\)\s*(?:=>\s*)?\{/.exec(SRC.slice(start));
  let i = start + body.index + body[0].length - 1, depth = 0;
  for (; i < SRC.length; i++) {
    if (SRC[i] === '{') depth++;
    else if (SRC[i] === '}' && --depth === 0) break;
  }
  return SRC.slice(start, i + 1).replace(/^export /, '') + (SRC[i + 1] === ';' ? ';' : '');
}
const fill = new Function(
  [lift('numOrNull'), lift('resolveList'), lift('fillPassThroughProfit')].join('\n') + '\nreturn fillPassThroughProfit;')();

const bundleGross = () => ({ series: [
  { bucket_start: '2026-08-27', gross_profit: 78.25 },
  { bucket_start: '2026-08-28', gross_profit: null },
  { bucket_start: '2026-08-29', gross_profit: 52.88 },
] });
const bundleNet = () => ({ series: [
  { bucket_start: '2026-08-27', net_profit: -253.56 },
  { bucket_start: '2026-08-28', net_profit: null, stripe_fees: 8.43 },
  { bucket_start: '2026-08-29', net_profit: 30.46 },
] });
const dsum = (over = {}) => ({
  date_range: { granularity: 'day' },
  current: { cogs_unknown_orders: [{ order_id: 'c103', order_number: 'INV-3275', skus: [] }] },
  series: [
    { bucket_start: '2026-08-27', gross_profit: 78.25, net_profit: -253.56 },
    { bucket_start: '2026-08-28', gross_profit: 188.28, net_profit: 97.99 },
    { bucket_start: '2026-08-29', gross_profit: 52.88, net_profit: 30.46 },
  ],
  ...over,
});
const invoices = [{ invoice_number: 3275, issue_date: '2026-08-28', cost_excl_gst: 85.51 }];
const args = (over = {}) => ({
  sGrossProfit: bundleGross(), sNetProfit: bundleNet(), dsum: dsum(), invoiceRows: invoices,
  emptyOrderIds: new Set(['c103']), grain: 'day', ...over,
});
const at = (payload, key) => payload.series.find(r => r.bucket_start === '2026-08-28')[key];

test('pass-through invoice bucket = summary figure minus its own cost (INV-3275 → $0 profit)', () => {
  const r = fill(args());
  assert.equal(at(r.sGrossProfit, 'gross_profit'), 102.77);   // 188.28 − 85.51
  assert.equal(at(r.sNetProfit, 'net_profit'), 12.48);        // 97.99 − 85.51
  assert.equal(at(r.sNetProfit, 'stripe_fees'), 8.43);        // rest of the row kept
  assert.deepEqual(r.fills, [{ bucket: '2026-08-28', cost: 85.51, invoices: ['INV-3275'] }]);
  // Other buckets untouched; inputs not mutated.
  assert.equal(r.sNetProfit.series[0].net_profit, -253.56);
});

test('backend already counts the cost (bucket not null) ⇒ no fill, never subtracted twice', () => {
  const net = bundleNet(); net.series[1].net_profit = 12.48;
  const gross = bundleGross(); gross.series[1].gross_profit = 102.77;
  const r = fill(args({ sNetProfit: net, sGrossProfit: gross }));
  assert.equal(at(r.sNetProfit, 'net_profit'), 12.48);
  assert.equal(at(r.sGrossProfit, 'gross_profit'), 102.77);
  assert.deepEqual(r.fills, []);
});

test('all or nothing: any uncosted order that is not a measured-empty invoice keeps the gap', () => {
  const cases = {
    'shadow order not measured empty': args({ emptyOrderIds: new Set() }),
    'invoice not in list': args({ invoiceRows: [] }),
    'invoice cost unknown': args({ invoiceRows: [{ ...invoices[0], cost_excl_gst: null }] }),
    'has missing-cost SKUs': args({ dsum: dsum({ current: { cogs_unknown_orders: [{ order_id: 'c103', order_number: 'INV-3275', skus: ['ABC'] }] } }) }),
    'second order is a web sale': args({ dsum: dsum({ current: { cogs_unknown_orders: [
      { order_id: 'c103', order_number: 'INV-3275', skus: [] }, { order_id: 'w1', order_number: '2026082801', skus: ['X'] }] } }) }),
    'different grain': args({ grain: 'week' }),
    'invoice list failed (null)': args({ invoiceRows: null }),
  };
  for (const [name, a] of Object.entries(cases)) {
    const r = fill(a);
    assert.equal(at(r.sNetProfit, 'net_profit'), null, name);
    assert.equal(at(r.sGrossProfit, 'gross_profit'), null, name);
    assert.deepEqual(r.fills, [], name);
  }
});

test('wiring: dashboard measures the shadow order and the card names the assumption', () => {
  const dash = fs.readFileSync(path.join(__dirname, '..', 'inkcartridges', 'js', 'admin', 'pages', 'dashboard.js'), 'utf8');
  assert.match(dash, /AdminAPI\.getOrder\(o\.order_id, signal\)/);
  assert.match(dash, /ord\.items\.length === 0/);
  assert.match(dash, /profitFills: passThrough\.fills/);
  assert.match(SRC, /renderOverviewNotes\(plan, drift, opexLabel, hasBackendOpex, trafficMissing, fills\)/);
  assert.match(SRC, /checkNetDrift\(plan, kpiNet == null \? null : kpiNet - filledCost/);
});
