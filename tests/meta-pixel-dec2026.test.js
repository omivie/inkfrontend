/**
 * META PIXEL - consent-gated, ships DARK (issue omivie/inkfrontend#2)
 *
 * Mirrors tests/uet-tag-sep2026.test.js: runs gtag.js in a VM against a fake
 * DOM and reads back what was requested / queued. META_PIXEL_ID is '' in the
 * shipped file, so the id is swapped in by rewriting that one source line.
 *
 * Run with: node --test tests/meta-pixel-dec2026.test.js
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const INK = path.join(__dirname, '..', 'inkcartridges');
const GTAG_SRC = fs.readFileSync(path.join(INK, 'js', 'gtag.js'), 'utf8');
const VERCEL = JSON.parse(fs.readFileSync(path.join(INK, 'vercel.json'), 'utf8'));
// Any shipped value: '' (dark) or a real 15-16 digit Meta pixel id.
const ID_LINE = /const META_PIXEL_ID = '(\d{15,16})?';/;
const plain = (v) => JSON.parse(JSON.stringify(v));

function run({ id = '', consent = 'accepted', pathname = '/products/x/SKU1' } = {}) {
    const scripts = [];
    const store = new Map();
    if (consent) { store.set('cookie_consent', consent); store.set('cookie_consent_v', '2'); }
    const listeners = [];
    const ctx = {
        console,
        location: { pathname },
        localStorage: {
            getItem: (k) => (store.has(k) ? store.get(k) : null),
            setItem: (k, v) => { store.set(k, String(v)); },
        },
        document: {
            createElement: () => ({}),
            head: { appendChild: (el) => scripts.push(el) },
            documentElement: { appendChild: (el) => scripts.push(el) },
            addEventListener: (ev, fn) => listeners.push({ ev, fn }),
        },
    };
    ctx.fire = (ev, detail) => listeners.filter((l) => l.ev === ev).forEach((l) => l.fn({ detail }));
    ctx.store = store;
    ctx.window = ctx;
    ctx.globalThis = ctx;
    vm.createContext(ctx);
    assert.match(GTAG_SRC, ID_LINE, 'META_PIXEL_ID line moved or not a 15-16 digit id - update this test');
    vm.runInContext(GTAG_SRC.replace(ID_LINE, `const META_PIXEL_ID = '${id}';`), ctx, { filename: 'gtag.js' });
    // Everything the stub queued: [['init', id], ['track', 'PageView'], ...]
    const calls = () => (ctx.fbq ? plain(Array.from(ctx.fbq.queue, (a) => Array.from(a))) : []);
    const fb = () => scripts.filter((s) => /facebook/.test(s.src || ''));
    return { ctx, scripts, calls, fb };
}

test('empty id: no script, no fbq, no facebook URL', () => {
    assert.match(GTAG_SRC, ID_LINE);
    const { ctx, scripts } = run({ id: '' });
    assert.equal(ctx.MetaPixel.init().reason, 'no-pixel-id');
    assert.equal(ctx.fbq, undefined);
    assert.equal(scripts.filter((s) => /facebook/.test(s.src || '')).length, 0);
});

test('test id + no decision / declined consent: no script', () => {
    for (const consent of [null, 'declined']) {
        const r = run({ id: '123456789', consent });
        assert.equal(r.fb().length, 0, `consent=${consent}`);
        assert.equal(r.ctx.fbq, undefined);
        assert.equal(r.ctx.MetaPixel.init().reason, 'no-consent');
        // a decline never loads it, and events no-op
        assert.equal(r.ctx.MetaPixel.track('AddToCart', ['SKU1'], 5).sent, false);
    }
});

test('no load before consent: Accept on the page loads it, Decline does not', () => {
    const r = run({ id: '123456789', consent: null });
    r.ctx.fire('consent:change', { accepted: false });
    assert.equal(r.fb().length, 0);
    r.ctx.store.set('cookie_consent', 'accepted');
    r.ctx.store.set('cookie_consent_v', '2');
    r.ctx.fire('consent:change', { accepted: true });
    assert.equal(r.fb().length, 1);
});

test('test id + consent: fbevents.js over https, init + PageView', () => {
    const r = run({ id: '123456789' });
    assert.equal(r.fb().length, 1);
    assert.equal(r.fb()[0].src, 'https://connect.facebook.net/en_US/fbevents.js');
    assert.deepStrictEqual(r.calls(), [['init', '123456789'], ['track', 'PageView']]);
});

test('admin pages never load it', () => {
    assert.equal(run({ id: '123456789', pathname: '/admin/x' }).fb().length, 0);
});

test('the 5 events carry content_ids=[SKU], NZD and value', () => {
    const r = run({ id: '123456789' });
    const { ctx } = r;
    ctx.Ga4Ecommerce.viewItem({ sku: 'SKU1', name: 'n', retail_price: 96.99 });
    ctx.Ga4Ecommerce.addToCart({ product: { sku: 'SKU1' }, price_snapshot: 10, quantity: 1 },
        { priorQuantity: 0, requestedQuantity: 1 });
    ctx.Ga4Ecommerce.beginCheckout({ items: [{ sku: 'SKU1', price: 10, quantity: 1 }], getSubtotal: () => 10 });
    ctx.MetaPixel.purchase({ total: 96.99, orderNumber: 'ORD-1', items: [{ sku: 'SKU1' }] });
    const ev = r.calls().slice(2);
    assert.deepStrictEqual(ev.map((e) => e[1]), ['ViewContent', 'AddToCart', 'InitiateCheckout', 'Purchase']);
    assert.deepStrictEqual(ev[0][2], { content_type: 'product', content_ids: ['SKU1'], currency: 'NZD', value: 96.99 });
    assert.deepStrictEqual(ev[1][2], { content_type: 'product', content_ids: ['SKU1'], currency: 'NZD', value: 10 });
    for (const e of ev) {
        assert.equal(e[2].content_type, 'product');
        assert.equal(e[2].currency, 'NZD');
        assert.deepStrictEqual(e[2].content_ids, ['SKU1']);
    }
});

test('Purchase eventID = order number', () => {
    const r = run({ id: '123456789' });
    r.ctx.MetaPixel.purchase({ total: 50, orderNumber: 'ORD-9', items: [{ sku: 'A1' }, { sku: 'B2' }] });
    const p = r.calls()[2];
    assert.deepStrictEqual(p, ['track', 'Purchase',
        { content_type: 'product', content_ids: ['A1', 'B2'], currency: 'NZD', value: 50 }, { eventID: 'ORD-9' }]);
});

test('test orders and TEST-/ADMIN- SKUs are never sent', () => {
    const r = run({ id: '123456789' });
    const m = r.ctx.MetaPixel;
    assert.equal(m.purchase({ total: 1, orderNumber: 'O', items: [{ sku: 'A1' }], is_test_order: true }).reason, 'test-order');
    assert.equal(m.purchase({ total: 1, orderNumber: 'O', items: [{ sku: 'A1' }], testMode: true }).reason, 'test-order');
    assert.equal(m.purchase({ total: 1, orderNumber: 'O', items: [{ sku: 'TEST-1' }] }).reason, 'test-sku');
    assert.equal(m.track('ViewContent', ['ADMIN-X'], 1).reason, 'test-sku');
    r.ctx.Ga4Ecommerce.viewItem({ sku: 'TEST-PRODUCT', retail_price: 0.5 });
    assert.equal(r.calls().length, 2, 'only init + PageView');
});

test('CSP allows the Meta hosts', () => {
    const csp = JSON.stringify(VERCEL);
    const dir = (n) => csp.match(new RegExp(n + ' [^;]*'))[0];
    assert.match(dir('script-src'), /https:\/\/connect\.facebook\.net/);
    assert.match(dir('connect-src'), /https:\/\/www\.facebook\.com/);
    assert.match(dir('img-src'), / https: /);
});

test('a live pixel id requires the consent banner and vendor list to name Meta', () => {
    // Dark ('' id): the copy must NOT claim a tag that is off. Lit: the Accept
    // the shopper gives has to have named Meta, or it is not consent to Meta.
    if (GTAG_SRC.includes("const META_PIXEL_ID = '';")) return;
    for (const f of ['js/consent-banner.js', 'js/legal-config.js']) {
        assert.match(fs.readFileSync(path.join(INK, f), 'utf8'), /\bMeta\b/,
            `${f} must name Meta before META_PIXEL_ID is set (plus the backend legalContent twin)`);
    }
});
