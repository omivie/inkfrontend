'use strict';
// ERR-427: our own stock sells first at a lower price, for the units we hold.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const JS = path.join(__dirname, '../inkcartridges/js');
const read = (f) => fs.readFileSync(path.join(JS, f), 'utf8');
const { SaleOffer } = require(path.join(JS, 'utils.js'));

const product = (sale, extra) => ({ retail_price: 10, stock_quantity: 4, sale, ...extra });
const live = { price: 5, remaining: 3, normal_price: 10, ends_at: null };

test('read: only a live offer below the normal price counts', () => {
  assert.deepEqual(SaleOffer.read(product(live)), { price: 5, remaining: 3, normal: 10 });
  assert.equal(SaleOffer.read(product(null)), null);
  assert.equal(SaleOffer.read(product({ ...live, remaining: 0 })), null);
  assert.equal(SaleOffer.read(product({ ...live, price: 10 })), null);
  assert.equal(SaleOffer.read(product({ ...live, ends_at: '2020-01-01T00:00:00Z' })), null, 'a cached row can outlive the sale');
  // Ribbon payloads use sale_price for the normal retail price.
  assert.equal(SaleOffer.read({ retail_price: 10, sale_price: 5 }), null);
});

test('stockOf: our units come on top of supplier stock, unknown stays unknown', () => {
  assert.equal(SaleOffer.stockOf(product(live)), 7);
  assert.equal(SaleOffer.stockOf(product(null)), 4);
  assert.equal(SaleOffer.stockOf(product(live, { stock_quantity: null })), null);
});

test('split: the first 3 at the sale price, the 4th at the normal price', () => {
  const offer = SaleOffer.read(product(live));
  const flat = () => 10;
  assert.deepEqual(SaleOffer.split(offer, 1, flat), { saleUnits: 1, normalUnits: 0, normalUnit: 10 });
  assert.deepEqual(SaleOffer.split(offer, 3, flat), { saleUnits: 3, normalUnits: 0, normalUnit: 10 });
  assert.deepEqual(SaleOffer.split(offer, 4, flat), { saleUnits: 3, normalUnits: 1, normalUnit: 10 });
});

test('split: null when the bulk price for the whole line is cheaper, or a price is unknown', () => {
  const offer = SaleOffer.read(product({ ...live, price: 9.5 }));
  const bulk = (n) => (n >= 10 ? 8 : 10);
  assert.equal(SaleOffer.split(offer, 10, bulk), null);
  assert.ok(SaleOffer.split(offer, 3, bulk));
  assert.equal(SaleOffer.split(offer, 1, () => undefined), null);
});

test('product page: visible price, note and bulk ladder follow the split', () => {
  const src = read('product-detail-page.js');
  const lift = (name) => {
    const at = src.indexOf('\n        ' + name + '(') + 1;
    assert.ok(at > 0, name + ' not found');
    return src.slice(at, src.indexOf('\n        },', at) + 11);
  };
  const els = {};
  for (const id of ['product-price', 'product-sale-line', 'product-price-was', 'volume-pricing', 'sticky-atc-price', 'qty-input']) {
    els[id] = { textContent: '', hidden: false, dataset: {}, childElementCount: 1, value: '1', setAttribute() {} };
  }
  const ctx = {
    SaleOffer,
    formatPrice: (n) => '$' + Number(n).toFixed(2),
    document: { getElementById: (id) => els[id] || null },
  };
  vm.createContext(ctx);
  vm.runInContext('globalThis.P = {' + ['_normalUnitAt', '_saleSplit', 'syncSale'].map(lift).join('\n') + '};', ctx);
  Object.assign(ctx.P, { product: product(live), _unitPrice: 10 });

  ctx.P.syncSale();
  assert.equal(els['product-price'].textContent, '$5.00');
  assert.equal(els['product-price-was'].textContent, '$10.00');
  assert.match(els['product-sale-line'].textContent, /\$5\.00 each for the first 3\. After that \$10\.00 each/);
  assert.equal(els['volume-pricing'].hidden, true);

  els['qty-input'].value = '4';
  ctx.P.syncSale();
  assert.equal(els['product-price'].textContent, '$10.00', 'never the sale price for a mixed line');
  assert.equal(els['product-price-was'].hidden, true);
  assert.match(els['product-sale-line'].textContent, /You get 3 at \$5\.00 each and 1 at \$10\.00 each/);
});

test('both card renderers show the sale; bulk lines skip a sale card', () => {
  for (const f of ['products.js', 'shop-page.js']) {
    const src = read(f);
    assert.match(src, /SaleOffer\.read\(product\)/, f);
    assert.match(src, /product-card__sale-left/, f);
  }
  assert.match(read('business.js'), /!card\.querySelector\('\.product-card__sale-left'\)/);
});

test('order rows: the sale saving is not printed under the coupon name', () => {
  const ctx = { window: {}, console };
  vm.createContext(ctx);
  vm.runInContext(read('order-totals.js') + '\n;globalThis.OT = typeof OrderTotals !== "undefined" ? OrderTotals : window.OrderTotals;', ctx);
  const o = ctx.OT.normalise({ subtotal: 40, shipping_fee: 0, total: 21, discount_amount: 19, sale_discount_amount: 15, coupon_code: 'X' });
  assert.equal(o.saleDiscount, 15);
  assert.equal(o.otherDiscount, 4);
  assert.equal(ctx.OT.normalise(o).saleDiscount, 15, 'survives a second pass');
});

test('China stock page: lines parse, and one rate shares the shipping by price', () => {
  const src = read('admin/pages/china-stock.js')
    .replace(/^import .*$/gm, '').replace('export default {', 'const page = {').replace(/^export function/gm, 'function');
  const ctx = { GST_INCL: 'incl. GST', GST_EXCL: 'excl. GST', window: { addEventListener() {} } };
  vm.createContext(ctx);
  vm.runInContext(src + '\nglobalThis.T = { parseLines, costRate };', ctx);
  const { lines, missing, errors } = ctx.T.parseLines('A1\t5\t2.00\n\n✓ B2, 10, $4.00\nbad line\na1 1 1\nC3 ? 6\nD4 2\nE5\nF6 2.5\nG7 1 0');
  assert.equal(missing.map(m => `${m.sku}:${m.what}`).join(), 'C3:quantity,D4:price,E5:quantity and price');
  assert.equal(lines.length, 2);
  assert.equal(lines[1].done, true);
  assert.equal(errors.length, 4, 'a broken line, a repeated SKU, half a unit and a price of 0');
  // Goods 50, paid 100: each 1.00 of goods costs 2.00, so A1 is 4.00 and B2 is 8.00.
  const { goods, rate } = ctx.T.costRate(lines, 100);
  assert.equal(goods, 50);
  assert.equal(lines.reduce((s, l) => s + l.qty * l.unit_cost * rate, 0), 100, 'every dollar paid lands on a unit');
});

test('China stock is owner-only, and adding units needs a confirm', () => {
  assert.match(read('admin/app.js'), /key: 'china-stock'[^}]*ownerOnly: true/);
  const page = read('admin/pages/china-stock.js');
  assert.match(page, /addEventListener\('click', confirmApply\)/);
  assert.match(page, /look at the list below\. Delete the /);
});

test('when the sale shrinks, the cart repaints with the new prices, not only the message', () => {
  // loadFromServer() adopts the server's figures and does not repaint.
  assert.match(read('cart.js'), /if \(result\.saleChanged\) \{\s*self\._prevalidated = null;\s*await self\.loadFromServer\(\);\s*self\.updateUI\(\);/);
  assert.match(read('cart-wallet.js'), /await Cart\.loadFromServer\(\); Cart\.updateUI\(\);/);
});

// ═══ The admin page with a fake document ═══════════════════════════════════
const tick = () => new Promise((r) => setImmediate(r));

function chinaPage(api) {
  const src = read('admin/pages/china-stock.js')
    .replace(/^import .*$/gm, '').replace('export default {', 'const page = {').replace(/^export function/gm, 'function');
  const store = {};
  const toasts = [];
  const ctx = {
    GST_INCL: 'incl. GST', GST_EXCL: 'excl. GST', gstSub: () => '', console,
    esc: String,
    Toast: { warning: (m) => toasts.push(m), error: (m) => toasts.push(m), success: (m) => toasts.push(m), info: (m) => toasts.push(m) },
    Modal: { confirm: (o) => { ctx.confirmed = o; } },
    AdminAPI: api,
    localStorage: { getItem: (k) => store[k] ?? null, setItem: (k, v) => { store[k] = v; } },
    setTimeout: (f, ms) => setTimeout(f, ms).unref(), clearTimeout,
    window: { addEventListener: (type, f) => { ctx.on = { ...ctx.on, [type]: f }; } },
  };
  vm.createContext(ctx);
  vm.runInContext(src + `
    loadPools = async () => {};
    _owner = 'me';
    globalThis.T = { apply, rowHtml, paintRoom, runPreview, confirmApply, changePool, page, saveDraft, syncDraft, setDone, parseLines, loadDraft,
      draft: () => _draft,
      set(o) { if (o.draft) _draft = o.draft; if ('container' in o) _container = o.container; if (o.rows) _rows = o.rows; if (o.lines) _lines = o.lines; },
      rows: () => _rows, busy: () => _busy };`, ctx);
  const open = (values = {}) => {
    const els = {};
    const container = { querySelector: (sel) => (els[sel] = els[sel] || { value: '', innerHTML: '', textContent: '', style: {}, disabled: false, addEventListener() {}, querySelectorAll: () => [] }), querySelectorAll: () => [] };
    for (const [id, value] of Object.entries(values)) container.querySelector('#' + id).value = value;
    return { container, els };
  };
  return { T: ctx.T, ctx, store, toasts, open };
}
/** The admin's account: one saved object that several devices share. */
function account(row = {}) {
  return {
    row, down: false, who: 'me',
    _uiPrefsAccountId() { return this.who; },
    fetchUiPrefs() { return this.down ? Promise.reject(new Error('down')) : Promise.resolve(structuredClone(this.row)); },
    setUiPref(key, value) { if (this.down) return Promise.resolve(false); this.row[key] = structuredClone(value); return Promise.resolve(true); },
  };
}
const PREF = 'chinaStock.draft';
const fakeRow = () => { const cell = { innerHTML: '', textContent: '', className: '' }; return { querySelector: () => cell, querySelectorAll: () => [], classList: { add() {} } }; };

test('China stock: a held product starts unticked at its own price, and says the total', () => {
  const { T } = chinaPage({});
  const line = { sku: 'A1', qty: 5, unit_cost: 2, done: false };
  T.set({ lines: [line] });
  const row = { sku: 'A1', product_id: 'p1', name: 'A', flags: [], suggested_sale_price: 20, retail_price: 40, break_even: 10, landed_cost_ex_gst: 5, pool_remaining: 0, pool_price: null };
  assert.match(T.rowHtml(row, 0), /data-pick[^>]* checked/);
  const held = T.rowHtml({ ...row, pool_remaining: 7, pool_price: 18 }, 0);
  assert.doesNotMatch(held, /data-pick[^>]* checked/);
  assert.match(held, /Tick only to add 5 more: 12 in total/);
  assert.match(held, /value="18\.00"/);
});

test('China stock: a row shows the China price and the usual supplier price, and as many cells as headers', () => {
  const { T } = chinaPage({});
  T.set({ lines: [{ sku: 'A1', qty: 5, unit_cost: 2, done: false }] });
  const row = { sku: 'A1', product_id: 'p1', name: 'A', flags: [], suggested_sale_price: 20, retail_price: 40, break_even: 10, landed_cost_ex_gst: 5, supplier_price_ex_gst: 12.3, pool_remaining: 0, pool_price: null };
  const html = T.rowHtml(row, 0);
  assert.match(html, />2\.00<[\s\S]*>\$5\.00<[\s\S]*>\$12\.30</);
  assert.doesNotMatch(T.rowHtml({ ...row, supplier_price_ex_gst: null }, 0), /NaN|undefined|null/);
  const page = fs.readFileSync(path.join(__dirname, '../inkcartridges/js/admin/pages/china-stock.js'), 'utf8');
  const head = page.slice(page.indexOf('id="cs-table"'), page.indexOf('</thead>', page.indexOf('id="cs-table"')));
  assert.equal((html.match(/<td[\s>]/g) || []).length, (head.match(/<th[\s>]/g) || []).length);
});

test('China stock: a row with a typed price is highlighted, and only that row', () => {
  const { T } = chinaPage({});
  const paint = (row, value) => {
    T.set({ rows: [{ break_even: 10, retail_price: 40, ...row }] });
    const cells = { '[data-price]': { value, style: {} }, '[data-room]': { style: {} }, '[data-changed]': {} };
    const tr = { dataset: { row: '0' }, style: {}, querySelector: (q) => cells[q] };
    T.paintRoom(tr);
    return [tr.style.background, cells['[data-changed]'].textContent];
  };
  assert.deepEqual(paint({ suggested_sale_price: 20 }, '20.00'), ['', '']);
  assert.deepEqual(paint({ suggested_sale_price: 20 }, '25'), ['rgba(244,196,48,0.28)', 'Your price. Suggested $20.00']);
  assert.deepEqual(paint({ suggested_sale_price: 20 }, ''), ['', '']);
  assert.deepEqual(paint({ suggested_sale_price: 20, pool_remaining: 3, pool_price: 18 }, '18.00'), ['', '']);
  assert.equal(paint({ suggested_sale_price: 20, pool_remaining: 3, pool_price: 18 }, '19')[1], 'Your price. On sale at $18.00');
  assert.match(T.rowHtml.toString(), /data-changed/);
});

for (const how of ['open', 'left', 'reopened']) {
  test(`China stock: added lines are marked when the page is ${how}`, async () => {
    let answer;
    const api = { applySalePools: () => new Promise((r) => { answer = r; }) };
    // Whatever the API method is called, the page gets this one.
    const own = account();
    const h = chinaPage(new Proxy(api, { get: (_, name) => (/uiPref/i.test(name) ? own[name].bind(own) : api.applySalePools) }));
    const text = 'A1\t5\t2\nB2\t1\t3';
    const first = h.open({ 'cs-lines': text, 'cs-total': '100', 'cs-target': '20' });
    h.T.set({ draft: { text, total: '100', target: '20', prices: { A1: '20', B2: '9' }, at: 1 }, container: first.container, lines: [{ sku: 'A1', qty: 5, unit_cost: 2, index: 0 }], rows: [{ product_id: 'p1' }] });
    const done = h.T.apply([{ tr: fakeRow(), row: { product_id: 'p1', landed_cost_ex_gst: 5 }, sku: 'A1', qty: 5, price: 20 }], null, 1);
    for (let i = 0; i < 20 && !answer; i++) await tick();
    let second = null;
    if (how !== 'open') h.T.set({ container: null });
    if (how === 'reopened') {
      second = h.open({ 'cs-lines': text, 'cs-total': '100', 'cs-target': '20' });
      h.T.set({ container: second.container, rows: [{ product_id: 'p1' }] });
    }
    assert.equal(h.T.busy(), true, 'a second save cannot start');
    answer({ applied: 1, refused: 0, results: [{ product_id: 'p1', ok: true, added: 5, pool_remaining: 5, sale_price: 20 }] });
    await done;
    const kept = JSON.parse(h.store['admin_china_stock_draft:me']);
    assert.match(kept.text, /^✓ A1\t5\t2\nB2/);
    assert.deepEqual(kept.prices, { B2: '9' }, 'the next order does not get the old price');
    if (second) {
      assert.match(second.els['#cs-lines'].value, /^✓ A1/);
      assert.equal(h.T.rows().length, 0, 'the old prices are gone');
    }
    assert.equal(h.T.busy(), false);
  });
}

test('China stock: an order prepared on one device opens on another, prices and ticks included', async () => {
  const shared = account();
  const a = chinaPage(shared);
  a.T.saveDraft({ text: 'A1 5 2\nB2 ?', total: '100', target: '20', prices: { A1: '19.5' }, off: { A1: true }, ends: '2027-02-01' });
  assert.equal(await a.T.syncDraft(), 'saved');
  assert.equal(shared.row[PREF].known, undefined, 'only the order goes out');
  const b = chinaPage(shared);
  const page = b.open();
  b.T.set({ container: page.container });
  await b.T.syncDraft();
  assert.match(page.els['#cs-lines'].value, /B2 \?/);
  assert.equal(b.T.draft().ends, '2027-02-01');
  b.T.set({ lines: [{ sku: 'a1', qty: 5, unit_cost: 2 }] });
  const row = { sku: 'a1', product_id: 'p1', flags: [], suggested_sale_price: 25, retail_price: 40, break_even: 10, pool_remaining: 0, pool_price: null };
  const html = b.T.rowHtml(row, 0);
  assert.match(html, /value="19\.50"/);
  assert.doesNotMatch(html, /data-pick[^>]* checked/);
  // Units held at another price: the old choice must not come back.
  assert.match(b.T.rowHtml({ ...row, pool_remaining: 3, pool_price: 18 }, 0), /value="18\.00"/);
});

test('China stock: an order activated on another device cannot be activated here again', async () => {
  const shared = account();
  const text = 'A1 5 2';
  const start = { text, total: '100', target: '20' };
  let applied = 0;
  const api = () => Object.assign(Object.create(shared), { applySalePools: async () => { applied += 1; return { results: [{ product_id: 'p1', ok: true }] }; } });
  const a = chinaPage(api());
  a.T.saveDraft(start);
  await a.T.syncDraft();
  const b = chinaPage(api());
  await b.T.syncDraft();
  const press = (h, at) => {
    const page = h.open({ 'cs-lines': text });
    h.T.set({ container: page.container, lines: [{ sku: 'A1', qty: 5, unit_cost: 2 }], rows: [{ product_id: 'p1' }] });
    return h.T.apply([{ tr: fakeRow(), row: { product_id: 'p1' }, sku: 'A1', qty: 5, price: 20 }], null, at ?? h.T.draft().at);
  };
  await press(a);
  await a.T.syncDraft();
  assert.equal(applied, 1);
  await press(b);
  assert.equal(applied, 1, 'nothing sent from the old copy');
  assert.match(b.toasts.join(), /changed on another device/);
  assert.match(b.T.draft().text, /^✓ A1/);
  assert.equal(b.T.busy(), false);
  // The new version came in while the question was open: the old answer is void too.
  await press(b, 1);
  assert.equal(applied, 1);
});

test('China stock: a save that fails says so, and goes out later', async () => {
  const shared = account();
  const h = chinaPage(shared);
  const page = h.open();
  h.T.set({ container: page.container });
  shared.down = true;
  h.T.saveDraft({ text: 'A1 5 2' });
  assert.equal(await h.T.syncDraft(), 'offline');
  assert.match(page.els['#cs-saved'].textContent, /this browser only/);
  assert.equal(JSON.parse(h.store['admin_china_stock_draft:me']).text, 'A1 5 2');
  shared.down = false;
  assert.equal(await h.T.syncDraft(), 'saved');
  assert.equal(shared.row[PREF].text, 'A1 5 2');
  // The save went through but its answer was lost: still our own version.
  const real = shared.setUiPref;
  shared.setUiPref = function (k, v) { real.call(this, k, v); return Promise.resolve(false); };
  h.T.saveDraft({ text: 'A1 5 3' });
  h.T.draft().at += 5;
  assert.equal(await h.T.syncDraft(), 'saved');
  assert.equal(h.T.draft().text, 'A1 5 3');
});

// ─── Activating twice ─────────────────────────────────────────────────────
/** A device with its own page, on the shared account. `shop` counts the units added. */
function device(shared, shop, applySalePools) {
  const h = chinaPage(Object.assign(Object.create(shared), {
    applySalePools: applySalePools || (async (rows) => { rows.forEach((r) => { shop[r.product_id] = (shop[r.product_id] || 0) + r.qty; }); return { results: rows.map((r) => ({ product_id: r.product_id, ok: true })) }; }),
  }));
  h.press = (at) => {
    h.page = h.open({ 'cs-lines': h.T.draft().text });
    h.T.set({ container: h.page.container, lines: [{ sku: 'A1', qty: 5, unit_cost: 2 }], rows: [{ product_id: 'p1' }] });
    h.cell = fakeRow();
    return h.T.apply([{ tr: h.cell, row: { product_id: 'p1' }, sku: 'A1', qty: 5, price: 20 }], null, at ?? h.T.draft().at);
  };
  return h;
}
const order = { text: 'A1 5 2', total: '100', target: '20', prices: { A1: '19' }, ends: '2027-02-01' };

test('China stock: nothing is activated while the account does not answer', async () => {
  const shared = account(); const shop = {};
  const a = device(shared, shop); const b = device(shared, shop);
  a.T.saveDraft(order); await a.T.syncDraft(); await b.T.syncDraft();
  shared.down = true;
  await a.press();
  assert.deepEqual(shop, {});
  assert.match(a.toasts.join(), /Your account did not answer/);
  assert.doesNotMatch(a.T.draft().text, /✓/);
  shared.down = false;
  // The check works, but the mark cannot be saved.
  const real = shared.setUiPref;
  shared.setUiPref = () => Promise.resolve(false);
  await a.press();
  assert.deepEqual(shop, {});
  assert.doesNotMatch(a.T.draft().text, /✓/);
  shared.setUiPref = real;
  await a.T.syncDraft(); // the mark taken off again reaches the account
  await b.T.syncDraft();
  await b.press();
  assert.deepEqual(shop, { p1: 5 }, 'one activation, once the account answers');
  assert.equal(b.T.draft().ends, '', 'the next order gets no old end date');
});

test('China stock: a lost answer, a hidden save and a slow request never add the units twice', async () => {
  for (const how of ['lost', 'DATABASE_ERROR', 'slow']) {
    const shared = account(); const shop = {}; let answer;
    const a = device(shared, shop, async (rows) => {
      shop.p1 = (shop.p1 || 0) + rows[0].qty;
      if (how === 'lost') throw new Error('timeout');
      if (how === 'slow') await new Promise((r) => { answer = r; });
      return { results: [{ product_id: 'p1', ok: how === 'slow', error_code: how === 'slow' ? undefined : how }] };
    });
    const b = device(shared, shop);
    a.T.saveDraft(order); await a.T.syncDraft(); await b.T.syncDraft();
    const at = b.T.draft().at;
    const first = a.press();
    for (let i = 0; i < 20; i++) await tick();
    await b.press(at);                    // another device, its table still open
    const c = device(shared, shop);       // a reload during or after the request
    await c.T.syncDraft();
    await c.press();
    if (answer) answer();
    await first;
    if (how !== 'slow') await a.press();  // the same page again
    await a.T.syncDraft();
    assert.deepEqual(shop, { p1: 5 }, how);
    assert.match(shared.row[PREF].text, how === 'slow' ? /^✓ A1/ : /^✓\? A1/, how);
  }
});

test('China stock: a clear refusal takes the mark off and keeps the typed price', async () => {
  const shared = account();
  const a = device(shared, {}, async () => ({ results: [{ product_id: 'p1', ok: false, error_code: 'BELOW_BREAK_EVEN' }] }));
  a.T.saveDraft(order);
  await a.press();
  await a.T.syncDraft();
  assert.equal(shared.row[PREF].text, 'A1 5 2');
  assert.deepEqual(shared.row[PREF].prices, { A1: '19' });
  assert.equal(shared.row[PREF].ends, '2027-02-01');
});

test('China stock: failed saves never bring the old order back, and an order stays with its account', async () => {
  const shared = account();
  const a = device(shared, {});
  a.T.saveDraft(order); await a.T.syncDraft();
  const real = shared.setUiPref;
  shared.setUiPref = () => Promise.resolve(false);
  for (let i = 0; i < 25; i++) { a.T.saveDraft({ text: `A1 5 2\nB${i} 1 1` }); await a.T.syncDraft(); }
  assert.match(a.T.draft().text, /B24/);
  shared.setUiPref = real;
  // Another admin signs in on this browser: their account does not get the order.
  shared.who = 'other';
  assert.equal(await a.T.syncDraft(), 'offline');
  assert.equal(shared.row[PREF].text, 'A1 5 2');
  shared.who = 'me';
  assert.equal(await a.T.syncDraft(), 'saved');
  assert.match(shared.row[PREF].text, /B24/);
  assert.deepEqual(Object.keys(a.store), ['admin_china_stock_draft:me']);
});

test('China stock: a thousands comma or an empty cell is never read as another number', () => {
  const { T } = chinaPage({});
  for (const bad of ['ABC123\t1,250\t', 'ABC123\t\t2,5', 'ABC123 1,250', 'ABC123 1,250\t', 'ABC123,1,250', 'ABC123, 1,250', 'ABC123;1,250', 'ABC123\u00a01,250', 'ABC123,1,250.00']) {
    const { lines, errors } = T.parseLines(bad);
    assert.equal(lines.length, 0, bad);
    assert.equal(errors.length, 1, bad);
  }
  assert.equal(T.parseLines('ABC123,5,2.50').lines[0].unit_cost, 2.5);
  assert.equal(T.parseLines('✓ ABC123\t5\t2.50\t').lines[0].done, true);
  assert.equal(T.parseLines('ABC123\t\t2.5').missing[0].what, 'quantity');
});

/** admin_ui_prefs as the browser sees it: insert refuses a second row, update only touches the row it names. */
function prefsTable(rows, gate = () => null) {
  const run = async (op, row, eq) => {
    const stop = gate(op); if (stop) return stop;
    await tick();
    if (op === 'select') return { data: rows[eq.user_id] ? structuredClone(rows[eq.user_id]) : null };
    if (op === 'insert') { if (rows[row.user_id]) return { data: null, error: { code: '23505' } }; rows[row.user_id] = structuredClone({ prefs: row.prefs, updated_at: row.updated_at }); return { data: [{}] }; }
    if (!rows[eq.user_id] || rows[eq.user_id].updated_at !== eq.updated_at) return { data: [] };
    rows[eq.user_id] = structuredClone({ prefs: row.prefs, updated_at: row.updated_at }); return { data: [{}] };
  };
  const query = (op, row, eq = {}) => ({ eq: (k, v) => query(op, row, { ...eq, [k]: v }), select: () => query(op, row, eq), maybeSingle: () => run(op, row, eq), then: (a, b) => run(op, row, eq).then(a, b) });
  return { select: () => query('select'), insert: (r) => query('insert', r), update: (r) => query('update', r) };
}

/** Devices with the REAL preference code on one table. `gate(op, who)` can hold a request. */
function realDevices(shop, gate = () => null, names = ['a', 'b']) {
  const src = read('admin/api.js');
  const body = src.slice(src.indexOf('  _uiPrefsCache: null'), src.indexOf('  async getRibbonBrands()'));
  const rows = {};
  const make = (who) => {
    const ctx = {
      Auth: { user: { id: 'me' } }, adminApiWarn() {}, localStorage: { getItem: () => null, setItem() {} },
      setTimeout: (f, ms) => setTimeout(f, ms).unref(), clearTimeout, sb: { from: () => prefsTable(rows, (op) => gate(op, who)) },
    };
    vm.createContext(ctx);
    vm.runInContext(`globalThis.A = { _sb: () => sb, ${body} };`, ctx);
    const h = device(ctx.A, shop);
    h.auth = ctx.Auth; h.prefs = ctx.A;
    return h;
  };
  return { rows, make, all: names.map(make) };
}

test('China stock: a write that lands late never takes the marks off', { timeout: 20000 }, async () => {
  for (const other of ['order', 'preference']) {
    const shop = {}; let hold = null;
    const { rows, all: [a, b] } = realDevices(shop, (op, who) => (who === 'b' && op === 'update' && hold ? hold() : null));
    a.T.saveDraft(order); await a.T.syncDraft(); await b.T.syncDraft();
    // Device b has read the account and is about to write when a activates.
    let go; const held = new Promise((r) => { go = r; }); let reached;
    const waiting = new Promise((r) => { reached = r; });
    const table = b.prefs._sb;
    b.prefs._sb = () => ({ from: () => {
      const t = table().from();
      return { ...t, update: (r) => { const q = t.update(r); const late = (x) => ({ eq: (k, v) => late(x.eq(k, v)), select: () => late(x.select()), then: (f, g) => { reached(); return held.then(() => x).then(f, g); } }); return late(q); } };
    } });
    if (other === 'order') b.T.saveDraft({ ends: '2027-03-01' });
    const write = other === 'order' ? b.T.syncDraft() : b.prefs.setUiPref('products.columns', 1);
    await waiting;
    await a.press();
    assert.deepEqual(shop, { p1: 5 });
    go(); await write;
    assert.match(rows.me.prefs[PREF].text, /^✓ A1/, other);
    await a.T.syncDraft(); await a.press();
    await b.T.syncDraft(); await b.press();
    assert.deepEqual(shop, { p1: 5 }, other);
  }
});

test('China stock: a line that was sent but not confirmed stays blocked after a reload', async () => {
  const shared = account(); const shop = {};
  const a = device(shared, shop, async () => { shop.p1 = 5; throw new Error('timeout'); });
  a.T.saveDraft(order); await a.press(); await a.T.syncDraft();
  const b = device(shared, shop);
  await b.T.syncDraft();
  const [line] = b.T.parseLines(b.T.draft().text).lines;
  assert.deepEqual([line.sku, line.done, line.unsure], ['A1', true, true]);
  b.T.set({ lines: [line] });
  const html = b.T.rowHtml({ sku: 'A1', product_id: 'p1', flags: [], suggested_sale_price: 20, retail_price: 40, break_even: 10, pool_remaining: 0, pool_price: null }, 0);
  assert.match(html, /Sent, but not confirmed/);
  assert.match(html, /data-pick[^>]* disabled/);
  await b.press();
  assert.deepEqual(shop, { p1: 5 });
});

test('China stock: typing over the lines while Activate saves its marks sends nothing', async () => {
  const shared = account(); const shop = {};
  const a = device(shared, shop);
  a.T.saveDraft(order); await a.T.syncDraft();
  const save = shared.setUiPref; let typed = false;
  shared.setUiPref = function (k, v) {
    if (!typed && /✓/.test(v.text)) { typed = true; a.T.saveDraft({ text: 'A1 5 2' }); }
    return save.call(shared, k, v);
  };
  await a.press();
  assert.equal(typed, true);
  assert.deepEqual(shop, {});
  assert.equal(a.T.busy(), false);
  await a.T.syncDraft();
  assert.equal(shared.row[PREF].text, 'A1 5 2');
  // The lines cannot be typed in while it runs, and can be again after it.
  assert.equal(a.page.els['#cs-lines'].readOnly, false);
});

test('China stock: another admin signing in during Activate gets nothing of this order', async () => {
  const shared = account(); let answer; const shop = {};
  const a = device(shared, shop, async () => { shop.p1 = 5; await new Promise((r) => { answer = r; }); return { results: [{ product_id: 'p1', ok: true }] }; });
  a.T.saveDraft(order); await a.T.syncDraft();
  const run = a.press();
  for (let i = 0; i < 20; i++) await tick();
  a.ctx.AdminAPI.who = 'other';
  vm.runInContext("_owner = 'other'; _draft = { text: 'A1 9 9', at: 1 };", a.ctx);
  answer(); await run;
  assert.equal(a.T.draft().text, 'A1 9 9');
});

test('China stock: a request refused as a whole takes the marks off, a server fault keeps them', async () => {
  for (const [code, status, text] of [['RATE_LIMITED', 429, 'A1 5 2'], ['INTERNAL_ERROR', 500, '✓? A1 5 2']]) {
    const shared = account();
    const a = device(shared, {}, async () => { throw Object.assign(new Error('no'), { code, status }); });
    a.T.saveDraft(order); await a.press(); await a.T.syncDraft();
    assert.equal(shared.row[PREF].text, text);
  }
});

test('China stock: a request that the browser repeated is shown, not hidden behind "On sale"', async () => {
  // Chromium sends a POST again by itself when the connection breaks after the save.
  for (const [left, held, text] of [[5, 0, /^On sale$/], [10, 0, /5 units more than you activated/], [9, 4, /^On sale$/]]) {
    const h = chinaPage(Object.assign(account(), { applySalePools: async () => ({ results: [{ product_id: 'p1', ok: true, pool_remaining: left }] }) }));
    const page = h.open({ 'cs-lines': 'A1 5 2' });
    const row = { product_id: 'p1', pool_remaining: held }; const tr = fakeRow();
    h.T.saveDraft(order);
    h.T.set({ container: page.container, lines: [{ sku: 'A1', qty: 5, unit_cost: 2 }], rows: [row] });
    await h.T.apply([{ tr, row, sku: 'A1', qty: 5, price: 20 }], null, h.T.draft().at);
    assert.match(tr.querySelector().textContent, text);
    assert.equal(h.toasts.some((t) => /units more/.test(t)), left === 10);
  }
});

test('China stock: lines typed in turn in two tabs of one browser are all kept', async () => {
  const shared = account();
  const a = chinaPage(shared); const b = chinaPage(shared);
  const key = 'admin_china_stock_draft:me';
  const type = async (from, to, text) => {
    from.T.saveDraft({ text });
    to.ctx.on.storage({ key, newValue: from.store[key] });
    await from.T.syncDraft();
    await tick();
  };
  for (const h of [a, b]) h.T.set({ container: h.open().container });
  await type(a, b, 'A1 5 2');
  await type(b, a, 'A1 5 2\nB2 3 4');
  await type(a, b, 'A1 5 2\nB2 3 4\nC3 1 1');
  assert.equal(shared.row[PREF].text, 'A1 5 2\nB2 3 4\nC3 1 1');
  assert.equal(b.T.draft().text, shared.row[PREF].text);
});

test('China stock: the product box opens again when the prices finish after the page was reopened', async () => {
  let answer;
  const h = chinaPage(Object.assign(account(), { previewSalePools: () => new Promise((r) => { answer = r; }) }));
  h.T.set({ container: h.open({ 'cs-lines': 'A1 5 2', 'cs-total': '100', 'cs-target': '20' }).container });
  const done = h.T.runPreview();
  await tick();
  const again = h.open({ 'cs-lines': 'A1 5 2' });
  again.els['#cs-lines'].readOnly = true; // init() locks it while a request runs
  h.T.set({ container: again.container });
  answer({ rows: [] });
  await done;
  assert.equal(again.els['#cs-lines'].readOnly, false);
});

test('account preferences: the first row takes this browser\'s choices, and a failed checked save changes nothing here', async () => {
  const src = read('admin/api.js');
  const body = src.slice(src.indexOf('  _uiPrefsCache: null'), src.indexOf('  async getRibbonBrands()'));
  const rows = {}; const store = { 'admin_ui_prefs:u': JSON.stringify({ 'products.columns': 1, 'chinaStock.draft': 'old' }) };
  const ctx = {
    Auth: { user: { id: 'u' } }, adminApiWarn() {}, setTimeout, clearTimeout,
    localStorage: { getItem: (k) => store[k] ?? null, setItem: (k, v) => { store[k] = v; } },
    sb: { from: () => prefsTable(rows) },
  };
  vm.createContext(ctx);
  vm.runInContext(`globalThis.A = { _sb: () => sb, ${body} };`, ctx);
  const before = store['admin_ui_prefs:u'];
  assert.equal(await ctx.A.setUiPref('chinaStock.draft', 'new', () => false), false);
  assert.equal(store['admin_ui_prefs:u'], before);
  assert.equal(ctx.A._uiPrefsCache, null, 'the next page still reads the account');
  assert.equal(await ctx.A.setUiPref('cats', 2), true);
  assert.deepEqual(rows.u.prefs, { 'products.columns': 1, cats: 2 });
});

test('account preferences: an object changed later, a stuck write and another account', async () => {
  const src = read('admin/api.js');
  const body = src.slice(src.indexOf('  _uiPrefsCache: null'), src.indexOf('  async getRibbonBrands()'));
  const rows = {}; let hang = false; const timers = [];
  const ctx = {
    Auth: { user: { id: 'u' } }, adminApiWarn() {}, localStorage: { getItem: () => null, setItem() {} },
    setTimeout: (f) => timers.push(f), clearTimeout() {},
    sb: { from: () => prefsTable(rows, () => (hang ? new Promise(() => {}) : null)) },
  };
  vm.createContext(ctx);
  vm.runInContext(`globalThis.A = { _sb: () => sb, ${body} };`, ctx);
  const cats = { x: 1 };
  const one = ctx.A.setUiPref('cats', cats);
  cats.y = 2;
  await Promise.all([one, ctx.A.setUiPref('cats', cats)]);
  assert.deepEqual(rows.u.prefs.cats, { x: 1, y: 2 });
  // Someone else signs in while the write is on its way.
  const late = ctx.A.setUiPref('mine', 1);
  ctx.Auth.user = { id: 'v' };
  assert.equal(await late, false);
  assert.equal(await ctx.A.setUiPref('theirs', 1), true);
  assert.deepEqual(rows.v.prefs, { theirs: 1 }, 'nothing of the first account');
  hang = true;
  ctx.A.setUiPref('stuck', 1);
  for (let i = 0; i < 5; i++) await tick();
  hang = false;
  const next = ctx.A.setUiPref('next', 1);
  timers.forEach((f) => f());
  assert.equal(await next, true, 'a stuck write does not hold back the next one');
});

test('account preferences: a write keeps what another device saved, and two writes keep each other', async () => {
  const src = read('admin/api.js');
  const body = src.slice(src.indexOf('  _uiPrefsCache: null'), src.indexOf('  async getRibbonBrands()'));
  const rows = { u: { prefs: { 'products.columns': 1 }, updated_at: '2026-12-01T00:00:00.123456+00:00' } }; let down = false;
  const ctx = {
    Auth: { user: { id: 'u' } }, adminApiWarn() {}, localStorage: { getItem: () => null, setItem() {} }, setTimeout, clearTimeout,
    sb: { from: () => prefsTable(rows, () => (down ? { error: new Error('down') } : null)) },
  };
  vm.createContext(ctx);
  vm.runInContext(`globalThis.A = { _sb: () => sb, ${body} };`, ctx);
  await ctx.A.getUiPrefs();
  rows.u = { prefs: { ...rows.u.prefs, 'chinaStock.draft': 'from another device' }, updated_at: '2026-12-02T00:00:00+00:00' };
  assert.deepEqual(await Promise.all([ctx.A.setUiPref('a', 1), ctx.A.setUiPref('b', 2)]), [true, true]);
  assert.deepEqual(rows.u.prefs, { 'products.columns': 1, 'chinaStock.draft': 'from another device', a: 1, b: 2 });
  down = true;
  assert.equal(await ctx.A.setUiPref('c', 3), false);
  assert.equal(await ctx.A.setUiPref('chinaStock.draft', 'old', () => true), false);
  down = false;
  assert.equal(await ctx.A.setUiPref('d', 4), true);
  assert.equal(rows.u.prefs.c, 3, 'a failed key goes out with the next write');
  assert.equal(rows.u.prefs['chinaStock.draft'], 'from another device', 'a checked key does not');
});

test('China stock: numbers changed while the prices were worked out are not used', async () => {
  let answer;
  const h = chinaPage(new Proxy({}, { get: () => () => new Promise((r) => { answer = r; }) }));
  const page = h.open({ 'cs-lines': 'A1 5 2', 'cs-total': '100', 'cs-target': '20' });
  h.T.set({ container: page.container });
  const done = h.T.runPreview();
  await tick();
  page.els['#cs-total'].value = '500';
  answer({ rows: [{ sku: 'A1', product_id: 'p1', flags: [] }] });
  await done;
  assert.match(page.els['#cs-errors'].textContent, /You changed the numbers/);
  assert.equal(h.T.rows().length, 0);
});

// ═══ The buyer's own unfinished order must not keep the sale units ═════════
function payPage(api) {
  const none = { getItem: () => null, setItem() {}, removeItem() {} };
  const ctx = {
    document: { getElementById: () => null, addEventListener() {}, querySelectorAll: () => [] },
    sessionStorage: none, localStorage: none, window: { location: { href: '', search: '' } },
    Cart: { items: [] }, API: { clearCart: async () => ({}), ...api }, DebugLog: { log() {}, warn() {}, error() {} },
    setTimeout, clearTimeout, console,
  };
  vm.createContext(ctx);
  vm.runInContext(read('payment-page.js') + '\n;globalThis.P = PaymentPage;', ctx);
  ctx.P.buildOrderSnapshot = () => ({});
  ctx.P.showError = (m) => { ctx.shown = m; };
  Object.assign(ctx.P, { _pendingPayPalOrderNumber: 'N1', _pendingPayPalOrderId: 'PP1', _pendingPayPalAt: Date.now() });
  return ctx;
}

test('an unpaid PayPal order is cancelled, with the proof a guest needs', async () => {
  const cancelled = [];
  const api = (answer) => ({
    capturePaypal: async () => ({ ok: false, code: 'PAYPAL_NOT_CAPTURED' }),
    cancelOrder: async (...a) => { cancelled.push(a); return answer; },
  });
  let ctx = payPage(api({ ok: true }));
  assert.equal(await ctx.P._paypalPaidInstead(), false);
  assert.equal(ctx.P._pendingPayPalOrderNumber, null);
  ctx = payPage(api({ ok: true }));
  await ctx.P._settlePayPalAfterClose('Cancelled.');
  assert.equal(ctx.shown, 'Cancelled.');
  // Closing the window cancels nothing: the buyer may still approve it.
  assert.deepEqual(cancelled, [['N1', 'PP1']]);
  assert.equal(ctx.P._pendingPayPalOrderNumber, 'N1');

  // PayPal says paid after all: the confirmation page, no second payment.
  ctx = payPage(api({ ok: false, code: 'ORDER_ALREADY_PAID' }));
  assert.equal(await ctx.P._paypalPaidInstead(), true);
  // PayPal cannot say: stop, and ask again on the next press.
  ctx = payPage(api({ ok: false, code: 'PAYPAL_STATUS_UNKNOWN' }));
  await assert.rejects(ctx.P._paypalPaidInstead(), /do not pay again/);
  assert.equal(ctx.P._pendingPayPalOrderNumber, 'N1');
});

for (const [how, answer, asksAgain] of [['paid after all', { ok: false, code: 'ORDER_ALREADY_PAID' }, false], ['really unpaid', { ok: true }, true]]) {
  test(`a card error on an order that is ${how}`, async () => {
    const ctx = payPage({ cancelOrder: async () => answer });
    const { P } = ctx;
    const button = { disabled: false, innerHTML: '', textContent: '', querySelector: () => button };
    ctx.document.getElementById = () => button;
    let method = null;
    Object.assign(P, {
      paymentElementReady: true, cartItems: [{ id: 'p', quantity: 1 }], checkoutData: {}, isSubmitting: false,
      elements: { submit: async () => ({}) },
      stripe: { confirmPayment: async () => ({ error: { code: 'api_connection_error', message: 'lost' } }) },
      createStripeOrder: async () => ({ status: 'confirm', order_number: 'N7', client_secret: 'pi_7_secret_x', order: {} }),
      buildOrderSnapshot: (n, m) => { method = m; return {}; },
    });
    await P.handlePayment();
    assert.equal(ctx.window.location.href, asksAgain ? '' : '/order-confirmation?order=N7');
    assert.equal(Boolean(ctx.shown), asksAgain, 'an error that invites a second payment');
    assert.equal(P.isSubmitting, !asksAgain);
    assert.equal(method, 'stripe');
  });
}

for (const [how, answer, order, goes, says] of [
  ['charged although Stripe said error', { ok: false, code: 'ORDER_ALREADY_PAID' }, { total_amount: 32 }, '/order-confirmation?order=N8', false],
  ['really refused', { ok: true }, { total_amount: 32 }, '', true],
  ['a new total, stopped before the charge', { ok: true }, { total_amount: 35 }, '', true],
]) {
  test(`Apple Pay / Google Pay on checkout: ${how}`, async () => {
    const cancelled = [];
    const ctx = payPage({ cancelOrder: async (...a) => { cancelled.push(a); return answer; } });
    const { P } = ctx;
    const on = {};
    let charges = 0, failed = 0;
    const el = { remove() {}, dataset: {}, disabled: false };
    ctx.document.getElementById = () => el;
    Object.assign(P, {
      walletDiag: { say() {}, violations: [] }, totals: { total: 32 }, shownTotal: () => 32, isSubmitting: false,
      showServerTotal() {},
      stripe: {
        elements: () => ({ create: () => ({ on: (n, f) => { on[n] = f; }, mount() {} }), submit: async () => ({}) }),
        confirmPayment: async () => { charges++; return { error: { code: 'api_connection_error', message: 'lost' } }; },
      },
      createStripeOrder: async () => ({ status: 'confirm', order_number: 'N8', client_secret: 'pi_8_secret_x', order }),
    });
    P.initExpressCheckout({ totalCents: 3200 });
    on.ready({ availablePaymentMethods: { applePay: true } });
    await on.confirm({ paymentFailed: () => { failed++; } });
    assert.equal(charges, order.total_amount === 32 ? 1 : 0);
    assert.equal(failed, 1, 'the wallet sheet must close');
    assert.deepEqual(cancelled, [['N8', 'pi_8_secret_x']]);
    assert.equal(ctx.window.location.href, goes);
    assert.equal(Boolean(ctx.shown), says);
    assert.equal(P.isSubmitting, !says);
  });
}

test('no card path cancels directly after an error: only the helper knows a paid order', () => {
  // payment-page: the helper itself. cart-wallet: before confirmPayment, nothing charged yet.
  for (const f of ['payment-page.js', 'cart-wallet.js']) {
    const src = read(f);
    assert.equal(src.split('API.cancelOrder(').length - 1, 1, f);
    for (const part of src.split('.confirmPayment({').slice(1)) {
      assert.match(part.slice(0, 2800), /_cancelStaleOrder\([^)]*\) === 'paid'\) return;/, f);
    }
  }
});

test('cancelOrder sends the payment id, never the client secret', () => {
  const src = read('api.js');
  const at = src.indexOf('    async cancelOrder(');
  const api = vm.runInNewContext('({' + src.slice(at, src.indexOf('\n    },', at) + 7) + ' post: (...a) => a })', { encodeURIComponent });
  return Promise.all([api.cancelOrder('N1', 'pi_9_secret_abc'), api.cancelOrder('N1', 'PP1'), api.cancelOrder('N1')]).then((sent) => {
    assert.deepEqual(JSON.parse(JSON.stringify(sent.map((s) => s[1] || null))), [{ payment_ref: 'pi_9' }, { payment_ref: 'PP1' }, null]);
  });
});

test('checkout keeps the order total on screen until the purchase changes', () => {
  const src = read('checkout-page.js');
  const lift = (name) => { const at = src.indexOf('\n        ' + name + '(') + 1; assert.ok(at > 0, name); return src.slice(at, src.indexOf('\n        },', at) + 11); };
  const ctx = {
    Cart: { items: [{ id: 'p1', quantity: 3 }] }, PaymentPage: {},
    document: { querySelector: () => ({ value: 'urban' }), getElementById: () => null },
  };
  vm.createContext(ctx);
  vm.runInContext('globalThis.C = {' + ['_orderKey', '_displayTotal', 'showOrderTotal'].map(lift).join('\n') + '};', ctx);
  Object.assign(ctx.C, {
    totals: { subtotal: 40, discount: 0, shipping: 7, total: 47 }, _quotablePostcode: () => '1010', updateTotalsDisplay() {}, updateShippingInfo() {}, renderPointsLine() {},
  });
  const cartTotal = ctx.C._displayTotal();
  assert.equal(cartTotal, 47);
  ctx.C.showOrderTotal({ total_amount: 32, shipping_cost: 7 });
  assert.equal(ctx.C._displayTotal(), 32, 'what the next press pays');
  ctx.Cart.items[0].quantity = 4;
  assert.equal(ctx.C._displayTotal(), 47, 'another cart, another order');
  ctx.Cart.items[0].quantity = 3;
  assert.equal(ctx.C._displayTotal(), 47, 'the old order does not come back');
});

test('China stock: a held product can be corrected, with the count that was on screen', async () => {
  const calls = [];
  const h = chinaPage({ correctSalePool: async (...a) => { calls.push(a); }, endSalePool: async (...a) => { calls.push(a); } });
  const open = (row) => {
    const make = (value = '') => ({ value, textContent: '', disabled: false, addEventListener(_e, f) { this.click = f; } });
    const parts = { '#cs-new-price': make(row.sale_price == null ? '' : String(row.sale_price)), '#cs-new-count': make(String(row.remaining)), '#cs-new-error': make() };
    const buttons = { cancel: make(), save: make(), ...(row.sale_price == null ? {} : { end: make() }) };
    h.ctx.Modal.close = () => { h.closed = true; };
    h.ctx.Modal.open = () => ({
      body: { querySelector: (s) => parts[s] },
      footer: { querySelector: (s) => buttons[/action="(\w+)"/.exec(s)[1]] || null, querySelectorAll: () => Object.values(buttons) },
    });
    h.T.changePool({ product_id: 'p1', sku: 'A1', normal_price: 40, ...row });
    return { parts, buttons };
  };
  let m = open({ sale_price: 18, remaining: 5 });
  m.parts['#cs-new-price'].value = '17.5';
  m.parts['#cs-new-count'].value = '4';
  m.buttons.save.click();
  await tick();
  m = open({ sale_price: 18, remaining: 5 });
  m.parts['#cs-new-price'].value = '';
  m.buttons.save.click();
  await tick();
  m = open({ sale_price: 18, remaining: 5 });
  m.buttons.end.click();
  await tick();
  for (const bad of ['', '-1', '2.5']) {
    m = open({ sale_price: 18, remaining: 5 });
    m.parts['#cs-new-count'].value = bad;
    m.buttons.save.click();
    assert.match(m.parts['#cs-new-error'].textContent, /whole number/);
  }
  assert.equal(open({ sale_price: null, remaining: 5 }).buttons.end, undefined, 'nothing to end, but a price can be set');
  assert.deepEqual(JSON.parse(JSON.stringify(calls)), [
    ['p1', { sale_price: 17.5, remaining: 4, expected_remaining: 5 }],
    ['p1', { sale_price: null, remaining: 5, expected_remaining: 5 }],
    ['p1'],
  ]);
});
