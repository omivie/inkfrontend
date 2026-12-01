const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const css = fs.readFileSync(path.join(__dirname, '../inkcartridges/css/admin.css'), 'utf8');
const table = fs.readFileSync(path.join(__dirname, '../inkcartridges/js/admin/components/table.js'), 'utf8');

test('light theme --text-muted meets 4.5:1', () => {
  assert.match(css, /--text-muted: #6b7280;\n  --overlay: rgba\(0,0,0,0\.35\)/);
});
test('copy-name-btn hidden only where hover exists', () => {
  assert.match(css, /@media \(hover: hover\) \{ \.admin-table \.copy-name-btn \{ opacity: 0; \} \}/);
});
test('admin-pc-rename keeps a focus-visible indicator', () => {
  assert.match(css, /\.admin-pc-rename:focus-visible \{[^}]*box-shadow/);
});
test('table has opt-in error state with role=alert', () => {
  assert.match(table, /admin-empty admin-empty--error" role="alert"/);
  assert.match(table, /setError\(message, onRetry\)/);
});
test('orders/products/customers show a failed load as an error, not "No data found"', () => {
  for (const [page, loader] of [['orders', 'loadOrders'], ['products', 'loadProducts'], ['customers', 'loadCustomers']]) {
    const src = fs.readFileSync(path.join(__dirname, `../inkcartridges/js/admin/pages/${page}.js`), 'utf8');
    assert.match(src, new RegExp(`_table\\.setError\\('Could not load ${page}\\.', \\(\\) => ${loader}\\(\\)\\)`), page);
  }
});
test('admin sidebar rows and back button are 44px on touch screens', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'inkcartridges', 'css', 'admin.css'), 'utf8');
  assert.match(css, /@media \(pointer: coarse\) \{\n  \.admin-nav-item, \.admin-nav-group__toggle, \.admin-sidebar__brand \{ min-height: 44px; \}\n  \.admin-sidebar__back-btn \{ width: 44px; height: 44px; \}/);
});

test('admin controls are 44px on touch, checkboxes 24px, desktop untouched', () => {
  const block = css.slice(css.indexOf('/* UI audit Dec 2026: admin controls on touch screens'));
  assert.match(block, /^\/\*[\s\S]*?\*\/\n@media \(pointer: coarse\) \{/);
  // The period filter bar lives outside .admin-main (Dec 2026 re-sweep: still 24px).
  assert.match(block, /\.admin-filters \.admin-filter-btn,\n  \.admin-main \.admin-filter-btn,\n  \.admin-main \.admin-pill \{ min-width: 44px; min-height: 44px; \}/);
  for (const sel of ['admin-btn--sm', 'admin-tab', 'pc-chip', 'cc2-overview-card__link', 'admin-alert-card__item', 'admin-alert-card__toggle', 'admin-segmented__btn', 'admin-pagination__btn', 'admin-analytics-tab']) {
    assert.match(block, new RegExp(`\\.admin-main \\.${sel}(,\\n| \\{ min-height: 44px)`), sel);
  }
  assert.match(block, /\.planner-col__add \{ min-width: 44px; min-height: 44px; \}/);
  assert.match(block, /\.admin-main input\[type="checkbox"\]:not\(\.admin-toggle input, \.inv-paid input\) \{ width: 24px; height: 24px; \}/);
});
