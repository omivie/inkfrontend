'use strict';
// Admin rebuild, Dec 2026: 7 sections, child routes, tab strip. Reads sources as text.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ADMIN = path.join(__dirname, '..', 'inkcartridges', 'js', 'admin');
const APP = fs.readFileSync(path.join(ADMIN, 'app.js'), 'utf8');
const FILTERS = fs.readFileSync(path.join(ADMIN, 'filters.js'), 'utf8');

const navBlock = APP.slice(APP.indexOf('const NAV_ITEMS = ['), APP.indexOf('\n];', APP.indexOf('const NAV_ITEMS = [')));
const ITEMS = [...navBlock.matchAll(/\{\s*key:\s*'([^']+)'[^}]*\}/g)].map(m => ({
  key: m[1],
  parent: (m[0].match(/parent:\s*'([^']+)'/) || [])[1],
  owner: /ownerOnly:\s*true/.test(m[0]),
}));
const BY = new Map(ITEMS.map(i => [i.key, i]));

test('every NAV key has a page module', () => {
  assert.ok(ITEMS.length >= 30);
  for (const i of ITEMS) assert.ok(fs.existsSync(path.join(ADMIN, 'pages', `${i.key}.js`)), `pages/${i.key}.js missing`);
});

test('every parent names a head, and no head is itself a child', () => {
  for (const i of ITEMS.filter(x => x.parent)) {
    const p = BY.get(i.parent);
    assert.ok(p, `${i.key}: parent "${i.parent}" is not a NAV key`);
    assert.ok(!p.parent, `${i.key}: parent "${i.parent}" is itself a child`);
  }
});

test('an owner-only head has only owner-only children', () => {
  for (const i of ITEMS.filter(x => x.parent && !x.owner)) {
    assert.ok(!BY.get(i.parent).owner, `${i.key} is open to staff under owner-only ${i.parent}`);
  }
});

test('every ROUTE_REDIRECTS target resolves to a NAV key or EXTRA_OWNER_ROUTES entry', () => {
  const block = APP.slice(APP.indexOf('const ROUTE_REDIRECTS = {'), APP.indexOf('\n};', APP.indexOf('const ROUTE_REDIRECTS = {')));
  const extra = new Set([...APP.match(/EXTRA_OWNER_ROUTES\s*=\s*new Set\(\[([^\]]*)\]\)/)[1].matchAll(/'([^']+)'/g)].map(m => m[1]));
  const targets = [...block.matchAll(/^\s*'[^']+'\s*:\s*'([^']+)'/gm)].map(m => m[1].split('?')[0]);
  assert.ok(targets.length > 5);
  for (const t of targets) assert.ok(BY.has(t) || extra.has(t), `redirect target "${t}" is not a route`);
  assert.ok(!/'financial-health'\s*:/.test(block), 'financial-health is a real route now');
});

test('heads visible to staff are exactly dashboard, planner, orders, customers, products', () => {
  const heads = ITEMS.filter(i => !i.parent && !i.owner).map(i => i.key);
  assert.deepEqual(heads, ['dashboard', 'planner', 'orders', 'customers', 'products']);
});

test('sidebar skips children; badge ids use the child key', () => {
  assert.match(APP, /if \(item\.parent \|\| /);
  assert.match(APP, /id="nav-badge-\$\{esc\(b\.key\)\}"/);
});

test('navigate() hides the filter bar; setVisibleFilters shows it', () => {
  assert.match(APP.slice(APP.indexOf('async function navigate(')), /FilterState\.showBar\(false\)/);
  const fn = FILTERS.slice(FILTERS.indexOf('setVisibleFilters('));
  const body = fn.slice(0, fn.indexOf('\n  }'));
  // An empty list means "no filters": the bar stays hidden; null/non-empty shows it.
  assert.ok(body.includes('this.showBar(!(Array.isArray(keys) && keys.length === 0))'));
  assert.doesNotMatch(body, /this\.showBar\(true\)/);
});

test('owner-only badges are fetched only for owners; failure shows "?"', () => {
  assert.match(APP, /\(!i\.ownerOnly \|\| isOwner\)/);
  assert.match(APP, /Couldn't load count/);
});

// ---- Insights hub: 5 groups with sub-views (Dec 2026) ----
const TABS_SRC = fs.readFileSync(path.join(ADMIN, 'utils', 'analytics-tabs.js'), 'utf8');
const HUB_SRC = fs.readFileSync(path.join(ADMIN, 'pages', 'analytics.js'), 'utf8');
const tabEntries = [...TABS_SRC.matchAll(/\{ id: '([^']+)',\s*group: '([^']+)'/g)].map(m => ({ id: m[1], group: m[2] }));
const groupIds = [...TABS_SRC.slice(TABS_SRC.indexOf('export const ANALYTICS_GROUPS')).matchAll(/\{ id: '([^']+)'/g)].map(m => m[1]);

test('hub: health/pricing/market-intel left the manifest and are aliased to their routes', () => {
  for (const id of ['health', 'pricing', 'market-intel']) assert.ok(!tabEntries.some(t => t.id === id), `${id} still in manifest`);
  assert.match(HUB_SRC, /'health':\s*'financial-health'/);
  assert.match(HUB_SRC, /'pricing':\s*'cc-profit'/);
  assert.match(HUB_SRC, /'market-intel':\s*'cc-market-intel'/);
});

test('hub: every manifest tab has a group that exists in ANALYTICS_GROUPS', () => {
  assert.deepEqual(groupIds, ['sales', 'products', 'margins', 'customers', 'traffic']);
  assert.equal(tabEntries.length, (TABS_SRC.match(/\{ id: '/g) || []).length - groupIds.length);
  for (const t of tabEntries) assert.ok(groupIds.includes(t.group), `${t.id}: unknown group ${t.group}`);
});

test('demand-ranking / catalog-engagement are redirects to their hub tab, not nav items', () => {
  for (const k of ['demand-ranking', 'catalog-engagement']) {
    assert.ok(!BY.has(k));
    assert.match(APP, new RegExp(`'${k}':\\s*'analytics\\?tab=${k}'`));
    assert.ok(tabEntries.some(t => t.id === k && t.group === 'products'));
  }
});

// ---- Money-path guards found by the Dec 2026 verify ----
const API_SRC = fs.readFileSync(path.join(ADMIN, 'api.js'), 'utf8');
const PRICING_SRC = fs.readFileSync(path.join(ADMIN, 'pages', 'pricing.js'), 'utf8');
const QO_SRC = fs.readFileSync(path.join(ADMIN, 'pages', 'quick-order.js'), 'utf8');

test('matchPrice throws on an { ok:false } refusal — never a "Price matched" toast', () => {
  const fn = API_SRC.slice(API_SRC.indexOf('async matchPrice('), API_SRC.indexOf('// ---- Tech Monitoring'));
  assert.match(fn, /if \(!resp \|\| resp\.ok === false\) throw invoiceError\(resp/);
});

test('pricing previews that land after an edit never re-enable Apply', () => {
  assert.equal((PRICING_SRC.match(/if \(mine !== edits\) return;/g) || []).length, 2);
  assert.equal((PRICING_SRC.match(/addEventListener\('input', \(\) => \{ edits\+\+; previewed = null;/g) || []).length, 2);
});

test('pricing ?search= prefill is capped and only reaches the input value', () => {
  assert.match(PRICING_SRC, /get\('search'\) \|\| ''\)\.slice\(0, 100\)/);
  assert.match(PRICING_SRC, /\[data-f="search"\]'\)\.value = _filters\.search/);
});

test('quick-order ?new=1 drops the flag BEFORE opening the editor (reload never reopens)', () => {
  const i = QO_SRC.search(/\[\?&\]new=1/);
  assert.ok(i > 0);
  const seg = QO_SRC.slice(i, i + 300);
  assert.ok(seg.indexOf("replaceState(null, '', '#quick-order')") > -1 && seg.indexOf("replaceState(") < seg.indexOf('openEditor(freshDraft())'));
});
