'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const R = (f) => fs.readFileSync(path.join(__dirname, '..', 'inkcartridges', f), 'utf8');

const JS = R('js/account.js');
const fn = (name) => {
  const i = JS.indexOf(`async ${name}(`);
  assert.ok(i > 0, name);
  return JS.slice(i, i + 2200);
};

test('account empty states start hidden', () => {
  for (const [f, id] of [['orders', 'orders-empty'], ['addresses', 'addresses-empty'], ['printers', 'printers-empty']]) {
    assert.match(R(`html/account/${f}.html`), new RegExp(`id="${id}" hidden`));
  }
});

test('failed list fetches render an alert + retry before any empty renderer', () => {
  assert.match(JS, /showLoadError\(emptyState[\s\S]{0,400}setAttribute\('role', 'alert'\)/);
  for (const name of ['loadRecentOrders', 'loadOrders']) {
    const b = fn(name);
    const err = b.indexOf('showLoadError');
    assert.ok(err > 0, `${name} shows error`);
    assert.ok(err < b.indexOf('emptyState.hidden = false'), `${name} error precedes empty renderer`);
    assert.match(b.slice(err, err + 120), /return;/);
    assert.match(b, /if \(!response\.ok\) throw/);
  }
});

test('checked delivery option darkens its description', () => {
  assert.match(R('css/cart-checkout.css'), /delivery-type-option:has\(input:checked\) \.delivery-type-option__desc\s*\{\s*color:\s*var\(--steel-700\)/);
  assert.match(R('css/checkout-compact.css'), /delivery-type-option:has\(input:checked\) \.delivery-type-option__desc\s*\{\s*color:\s*var\(--steel-700\)/);
});

test('checkout and dashboard headings step h1 -> h2', () => {
  const co = R('html/checkout.html');
  assert.match(co, /<h2 class="checkout-subheading">Shipping method<\/h2>/);
  assert.match(co, /<h2 class="checkout-order-notes__heading">/);
  assert.doesNotMatch(co, /<h3/);
  const dash = R('html/account/index.html');
  assert.doesNotMatch(dash, /<h3 class="dash-nav-card__title"/);
  assert.match(dash, /<h2 class="dash-nav-card__title">Order History<\/h2>/);
});

// ── Dec 2026 viewport sweep: account touch targets (44x44) ────────────────
test('sweep 8: account orders link, loyalty info, address and printer buttons are 44px on touch', () => {
  const P = R('css/pages.css');
  const block = P.slice(P.lastIndexOf('TOUCH TARGETS'));
  assert.match(block, /\.orders-table td a \{\s*display:\s*inline-flex;\s*align-items:\s*center;\s*min-height:\s*44px;\s*margin:\s*-8px 0;/);
  assert.match(block, /\.loyalty-info-btn \{ min-height: 44px; \}/);
  assert.match(block, /\.address-card__btn,\s*\.printer-card__btn \{ min-height: 44px; \}/);
  assert.match(block, /\.address-card__btn--edit,\s*\.address-card__btn--delete,\s*\.printer-card__btn--edit,\s*\.printer-card__btn--delete \{ min-width: 44px; \}/);
});

test('sweep 8: settings email-preference checkboxes get a 44px label hit area', () => {
  const P = R('css/pages.css');
  assert.match(P.slice(P.lastIndexOf('TOUCH TARGETS')), /label\.checkbox \{\s*display:\s*flex;\s*align-items:\s*center;\s*min-height:\s*44px;/);
  const html = R('html/account/settings.html');
  for (const id of ['pref-order-updates', 'pref-promotions', 'pref-recommendations']) {
    assert.match(html, new RegExp(`<label class="checkbox" for="${id}">\\s*<input type="checkbox" id="${id}"`));
  }
});
test('checkout policy links under Pay are 44px tall on touch', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'inkcartridges', 'css', 'cart-checkout.css'), 'utf8');
  assert.match(css, /section\.checkout-page \.checkout-policies a \{ display: inline-flex; align-items: center; min-height: 44px; \}/);
});
test('checkout summary toggle is wired before the first await in init()', () => {
  const js = fs.readFileSync(path.join(__dirname, '..', 'inkcartridges', 'js', 'checkout-page.js'), 'utf8');
  const init = js.slice(js.indexOf('async init() {'));
  const setup = init.indexOf('this.setupSummaryDisclosure();');
  assert.ok(setup > 0, 'init() calls setupSummaryDisclosure');
  assert.ok(setup < init.indexOf('await '), 'setupSummaryDisclosure runs before the first await');
  assert.equal(js.split('this.setupSummaryDisclosure();').length - 1, 1, 'wired exactly once');
});
test('checkout summary quote button is 44px tall on touch (desktop keeps 40px)', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'inkcartridges', 'css', 'cart-checkout.css'), 'utf8');
  assert.match(css, /section\.checkout-page \.checkout-summary \.quote-pdf > \.btn \{\n    min-height: 40px;/);
  const base = css.indexOf('section.checkout-page .checkout-summary .quote-pdf > .btn {\n    min-height: 40px;');
  const touch = css.indexOf('@media (pointer: coarse), (max-width: 768px) {\n    section.checkout-page .checkout-summary .quote-pdf > .btn { min-height: 44px; }');
  assert.ok(touch > base, 'touch override comes after the 40px rule so it wins');
});
test('checkout call link under Pay shares the 44px hit-box rule (line box kept)', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'inkcartridges', 'css', 'pages.css'), 'utf8');
  assert.match(css, /\.product-info__badge-help,\n    \.pay-reassurance a \{\n        display: inline-block;\n        padding: 13px 0;\n        margin-top: -13px;\n        margin-bottom: -13px;/);
});
