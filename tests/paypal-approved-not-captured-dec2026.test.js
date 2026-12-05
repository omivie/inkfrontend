/**
 * PayPal: approved in PayPal, never captured (order 2026120202, 2 Dec 2026).
 *
 * A buyer approved the payment in the PayPal window. The window could not
 * report back to the page, so the SDK fired onCancel/onError instead of
 * onApprove, the page showed a red "payment failed" message and never called
 * POST /api/orders/:n/capture-paypal. The order was cancelled an hour later.
 *
 * The SDK's "cancelled" and "error" are what it could SEE, not what PayPal
 * did. Both now ask the backend once before the page says anything:
 *   paid                       → the confirmation page
 *   409 PAYPAL_NOT_CAPTURED    → the ordinary cancelled/error message
 *   anything else (unknown)    → "do not pay again", never "try again"
 *
 * Backend half (5 Dec 2026): the capture route answers PAYPAL_NOT_CAPTURED
 * when PayPal holds no payment, and PayPal's approval webhook completes an
 * approved order without the page, about ten minutes after the approval.
 *
 * That makes ONE more thing necessary here: a buyer told "cancelled" who then
 * pays by card must not be charged twice if the PayPal approval landed after
 * all. So a card or wallet payment first asks about the PayPal order this
 * browser started (_paypalPaidInstead).
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const PAY_SRC = fs.readFileSync(path.join(__dirname, '..', 'inkcartridges', 'js', 'payment-page.js'), 'utf8');
const CANCELLED = 'PayPal payment was cancelled. You can try again or use a different payment method.';
const NOT_CAPTURED = { ok: false, code: 'PAYPAL_NOT_CAPTURED', error: 'PayPal did not complete this payment, so your order has not been paid. Try PayPal again or pay by card.' };

function loadPay(capture) {
    const calls = { capture: [], errors: [] };
    const storage = () => {
        const store = {};
        return { store, getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); }, removeItem: (k) => { delete store[k]; } };
    };
    const session = storage();
    const local = storage();
    const ctx = {
        document: { getElementById: () => null, addEventListener() {}, querySelectorAll: () => [] },
        sessionStorage: session,
        localStorage: local,
        window: { location: { origin: 'https://www.example', href: '', search: '' } },
        Cart: { items: [] },
        Auth: { isAuthenticated: () => false, getUser: () => null },
        API: {
            capturePaypal: async (n, id) => { calls.capture.push([n, id]); return capture(); },
            clearCart: async () => ({ ok: true }),
        },
        showToast() {},
        DebugLog: { log() {}, warn() {}, error() {} },
        TextEncoder, crypto: globalThis.crypto, setTimeout, clearTimeout, console, Promise,
    };
    vm.createContext(ctx);
    vm.runInContext(PAY_SRC + '\n;globalThis.__PP = PaymentPage;', ctx);
    const P = ctx.__PP;
    P.showError = (message, actions) => calls.errors.push({ message, actions: actions ? [...actions] : [] });
    P.buildOrderSnapshot = () => ({});
    return { P, calls, ctx, session, local };
}

test('the PayPal window closed but the buyer HAD approved: the page captures and goes to the confirmation', async () => {
    const { P, calls, ctx, local } = loadPay(() => ({ ok: true, data: { status: 'paid' } }));
    P._rememberPayPalOrder('2026120202', 'PP-1');

    assert.equal(await P._settlePayPalAfterClose(CANCELLED), 'paid');
    assert.deepEqual(calls.capture, [['2026120202', 'PP-1']]);
    assert.deepEqual(calls.errors, [], 'no red message over a payment that went through');
    assert.equal(ctx.window.location.href, '/order-confirmation?order=2026120202');
    assert.equal(local.store.paypalPending, undefined, 'the cross-window copy is cleared with the session one');
});

test('the buyer really cancelled (PAYPAL_NOT_CAPTURED): the ordinary message, nothing else', async () => {
    const { P, calls, ctx } = loadPay(() => NOT_CAPTURED);
    P._rememberPayPalOrder('2026120202', 'PP-1');

    assert.equal(await P._settlePayPalAfterClose(CANCELLED), 'shown');
    assert.equal(calls.capture.length, 1, 'asked once, never retried');
    assert.deepEqual(calls.errors, [{ message: CANCELLED, actions: [] }]);
    assert.equal(ctx.window.location.href, '');
});

test('no order was created by this click: nothing to ask, the ordinary message', async () => {
    const { P, calls } = loadPay(() => { throw new Error('must not be called'); });
    assert.equal(await P._settlePayPalAfterClose(CANCELLED), 'shown');
    assert.deepEqual(calls.capture, []);
    assert.deepEqual(calls.errors, [{ message: CANCELLED, actions: [] }]);
});

test('the backend cannot say (5xx, network down, rate limit): never "cancelled, try again"', async () => {
    const unknowns = [
        () => ({ ok: false, status: 500, code: 'INTERNAL_ERROR', error: 'Failed to capture PayPal payment' }),
        () => { throw new Error('Failed to fetch'); },
        () => ({ ok: false, code: 'RATE_LIMITED', error: 'Too many requests' }),
    ];
    for (const answer of unknowns) {
        const { P, calls } = loadPay(answer);
        P._rememberPayPalOrder('2026120202', 'PP-1');
        await P._settlePayPalAfterClose(CANCELLED);
        assert.equal(calls.errors.length, 1);
        assert.notEqual(calls.errors[0].message, CANCELLED);
        assert.ok(calls.errors[0].actions.includes('orders') || /do not pay again/.test(calls.errors[0].message), calls.errors[0].message);
    }
});

test('captureOutcome: PAYPAL_NOT_CAPTURED is "nothing was taken", in the backend\'s words', () => {
    const { P } = loadPay(() => NOT_CAPTURED);
    const out = P.captureOutcome(NOT_CAPTURED);
    assert.deepEqual([out.paid, out.notCaptured, out.message, [...out.actions]], [false, true, NOT_CAPTURED.error, []]);
    assert.doesNotMatch(out.message, /received|taken|do not pay again/i);
    assert.equal(P.captureOutcome({ ok: false, code: 'PAYPAL_NOT_CAPTURED' }).notCaptured, true, 'a missing message still reads as not captured');
});

test('both SDK exits ask the backend; a failed click forgets the previous click\'s PayPal order', () => {
    const cancel = PAY_SRC.slice(PAY_SRC.indexOf('onCancel: () => {'), PAY_SRC.indexOf('onError: (err) => {'));
    const error = PAY_SRC.slice(PAY_SRC.indexOf('onError: (err) => {'), PAY_SRC.indexOf("}).render('#paypal-button-container')"));
    for (const exit of [cancel, error]) {
        assert.match(exit, /return self\._settlePayPalAfterClose\('/);
        assert.doesNotMatch(exit, /self\.showError\(/, 'no message before the backend has answered');
    }
    const create = PAY_SRC.slice(PAY_SRC.indexOf('createOrder: async () => {'), PAY_SRC.indexOf('onApprove: async'));
    assert.ok(create.indexOf('self._pendingPayPalOrderId = null;') > 0
        && create.indexOf('self._pendingPayPalOrderId = null;') < create.indexOf('_createOrderSpendingToken('), 'reset before the order request');
});

test('a redirect return that lands in ANOTHER window still finds the order, by PayPal\'s token only', async () => {
    const { P, calls, ctx, session, local } = loadPay(() => ({ ok: true, data: { status: 'paid' } }));
    P._rememberPayPalOrder('2026120202', 'PP-1');
    session.removeItem('paypalPending');           // a different window: no sessionStorage of ours
    assert.equal(JSON.parse(local.store.paypalPending).paypal_order_id, 'PP-1');

    let out = await P.resumePayPalReturn('PP-OTHER');
    assert.equal(out.status, 'refused', 'another PayPal order\'s token is not ours');
    assert.deepEqual(calls.capture, []);

    out = await P.resumePayPalReturn('PP-1');
    assert.equal(out.status, 'navigated');
    assert.deepEqual(calls.capture, [['2026120202', 'PP-1']]);
    assert.equal(ctx.window.location.href, '/order-confirmation?order=2026120202');
});

test('an unmatched return says what happens next and never invites a second payment', async () => {
    const { P, calls } = loadPay(() => { throw new Error('must not be called'); });
    const out = await P.resumePayPalReturn('PP-1');
    assert.equal(out.status, 'refused');
    assert.deepEqual(calls.capture, []);
    assert.match(out.text, /email the confirmation within 15 minutes, so do not pay again/);
    assert.match(out.text, /027 474 0115/);
    assert.doesNotMatch(out.text, /try again|different payment method/i);
});

// ─── Before a card payment: ask about the PayPal order first ────────────────

function cardPress(capture) {
    const env = loadPay(capture);
    env.created = 0;
    env.P._orderPayload = async () => ({ payment_method: 'stripe' });
    env.P._createOrderSpendingToken = async () => { env.created++; return { ok: true, data: { order_number: 'CARD-1', client_secret: 'cs', total_amount: 35.98 } }; };
    return env;
}

test('card press after a PayPal "cancel" whose approval landed: PayPal is completed, NO card order is created', async () => {
    const { P, calls, ctx, ...env } = cardPress(() => ({ ok: true, data: { status: 'paid' } }));
    P._rememberPayPalOrder('2026120202', 'PP-1');
    const out = await P.createStripeOrder('stripe');
    assert.deepEqual({ ...out }, { status: 'navigated' });
    assert.deepEqual(calls.capture, [['2026120202', 'PP-1']]);
    assert.equal(ctx.window.location.href, '/order-confirmation?order=2026120202');
    assert.equal(env.local.store.paypalPending, undefined);
});

test('card press after a real PayPal cancel: asked once, then the card order goes ahead and PayPal is forgotten', async () => {
    const env = cardPress(() => NOT_CAPTURED);
    const { P, calls, local } = env;
    P._rememberPayPalOrder('2026120202', 'PP-1');
    const out = await P.createStripeOrder('stripe');
    assert.equal(out.status, 'confirm');
    assert.equal(env.created, 1);
    assert.equal(calls.capture.length, 1);
    assert.equal(local.store.paypalPending, undefined);
    await P.createStripeOrder('stripe');
    assert.equal(calls.capture.length, 1, 'a second press does not ask again');
});

test('card press when the backend cannot say: one warning and no card order; the next press goes ahead', async () => {
    const env = cardPress(() => ({ ok: false, status: 500, code: 'INTERNAL_ERROR', error: 'Failed to capture PayPal payment' }));
    const { P } = env;
    P._rememberPayPalOrder('2026120202', 'PP-1');
    await assert.rejects(() => P.createStripeOrder('stripe'), /do not pay again[\s\S]*press the payment button again/);
    assert.equal(env.created, 0, 'no card order while a PayPal payment may have gone through');
    const out = await P.createStripeOrder('stripe');
    assert.equal(out.status, 'confirm');
    assert.equal(env.created, 1);
});

test('card press: a PayPal order from another window is found in localStorage; an old one is not asked about', async () => {
    let env = cardPress(() => ({ ok: true, data: { status: 'paid' } }));
    env.local.setItem('paypalPending', JSON.stringify({ order_number: '2026120202', paypal_order_id: 'PP-1', at: Date.now() - 5 * 60 * 1000 }));
    assert.equal((await env.P.createStripeOrder('stripe')).status, 'navigated');

    env = cardPress(() => { throw new Error('must not be called'); });
    env.local.setItem('paypalPending', JSON.stringify({ order_number: '2026120202', paypal_order_id: 'PP-1', at: Date.now() - 61 * 60 * 1000 }));
    assert.equal((await env.P.createStripeOrder('stripe')).status, 'confirm');
    assert.deepEqual(env.calls.capture, []);

    env = cardPress(() => { throw new Error('must not be called'); });
    assert.equal((await env.P.createStripeOrder('stripe')).status, 'confirm', 'no PayPal order at all: no question asked');
});

test('a second PayPal click asks too, before its order request, and keeps the SDK\'s onError quiet', () => {
    const create = PAY_SRC.slice(PAY_SRC.indexOf('createOrder: async () => {'), PAY_SRC.indexOf('onApprove: async'));
    const ask = create.indexOf('if (await self._paypalPaidInstead())');
    assert.ok(ask > 0 && ask < create.indexOf('self._pendingPayPalOrderId = null;'), 'asked while the earlier PayPal order is still known');
    assert.ok(ask < create.indexOf('_createOrderSpendingToken('), 'asked before POST /api/orders');
    assert.match(create.slice(ask, ask + 700), /self\._refusalShown = true;\s*throw e;/);
});

test('every Stripe order goes through the PayPal question, before the order request', () => {
    const fn = PAY_SRC.slice(PAY_SRC.indexOf('        async createStripeOrder(idempotencyLabel) {'), PAY_SRC.indexOf('        async createStripeOrder(idempotencyLabel) {') + 1600);
    const ask = fn.indexOf("if (await this._paypalPaidInstead()) return { status: 'navigated' };");
    assert.ok(ask > 0 && ask < fn.indexOf('this._createOrderSpendingToken('), 'asked before POST /api/orders');
    assert.equal((PAY_SRC.match(/this\._createOrderSpendingToken\(await this\._orderPayload\('stripe'/g) || []).length, 1, 'one Stripe order call site');
});
