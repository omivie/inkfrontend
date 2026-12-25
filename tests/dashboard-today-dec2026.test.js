/**
 * Dashboard → "Today" (2026-12-21). The owner sees what needs them first (to-do queue, 8 KPI
 * tiles, Performance overview, recent orders); staff get a working page from staff endpoints.
 * The money figures are untouched (ERR-394): only tiles moved/left, no number changed.
 *
 * Run: node --test tests/dashboard-today-dec2026.test.js
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const PAGES = path.join(__dirname, '..', 'inkcartridges', 'js', 'admin', 'pages');
const DASH = fs.readFileSync(path.join(PAGES, 'dashboard.js'), 'utf8');
const code = (s) => s.replace(/^\s*\/\/.*$/gm, '');

test('the page is titled Today; the route key stays dashboard', () => {
  assert.match(DASH, /title: 'Today',/);
  assert.match(DASH, /<h1>Today<\/h1>/);
  assert.doesNotMatch(DASH, /<h1>Dashboard<\/h1>/);
});

test('exactly 8 KPI tiles: profits stack with their margins, Owed with Overdue', () => {
  const body = DASH.slice(DASH.indexOf('const tiles = f ? ['), DASH.indexOf('] : [];', DASH.indexOf('const tiles = f ? [')));
  const chunks = body.split(/\n {4}\{ label: /).slice(1);
  const labels = chunks.map((c) => c.match(/^'([^']+)'/)[1]);
  assert.deepEqual(labels, ['Revenue', 'Gross Profit', 'Gross Margin', 'Net Profit', 'Net Margin', 'Orders',
    'Avg Order Value', 'Refund Rate', 'Owed to us', 'Overdue invoices', 'Out of Stock']);
  // A stackNext tile shares one grid cell with the tile after it.
  const cells = [];
  for (let i = 0; i < chunks.length; i++) {
    cells.push(labels[i]);
    if (/stackNext: true/.test(chunks[i])) i += 1;
  }
  assert.deepEqual(cells, ['Revenue', 'Gross Profit', 'Net Profit', 'Orders', 'Avg Order Value', 'Refund Rate', 'Owed to us', 'Out of Stock']);
  assert.match(DASH, /'<div class="admin-kpi-grid admin-kpi-grid--8">'/);
});

test('money is still read, never re-derived (ERR-394 / ERR-404)', () => {
  assert.match(DASH, /const m = dashboardMoney\(d\.dsum\);/);
  assert.match(DASH, /sub: unpaidBillsLine\(unpaid\)/);
  assert.match(DASH, /refundRatePct\(d\.refunds, f\.orders\.value\)/);
  assert.match(DASH, /fillPassThroughProfit\(\{/);
  assert.match(DASH, /atMost: f\.netProfit\.atMost/);
});

test('owner order: to-do queue, KPI strip, overview, recent orders', () => {
  const r = DASH.slice(DASH.indexOf('// Today, top to bottom'));
  const at = (s) => r.indexOf(s);
  assert.ok(at('renderAlertsSection(d)') > 0);
  assert.ok(at('renderAlertsSection(d)') < at('renderKpiStrip(d)'));
  assert.ok(at('renderKpiStrip(d)') < at('renderOverviewSection(d)'));
  assert.ok(at('renderOverviewSection(d)') < at('renderRecentOrdersCard(d.recentOrders)'));
});

test('the duplicated chart-row block is gone (Insights → Trends keeps it)', () => {
  const c = code(DASH);
  const ids = [...c.matchAll(/dash-c-[a-z-]+/g)].map((m) => m[0]);
  assert.deepEqual([...new Set(ids)], ['dash-c-overview']);
  for (const gone of ['chartCard(', 'row(\'', 'renderFunnelCard', 'renderTopProductsCard', 'renderFulfillmentCard',
    'drawRanked', 'drawSeries', 'drawShare', 'drawForecast', 'drawRevenueProfit',
    'AdminAPI.getCustomerStats(', 'AdminAPI.getBestSellers(', 'AdminAPI.getConversionFunnel(']) {
    assert.ok(!c.includes(gone), `${gone} left the dashboard`);
  }
});

test('to-do queue: a 0 card is hidden, a failed list is shown (never a 0)', () => {
  const todo = (count, html) => [count, html];
  // eslint-disable-next-line no-new-func
  const shownTodos = new Function(`return ${DASH.match(/const shownTodos = ([^;]+);/)[1]}`)();
  assert.deepEqual(shownTodos([todo(0, 'zero'), todo(null, 'failed'), todo(3, 'three')]), ['failed', 'three']);
  // every source that can fail has its failCard branch
  for (const t of ['Orders needing tracking', 'Sales missing a cost', 'Low-margin products', 'Zero-result searches', 'Products missing information']) {
    assert.match(DASH, new RegExp(`todo\\(null, failCard\\('${t}'`), t);
  }
  assert.match(DASH, /rows == null\s*\? todo\(null, failCard\(title, failWhy, span\)\)/);
});

// ---- staff ----
const staffBranch = DASH.slice(DASH.indexOf('  if (!isOwner) {\n    // Staff'), DASH.indexOf('    return;\n  }', DASH.indexOf('  if (!isOwner) {\n    // Staff')));
const STAFF_API = JSON.parse(DASH.match(/const STAFF_API = (\[[^\]]+\]);/)[1].replace(/'/g, '"'));

test('the staff whitelist is exactly what staff pages already call', () => {
  const staffPages = ['orders.js', 'tracking-requests.js', 'reviews.js'].map((f) => fs.readFileSync(path.join(PAGES, f), 'utf8')).join('\n');
  for (const m of STAFF_API) assert.ok(staffPages.includes(`AdminAPI.${m}(`), `${m} is called on a staff page`);
});

test('the staff branch calls only whitelisted methods, never getDashboardSummary', () => {
  assert.ok(staffBranch.length > 100, 'staff branch found');
  const calls = [...staffBranch.matchAll(/AdminAPI\.([a-zA-Z.]+)\(/g)].map((m) => m[1]);
  assert.ok(calls.length >= 3);
  for (const c of calls) assert.ok(STAFF_API.includes(c), `${c} is not on the staff whitelist`);
  assert.doesNotMatch(staffBranch, /getDashboardSummary/);
  // it returns before the owner fan-out
  assert.ok(DASH.indexOf('// Staff "Today"') < DASH.indexOf('AdminAPI.getDashboardSummary('));
});

test('staff page shows no money, links each card to its page', () => {
  const staffRender = DASH.slice(DASH.indexOf('// No money anywhere on the staff page'), DASH.indexOf('// ---------- KPI band'));
  assert.doesNotMatch(staffRender, /formatPrice|money\(|\.total\b(?!\s*\?\?)|dashboardMoney/);
  for (const href of ["'orders'", "'tracking-requests'", "'customers?tab=reviews'"]) assert.ok(staffRender.includes(href), href);
  assert.doesNotMatch(DASH, /Owner access required/);
});
