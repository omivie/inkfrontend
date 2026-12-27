    /**
     * PAYMENT PAGE - Stripe Integration
     * Modern payment processing with Stripe Elements
     */
    /**
     * Stripe's minimum charge for NZD, in cents (docs.stripe.com/currencies,
     * verified 2026-09-09: "0.50 NZD"). Below this Stripe rejects the
     * PaymentIntent with `amount_too_small` — and it does so at CONFIRM time,
     * which is after the customer has already authorised. ERR-234.
     *
     * The admin test product is priced at exactly this floor, so any discount
     * applied to a test-only cart makes it unchargeable. The backend is asked to
     * refuse discounts on such a cart in the brief §6; this constant is the
     * frontend's loud guard for whatever slips through.
     */
    const STRIPE_MIN_NZD_CENTS = 50;

    /**
     * How long to wait for the Express Checkout Element's 'ready' event before
     * declaring it dead (ERR-268).
     *
     * This constant exists because of a failure shape with no symptom: when the
     * CSP refuses the Element's iframe, 'ready' NEVER FIRES. Both branches of
     * the ready handler are skipped, so the wrapper is never removed, an empty
     * gap sits above the card form, and nothing anywhere says why. The wallet
     * row produced 0 of 173 live charges while that was true.
     *
     * 8s is deliberately generous — a slow phone on rural mobile data must not
     * lose a wallet button it was going to get. The deadline is for a frame
     * that is never coming, not for a slow one.
     */
    const ECE_READY_TIMEOUT_MS = 8000;

    const PaymentPage = {
        // State
        cartItems: [],
        totals: { subtotal: 0, shipping: 0, discount: 0, total: 0 },
        checkoutData: null,
        isSubmitting: false,
        isGuestCheckout: false,
        turnstileToken: null,
        turnstileWidgetId: undefined,

        // ── One-page checkout (ERR-316 phases 3–4) ────────────────────────────
        // /checkout carries the payment section under the details and drives
        // this object: attach(null) mounts the card form at page load, and
        // "Pay now" runs `collect` (CheckoutPage.collectCheckoutData) before
        // anything is charged, so the order is always built from the form as
        // it is at that moment. /payment only redirects to /checkout.
        // `embedded`: CheckoutPage owns the order-summary DOM; calculateTotals
        //   computes this.totals and syncs Stripe's amount, and paints nothing
        //   else.
        // `pendingShipping`: the address-priced fee CheckoutPage is showing,
        //   used for Stripe's amount until Pay builds checkoutData.
        embedded: false,
        _attached: false,
        collect: null,
        pendingShipping: null,
        _paying: false,
        _paymentStarted: false,
        _refreshTimer: null,


        // Idempotency key — deterministic SHA-256 hash including payment method
        async getIdempotencyKey(paymentMethod) {
            // Build deterministic string from user ID + sorted item IDs + address + payment method
            const user = typeof Auth !== 'undefined' ? Auth.getUser() : null;
            const userId = user?.id || 'guest';
            const sortedItemIds = this.cartItems
                // Units shown at a sale price are part of what is being bought
                // (ERR-427): a cart whose split moved is a new order, not a replay.
                .map(item => `${item.id}:${item.quantity}${item.sale_units > 0 ? `:s${item.sale_units}` : ''}`)
                .sort()
                .join(',');
            const addr = this.checkoutData || {};
            const addressStr = [addr.address1, addr.address2, addr.city, addr.region, addr.postcode].join('|');
            const raw = userId + sortedItemIds + addressStr + (paymentMethod || '');

            const encoded = new TextEncoder().encode(raw);
            const hashBuffer = await crypto.subtle.digest('SHA-256', encoded);
            const hashArray = Array.from(new Uint8Array(hashBuffer));
            return hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
        },

        // Stripe
        stripe: null,
        elements: null,          // Elements instance for the card Payment Element
        eceElements: null,       // SEPARATE Elements instance for the Express Checkout (wallet) Element
        expressCheckout: null,   // the mounted Express Checkout Element
        paymentElementReady: false,
        walletDiag: null,        // wallet diagnosis channel — see initWalletDiag()

        /**
         * Initialize the payment page
         */
        async init() {
            DebugLog.log('Payment page initializing...');

            // Before anything else: start listening for CSP refusals, so a
            // blocked wallet frame is attributable rather than merely absent.
            this.initWalletDiag();

            // Load checkout data
            this.checkoutData = this.loadCheckoutData();
            if (!this.checkoutData) {
                showToast('No checkout data found. Please fill in your details first.', 'error');
                setTimeout(() => { window.location.href = '/checkout'; }, 1500);
                return;
            }

            // Display shipping summary
            this.displayShippingSummary();

            // Load cart
            await this.loadCart();

            // Initialize Stripe
            this.initStripe();

            // Initialize Turnstile (guest-only bot protection)
            this.initTurnstile();

            // Initialize PayPal button (custom integration, not via Stripe)
            this.initPayPalButton();

            // Setup event handlers
            this.setupEventHandlers();

            // "No card surcharges" + phone beside the Pay button. Fire-and-forget:
            // a trust read must never delay or block payment.
            this.renderPayReassurance();

            // Track payment page view for analytics
            if (typeof CartAnalytics !== 'undefined') {
                CartAnalytics.trackPaymentStarted();
            }
        },

        /**
         * Mount the payment section on /checkout (once). `checkoutData` is null
         * at page load — the card form is open before the details are typed,
         * as on Shopify — and is filled by payNow() from the form at Pay.
         */
        async attach(checkoutData) {
            this.embedded = true;
            if (checkoutData) this.checkoutData = checkoutData;
            if (this._attached) {
                await this.calculateTotals();
                return;
            }
            this._attached = true;
            this.initWalletDiag();
            this.cartItems = (typeof Cart !== 'undefined' && Array.isArray(Cart.items)) ? Cart.items : [];
            await this.calculateTotals();
            this.initStripe();
            this.initTurnstile();
            this.initPayPalButton();
            this.setupEventHandlers();
            this.renderPayReassurance();
        },

        /**
         * "Pay now" on /checkout: collect + validate the details (null ⇒ the
         * form already shows what to fix), re-read the server total with the
         * address-priced shipping, then the unchanged card flow.
         */
        async payNow() {
            if (this._paying || this.isSubmitting) return;
            this._paying = true;
            try {
                if (this.embedded && typeof this.collect === 'function') {
                    // Re-quote shipping first (item 52, ERR-376): Pay charges
                    // the fee for the address as it is NOW, never a stale one.
                    if (typeof this.requote === 'function') await this.requote();
                    const data = await this.collect();
                    if (!data) return;
                    // Never charge on an unknown fee: calculateTotals would read a
                    // missing one as $0 and Stripe would take goods only.
                    if (!(typeof data.estimatedShipping === 'number' && Number.isFinite(data.estimatedShipping))) {
                        this.showError('Shipping is still being calculated — one moment, then press Pay now again.');
                        return;
                    }
                    this.checkoutData = data;
                    if (!this._paymentStarted && typeof CartAnalytics !== 'undefined') {
                        this._paymentStarted = true;
                        CartAnalytics.trackPaymentStarted();
                    }
                    await this.calculateTotals();
                }
                await this.handlePayment();
            } finally {
                this._paying = false;
            }
        },

        /** Coupon / points changed in the summary: re-read the server total, debounced. */
        refreshTotalsSoon() {
            if (!this._attached) return;
            clearTimeout(this._refreshTimer);
            this._refreshTimer = setTimeout(() => { this.calculateTotals(); }, 500);
        },

        /**
         * Beside the Pay button (conversion handoff 2026-09-27 §8.3 / §8.2):
         *   "Prices in NZD, GST inclusive. No card surcharges." — verbatim from
         *   /api/site/trust organization.pricing_footer_note, and
         *   "Questions? Call 027 474 0115 · NZ company since 2008" — the number
         *   the site header prints, the year from organization.founded_year.
         * Each piece renders only when its fact arrived; nothing is defaulted.
         */
        async renderPayReassurance() {
            const el = document.getElementById('pay-reassurance');
            if (!el || typeof TrustStats === 'undefined') return;
            let org = null;
            let contact = null;
            try {
                const data = await TrustStats.raw();
                org = data && data.organization && typeof data.organization === 'object' ? data.organization : null;
                contact = data && data.contact && typeof data.contact === 'object' ? data.contact : null;
            } catch (_) { org = null; }
            const note = org && typeof org.pricing_footer_note === 'string' ? org.pricing_footer_note.trim() : '';
            const year = org && Number.isInteger(org.founded_year) ? org.founded_year : null;
            // Item 31 (ERR-371): the number from /api/site/trust `contact`
            // (phone_tel_href / phone_display); the literal is the fallback only
            // for when that read failed, so the line is never without a number.
            const tel = contact && typeof contact.phone_tel_href === 'string' ? contact.phone_tel_href.replace(/[^+\d]/g, '') : '';
            const shown = contact && typeof contact.phone_display === 'string' ? contact.phone_display.trim() : '';
            const parts = [];
            if (note) parts.push(Security.escapeHtml(note));
            parts.push(`Questions? Call <a class="pay-reassurance__tel" href="tel:${Security.escapeAttr(tel || '+64274740115')}">${Security.escapeHtml(shown || '027 474 0115')}</a>`
                + (year ? ` · NZ company since ${year}` : ''));
            el.innerHTML = parts.join('<br>');
            el.hidden = false;
        },

        /**
         * Load checkout data from session storage
         */
        loadCheckoutData() {
            try {
                const data = sessionStorage.getItem('checkoutData');
                if (!data) return null;
                sessionStorage.removeItem('checkoutData');
                return JSON.parse(data);
            } catch (e) {
                DebugLog.error('Failed to load checkout data:', e);
                return null;
            }
        },

        /**
         * "City, Region Postcode" for the shipping summary (ERR-305, §8.5). Shows
         * the region's LABEL ("Auckland"), never its slug ("auckland"): the line
         * used to read "Auckland, auckland 0627". checkoutData from before this
         * change has no regionLabel, so the slug is title-cased as a fallback —
         * display only; `region` (the slug) is still what the API receives.
         * The city is not repeated when it IS the region ("Auckland, Auckland").
         * PURE.
         */
        regionLine(d) {
            const slug = String(d.region || '');
            const label = String(d.regionLabel || '').trim()
                || slug.split('-').filter(Boolean).map(w => w[0].toUpperCase() + w.slice(1)).join(' ');
            const city = String(d.city || '').trim();
            const parts = [];
            if (city) parts.push(city);
            if (label && label.toLowerCase() !== city.toLowerCase()) parts.push(label);
            return [parts.join(', '), String(d.postcode || '').trim()].filter(Boolean).join(' ');
        },

        /**
         * Display shipping summary
         */
        displayShippingSummary() {
            const leftCol = document.getElementById('shipping-col-left');
            const rightCol = document.getElementById('shipping-col-right');
            if (!this.checkoutData) return;

            const d = this.checkoutData;
            // esc() provided by utils.js

            if (leftCol) {
                leftCol.innerHTML = `
                    <p><strong>${esc(d.firstName)} ${esc(d.lastName)}</strong></p>
                    <p>${esc(d.address1)}${d.address2 ? ', ' + esc(d.address2) : ''}</p>
                    <p>${esc(PaymentPage.regionLine(d))}</p>
                `;
            }
            if (rightCol) {
                rightCol.innerHTML = `
                    <p>${esc(d.email)}</p>
                    ${d.phone ? `<p>${esc(d.phone)}</p>` : ''}
                `;
            }
        },

        /**
         * Load cart items from server (authoritative source)
         */
        async loadCart() {
            try {
                // Load cart items — Cart object (localStorage + server) is primary source
                if (typeof Cart !== 'undefined') {
                    await Cart.init();
                    this.cartItems = Cart.items || [];
                }

                // Fallback: try API directly
                if (this.cartItems.length === 0) {
                    try {
                        const cartResponse = await API.getCart();
                        if (cartResponse.ok && cartResponse.data) {
                            this.cartItems = cartResponse.data.items || [];
                        }
                    } catch (apiErr) {
                        DebugLog.warn('API getCart failed:', apiErr.message);
                    }
                }

                if (this.cartItems.length === 0) {
                    showToast('Your cart is empty.', 'error');
                    setTimeout(() => { window.location.href = '/cart'; }, 1500);
                    return;
                }

                this.renderOrderSummary();
                await this.calculateTotals();

            } catch (error) {
                DebugLog.error('Error loading cart:', error);
                this.showError('Unable to load cart. Please try again.');
            }
        },

        /**
         * Render order summary items
         */
        renderOrderSummary() {
            if (this.embedded) return; // CheckoutPage paints #checkout-items on /checkout
            const container = document.getElementById('checkout-items');
            if (!container) return;

            if (this.cartItems.length === 0) {
                container.innerHTML = '<li class="checkout-summary__empty">Your cart is empty</li>';
                return;
            }

            // esc() provided by utils.js
            const escAttr = typeof Security !== 'undefined' ? Security.escapeAttr : (s) => s;
            // ERR-301: a genuine line with no photo shows the GENUINE brand
            // tile. The old fallback named /assets/images/placeholder.png, a
            // file that has never existed (a 404 on every image-less line).
            const PLACEHOLDER = '/assets/images/placeholder-product.svg';
            const imageHtml = (item) => {
                const hasPhoto = item.image && item.image !== PLACEHOLDER;
                const tile = typeof BrandSource !== 'undefined'
                    ? BrandSource.tile(item, { cls: 'genuine-tile--sm', hidden: hasPhoto })
                    : '';
                if (!hasPhoto && tile) return tile;
                return `<img src="${escAttr(hasPhoto ? item.image : PLACEHOLDER)}" alt="${escAttr(item.name)}" loading="lazy" data-fallback="placeholder">${hasPhoto ? tile : ''}`;
            };
            container.innerHTML = this.cartItems.map(item => `
                <li class="checkout-summary__item">
                    <div class="checkout-summary__item-image">
                        ${imageHtml(item)}
                        <span class="checkout-summary__item-qty">${parseInt(item.quantity) || 0}</span>
                    </div>
                    <div class="checkout-summary__item-details">
                        <span class="checkout-summary__item-name">${esc(((typeof ProductName !== 'undefined') ? ProductName.clean(item) : item.name) || '')}</span>
                        <span class="checkout-summary__item-variant">${esc(item.sku || '')}</span>
                    </div>
                    <span class="checkout-summary__item-price">$${(parseFloat(item.price) * parseInt(item.quantity)).toFixed(2)}</span>
                </li>
            `).join('');

            // Bind image error fallbacks
            if (typeof Products !== 'undefined' && Products.bindImageFallbacks) {
                Products.bindImageFallbacks(container);
            }
        },

        /**
         * Calculate totals from cart API
         * Uses GET /api/cart which returns validated totals from backend
         */
        async calculateTotals() {
            // Embedded on /checkout, CheckoutPage owns the summary rows; this
            // only computes this.totals, the Pay label and Stripe's amount.
            const el = (id) => (this.embedded ? null : document.getElementById(id));
            const setText = (id, text) => { const n = el(id); if (n) n.textContent = text; };
            try {
                // Show loading state
                setText('checkout-subtotal', 'Loading...');
                setText('checkout-shipping', 'Loading...');
                setText('checkout-total', 'Loading...');
                if (!this.embedded) document.getElementById('pay-button-text').textContent = 'Loading...';

                // Get cart with validated totals from backend
                const response = await API.getCart();

                if (!response.ok || !response.data) {
                    throw new Error(API.extractErrorMessage(response, 'Failed to load cart'));
                }

                const cartData = response.data;
                const summary = cartData.summary || {};

                // Embedded on /checkout the order's lines are the ones the summary
                // SHOWS (CheckoutPage paints Cart.items), never a re-read of the
                // server cart (item 51, ERR-376): after a refused press that cart
                // could hold more than the shopper chose, and the payload and
                // idempotency key would follow it.
                if (this.embedded && typeof Cart !== 'undefined' && Array.isArray(Cart.items) && Cart.items.length > 0) {
                    this.cartItems = Cart.items;
                } else if (cartData.items && cartData.items.length > 0) {
                    // Update cart items from server response first (need fresh prices for fallback)
                    this.cartItems = cartData.items.map(item => ({
                        id: item.product?.id || item.id,
                        sku: item.product?.sku || '',
                        name: item.product?.name || 'Product',
                        // ERR-359 — the backend's descriptive title, for the summary line.
                        display_name: item.product?.display_name || null,
                        // Carried, not derived (data-tracking-capture aug2026
                        // §1.2). This projection rebuilds cartItems from scratch
                        // on every calculateTotals(), so a field it does not name
                        // is stripped seconds before the order POST — the same
                        // whitelist trap as _parseServerCart (ERR-150). The
                        // server cart has no printer column, so the value comes
                        // off the local line that Cart re-annotated.
                        printer_slug: item.printer_slug
                            || (typeof Cart !== 'undefined' && Array.isArray(Cart.items)
                                ? (Cart.items.find(ci => (ci.id === (item.product?.id || item.id))) || {}).printer_slug
                                : null)
                            || null,
                        price: item.product?.retail_price || item.price_snapshot || 0,
                        quantity: item.quantity,
                        // Sent back as expected_sale_units (ERR-427).
                        sale_units: Number(item.sale_units) || 0,
                        image: typeof storageUrl === 'function' ? storageUrl(item.product?.image_url) : (item.product?.image_url || '/assets/images/placeholder-product.svg'),
                        // The product row, so BrandSource.tile can read its
                        // source, brand and code (ERR-301).
                        product: item.product || null
                    }));
                    this.renderOrderSummary();
                }

                // Use backend-validated prices — frontend never computes totals
                // Prefer the shipping fee from checkout (from /api/shipping/options with real address)
                // over the cart summary's generic shipping estimate
                const checkoutShipping = this.checkoutData?.estimatedShipping ?? this.pendingShipping;
                const shipping = checkoutShipping != null ? checkoutShipping : (summary.shipping ?? 0);

                this.totals = {
                    subtotal: summary.subtotal || 0,
                    shipping: shipping,
                    discount: summary.discount || 0,
                    loyaltyDiscount: summary.loyalty_discount_amount || 0,
                    total: (summary.subtotal || 0) + shipping - (summary.discount || 0)
                };

                // If server returned items but no subtotal, compute from items
                if (this.totals.subtotal === 0 && this.cartItems.length > 0) {
                    const estimatedSubtotal = this.cartItems.reduce((sum, item) => {
                        return sum + (parseFloat(item.price) || 0) * (parseInt(item.quantity) || 0);
                    }, 0);
                    if (estimatedSubtotal > 0) {
                        this.totals.subtotal = estimatedSubtotal;
                        this.totals.total = estimatedSubtotal + this.totals.shipping - this.totals.discount;
                    }
                }

                // Update display with backend values
                setText('checkout-subtotal', `$${this.totals.subtotal.toFixed(2)}`);
                setText('checkout-shipping', this.totals.shipping === 0 ? 'FREE' : `$${this.totals.shipping.toFixed(2)}`);

                // Loyalty and business-account discounts each show on their own
                // row; both are netted out of the generic discount line so they
                // aren't double-counted (summary.discount is the aggregate).
                // Shared with cart.js so the two summaries cannot drift.
                // cartData.volume_discount is the response-level metadata object;
                // summary.* is the bare amount. The helper takes both.
                // The `b2b_discount` alias that used to be read here as a
                // fallback was dropped by the backend on 2026-08-10 and is gone
                // from this path (ERR-158). _parseServerCart watches for it
                // coming back and complains loudly if it ever does.
                const volumeBlock = cartData.volume_discount;
                const breakdown = computeDiscountBreakdown(summary, this.totals.discount, volumeBlock);
                const loyaltyDiscount = breakdown.loyalty;
                const b2bDiscount = breakdown.b2b;
                const otherDiscount = breakdown.other;
                this.totals.loyaltyDiscount = loyaltyDiscount;
                this.totals.b2bDiscount = b2bDiscount;

                // Limited sale saving (ERR-427)
                const saleRow = el('checkout-sale-row');
                const saleEl = el('checkout-sale-discount');
                if (saleRow && saleEl) {
                    saleRow.hidden = !(breakdown.sale > 0);
                    saleEl.textContent = `-$${breakdown.sale.toFixed(2)}`;
                }

                // Show discount if present
                const discountRow = el('checkout-discount-row');
                const discountEl = el('checkout-discount');
                if (discountRow && discountEl) {
                    if (otherDiscount > 0) {
                        discountRow.hidden = false;
                        discountEl.textContent = `-$${otherDiscount.toFixed(2)}`;
                    } else {
                        discountRow.hidden = true;
                    }
                }

                // Show loyalty points discount if present
                const loyaltyRow = el('checkout-loyalty-row');
                const loyaltyEl = el('checkout-loyalty-discount');
                if (loyaltyRow && loyaltyEl) {
                    if (loyaltyDiscount > 0) {
                        loyaltyRow.hidden = false;
                        loyaltyEl.textContent = `-$${loyaltyDiscount.toFixed(2)}`;
                    } else {
                        loyaltyRow.hidden = true;
                    }
                }

                // Business-account (B2B) discount — already floored per line by
                // the backend. Rendered verbatim; never recomputed from the tier %.
                const b2bRow = el('checkout-b2b-row');
                const b2bEl = el('checkout-b2b-discount');
                if (b2bRow && b2bEl) {
                    if (b2bDiscount > 0) {
                        b2bRow.hidden = false;
                        b2bEl.textContent = `-$${b2bDiscount.toFixed(2)}`;
                        const label = el('checkout-b2b-label');
                        if (label) label.textContent = businessDiscountLabel(breakdown.b2bMeta);
                    } else {
                        b2bRow.hidden = true;
                    }
                }

                setText('checkout-total', `$${this.totals.total.toFixed(2)} NZD`);
                // Shopify's label on /checkout; the amount is in the summary beside it.
                document.getElementById('pay-button-text').textContent = this.payLabel();

                // Update Elements amount if already initialized. Keep BOTH the card
                // and the Express Checkout (wallet) instances in sync so the wallet
                // sheet always shows the current GST+shipping-inclusive total (this
                // matters on coupon/points re-apply, where calculateTotals re-runs).
                // Below Stripe's 50c floor (a $0 points order, ERR-362) there is
                // nothing to charge: Elements refuses such an amount, and the throw
                // used to land in the catch below as "Unable to load order total".
                // While the summary shows a pending order's own total, the form
                // asks for that total, not the cart's (ERR-427).
                const held = this.embedded && typeof this.shownTotal === 'function' ? this.shownTotal() : null;
                const due = held != null && held === this._shownOrderTotal ? held : this.totals.total;
                const amountCents = Math.round(due * 100);
                if (amountCents >= STRIPE_MIN_NZD_CENTS) {
                    if (this.elements) this.elements.update({ amount: amountCents });
                    if (this.eceElements) this.eceElements.update({ amount: amountCents });
                }

            } catch (error) {
                DebugLog.warn('Server totals unavailable:', error.message);
                this.showError('Unable to load order total. Please refresh and try again.');
                const payBtn = document.getElementById('pay-now-btn');
                if (payBtn) payBtn.disabled = true;
                // A live wallet button must never confirm against a stale $1 fallback
                // amount — remove the Express Checkout block if the total is unknown.
                document.getElementById('express-checkout-wrapper')?.remove();
            }
        },

        /**
         * Initialize Stripe
         */
        initStripe() {
            if (typeof Stripe === 'undefined') {
                DebugLog.error('Stripe.js not loaded');
                this.showError('Payment system unavailable. Please refresh the page.');
                return;
            }

            const stripeKey = typeof Config !== 'undefined' ? Config.STRIPE_PUBLISHABLE_KEY : null;
            if (!stripeKey) {
                DebugLog.error('Stripe publishable key not found');
                this.showError('Payment configuration error. Please contact support.');
                return;
            }

            // Initialize Stripe
            this.stripe = Stripe(stripeKey);

            // Create Elements with deferred intent (no client_secret needed yet).
            // Shared appearance/fonts so the Express Checkout Element (separate
            // instance) matches the card form visually.
            // `|| 100` is a LOAD-BEARING LIE at a zero total: 0 is falsy, so a $0
            // cart silently mounted a card form quoting $1.00 (ERR-234). It stays
            // for the "server totals not loaded yet" case it was written for, but a
            // total that is present and genuinely below Stripe's floor is now
            // refused where the customer can see it, rather than by Stripe after
            // they have authorised.
            const totalCents = Math.round(this.totals.total * 100) || 100;
            if (this.totals.total > 0 && totalCents < STRIPE_MIN_NZD_CENTS) {
                this.showError(
                    `This order totals ${formatPrice(this.totals.total)}, which is below the `
                    + `${formatPrice(STRIPE_MIN_NZD_CENTS / 100)} minimum a card payment can be charged. `
                    + 'Please add another item or contact us to complete this order.'
                );
                return;
            }
            // Matches /checkout's Shopify look (ERR-316 phase 4, measured on
            // smartink 2026-10-13): system font, 14px, 1px #dedede fields with
            // a 12px radius, #005BD1 accents.
            const fonts = [];
            const appearance = {
                theme: 'stripe',
                variables: {
                    colorPrimary: '#005BD1',
                    colorBackground: '#ffffff',
                    colorText: '#000000',
                    colorTextSecondary: '#707070',
                    colorDanger: '#dd1d1d',
                    fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif',
                    fontSizeBase: '14px',
                    spacingUnit: '4px',
                    borderRadius: '12px'
                },
                rules: {
                    '.Input': {
                        border: '1px solid #dedede',
                        boxShadow: 'none',
                        padding: '14px 12px'
                    },
                    '.Input:focus': {
                        border: '1px solid #005BD1',
                        boxShadow: '0 0 0 1px #005BD1'
                    },
                    '.Input--invalid': {
                        border: '1px solid #dd1d1d',
                        boxShadow: '0 0 0 1px #dd1d1d'
                    },
                    '.AccordionItem': {
                        border: '1px solid #dedede',
                        boxShadow: 'none'
                    }
                }
            };
            this.elements = this.stripe.elements({
                mode: 'payment',
                amount: totalCents,
                currency: 'nzd',
                fonts,
                appearance
            });

            // Create and mount PaymentElement.
            // wallets:{applePay/googlePay:'never'} — Apple/Google Pay now live in the
            // Express Checkout row ABOVE the card form, not duplicated in the card tab.
            // Link stays inside the card tab (email autofill) as before.
            // /checkout mounts this before the details are typed (ERR-316 phase
            // 4), so the defaults may be empty; Pay sends the real billing
            // details at confirm. Accordion with radios = Shopify's
            // "Credit card" list on smartink.
            const cd = this.checkoutData || {};
            const paymentElement = this.elements.create('payment', {
                layout: this.embedded
                    ? { type: 'accordion', radios: true, spacedAccordionItems: false, defaultCollapsed: false }
                    : 'tabs',
                wallets: { applePay: 'never', googlePay: 'never' },
                // Item 53 (ERR-376): the form above already has the name, email
                // and phone, so the Element never asks again (Afterpay asked for
                // both, and Pay stayed disabled until they were retyped). Stripe
                // then REQUIRES them at confirm — handlePayment sends all three.
                fields: { billingDetails: { name: 'never', email: 'never', phone: 'never' } },
                defaultValues: {
                    billingDetails: {
                        name: `${cd.firstName || ''} ${cd.lastName || ''}`.trim(),
                        email: cd.email || '',
                        phone: cd.phone || ''
                    }
                }
            });
            paymentElement.mount('#payment-element');

            // Handle PaymentElement events
            paymentElement.on('change', (event) => {
                const errorEl = document.getElementById('card-errors');

                if (event.complete) {
                    this.paymentElementReady = true;
                    errorEl.textContent = '';
                } else {
                    this.paymentElementReady = false;
                }

                if (event.value?.type) {
                    DebugLog.log('Payment method selected:', event.value.type);
                }

                this.updatePayButton();
            });

            DebugLog.log('Stripe PaymentElement initialized successfully');

            // Mount the Express Checkout Element (Link / Apple Pay / Google Pay)
            // above the card form. Separate Elements instance — see initExpressCheckout.
            this.initExpressCheckout({ appearance, fonts, totalCents });
        },

        /**
         * Wallet diagnosis channel — the only way to read the wallet answer on
         * PRODUCTION (ERR-268).
         *
         * WHY THIS EXISTS. Every log in this file goes through DebugLog, which
         * is hard-gated on `hostname === 'localhost' || '127.0.0.1'`
         * (utils.js). So on the live site "Express Checkout ready: ..." and
         * "no eligible wallet" are NO-OPS. The backend's handoff told us to
         * open Safari and read those lines; there was nothing to read. The
         * wallet row had been silent for six months and the instrument we
         * planned to diagnose it with was switched off on the only host that
         * mattered.
         *
         * Turn it on with ?wallet-debug=1 (?wallet-debug=0 turns it off).
         * The flag persists in sessionStorage so it survives Stripe's redirect.
         *
         * OFF BY DEFAULT, AND IT CARRIES NO CUSTOMER DATA. It prints wallet
         * availability, an ECE lifecycle state and refused URIs — never the
         * order payload, the cart or the customer. That boundary is what the
         * PII guard in console-debuglog-audit.test.js protects, and it is
         * pinned again in stripe-wallet-csp-sep2026.test.js.
         */
        initWalletDiag() {
            if (this.walletDiag) return this.walletDiag;   // idempotent: one listener, not two

            const KEY = 'walletDiag';
            let on = false;
            try {
                const flag = new URLSearchParams(window.location.search).get('wallet-debug');
                if (flag === '1') sessionStorage.setItem(KEY, '1');
                else if (flag === '0') sessionStorage.removeItem(KEY);
                on = sessionStorage.getItem(KEY) === '1';
            } catch (e) {
                on = false;   // private mode / storage blocked — stay silent, never throw
            }

            const diag = {
                enabled: on,
                eceStatus: 'not-started',
                available: null,
                violations: [],
                say(...parts) { if (this.enabled) console.info('[wallets]', ...parts); }
            };
            this.walletDiag = diag;

            // This is what turns "no wallets appeared" into "the CSP refused
            // link.com". Violations raised BEFORE this listener registers are
            // missed — probe:stripe-wallets reads them at the browser level,
            // which is the only place the earliest ones are visible.
            window.addEventListener('securitypolicyviolation', (event) => {
                const refusal = { directive: event.violatedDirective, blocked: event.blockedURI };
                diag.violations.push(refusal);
                diag.say('CSP REFUSED', refusal.directive, '->', refusal.blocked);
            });

            diag.say('diagnosis on. A wallet needs all of: a supported browser, the wallet set up',
                     'on the device, a registered payment_method_domain, and a CSP that permits the frame.');
            return diag;
        },

        /**
         * Initialize the Express Checkout Element (ECE) — the one-tap wallet button
         * row (Link / Apple Pay / Google Pay) shown ABOVE the card form.
         *
         * Design notes (see project_stripe_express_checkout_jul2026 memory):
         *  - SEPARATE Elements instance (this.eceElements), NOT shared with the card
         *    Payment Element. Sharing risks elements.submit() cross-validating the
         *    (usually-incomplete) card form when a wallet user pays. This instance
         *    holds only the ECE, so eceElements.submit() validates only the wallet.
         *  - DEFERRED intent, like the card path: the PaymentIntent/order is created
         *    only on 'confirm', reusing createStripeOrder(); ECE and the card form
         *    share ONE server-side PaymentIntent per attempt.
         *  - Guest Turnstile is gated at the 'click' event (before the sheet opens),
         *    NOT at 'confirm' (where the customer has already authorised — a hang).
         *  - event.paymentFailed(...) MUST be called on every pre-redirect failure or
         *    the Apple/Google Pay sheet stays stuck on its processing spinner.
         *  - The wallet supplies billing details (they win over anything passed), so
         *    the ECE confirm omits payment_method_data.billing_details.
         */
        initExpressCheckout({ appearance, fonts, totalCents }) {
            const diag = this.walletDiag || this.initWalletDiag();

            const wrapper = document.getElementById('express-checkout-wrapper');
            if (!wrapper) {
                diag.eceStatus = 'no-wrapper';
                diag.say('no #express-checkout-wrapper in the DOM — nothing to mount into.');
                return;
            }

            // No valid total yet (server totals failed to load) — never show a live
            // wallet button that would confirm against the $1 fallback amount.
            //
            // The test is now against Stripe's NZD floor rather than zero (ERR-234):
            // a total that is present but below 50c cannot be charged either, and a
            // wallet sheet that fails at confirm is worse than an absent one. NaN
            // fails this comparison and removes the button, which is the safe side.
            if (!(Math.round(this.totals.total * 100) >= STRIPE_MIN_NZD_CENTS)) {
                diag.eceStatus = 'below-minimum';
                diag.say('total is', this.totals.total, '— below Stripe\'s', STRIPE_MIN_NZD_CENTS,
                         'cent NZD floor (or NaN), so the wallet row was removed before mounting.');
                wrapper.remove();
                return;
            }

            let ece;
            try {
                this.eceElements = this.stripe.elements({
                    mode: 'payment',
                    amount: totalCents,
                    currency: 'nzd',
                    fonts,
                    appearance
                });
                ece = this.eceElements.create('expressCheckout', {
                    // 🚨 WITHOUT THIS, TWO WHOLE PLATFORMS NEVER SEE A WALLET.
                    // Stripe renders Apple Pay on non-Safari DESKTOP, and Google
                    // Pay on Safari and on EVERY iOS browser, only when these are
                    // 'always'. At the default 'auto' those combinations are
                    // excluded by design — and they are most of our traffic.
                    // 'always' also shows the button to someone who has not set
                    // the wallet up: they get the wallet's own sign-in flow
                    // instead of no button at all. It does NOT force a button on
                    // an unsupported platform or an unsupported currency, so this
                    // widens reach without inventing an option nobody can use.
                    // ERR-268.
                    paymentMethods: { applePay: 'always', googlePay: 'always' },
                    // Shipping + contact were collected on the previous step, so the
                    // wallet sheet only needs to authorise payment — don't re-ask.
                    emailRequired: false,
                    phoneNumberRequired: false,
                    billingAddressRequired: false,
                    shippingAddressRequired: false,
                    buttonHeight: 48
                });
            } catch (e) {
                DebugLog.warn('Express Checkout Element unavailable:', e && e.message);
                diag.eceStatus = 'error';
                diag.say('ECE construction THREW:', e && e.message);
                wrapper.remove();
                return;
            }
            this.expressCheckout = ece;

            diag.eceStatus = 'mounting';
            diag.say('ECE created, awaiting ready...');

            // 🚨 A REFUSED FRAME NEVER FIRES 'ready'. Without this deadline the
            // handler below simply never runs: the wrapper stays, an empty gap
            // sits above the card form, and not one line is written anywhere
            // about why. That is the exact state the wallet row was in for six
            // months. A failure that cannot report itself is the one to give a
            // clock to. ERR-268.
            const readyTimer = setTimeout(() => {
                if (diag.eceStatus !== 'mounting') return;   // ready already won
                diag.eceStatus = 'timeout';
                document.getElementById('express-checkout-wrapper')?.remove();
                diag.say('TIMEOUT — ready never fired within ' + ECE_READY_TIMEOUT_MS + 'ms.',
                         diag.violations.length
                             ? 'The CSP refused: ' + diag.violations.map(v => v.blocked).join(', ')
                             : 'No CSP refusal was seen, so suspect Stripe.js itself, the network, '
                               + 'or payment_method_domain registration.');
            }, ECE_READY_TIMEOUT_MS);

            // Empty state: hide the whole block (buttons + divider) when no wallet is
            // eligible, so we don't ship an empty gap. Treat an all-false map the same
            // as an absent one.
            ece.on('ready', ({ availablePaymentMethods: apm } = {}) => {
                clearTimeout(readyTimer);
                const anyAvailable = apm && Object.values(apm).some(Boolean);
                diag.available = apm || null;
                diag.eceStatus = anyAvailable ? 'ready' : 'none';
                if (!anyAvailable) {
                    document.getElementById('express-checkout-wrapper')?.remove();
                    DebugLog.log('Express Checkout: no eligible wallet — block hidden');
                    // "Nothing is eligible" and "the frame was refused" look identical
                    // on the page and are completely different problems. Say which.
                    diag.say('ready, but NO eligible wallet. Map:', JSON.stringify(apm || {}),
                             '· This is the browser/device answer, not a CSP problem —',
                             diag.violations.length + ' CSP refusal(s) seen.');
                } else {
                    DebugLog.log('Express Checkout ready:', Object.keys(apm).filter(k => apm[k]).join(', '));
                    diag.say('ready:', Object.keys(apm).filter(k => apm[k]).join(', '),
                             '· full map:', JSON.stringify(apm));
                }
            });

            // A registered click handler MUST call event.resolve() to open the wallet
            // sheet. For guests without a Turnstile token, we refuse to resolve so the
            // sheet never opens and the customer sees a clear message first — mirrors
            // the card guard in handlePayment (the backend rejects guest orders with
            // TURNSTILE_MISSING otherwise).
            ece.on('click', (event) => {
                if (this.isGuestCheckout && !this.turnstileToken) {
                    this.showError('Please complete the human verification check, then tap again.');
                    return; // do not resolve → sheet stays closed
                }
                if (this.isSubmitting) {
                    return; // a payment is already in flight
                }
                event.resolve();
            });

            // Confirm: deferred sequence — submit (this instance) → create order
            // (shared) → confirmPayment (this instance, wallet supplies billing).
            ece.on('confirm', async (event) => {
                if (this.isSubmitting) { event.paymentFailed({ reason: 'fail' }); return; }
                this.isSubmitting = true;
                const payBtn = document.getElementById('pay-now-btn');
                if (payBtn) payBtn.disabled = true;

                try {
                    const { error: submitError } = await this.eceElements.submit();
                    if (submitError) {
                        throw new Error(submitError.message || 'Could not start the wallet payment.');
                    }

                    // Distinct idempotency label so a wallet attempt never hash-collides
                    // with a prior card attempt (which would route us into the card
                    // confirm path with the wrong Elements instance).
                    const result = await this.createStripeOrder('stripe-wallet');

                    // Helper already redirected (already-paid replay) or showed terminal
                    // UI (email verification / flagged) — unstick the wallet sheet.
                    if (result.status !== 'confirm') {
                        event.paymentFailed({ reason: 'fail' });
                        this.isSubmitting = false;
                        if (payBtn) payBtn.disabled = false;
                        return;
                    }

                    // Never confirm a figure the shopper has not seen (item 52,
                    // ERR-427): the wallet sheet shows the amount from before.
                    if (this.orderTotalCheck(result.order) === 'changed') {
                        event.paymentFailed({ reason: 'fail' });
                        if (await this._cancelStaleOrder(result.order_number, result.client_secret) === 'paid') return;
                        this.isSubmitting = false;
                        if (payBtn) payBtn.disabled = false;
                        return;
                    }

                    // Store the snapshot before confirmPayment (a redirect may happen).
                    sessionStorage.setItem('lastOrder', JSON.stringify(this.buildOrderSnapshot(result.order_number, 'stripe')));

                    const { error } = await this.stripe.confirmPayment({
                        elements: this.eceElements,
                        clientSecret: result.client_secret,
                        confirmParams: {
                            return_url: `${window.location.origin}/order-confirmation?order=${encodeURIComponent(result.order_number)}`
                            // No payment_method_data.billing_details — the wallet supplies
                            // billing details and they take precedence.
                        }
                    });

                    // On success Stripe redirects to return_url (confirmation page clears
                    // the cart). We only get here on an immediate error.
                    if (error) {
                        DebugLog.error('[Payment] Express Checkout confirmPayment error:', error.code, error.decline_code, error.message);
                        const msg = this.getStripeErrorMessage(error);
                        event.paymentFailed({ reason: 'fail', message: msg });
                        sessionStorage.removeItem('lastOrder');
                        // An error is not proof that nothing was charged (ERR-427).
                        if (await this._cancelStaleOrder(result.order_number, result.client_secret) === 'paid') return;
                        this.showError(msg);
                        this.isSubmitting = false;
                        if (payBtn) payBtn.disabled = false;
                    }
                } catch (err) {
                    DebugLog.error('Express Checkout payment error:', err);
                    event.paymentFailed({ reason: 'fail', message: err.message });
                    this.showError(err.message || 'Payment failed. Please try again.', err.actions, 'wallet');
                    this.isSubmitting = false;
                    if (err.cooldown) this.payCooldown(err.cooldown);
                    else if (payBtn) payBtn.disabled = false;
                }
            });

            DebugLog.log('Stripe Express Checkout Element initialized');
        },

        // Note: PayPal uses a separate custom integration (PayPal JS SDK), see
        // initPayPalButton(). Wallets (Link/Apple/Google Pay) live in the Express
        // Checkout Element (initExpressCheckout) above the card form.

        /**
         * Setup event handlers
         */
        setupEventHandlers() {
            // Form submission
            const form = document.getElementById('payment-form');
            if (form) {
                form.addEventListener('submit', async (e) => {
                    e.preventDefault();
                    await this.payNow();
                });
            }
        },

        /**
         * Update pay button state.
         *
         * Pay enables as soon as the card details are complete (ERR-305, ad-clicks
         * handoff §8.4 / FE master checklist item 1). Two gates came off:
         *  - the "I authorize this payment" tick — pressing Pay IS the
         *    authorisation and Stripe does not need it;
         *  - the guest Turnstile token — a dead Pay button while a bot check
         *    finishes looked broken. A press before the token arrives now waits
         *    for it behind a spinner (handlePayment → _awaitTurnstileToken).
         */
        updatePayButton() {
            const payBtn = document.getElementById('pay-now-btn');
            if (!payBtn) return;
            if (this.isSubmitting) return;
            // A backend-refused email (CheckoutPage._showEmailError) also holds it.
            // A points-paid order needs no card (ERR-362).
            payBtn.disabled = !(this.pointsMode || this.paymentElementReady) || !!(payBtn.dataset && payBtn.dataset.emailBlocked === 'true')
                || (this._cooldownUntil || 0) > Date.now();   // DUPLICATE_REQUEST hold (ERR-410)
        },

        /** The Pay button's words: Shopify's "Pay now", or the points order's own. */
        payLabel() {
            if (this.pointsMode) return 'Place order — paid with points';
            return this.embedded || !this.totals ? 'Pay now' : `Pay $${this.totals.total.toFixed(2)} NZD`;
        },

        /**
         * ERR-362 — points pay the WHOLE order (backend 2026-10-17): no card, no
         * PayPal, no wallet. ONE writer of `data-points-order` on <body>; CSS
         * hides the card form, PayPal and Express checkout from it. Called by
         * CheckoutPage._syncPointsOrder whenever the server cart is re-read.
         */
        setPointsMode(on) {
            this.pointsMode = !!on;
            if (typeof document === 'undefined' || !document.body) return;
            document.body.dataset.pointsOrder = this.pointsMode ? 'on' : 'off';
            const note = document.getElementById('points-pay-note');
            if (note) note.hidden = !this.pointsMode;
            const txt = document.getElementById('pay-button-text');
            if (txt && !this.isSubmitting) txt.textContent = this.payLabel();
            this.updatePayButton();
        },

        /** The longest a Pay press waits for the guest bot-check token before giving up. */
        TURNSTILE_PAY_WAIT_MS: 15000,
        /** Turnstile tokens live 300s: re-run the invisible check at this age so a slow shopper always holds a fresh one. */
        TURNSTILE_REFRESH_MS: 240000,
        _turnstileWaiters: [],
        _turnstileRefreshTimer: null,

        /** Hand the token to anyone waiting (a Pay press) and schedule the 240s refresh. */
        _onTurnstileToken(token) {
            this.turnstileToken = token || null;
            if (this.turnstileToken) {
                const waiters = this._turnstileWaiters.splice(0);
                waiters.forEach((resolve) => resolve(this.turnstileToken));
                clearTimeout(this._turnstileRefreshTimer);
                this._turnstileRefreshTimer = setTimeout(() => {
                    if (!this.isSubmitting) this.resetTurnstile();
                }, this.TURNSTILE_REFRESH_MS);
            }
        },

        /**
         * Resolve with the guest's Turnstile token — at once if we hold one,
         * else when the invisible check finishes, else null after `ms`.
         */
        _awaitTurnstileToken(ms) {
            if (this.turnstileToken) return Promise.resolve(this.turnstileToken);
            return new Promise((resolve) => {
                let done = false;
                const finish = (tok) => { if (!done) { done = true; clearTimeout(timer); resolve(tok); } };
                const timer = setTimeout(() => {
                    this._turnstileWaiters = this._turnstileWaiters.filter((w) => w !== finish);
                    finish(null);
                }, ms);
                this._turnstileWaiters.push(finish);
            });
        },

        /**
         * Handle CARD payment submission (the "Pay $X" button) - SECURE FLOW
         * 1. Validate the PaymentElement form (elements.submit)
         * 2. Create the order on the backend (creates PaymentIntent) via createStripeOrder()
         * 3. Confirm payment with Stripe using the backend's client_secret
         * 4. Redirect to the confirmation page (which clears the cart)
         *
         * The order-creation + duplicate/idempotency handling is shared with the
         * Express Checkout (wallet) flow via createStripeOrder(); this method owns
         * only the card-specific pieces: the guest token wait, elements.submit() on
         * THIS (card) Elements instance, and confirmPayment() with billing details.
         */
        async handlePayment() {
            if (this.isSubmitting) return;
            if (this.pointsMode) return this.handlePointsOrder();

            if (!this.paymentElementReady) {
                showToast('Please complete your payment details.', 'error');
                return;
            }

            const payBtn = document.getElementById('pay-now-btn');
            const btnText = document.getElementById('pay-button-text');
            const originalText = btnText.textContent;

            this.isSubmitting = true;
            payBtn.disabled = true;

            // Guest bot check still finishing (ERR-305, §8.1): wait for it behind
            // a spinner instead of refusing the press.
            if (this.isGuestCheckout && !this.turnstileToken) {
                payBtn.classList.add('is-verifying');
                btnText.innerHTML = this.getLoadingHTML('Verifying...');
                const token = await this._awaitTurnstileToken(this.TURNSTILE_PAY_WAIT_MS);
                payBtn.classList.remove('is-verifying');
                if (!token) {
                    btnText.textContent = originalText;
                    this.isSubmitting = false;
                    payBtn.disabled = false;
                    const container = document.getElementById('turnstile-container');
                    if (container) container.scrollIntoView({ behavior: 'smooth', block: 'center' });
                    showToast('We couldn\u2019t finish the security check. Please complete it above, or refresh the page, then press Pay again.', 'error', 8000);
                    return;
                }
            }

            try {
                // STEP 0: Validate PaymentElement form
                btnText.innerHTML = this.getLoadingHTML('Validating payment...');
                const { error: submitError } = await this.elements.submit();
                if (submitError) {
                    throw new Error(submitError.message);
                }

                // STEP 1-2: Create order on backend (shared with the wallet flow).
                // Handles cart-sync, duplicate/idempotency replays and error triage.
                btnText.innerHTML = this.getLoadingHTML('Creating order...');
                const result = await this.createStripeOrder('stripe');

                // The helper already navigated away (already-paid replay) or showed a
                // terminal UI (email verification, flagged account) — nothing left to do.
                if (result.status === 'navigated') return;
                if (result.status === 'handled') {
                    btnText.textContent = originalText;
                    payBtn.disabled = false;
                    this.isSubmitting = false;
                    return;
                }

                const { client_secret, order_number } = result;

                // Never confirm a figure the shopper has not seen (item 52).
                if (this.orderTotalCheck(result.order) === 'changed') {
                    // Unpaid, so it must not keep the sale units from the next
                    // press, which may use another payment method.
                    if (await this._cancelStaleOrder(order_number, client_secret) === 'paid') return;
                    btnText.textContent = originalText;
                    payBtn.disabled = false;
                    this.isSubmitting = false;
                    return;
                }

                // STEP 3: Store full order data before confirmPayment
                // confirmPayment may redirect (3DS) before post-payment code runs
                // Guest users can't fetch order via API, so store everything needed for confirmation
                sessionStorage.setItem('lastOrder', JSON.stringify(this.buildOrderSnapshot(order_number, 'stripe')));

                // STEP 4: Confirm payment with Stripe PaymentElement
                btnText.innerHTML = this.getLoadingHTML('Processing payment...');

                const { error: stripeError } = await this.stripe.confirmPayment({
                    elements: this.elements,
                    clientSecret: client_secret,
                    confirmParams: {
                        return_url: `${window.location.origin}/order-confirmation?order=${encodeURIComponent(order_number)}`,
                        payment_method_data: {
                            billing_details: {
                                name: `${this.checkoutData.firstName} ${this.checkoutData.lastName}`,
                                email: this.checkoutData.email,
                                // '' not undefined: a 'never' field must be passed.
                                phone: this.checkoutData.phone || '',
                                address: {
                                    line1: this.checkoutData.address1,
                                    line2: this.checkoutData.address2 || undefined,
                                    city: this.checkoutData.city,
                                    state: this.checkoutData.region,
                                    postal_code: this.checkoutData.postcode,
                                    country: 'NZ'
                                }
                            }
                        }
                    }
                });

                // If we reach here, confirmPayment returned without redirecting (e.g. error)
                // Successful payments redirect to return_url — confirmation page handles the rest
                if (stripeError) {
                    DebugLog.error('[Payment] Stripe confirmPayment error:', stripeError.code, stripeError.decline_code, stripeError.message);
                    sessionStorage.removeItem('lastOrder');
                    // Cancel the pending order to restore stock. An error is not
                    // proof that nothing was charged: the answer may have been lost.
                    if (await this._cancelStaleOrder(order_number, client_secret) === 'paid') return;
                    throw new Error(this.getStripeErrorMessage(stripeError));
                }

            } catch (error) {
                DebugLog.error('Payment error:', error);
                this.showError(error.message || 'Payment failed. Please try again.', error.actions, 'card');

                btnText.textContent = originalText;
                this.isSubmitting = false;
                if (error.cooldown) this.payCooldown(error.cooldown);
                else payBtn.disabled = false;
            }
        },

        /**
         * Compare the order's total with the one on screen before confirming
         * (item 52, ERR-376). POST /api/orders prices by postcode, so it can
         * disagree with a fee quoted for an earlier address.
         *   'match'      → confirm
         *   'changed'    → the order's figures are now painted and the shopper is
         *                  told; NOT confirmed. The next press replays the same
         *                  pending order, whose total is then the one shown.
         *   'unverified' → the response carried no total (or nothing is shown);
         *                  confirm, but say so in the return value — never a
         *                  silent pass.
         */
        orderTotalCheck(order) {
            const total = Number(order && order.total_amount);
            const shown = typeof this.shownTotal === 'function' ? this.shownTotal() : null;
            if (!Number.isFinite(total) || !Number.isFinite(shown)) {
                DebugLog.warn('[Payment] order total not compared:', order && order.total_amount, shown);
                return 'unverified';
            }
            // The order's own figures are what the buyer pays, so the copy kept
            // for the confirmation page carries them too (ERR-427).
            if (this.totals) {
                this.totals.total = total;
                if (order.shipping_cost != null && Number.isFinite(Number(order.shipping_cost))) this.totals.shipping = Number(order.shipping_cost);
            }
            if (Math.abs(total - shown) < 0.005) return 'match';
            this._shownOrderTotal = total;
            if (typeof this.showServerTotal === 'function') this.showServerTotal(order);
            // The card form and the wallet sheet must ask for the order's amount.
            const cents = Math.round(total * 100);
            if (cents >= STRIPE_MIN_NZD_CENTS) {
                [this.elements, this.eceElements].forEach((e) => { if (e && typeof e.update === 'function') e.update({ amount: cents }); });
            }
            const fmt = `$${total.toFixed(2)}`;
            // Shipping for this address, or the units left at a sale price
            // (ERR-427): the response does not say which, so neither do we.
            this.showError(`Your total is now ${fmt}: shipping or a sale price changed. Nothing has been charged. Check the summary, then press pay again to pay ${fmt}.`);
            return 'changed';
        },

        /**
         * The ONE POST /api/orders body (ERR-362): card, wallet and points
         * orders differ ONLY in `payment_method` and the idempotency label, so
         * a points order can never drift from what a card order sends.
         */
        async _orderPayload(paymentMethod, idempotencyLabel) {
            // Build items array from cart
            const items = this.cartItems.map(item => this.withPrinterSlug({
                product_id: item.id,
                quantity: item.quantity,
                // How many of them the page shows at a sale price (ERR-427).
                // The server refuses with SALE_POOL_CHANGED when fewer are left.
                // Omitted at 0: no sale shown, nothing to protect.
                ...(item.sale_units > 0 ? { expected_sale_units: Math.min(item.sale_units, item.quantity) } : {})
            }, item));

            // The backend validates all prices server-side (and, for a card,
            // creates the PaymentIntent).
            const isGuest = typeof Auth === 'undefined' || !Auth.isAuthenticated();
            return {
                items: items,
                shipping_address: {
                    first_name: this.checkoutData.firstName,
                    last_name: this.checkoutData.lastName,
                    phone: this.checkoutData.phone || '',
                    address_line_1: this.checkoutData.address1,
                    address_line_2: this.checkoutData.address2 || '',
                    city: this.checkoutData.city,
                    // OPTIONAL (BF-100, backend 2026-10-06): the zone comes from
                    // postal_code. A cart-wallet address whose `state` matches no
                    // region sends none — omitted, never '' and never guessed.
                    ...(this.checkoutData.region ? { region: this.checkoutData.region } : {}),
                    postal_code: this.checkoutData.postcode,
                    country: 'NZ'
                },
                shipping_tier: this.checkoutData.shippingTier || '',
                shipping_zone: this.checkoutData.shippingZone || '',
                // OMITTED, NEVER GUESSED. The backend removed its own
                // `Joi.string().valid('urban','rural').default('urban')` from
                // order-create on 2026-09-10, at our request, so that a client
                // which says nothing records NULL instead of a fabricated
                // 'urban'. `|| 'urban'` here would have handed that default
                // straight back from the other side of the wire and made the
                // backend's change a no-op — we would have stopped backfilling
                // the past and started fabricating the future instead.
                //
                // THE KEY IS OMITTED RATHER THAN SENT AS null. "A client that
                // sends nothing now records NULL" is what the backend
                // documented and therefore what is tested; an explicit
                // `delivery_type: null` has to survive a Joi `.valid()` list
                // that names only two strings, and we have not measured that it
                // does. Absence is the path with a stated contract.
                //
                // checkout-page.js stores `null` (not `undefined`) for the same
                // reason in reverse: that object is JSON in sessionStorage,
                // where an `undefined` key disappears and cannot be told from
                // one that was never written.
                ...(this.checkoutData.deliveryType ? { delivery_type: this.checkoutData.deliveryType } : {}),
                estimated_shipping: this.checkoutData.estimatedShipping ?? null,
                save_address: this.checkoutData.saveAddress !== false,
                customer_notes: this.checkoutData.orderNotes || '',
                payment_method: paymentMethod,
                ...this.orderLevelPrinterSlug(items),
                ...this.reminderConsentField(this.checkoutData),
                idempotency_key: await this.getIdempotencyKey(idempotencyLabel),
                // gclid stays a key (null when absent, as before); gbraid / wbraid
                // ride along only when the landing carried them (item 34, ERR-369).
                gclid: typeof getGclid === 'function' ? getGclid() : null,
                ...this.clickIdFields(),
                ga_client_id: typeof getGaClientId === 'function' ? getGaClientId() : null,
                ...(isGuest && { guest_email: this.checkoutData.email }),
                ...(isGuest && this.checkoutData.phone && { guest_phone: this.checkoutData.phone }),
                ...(isGuest && this.turnstileToken && { turnstile_token: this.turnstileToken })
            };
        },

        /**
         * POST /api/orders and SPEND the guest Turnstile token, whatever the
         * answer (ERR-376, item 51). The backend consumes a token as soon as it
         * has checked it — success, refusal or a throw from api.js alike — so a
         * press that kept it re-sent a dead token and was refused again. The
         * reset clears `turnstileToken`, so the next press waits for a fresh one
         * (handlePayment → _awaitTurnstileToken). EVERY order POST goes here.
         */
        async _createOrderSpendingToken(payload) {
            // A guest order carries the token held NOW: a retry body built
            // before the last reset would otherwise re-send the spent one.
            if (payload && payload.guest_email) {
                if (!this.turnstileToken) await this._awaitTurnstileToken(this.TURNSTILE_PAY_WAIT_MS);
                if (this.turnstileToken) payload.turnstile_token = this.turnstileToken;
                else delete payload.turnstile_token;
            }
            try {
                return await API.createOrder(payload);
            } finally {
                this.resetTurnstile();
            }
        },

        /**
         * Create a Stripe order on the backend and normalise the response.
         *
         * This is the SINGLE source of order creation for BOTH Stripe paths — the
         * card form (handlePayment) and the Express Checkout wallet buttons
         * (initExpressCheckout). It performs cart-sync, POST /api/orders, and the
         * full duplicate/idempotency + error-code triage, then hands the caller a
         * discriminated result so each caller can confirm on ITS OWN Elements
         * instance with its own confirmParams:
         *
         *   { status: 'confirm', client_secret, order_number }  → caller confirms
         *   { status: 'navigated' }                             → already redirected (already-paid replay)
         *   { status: 'handled' }                               → terminal UI shown (email verify / flagged)
         *   throws Error(message)                               → retryable; caller shows the message
         *
         * The order is always payment_method:'stripe' (a points-paid order is
         * createPointsOrder, same body). `idempotencyLabel` only
         * varies the idempotency HASH so a wallet attempt ('stripe-wallet') never
         * collides with a card attempt ('stripe') and get routed into the wrong
         * confirm path. NOTE: this method never calls confirmPayment itself and is
         * agnostic to which Elements instance/wallet the caller will confirm with.
         *
         * @param {string} idempotencyLabel  passed to getIdempotencyKey (e.g. 'stripe' | 'stripe-wallet')
         */
        async createStripeOrder(idempotencyLabel) {
            // NO cart sync before the order (ERR-376, handoff 26 Oct item 51).
            // A "STEP 0.5" here POSTed /api/cart/items for every line on every
            // press. That endpoint ADDS, so each refused press grew the server
            // cart and the next order (order 2026100602: 3 cartridges bought,
            // 9 charged). POST /api/orders prices the request body; nothing
            // builds the order from the server cart. Never re-add a sync here.

            // A PayPal payment started in this browser may have gone through
            // after the page said it had not. Never charge a card on top of it.
            if (await this._paypalPaidInstead()) return { status: 'navigated' };

            const orderResponse = await this._createOrderSpendingToken(await this._orderPayload('stripe', idempotencyLabel));

            // Handle duplicate/idempotent replay
            if (orderResponse.ok && orderResponse.data?.is_duplicate) {
                const dupData = orderResponse.data;
                const dupOrderNumber = dupData.order_number;
                const dupPaymentMethod = dupData.payment_method;

                // If duplicate is from a different payment method (e.g. cancelled PayPal),
                // cancel it and ask the user to retry with a fresh Stripe order
                if (dupPaymentMethod && dupPaymentMethod !== 'stripe') {
                    const cancelled = await this._cancelStaleOrder(dupOrderNumber);
                    if (cancelled === 'paid') return { status: 'navigated' };
                    if (cancelled === 'stop') throw new Error(this.PAYPAL_UNCONFIRMED_MESSAGE);
                    throw new Error('A previous payment attempt was cleared. Please click Pay again.');
                }

                if (dupData.client_secret) {
                    // Payment wasn't completed — let the caller retry with the existing
                    // PaymentIntent, confirming on its own Elements instance.
                    return { status: 'confirm', client_secret: dupData.client_secret, order_number: dupOrderNumber, order: dupData };
                }

                // No client_secret — verify payment method before assuming paid
                if (!dupPaymentMethod) {
                    // Unknown state: no client_secret AND no payment_method info
                    // Fetch order status to verify it's actually paid before redirecting
                    try {
                        const orderCheck = await API.getOrder(dupOrderNumber);
                        if (orderCheck.ok && orderCheck.data?.status === 'paid') {
                            sessionStorage.setItem('lastOrder', JSON.stringify(this.buildOrderSnapshot(dupOrderNumber, 'stripe')));
                            sessionStorage.removeItem('checkoutData');
                            window.location.href = `/order-confirmation?order=${encodeURIComponent(dupOrderNumber)}`;
                            return { status: 'navigated' };
                        }
                    } catch (e) {
                        DebugLog.warn('Could not verify duplicate order status:', e.message);
                    }
                    // Not confirmed paid — cancel and let user retry
                    const cancelled = await this._cancelStaleOrder(dupOrderNumber);
                    if (cancelled === 'paid') return { status: 'navigated' };
                    if (cancelled === 'stop') throw new Error(this.PAYPAL_UNCONFIRMED_MESSAGE);
                    throw new Error('A previous payment attempt was cleared. Please click Pay again.');
                }

                // Same payment method (stripe), no client_secret = already paid — redirect
                sessionStorage.setItem('lastOrder', JSON.stringify(this.buildOrderSnapshot(dupOrderNumber, 'stripe')));
                sessionStorage.removeItem('checkoutData');
                window.location.href = `/order-confirmation?order=${encodeURIComponent(dupOrderNumber)}`;
                return { status: 'navigated' };
            }

            if (!orderResponse.ok) {
                const errorCode = orderResponse.code || '';
                const errorMsg = orderResponse.error || 'Failed to create order';

                const paidOrder = this._alreadyPaidOrderNumber(orderResponse);
                if (paidOrder) {
                    await this._finishPayPalPaid(paidOrder);
                    return { status: 'navigated' };
                }

                // Loyalty points balance changed between cart and pay — the points
                // discount can no longer be honoured. Send them back to re-apply.
                // The backend refused the guest email (FE master checklist
                // item 15, ERR-307). Order 2026100602: this fell to the generic
                // throw below and Pay looked dead twice. Say what is wrong, beside
                // Pay, with the way back to the one field that fixes it.
                const emailDetail = this.rejectedEmailDetail(orderResponse);
                if (emailDetail) {
                    this.showEmailRejected(emailDetail);
                    return { status: 'handled' };
                }

                if (errorCode === 'INSUFFICIENT_POINTS') {
                    throw new Error('Your loyalty points balance changed, so the points discount is no longer valid. Please return to your cart to re-apply your points, then try again.');
                }

                // An admin-only product reached the order endpoint (ERR-246).
                // Terminal: the same rule refused it at POST /api/cart/items and
                // at POST /api/cart/validate, so there is nothing to retry and no
                // second payment method that would work. Say what it is and stop,
                // rather than letting it fall to the generic "failed to create
                // order" that reads like a hiccup and invites another attempt.
                if (typeof AdminOnlyRefusal !== 'undefined' && AdminOnlyRefusal.is(orderResponse)) {
                    throw new Error(AdminOnlyRefusal.text(orderResponse));
                }

                if (errorCode === 'DUPLICATE_ORDER') {
                    const details = orderResponse.data?.error?.details || orderResponse.data?.details || {};
                    const existingOrder = details.order_number;
                    const existingClientSecret = details.client_secret;
                    const existingPaymentMethod = details.payment_method;

                    // Stale order from different payment method (e.g. cancelled PayPal) — cancel and retry
                    if (existingOrder && existingPaymentMethod && existingPaymentMethod !== 'stripe') {
                        const cancelled = await this._cancelStaleOrder(existingOrder);
                        if (cancelled === 'paid') return { status: 'navigated' };
                        if (cancelled === 'stop') throw new Error(this.PAYPAL_UNCONFIRMED_MESSAGE);
                        throw new Error('A previous payment attempt was cleared. Please click Pay again.');
                    }

                    if (existingOrder && !existingClientSecret) {
                        // Same payment method or unknown, no client_secret
                        if (!existingPaymentMethod) {
                            // Unknown state — verify order is actually paid before redirecting
                            try {
                                const orderCheck = await API.getOrder(existingOrder);
                                if (orderCheck.ok && orderCheck.data?.status === 'paid') {
                                    window.location.href = `/order-confirmation?order=${encodeURIComponent(existingOrder)}`;
                                    return { status: 'navigated' };
                                }
                            } catch (e) {
                                DebugLog.warn('Could not verify duplicate order status:', e.message);
                            }
                            // Not confirmed paid — cancel and let user retry
                            const cancelled = await this._cancelStaleOrder(existingOrder);
                            if (cancelled === 'paid') return { status: 'navigated' };
                            if (cancelled === 'stop') throw new Error(this.PAYPAL_UNCONFIRMED_MESSAGE);
                            throw new Error('A previous payment attempt was cleared. Please click Pay again.');
                        }
                        // payment_method is 'stripe' and no client_secret = already paid
                        window.location.href = `/order-confirmation?order=${encodeURIComponent(existingOrder)}`;
                        return { status: 'navigated' };
                    } else if (existingOrder && existingClientSecret) {
                        // Payment wasn't completed — show error so user retries
                        throw new Error('Your previous payment was not completed. Please try again.');
                    }
                } else if (errorCode === 'DUPLICATE_REQUEST') {
                    // Concurrent request — wait and check
                    await new Promise(r => setTimeout(r, 2000));
                    try {
                        const pending = await API.checkPendingOrder(await this.getIdempotencyKey(idempotencyLabel));
                        if (pending.ok && pending.data?.order_number) {
                            // Only redirect if payment was completed (no client_secret means paid)
                            if (!pending.data.client_secret) {
                                window.location.href = `/order-confirmation?order=${encodeURIComponent(pending.data.order_number)}`;
                                return { status: 'navigated' };
                            }
                            // Has client_secret — payment still pending, let user retry
                            throw new Error('Your previous payment was not completed. Please try again.');
                        }
                    } catch (e) {
                        if (e.message?.includes('not completed')) throw e;
                        /* fall through to error */
                    }
                } else if (errorCode === 'EMAIL_NOT_VERIFIED') {
                    this.showEmailVerificationRequired();
                    return { status: 'handled' };
                } else if (errorCode === 'ORDER_TOTAL_TOO_LOW') {
                    throw new Error('Your order total is below the minimum. Please add more items.');
                } else if (errorCode === 'ACCOUNT_FLAGGED') {
                    if (typeof showToast === 'function') {
                        showToast('Your account has been flagged for review. Please contact support.', 'error', 0);
                    }
                    return { status: 'handled' }; // Don't throw — just show toast
                } else if (errorCode === 'DISPOSABLE_EMAIL') {
                    throw new Error('Please use a permanent email address for your order.');
                } else if (errorCode === 'IP_FLAGGED') {
                    if (typeof showToast === 'function') {
                        showToast('Unable to process your order. Please contact support.', 'error', 0);
                    }
                    return { status: 'handled' };
                } else if (errorCode === 'TURNSTILE_MISSING') {
                    throw new Error('Please complete the security check and try again.');
                } else if (errorCode === 'TURNSTILE_FAILED') {
                    throw new Error('Security verification failed. Please complete the check and try again.');
                }
                // Coupon refusals, DUPLICATE_REQUEST after the pending check,
                // PENDING_PAYMENT_IN_PROGRESS (ERR-410).
                const refusal = this.orderRefusal(errorCode, orderResponse);
                if (refusal) throw refusal;
                throw new Error(errorMsg);
            }

            this.resetRefusalCounts();
            const { client_secret, order_number } = orderResponse.data;
            return { status: 'confirm', client_secret, order_number, order: orderResponse.data };
        },


        /**
         * ERR-362 — what each points-order refusal means to the shopper
         * (backend response 2026-10-17, "Loyalty points" ask 4). `retry: 'card'`
         * = the order is no longer $0: re-read the cart and offer card/PayPal.
         */
        POINTS_ORDER_ERRORS: {
            POINTS_REQUIRE_ACCOUNT: { text: 'Sign in to pay with your points.' },
            POINTS_NOT_APPLIED: { text: 'No points are applied to this cart any more. If you just placed this order, it is in your account under Orders — check there before trying again.', retry: 'card' },
            POINTS_TOTAL_NOT_ZERO: { text: 'Your points no longer cover the whole order (shipping to this address can cost more than the cart’s estimate). Pay the rest by card or PayPal below.', retry: 'card' },
            INSUFFICIENT_POINTS: { text: 'Your points balance changed, so the points discount is no longer valid. Re-apply your points above, then try again.', retry: 'card' },
            POINTS_ORDER_FAILED: { text: 'We couldn’t complete the order. It has been cancelled and your points are back on the cart — please try again.' },
            PENDING_PAYMENT_IN_PROGRESS: { text: 'An earlier card or PayPal payment for this cart is still being processed. Wait a minute, then check your orders before trying again.' },
            DUPLICATE_REQUEST: { text: 'This order is already being placed — wait a moment, then check your orders.' },
            POINTS_PAYMENT_REQUIRED: { text: 'Your points cover this order — reload the page to place it without a card.' },
        },

        /**
         * Place a $0 order paid entirely by points: POST /api/orders with
         * `payment_method:"points"`, the same body as a card order. The server
         * places it only when points are applied AND its own total is exactly
         * $0; it answers 201 with status `paid` and no client_secret.
         *
         *   { status: 'navigated' }        → confirmation page
         *   { status: 'refused', code, text, retry, details } → shown by the caller
         */
        async createPointsOrder() {
            let res;
            try {
                res = await this._createOrderSpendingToken(await this._orderPayload('points', 'points'));
            } catch (err) {
                // A plain 400 throws (api.js): POINTS_NOT_APPLIED, POINTS_PAYMENT_REQUIRED, field validation.
                res = { ok: false, code: err && err.code, error: err && err.message, details: err && err.details };
            }
            const d = res && res.ok ? res.data : null;
            if (d && d.order_number && d.status === 'paid' && d.payment_required === false) {
                const snap = this.buildOrderSnapshot(d.order_number, 'points');
                snap.total = 0;
                snap.points_redeemed = d.points_redeemed ?? null;
                if (typeof d.shipping_cost === 'number') snap.shipping_cost = d.shipping_cost;
                sessionStorage.setItem('lastOrder', JSON.stringify(snap));
                sessionStorage.removeItem('checkoutData');
                window.location.href = `/order-confirmation?order=${encodeURIComponent(d.order_number)}&paid=points`;
                return { status: 'navigated' };
            }
            if (d) {
                // 2xx that is not a paid $0 order: never treat it as one.
                return { status: 'refused', code: 'UNEXPECTED_RESPONSE', text: 'The order did not come back as paid. Check your orders before trying again.' };
            }
            const code = (res && (res.server_code || res.code)) || '';
            const details = (res && (res.details || (res.data && res.data.error && res.data.error.details))) || null;
            // Same answer as _alreadyPaidOrderNumber, read off the locals above.
            if (code === 'ORDER_ALREADY_PAID' && details && details.order_number) {
                await this._finishPayPalPaid(details.order_number);
                return { status: 'navigated' };
            }
            const known = this.POINTS_ORDER_ERRORS[code];
            if (!known && /^PROMO_COUPON_/.test(code)) {
                const refusal = this.orderRefusal(code, res);
                if (refusal) return { status: 'refused', code, text: refusal.message, actions: refusal.actions, details };
            }
            let text = known ? known.text : ((res && res.error) || 'We couldn’t place your order. Please try again.');
            if (code === 'PENDING_PAYMENT_IN_PROGRESS' && details && details.order_number) {
                text += ` (Order ${details.order_number}.)`;
            }
            return { status: 'refused', code, text, retry: known && known.retry, details };
        },

        /** Pay-button handler in points mode: no card, no Turnstile (a points order needs an account). */
        async handlePointsOrder() {
            const payBtn = document.getElementById('pay-now-btn');
            const btnText = document.getElementById('pay-button-text');
            this.isSubmitting = true;
            if (payBtn) payBtn.disabled = true;
            if (btnText) btnText.innerHTML = this.getLoadingHTML('Placing order...');
            let out;
            try {
                out = await this.createPointsOrder();
            } catch (err) {
                out = { status: 'refused', code: 'FETCH_FAILED', text: 'We couldn’t reach the server. Check your orders before trying again.' };
            }
            if (out.status === 'navigated') return;
            this.isSubmitting = false;
            if (out.code === 'POINTS_TOTAL_NOT_ZERO') this.pointsRefused = true;
            this.showError(out.text, out.actions, 'points');
            if (out.retry === 'card' && typeof CheckoutPage !== 'undefined' && typeof CheckoutPage.refreshLoyalty === 'function') {
                // Re-read the server cart: _syncPointsOrder leaves points mode
                // when the total is no longer $0, and the card form comes back.
                await CheckoutPage.refreshLoyalty();
            }
            if (btnText) btnText.textContent = this.payLabel();
            this.updatePayButton();
        },

        /**
         * Build a complete order snapshot for sessionStorage.
         * Guest users can't fetch orders via API, so we store everything
         * the confirmation page needs to render the full order details.
         */
        buildOrderSnapshot(orderNumber, paymentMethod) {
            const cd = this.checkoutData || {};
            return {
                order_number: orderNumber,
                email: cd.email,
                payment_method: paymentMethod,
                total: this.totals?.total || 0,
                subtotal: this.totals?.subtotal || 0,
                shipping_cost: this.totals?.shipping || 0,
                shipping_tier: cd.shippingTier || '',
                delivery_zone: cd.shippingZone || cd.deliveryZone || '',
                shipping_address: {
                    first_name: cd.firstName,
                    last_name: cd.lastName,
                    phone: cd.phone || '',
                    address_line1: cd.address1,
                    address_line2: cd.address2 || '',
                    city: cd.city,
                    region: cd.region,
                    postal_code: cd.postcode,
                    country: 'NZ'
                },
                items: (this.cartItems || []).map(item => ({
                    product_name: item.name || item.title,
                    quantity: item.quantity,
                    unit_price: item.price,
                    image_url: item.image_url || item.image || null,
                    brand: item.brand || null,
                    source: item.source || null,
                    sku: item.sku || null
                })),
                created_at: new Date().toISOString()
            };
        },

        /**
         * Add `printer_slug` to one order line — but only when we actually know it.
         *
         * data-tracking-capture aug2026 §1.2. The backend takes it per-item, with
         * an order-level fallback, and asks that we send it ONLY when it is real:
         * an unresolvable slug records nothing, and a guessed one corrupts the
         * printer-ecosystem analysis the field exists to enable. So this omits
         * the key entirely rather than sending null — an absent key is "we don't
         * know", which is exactly true, while `printer_slug: null` invites a
         * reader to wonder whether the printer was cleared.
         *
         * There are two payload builders on this page (Stripe and PayPal) that
         * are near-verbatim copies of each other. They must change together, so
         * the logic lives in one function that both call rather than in two
         * literals that will drift.
         */
        withPrinterSlug(line, cartItem) {
            const slug = (typeof PrinterContext !== 'undefined')
                ? PrinterContext.normalize(cartItem && cartItem.printer_slug)
                : null;
            if (slug) line.printer_slug = slug;
            return line;
        },

        /**
         * The `reminder_consent` spread for POST /api/orders (FE master checklist
         * item 19), or `{}`. ONLY a literal true — the shopper ticked the unticked
         * box on /checkout — sends it; the backend records consent for a literal
         * true and nothing else, and we never send `false` (absent = not asked).
         * ONE owner for both builders (Stripe + PayPal) so the rails cannot drift.
         * The cart wallet's checkoutData has no such key ⇒ nothing is sent.
         */
        /**
         * The iPhone click ids for POST /api/orders: `{gbraid?, wbraid?}`, each
         * only when stored (main.js getClickIds — one capture, one expiry, a new
         * ad click replaces all three). Both order bodies spread this, so the
         * card and PayPal rails cannot disagree (item 34, ERR-369).
         */
        clickIdFields() {
            const ids = typeof getClickIds === 'function' ? getClickIds() : {};
            const out = {};
            if (ids.gbraid) out.gbraid = ids.gbraid;
            if (ids.wbraid) out.wbraid = ids.wbraid;
            return out;
        },

        reminderConsentField(checkoutData) {
            return checkoutData && checkoutData.reminderConsent === true ? { reminder_consent: true } : {};
        },

        /**
         * The order-level `printer_slug` spread, or `{}`.
         *
         * Only safe when the cart speaks with one voice — EXACTLY ONE distinct
         * known slug across the lines — because the backend applies this value to
         * every line that lacks its own. A two-printer cart returns {} and lets
         * the per-item values stand alone: applying either printer to the lines
         * that lack one would be precisely the guess §1.2 warns against, and
         * "most common" is a guess with arithmetic in front of it.
         */
        orderLevelPrinterSlug(items) {
            if (typeof PrinterContext === 'undefined') return {};
            const slug = PrinterContext.orderLevel(items || []);
            return slug ? { printer_slug: slug } : {};
        },

        /**
         * Helper: Get loading spinner HTML
         */
        getLoadingHTML(text) {
            return `
                <span style="display:inline-flex;align-items:center;gap:8px">
                    <svg class="animate-spin" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                        <circle cx="12" cy="12" r="10" stroke-opacity="0.25"/>
                        <path d="M12 2a10 10 0 0 1 10 10" stroke-opacity="1"/>
                    </svg>
                    ${text}
                </span>
            `;
        },

        /**
         * Map a Stripe error to a user-friendly message.
         * Stripe's raw messages are sometimes too technical for customers.
         */
        getStripeErrorMessage(stripeError) {
            const code = stripeError?.code;
            const declineCode = stripeError?.decline_code;
            const friendly = {
                card_declined:           'Your card was declined. Please try a different card or contact your bank.',
                insufficient_funds:      'Your card has insufficient funds. Please try a different card.',
                expired_card:            'Your card has expired. Please use a different card.',
                incorrect_cvc:           'Incorrect security code (CVV). Please check and try again.',
                incorrect_number:        'Your card number is incorrect. Please check and try again.',
                invalid_number:          'Your card number is invalid. Please check and try again.',
                invalid_expiry_month:    'Your card expiry month is invalid.',
                invalid_expiry_year:     'Your card expiry year is invalid.',
                processing_error:        'An error occurred processing your card. Please try again in a moment.',
                do_not_honor:            'Your card was declined. Please contact your bank or try a different card.',
                lost_card:               'Your card was declined. Please try a different card.',
                stolen_card:             'Your card was declined. Please try a different card.',
                pickup_card:             'Your card was declined. Please try a different card.',
                fraudulent:              'Your card was declined. Please try a different card.',
                generic_decline:         'Your card was declined. Please contact your bank or try a different card.',
                payment_intent_authentication_failure: 'Payment authentication failed. Please try again.',
            };
            return friendly[declineCode] || friendly[code] || stripeError?.message || 'Payment failed. Please try again.';
        },

        /**
         * Show error message and scroll it into view.
         *
         * `actions` (ERR-410) = buttons beside the message, from orderRefusal():
         *   'remove' → Remove coupon   'retry' → Try again (card only: a
         *   wallet sheet or the PayPal popup cannot be reopened from a click
         *   here, so those flows say "press it again" in the text instead)
         *   'orders' → link to /account/orders   'contact' → link to /contact
         */
        showError(message, actions, flow) {
            const errorEl = document.getElementById('card-errors');
            if (errorEl) {
                delete errorEl.dataset.error;
                const list = (Array.isArray(actions) ? actions : [])
                    .filter((a) => this.REFUSAL_ACTIONS[a] && (a !== 'retry' || flow === 'card'));
                const links = { orders: '/account/orders', contact: '/contact', cart: '/cart' };
                const buttons = list.map((a) => links[a]
                    ? `<a href="${links[a]}" class="card-errors__action" data-refusal-action="${a}">${esc(this.REFUSAL_ACTIONS[a])}</a>`
                    : `<button type="button" class="card-errors__action" data-refusal-action="${a}">${esc(this.REFUSAL_ACTIONS[a])}</button>`).join('');
                // esc() provided by utils.js
                errorEl.innerHTML = `
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>
                    ${list.length ? `<span>${esc(message)}</span>${buttons}` : esc(message)}
                `;
                if (list.length) errorEl.dataset.error = 'refusal';
                const removeBtn = errorEl.querySelector && errorEl.querySelector('[data-refusal-action="remove"]');
                if (removeBtn) removeBtn.addEventListener('click', () => this.removeCouponAfterRefusal(removeBtn));
                const retryBtn = errorEl.querySelector && errorEl.querySelector('[data-refusal-action="retry"]');
                if (retryBtn) retryBtn.addEventListener('click', () => { this.clearError(); this.handlePayment(); });
                errorEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
            }
        },

        clearError() {
            const errorEl = document.getElementById('card-errors');
            if (errorEl) { errorEl.innerHTML = ''; delete errorEl.dataset.error; }
        },

        /* ── POST /api/orders refusals with a way forward (backend note 29 Nov §1, ERR-410) ──
         * A refused coupon STAYS on the cart: every new attempt is refused the
         * same way until the shopper removes it. So the message carries the
         * button that fixes it, and nothing here ever retries by itself.
         * Switch on error.code, never on the message. The backend's
         * error.message is shown word for word when it sent one. */
        REFUSAL_ACTIONS: { remove: 'Remove coupon', retry: 'Try again', orders: 'Check your orders', contact: 'Contact us', cart: 'Review your cart' },
        DUPLICATE_COOLDOWN_MS: 5000,
        _coupon503s: 0,
        _duplicateRequests: 0,

        resetRefusalCounts() {
            this._coupon503s = 0;
            this._duplicateRequests = 0;
        },

        /** An Error carrying `code` + `actions` (+ `cooldown` ms), or null when the code is not one of these. */
        orderRefusal(code, res) {
            const said = (res && typeof res.error === 'string' && res.error.trim()) || '';
            const details = (res && (res.details || (res.data && res.data.error && res.data.error.details))) || null;
            const make = (message, actions, cooldown) => {
                const err = new Error(message);
                err.code = code;
                err.actions = actions;
                if (cooldown) err.cooldown = cooldown;
                return err;
            };
            if (code === 'PROMO_COUPON_ALREADY_USED' || code === 'PROMO_COUPON_LIMIT_REACHED') {
                this._coupon503s = 0;
                return make(said || 'This coupon can no longer be used. Remove it to pay without it.', ['remove']);
            }
            if (code === 'SALE_POOL_CHANGED') {
                // Fewer sale units left than the page showed (ERR-427). No order
                // was made. The cart page shows the new prices.
                return make(said || 'The sale price or sale quantity for an item has changed. Please review your cart.', ['cart']);
            }
            if (code === 'PROMO_COUPON_UNAVAILABLE') {
                // A retry of the same cart is safe (the order was already
                // cancelled). After a second 503, also offer to drop the coupon.
                this._coupon503s += 1;
                return make(said || 'We could not apply your coupon. Please try again.',
                    this._coupon503s >= 2 ? ['retry', 'remove'] : ['retry']);
            }
            if (code === 'DUPLICATE_REQUEST') {
                this._duplicateRequests += 1;
                const base = said || 'Order already being processed. Please wait.';
                if (this._duplicateRequests >= 2) {
                    return make(`${base} If this keeps happening, wait a few minutes or check your orders before paying again.`, ['orders']);
                }
                return make(base, [], this.DUPLICATE_COOLDOWN_MS);
            }
            if (code === 'PENDING_PAYMENT_IN_PROGRESS') {
                const num = details && details.order_number ? ` (order ${details.order_number})` : '';
                return make(`An earlier payment for this cart is still being processed${num}. Wait a minute, then check your orders before trying again.`, ['orders']);
            }
            return null;
        },

        /**
         * ONE reader for POST /api/orders/:n/capture-paypal (handoff 30 Nov 3g),
         * shared by the popup (onApprove) and the redirect return. Never retries.
         *   → { paid: true } | { paid: false, message, actions }
         * - 200 with a revenue status = paid. A retried capture on a paid order
         *   now answers 200 "Payment already captured" with the order's CURRENT
         *   status (paid/processing/shipped/delivered/completed), not only 'paid'.
         * - 409 PAYPAL_CAPTURED_ORDER_NOT_OPEN: money taken, order closed. Backend
         *   message verbatim + Contact us; never a success page (team refunds).
         * - 5xx: "Payment received but the order status could not be confirmed" —
         *   send them to their orders, do not capture again.
         * - 409 PAYPAL_NOT_CAPTURED (backend 5 Dec 2026): PayPal holds no payment
         *   for this order (never approved, approval expired, funding declined).
         *   Nothing was taken, so no "payment received" wording and no warning
         *   against paying again. `notCaptured` lets a caller that only asked
         *   "did they approve?" show its own message instead.
         * The API envelope's `error` is a STRING (api.js) — `.error.message` was
         * always undefined, so every failure used to show the generic line.
         */
        CAPTURE_PAID_STATUSES: ['paid', 'processing', 'shipped', 'delivered', 'completed'],
        captureOutcome(res) {
            if (res && res.ok && res.data && this.CAPTURE_PAID_STATUSES.includes(res.data.status)) return { paid: true };
            const said = (res && typeof res.error === 'string' && res.error.trim()) || '';
            if (res && res.code === 'PAYPAL_CAPTURED_ORDER_NOT_OPEN') {
                return { paid: false, message: said || 'Your PayPal payment went through, but this order was closed before it completed. Please contact us with your order number so we can sort it out.', actions: ['contact'] };
            }
            if (res && res.code === 'PAYPAL_NOT_CAPTURED') {
                return { paid: false, notCaptured: true, message: said || 'PayPal did not complete this payment, so your order has not been paid. Try PayPal again or pay by card.', actions: [] };
            }
            if (res && Number(res.status) >= 500) {
                return { paid: false, message: said || 'Payment received but the order status could not be confirmed. Check your orders before trying again.', actions: ['orders'] };
            }
            return { paid: false, message: (said || 'We couldn\u2019t confirm your PayPal payment.') + ' If PayPal shows the payment as taken, do not pay again: check your email for the order confirmation, or call us on 027 474 0115.', actions: ['contact'] };
        },

        /** Keep Pay disabled for `ms`, then let the shopper try once more. */
        payCooldown(ms) {
            const payBtn = document.getElementById('pay-now-btn');
            // A deadline, not just disabled=true: updatePayButton() runs from
            // Turnstile callbacks and total repaints during the hold, and must
            // not re-enable Pay early.
            this._cooldownUntil = Date.now() + ms;
            if (payBtn) payBtn.disabled = true;
            setTimeout(() => {
                this._cooldownUntil = 0;
                if (this.isSubmitting) return;
                if (typeof this.updatePayButton === 'function') this.updatePayButton();
                else if (payBtn) payBtn.disabled = false;
            }, ms);
        },

        /** The Remove coupon button: take it off the cart, repaint totals, let them pay without it. */
        async removeCouponAfterRefusal(btn) {
            if (btn) { btn.disabled = true; btn.textContent = 'Removing...'; }
            try {
                if (typeof this.removeCoupon === 'function') {
                    await this.removeCoupon();          // checkout-page: pill + summary + totals
                } else {
                    const res = await API.removeCoupon();
                    if (res && res.ok === false && res.code !== 'NOT_FOUND') throw new Error(API.extractErrorMessage(res, 'remove failed'));
                    await this.calculateTotals();
                }
                this.resetRefusalCounts();
                this.clearError();
                if (typeof showToast === 'function') showToast('Coupon removed. Your total has been updated.', 'success');
                if (!this.isSubmitting && typeof this.updatePayButton === 'function') this.updatePayButton();
            } catch (err) {
                DebugLog.warn('Remove coupon after refusal failed:', err && err.message);
                this.showError('We couldn’t remove the coupon. Please try again.', ['remove']);
            }
        },

        /**
         * The message of a VALIDATION_FAILED detail on `guest_email` (or
         * `email`), else null. PURE.
         */
        rejectedEmailDetail(resp) {
            if (!resp || resp.ok !== false || resp.code !== 'VALIDATION_FAILED') return null;
            const details = Array.isArray(resp.details) ? resp.details : [];
            const hit = details.find(d => d && (d.field === 'guest_email' || d.field === 'email'));
            if (!hit) return null;
            return typeof hit.message === 'string' && hit.message.trim()
                ? hit.message.trim() : 'Please enter a valid email address';
        },

        /**
         * Show a refused email beside Pay with a "Change email" link back to
         * /checkout#email. `loadCheckoutData` removed `checkoutData` from
         * sessionStorage when this page loaded, so it is written back first
         * (fresh `savedAt`): without that the shopper returns to an EMPTY form
         * and re-types the address too — what the 2026100602 shopper did.
         */
        showEmailRejected(message) {
            try {
                if (this.checkoutData) {
                    sessionStorage.setItem('checkoutData', JSON.stringify(Object.assign({}, this.checkoutData, { savedAt: Date.now() })));
                }
            } catch (e) {
                DebugLog.warn('Could not keep checkout details for the email fix:', e && e.message);
            }
            const errorEl = document.getElementById('card-errors');
            if (!errorEl) return;
            errorEl.innerHTML = `
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>
                <span>${esc(message)}</span>
                <a href="/checkout#email" class="card-errors__change-email" id="change-email-link">Change email</a>
            `;
            errorEl.dataset.error = 'email-rejected';
            // One page: the email field is above, so a hash link would only
            // scroll the URL. Open its section and put the caret in it.
            const link = this.embedded ? document.getElementById('change-email-link') : null;
            if (link) {
                link.addEventListener('click', (e) => {
                    e.preventDefault();
                    PaymentPage.focusEmail();
                });
            }
            errorEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        },

        /** Open the Contact section if collapsed and focus #email (one-page checkout). */
        focusEmail() {
            const email = document.getElementById('email');
            if (!email) return;
            const section = email.closest('.checkout-section');
            const edit = section && section.classList.contains('is-collapsed')
                ? section.querySelector('.checkout-section__edit-btn') : null;
            if (edit) edit.click();
            email.scrollIntoView({ behavior: 'smooth', block: 'center' });
            email.focus();
        },

        showEmailVerificationRequired() {
            const errorEl = document.getElementById('card-errors');
            if (errorEl) {
                errorEl.innerHTML = `
                    <div style="display:flex;flex-direction:column;gap:10px">
                        <div style="display:flex;align-items:center;gap:6px">
                            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>
                            <strong>Email verification required.</strong>
                        </div>
                        <p style="margin:0;font-size:14px;color:#555">Please verify your email address before placing an order. Check your inbox for a verification link.</p>
                        <button type="button" class="btn btn--secondary btn--sm" id="payment-resend-verification-btn">
                            Resend Verification Email
                        </button>
                    </div>
                `;
                errorEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });

                document.getElementById('payment-resend-verification-btn')?.addEventListener('click', async (e) => {
                    const btn = e.target;
                    btn.disabled = true;
                    btn.textContent = 'Sending\u2026';
                    try {
                        await API.resendVerificationEmail();
                        if (typeof showToast === 'function') {
                            showToast('Verification email sent! Check your inbox.', 'success');
                        }
                        btn.textContent = 'Email Sent';
                    } catch (err) {
                        if (typeof showToast === 'function') {
                            showToast('Failed to resend. Please try again.', 'error');
                        }
                        btn.disabled = false;
                        btn.textContent = 'Resend Verification Email';
                    }
                });
            }

            // Re-enable the pay button so the user can retry after verifying.
            // (The button is #pay-now-btn with label span #pay-button-text — the
            // old '#submit-payment' selector never matched, so this was dead.)
            this.isSubmitting = false;
            const submitBtn = document.getElementById('pay-now-btn');
            if (submitBtn) {
                submitBtn.disabled = false;
                const btnText = document.getElementById('pay-button-text') || submitBtn;
                btnText.textContent = 'Pay Now';
            }
        },

        /**
         * Initialize Cloudflare Turnstile widget for guest checkouts.
         * Widget is shown only when the user is not authenticated.
         */
        initTurnstile() {
            this.isGuestCheckout = typeof Auth === 'undefined' || !Auth.isAuthenticated();
            if (!this.isGuestCheckout) return;

            const siteKey = (typeof Config !== 'undefined' && Config.TURNSTILE_SITE_KEY) || '';
            if (!siteKey) return;

            const container = document.getElementById('turnstile-container');
            if (container) container.style.display = '';

            const self = this;
            const doRender = () => {
                self.turnstileWidgetId = turnstile.render('#turnstile-widget', {
                    sitekey: siteKey,
                    // Invisible unless Cloudflare needs the shopper (ERR-305, §8.1);
                    // runs from page load, long before Pay is pressed.
                    appearance: 'interaction-only',
                    'refresh-expired': 'auto',
                    callback: (token) => { self._onTurnstileToken(token); self.updatePayButton(); },
                    'expired-callback': () => { self.turnstileToken = null; self.updatePayButton(); },
                    'error-callback': () => { self.turnstileToken = null; self.updatePayButton(); }
                });
            };

            if (typeof turnstile !== 'undefined') {
                doRender();
            } else {
                // Poll until Turnstile SDK is ready (loaded async/defer)
                let attempts = 0;
                const poll = setInterval(() => {
                    if (typeof turnstile !== 'undefined') {
                        clearInterval(poll);
                        doRender();
                    } else if (++attempts > 20) {
                        clearInterval(poll);
                        DebugLog.warn('Turnstile SDK did not load in time');
                    }
                }, 250);
            }
        },

        /**
         * Reset the Turnstile widget after a failed/expired challenge.
         */
        resetTurnstile() {
            if (typeof turnstile !== 'undefined' && this.turnstileWidgetId !== undefined) {
                turnstile.reset(this.turnstileWidgetId);
            }
            this.turnstileToken = null;
        },

        /** sessionStorage key of the PayPal order awaiting capture (item 57, ERR-376). */
        PAYPAL_PENDING_KEY: 'paypalPending',
        // An earlier PayPal payment we could not confirm either way: never
        // "try again", always "do not pay again if PayPal shows it as paid".
        PAYPAL_UNCONFIRMED_MESSAGE: 'You started a PayPal payment a little earlier and we could not confirm whether it went through. If PayPal shows it as paid, do not pay again: check your email for the order confirmation, or call us on 027 474 0115. If it was not paid, press the payment button again.',

        /**
         * Keep the PayPal order for the capture step: in memory for the popup's
         * onApprove / onCancel / onError, and in storage for a buyer PayPal
         * sends back by REDIRECT (in-app browsers, the PayPal app) to
         * /checkout/paypal-return. sessionStorage is per window, and that
         * return can land in ANOTHER window (the PayPal popup itself), so
         * localStorage carries a copy too. Both are read only against PayPal's
         * own token (resumePayPalReturn), never on their own.
         */
        _rememberPayPalOrder(orderNumber, paypalOrderId) {
            this._pendingPayPalOrderNumber = orderNumber;
            this._pendingPayPalOrderId = paypalOrderId || null;
            this._pendingPayPalAt = Date.now();
            const entry = JSON.stringify({ order_number: orderNumber, paypal_order_id: paypalOrderId || null, at: this._pendingPayPalAt });
            try { sessionStorage.setItem(this.PAYPAL_PENDING_KEY, entry); } catch (_) { /* storage blocked: the popup path still has it in memory */ }
            try { localStorage.setItem(this.PAYPAL_PENDING_KEY, entry); } catch (_) { /* same */ }
        },

        /** Drop every copy of the pending PayPal order. */
        _forgetPayPalOrder() {
            this._pendingPayPalOrderNumber = null;
            this._pendingPayPalOrderId = null;
            try { sessionStorage.removeItem(this.PAYPAL_PENDING_KEY); } catch (_) { /* ignore */ }
            try { localStorage.removeItem(this.PAYPAL_PENDING_KEY); } catch (_) { /* ignore */ }
        },

        /** Only a PayPal order this recent is asked about before a card payment. */
        PAYPAL_RECHECK_MAX_AGE_MS: 60 * 60 * 1000,

        /**
         * Before a card, wallet or second PayPal payment starts: did a PayPal payment begun in
         * this browser go through after all? The page can say "cancelled" while
         * the buyer is still approving in a PayPal window, and the backend
         * completes an approved PayPal order on its own. A card charged now
         * would take the money twice. So ask once, at the last moment:
         *   paid                → the confirmation page; resolves true
         *   PAYPAL_NOT_CAPTURED → nothing was taken; resolves false, carry on
         *   anything else       → unknown: say so once (throws); the next press
         *                         goes ahead, because the order is then forgotten
         * Only an order from the last hour is asked about. After that the
         * backend has completed or cancelled it and the buyer has the email.
         */
        async _paypalPaidInstead() {
            let pending = (this._pendingPayPalOrderNumber && this._pendingPayPalOrderId)
                ? { order_number: this._pendingPayPalOrderNumber, paypal_order_id: this._pendingPayPalOrderId, at: this._pendingPayPalAt }
                : null;
            if (!pending) { try { pending = JSON.parse(localStorage.getItem(this.PAYPAL_PENDING_KEY) || 'null'); } catch (_) { pending = null; } }
            if (!pending || !pending.order_number || !pending.paypal_order_id) return false;
            if (!(Date.now() - Number(pending.at) <= this.PAYPAL_RECHECK_MAX_AGE_MS)) return false;

            let res = null;
            try { res = await API.capturePaypal(pending.order_number, pending.paypal_order_id); } catch (e) { res = { ok: false, error: e && e.message }; }
            const outcome = this.captureOutcome(res);
            if (outcome.paid) { await this._finishPayPalPaid(pending.order_number); return true; }
            if (outcome.notCaptured) {
                // That unpaid order still holds its units, and any sale price on
                // them (ERR-427). Let it go, or the buyer's own next order finds
                // the sale sold out.
                const cancelled = await this._cancelStaleOrder(pending.order_number, pending.paypal_order_id);
                // Still unclear: keep the order on record, so the next press asks again.
                if (cancelled === 'stop') throw new Error(this.PAYPAL_UNCONFIRMED_MESSAGE);
                this._forgetPayPalOrder();
                return cancelled === 'paid';
            }
            this._forgetPayPalOrder();
            const closed = res && res.code === 'PAYPAL_CAPTURED_ORDER_NOT_OPEN';
            const err = new Error(closed ? outcome.message
                : this.PAYPAL_UNCONFIRMED_MESSAGE);
            err.actions = closed ? outcome.actions : [];
            throw err;
        },

        /**
         * The PayPal window closed WITHOUT telling this page the buyer approved
         * (the SDK's onCancel / onError). That is not proof nothing was
         * approved: on 2 Dec 2026 a buyer approved in PayPal, the window could
         * not report back, the page said the payment failed and no order was
         * completed. So ask the backend once before saying anything. It
         * captures an approved payment (→ the confirmation page) and answers
         * PAYPAL_NOT_CAPTURED when there was nothing to take (→ the ordinary
         * message). Any other answer is unknown, so the buyer is told not to
         * pay again (captureOutcome), never "cancelled, try again".
         *   → 'paid' | 'shown'
         */
        async _settlePayPalAfterClose(ordinaryMessage) {
            const orderNumber = this._pendingPayPalOrderNumber;
            const paypalOrderId = this._pendingPayPalOrderId;
            if (!orderNumber || !paypalOrderId) { this.showError(ordinaryMessage); return 'shown'; }
            let res = null;
            try { res = await API.capturePaypal(orderNumber, paypalOrderId); } catch (e) { res = { ok: false, error: e && e.message }; }
            const outcome = this.captureOutcome(res);
            if (outcome.paid) { await this._finishPayPalPaid(orderNumber); return 'paid'; }
            // Not cancelled here: the buyer may still approve in PayPal. The next
            // press lets the order go (_paypalPaidInstead).
            if (outcome.notCaptured) this.showError(ordinaryMessage);
            else this.showError(outcome.message, outcome.actions, 'paypal');
            return 'shown';
        },

        /**
         * Cancel a stale order before a retry makes a new one. For a PayPal
         * order the backend asks PayPal first (read-only) and refuses to
         * cancel one PayPal has already completed, so a retry by card does not
         * pay a second time for it. Not a guarantee: a capture still in flight
         * at PayPal when it is asked can land after the cancel (the backend
         * logs that for a manual refund).
         *   409 ORDER_ALREADY_PAID    → that order IS paid (the backend has
         *                               recorded it): the confirmation page,
         *                               same as any paid PayPal order → 'paid'
         *   503 PAYPAL_STATUS_UNKNOWN → PayPal could not be asked; the order
         *                               was NOT cancelled → 'stop': no retry,
         *                               no new order, "do not pay again"
         *                               (PAYPAL_UNCONFIRMED_MESSAGE)
         *   anything else (cancelled, already gone, a network error) → 'cancelled',
         *   carry on exactly as before.
         * `paymentRef` proves a guest's order is theirs (see API.cancelOrder).
         */
        async _cancelStaleOrder(orderNumber, paymentRef) {
            let res = null;
            try {
                res = await API.cancelOrder(orderNumber, paymentRef);
            } catch (cancelErr) {
                DebugLog.warn('Could not cancel stale order:', cancelErr && cancelErr.message);
                return 'cancelled';
            }
            if (res && res.code === 'ORDER_ALREADY_PAID') {
                await this._finishPayPalPaid(orderNumber, /^pi_/.test(paymentRef || '') ? 'stripe' : 'paypal');
                return 'paid';
            }
            if (res && res.code === 'PAYPAL_STATUS_UNKNOWN') return 'stop';
            // Really gone: nothing is left to ask PayPal about.
            if (res && res.ok && orderNumber === this._pendingPayPalOrderNumber) this._forgetPayPalOrder();
            DebugLog.log('Cancelled stale order:', orderNumber);
            return 'cancelled';
        },

        /**
         * 409 ORDER_ALREADY_PAID from POST /api/orders: before the replay let
         * this cart's earlier PayPal order go, the backend asked PayPal and
         * found it already paid (and recorded it). Its order number, or null.
         * Every order path sends the buyer to its confirmation: a next press
         * would walk past the paid order and charge a second time.
         */
        _alreadyPaidOrderNumber(res) {
            if (!res || res.code !== 'ORDER_ALREADY_PAID') return null;
            const details = res.details || (res.data && res.data.error && res.data.error.details) || null;
            return (details && details.order_number) || null;
        },

        /** An order found paid (PayPal, or a card whose answer was lost): clear the cart and go to the confirmation page. */
        async _finishPayPalPaid(orderNumber, method = 'paypal') {
            try { await API.clearCart(); } catch (e) { DebugLog.warn('Could not clear cart:', e); }
            if (typeof Cart !== 'undefined') {
                Cart.items = [];
                // A pending removal refers to a cart that no longer
                // exists — purge it so it cannot fire against the
                // shopper's next cart (ERR-136).
                if (typeof Cart.purgePendingOps === 'function') Cart.purgePendingOps('order completed');
                document.querySelectorAll('.cart-count, .cart-badge, #cart-count').forEach(el => { el.textContent = '0'; });
            }
            localStorage.removeItem('inkcartridges_cart');
            try { sessionStorage.removeItem(this.PAYPAL_PENDING_KEY); } catch (_) { /* ignore */ }
            try { localStorage.removeItem(this.PAYPAL_PENDING_KEY); } catch (_) { /* ignore */ }
            sessionStorage.setItem('lastOrder', JSON.stringify(this.buildOrderSnapshot(orderNumber, method)));
            sessionStorage.removeItem('checkoutData');
            window.location.href = `/order-confirmation?order=${encodeURIComponent(orderNumber)}`;
        },

        /**
         * PayPal's REDIRECT return (item 57, ERR-376). The backend gives PayPal
         * /checkout/paypal-return (vercel.json sends it to
         * /checkout?paypal=return&token=<PayPal order id>) for buyers who leave
         * the popup flow. Capture only the order THIS tab created, matched by
         * PayPal's token; anything else is said out loud, never guessed — an
         * unmatched return must not invite a second payment.
         *   → { status: 'navigated' } | { status: 'refused', text }
         */
        async resumePayPalReturn(token) {
            // PayPal only sends a buyer here after they approved, and the backend
            // completes an approved order on its own about ten minutes later
            // (PayPal's approval webhook, 5 Dec 2026). So an unmatched return is
            // "wait for the email", and above all not an invitation to pay a
            // second time.
            const unmatched = 'This window could not match your PayPal payment to an order. If you approved the payment in PayPal, we complete the order for you and email the confirmation within 15 minutes, so do not pay again. No email after 30 minutes? Call us on 027 474 0115.';
            const matches = (p) => !!(p && p.order_number && p.paypal_order_id === token);
            const readPending = (storage) => { try { return JSON.parse(storage.getItem(this.PAYPAL_PENDING_KEY) || 'null'); } catch (_) { return null; } };
            let pending = token ? readPending(sessionStorage) : null;
            // The return can land in a window that did not create the order.
            if (token && !matches(pending)) { try { pending = readPending(localStorage); } catch (_) { pending = null; } }
            if (!token || !matches(pending)) {
                return { status: 'refused', text: unmatched };
            }
            let res = null;
            try { res = await API.capturePaypal(pending.order_number, token); } catch (e) { res = { ok: false, error: e && e.message }; }
            const outcome = this.captureOutcome(res);
            if (outcome.paid) {
                this.cartItems = (typeof Cart !== 'undefined' && Array.isArray(Cart.items)) ? Cart.items : this.cartItems;
                await this._finishPayPalPaid(pending.order_number);
                return { status: 'navigated' };
            }
            return { status: 'refused', text: outcome.message, actions: outcome.actions };
        },

        /**
         * Initialize PayPal button using PayPal JS SDK (popup approach)
         * Separate from Stripe — backend has its own PayPal integration
         */
        initPayPalButton() {
            const container = document.getElementById('paypal-button-container');
            if (!container) {
                DebugLog.warn('PayPal button container not found');
                return;
            }

            // Wait for PayPal SDK to load
            if (typeof paypal === 'undefined') {
                DebugLog.warn('PayPal SDK not loaded');
                container.innerHTML = '<p style="color: var(--gray-500); font-size: 0.8125rem; text-align: center;">PayPal unavailable. Please use card payment.</p>';
                return;
            }

            const self = this;

            paypal.Buttons({
                style: {
                    layout: 'vertical',
                    color: 'gold',
                    shape: 'rect',
                    label: 'paypal',
                    height: 48
                },

                // One-page checkout: PayPal is a way to PAY, not to skip the
                // details. Collect + validate the form first (createOrder reads
                // self.checkoutData); a form with errors keeps the popup shut.
                onClick: async (data, actions) => {
                    if (self.embedded && typeof self.collect === 'function') {
                        if (typeof self.requote === 'function') await self.requote();
                        const d = await self.collect();
                        if (!d) return actions.reject();
                        if (!(typeof d.estimatedShipping === 'number' && Number.isFinite(d.estimatedShipping))) {
                            self.showError('Shipping is still being calculated — one moment, then try PayPal again.');
                            return actions.reject();
                        }
                        self.checkoutData = d;
                        await self.calculateTotals();
                    }
                    return actions.resolve();
                },

                createOrder: async () => {
                    // An earlier PayPal payment from this browser may have gone
                    // through after the page said it had not: never start a
                    // second one on top of it (same question as the card path).
                    try {
                        if (await self._paypalPaidInstead()) throw new Error('PayPal payment already completed');
                    } catch (e) {
                        // Paid: already on its way to the confirmation page.
                        // Unknown: say so. Either way the SDK's onError stays quiet.
                        if (e && e.message !== 'PayPal payment already completed') self.showError(e.message, e.actions, 'paypal');
                        self._refusalShown = true;
                        throw e;
                    }
                    // A click that fails before it has an order must not make
                    // onError ask about the PREVIOUS click's PayPal order.
                    self._pendingPayPalOrderId = null;
                    DebugLog.log('[PayPal] createOrder called — building payload...');
                    // The ONE order body (ERR-376): PayPal used to hand-copy it,
                    // and the copy drifted from the card path (region always
                    // sent, no single owner of the quantities).
                    const orderPayload = await self._orderPayload('paypal', 'paypal');
                    DebugLog.log('[PayPal] Sending order payload:', JSON.stringify(orderPayload, null, 2));

                    const response = await self._createOrderSpendingToken(orderPayload);
                    DebugLog.log('[PayPal] API response:', JSON.stringify(response, null, 2));

                    if (!response.ok) {
                        const errorCode = response.code || '';
                        DebugLog.error('[PayPal] API returned error:', errorCode, response.error);
                        // Already paid: the confirmation page is loading. Abort
                        // this PayPal window and keep onError quiet.
                        const paidOrder = self._alreadyPaidOrderNumber(response);
                        if (paidOrder) {
                            await self._finishPayPalPaid(paidOrder);
                            self._refusalShown = true;
                            throw new Error('Your earlier payment for this order went through.');
                        }
                        if (typeof AdminOnlyRefusal !== 'undefined' && AdminOnlyRefusal.is(response)) {
                            // ERR-246 — terminal, same as the Stripe path above.
                            throw new Error(AdminOnlyRefusal.text(response));
                        } else if (errorCode === 'ORDER_TOTAL_TOO_LOW') {
                            throw new Error('Your order total is below the minimum. Please add more items.');
                        } else if (errorCode === 'DISPOSABLE_EMAIL') {
                            throw new Error('Please use a permanent email address for your order.');
                        } else if (errorCode === 'IP_FLAGGED') {
                            self.showError('Unable to process your order. Please contact support.');
                            throw new Error('IP_FLAGGED'); // halt PayPal flow
                        } else if (errorCode === 'TURNSTILE_MISSING') {
                            throw new Error('Please complete the security check and try again.');
                        } else if (errorCode === 'TURNSTILE_FAILED') {
                            throw new Error('Security verification failed. Please complete the check and try again.');
                        } else if (errorCode === 'EMAIL_NOT_VERIFIED') {
                            self.showEmailVerificationRequired();
                            throw new Error('EMAIL_NOT_VERIFIED');
                        }
                        // ERR-410: the same refusals as the card path. Shown
                        // here, with their buttons, because PayPal's onError
                        // only gets a bare Error.
                        const refusal = self.orderRefusal(errorCode, response);
                        if (refusal) {
                            self.showError(refusal.message, refusal.actions, 'paypal');
                            // The SDK hands onError its own Error (custom props do not
                            // survive), so flag it here: onError must not paint over this.
                            self._refusalShown = true;
                            throw refusal;
                        }
                        throw new Error(API.extractErrorMessage(response, 'Failed to create PayPal order'));
                    }

                    const data = response.data;
                    // PayPal's window would ask for a total this page never
                    // showed (item 52, ERR-427): show it here first. The next
                    // click replays this same order, whose total then matches.
                    const stopIfTotalChanged = async (order) => {
                        if (self.orderTotalCheck(order) !== 'changed') return;
                        await self._cancelStaleOrder(order.order_number, order.paypal_order_id);
                        self._refusalShown = true;
                        throw new Error('ORDER_TOTAL_CHANGED');
                    };

                    // Handle duplicate order replay
                    if (data.is_duplicate && data.paypal_order_id) {
                        await stopIfTotalChanged(data);
                        DebugLog.log('[PayPal] Duplicate order — reusing paypal_order_id:', data.paypal_order_id);
                        self._rememberPayPalOrder(data.order_number, data.paypal_order_id);
                        return data.paypal_order_id;
                    }

                    // Stale duplicate (cancelled or missing paypal_order_id) — cancel and retry
                    if (data.is_duplicate && !data.paypal_order_id) {
                        DebugLog.log('[PayPal] Stale duplicate order (status:', data.status, ') — cancelling and retrying...');
                        // Paid after all: the confirmation page is loading; abort
                        // this PayPal window rather than open a second order.
                        // Unknown: no retry, no second order, "do not pay again".
                        // Either way say it here and keep onError quiet, or it
                        // shows "use a different payment method" on top.
                        const cancelled = await self._cancelStaleOrder(data.order_number);
                        if (cancelled === 'paid' || cancelled === 'stop') {
                            const msg = cancelled === 'paid' ? 'Your earlier payment for this order went through.' : self.PAYPAL_UNCONFIRMED_MESSAGE;
                            self.showError(msg, [], 'paypal');
                            self._refusalShown = true;
                            throw new Error(msg);
                        }
                        // Retry with a fresh idempotency key
                        orderPayload.idempotency_key = await self.getIdempotencyKey('paypal-retry-' + Date.now());
                        const retryResponse = await self._createOrderSpendingToken(orderPayload);
                        DebugLog.log('[PayPal] Retry API response:', JSON.stringify(retryResponse, null, 2));

                        if (!retryResponse.ok) {
                            throw new Error(retryResponse.error || 'Failed to create PayPal order on retry');
                        }
                        const retryData = retryResponse.data;
                        if (!retryData.paypal_order_id) {
                            throw new Error('Server did not return a PayPal order on retry. Please contact support.');
                        }
                        await stopIfTotalChanged(retryData);
                        self._rememberPayPalOrder(retryData.order_number, retryData.paypal_order_id);
                        DebugLog.log('[PayPal] Retry succeeded. order_number:', retryData.order_number, 'paypal_order_id:', retryData.paypal_order_id);
                        return retryData.paypal_order_id;
                    }

                    if (data.payment_method !== 'paypal' || !data.paypal_order_id) {
                        DebugLog.error('[PayPal] Missing paypal_order_id in response. payment_method:', data.payment_method, 'paypal_order_id:', data.paypal_order_id);
                        throw new Error('Server did not return a PayPal order. Please try again.');
                    }

                    await stopIfTotalChanged(data);

                    // Store order number for capture step (and for a redirect return)
                    self._rememberPayPalOrder(data.order_number, data.paypal_order_id);
                    DebugLog.log('[PayPal] Order created. order_number:', data.order_number, 'paypal_order_id:', data.paypal_order_id);
                    return data.paypal_order_id;
                },

                onApprove: async (data) => {
                    DebugLog.log('[PayPal] onApprove — user approved. orderID:', data.orderID);
                    // User approved payment in PayPal popup — capture it
                    try {
                        const orderNumber = self._pendingPayPalOrderNumber;
                        if (!orderNumber) {
                            throw new Error('Order number not found. Please try again.');
                        }

                        DebugLog.log('[PayPal] Capturing payment for order:', orderNumber);
                        const captureResponse = await API.capturePaypal(orderNumber, data.orderID);
                        DebugLog.log('[PayPal] Capture response:', JSON.stringify(captureResponse, null, 2));

                        const outcome = self.captureOutcome(captureResponse);
                        if (outcome.paid) {
                            await self._finishPayPalPaid(orderNumber);
                        } else {
                            self.showError(outcome.message, outcome.actions, 'paypal');
                        }
                    } catch (error) {
                        DebugLog.error('PayPal capture error:', error);
                        self.showError(error.message || 'Something went wrong capturing your PayPal payment.');
                    }
                },

                // "Cancelled" and "error" are what the SDK could SEE, not what
                // PayPal did: both ask the backend first (_settlePayPalAfterClose).
                onCancel: () => {
                    DebugLog.log('[PayPal] Payment cancelled by user');
                    return self._settlePayPalAfterClose('PayPal payment was cancelled. You can try again or use a different payment method.');
                },

                onError: (err) => {
                    DebugLog.error('[PayPal] SDK onError fired:', err);
                    DebugLog.error('[PayPal] Error message:', err?.message || String(err));
                    // Skip generic error if we already showed a specific UI (e.g. email verification)
                    if (err?.message === 'EMAIL_NOT_VERIFIED') return;
                    // An order refusal (ERR-410) already shows its message + Remove coupon.
                    if (self._refusalShown) { self._refusalShown = false; return; }
                    return self._settlePayPalAfterClose('Something went wrong with PayPal. Please try again or use a different payment method.');
                }
            }).render('#paypal-button-container').then(() => {
                DebugLog.log('PayPal button initialized successfully');
            }).catch((err) => {
                DebugLog.error('PayPal button render failed:', err);
                const container = document.getElementById('paypal-button-container');
                if (container) container.innerHTML = '<p style="color: var(--color-error, #dc2626); font-size: 0.8125rem; text-align: center;">PayPal is unavailable. Please use card payment.</p>';
            });
        }
    };

    // Initialize when ready — on /payment only. /cart loads this file too when
    // its wallet button is enabled (js/cart-wallet.js, ERR-305), to reuse
    // createStripeOrder; init() there would bounce the shopper to /checkout.
    document.addEventListener('DOMContentLoaded', () => {
        if (!document.getElementById('payment-form')) return;
        // /checkout carries #payment-form too (one-page checkout, ERR-316
        // phase 3) and drives PaymentPage.attach() itself; init() there would
        // read no sessionStorage and bounce the shopper to /checkout forever.
        if (document.getElementById('checkout-form')) return;
        if (typeof Auth !== 'undefined') {
            let initialized = false;
            const checkAuth = setInterval(() => {
                if (Auth.initialized && !initialized) {
                    initialized = true;
                    clearInterval(checkAuth);
                    PaymentPage.init();
                }
            }, 100);

            setTimeout(() => {
                clearInterval(checkAuth);
                if (!initialized) {
                    initialized = true;
                    PaymentPage.init();
                }
            }, 3000);
        } else {
            PaymentPage.init();
        }
    });
