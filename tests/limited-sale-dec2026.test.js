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
  const ctx = { GST_INCL: 'incl. GST', GST_EXCL: 'excl. GST' };
  vm.createContext(ctx);
  vm.runInContext(src + '\nglobalThis.T = { parseLines, costRate };', ctx);
  const { lines, errors } = ctx.T.parseLines('A1\t5\t2.00\n\n✓ B2, 10, $4.00\nbad line\na1 1 1');
  assert.equal(lines.length, 2);
  assert.equal(lines[1].done, true);
  assert.equal(errors.length, 2, 'a broken line and a repeated SKU');
  // Goods 50, paid 100: each 1.00 of goods costs 2.00, so A1 is 4.00 and B2 is 8.00.
  const { goods, rate } = ctx.T.costRate(lines, 100);
  assert.equal(goods, 50);
  assert.equal(lines.reduce((s, l) => s + l.qty * l.unit_cost * rate, 0), 100, 'every dollar paid lands on a unit');
});

test('China stock is owner-only, and adding units needs a confirm', () => {
  assert.match(read('admin/app.js'), /key: 'china-stock'[^}]*ownerOnly: true/);
  const page = read('admin/pages/china-stock.js');
  assert.match(page, /addEventListener\('click', confirmApply\)/);
  assert.match(page, /Check the list below before you try again/);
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
  };
  vm.createContext(ctx);
  vm.runInContext(src + `
    loadPools = async () => {};
    globalThis.T = { apply, rowHtml, runPreview, confirmApply, changePool, page,
      set(o) { if ('container' in o) _container = o.container; if (o.rows) _rows = o.rows; if (o.lines) _lines = o.lines; },
      rows: () => _rows, busy: () => _busy };`, ctx);
  const open = (values = {}) => {
    const els = {};
    const container = { querySelector: (sel) => (els[sel] = els[sel] || { value: '', innerHTML: '', textContent: '', disabled: false, addEventListener() {}, querySelectorAll: () => [] }), querySelectorAll: () => [] };
    for (const [id, value] of Object.entries(values)) container.querySelector('#' + id).value = value;
    return { container, els };
  };
  return { T: ctx.T, ctx, store, toasts, open };
}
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

for (const how of ['open', 'left', 'reopened']) {
  test(`China stock: added lines are marked when the page is ${how}`, async () => {
    let answer;
    const api = { applySalePools: () => new Promise((r) => { answer = r; }) };
    // Whatever the API method is called, the page gets this one.
    const h = chinaPage(new Proxy(api, { get: () => api.applySalePools }));
    const text = 'A1\t5\t2\nB2\t1\t3';
    const first = h.open({ 'cs-lines': text, 'cs-total': '100', 'cs-target': '20' });
    h.store.admin_china_stock_draft = JSON.stringify({ text, total: '100', target: '20' });
    h.T.set({ container: first.container, lines: [{ sku: 'A1', qty: 5, unit_cost: 2, index: 0 }], rows: [{ product_id: 'p1' }] });
    const done = h.T.apply([{ tr: fakeRow(), row: { product_id: 'p1', landed_cost_ex_gst: 5 }, sku: 'A1', qty: 5, price: 20 }], null);
    await tick();
    let second = null;
    if (how !== 'open') h.T.set({ container: null });
    if (how === 'reopened') {
      second = h.open({ 'cs-lines': text, 'cs-total': '100', 'cs-target': '20' });
      h.T.set({ container: second.container, rows: [{ product_id: 'p1' }] });
    }
    assert.equal(h.T.busy(), true, 'a second save cannot start');
    answer({ applied: 1, refused: 0, results: [{ product_id: 'p1', ok: true, added: 5, pool_remaining: 5, sale_price: 20 }] });
    await done;
    assert.match(JSON.parse(h.store.admin_china_stock_draft).text, /^✓ A1\t5\t2\nB2/);
    if (second) {
      assert.match(second.els['#cs-lines'].value, /^✓ A1/);
      assert.equal(h.T.rows().length, 0, 'the old prices are gone');
    }
    assert.equal(h.T.busy(), false);
  });
}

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
