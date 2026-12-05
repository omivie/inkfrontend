/**
 * ERR-410 — POST /api/orders coupon refusals (backend note 29 Nov 2026 §1,
 * backend 88f7b2d, live since 29 Nov 01:39 UTC).
 *
 * A promo coupon is now counted inside the order request. A refusal leaves
 * the coupon ON THE CART, so every new attempt is refused the same way until
 * the shopper removes it. The message must therefore carry the button that
 * fixes it, and the page must never retry by itself.
 *
 *   PROMO_COUPON_ALREADY_USED (409, new)  → message + Remove coupon
 *   PROMO_COUPON_LIMIT_REACHED (409)      → same as ALREADY_USED
 *   PROMO_COUPON_UNAVAILABLE (503, new)   → message + Try again; 2nd 503 adds Remove
 *   DUPLICATE_REQUEST (409)               → message, Pay held ~5 s; 2nd → check orders
 *   PENDING_PAYMENT_IN_PROGRESS (409)     → message + order number + check orders (card had no case)
 *
 * Switch on error.code, never on the message; show the backend's message word
 * for word.
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..', 'inkcartridges');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const PAY_SRC = read('js/payment-page.js');
const CHECKOUT_SRC = read('js/checkout-page.js');

const MSG = {
    used: 'You have already used this coupon, or an unpaid order from the last hour is holding it.',
    limit: 'Coupon has reached its usage limit.',
    unavailable: 'We could not apply your coupon. Please try again.',
    dup: 'Order already being processed. Please wait.',
};

function loadPay({ answers = [], removeCoupon } = {}) {
    const calls = { createOrder: 0, errors: [], removeCoupon: 0, totals: 0, toasts: [], pending: 0 };
    const nodes = {};
    const node = (id) => (nodes[id] = nodes[id] || { id, textContent: '', innerHTML: '', disabled: false, dataset: {}, classList: { add() {}, remove() {} }, scrollIntoView() {}, querySelector: () => null });
    let i = 0;
    const timers = [];
    const ctx = {
        document: { getElementById: node, addEventListener() {}, querySelectorAll: () => [] },
        sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
        localStorage: { removeItem() {} },
        window: { location: { origin: 'https://www.example', href: '', search: '' } },
        Cart: { items: [{ id: 'p', quantity: 1, price: 10 }] },
        Auth: { isAuthenticated: () => true, getUser: () => ({ id: 'u1' }) },
        API: {
            getCart: async () => ({ ok: true, data: { summary: { subtotal: 10, shipping: 0, discount: 0 }, items: [] } }),
            createOrder: async () => { calls.createOrder++; const a = answers[Math.min(i++, answers.length - 1)]; return typeof a === 'function' ? a() : a; },
            cancelOrder: async () => ({ ok: true }),
            removeCoupon: async () => { calls.removeCoupon++; return removeCoupon ? removeCoupon() : { ok: true }; },
            checkPendingOrder: async () => { calls.pending++; return { ok: true, data: {} }; },
            extractErrorMessage: (r, d) => (r && r.error) || d,
        },
        showToast: (m) => calls.toasts.push(m),
        DebugLog: { log() {}, warn() {}, error() {} },
        computeDiscountBreakdown: () => ({ loyalty: 0, b2b: 0, other: 0 }),
        businessDiscountLabel: () => '',
        getGclid: () => null, getGaClientId: () => null,
        esc: (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'),
        TextEncoder, crypto: globalThis.crypto,
        // The DUPLICATE_REQUEST path waits 2 s before its pending check; the
        // cooldown re-enables Pay later. Run every timer at once, but record it.
        setTimeout: (fn, ms) => { timers.push(ms); fn(); return 0; }, clearTimeout() {},
        console, Promise,
    };
    vm.createContext(ctx);
    vm.runInContext(PAY_SRC + '\n;globalThis.__PP = PaymentPage;', ctx);
    const P = ctx.__PP;
    P.resetTurnstile = function () { this.turnstileToken = null; };
    P.checkoutData = { firstName: 'A', lastName: 'B', email: 'a@b.nz', phone: '', address1: '1 St', city: 'Akl', region: 'auckland', postcode: '1010' };
    P.calculateTotals = async () => { calls.totals++; };
    return { P, calls, nodes, timers };
}

async function refusalOf(P) {
    try { await P.createStripeOrder('stripe'); } catch (e) { return e; }
    throw new Error('expected a refusal');
}

test('ALREADY_USED: backend message word for word + Remove coupon, no retry', async () => {
    const { P, calls } = loadPay({ answers: [{ ok: false, code: 'PROMO_COUPON_ALREADY_USED', error: MSG.used }] });
    const e = await refusalOf(P);
    assert.equal(e.message, MSG.used);
    assert.equal(e.code, 'PROMO_COUPON_ALREADY_USED');
    assert.deepEqual([...e.actions], ['remove']);
    assert.equal(calls.createOrder, 1, 'never retries by itself');
});

test('LIMIT_REACHED is handled exactly like ALREADY_USED (old fixed text is gone)', async () => {
    const { P } = loadPay({ answers: [{ ok: false, code: 'PROMO_COUPON_LIMIT_REACHED', error: MSG.limit }] });
    const e = await refusalOf(P);
    assert.equal(e.message, MSG.limit);
    assert.deepEqual([...e.actions], ['remove']);
    assert.doesNotMatch(PAY_SRC, /This coupon has reached its usage limit\. Please remove it and try again\./);
});

test('UNAVAILABLE (503): Try again first; the second 503 also offers Remove coupon', async () => {
    const r503 = { ok: false, code: 'PROMO_COUPON_UNAVAILABLE', error: MSG.unavailable, status: 503 };
    const { P, calls } = loadPay({ answers: [r503, r503] });
    const first = await refusalOf(P);
    assert.equal(first.message, MSG.unavailable);
    assert.deepEqual([...first.actions], ['retry']);
    const second = await refusalOf(P);
    assert.deepEqual([...second.actions], ['retry', 'remove']);
    assert.equal(calls.createOrder, 2, 'each attempt was the shopper\'s press, not an auto retry');
});

test('a successful order resets the 503 count', async () => {
    const r503 = { ok: false, code: 'PROMO_COUPON_UNAVAILABLE', error: MSG.unavailable };
    const ok = { ok: true, data: { order_number: 'N1', client_secret: 'cs', total_amount: 10 } };
    const { P } = loadPay({ answers: [r503, ok, r503] });
    await refusalOf(P);
    await P.createStripeOrder('stripe');
    const again = await refusalOf(P);
    assert.deepEqual([...again.actions], ['retry']);
});

test('DUPLICATE_REQUEST: pending check still runs; then message + 5 s cooldown; second time → check your orders', async () => {
    const dup = { ok: false, code: 'DUPLICATE_REQUEST', error: MSG.dup };
    const { P, calls } = loadPay({ answers: [dup, dup] });
    const first = await refusalOf(P);
    assert.equal(calls.pending, 1, 'the existing check-pending path is kept');
    assert.equal(first.message, MSG.dup);
    assert.equal(first.cooldown, 5000);
    assert.deepEqual([...first.actions], []);
    const second = await refusalOf(P);
    assert.match(second.message, /wait a few minutes or check your orders/);
    assert.deepEqual([...second.actions], ['orders']);
    assert.equal(second.cooldown, undefined);
});

test('PENDING_PAYMENT_IN_PROGRESS on the CARD path names the order (409 details live at data.error.details)', async () => {
    const res = { ok: false, code: 'PENDING_PAYMENT_IN_PROGRESS', error: 'x', data: { error: { details: { order_number: 'ORD-77' } } } };
    const { P } = loadPay({ answers: [res] });
    const e = await refusalOf(P);
    assert.match(e.message, /still being processed \(order ORD-77\)\. Wait a minute/);
    assert.deepEqual([...e.actions], ['orders']);
});

test('handlePayment shows the refusal WITH its buttons and holds Pay during the cooldown', async () => {
    const dup = { ok: false, code: 'DUPLICATE_REQUEST', error: MSG.dup };
    const { P, nodes, timers } = loadPay({ answers: [dup] });
    const shown = [];
    P.showError = (m, a, flow) => shown.push({ m, a: a && [...a], flow });
    P.paymentElementReady = true;
    P.elements = { submit: async () => ({}) };
    nodes['pay-button-text'] = { textContent: 'Pay', innerHTML: '' };
    let cooled = 0;
    P.payCooldown = (ms) => { cooled = ms; };
    await P.handlePayment();
    assert.deepEqual(shown, [{ m: MSG.dup, a: [], flow: 'card' }]);
    assert.equal(cooled, 5000);
    assert.equal(nodes['pay-now-btn'].disabled, true, 'Pay stays disabled until the cooldown ends');
    assert.ok(timers.includes(2000), 'pending-check wait kept');
});

test('showError renders the escaped message and the right buttons; Try again only on the card flow', () => {
    const { P, nodes } = loadPay();
    P.showError('<b>x</b>', ['retry', 'remove'], 'card');
    const html = nodes['card-errors'].innerHTML;
    assert.match(html, /&lt;b&gt;x&lt;\/b&gt;/, 'backend text is escaped');
    assert.match(html, /data-refusal-action="retry"[^>]*>Try again</);
    assert.match(html, /data-refusal-action="remove"[^>]*>Remove coupon</);
    assert.equal(nodes['card-errors'].dataset.error, 'refusal');

    P.showError('m', ['retry', 'remove'], 'paypal');
    assert.doesNotMatch(nodes['card-errors'].innerHTML, /data-refusal-action="retry"/, 'PayPal popup cannot be reopened from here');
    assert.match(nodes['card-errors'].innerHTML, /data-refusal-action="remove"/);

    P.showError('m', ['orders'], 'wallet');
    assert.match(nodes['card-errors'].innerHTML, /<a href="\/account\/orders"[^>]*>Check your orders</);

    P.showError('plain');
    assert.doesNotMatch(nodes['card-errors'].innerHTML, /card-errors__action/);
});

test('Remove coupon: uses checkout-page\'s owner when mounted, clears the error, never re-submits', async () => {
    const { P, calls, nodes } = loadPay();
    P.showError('old', ['remove'], 'card');   // creates #card-errors with a refusal in it
    let owner = 0;
    P.removeCoupon = async () => { owner++; };
    let pressed = 0;
    P.handlePayment = async () => { pressed++; };
    await P.removeCouponAfterRefusal();
    assert.equal(owner, 1);
    assert.equal(calls.removeCoupon, 0, 'the checkout owner does the DELETE');
    assert.equal(nodes['card-errors'].innerHTML, '');
    assert.equal(pressed, 0, 'no automatic retry after removing');
    assert.match(calls.toasts[0], /Coupon removed/);
});

test('Remove coupon without checkout-page: DELETE /api/cart/coupon + totals refresh; a failure keeps the button', async () => {
    const { P, calls, nodes } = loadPay();
    await P.removeCouponAfterRefusal();
    assert.equal(calls.removeCoupon, 1);
    assert.equal(calls.totals, 1);

    const bad = loadPay({ removeCoupon: () => ({ ok: false, code: 'INTERNAL_ERROR', error: 'boom' }) });
    await bad.P.removeCouponAfterRefusal();
    assert.match(bad.nodes['card-errors'].innerHTML, /couldn’t remove the coupon/);
    assert.match(bad.nodes['card-errors'].innerHTML, /data-refusal-action="remove"/);
});

test('every order flow routes through orderRefusal: card/wallet (createStripeOrder), PayPal, points', () => {
    assert.match(PAY_SRC, /const refusal = this\.orderRefusal\(errorCode, orderResponse\);/);
    assert.match(PAY_SRC, /const refusal = self\.orderRefusal\(errorCode, response\);/);
    assert.match(PAY_SRC, /\/\^PROMO_COUPON_\/\.test\(code\)[\s\S]{0,120}this\.orderRefusal\(code, res\)/);
    assert.match(PAY_SRC, /this\.showError\(err\.message \|\| 'Payment failed\. Please try again\.', err\.actions, 'wallet'\)/);
});

test('points order: a coupon refusal carries Remove coupon', async () => {
    const { P } = loadPay({ answers: [{ ok: false, code: 'PROMO_COUPON_ALREADY_USED', error: MSG.used }] });
    P._orderPayload = async () => ({});
    const out = await P.createPointsOrder();
    assert.equal(out.status, 'refused');
    assert.equal(out.text, MSG.used);
    assert.deepEqual([...out.actions], ['remove']);
});

test('checkout-page: ONE remove owner shared by the pill and PaymentPage', () => {
    assert.match(CHECKOUT_SRC, /async removeAppliedCoupon\(\)/);
    assert.match(CHECKOUT_SRC, /PaymentPage\.removeCoupon = \(\) => this\.removeAppliedCoupon\(\);/);
    assert.match(CHECKOUT_SRC, /await this\.removeAppliedCoupon\(\);\s*\} catch \(err\) \{/);
    assert.equal((CHECKOUT_SRC.match(/API\.removeCoupon\(/g) || []).length, 1, 'one DELETE call site');
});

test('a refusal shown by PayPal createOrder is not painted over by the SDK\'s onError', () => {
    assert.match(PAY_SRC, /self\.showError\(refusal\.message, refusal\.actions, 'paypal'\);\s*\/\/[^\n]*\n[^\n]*\n\s*self\._refusalShown = true;/);
    const onError = PAY_SRC.slice(PAY_SRC.indexOf('onError: (err) => {'), PAY_SRC.indexOf('onError: (err) => {') + 700);
    const skip = onError.indexOf('if (self._refusalShown) { self._refusalShown = false; return; }');
    assert.ok(skip > 0 && skip < onError.indexOf('Something went wrong with PayPal'), 'skip runs before the generic message');
});

test('the DUPLICATE_REQUEST hold survives updatePayButton() calls during the cooldown', () => {
    const { P, nodes } = loadPay();
    P.paymentElementReady = true;
    nodes['pay-now-btn'] = { disabled: false, dataset: {} };
    P._cooldownUntil = Date.now() + 5000;   // what payCooldown sets
    P.updatePayButton();                     // e.g. a Turnstile callback mid-hold
    assert.equal(nodes['pay-now-btn'].disabled, true, 'a repaint must not re-enable Pay during the hold');
    P._cooldownUntil = 0;                    // what the timer does
    P.updatePayButton();
    assert.equal(nodes['pay-now-btn'].disabled, false, 'after the hold Pay comes back');
    const fn = PAY_SRC.slice(PAY_SRC.indexOf('        payCooldown(ms) {'), PAY_SRC.indexOf('        payCooldown(ms) {') + 900);
    assert.ok(fn.indexOf('this._cooldownUntil = Date.now() + ms;') < fn.indexOf('setTimeout('), 'deadline set before the timer');
    assert.match(fn, /setTimeout\(\(\) => \{\s*this\._cooldownUntil = 0;/);
});

// ═══ Handoff 30 Nov 2026 3g — PayPal capture outcomes, ONE reader ═══════════
test('3g captureOutcome: revenue status = paid; NOT_OPEN = verbatim + contact; 5xx = orders; never retry', () => {
    const { P } = loadPay();
    assert.equal(P.captureOutcome({ ok: true, data: { status: 'paid' } }).paid, true);
    assert.equal(P.captureOutcome({ ok: true, data: { status: 'processing', message: 'Payment already captured' } }).paid, true,
        'a retried capture answers 200 with the CURRENT status');
    const closed = P.captureOutcome({ ok: false, code: 'PAYPAL_CAPTURED_ORDER_NOT_OPEN', error: 'Backend words.' });
    assert.deepEqual([closed.paid, closed.message, [...closed.actions]], [false, 'Backend words.', ['contact']]);
    const five = P.captureOutcome({ ok: false, status: 500, code: 'INTERNAL_ERROR', error: 'Payment received but the order status could not be confirmed. Check your orders before trying again.' });
    assert.deepEqual([...five.actions], ['orders']);
    for (const o of [closed, five]) assert.ok(!o.actions.includes('retry'));
});

test('3g both capture paths use captureOutcome; the dead `.error?.message` read is gone', () => {
    const code = PAY_SRC;
    assert.equal((code.match(/captureOutcome\(/g) || []).length, 5, 'definition + onApprove + resumePayPalReturn + _settlePayPalAfterClose + _paypalPaidInstead');
    assert.doesNotMatch(code, /captureResponse\.error\?\.message/);
});
