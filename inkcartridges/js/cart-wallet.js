/**
 * Apple Pay / Google Pay straight from the cart (ERR-305)
 * =============================================================================
 * FE master checklist (5 Oct 2026) item 2. The wallet button used to appear
 * only on /payment, after the shopper had typed name, email, phone and
 * address. Here it sits under "Proceed to Checkout" and the wallet sheet
 * supplies all of that, so cart → paid order takes no typing.
 *
 * LIVE for every shopper since 6 Oct (Config.DARK_FEATURES.cartWallet === true,
 * ERR-309; the owner waived the real-device test). /cart?wallet=1 still forces
 * it on for one visit when the flag is off.
 *
 * FIRST PAINT (item 20, 8 Oct). The owner: "the 'Pay instantly' option appears
 * too late". It used to run every step one after the other and keep the box
 * `hidden` until Stripe's `ready`, so the whole wait read as a button popping
 * in at 3.3 s (cold). Now:
 *   1. The box ships VISIBLE as data-wallet="loading": the "or pay instantly"
 *      divider plus a 48px placeholder hold the space from the first paint,
 *      and the Stripe button replaces the placeholder in place. Only none /
 *      error / off hide it. A device Stripe found NO wallet on is remembered
 *      (localStorage NO_WALLET_KEY) and skips the placeholder next visit.
 *   2. Stripe.js and payment-page.js start loading at init, in parallel with
 *      the cart's own load (cart.html also preconnects to Stripe).
 *      payment-page.js is awaited only where it is used, in _confirm.
 *   3. The Express Checkout Element mounts on the cart's first lines with a
 *      PROVISIONAL amount (STRIPE_MIN_NZD_CENTS) instead of waiting for the
 *      server total. Two guards keep every figure the server's: the box turns
 *      `ready` only when the ECE is ready AND _settle() has applied the server
 *      total (_serverAmount), and the `click` handler never opens the sheet
 *      while the amount is provisional.
 *
 * ONE ORDER PATH. The order is created by PaymentPage.createStripeOrder — the
 * same function, with the same duplicate / idempotency / error-code triage, that
 * the card form and the /payment wallet row use. payment-page.js is loaded
 * lazily (only when the wallet is enabled) and its bootstrap does nothing off
 * /payment. We call it on a context made with Object.create(PaymentPage), which
 * carries this sale's cartItems / checkoutData / totals / turnstileToken and
 * overrides the three UI hooks (showError, showEmailVerificationRequired,
 * resetTurnstile) so their messages land on the cart.
 *
 * MONEY. Every figure comes from the server: the cart summary (subtotal,
 * discount, total, shipping estimate) and POST /api/shipping/options for the
 * address the wallet hands us. The sheet's total is subtotal − discount + the
 * server's fee for that address: the SAME display arithmetic payment-page.js
 * does for its own wallet row. The charge itself is the PaymentIntent the
 * backend creates at POST /api/orders, priced server-side.
 *
 * REGION. The wallet gives `state` (administrativeArea), which NZ wallets
 * often leave blank. We match it against the checkout's 16 regions and send
 * the slug when it matches. When it does not, the order goes WITHOUT a region
 * — never a guess: a wrong region is a wrong delivery record. BF-100 (backend,
 * 2026-10-06): `shipping_address.region` is optional; POST /api/orders zones
 * by `postal_code` first, exactly as /api/shipping/options does, and stores
 * `shipping_region` empty. `city` and a 4-digit `postal_code` stay required.
 * delivery_type is OMITTED, never guessed (the ERR-25x rule payment-page.js
 * documents): the order is priced at the URBAN rate for the postcode's zone and
 * `orders.delivery_type` stays NULL. The sheet asks /api/shipping/options
 * without delivery_type too, so the figure shown is the figure charged. A
 * rural wallet address therefore pays the urban rate — accepted by the owner.
 *
 * GUEST BOT CHECK. POST /api/orders needs a Turnstile token for a guest. An
 * invisible widget runs as soon as the wallet mounts and re-runs every 240s
 * (tokens live 300s). The sheet cannot open while we wait (Stripe's `click`
 * must resolve synchronously-ish), so a tap before the token exists says so
 * and asks for a second tap.
 */
const CartWallet = {
    STRIPE_JS: 'https://js.stripe.com/v3/',
    TURNSTILE_JS: 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit',
    // UNVERSIONED on purpose. The deploy stamp rewrites ?v= in HTML only, so a
    // token written here would go stale on the next payment-page.js change and
    // be served immutable (tests/page-load-latency-sep2026.test.js §2). An
    // unversioned URL revalidates on every load, so it is always this build.
    PAYMENT_PAGE_JS: '/js/payment-page.js',
    STRIPE_MIN_NZD_CENTS: 50,
    READY_TIMEOUT_MS: 8000,
    TURNSTILE_REFRESH_MS: 240000,
    /** localStorage: '1' when Stripe found no wallet on this device (item 20). */
    NO_WALLET_KEY: 'inkc.cartWallet.noDevice',

    /** checkout.html's region <select> values — the slugs the order API takes. */
    REGIONS: ['northland', 'auckland', 'waikato', 'bay-of-plenty', 'gisborne', 'hawkes-bay',
        'taranaki', 'manawatu-wanganui', 'wellington', 'tasman', 'nelson', 'marlborough',
        'west-coast', 'canterbury', 'otago', 'southland'],

    state: 'off',          // off | loading | ready | none | error — mirrored to data-wallet
    stripe: null,
    elements: null,
    ece: null,
    shipping: null,        // last server answer for the wallet's address
    turnstileToken: null,
    turnstileWidgetId: undefined,
    _refreshTimer: null,
    _serverAmount: false,  // true once the sheet's amount is the SERVER's total
    _deviceHasWallet: undefined,
    _pageP: null,          // payment-page.js load, started at init, awaited in _confirm
    _pageFailed: false,

    /** PURE. Flag on, or ?wallet=1 for one visit. */
    isEnabled(config, search) {
        if (config && config.DARK_FEATURES && config.DARK_FEATURES.cartWallet === true) return true;
        try { return new URLSearchParams(search || '').get('wallet') === '1'; } catch (_) { return false; }
    },

    /**
     * PURE. A wallet `state` → one of REGIONS, or '' when it is not one.
     * Same folding as AddressAutocomplete._slugifyRegion (address-autocomplete.js),
     * which the cart page does not load.
     */
    regionSlug(value) {
        if (!value) return '';
        let slug = String(value).toLowerCase()
            .normalize('NFD').replace(/[̀-ͯ]/g, '')
            .replace(/['’]/g, '').replace(/[\s_]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '')
            .replace(/-region$/, '');
        if (slug === 'manawatu-whanganui') slug = 'manawatu-wanganui';
        return this.REGIONS.includes(slug) ? slug : '';
    },

    /** PURE. The backend requires a 4-digit postal_code (BF-100). */
    isNzPostcode(value) {
        return /^\d{4}$/.test(String(value == null ? '' : value).trim());
    },

    /**
     * PURE. The wallet's confirm payload → the checkoutData shape that
     * PaymentPage.createStripeOrder reads. Returns { data } or { error }.
     */
    toCheckoutData(ev, shipping) {
        const ship = (ev && ev.shippingAddress) || {};
        const addr = ship.address || {};
        const bill = (ev && ev.billingDetails) || {};
        const name = String(ship.name || bill.name || '').trim().replace(/\s+/g, ' ');
        const cut = name.lastIndexOf(' ');
        const region = this.regionSlug(addr.state);
        if (String(addr.country || '').toUpperCase() !== 'NZ') return { error: 'We deliver within New Zealand only.' };
        if (!name || !addr.line1 || !addr.city || !addr.postal_code) return { error: 'That address is incomplete.' };
        if (!this.isNzPostcode(addr.postal_code)) return { error: 'That postcode is not a 4-digit New Zealand postcode.' };
        if (!bill.email) return { error: 'Your wallet did not share an email address.' };
        if (!shipping || !Number.isFinite(shipping.fee)) return { error: 'We could not price delivery to that address.' };
        return {
            data: {
                firstName: cut > 0 ? name.slice(0, cut) : name,
                lastName: cut > 0 ? name.slice(cut + 1) : '',
                email: String(bill.email).trim(),
                phone: String(bill.phone || ship.phone || '').trim(),
                address1: addr.line1,
                address2: addr.line2 || '',
                city: addr.city,
                region,   // '' when `state` matched none — payment-page omits it (BF-100)
                postcode: String(addr.postal_code).trim(),
                // deliveryType: OMITTED — never guessed (see header).
                estimatedShipping: shipping.fee,
                shippingTier: shipping.tier || '',
                shippingZone: shipping.zone || '',
                // A wallet address is not saved to the account behind the shopper's back.
                saveAddress: false,
                orderNotes: '',
                source: 'cart-wallet',
            },
        };
    },

    _box() { return document.getElementById('cart-wallet'); },

    /** ?wallet-debug=1: keep the box visible and print WHY in its status line (ERR-316). */
    _debug() {
        try { return /[?&]wallet-debug=1\b/.test(window.location.search); } catch (_) { return false; }
    },

    _setState(state, why) {
        this.state = state;
        this.why = why || '';
        const box = this._box();
        if (box) {
            box.dataset.wallet = state;
            if (why) box.dataset.walletWhy = why;
            // `loading` stays VISIBLE: the divider + 48px placeholder hold the
            // button's space from the first paint (item 20).
            const debug = this._debug();
            box.hidden = !(state === 'ready' || state === 'loading') && !debug;
            // On www, DebugLog is off: this line is the only way to read why the
            // buttons are missing on a real device ("is there no card?").
            if (debug) this._say('Wallet: ' + state + (why ? ' (' + why + ')' : ''));
        }
    },

    /** How long a "this device has no wallet" answer is trusted before we ask Stripe again. */
    NO_WALLET_TTL_MS: 7 * 24 * 60 * 60 * 1000,

    /**
     * The memory used to be a bare '1' kept FOREVER, so a browser that had no
     * card on its first visit never offered Google Pay again after a card was
     * added (owner, 12 Oct: "there's no card?"). It now holds the time it was
     * written and expires; a legacy '1' counts as expired. ?wallet-debug=1
     * ignores it.
     */
    _remembersNoWallet() {
        if (this._debug()) return false;
        try {
            const at = Number(localStorage.getItem(this.NO_WALLET_KEY));
            return at > 1 && Date.now() - at < this.NO_WALLET_TTL_MS;
        } catch (_) { return false; }
    },

    _rememberNoWallet(none) {
        try {
            if (none) localStorage.setItem(this.NO_WALLET_KEY, String(Date.now()));
            else localStorage.removeItem(this.NO_WALLET_KEY);
        } catch (_) { /* storage blocked: the placeholder simply shows again */ }
    },

    /**
     * Runs as the (deferred) script evaluates, before DOMContentLoaded. The
     * markup ships data-wallet="loading" and visible; this corrects it at once
     * when the flag is off, or when this device is known to have no wallet.
     */
    prepaint() {
        if (!this._box()) return;
        if (!this.isEnabled(typeof Config !== 'undefined' ? Config : null, window.location.search)) {
            this._setState('off', 'flag');
        } else if (this._remembersNoWallet()) {
            this._setState('none', 'remembered-no-wallet');
        } else {
            this._setState('loading');
        }
    },

    _say(text) {
        const el = document.getElementById('cart-wallet-status');
        if (!el) return;
        el.textContent = text || '';
        el.hidden = !text;
    },

    _load(src, test) {
        if (test()) return Promise.resolve(true);
        return new Promise((resolve) => {
            const s = document.createElement('script');
            s.src = src;
            s.async = true;
            s.onload = () => resolve(test());
            s.onerror = () => resolve(false);
            document.head.appendChild(s);
        });
    },

    _summary() { return (typeof Cart !== 'undefined' && Cart.serverSummary) || null; },

    CHECK_TEXT: 'One moment — finishing a quick security check. Tap again in a few seconds.',

    /** Server cents for subtotal − discount + fee, or NaN when any part is missing. */
    _amountCents(fee) {
        const s = this._summary() || {};
        const ok = (n) => typeof n === 'number' && Number.isFinite(n);
        if (!ok(s.subtotal) || !ok(s.discount) || !ok(fee)) return NaN;
        return Math.round((s.subtotal - s.discount + fee) * 100);
    },

    /** The cart's own estimate, as the sheet's first shipping rate. */
    _initialRate() {
        const s = this._summary() || {};
        const fee = s.qualifies_for_free_shipping === true ? 0
            : (typeof s.shipping === 'number' && Number.isFinite(s.shipping) ? s.shipping : NaN);
        if (!Number.isFinite(fee)) return null;
        return { id: 'nz-standard', displayName: fee === 0 ? 'Free NZ delivery' : 'NZ delivery (estimate)', amount: Math.round(fee * 100) };
    },

    _items() {
        return ((typeof Cart !== 'undefined' && Cart.items) || []).map((i) => ({ product_id: i.id, quantity: i.quantity }));
    },

    /**
     * The server total in cents when the cart can be paid by wallet, else NaN.
     * A $0 total (points pay the whole order, ERR-362) is never a wallet order:
     * Stripe cannot charge it and the backend refuses it (POINTS_PAYMENT_REQUIRED).
     */
    _eligibleCents() {
        const s = this._summary() || {};
        if (s.total === 0) return NaN;
        const rate = this._initialRate();
        const cents = rate ? this._amountCents(rate.amount / 100) : NaN;
        return this._items().length > 0 && cents >= this.STRIPE_MIN_NZD_CENTS ? cents : NaN;
    },

    _cartReady() {
        if (typeof CartDeepLink !== 'undefined' && CartDeepLink._waitForCartReady) {
            return Promise.resolve(CartDeepLink._waitForCartReady());
        }
        // /checkout's express row (ERR-316 phase 3) has no deep-link module and
        // no cart summary painter to call sync(): wait for Cart's own first
        // server read instead, capped so a dead API cannot hold the box forever.
        return new Promise((resolve) => {
            const t0 = Date.now();
            const tick = () => {
                if (typeof Cart === 'undefined' || Cart.loading === false || Date.now() - t0 > 8000) resolve(true);
                else setTimeout(tick, 100);
            };
            tick();
        });
    },

    /** Resolves as soon as the cart holds a line (its localStorage copy), or when it is ready. */
    async _firstItemsOr(ready) {
        let done = false;
        ready.then(() => { done = true; }, () => { done = true; });
        while (!done && !this._items().length) await new Promise((r) => setTimeout(r, 50));
    },

    /** `ready` needs BOTH: Stripe found a wallet, and the amount is the server's. */
    _maybeReady() {
        if (this._pageFailed || this.state === 'off') return;
        if (this._deviceHasWallet && this._serverAmount) this._setState('ready');
    },

    /**
     * Apply the cart's SERVER total to the mounted element. The only place
     * _serverAmount turns true. Ineligible (emptied, unpriced) ⇒ hide.
     */
    _settle() {
        if (!this.elements) return;
        const cents = this._eligibleCents();
        if (!(cents >= this.STRIPE_MIN_NZD_CENTS)) {
            this._serverAmount = false;
            if (this.state === 'ready' || this.state === 'loading') this._setState('none', 'no-server-total');
            return;
        }
        if (cents !== this._amount) {
            this.elements.update({ amount: cents });
            this._amount = cents;
        }
        this._serverAmount = true;
        this._maybeReady();
    },

    async init() {
        const box = this._box();
        if (!box) return;
        if (!this.isEnabled(typeof Config !== 'undefined' ? Config : null, window.location.search)) {
            this._setState('off', 'flag');
            return;
        }
        // A remembered no-wallet device keeps its box hidden while we load; a
        // later `ready` with a wallet still shows it (and clears the memory).
        if (!(this.state === 'none' && this.why === 'remembered-no-wallet')) this._setState('loading');

        // Item 20: start Stripe.js and payment-page.js NOW, in parallel with the
        // cart's own load. payment-page.js is awaited only in _confirm.
        const stripeP = this._load(this.STRIPE_JS, () => typeof Stripe === 'function');
        if (!this._pageP) {
            this._pageP = this._load(this.PAYMENT_PAGE_JS, () => typeof PaymentPage !== 'undefined');
            this._pageP.then((ok) => {
                if (ok) return;
                this._pageFailed = true;
                this._setState('error', 'payment-page-js');
            });
        }
        const cartReady = this._cartReady();

        // Mount on the cart's first lines; an empty local cart waits for the server's.
        await this._firstItemsOr(cartReady);
        if (!this._items().length) {
            this._setState('none', 'no-server-total');
            return;
        }

        const okStripe = await stripeP;
        if (!okStripe || typeof Config === 'undefined' || !Config.STRIPE_PUBLISHABLE_KEY) {
            this._setState('error', !okStripe ? 'stripe-js' : 'no-key');
            return;
        }
        if (this.ece || this._pageFailed) return; // a re-entrant init already mounted, or the page JS failed

        this.isGuest = typeof Auth === 'undefined' || !Auth.isAuthenticated();
        if (this.isGuest) this._startTurnstile();

        // PROVISIONAL amount until _settle() applies the server total. Neither
        // the box (`ready`) nor the sheet (`click`) can be used before that.
        const now = this._eligibleCents();
        this._serverAmount = false;
        this._amount = now >= this.STRIPE_MIN_NZD_CENTS ? now : this.STRIPE_MIN_NZD_CENTS;

        this.stripe = Stripe(Config.STRIPE_PUBLISHABLE_KEY);
        this.elements = this.stripe.elements({ mode: 'payment', amount: this._amount, currency: 'nzd' });
        this.ece = this.elements.create('expressCheckout', {
            // 'always' — see payment-page.js initExpressCheckout (ERR-268).
            paymentMethods: { applePay: 'always', googlePay: 'always', link: 'never' },
            emailRequired: true,
            phoneNumberRequired: true,
            shippingAddressRequired: true,
            allowedShippingCountries: ['NZ'],
            buttonHeight: 48,
            // Apple Pay and Google Pay side by side when both are offered, as on
            // smartink's cart (owner, 12 Oct). One wallet still fills the row.
            layout: { maxColumns: 2, maxRows: 1, overflow: 'auto' },
        });

        const timer = setTimeout(() => { if (this.state === 'loading') this._setState('error', 'ready-timeout'); }, this.READY_TIMEOUT_MS);
        this.ece.on('ready', ({ availablePaymentMethods: apm } = {}) => {
            clearTimeout(timer);
            const any = !!(apm && Object.values(apm).some(Boolean));
            this._deviceHasWallet = any;
            this._rememberNoWallet(!any);
            if (!any) { this._setState('none', 'no-wallet-on-device'); return; }
            this._maybeReady();
        });

        this.ece.on('click', (event) => {
            if (!this._serverAmount) {
                this._say('One moment — updating your total. Tap again in a second.');
                return; // not resolved ⇒ the sheet never opens on a provisional amount
            }
            if (this.isGuest && !this.turnstileToken) {
                this._say(this.CHECK_TEXT);
                return; // not resolved ⇒ the sheet stays closed
            }
            this._say('');
            this._sheetCents = this._amount; // what the open sheet asks for
            const first = this._initialRate();
            event.resolve({ shippingRates: [first] });
        });

        this.ece.on('shippingaddresschange', async (event) => {
            const a = event.address || {};
            if (String(a.country || '').toUpperCase() !== 'NZ' || !this.isNzPostcode(a.postal_code)) { event.reject(); return; }
            try {
                const s = this._summary() || {};
                const res = await API.getShippingOptions({ cart_total: s.subtotal, items: this._items(), postal_code: a.postal_code });
                const opt = res && res.ok && res.data ? (res.data.selected || (res.data.options || [])[0] || res.data) : null;
                const fee = opt && Number(opt.fee);
                const amount = this._amountCents(fee);
                if (!opt || !Number.isFinite(fee) || !(amount >= this.STRIPE_MIN_NZD_CENTS)) { event.reject(); return; }
                this.shipping = { fee, tier: opt.tier || '', zone: opt.zone || '', zoneLabel: opt.zone_label || '' };
                this.elements.update({ amount });
                this._amount = this._sheetCents = amount;
                event.resolve({
                    shippingRates: [{
                        id: 'nz-' + (opt.zone || 'standard'),
                        displayName: fee === 0 ? 'Free delivery' : ((opt.zone_label || 'NZ') + ' delivery'),
                        amount: Math.round(fee * 100),
                    }],
                });
            } catch (_) {
                event.reject();
            }
        });

        this.ece.on('confirm', (event) => this._confirm(event));
        this.ece.mount('#cart-wallet-element');

        await cartReady;
        this._settle();
    },

    /**
     * Follow the cart after page load. init() decides ONCE, at DOMContentLoaded;
     * a cart that was empty or unpriced at that moment (the /cart?add= reorder
     * link fills it AFTER load — FE master checklist item 12's traffic) left the
     * wallet at none/no-server-total for the rest of the visit. Measured on www
     * on 6 Oct, the evening it went live for every shopper (item 2, ERR-309).
     * Called by Cart._paintSummaryPending() — the last step of BOTH summary
     * renderers — whenever the cart holds a settled server total.
     */
    sync() {
        if (this.state === 'off' || this.state === 'error') return;
        // Mounted (possibly still `loading` on a provisional amount): the sheet
        // follows the cart's CURRENT server total, not the one at load.
        if (this.ece) { this._settle(); return; }
        if (this.state === 'loading') return; // init is still deciding
        // Never mounted: only the "no total yet" refusal is retried.
        if (this.why === 'no-server-total' && this._eligibleCents() >= this.STRIPE_MIN_NZD_CENTS) this.init();
    },

    async _confirm(event) {
        const fail = (msg) => {
            try { event.paymentFailed({ reason: 'fail', ...(msg ? { message: msg } : {}) }); } catch (_) { /* sheet gone */ }
            if (msg) this._say(msg);
        };
        const built = this.toCheckoutData(event, this.shipping);
        if (built.error) { fail(built.error); return; }
        // payment-page.js started loading at init (item 20); this is its only await.
        const okPage = await (this._pageP || this._load(this.PAYMENT_PAGE_JS, () => typeof PaymentPage !== 'undefined'));
        if (!okPage || typeof PaymentPage === 'undefined') {
            fail('We could not start the payment here. Please pay by card instead.');
            return;
        }

        const cartItems = (typeof Cart !== 'undefined' && Cart.items) ? Cart.items.slice() : [];
        const s = this._summary() || {};
        const self = this;
        const ctx = Object.assign(Object.create(PaymentPage), {
            cartItems,
            checkoutData: built.data,
            totals: { subtotal: s.subtotal, shipping: built.data.estimatedShipping, discount: s.discount, total: this._sheetCents / 100 },
            isGuestCheckout: this.isGuest,
            turnstileToken: this.turnstileToken,
            // `total` is what the wallet sheet asked for, not the cart as it is
            // now, so orderTotalCheck can compare it.
            shownTotal() { return this.totals.total; },
            showError(msg) { self._say(msg); },
            showEmailVerificationRequired() { self._say('Please verify your email address first, then try again.'); },
            // The backend refused the wallet's email. PaymentPage's own version
            // writes to #card-errors, which /cart does not have — it failed in
            // silence (found 12 Oct). Say it where the shopper is looking.
            showEmailRejected(msg) { self._say(msg || 'We could not use that email address. Please pay by card instead.'); },
            resetTurnstile() { self._resetTurnstile(); },
        });

        try {
            const { error: submitError } = await this.elements.submit();
            if (submitError) { fail(submitError.message); return; }
            const result = await ctx.createStripeOrder('stripe-cart-wallet');
            if (result.status !== 'confirm') { fail(); return; }
            // Never confirm a figure the sheet did not show (ERR-427). This page
            // cannot repaint an order, so the order goes and the cart reloads.
            if (ctx.orderTotalCheck(result.order) === 'changed') {
                this._resetTurnstile();
                try { await API.cancelOrder(result.order_number, result.client_secret); } catch (_) { /* logged server-side */ }
                await this._reloadCart();
                fail('Your total changed before we could take the payment. Nothing has been charged. Check your cart, then pay again.');
                return;
            }
            sessionStorage.setItem('lastOrder', JSON.stringify(ctx.buildOrderSnapshot(result.order_number, 'stripe')));
            const { error } = await this.stripe.confirmPayment({
                elements: this.elements,
                clientSecret: result.client_secret,
                confirmParams: {
                    return_url: `${window.location.origin}/order-confirmation?order=${encodeURIComponent(result.order_number)}`,
                },
            });
            if (error) {
                const msg = ctx.getStripeErrorMessage(error);
                sessionStorage.removeItem('lastOrder');
                this._resetTurnstile();
                if (await ctx._cancelStaleOrder(result.order_number, result.client_secret) === 'paid') return;
                fail(msg);
            }
        } catch (err) {
            this._resetTurnstile();
            if (err && err.code === 'SALE_POOL_CHANGED') await this._reloadCart();
            fail((err && err.message) || 'Payment failed. Please try again.');
        }
    },

    /** Bring the cart's prices up to date after the server refused the old ones. */
    async _reloadCart() {
        try {
            await Cart.loadFromServer(); Cart.updateUI();
            // /checkout paints its own summary, from its own copy of the lines.
            if (typeof CheckoutPage !== 'undefined') {
                CheckoutPage.cartItems = Cart.items;
                CheckoutPage.renderCart();
                if (CheckoutPage.refreshLoyalty) await CheckoutPage.refreshLoyalty();
            }
        } catch (e) { DebugLog.warn('[CartWallet] cart reload failed:', e && e.message); }
    },

    async _startTurnstile() {
        const siteKey = typeof Config !== 'undefined' && Config.TURNSTILE_SITE_KEY;
        const host = document.getElementById('cart-wallet-turnstile');
        if (!siteKey || !host) return;
        const ok = await this._load(this.TURNSTILE_JS, () => typeof turnstile !== 'undefined');
        if (!ok) { this._say('The security check could not load. Please pay by card instead.'); return; }
        host.hidden = false;
        this.turnstileWidgetId = turnstile.render(host, {
            sitekey: siteKey,
            appearance: 'interaction-only',
            'refresh-expired': 'auto',
            callback: (token) => {
                this.turnstileToken = token;
                // Clears its own message only: a refusal must stay readable.
                const said = document.getElementById('cart-wallet-status');
                if (said && said.textContent === this.CHECK_TEXT) this._say('');
                clearTimeout(this._refreshTimer);
                this._refreshTimer = setTimeout(() => this._resetTurnstile(), this.TURNSTILE_REFRESH_MS);
            },
            'expired-callback': () => { this.turnstileToken = null; },
            'error-callback': () => { this.turnstileToken = null; },
        });
    },

    _resetTurnstile() {
        this.turnstileToken = null;
        if (typeof turnstile !== 'undefined' && this.turnstileWidgetId !== undefined) {
            try { turnstile.reset(this.turnstileWidgetId); } catch (_) { /* widget gone */ }
        }
    },
};

if (typeof window !== 'undefined') {
    window.CartWallet = CartWallet;
    CartWallet.prepaint();
    document.addEventListener('DOMContentLoaded', () => { CartWallet.init(); });
}
if (typeof module !== 'undefined' && module.exports) module.exports = CartWallet;
