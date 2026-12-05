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
 * approved order without the page.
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
    assert.match(out.text, /email the confirmation within a few minutes, so do not pay again/);
    assert.match(out.text, /027 474 0115/);
    assert.doesNotMatch(out.text, /try again|different payment method/i);
});
