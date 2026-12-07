/**
 * Cancelling a stale order before a card retry (Dec 2026 audit, A2).
 *
 * The page cancels a stale PayPal order (POST /api/orders/:n/cancel) and then
 * asks the buyer to press Pay again, which creates a NEW order. The backend now
 * asks PayPal first (read-only) and refuses to cancel an order PayPal has
 * already completed. _cancelStaleOrder turns its answer into one of three:
 *   409 ORDER_ALREADY_PAID    → 'paid': the confirmation page, no new order
 *   503 PAYPAL_STATUS_UNKNOWN → 'stop': "do not pay again" copy, no new order
 *   200 (cancelled)           → 'cancelled': carry on exactly as before
 *
 * And POST /api/orders itself can answer 409 ORDER_ALREADY_PAID: before a
 * replay lets this cart's PayPal order go, the backend asks PayPal and finds it
 * already paid. Card, PayPal and points all go to the confirmation page; a next
 * press would otherwise walk past the paid order into a second charge.
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const PAY_SRC = fs.readFileSync(path.join(__dirname, '..', 'inkcartridges', 'js', 'payment-page.js'), 'utf8');

const ALREADY_PAID = {
    ok: false, code: 'ORDER_ALREADY_PAID', error: 'Your PayPal payment for this order went through.',
    data: { ok: false, error: { code: 'ORDER_ALREADY_PAID', message: 'Your PayPal payment for this order went through.', details: { order_number: '2026120701' } } },
};
// The card press finds this cart's earlier PayPal order still pending.
const STALE_PAYPAL_DUPLICATE = { ok: true, data: { is_duplicate: true, order_number: '2026120701', payment_method: 'paypal' } };

function loadPay(cancelAnswer, orderAnswer = () => STALE_PAYPAL_DUPLICATE) {
    const calls = { cancel: [], createOrder: 0, errors: [] };
    let paypalConfig = null;
    const storage = () => {
        const store = {};
        return { store, getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); }, removeItem: (k) => { delete store[k]; } };
    };
    const ctx = {
        document: { getElementById: (id) => (id === 'paypal-button-container' ? { innerHTML: '' } : null), addEventListener() {}, querySelectorAll: () => [] },
        paypal: { Buttons: (cfg) => { paypalConfig = cfg; return { render: () => Promise.resolve() }; } },
        sessionStorage: storage(),
        localStorage: storage(),
        window: { location: { origin: 'https://www.example', href: '', search: '' } },
        Cart: { items: [] },
        Auth: { isAuthenticated: () => false, getUser: () => null },
        API: {
            cancelOrder: async (n) => { calls.cancel.push(n); return cancelAnswer(); },
            clearCart: async () => ({ ok: true }),
        },
        showToast() {},
        DebugLog: { log() {}, warn() {}, error() {} },
        TextEncoder, crypto: globalThis.crypto, setTimeout, clearTimeout, console, Promise,
    };
    vm.createContext(ctx);
    vm.runInContext(PAY_SRC + '\n;globalThis.__PP = PaymentPage;', ctx);
    const P = ctx.__PP;
    P.buildOrderSnapshot = () => ({});
    P._paypalPaidInstead = async () => false;
    P._orderPayload = async () => ({});
    P.showError = (message, actions, where) => calls.errors.push({ message, where });
    P._createOrderSpendingToken = async () => { calls.createOrder++; return orderAnswer(); };
    // The PayPal button's own createOrder/onError, as the SDK would call them.
    const paypalButton = () => { P.initPayPalButton(); return paypalConfig; };
    return { P, calls, ctx, paypalButton };
}

test('409 ORDER_ALREADY_PAID: the confirmation page, and no new order', async () => {
    const { P, calls, ctx } = loadPay(() => ({ ok: false, code: 'ORDER_ALREADY_PAID', error: 'Your PayPal payment for this order went through.' }));

    assert.equal(await P._cancelStaleOrder('2026120701'), 'paid');
    assert.equal(ctx.window.location.href, '/order-confirmation?order=2026120701');

    ctx.window.location.href = '';
    const out = await P.createStripeOrder('stripe');
    assert.deepEqual({ ...out }, { status: 'navigated' });
    assert.equal(ctx.window.location.href, '/order-confirmation?order=2026120701');
    assert.equal(calls.createOrder, 1, 'only the press that found the duplicate; nothing new');
});

test('503 PAYPAL_STATUS_UNKNOWN: stops with "do not pay again", the order is kept, and no new order', async () => {
    const { P, calls, ctx } = loadPay(() => ({ ok: false, code: 'PAYPAL_STATUS_UNKNOWN', status: 503, error: 'We could not confirm your PayPal payment just now.' }));

    assert.equal(await P._cancelStaleOrder('2026120701'), 'stop');

    await assert.rejects(P.createStripeOrder('stripe'), (err) => {
        assert.equal(err.message, P.PAYPAL_UNCONFIRMED_MESSAGE);
        assert.match(err.message, /do not pay again/);
        return true;
    });
    assert.equal(ctx.window.location.href, '', 'not sent to a confirmation');
    assert.equal(calls.createOrder, 1, 'no retry created an order');
});

test('200 cancelled: carries on as before (the next press makes the new order)', async () => {
    const { P, calls, ctx } = loadPay(() => ({ ok: true, data: { cancelled: true } }));

    assert.equal(await P._cancelStaleOrder('2026120701'), 'cancelled');

    await assert.rejects(P.createStripeOrder('stripe'), /A previous payment attempt was cleared\. Please click Pay again\./);
    assert.equal(ctx.window.location.href, '');
    assert.deepEqual(calls.cancel, ['2026120701', '2026120701']);
});

// ═══ 409 ORDER_ALREADY_PAID from POST /api/orders (the replay check) ═══════

test('card: POST /orders answers ORDER_ALREADY_PAID → confirmation page, no second POST', async () => {
    const { P, calls, ctx } = loadPay(() => { throw new Error('no cancel expected'); }, () => ALREADY_PAID);

    const out = await P.createStripeOrder('stripe');
    assert.deepEqual({ ...out }, { status: 'navigated' });
    assert.equal(ctx.window.location.href, '/order-confirmation?order=2026120701');
    assert.equal(calls.createOrder, 1);
    assert.deepEqual(calls.cancel, []);
});

test('PayPal: POST /orders answers ORDER_ALREADY_PAID → confirmation page, no second POST, onError stays quiet', async () => {
    const { P, calls, ctx, paypalButton } = loadPay(() => { throw new Error('no cancel expected'); }, () => ALREADY_PAID);
    const button = paypalButton();

    await assert.rejects(button.createOrder());
    assert.equal(ctx.window.location.href, '/order-confirmation?order=2026120701');
    assert.equal(calls.createOrder, 1);
    assert.equal(P._refusalShown, true);
    await button.onError(new Error('from the SDK'));
    assert.deepEqual(calls.errors, [], 'no "use a different payment method" over a paid order');
});

test('points: POST /orders answers ORDER_ALREADY_PAID → confirmation page, no second POST', async () => {
    const { P, calls, ctx } = loadPay(() => { throw new Error('no cancel expected'); }, () => ALREADY_PAID);

    const out = await P.createPointsOrder();
    assert.deepEqual({ ...out }, { status: 'navigated' });
    assert.equal(ctx.window.location.href, '/order-confirmation?order=2026120701');
    assert.equal(calls.createOrder, 1);
});

// ═══ PayPal button: a stale duplicate it cannot cancel ═════════════════════

test('PayPal stale duplicate, cancel 503: "do not pay again" shown by the page, onError quiet, no retry order', async () => {
    const { P, calls, ctx, paypalButton } = loadPay(() => ({ ok: false, code: 'PAYPAL_STATUS_UNKNOWN', status: 503 }));
    const button = paypalButton();

    await assert.rejects(button.createOrder());
    assert.deepEqual(calls.errors, [{ message: P.PAYPAL_UNCONFIRMED_MESSAGE, where: 'paypal' }]);
    assert.equal(P._refusalShown, true);
    assert.equal(calls.createOrder, 1, 'no retry with a fresh key');
    assert.equal(ctx.window.location.href, '');
    await button.onError(new Error('from the SDK'));
    assert.equal(calls.errors.length, 1, 'onError adds nothing on top');
});

test('PayPal stale duplicate, cancel 409 ORDER_ALREADY_PAID: confirmation page, message shown by the page, onError quiet', async () => {
    const { P, calls, ctx, paypalButton } = loadPay(() => ALREADY_PAID);
    const button = paypalButton();

    await assert.rejects(button.createOrder());
    assert.equal(ctx.window.location.href, '/order-confirmation?order=2026120701');
    assert.deepEqual(calls.errors, [{ message: 'Your earlier payment for this order went through.', where: 'paypal' }]);
    assert.equal(P._refusalShown, true);
    assert.equal(calls.createOrder, 1);
    await button.onError(new Error('from the SDK'));
    assert.equal(calls.errors.length, 1);
});
