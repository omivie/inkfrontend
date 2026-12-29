    // Checkout page state
    const CheckoutPage = {
        cartItems: [],
        totals: { subtotal: 0, shipping: 0, discount: 0, total: 0 },
        appliedCoupon: null,
        isSubmitting: false,
        isEmailVerified: false,
        guestCheckoutEnabled: true,

        // Get image HTML for an item (uses ProductColors from utils.js).
        //
        // Genuine-no-color-tile invariant: only compatible items render the
        // color tile. Genuine items fall through to the neutral cartridge
        // SVG so a genuine pack with image_url=NULL never shows a colored
        // gradient (which would falsely imply third-party / compatible).
        getItemImageHTML(item) {
            // One vocabulary (BrandSource, utils.js, ERR-157). The old fallback
            // for "Cart not loaded yet" was an inline `/^compatible\b/i` on the
            // name — a second, quieter copy of the rule that the May 2026
            // rename had already broken. utils.js is loaded before this file on
            // every page that renders a checkout line, so BrandSource is the
            // fallback-free answer; unknown ⇒ false ⇒ neutral placeholder.
            const isCompatibleItem = BrandSource.isCompatible(item);
            const rawColorStyle = typeof ProductColors !== 'undefined' ? ProductColors.getProductStyle(item) : null;
            const colorStyle = isCompatibleItem ? rawColorStyle : null;
            // Stale-swatch fallback — render canonical color block instead
            // of an outdated per-SKU swatch image.
            const swatchStale = typeof ProductColors !== 'undefined' && ProductColors.isPlaceholderSwatchImage(item.image) && colorStyle;

            // escAttr() provided by utils.js
            if (item.image && !swatchStale) {
                if (colorStyle) {
                    return `<img src="${escAttr(item.image)}" alt="${escAttr(item.name)}" width="50" height="50" style="object-fit: contain;"
                                data-fallback="color-block">
                            <div style="${colorStyle} width: 50px; height: 50px; border-radius: 4px; display: none;"></div>`;
                } else {
                    // ERR-301: a genuine image that fails falls back to the GENUINE tile.
                    const fallbackTile = BrandSource.tile(item, { cls: 'genuine-tile--sm genuine-tile--50', hidden: true });
                    return `<img src="${escAttr(item.image)}" alt="${escAttr(item.name)}" width="50" height="50" style="object-fit: contain;"
                                data-fallback="placeholder">${fallbackTile}`;
                }
            } else if (colorStyle) {
                return `<div style="${colorStyle} width: 50px; height: 50px; border-radius: 4px;"></div>`;
            }
            // ERR-301: a genuine line with no photo shows the GENUINE brand tile.
            return BrandSource.tile(item, { cls: 'genuine-tile--sm genuine-tile--50' })
                || `<svg width="50" height="50" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1"><rect x="6" y="2" width="12" height="20" rx="2"/></svg>`;
        },

        // Initialize checkout page
        async init() {
            this._normaliseDeliveryType();
            // Mobile order-summary disclosure (ERR-224). Wired before the awaits
            // below: the toggle is static HTML, so it was a dead button until
            // the cart, shipping and auth calls finished (Dec 2026 sweep).
            this.setupSummaryDisclosure();

            await this.loadCart();
            await this.checkGuestCheckoutFlag();
            await this.preloadShippingRates();
            this.renderCart();
            this.setupFormHandlers();
            this.setupGuestCartEmail();
            this.setupReminderConsent();
            this.setupShippingHandlers();
            this.setupBillingAddressToggle();
            this.initAddressAutocomplete();

            // Wait for Auth to initialize, then check auth status
            await this.checkAuthAndPrefill();

            // Restore any saved checkout state (after auth prefill, so auth data takes priority)
            this.restoreCheckoutState();

            // Sent back from /payment by "Change email" (item 15 backstop).
            this.focusEmailFromHash();

            this.pinSummary();

            // Check email verification status
            await this.checkEmailVerification();

            // Reveal checkout form (was hidden to prevent interaction before init)
            const loadingEl = document.getElementById('checkout-loading');
            if (loadingEl) loadingEl.style.display = 'none';
            const form = document.getElementById('checkout-form');
            if (form) form.classList.remove('checkout-form--loading');

            // ONE PAGE, ONE BUTTON (ERR-316 phase 4, owner 2026-10-13: "almost
            // exactly like smartink"). Every section is open; the card form is
            // mounted now, and "Pay now" collects + validates the details first.
            this._mountPayment(form);

            // Track checkout started for analytics
            if (typeof CartAnalytics !== 'undefined') {
                CartAnalytics.trackCheckoutStarted();
            }

            /* GA4 begin_checkout - the same moment as the beacon above, so the
             * two datasets describe the same event and either can audit the
             * other (ERR-256). loadCart() was awaited at the top of init(), so
             * Cart.items and the server summary are populated by now.
             *
             * Ga4Ecommerce reads Cart.getSubtotal() - GOODS ONLY. Not
             * getTotal(): the shopper has not reached the delivery section yet,
             * so getTotal() carries a guessed urban shipping estimate, and a
             * guess does not belong in the funnel's headline number. */
            if (typeof Ga4Ecommerce !== 'undefined') {
                const ga4 = Ga4Ecommerce.beginCheckout();

                /* Microsoft's twin. beginCheckout is one-shot per page load
                 * and that flag lives in Ga4Ecommerce, so the mirror is gated
                 * on its result and keeps no flag of its own. */
                if (typeof UetTag !== 'undefined') {
                    UetTag.beginCheckout(ga4);
                }
            }
        },

        // Check guest checkout feature flag; redirect guests if disabled
        async checkGuestCheckoutFlag() {
            try {
                const response = await API.getSettings();
                if (response.ok && response.data?.FEATURES) {
                    this.guestCheckoutEnabled = response.data.FEATURES.guest_checkout_enabled !== false;
                }
            } catch (e) {
                // Fail open — allow guests if endpoint unavailable
            }

            if (!this.guestCheckoutEnabled && typeof Auth !== 'undefined' && !Auth.isAuthenticated()) {
                window.location.href = '/account/login?redirect=/checkout';
            }
        },

        // Check email verification status (fail closed)
        async checkEmailVerification() {
            if (typeof Auth === 'undefined' || !Auth.isAuthenticated()) {
                // Not logged in — guest checkout is fine
                this.isEmailVerified = true;
                return;
            }

            // OAuth users (e.g. Google) have inherently verified emails
            const provider = Auth.user?.app_metadata?.provider;
            if (provider && provider !== 'email') {
                this.isEmailVerified = true;
                return;
            }

            // Fast path: check Supabase session field
            if (Auth.user?.email_confirmed_at) {
                this.isEmailVerified = true;
                return;
            }

            // Fallback: check via backend API
            try {
                const response = await API.getVerificationStatus();
                if (response.ok && response.data) {
                    this.isEmailVerified = response.data.email_verified;
                } else {
                    // Fail closed — treat as unverified
                    this.isEmailVerified = false;
                }
            } catch (error) {
                // Fail closed — treat errors as unverified
                this.isEmailVerified = false;
            }

            if (!this.isEmailVerified) {
                this.showVerificationRequired();
            } else {
                const existingMsg = document.getElementById('verification-required');
                if (existingMsg) existingMsg.remove();
            }
        },

        // Show verification required message
        showVerificationRequired() {
            const formWrapper = document.querySelector('.checkout-form-wrapper');
            if (!formWrapper) return;

            const existingMsg = document.getElementById('verification-required');
            if (existingMsg) return;

            const verificationDiv = document.createElement('div');
            verificationDiv.id = 'verification-required';
            verificationDiv.className = 'verification-required';
            verificationDiv.innerHTML = `
                <h3 class="verification-required__title">Email Verification Required</h3>
                <p class="verification-required__text">Please verify your email address before completing your order. Check your inbox for a verification link.</p>
                <button type="button" class="btn btn--secondary btn--sm" id="resend-verification-btn">
                    Resend Verification Email
                </button>
            `;

            formWrapper.insertBefore(verificationDiv, formWrapper.firstChild);

            // Resend verification handler
            document.getElementById('resend-verification-btn')?.addEventListener('click', async () => {
                try {
                    await API.resendVerificationEmail();
                    showToast('Verification email sent! Please check your inbox.', 'success');
                } catch (error) {
                    showToast('Failed to resend verification email. Please try again.', 'error');
                }
            });
        },





        // Load cart from Cart object (server-first for authenticated users)
        async loadCart() {
            DebugLog.log('📦 CheckoutPage.loadCart() starting...');

            // Wait for Cart to be initialized
            if (typeof Cart !== 'undefined') {
                DebugLog.log('📦 Cart found, loading:', Cart.loading, 'items:', Cart.items?.length);

                // Wait for Cart to finish loading (with 10 second timeout)
                const maxWait = 10000;
                const startTime = Date.now();

                await new Promise(resolve => {
                    const check = () => {
                        if (!Cart.loading) {
                            DebugLog.log('📦 Cart finished loading, items:', Cart.items?.length);
                            resolve();
                        } else if (Date.now() - startTime > maxWait) {
                            DebugLog.warn('📦 Cart loading timeout, proceeding anyway');
                            resolve();
                        } else {
                            setTimeout(check, 50);
                        }
                    };
                    check();
                });

                this.cartItems = Cart.items || [];
                this.appliedCoupon = Cart.appliedCoupon;
                DebugLog.log('📦 Loaded cartItems:', this.cartItems.length);
            } else {
                DebugLog.warn('📦 Cart not available');
                this.cartItems = [];
                this.appliedCoupon = null;
            }

            if (this.cartItems.length === 0) {
                DebugLog.log('📦 Cart is empty, redirecting to cart page');
                window.location.href = '/cart';
                return;
            }

            DebugLog.log('📦 Proceeding with checkout, items:', this.cartItems.length);

            // DISPLAY ONLY - Calculate estimated totals for UI
            // SECURITY: These values are NEVER sent to payment processor.
            // Backend recalculates all totals when creating the order in payment.html
            this.totals.subtotal = this.cartItems.reduce((sum, item) => sum + (item.price * item.quantity), 0);
            this.calculateDiscount();
            this.updateShippingCost();
        },

        /**
         * The COUPON part of a server summary (ERR-316 follow-up). `summary.discount`
         * is the AGGREGATE — coupon + loyalty + volume/b2b — and this page shows
         * and subtracts loyalty and b2b on rows of their own, so storing the
         * aggregate as `totals.discount` took those off TWICE: a volume-priced
         * or points cart with a coupon showed a lower total than Stripe charges.
         * The split is the shared computeDiscountBreakdown (cart.js), the one
         * payment-page.js and the cart already use — a lookup, not new maths.
         */
        _couponPart(summary, data) {
            if (!summary) return 0;
            if (typeof computeDiscountBreakdown !== 'function') return 0;
            return computeDiscountBreakdown(summary, summary.discount, data && data.volume_discount).other || 0;
        },

        // SECURITY: Discount comes from backend only
        // Cart object stores server-validated discount amount
        calculateDiscount() {
            // Use discount from Cart object (which is server-validated).
            // Only honour it when a coupon is actually applied — otherwise a
            // stale discountAmount would show a phantom discount row.
            if (typeof Cart !== 'undefined' && Cart.appliedCoupon && Cart.discountAmount) {
                // `discountAmount` falls back to the AGGREGATE when the coupon
                // carries no amount of its own, so a server summary's own coupon
                // part wins (ERR-427: the aggregate now also holds sale savings).
                this.totals.discount = Cart.serverSummary ? this._couponPart(Cart.serverSummary) : Cart.discountAmount;
            } else {
                this.totals.discount = 0;
            }
            // Loyalty points discount (mutually exclusive with coupons) — server-validated.
            this.totals.loyaltyDiscount = (typeof Cart !== 'undefined' && Cart.loyalty && Cart.loyalty.applied_value_dollars) || 0;

            // Business-account (B2B) discount. This page estimates its other
            // totals client-side, but a B2B discount CANNOT be estimated: it is
            // computed per line against the "never sell at a loss" floor, so on
            // thin-margin items it is smaller than the ladder's CEILING % for
            // that rung. ("the tier %" until Aug 2026 — v2 retired tiers; the
            // ceiling now varies by price band and line quantity, which is all
            // the more reason not to estimate it.) The only correct source is
            // the server summary — read it, never derive it.
            const serverSummary = (typeof Cart !== 'undefined' && Cart.serverSummary) || null;
            const b2b = computeDiscountBreakdown(serverSummary);
            this.totals.b2bDiscount = b2b.b2b;
            this.totals.b2bMeta = b2b.b2bMeta;
            this.totals.saleDiscount = b2b.sale;

            // ERR-169. Two ways this page can be quietly wrong about a discount,
            // and until now it reported neither — a null serverSummary read as
            // "no B2B discount" is indistinguishable from a real absence.
            //
            // Nothing here corrects a figure: the backend re-prices the order at
            // submit, so the customer is never charged these numbers. But an
            // unannounced gap between what the cart promised and what checkout
            // shows is how a shopper loses trust at the worst possible moment.
            this.pricingDegraded = (typeof Cart !== 'undefined' && typeof Cart.isPricingDegraded === 'function')
                ? Cart.isPricingDegraded()
                : false;
            this.discountShortfall = Number(b2b.shortfall) > 0 ? Number(b2b.shortfall) : 0;
            if (this.pricingDegraded) {
                DebugLog.error('Checkout: no server pricing (' + (Cart.pricingState || 'unknown')
                    + ') — volume discounts are NOT reflected in the figures on screen.');
            }
            if (this.discountShortfall > 0) {
                DebugLog.error('Checkout: discount rows exceed the deducted aggregate by '
                    + this.discountShortfall + ' — a discount is displayed that is not in the total.');
            }
            this._renderPricingNotice();
        },

        /**
         * The durable half of the two measurements above (ERR-210).
         *
         * ERR-169 taught this page to MEASURE both faults and then reported them
         * to `DebugLog` alone — which is a no-op outside localhost, so in
         * production checkout knew and said nothing, and `pricingDegraded` /
         * `discountShortfall` had no reader anywhere in the repo. That is the
         * same "the durable channel is the on-page notice" lesson the cart
         * learned, arriving one page later and at the worst possible moment.
         *
         * Deliberately a twin of Cart._renderPricingNotice() rather than a
         * shared renderer: the cart can retry and re-price, this page cannot
         * (the backend re-prices at submit), so the calls to action differ.
         */
        _renderPricingNotice() {
            const el = document.getElementById('checkout-pricing-notice');
            if (!el) return;

            const gap = Number(this.discountShortfall);
            const hasShortfall = Number.isFinite(gap) && gap > 0;
            if (!hasShortfall && !this.pricingDegraded) {
                el.hidden = true;
                el.textContent = '';
                return;
            }

            // Security.escapeHtml and formatPrice bare, exactly as the rest of this
            // file uses them. A `typeof` guard here would be an off-switch whose
            // fallback never runs, and this is the one renderer that must not be
            // the thing that fails (ERR-167).
            if (hasShortfall) {
                el.innerHTML = '<strong>These totals don\'t add up.</strong> '
                    + 'A discount of ' + Security.escapeHtml(formatPrice(gap)) + ' is shown above but isn\'t coming off '
                    + 'the total. Please go back to your cart and refresh before paying — and if it '
                    + 'persists, contact us rather than paying this amount.';
            } else {
                el.innerHTML = '<strong>These prices are estimates.</strong> '
                    + 'We couldn\'t confirm them with our pricing service just now, so any volume '
                    + 'discount may not be shown here. Your order is priced by us when you pay, and '
                    + 'the confirmation you receive is the amount you are charged.';
            }
            el.hidden = false;
        },

        // Update shipping cost and UI info (ETA, spend-more, split shipment)
        // NOTE: Final shipping cost is validated server-side during checkout
        // These are estimates only - backend has final authority
        /** Debounce for the postcode re-quote: long enough to skip keystrokes, short enough to land before Pay. */
        POSTCODE_REQUOTE_MS: 400,

        /** The #postcode value when it is a full NZ postcode (4 digits), else ''. */
        _quotablePostcode() {
            const pc = (document.getElementById('postcode')?.value || '').trim();
            return /^\d{4}$/.test(pc) ? pc : '';
        },

        async updateShippingCost() {
            // The postcode this quote is FOR, so the input listener re-quotes
            // only on a real change.
            this._quotedPostcode = this._quotablePostcode();
            // Fetch shipping from backend API with full item weights
            await this.fetchShippingFromAPI();

            // Shipping not known yet ⇒ neither is the total (ERR-305): "Calculating…",
            // never a placeholder figure that changes a moment later.
            this.totals.total = this._displayTotal();
            this.updateTotalsDisplay();
            this.updateShippingInfo();
            // Labels for BOTH areas, memoised on (region, cart). Not awaited: the
            // total must not wait on a price that only decorates the choice.
            this._refreshDeliveryPrices();
        },

        /**
         * Does this cart contain ONLY admin-only test products?
         *
         * LABELLING ONLY (ERR-234). This must never move a number. It used to
         * zero-rate shipping in fetchShippingFromAPI while the backend re-priced
         * the same cart at POST /api/orders knowing nothing about `TEST-` — so
         * the total we displayed and the total we charged disagreed. `cart.js:12`
         * is explicit: the frontend never computes prices. Free shipping for a
         * test cart is the backend's to grant, and it is asked for in
         * admin-only-test-product-backend-brief-sep2026.md §6.
         *
         * The `name.includes('admin test')` arm is also gone. Product names are
         * operator-editable data, so a real product called "…Admin Test Page
         * Yield…" would have silently priced itself differently — a rule keyed
         * on a string nobody owns.
         *
         * `admin_only` is authoritative; the `TEST-` SKU prefix is the fallback
         * for a line that predates the flag.
         */
        _isTestProductCart() {
            return this.cartItems.length > 0 && this.cartItems.every(item =>
                item.admin_only === true ||
                (item.sku || '').toUpperCase().startsWith('TEST-')
            );
        },

        async preloadShippingRates() {
            if (Config.settings?.shipping?.zonesLoaded) return;
            try {
                const response = await API.getShippingRates();
                if (response.ok && Array.isArray(response.data) && response.data.length > 0) {
                    const zones = {};
                    response.data.forEach(rate => {
                        const z = rate.zone;
                        if (!zones[z]) zones[z] = { tiers: [] };
                        zones[z].tiers.push({
                            tier: rate.tier_name,
                            delivery_type: rate.delivery_type,
                            fee: Number(rate.fee),
                            min_weight_kg: rate.min_weight_kg ?? 0,
                            max_weight_kg: rate.max_weight_kg ?? null
                        });
                    });
                    Config.settings.shipping = { zones, zonesLoaded: true };
                }
            } catch (e) {
                DebugLog.warn('preloadShippingRates failed, using hardcoded fallback:', e.message);
            }
        },

        async fetchShippingFromAPI() {
            const region = document.getElementById('region')?.value || '';
            const postalCode = document.getElementById('postcode')?.value || '';
            const deliveryType = document.querySelector('input[name="delivery_type"]:checked')?.value || 'urban';

            // A test cart takes the SAME shipping path as any other cart (ERR-234).
            //
            // This used to `return` here with `shipping = 0`. The backend re-prices
            // at POST /api/orders and has never known what `TEST-` means, so the
            // figure shown here was not the figure charged. Until the backend
            // zero-rates it (brief §6), a test purchase costs $0.50 plus real
            // shipping — and the displayed total equals the charged total, which is
            // the property worth keeping.

            // ONE SHIPPING FIGURE (ERR-305, ad-clicks handoff §8.3). Checkout used to
            // paint "North Island Shipping (est.) $12.00" from the local table the
            // moment the page opened (no region yet ⇒ DEFAULT_ZONE ⇒ standard_urban
            // $12), then swap it for the server's $7.00 about 4s later. Now:
            //   region or postcode known → the server (/api/shipping/options)
            //   neither known yet        → the cart's OWN server estimate
            //                              (summary.shipping, the same figure the
            //                              cart printed inside "Estimated total")
            //   no server figure at all  → null ⇒ "Calculating…"
            //   server call FAILED       → the local table, marked
            //                              data-shipping-source="local-fallback"
            // The local table never paints first any more.
            this._shippingSource = 'pending';
            if (!region && !postalCode) {
                const est = this._cartShippingEstimate();
                if (est) {
                    this.totals.shipping = est.fee;
                    this._shippingResult = est;
                    this._shippingSource = 'cart-estimate';
                } else {
                    this.totals.shipping = null;
                    this._shippingResult = null;
                }
                return;
            }

            // Backend API for accurate weight-based rates. postal_code alone is
            // accepted (backend validates "at least one of region, postal_code").
            if (typeof API !== 'undefined' && this.cartItems.length > 0) {
                try {
                    const payload = {
                        cart_total: this.totals.subtotal,
                        items: this.cartItems.map(item => ({
                            product_id: item.id,
                            quantity: item.quantity
                        })),
                        ...(region ? { region } : {}),
                        ...(postalCode ? { postal_code: postalCode } : {}),
                        delivery_type: deliveryType
                    };
                    const response = await API.getShippingOptions(payload);
                    if (response.ok && response.data) {
                        const option = response.data.selected || response.data.options?.[0];
                        if (option && option.fee != null) {
                            this.totals.shipping = option.fee;
                            this._shippingResult = {
                                fee: option.fee,
                                tier: option.tier || 'standard',
                                zone: option.zone || '',
                                zoneLabel: option.zone_label || '',
                                freeShipping: option.fee === 0,
                                deliveryType: deliveryType,
                                reason: option.reason || ''
                            };
                            this._shippingSource = 'server';
                            return;
                        } else {
                            DebugLog.warn('Shipping API returned no usable option:', response.data);
                        }
                    }
                } catch (e) {
                    DebugLog.warn('Shipping API failed, using client-side fallback:', e.message);
                }
            }

            // Fallback: client-side estimate (uses light weight tier). Reached
            // only after the server was ASKED and did not answer.
            this._shippingSource = 'local-fallback';
            if (typeof Shipping !== 'undefined') {
                const result = Shipping.calculate(this.cartItems, this.totals.subtotal, region, deliveryType);
                this.totals.shipping = result.fee;
                this._shippingResult = result;
            } else {
                // Last resort: the Shipping calculator itself failed to load. The
                // old form of this line hard-coded `>= 100 ? 0 : 9.95`, which got
                // BOTH halves wrong — it bypassed the configurable threshold, and
                // $9.95 is a fee that appears in no rate table we have ever
                // charged (urban is $7.00 incl GST; see js/shipping.js FEES and
                // LegalConfig.shippingZones). Quoting a customer a number we do
                // not charge is the silent-partial shape, so take the threshold
                // from Config, take the fee from the loaded rates when they are
                // there, and SAY that the calculator is missing.
                const threshold = (typeof Config !== 'undefined' && Config.getSetting)
                    ? Config.getSetting('FREE_SHIPPING_THRESHOLD', 100)
                    : 100;
                // Cheapest URBAN tier of the default zone — tiers arrive in whatever
                // order the API returned them, so [0] could be a rural or heavy row.
                const tiers = Config?.settings?.shipping?.zones?.['north-island']?.tiers || [];
                const urbanFees = tiers
                    .filter(t => t.delivery_type === 'urban' && Number(t.fee) > 0)
                    .map(t => Number(t.fee));
                const flatFee = urbanFees.length ? Math.min(...urbanFees) : 7.00;
                DebugLog.warn('Shipping module unavailable — using a flat fallback rate', { threshold, flatFee });
                this.totals.shipping = this.totals.subtotal >= threshold ? 0 : flatFee;
                this._shippingResult = null;
            }
        },

        /**
         * The cart's own server shipping estimate, before any address is typed
         * (ERR-305). `summary.shipping` + `is_shipping_estimate` from GET
         * /api/cart — the figure /cart showed inside "Estimated total". Free
         * shipping is the server's `qualifies_for_free_shipping`, never a 0
         * read as free. Returns null when the server gave no usable figure.
         */
        _cartShippingEstimate() {
            const s = (typeof Cart !== 'undefined' && Cart.serverSummary) || null;
            if (!s) return null;
            if (s.qualifies_for_free_shipping === true) {
                return { fee: 0, tier: 'free', zone: '', zoneLabel: '', freeShipping: true, reason: 'cart-estimate' };
            }
            if (typeof s.shipping === 'number' && Number.isFinite(s.shipping) && s.shipping > 0) {
                return { fee: s.shipping, tier: 'estimate', zone: '', zoneLabel: '', freeShipping: false, reason: 'cart-estimate' };
            }
            return null;
        },

        /**
         * A coupon / points change re-reads GET /api/cart. Its `summary.shipping`
         * is the GENERIC urban estimate, so it must not replace a fee the server
         * already priced for the shopper's address (ERR-305): a rural $14 used
         * to fall back to $7 the moment a coupon was applied, a second figure
         * that changed. The cart estimate only fills the gap before an address.
         */
        _adoptCartShipping(summary) {
            if (!summary) return;
            if (summary.subtotal != null) this.totals.subtotal = summary.subtotal;
            if (this._shippingSource === 'server' || this._shippingSource === 'local-fallback') return;
            const est = this._cartShippingEstimate();
            if (est) {
                this.totals.shipping = est.fee;
                this._shippingResult = est;
                this._shippingSource = 'cart-estimate';
            }
        },

        /**
         * ERR-362 — points pay the WHOLE order (backend 2026-10-17). On when the
         * SERVER cart total is exactly $0 with points applied, for a signed-in
         * customer — never from a total added up here. The server decides again
         * at POST /api/orders; a POINTS_TOTAL_NOT_ZERO refusal (the real address
         * costs more than the cart's estimate) sets PaymentPage.pointsRefused,
         * which keeps the card form until the points change.
         */
        _syncPointsOrder(summary, loyalty) {
            const authed = typeof Auth !== 'undefined' && Auth.isAuthenticated && Auth.isAuthenticated();
            const applied = Number((loyalty && loyalty.points_applied) || (summary && summary.loyalty_points_applied) || 0);
            const refused = typeof PaymentPage !== 'undefined' && PaymentPage.pointsRefused === true;
            const on = !!(authed && summary && summary.total === 0 && applied > 0 && !refused);
            this.pointsOrder = on;
            const note = document.getElementById('checkout-total-note');
            if (note) {
                const estimated = on && loyalty && loyalty.shipping_estimated === true;
                note.hidden = !estimated;
                note.textContent = estimated ? 'Shipping estimated' : '';
            }
            if (typeof PaymentPage !== 'undefined' && typeof PaymentPage.setPointsMode === 'function') PaymentPage.setPointsMode(on);
            return on;
        },

        /**
         * Volume and sale savings from a re-read cart summary (ERR-427). A coupon
         * or points can move units between the sale price and the normal price
         * (the backend keeps whichever basket is cheaper), so these two are read
         * again with every summary, not only on page load.
         */
        _adoptLineSavings(summary) {
            if (!summary) return;
            const parts = computeDiscountBreakdown(summary);
            this.totals.b2bDiscount = parts.b2b;
            if (parts.b2bMeta) this.totals.b2bMeta = parts.b2bMeta;
            this.totals.saleDiscount = parts.sale;
        },

        /** Everything that changes what an order costs, as one string. */
        _orderKey() {
            const lines = (typeof Cart !== 'undefined' && Cart.items) || this.cartItems || [];
            const t = this.totals;
            const area = document.querySelector('input[name="delivery_type"]:checked');
            return JSON.stringify([lines.map(i => [i.id, i.quantity]), this._quotablePostcode(), area && area.value, t.discount, t.loyaltyDiscount || 0]);
        },

        /**
         * subtotal − every discount + shipping; null while shipping is unknown. DISPLAY ONLY.
         * A pending order with other figures (showOrderTotal) wins while nothing
         * about the purchase changed: it is what the next press pays (ERR-427).
         */
        _displayTotal() {
            const held = this._orderShown;
            if (held && held.key === this._orderKey()) {
                if (held.shipping != null) this.totals.shipping = held.shipping;
                return held.total;
            }
            this._orderShown = null;
            const t = this.totals;
            return Number.isFinite(t.shipping)
                ? t.subtotal - t.discount - (t.loyaltyDiscount || 0) - (t.b2bDiscount || 0) - (t.saleDiscount || 0) + t.shipping
                : null;
        },

        /** Recompute the display total from the parts and repaint through ONE renderer. */
        _repaintShippingAndTotal() {
            this.totals.total = this._displayTotal();
            this.updateTotalsDisplay();
        },

        /**
         * Update shipping info display (ETA, spend-more, tier label, split shipment)
         */
        updateShippingInfo() {
            if (typeof Shipping === 'undefined') return;

            const region = document.getElementById('region')?.value || '';
            // No silent local recompute here (ERR-305): with no result yet the
            // label is the plain "Shipping (est.)" beside "Calculating…".
            const result = this._shippingResult || { fee: null, tier: 'pending', zone: '', zoneLabel: '', freeShipping: false };

            // Update shipping label with zone and tier
            const labelEl = document.getElementById('checkout-shipping-label');
            if (labelEl) {
                const zoneLabel = result.zoneLabel || '';
                if (result.tier === 'free') {
                    labelEl.textContent = 'Shipping';
                } else if (result.tier === 'heavy' && zoneLabel) {
                    labelEl.textContent = `Heavy \u2013 ${zoneLabel} (est.)`;
                } else if (zoneLabel) {
                    labelEl.textContent = `${zoneLabel} Shipping (est.)`;
                } else {
                    labelEl.textContent = 'Shipping (est.)';
                }
            }

            // Spend-more message
            const spendMoreEl = document.getElementById('checkout-spend-more');
            const spendMoreText = document.getElementById('checkout-spend-more-text');
            if (spendMoreEl && spendMoreText) {
                const spendMore = Shipping.getSpendMore(this.totals.subtotal);
                if (!spendMore.qualifies) {
                    const priceStr = typeof formatPrice === 'function' ? formatPrice(spendMore.needed) : `$${spendMore.needed.toFixed(2)}`;
                    spendMoreText.textContent = `Add ${priceStr} more for FREE shipping`;
                    spendMoreEl.hidden = false;
                } else {
                    spendMoreEl.hidden = true;
                }
            }

            // ETA based on selected region (reuses `region` from line above)
            const etaEl = document.getElementById('checkout-eta');
            const etaText = document.getElementById('checkout-eta-text');
            if (etaEl && etaText) {
                const eta = Shipping.getETA(region);
                if (eta) {
                    etaText.textContent = `Estimated delivery: ${eta}`;
                    etaEl.hidden = false;
                } else {
                    etaEl.hidden = true;
                }
            }

            // Split shipment flag
            const splitEl = document.getElementById('checkout-split-shipment');
            if (splitEl) {
                splitEl.hidden = !Shipping.maySplitShipment(this.cartItems);
            }

            // Track analytics event (once per region change)
            if (typeof Analytics !== 'undefined' && region && result.fee != null) {
                Analytics.track('shipping_calculated', {
                    tier: result.tier,
                    fee: result.fee,
                    zone: result.zone,
                    region: region,
                    freeShipping: result.freeShipping,
                    splitShipment: Shipping.maySplitShipment(this.cartItems)
                });
            }
        },

        // Update totals display
        /**
         * Guest cart-copy consent (conversion handoff 2026-09-23 §6a.1; live
         * since ERR-302). The behaviour has ONE owner, GuestCartEmail in
         * cart.js, shared with /cart; this page supplies its order-email field.
         */
        setupGuestCartEmail() {
            if (typeof GuestCartEmail === 'undefined') return;
            GuestCartEmail.bind({
                root: document.getElementById('guest-cart-email-optin'),
                box: document.getElementById('guest-cart-email-consent'),
                email: document.getElementById('email'),
                status: document.getElementById('guest-cart-email-status')
            });
        },

        /**
         * "Email me when my cartridges are likely running low" (FE master
         * checklist item 19). Consent must be the shopper's own act on THIS
         * visit, so the box is forced unticked at load and again on a bfcache
         * restore (`pageshow` persisted), where the browser keeps the old tick.
         * restoreCheckoutState() never carries it back either. The tick rides to
         * /payment as checkoutData.reminderConsent; PaymentPage.reminderConsentField
         * turns only a literal true into `reminder_consent: true`.
         */
        setupReminderConsent() {
            const untick = () => {
                const box = document.getElementById('reminder-consent');
                if (box) box.checked = false;
            };
            untick();
            window.addEventListener('pageshow', (e) => { if (e.persisted) untick(); });
        },

        /**
         * "Earn N points ($X) on this order" under the total — from the cart's
         * own `loyalty` (earn_on_this_order / earn_value_dollars), never a local
         * computation (conversion handoff 2026-09-23 §4.2). Guests get a link to
         * collect them that opens the sign-up in a NEW TAB so a half-filled
         * checkout is never navigated away from. No earn figure ⇒ no line.
         */
        renderPointsLine() {
            const el = document.getElementById('checkout-points-line');
            if (!el) return;
            const lo = (typeof Cart !== 'undefined' && Cart.loyalty) || null;
            const pts = lo && typeof lo.earn_on_this_order === 'number' ? lo.earn_on_this_order : 0;
            if (!(pts >= 1)) { el.hidden = true; el.textContent = ''; return; }
            const val = lo && typeof lo.earn_value_dollars === 'number' && lo.earn_value_dollars > 0
                ? ` (${formatPrice(lo.earn_value_dollars)})` : '';
            el.textContent = `Earn ${pts.toLocaleString('en-NZ')} points${val} on this order.`;
            if (lo.guest === true) {
                const a = document.createElement('a');
                a.href = '/account/login?tab=register';
                a.target = '_blank';
                a.rel = 'noopener';
                a.textContent = 'Create an account with this email to collect them';
                el.appendChild(document.createTextNode(' '));
                el.appendChild(a);
            }
            el.hidden = false;
        },

        updateTotalsDisplay() {
            // One-page checkout: a coupon / points / shipping change re-reads the
            // server total the payment section charges (debounced in PaymentPage).
            if (typeof PaymentPage !== 'undefined' && PaymentPage._attached) {
                // The address-priced fee, so the amount Stripe holds (Afterpay /
                // Klarna show it before Pay) matches this panel. Read, not added.
                PaymentPage.pendingShipping = Number.isFinite(this.totals.shipping) ? this.totals.shipping : null;
                PaymentPage.refreshTotalsSoon();
            }
            const subtotalEl = document.getElementById('checkout-subtotal');
            const shippingEl = document.getElementById('checkout-shipping');
            const discountRow = document.getElementById('checkout-discount-row');
            const discountEl = document.getElementById('checkout-discount');
            const totalEl = document.getElementById('checkout-total');

            if (subtotalEl) subtotalEl.textContent = `$${this.totals.subtotal.toFixed(2)}`;
            const shippingKnown = Number.isFinite(this.totals.shipping);
            if (shippingEl) {
                shippingEl.textContent = !shippingKnown ? 'Calculating\u2026'
                    : this.totals.shipping === 0 ? 'FREE' : `$${this.totals.shipping.toFixed(2)}`;
                shippingEl.classList.toggle('text-success', this.totals.shipping === 0);
                shippingEl.dataset.shippingSource = shippingKnown ? (this._shippingSource || 'server') : 'pending';
            }

            // Show discount if applied
            if (discountRow && discountEl) {
                if (this.totals.discount > 0) {
                    discountRow.hidden = false;
                    discountEl.textContent = `-$${this.totals.discount.toFixed(2)}`;
                } else {
                    discountRow.hidden = true;
                }
            }

            // Limited sale saving (ERR-427), its own row: it is not a coupon.
            const saleRow = document.getElementById('checkout-sale-row');
            const saleEl = document.getElementById('checkout-sale-discount');
            if (saleRow && saleEl) {
                const sd = this.totals.saleDiscount || 0;
                saleRow.hidden = !(sd > 0);
                if (sd > 0) saleEl.textContent = `-$${sd.toFixed(2)}`;
            }

            this.renderPointsLine();

            // Show loyalty points discount if applied
            const loyaltyRow = document.getElementById('checkout-loyalty-row');
            const loyaltyEl = document.getElementById('checkout-loyalty-discount');
            if (loyaltyRow && loyaltyEl) {
                const ld = this.totals.loyaltyDiscount || 0;
                if (ld > 0) {
                    loyaltyRow.hidden = false;
                    loyaltyEl.textContent = `-$${ld.toFixed(2)}`;
                } else {
                    loyaltyRow.hidden = true;
                }
            }

            // Show business-account discount if applied (server-sourced, floored)
            const b2bRow = document.getElementById('checkout-b2b-row');
            const b2bEl = document.getElementById('checkout-b2b-discount');
            if (b2bRow && b2bEl) {
                const bd = this.totals.b2bDiscount || 0;
                if (bd > 0) {
                    b2bRow.hidden = false;
                    b2bEl.textContent = `-$${bd.toFixed(2)}`;
                    const label = document.getElementById('checkout-b2b-label');
                    if (label) label.textContent = businessDiscountLabel(this.totals.b2bMeta);
                } else {
                    b2bRow.hidden = true;
                }
            }

            if (totalEl) {
                // "NZD" is static markup beside it, Shopify-style (ERR-316 phase 4).
                totalEl.textContent = Number.isFinite(this.totals.total)
                    ? `$${this.totals.total.toFixed(2)}` : 'Calculating\u2026';
            }
        },

        // Render cart items
        renderCart() {
            const itemsContainer = document.getElementById('checkout-items');
            if (!itemsContainer) return;

            itemsContainer.innerHTML = this.cartItems.map(item => `
                <li class="checkout-summary__item">
                    <div class="checkout-summary__item-image">
                        ${this.getItemImageHTML(item)}
                        <span class="checkout-summary__item-qty">${item.quantity}</span>
                    </div>
                    <div class="checkout-summary__item-details">
                        ${BrandSource.badgeHTML(item)}
                        <h3 class="checkout-summary__item-title">${Security.escapeHtml(((typeof ProductName !== 'undefined') ? ProductName.clean(item) : item.name) || '')}</h3>
                        <p class="checkout-summary__item-variant">${Security.escapeHtml(item.brand || item.sku || '')}</p>
                        ${typeof Cart !== 'undefined' && typeof Cart.saleNote === 'function' && Cart.saleNote(item) ? `<p class="checkout-summary__item-variant">${Cart.saleNote(item)}</p>` : ''}
                    </div>
                    <span class="checkout-summary__item-price">$${(item.price * item.quantity).toFixed(2)}</span>
                </li>
            `).join('');

            // Bind image fallback handlers
            if (typeof Products !== 'undefined' && Products.bindImageFallbacks) {
                Products.bindImageFallbacks(itemsContainer);
            }

            this.updateTotalsDisplay();
            this.renderReassurance();
        },

        /**
         * The facts the cart shows, under the total (checklist item 30,
         * ERR-371): dispatch/delivery, returns, guarantee, GST invoice. 19
         * desktop shoppers started checkout in 14 days and 11 finished; none of
         * these facts was on the first checkout screen (the cart has them at
         * y 1354–1650).
         *
         * Sources, in order: the cart response the page already holds
         * (Cart.serverCartMeta: delivery_estimate.promise, trust_signals.*),
         * then GET /api/site/trust (same shapes) for any piece the cart lacks.
         * Never typed here (copy rule: trust facts come from the API).
         *
         * The guarantee line is shown ONLY when the cart holds a compatible
         * product: the 30-day satisfaction guarantee covers compatibles, and a
         * genuine-only order must not read as if it were covered (copy rule).
         * Each piece hides when its source is absent; all absent ⇒ the block
         * hides (`data-reassure` says which), never an empty box.
         */
        async renderReassurance() {
            const targets = ['checkout-reassure', 'checkout-reassure-pay']
                .map((id) => document.getElementById(id)).filter(Boolean);
            if (!targets.length) return;
            const meta = (typeof Cart !== 'undefined' && Cart.serverCartMeta) || {};
            const label = (o) => (o && typeof o.label === 'string' && o.label.trim()) ? o.label.trim() : '';
            let ts = meta.trust_signals || {};
            const need = !label(ts.returns) || !label(ts.guarantee) || !label(ts.tax_invoice);
            if (need && typeof TrustStats !== 'undefined') {
                const site = await TrustStats.raw().catch(() => ({}));
                ts = Object.assign({}, site || {}, ts);
            }
            const de = meta.delivery_estimate || {};
            const promise = (typeof de.promise === 'string' && de.promise.trim()) ? de.promise.trim() : '';
            const hasCompatible = (this.cartItems || []).some((it) => typeof BrandSource !== 'undefined' && BrandSource.isCompatible(it));
            const lines = [promise, label(ts.returns), hasCompatible ? label(ts.guarantee) : '', label(ts.tax_invoice)].filter(Boolean);
            const html = lines.map((l) => `<li>${Security.escapeHtml(l)}</li>`).join('');
            for (const el of targets) {
                el.innerHTML = html;
                el.hidden = !html;
                el.dataset.reassure = lines.length === 4 || (!hasCompatible && lines.length === 3) ? 'ok' : (lines.length ? 'partial' : 'absent');
            }
        },

        // Setup shipping option handlers
        setupShippingHandlers() {
            const shippingInputs = document.querySelectorAll('input[name="shipping"]');
            shippingInputs.forEach(input => {
                input.addEventListener('change', () => {
                    // Update visual state
                    document.querySelectorAll('.shipping-option').forEach(opt => {
                        opt.classList.remove('shipping-option--selected');
                    });
                    input.closest('.shipping-option')?.classList.add('shipping-option--selected');

                    // Recalculate shipping
                    this.updateShippingCost();
                });
            });

            // Typing or editing the postcode re-quotes too (item 52, ERR-376):
            // POST /api/orders charges by postcode, so a fee quoted for 1010
            // must not reach Pay after the shopper typed 9016. Once 4 digits are
            // in, debounced, and only when the postcode actually changed.
            const postcodeInput = document.getElementById('postcode');
            if (postcodeInput) {
                const requote = () => {
                    const pc = this._quotablePostcode();
                    if (!pc || pc === this._quotedPostcode) return;
                    this.updateShippingCost();
                };
                postcodeInput.addEventListener('input', typeof debounce === 'function' ? debounce(requote, this.POSTCODE_REQUOTE_MS) : requote);
            }

            // Region change recalculates shipping fee and updates ETA
            const regionSelect = document.getElementById('region');
            if (regionSelect) {
                regionSelect.addEventListener('change', () => {
                    this.updateShippingCost();
                });
            }

            // Delivery type (urban/rural) change recalculates shipping
            document.querySelectorAll('input[name="delivery_type"]').forEach(input => {
                input.addEventListener('change', () => {
                    // A `change` event on a radio only ever comes from a person:
                    // assigning `.checked` in script does not fire one. So this is
                    // the honest place to record that the shopper has decided, and
                    // from here nothing auto-selects over the top of them.
                    this._deliveryTypeUserChosen = true;
                    this._deliveryTypeAuto = false;
                    this._announceDeliveryNotice('');
                    document.getElementById('delivery-type-section')?.classList.remove('needs-attention');
                    this.updateShippingCost();
                });
            });

            // The address is evidence about the delivery area. Re-read it whenever
            // it changes, including the parts an autocomplete fills in.
            ['address1', 'address2', 'city'].forEach(id => {
                const el = document.getElementById(id);
                if (el) el.addEventListener('change', () => this._applyRuralHint());
            });
        },

        /* ── Delivery area (ERR-235) ───────────────────────────────────────────
         *
         * Urban is pre-selected in the markup and normalised here on every load.
         * That is not a new opinion about shipping: fetchShippingFromAPI has
         * always read `...:checked')?.value || 'urban'` and quoted the urban rate
         * before anyone touched the control, and so do the sessionStorage
         * handoff, payment-page.js twice, account.js, js/shipping.js and the
         * backend's own Joi `.default('urban')`. The page was already DISPLAYING
         * an urban quote and then refusing to accept the state it was displaying.
         *
         * The line this replaced was `forEach(r => r.checked = false)`, whose
         * stated purpose was to defeat browser autofill. That purpose is KEPT —
         * autofill must never silently land on Rural, which costs the shopper
         * double. What is dropped is the EMPTY state, not the defence.
         */
        _normaliseDeliveryType() {
            const radios = document.querySelectorAll('input[name="delivery_type"]');
            if (!radios.length) return;
            radios.forEach(r => { r.checked = (r.value === DeliveryArea.URBAN); });
            this._deliveryTypeUserChosen = false;
            this._deliveryTypeAuto = false;
        },

        /* GA4 add_shipping_info (ERR-256) - the delivery area, once committed.
         *
         * FOUND BY THE CONTROL, NOT BY AN INDEX. The delivery_type radios live
         * inside the Shipping Address fieldset rather than a section of their
         * own, so `index === 1` would be correct today and would move silently
         * the next time a section is added or reordered. Asking which section
         * CONTAINS the control cannot drift.
         *
         * Called from collectCheckoutData with `null` (ERR-316 phase 4: every
         * section is open and "Pay now" is the one way on, so that is the
         * moment the delivery area is committed). The per-section form above
         * stays for any caller that passes its section. Ga4Ecommerce dedupes
         * on the tier, and a genuine urban -> rural change still re-fires.
         *
         * `|| null`, never `|| 'urban'`. An invented urban is the ERR-235 shape
         * - the page quoting a rate nobody chose - and it is the same reason
         * collectCheckoutData records null. Ga4Ecommerce omits the tier
         * rather than guessing it. */
        _emitShippingInfo(data) {
            if (typeof Ga4Ecommerce === 'undefined') return;
            if (data && !(data.section && data.section.querySelector('input[name="delivery_type"]'))) return;
            const tier = document.querySelector('input[name="delivery_type"]:checked')?.value || null;
            Ga4Ecommerce.addShippingInfo(tier);
        },

        /** Select an area. Returns false when it was already selected. */
        _setDeliveryType(value, { auto = false } = {}) {
            const target = document.querySelector(`input[name="delivery_type"][value="${value}"]`);
            if (!target || target.checked) return false;
            target.checked = true;
            this._deliveryTypeAuto = auto;
            document.getElementById('delivery-type-section')?.classList.remove('needs-attention');
            return true;
        },

        _announceDeliveryNotice(text) {
            const el = document.getElementById('delivery-type-notice');
            if (!el) return;
            el.textContent = text || '';
            el.hidden = !text;
        },

        /**
         * Let the address pick the delivery area — upgrading only, never over a
         * person, and always out loud.
         *
         * "RD 2" in a New Zealand address means Rural Delivery and roughly
         * doubles the freight. One rule decides it: DeliveryArea in utils.js,
         * the same literal admin/utils/invoice-quote.js reads, pinned equal by
         * test.
         *
         * SYMMETRIC ON PURPOSE. If we set Rural from an address and the shopper
         * then edits the RD token away, we put it back. An automatic choice that
         * cannot be automatically withdrawn is a typo that overcharges forever.
         * We only ever withdraw a choice WE made — `_deliveryTypeAuto`.
         *
         * And it is ANNOUNCED. Moving a price-affecting field silently is
         * indistinguishable from a bug, which is the whole ERR-063/149/150
         * family; the change belongs in the UI, not only in the payload.
         */
        _applyRuralHint() {
            if (this._deliveryTypeUserChosen) return;

            const text = ['address1', 'address2', 'city']
                .map(id => document.getElementById(id)?.value || '')
                .join(' ')
                .trim();
            const match = text ? DeliveryArea.RURAL_RE.exec(text) : null;

            if (match) {
                if (this._setDeliveryType(DeliveryArea.RURAL, { auto: true })) {
                    this._announceDeliveryNotice(
                        'We read "' + match[0] + '" in your address and selected Rural delivery, '
                        + 'which costs more than Urban. Change it above if that is not right.');
                    this.updateShippingCost();
                }
                return;
            }

            if (this._deliveryTypeAuto && this._setDeliveryType(DeliveryArea.URBAN)) {
                this._announceDeliveryNotice('');
                this.updateShippingCost();
            }
        },

        /**
         * Put a price on each delivery area — the BACKEND's price.
         *
         * ONE EXTRA REQUEST, NOT TWO. The selected area's fee is the number
         * already on screen (`this.totals.shipping`, just set by the awaited
         * fetchShippingFromAPI above), so only the OTHER area is asked for.
         *
         * The first draft asked for both, which made three POSTs to
         * /api/shipping/options per recalculation where there had been one — on
         * a rate-limited endpoint, on the checkout page, for a decoration. That
         * is ERR-096's shape (retries amplified one keystroke into six requests
         * and drained the shared per-IP limiter that also covers POST
         * /api/user/address), and it showed up immediately: probing production
         * tripped the limiter and BOTH labels came back empty while the primary
         * quote fell through to the client-side estimate. A decorative call must
         * never be able to starve the load-bearing one.
         *
         * Reusing the displayed figure also makes a disagreement impossible: the
         * selected area's label and the shipping line in the totals are now the
         * same number by construction, not by two calls happening to agree.
         *
         * Memoised on (region, cart) so flipping between the areas costs
         * nothing — the two prices are a property of the cart, not of which one
         * is selected.
         *
         * A figure we could not get stays EMPTY, and `:empty { display: none }`
         * removes the line. Empty reads as "not known yet"; "$0.00" would read as
         * "free". Absence is not zero.
         */
        async _refreshDeliveryPrices() {
            const labels = document.querySelectorAll('.delivery-type-option__price');
            if (!labels.length) return;

            const clear = () => labels.forEach(el => { el.textContent = ''; });
            const region = document.getElementById('region')?.value || '';
            // The postcode prices the order (the backend's zone lookup prefers
            // it), so it prices these labels too and keys their memo (ERR-376).
            const postalCode = this._quotablePostcode();
            if ((!region && !postalCode) || !this.cartItems.length || typeof API === 'undefined') {
                this._deliveryPriceKey = null;
                clear();
                return;
            }

            const key = region + '|' + postalCode + '|' + this.cartItems.map(i => `${i.id}x${i.quantity}`).join(',');
            if (this._deliveryPriceKey === key) return;
            this._deliveryPriceKey = key;

            const items = this.cartItems.map(item => ({ product_id: item.id, quantity: item.quantity }));
            const ask = async (deliveryType) => {
                try {
                    const resp = await API.getShippingOptions({
                        cart_total: this.totals.subtotal,
                        items,
                        ...(region ? { region } : {}),
                        ...(postalCode ? { postal_code: postalCode } : {}),
                        delivery_type: deliveryType
                    });
                    if (!resp.ok || !resp.data) return null;
                    const option = resp.data.selected || resp.data.options?.[0];
                    return (option && option.fee != null && Number.isFinite(Number(option.fee)))
                        ? Number(option.fee)
                        : null;
                } catch (e) {
                    DebugLog.warn(`Delivery-area price lookup failed for ${deliveryType}:`, e.message);
                    return null;
                }
            };

            const selected = document.querySelector('input[name="delivery_type"]:checked')?.value
                || DeliveryArea.URBAN;
            const other = selected === DeliveryArea.RURAL ? DeliveryArea.URBAN : DeliveryArea.RURAL;

            const priced = {};
            // The area the shopper is on is already priced, on screen, above.
            priced[selected] = Number.isFinite(this.totals.shipping) ? this.totals.shipping : null;
            priced[other] = await ask(other);

            if (priced[other] == null) {
                // The counterpart was not answered — do not hold the key, so the
                // next recalculation tries again instead of caching a silence.
                // Its label stays EMPTY; the other one is still true.
                this._deliveryPriceKey = null;
            }
            labels.forEach(el => {
                const fee = priced[el.dataset.deliveryPrice];
                el.textContent = fee == null ? '' : (fee === 0 ? 'FREE' : formatPrice(fee));
            });
        },

        // Setup billing address toggle (different billing checkbox)
        setupBillingAddressToggle() {
            const differentBillingCheckbox = document.getElementById('different-billing');
            const billingFields = document.getElementById('billing-address-fields');

            if (!differentBillingCheckbox || !billingFields) return;

            const toggleBillingFields = () => {
                const showBilling = differentBillingCheckbox.checked;
                billingFields.style.display = showBilling ? 'block' : 'none';

                // Toggle required on billing fields
                const requiredFields = billingFields.querySelectorAll('input:not([name="billingAddress2"]), select');
                requiredFields.forEach(field => {
                    field.required = showBilling;
                });
            };

            differentBillingCheckbox.addEventListener('change', toggleBillingFields);
            // Initial state
            toggleBillingFields();
        },

        // Validate billing address fields when not same as shipping
        validateBillingAddress() {
            const fields = [
                { id: 'billing-first-name', name: 'First Name' },
                { id: 'billing-last-name', name: 'Last Name' },
                { id: 'billing-address1', name: 'Address' },
                { id: 'billing-city', name: 'City' },
                { id: 'billing-region', name: 'Region' },
                { id: 'billing-postcode', name: 'Postcode' }
            ];

            for (const field of fields) {
                const el = document.getElementById(field.id);
                if (!el || !el.value.trim()) {
                    return {
                        valid: false,
                        message: `Please enter your billing ${field.name.toLowerCase()}.`,
                        focusField: field.id
                    };
                }
            }

            // Validate postcode format
            const postcode = document.getElementById('billing-postcode')?.value;
            if (postcode && !/^[0-9]{4}$/.test(postcode)) {
                return {
                    valid: false,
                    message: 'Please enter a valid 4-digit postcode.',
                    focusField: 'billing-postcode'
                };
            }

            return { valid: true };
        },

        /**
         * /checkout#email — the payment page's "Change email" link after
         * POST /api/orders refused `guest_email` (item 15 backstop). Open the
         * contact step and put the cursor in the field the shopper must fix.
         */
        focusEmailFromHash() {
            if (window.location.hash !== '#email') return;
            const field = document.getElementById('email');
            if (!field) return;
            field.scrollIntoView({ block: 'center' });
            field.focus({ preventScroll: true });
            if (typeof field.select === 'function') field.select();
        },

        // Restore checkout state from session storage
        restoreCheckoutState() {
            try {
                // Check both storage keys - checkoutData (from payment page flow) and checkout_state (older format)
                let saved = sessionStorage.getItem('checkoutData');
                let storageKey = 'checkoutData';

                if (!saved) {
                    saved = sessionStorage.getItem('checkout_state');
                    storageKey = 'checkout_state';
                }

                if (!saved) return;

                const state = JSON.parse(saved);
                // Only restore if saved within last 30 minutes
                if (Date.now() - state.savedAt > 30 * 60 * 1000) {
                    sessionStorage.removeItem(storageKey);
                    return;
                }

                // Restore form fields
                const fields = [
                    'email', 'phone', 'firstName', 'lastName', 'company',
                    'address1', 'address2', 'city', 'region', 'postcode',
                    'billingFirstName', 'billingLastName', 'billingAddress1',
                    'billingAddress2', 'billingCity', 'billingRegion', 'billingPostcode',
                    'orderNotes'
                ];

                fields.forEach(field => {
                    const el = document.querySelector(`[name="${field}"]`);
                    if (el && state[field]) {
                        el.value = state[field];
                    }
                });

                // The delivery area rides in `checkoutData` as `deliveryType`
                // (see the save at the end of collectCheckoutData) and was
                // never read back, so a shopper who reached /payment and tapped
                // back silently lost a price-affecting choice and got Urban
                // again. It is a deliberate choice once restored, so nothing
                // auto-selects over it.
                if (state.deliveryType) {
                    this._setDeliveryType(state.deliveryType);
                    this._deliveryTypeUserChosen = true;
                }

                // Restore billing toggle (invert sameAsShipping → differentBilling)
                const differentBillingCb = document.getElementById('different-billing');
                if (differentBillingCb && state.sameAsShipping !== undefined) {
                    differentBillingCb.checked = !state.sameAsShipping;
                    // Trigger toggle
                    const billingFields = document.getElementById('billing-address-fields');
                    if (billingFields) {
                        billingFields.style.display = state.sameAsShipping ? 'none' : 'block';
                    }
                }

                // Restore save address checkbox
                const saveAddressCheckbox = document.getElementById('save-address');
                if (saveAddressCheckbox && state.saveAddress) {
                    saveAddressCheckbox.checked = true;
                }

                DebugLog.log('Restored checkout state from session');
            } catch (e) {
                DebugLog.warn('Failed to restore checkout state:', e);
            }
        },

        // Setup form submission handler
        setupFormHandlers() {
            const form = document.getElementById('checkout-form');
            if (!form) return;

            // No Continue button (ERR-316 phase 4): "Pay now" in the payment
            // section runs collectCheckoutData() — see _mountPayment().

            // Clear validation errors on input/change
            form.addEventListener('input', (e) => {
                const field = e.target;
                if (field.classList.contains('is-error')) {
                    field.classList.remove('is-error');
                    const errorMsg = field.closest('.form-group')?.querySelector('.form-error');
                    if (errorMsg) errorMsg.remove();
                }
            });
            form.addEventListener('change', (e) => {
                const field = e.target;
                if (field.type === 'radio') {
                    const container = field.closest('.delivery-type-options');
                    if (container) {
                        container.classList.remove('is-error');
                        const errorMsg = container.parentElement.querySelector('.form-error');
                        if (errorMsg) errorMsg.remove();
                        const prompt = container.parentElement.querySelector('.delivery-type-prompt');
                        if (prompt) prompt.remove();
                    }
                }
                if (field.classList.contains('is-error')) {
                    field.classList.remove('is-error');
                    const errorMsg = field.closest('.form-group')?.querySelector('.form-error');
                    if (errorMsg) errorMsg.remove();
                }
            });

            // Returning-guest greeting: when an unauthenticated user enters their
            // email, ask whether it has ordered before. Only a VALID address is
            // sent (the backend 400s anything else — two VALIDATION_FAILED per
            // guest checkout were logged in prod, ERR-225 note) and each address
            // is asked once, however often the field blurs.
            const emailField = document.getElementById('email');
            if (emailField) {
                emailField.addEventListener('blur', () => {
                    if (!emailField.validity.valid) return;
                    this.tryGuestPrefill(emailField.value.trim());
                });
                this.setupEmailCheck(emailField);
            }

            // Coupon code handler
            this.setupCouponHandler();
            // Loyalty points handler (mutually exclusive with coupons)
            this.setupLoyaltyHandler();
        },

        /**
         * Returning-guest greeting (ERR-300). `POST /api/checkout/guest-prefill`
         * used to answer an UNAUTHENTICATED request with the guest's name, phone
         * and street address given only an email — anyone who knew a customer's
         * email could read their home address. Since backend 390ae16
         * (2026-09-30) it returns only `{ has_previous_order, customer_status?,
         * welcome_message? }`, so this reads nothing else and never fills a
         * form field. Address autofill may return only behind proof of email
         * ownership (magic link / one-time code) — a backend build, not a
         * frontend re-read of fields that are gone. Non-blocking; fails silently.
         */
        async tryGuestPrefill(email) {
            if (!email || !email.includes('@')) return null;
            // Only for guests — authenticated users already get profile prefill
            if (typeof Auth !== 'undefined' && Auth.isAuthenticated()) return null;
            const key = email.toLowerCase();
            // One request per address, however often the field blurs. The
            // promise is kept so "Continue to payment" can await an answer
            // that is already on its way instead of asking again.
            this._emailChecks = this._emailChecks || {};
            if (this._emailChecks[key]) return this._emailChecks[key];

            this._emailChecks[key] = (async () => {
                let res = null;
                try {
                    res = await API.guestPrefill(email);
                } catch {
                    res = null;
                }
                // The same answer is also the backend's verdict on the address
                // (FE master checklist item 15, ERR-307).
                const verdict = this.emailVerdictFrom(res);
                this._recordEmailVerdict(key, verdict);
                const d = res && res.ok ? res.data : null;
                if (d && d.has_previous_order === true && typeof d.welcome_message === 'string') {
                    this._renderReturningGuestBanner(d.welcome_message);
                }
                return verdict;
            })();
            return this._emailChecks[key];
        },

        /**
         * The backend's verdict on a guest email, read from the guest-prefill
         * answer (FE master checklist item 15, ERR-307).
         *
         * Order 2026100602 ($486.81, 5 Oct): guest-prefill and guest-contact
         * both answered 400 VALIDATION_FAILED on `email`, the page ignored
         * both, and POST /api/orders then refused `guest_email` twice while
         * Pay appeared to do nothing. The backend (Joi `.email()` with a TLD
         * check) is the judge; nothing here copies its rules.
         *
         * ONLY a VALIDATION_FAILED that names the email field blocks. A 429
         * (5 a minute per IP), a 5xx, a network error or a null all come back
         * 'unknown', and 'unknown' FAILS OPEN: POST /api/orders still checks.
         *
         * PURE. @returns {{state:'ok'|'invalid'|'unknown', message?:string}}
         */
        emailVerdictFrom(res) {
            if (!res || typeof res !== 'object') return { state: 'unknown' };
            if (res.ok === true) return { state: 'ok' };
            if (res.code !== 'VALIDATION_FAILED') return { state: 'unknown' };
            const details = Array.isArray(res.details) ? res.details : [];
            const hit = details.find(d => d && (d.field === 'email' || d.field === 'guest_email'));
            if (!hit) return { state: 'unknown' };
            const msg = typeof hit.message === 'string' && hit.message.trim()
                ? hit.message.trim() : 'Please enter a valid email address';
            return { state: 'invalid', message: msg };
        },

        /** Remember a verdict and paint it if the field still holds that address. */
        _recordEmailVerdict(key, verdict) {
            this._emailVerdicts = this._emailVerdicts || {};
            this._emailVerdicts[key] = verdict;
            const field = document.getElementById('email');
            if (!field || field.value.trim().toLowerCase() !== key) return;
            if (verdict.state === 'invalid') this._showEmailError(verdict.message);
            else this._clearEmailError();
        },

        /** The verdict for what the email field holds now, or undefined if never asked. */
        _currentEmailVerdict() {
            const field = document.getElementById('email');
            const key = field ? field.value.trim().toLowerCase() : '';
            return key && this._emailVerdicts ? this._emailVerdicts[key] : undefined;
        },

        /**
         * Show the backend's message under the email field, mark it invalid
         * for assistive tech, focus it, and hold "Continue to payment" while
         * the field still holds the rejected address (any edit releases it;
         * the next blur re-checks).
         */
        _showEmailError(message) {
            const field = document.getElementById('email');
            if (!field) return;
            const group = field.closest('.form-group');
            document.querySelectorAll('#email-error').forEach(el => el.remove());
            const err = document.createElement('div');
            err.className = 'form-error';
            err.id = 'email-error';
            err.setAttribute('role', 'alert');
            err.textContent = message;
            if (group) group.insertBefore(err, field.nextSibling);
            field.classList.add('is-error');
            field.setAttribute('aria-invalid', 'true');
            field.setAttribute('aria-describedby', 'email-error');
            // Pay now stays disabled while the backend refuses the address.
            const btn = document.getElementById('pay-now-btn');
            if (btn) {
                btn.disabled = true;
                btn.dataset.emailBlocked = 'true';
            }
            field.focus({ preventScroll: true });
        },

        _clearEmailError() {
            const field = document.getElementById('email');
            document.querySelectorAll('#email-error').forEach(el => el.remove());
            if (field) {
                if (field.getAttribute('aria-invalid') === 'true') field.classList.remove('is-error');
                field.removeAttribute('aria-invalid');
                if (field.getAttribute('aria-describedby') === 'email-error') field.removeAttribute('aria-describedby');
            }
            const btn = document.getElementById('pay-now-btn');
            if (btn && btn.dataset.emailBlocked === 'true') {
                delete btn.dataset.emailBlocked;
                // ONE writer of Pay's state once the card form exists: it also
                // waits for a complete card (ERR-305).
                if (typeof PaymentPage !== 'undefined' && PaymentPage._attached) PaymentPage.updatePayButton();
                else if (!this.isSubmitting) btn.disabled = false;
            }
        },

        /**
         * "Did you mean name@gmail.com?" for a domain a slip or two away from a
         * provider our customers use (item 15; widened by item 47, ERR-369). A
         * HINT only: it never blocks, because only the backend decides an
         * address is invalid.
         *
         * The backend's version (checklist 2026-10-22 item 47), verbatim:
         *  - TWO slips allowed when the provider name is 5+ letters (gial.com ->
         *    gmail.com is a dropped m plus a swap, which one slip missed — the
         *    owner typed it and got no hint); ONE for xtra and live, where two
         *    would flag real business domains (astra.co.nz, ultra.co.nz).
         *  - The NEAREST provider wins, not the first listed (hotmal.co.nz ->
         *    hotmail.co.nz, not hotmail.com); a tie goes to the more common one.
         *  - A dot-boundary prefix (gmail, xtra.co) still completes.
         * Run by the backend over all 92 domains in orders, accounts and the
         * suppression list: it hints on exactly one, `gmail.ocm` (a real typo).
         *
         * PURE. @returns {string|null} the suggested full address
         */
        suggestEmailDomain(email) {
            // Most-used first: a tie goes to the more common provider.
            const DOMAINS = ['gmail.com', 'xtra.co.nz', 'hotmail.com', 'yahoo.com', 'yahoo.co.nz', 'outlook.com',
                'icloud.com', 'live.com', 'hotmail.co.nz', 'outlook.co.nz'];
            if (typeof email !== 'string') return null;
            const at = email.lastIndexOf('@');
            if (at < 1) return null;
            const local = email.slice(0, at).trim();
            const domain = email.slice(at + 1).trim().toLowerCase();
            if (!local || !domain || DOMAINS.includes(domain)) return null;
            // Optimal string alignment distance (one edit = substitution, insertion,
            // deletion or a swap of two neighbours).
            const osa = (a, b) => {
                const d = [];
                for (let i = 0; i <= a.length; i++) {
                    d[i] = [i];
                    for (let j = 1; j <= b.length; j++) {
                        if (i === 0) { d[i][j] = j; continue; }
                        const cost = a[i - 1] === b[j - 1] ? 0 : 1;
                        d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
                        if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
                            d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
                        }
                    }
                }
                return d[a.length][b.length];
            };
            // Two slips allowed when the provider's name is 5+ letters (gial.com ->
            // gmail.com is a dropped m plus a swap); one for xtra and live, where two
            // would catch real business domains (astra.co.nz, ultra.co.nz).
            let best = null, bestDist = Infinity;
            for (const k of DOMAINS) {
                const max = k.indexOf('.') >= 5 ? 2 : 1;
                const dist = osa(domain, k);
                if (dist <= max && dist < bestDist) { best = k; bestDist = dist; }
            }
            best = best || DOMAINS.find(k => k.startsWith(domain + '.'));
            return best ? local + '@' + best : null;
        },

        /** Paint or hide the typo hint under the email field. */
        _renderEmailSuggestion(field) {
            const box = document.getElementById('email-suggest');
            if (!box || !field) return;
            const suggestion = this.suggestEmailDomain(field.value);
            // Unchanged ⇒ leave it alone. Rebuilding on every blur replaced the
            // button between a tap's mousedown (which blurs the field) and its
            // mouseup, so the click never fired (measured, ERR-307).
            if (suggestion && !box.hidden && box.dataset.suggestion === suggestion) return;
            box.textContent = '';
            box.hidden = !suggestion;
            box.dataset.suggestion = suggestion || '';
            if (!suggestion) return;
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'email-suggest__btn';
            btn.textContent = suggestion;
            // Keep focus where it is: the tap must not blur the field first.
            btn.addEventListener('mousedown', (e) => e.preventDefault());
            btn.addEventListener('click', () => {
                field.value = suggestion;
                box.hidden = true;
                box.textContent = '';
                box.dataset.suggestion = '';
                this._clearEmailError();
                field.dispatchEvent(new Event('input', { bubbles: true }));
                if (field.validity.valid) this.tryGuestPrefill(suggestion);
            });
            box.append('Did you mean ', btn, '?');
        },

        /** Wire the email field's verdict UI (item 15). */
        setupEmailCheck(field) {
            field.addEventListener('blur', () => this._renderEmailSuggestion(field));
            field.addEventListener('input', () => {
                const box = document.getElementById('email-suggest');
                if (box && !box.hidden) { box.hidden = true; box.textContent = ''; box.dataset.suggestion = ''; }
                // Any edit releases the hold; a known verdict for the new
                // value is re-painted at once, an unknown one on the next blur.
                this._clearEmailError();
                const v = this._currentEmailVerdict();
                if (v && v.state === 'invalid') this._showEmailError(v.message);
            });
        },

        /**
         * The email gate before /payment (item 15). Guests only. A known
         * 'invalid' verdict blocks; an address never checked (autofill with
         * no blur) is checked now, capped at EMAIL_CHECK_CAP_MS. Everything
         * else, including the cap winning, proceeds.
         * @returns {Promise<boolean>} true = may continue
         */
        async _emailPassesGate() {
            if (typeof Auth !== 'undefined' && Auth.isAuthenticated()) return true;
            const field = document.getElementById('email');
            if (!field || !field.value.trim() || !field.validity.valid) return true;
            let v = this._currentEmailVerdict();
            if (!v) {
                let timer;
                const cap = new Promise(resolve => { timer = setTimeout(() => resolve(undefined), this.EMAIL_CHECK_CAP_MS); });
                v = await Promise.race([this.tryGuestPrefill(field.value.trim()), cap]).finally(() => clearTimeout(timer));
            }
            if (v && v.state === 'invalid') {
                this._showEmailError(v.message);
                // Pay takes the shopper TO the field that blocks it (ERR-371):
                // scrolled into view and the cursor in it.
                field.scrollIntoView({ behavior: 'smooth', block: 'center' });
                if (typeof field.focus === 'function') field.focus({ preventScroll: true });
                return false;
            }
            return true;
        },

        EMAIL_CHECK_CAP_MS: 1500,

        /**
         * Render the "Welcome back!" banner above the checkout form.
         * Idempotent — replaces an existing banner so repeat lookups don't stack.
         */
        _renderReturningGuestBanner(message) {
            const form = document.getElementById('checkout-form');
            if (!form || !message) return;
            let banner = document.getElementById('returning-guest-banner');
            if (!banner) {
                banner = document.createElement('div');
                banner.id = 'returning-guest-banner';
                banner.className = 'returning-guest-banner';
                banner.setAttribute('role', 'status');
                form.parentElement.insertBefore(banner, form);
            }
            banner.textContent = message;
        },

        // Accordion: 2 steps (Contact, Shipping). Sections only change on explicit clicks.
        /**
         * The order summary is FIRST on mobile and 858px tall, which put the
         * first form field at 1,621px on an 844px viewport (ERR-224). It stays
         * first — a shopper wants to see what they are paying before they type —
         * and collapses to a row carrying the total.
         *
         * Three things this has to get right:
         *
         * 1. DESKTOP MUST NEVER BE COLLAPSED. Above 1024px the summary is a side
         *    column costing no vertical space, and the toggle is display:none —
         *    so a collapsed state there is unreachable and unrecoverable: the
         *    summary would simply be gone with no control to bring it back. The
         *    breakpoint is therefore re-checked on resize, not only at load.
         *
         * 2. THE TOTAL IS MIRRORED, NEVER RECOMPUTED. `#checkout-total` is
         *    written from four separate places in this file as pricing resolves.
         *    A fifth place computing its own figure is how two numbers on one
         *    screen start disagreeing (ERR-113). A MutationObserver copies
         *    whatever that element says, so there is no call site to remember
         *    and no enrolment list to maintain.
         *
         * 3. IT SHOWS NOTHING UNTIL THERE IS SOMETHING TO SHOW. The total starts
         *    as a skeleton; the label stays empty until real text arrives rather
         *    than printing a placeholder $0.00 beside a real basket
         *    (ERR-063/068, absence is not zero).
         */
        /**
         * Desktop sticky summary that is taller than the window pins by its
         * BOTTOM instead of its top (owner 2026-10-16, ERR-350): the page
         * scrolls from either column, the summary moves with it until its last
         * line is in view, then holds. CSS can't know the column's height, so
         * this writes --summary-top = min(10px, window − column − 6px); 10 keeps
         * the first row's qty badges (8px overhang) on screen when pinned. Phone
         * ignores the var (summary is not sticky there).
         */
        pinSummary() {
            const summary = document.querySelector('.checkout-sidebar .checkout-summary');
            if (!summary) return;
            const update = () => summary.style.setProperty('--summary-top',
                `${Math.min(10, window.innerHeight - summary.offsetHeight - 6)}px`);
            update();
            if (typeof ResizeObserver !== 'undefined') new ResizeObserver(update).observe(summary);
            window.addEventListener('resize', update, { passive: true });
        },

        setupSummaryDisclosure() {
            const summary = document.querySelector('.checkout-summary');
            const toggle = document.getElementById('checkout-summary-toggle');
            const totalEl = document.getElementById('checkout-total');
            const label = document.getElementById('checkout-summary-toggle-total');
            if (!summary || !toggle) return;

            const MOBILE = '(max-width: 1024px)';
            const isMobile = () => window.matchMedia(MOBILE).matches;

            const setCollapsed = (collapsed) => {
                summary.classList.toggle('is-collapsed', collapsed);
                toggle.setAttribute('aria-expanded', String(!collapsed));
            };

            // Collapsed by default on mobile; always open elsewhere.
            const applyBreakpoint = () => setCollapsed(isMobile());
            applyBreakpoint();

            toggle.addEventListener('click', () => {
                setCollapsed(!summary.classList.contains('is-collapsed'));
            });

            // A viewport that crosses the breakpoint (rotation, desktop resize)
            // must not leave a desktop shopper with a summary they cannot reopen.
            try {
                window.matchMedia(MOBILE).addEventListener('change', applyBreakpoint);
            } catch (_) {
                window.addEventListener('resize', applyBreakpoint);
            }

            if (!totalEl || !label) return;
            const syncTotal = () => {
                const text = (totalEl.textContent || '').trim();
                // Skeleton placeholder renders as empty text — leave the label blank.
                label.textContent = text;
            };
            syncTotal();
            try {
                new MutationObserver(syncTotal).observe(totalEl, {
                    childList: true, characterData: true, subtree: true,
                });
            } catch (_) { /* no observer: the label simply stays as first seen */ }
        },







        // Setup coupon code handler
        /**
         * True when a coupon response is the business-account exclusion.
         *
         * Two shapes: apply answers `400 { code: 'B2B_COUPON_EXCLUDED' }` (an
         * envelope from api.js, or a thrown Error carrying .code), preview
         * answers `200 { valid:false, reason:'b2b_volume_pricing' }`. Both are
         * read so neither channel can go dark.
         *
         * It must never reach setFailureHint(), which would attach a
         * "try this code instead" nudge for a code that also cannot be
         * combined — a wasted attempt against an endpoint that locks out.
         */
        isB2BCouponExcluded(source) {
            if (!source) return false;
            if (source.code === 'B2B_COUPON_EXCLUDED') return true;
            const data = source.data && typeof source.data === 'object' ? source.data : source;
            return !!data && data.reason === 'b2b_volume_pricing';
        },

        /** The backend's own wording when it sent some, ours otherwise. */
        b2bCouponText(source) {
            const data = source && source.data && typeof source.data === 'object' ? source.data : source;
            const msg = (data && data.message) || (source && source.error);
            return typeof msg === 'string' && msg.trim()
                ? msg.trim()
                // States the rule with no "because": every shopper gets volume
                // pricing now, and since the backend clamps coupons against the
                // loss floor (BF-035) combining is no longer the hazard either.
                // Mirrors B2B_COUPON_COPY in cart-page.js.
                : 'Promo codes aren’t available on business accounts. Your loyalty points still work.';
        },

        /**
         * True when the backend REDUCED this coupon because the cart already has
         * volume-pricing discounts (BF-035). Not a failure — the code applied,
         * it just saved less than its headline.
         */
        isCouponClamped(coupon) {
            return !!coupon && coupon.limited_by_volume_pricing === true;
        },

        /** The backend's explanation for the clamp when it sent one, ours otherwise. */
        couponClampText(coupon) {
            const msg = coupon && coupon.message;
            return typeof msg === 'string' && msg.trim()
                ? msg.trim()
                : 'This code was reduced because some items are already at their best volume price.';
        },

        /**
         * Disable the promo-code field for an active business account and say
         * why, mirroring the guest lock. Loyalty points are deliberately left
         * alone — only coupons are excluded (handoff §3).
         */
        async lockCouponForBusinessAccount(couponInput, couponBtn) {
            if (typeof Business === 'undefined') return;
            let active = false;
            try {
                active = await Business.isActive();
            } catch (_) {
                // A failed status check must never lock a retail customer out.
                return;
            }
            if (!active) return;

            couponInput.disabled = true;
            couponBtn.disabled = true;
            const host = couponInput.closest('.coupon-form') || couponInput.parentElement;
            if (host && host.parentElement && !document.getElementById('coupon-b2b-blocked')) {
                const msg = document.createElement('p');
                msg.className = 'form-hint coupon-form__blocked';
                msg.id = 'coupon-b2b-blocked';
                msg.setAttribute('data-testid', 'coupon-b2b-blocked');
                msg.textContent = this.b2bCouponText(null);
                host.parentElement.insertBefore(msg, host.nextSibling);
            }
        },

        /**
         * Say so when this cart cannot take a discount because every line is an
         * admin-only test product (ERR-246).
         *
         * LABELLING AND DISABLING ONLY — IT MOVES NO NUMBER. The frontend does
         * not price carts (cart.js:12), and the browser-side "test carts ship
         * free" rule was deleted in ERR-234 precisely because it did: it zeroed
         * shipping in the browser while the backend re-priced the same cart, so
         * the total shown was not the total charged. This is the opposite kind of
         * change — it explains a refusal the backend is going to make anyway
         * (handoff §4: coupon, loyalty, volume ladder and contract price are all
         * refused on a test cart) and touches `this.totals` nowhere.
         *
         * WHY DISABLE AND NOT JUST HINT. The product is priced at $0.50, exactly
         * Stripe's NZD floor, so any discount at all makes the order
         * unchargeable — and Stripe refuses `amount_too_small` at CONFIRM time,
         * after the customer has authorised. An input that can only produce that
         * outcome is not a choice worth offering. This mirrors
         * lockCouponForBusinessAccount() above, deliberately, down to the
         * `form-hint` class and the id guard.
         */
        noteTestCartDiscounts(couponInput, couponBtn) {
            if (!this._isTestProductCart()) return false;
            if (typeof AdminOnlyRefusal === 'undefined') return false;

            if (couponInput) couponInput.disabled = true;
            if (couponBtn) couponBtn.disabled = true;

            const host = couponInput && (couponInput.closest('.coupon-form') || couponInput.parentElement);
            if (host && host.parentElement && !document.getElementById('coupon-test-cart')) {
                const msg = document.createElement('p');
                msg.className = 'form-hint coupon-form__blocked';
                msg.id = 'coupon-test-cart';
                msg.setAttribute('data-testid', 'coupon-test-cart');
                msg.textContent = AdminOnlyRefusal.DISCOUNT_HINT;
                host.parentElement.insertBefore(msg, host.nextSibling);
            }
            return true;
        },

        setupCouponHandler() {
            const couponInput = document.querySelector('.coupon-form__input');
            const couponBtn = document.querySelector('.coupon-form__btn');

            if (!couponInput || !couponBtn) return;

            // An all-test cart takes no discount of any kind. Checked before the
            // guest and business locks because it is the narrower rule and it
            // wants its own wording — "sign in to use coupon codes" would be a
            // lie here, since signing in would not help.
            if (this.noteTestCartDiscounts(couponInput, couponBtn)) return;

            // Guests cannot use coupons
            // ERR-296: hide the field and the button (a pink disabled button
            // read as broken) and offer the free account instead.
            if (typeof Auth !== 'undefined' && !Auth.isAuthenticated()) {
                couponInput.disabled = true;
                couponBtn.disabled = true;
                const formRow = couponInput.closest('.coupon-form') || couponInput.parentElement;
                formRow.hidden = true;
                const label = document.querySelector('label[for="coupon-code"]');
                if (label) label.hidden = true;
                const msg = document.createElement('p');
                msg.className = 'form-hint checkout-coupon-guest';
                msg.innerHTML = 'Have a code? <a href="/account/login?tab=register&amp;redirect=%2Fcheckout">Create a free account to use it</a>.';
                formRow.insertAdjacentElement('afterend', msg);
                return;
            }

            // Business accounts get automatic volume pricing and cannot also
            // apply a promo coupon — a coupon isn't floor-clamped, so stacking
            // could sell a line below cost. Same treatment as the guest lock
            // above (disable + say why), except it is async, so it runs
            // alongside rather than short-circuiting: the 400
            // B2B_COUPON_EXCLUDED is still handled on all three paths below in
            // case the status call is slow, fails, or the tab is stale.
            this.lockCouponForBusinessAccount(couponInput, couponBtn);

            // Surface any coupon already applied on the server cart, with a Remove control
            this.refreshAppliedCouponUI();

            // Inline preview hint container (created lazily)
            const ensureHintEl = () => {
                let hint = document.getElementById('coupon-preview-hint');
                if (!hint) {
                    hint = document.createElement('div');
                    hint.id = 'coupon-preview-hint';
                    hint.className = 'coupon-form__hint';
                    hint.setAttribute('role', 'status');
                    hint.setAttribute('aria-live', 'polite');
                    const form = couponInput.closest('.coupon-form') || couponInput.parentElement;
                    if (form && form.parentElement) {
                        form.parentElement.insertBefore(hint, form.nextSibling);
                    }
                }
                return hint;
            };

            const setHint = (text, tone) => {
                const hint = ensureHintEl();
                if (!text) {
                    hint.hidden = true;
                    hint.textContent = '';
                    hint.className = 'coupon-form__hint';
                    return;
                }
                hint.hidden = false;
                hint.textContent = text;
                hint.className = 'coupon-form__hint coupon-form__hint--' + (tone || 'neutral');
            };

            /**
             * Error hint + the optional "try this instead" nudge
             * (traffic-conversion-jul2026 §5).
             *
             * Reads the suggestion off whichever shape arrived — `data.suggestion`
             * on a 200 preview, `details.suggestion` on a 400 apply (returned
             * envelope or thrown Error). CouponSuggestion.pick() refuses to read
             * one out of a rate-limited response, so the lockout stays clean.
             *
             * The code is appended as a click-to-fill button, not applied
             * automatically: the endpoint locks out after too many invalid
             * attempts, and spending one on a code the shopper didn't choose is
             * the wrong trade.
             */
            const setFailureHint = (text, source) => {
                setHint(text, 'error');
                if (typeof CouponSuggestion === 'undefined') return;
                const suggestion = CouponSuggestion.pick(source);
                const nudge = suggestion && CouponSuggestion.text(suggestion);
                if (!nudge) return;
                const hint = ensureHintEl();
                // Built from DOM nodes so a backend-supplied code or label can
                // never inject markup into the checkout page.
                hint.textContent = '';
                const parts = nudge.split(suggestion.code);
                hint.appendChild(document.createTextNode(parts[0] || ''));
                const btn = document.createElement('button');
                btn.type = 'button';
                btn.className = 'coupon-form__suggestion';
                btn.textContent = suggestion.code;
                btn.setAttribute('aria-label', 'Use coupon code ' + suggestion.code);
                btn.addEventListener('click', () => {
                    couponInput.value = suggestion.code;
                    couponInput.focus();
                    setHint('', 'neutral');
                });
                hint.appendChild(btn);
                hint.appendChild(document.createTextNode(parts.slice(1).join(suggestion.code) || ''));
            };

            // Debounced preview — calls /api/cart/coupon/preview without mutating cart state.
            // Backend returns { valid, discount_amount, new_total, reason?, message } so we can
            // inline-correct the user (e.g. "Add $15 more to use this coupon.") before they click
            // Apply. Per spec §5.5 — 300ms debounce, render result inline without applying.
            let previewTimer = null;
            let lastPreviewedCode = '';
            const runPreview = async (rawCode) => {
                const code = (rawCode || '').trim();
                if (!code || code.length < 2) {
                    setHint('', 'neutral');
                    lastPreviewedCode = '';
                    return;
                }
                if (code === lastPreviewedCode) return;
                lastPreviewedCode = code;
                try {
                    const res = await API.previewCoupon(code);
                    // Same code may have changed since the request fired — bail if stale.
                    if ((couponInput.value || '').trim() !== code) return;
                    // API.request returns { ok: false, code } for known error codes — surface
                    // those before unwrapping data.
                    if (res && res.ok === false) {
                        if (res.code === 'RATE_LIMITED') {
                            setHint('Too many tries — wait a minute and retry.', 'error');
                        } else if (res.code === 'EMAIL_NOT_VERIFIED') {
                            setHint('Verify your email to use coupons.', 'error');
                        } else if (this.isB2BCouponExcluded(res)) {
                            setHint(this.b2bCouponText(res), 'error');
                        } else {
                            setFailureHint(API.extractErrorMessage(res, 'Coupon not valid for this cart'), res);
                        }
                        return;
                    }
                    const data = res?.data || res;
                    if (!data) { setHint('', 'neutral'); return; }
                    if (this.isB2BCouponExcluded(data)) {
                        // reason:'b2b_volume_pricing' — a rule, not a bad code,
                        // so no suggestion nudge.
                        setHint(this.b2bCouponText(data), 'error');
                    } else if (data.valid === true) {
                        const saved = data.discount_amount != null ? formatPrice(data.discount_amount) : '';
                        const newTotal = data.new_total != null ? formatPrice(data.new_total) : '';
                        let copy = 'Coupon is valid';
                        if (saved && newTotal) copy = `Saves ${saved} → new total ${newTotal}`;
                        else if (saved) copy = `Save ${saved} when you apply`;
                        setHint(copy, 'success');
                    } else if (data.reason && data.message) {
                        // Backend gives actionable message verbatim for known reasons:
                        // minimum_order_required / account_too_new / already_used / unavailable
                        setFailureHint(data.message, data);
                    } else if (data.message) {
                        setFailureHint(data.message, data);
                    } else {
                        setFailureHint('Coupon not valid for this cart', data);
                    }
                } catch (err) {
                    // Map RATE_LIMITED to a friendly inline hint per spec §6.
                    if (err && err.code === 'RATE_LIMITED') {
                        setHint('Too many tries — wait a minute and retry.', 'error');
                    } else if (err && err.code === 'EMAIL_NOT_VERIFIED') {
                        setHint('Verify your email to use coupons.', 'error');
                    } else if (this.isB2BCouponExcluded(err)) {
                        setHint(this.b2bCouponText(err), 'error');
                    } else {
                        DebugLog.warn('Coupon preview failed:', err && err.message);
                        setHint('', 'neutral');
                    }
                }
            };

            const schedulePreview = () => {
                if (previewTimer) clearTimeout(previewTimer);
                // Spec §5.5 — 300ms debounce on every keystroke.
                previewTimer = setTimeout(() => runPreview(couponInput.value), 300);
            };
            couponInput.addEventListener('input', schedulePreview);
            couponInput.addEventListener('blur', () => {
                if (previewTimer) clearTimeout(previewTimer);
                runPreview(couponInput.value);
            });

            couponBtn.addEventListener('click', async () => {
                const code = couponInput.value.trim();
                if (!code) {
                    setHint('Please enter a coupon code', 'error');
                    return;
                }

                couponBtn.disabled = true;
                couponBtn.textContent = 'Applying...';

                // The failure path below re-throws a plain Error to reach the
                // shared catch, which drops the structured `details` carrying
                // the coupon suggestion. Stash the original response so the
                // catch can still read it (traffic-conversion-jul2026 §5).
                let failureSource = null;

                try {
                    const response = await API.applyCoupon(code);

                    if (response.ok && response.data) {
                        this.appliedCoupon = response.data.code;
                        const serverDiscount = response.data.discount_amount || 0;

                        // POST /cart/coupon returns only coupon info, not the full cart.
                        // Refetch GET /cart so totals (incl. recalculated shipping) come from
                        // the server's summary rather than client-side arithmetic.
                        // Declared OUTSIDE the try: the coupon block is read further
                        // down for the volume-pricing clamp, and a `const` inside
                        // the block would be a ReferenceError there — on the success
                        // path of every coupon application.
                        let cartRes = null;
                        try {
                            cartRes = await API.getCart();
                            const summary = cartRes?.data?.summary;
                            if (summary) {
                                if (summary.subtotal != null) this.totals.subtotal = summary.subtotal;
                                if (summary.discount != null) this.totals.discount = this._couponPart(summary, cartRes.data);
                                else this.totals.discount = serverDiscount;
                                this._adoptCartShipping(summary);
                                this._adoptLineSavings(summary);
                            } else {
                                this.totals.discount = serverDiscount;
                            }
                        } catch (e) {
                            DebugLog.warn('Cart refresh after coupon failed:', e);
                            this.totals.discount = serverDiscount;
                        }

                        // Update display
                        const discountRow = document.getElementById('checkout-discount-row');
                        const discountEl = document.getElementById('checkout-discount');
                        if (discountRow && discountEl) {
                            discountRow.hidden = false;
                            discountEl.textContent = `-${formatPrice(this.totals.discount)}`;
                        }
                        const subtotalEl = document.getElementById('checkout-subtotal');
                        if (subtotalEl) subtotalEl.textContent = formatPrice(this.totals.subtotal);
                        this._repaintShippingAndTotal();

                        // Show success
                        couponInput.value = '';
                        couponInput.placeholder = `${code} applied!`;
                        couponBtn.textContent = 'Applied';
                        couponBtn.style.background = '#10b981';

                        // Inline hint, not alert(): the preview above already
                        // reports into #coupon-preview-hint, so success and
                        // failure now land in the same place instead of one
                        // inline and one in a modal dialog.
                        // A clamped coupon must say why at the moment it is
                        // applied, not only once refreshAppliedCouponUI()
                        // repaints the pill on the next load.
                        const appliedCouponBlock = cartRes?.data?.coupon || null;
                        const appliedMsg = response.message
                            || `Coupon applied! You saved ${formatPrice(this.totals.discount)}`;
                        setHint(
                            this.isCouponClamped(appliedCouponBlock)
                                ? `${appliedMsg} — ${this.couponClampText(appliedCouponBlock)}`
                                : appliedMsg,
                            'success'
                        );
                    } else if (response.code === 'EMAIL_NOT_VERIFIED') {
                        setHint('Please verify your email address before applying coupons. Check your inbox for a verification link.', 'error');
                        couponBtn.textContent = 'Apply';
                        couponBtn.disabled = false;
                        return;
                    } else {
                        // Joi messages on coupon schemas are now user-friendly —
                        // surface details[0].message verbatim when present.
                        const fieldMsg = Array.isArray(response.details) && response.details[0]?.message
                            ? response.details[0].message
                            : null;
                        failureSource = response;
                        throw new Error(fieldMsg || API.extractErrorMessage(response, 'Invalid coupon code'));
                    }
                } catch (error) {
                    DebugLog.error('Coupon error:', error);

                    // Re-sync with backend so the UI reflects the actual cart state
                    // (e.g. a previously-applied coupon should remain; if none is active,
                    // the discount row must hide regardless of stale client state).
                    try {
                        const cartRes = await API.getCart();
                        const summary = cartRes?.data?.summary;
                        const activeCoupon = cartRes?.data?.coupon?.code || null;
                        this.appliedCoupon = activeCoupon;
                        this.totals.discount = activeCoupon && summary?.discount ? this._couponPart(summary, cartRes.data) : 0;
                        if (summary?.subtotal != null) this.totals.subtotal = summary.subtotal;
                        this._adoptCartShipping(summary);
                        this._adoptLineSavings(summary);

                        const discountRow = document.getElementById('checkout-discount-row');
                        const discountEl = document.getElementById('checkout-discount');
                        if (discountRow && discountEl) {
                            if (this.totals.discount > 0) {
                                discountRow.hidden = false;
                                discountEl.textContent = `-${formatPrice(this.totals.discount)}`;
                            } else {
                                discountRow.hidden = true;
                                discountEl.textContent = '-$0.00';
                            }
                        }
                        const subtotalEl = document.getElementById('checkout-subtotal');
                        if (subtotalEl) subtotalEl.textContent = formatPrice(this.totals.subtotal);
                        this._repaintShippingAndTotal();
                    } catch (syncErr) {
                        DebugLog.warn('Cart resync after coupon failure failed:', syncErr);
                    }

                    // `failureSource` is the returned envelope when the branch
                    // above re-threw; otherwise the thrown Error itself carries
                    // .details (api.js attaches it). Either way the suggestion
                    // is reachable — and CouponSuggestion.pick() suppresses it
                    // for a COUPON_LOCKED / RATE_LIMITED lockout.
                    const source = failureSource || error;
                    if (source && (source.code === 'COUPON_LOCKED' || source.code === 'RATE_LIMITED')) {
                        setHint('Too many tries — wait a minute and retry.', 'error');
                    } else if (this.isB2BCouponExcluded(source)) {
                        setHint(this.b2bCouponText(source), 'error');
                    } else {
                        setFailureHint(error.message || 'Invalid coupon code', source);
                    }
                    couponBtn.textContent = 'Apply';
                    couponBtn.disabled = false;
                }
            });

            // Allow enter key to apply coupon
            couponInput.addEventListener('keypress', (e) => {
                if (e.key === 'Enter') {
                    e.preventDefault();
                    couponBtn.click();
                }
            });
        },

        // loyalty-points-jun2026 — apply loyalty points at checkout (mutually
        // exclusive with coupons). Mirrors the cart-page control; after any
        // apply/remove we refetch GET /cart so totals come from the server summary.
        setupLoyaltyHandler() {
            const root = document.getElementById('cart-loyalty');
            if (!root) return;

            const form = document.getElementById('cart-loyalty-form');
            const input = document.getElementById('cart-loyalty-input');
            const maxBtn = document.getElementById('cart-loyalty-max');
            const applyBtn = document.getElementById('cart-loyalty-apply');
            const removeBtn = document.getElementById('cart-loyalty-remove');
            const balanceEl = document.getElementById('cart-loyalty-balance');
            const guestEl = document.getElementById('cart-loyalty-guest');
            const feedback = document.getElementById('cart-loyalty-feedback');
            const self = this;
            let lastLoyalty = null;

            const setFb = (msg, kind) => {
                if (!feedback) return;
                feedback.textContent = msg || '';
                feedback.classList.remove('cart-loyalty__feedback--ok', 'cart-loyalty__feedback--err');
                if (kind === 'ok') feedback.classList.add('cart-loyalty__feedback--ok');
                else if (kind === 'err') feedback.classList.add('cart-loyalty__feedback--err');
            };

            // ERR-362 (backend 2026-10-17): points cap at the ORDER total, shipping
            // included; EXCEEDS_ORDER_TOTAL replaced EXCEEDS_CART_SUBTOTAL (no
            // longer sent). LEAVES_UNPAYABLE_BALANCE = 1c–49c would be left, which
            // nothing can charge; its own message names both valid amounts.
            const errText = (code, fb, minPts) => {
                switch (code) {
                    case 'EMAIL_NOT_VERIFIED': return 'Verify your email to use points.';
                    case 'NOT_MULTIPLE_OF_100': return 'Enter points in multiples of 100.';
                    case 'BELOW_MIN_POINTS': return minPts ? `Minimum redemption is ${minPts} points.` : 'That’s below the minimum redemption.';
                    case 'CONFLICTS_WITH_COUPON': return 'Remove your coupon to use points.';
                    case 'EXCEEDS_AVAILABLE_BALANCE': return 'You don’t have that many points.';
                    case 'EXCEEDS_ORDER_TOTAL': return 'That’s more than your order total.';
                    case 'LEAVES_UNPAYABLE_BALANCE': return API.extractErrorMessage(fb, 'That would leave less than $0.50 to pay by card. Use points for the whole order, or leave at least $0.50.');
                    case 'TEST_CART_NO_DISCOUNTS': return typeof AdminOnlyRefusal !== 'undefined' ? AdminOnlyRefusal.DISCOUNT_HINT : 'Points can’t be used on this cart.';
                    case 'LOYALTY_DISABLED': return 'Loyalty points are unavailable right now.';
                    case 'RATE_LIMITED': return 'Too many tries — wait a minute and retry.';
                    default: return API.extractErrorMessage(fb, 'Couldn’t apply your points right now.');
                }
            };

            // The two valid amounts a refusal carries (`details`, both 400s): one
            // button each, so the shopper never has to work the numbers out.
            const offerChoices = (details) => {
                if (!feedback || !details) return;
                const full = Number(details.full_cover_points);
                const partial = Number(details.max_partial_points);
                const btn = (pts, label) => `<button type="button" class="cart-loyalty__choice" data-points="${pts}">${Security.escapeHtml(label)}</button>`;
                const choices = [];
                if (Number.isInteger(full) && full > 0 && (!lastLoyalty || full <= (lastLoyalty.points_balance || 0))) choices.push(btn(full, `Use ${full.toLocaleString('en-NZ')} pts — pay nothing`));
                if (Number.isInteger(partial) && partial > 0) choices.push(btn(partial, `Use ${partial.toLocaleString('en-NZ')} pts, pay the rest by card`));
                if (choices.length) feedback.insertAdjacentHTML('beforeend', ` <span class="cart-loyalty__choices">${choices.join(' ')}</span>`);
            };

            const render = (lo) => {
                lastLoyalty = lo || null;
                const isAuthed = (typeof Auth !== 'undefined') && Auth.isAuthenticated && Auth.isAuthenticated();
                if (!isAuthed) {
                    root.hidden = false;
                    if (guestEl) guestEl.hidden = false;
                    if (form) form.hidden = true;
                    if (removeBtn) removeBtn.hidden = true;
                    if (balanceEl) balanceEl.textContent = '';
                    setFb('', null);
                    return;
                }
                if (guestEl) guestEl.hidden = true;
                if (form) form.hidden = false;
                if (!lo) { root.hidden = true; return; }
                root.hidden = false;

                const rate = lo.redemption_rate || 100;
                const balance = lo.points_balance || 0;
                const applied = lo.points_applied || 0;
                const maxPts = lo.max_redeemable_points || 0;
                const minPts = lo.min_redemption_points || 0;

                if (balanceEl) {
                    const money = (typeof formatPrice === 'function') ? ` (${formatPrice(balance / rate)})` : '';
                    balanceEl.textContent = `${balance.toLocaleString('en-NZ')} pts${money}`;
                }
                // step 1: the exact full cover is a cent figure, never a multiple
                // of 100 (backend 2026-10-17: live redemption_increment = 1). A
                // step of 100 made the browser refuse to submit it.
                if (input) { input.min = String(minPts || 0); input.max = String(maxPts || 0); input.step = '1'; }

                const couponApplied = !!self.appliedCoupon;
                // ERR-246 — the same rule as the coupon field. Folded into
                // canRedeem rather than applied once on setup, because render()
                // re-runs on every cart refresh and would hand the buttons back.
                const testCart = self._isTestProductCart();
                const canRedeem = maxPts > 0 && !couponApplied && !testCart;
                if (applyBtn) applyBtn.disabled = !canRedeem;
                if (maxBtn) maxBtn.disabled = !canRedeem;
                if (input) input.disabled = !canRedeem;

                if (applied > 0) {
                    if (input && document.activeElement !== input) input.value = String(applied);
                    if (removeBtn) removeBtn.hidden = false;
                } else if (removeBtn) {
                    removeBtn.hidden = true;
                }

                if (lo.stale_notice) setFb(lo.stale_notice, 'err');
                else if (testCart) setFb(typeof AdminOnlyRefusal !== 'undefined' ? AdminOnlyRefusal.DISCOUNT_HINT : '', null);
                else if (couponApplied) setFb('Remove your coupon to use points.', null);
                else if (applied > 0) setFb(lo.message || 'Points applied to this order.', 'ok');
                else if (maxPts === 0 && balance > 0 && minPts && balance < minPts) setFb(`Earn ${minPts - balance} more points to redeem.`, null);
                else if (maxPts === 0 && minPts && balance >= minPts) setFb('Add more to your cart to use points.', null);
                else setFb('', null);
            };

            const refreshFromCart = async () => {
                try {
                    const res = await API.getCart();
                    const data = res?.data || {};
                    const summary = data.summary;
                    self.appliedCoupon = data.coupon?.code || null;
                    if (summary) {
                        if (summary.subtotal != null) self.totals.subtotal = summary.subtotal;
                        self.totals.discount = self.appliedCoupon ? (summary.coupon_discount != null ? summary.coupon_discount : self._couponPart(summary, data)) : 0;
                        self.totals.loyaltyDiscount = summary.loyalty_discount_amount || 0;
                        self._adoptCartShipping(summary);
                        self._adoptLineSavings(summary);
                    }
                    self._repaintShippingAndTotal();
                    render(data.loyalty || null);
                    // ERR-362 — the wallet and the $0 points path follow the SAME
                    // server cart this control just changed.
                    if (summary && typeof Cart !== 'undefined' && typeof Cart._adoptServerSummary === 'function') Cart._adoptServerSummary(summary);
                    if (typeof CartWallet !== 'undefined' && typeof CartWallet.sync === 'function') CartWallet.sync();
                    self._syncPointsOrder(summary, data.loyalty || null);
                } catch (e) {
                    if (typeof DebugLog !== 'undefined') DebugLog.warn('Cart refresh after loyalty change failed:', e && e.message);
                }
            };

            const apply = async (points) => {
                setFb('Applying…', null);
                try {
                    const res = await API.applyLoyaltyPoints(points);
                    if (res && res.ok) {
                        if (typeof PaymentPage !== 'undefined') PaymentPage.pointsRefused = false; // new points, new answer
                        await refreshFromCart();
                    }
                    else {
                        setFb(errText(res && res.code, res && res.error, lastLoyalty && lastLoyalty.min_redemption_points), 'err');
                        offerChoices(res && (res.details || (res.data && res.data.error && res.data.error.details)));
                    }
                } catch (err) {
                    setFb(errText(err && err.code, err, lastLoyalty && lastLoyalty.min_redemption_points), 'err');
                    offerChoices(err && err.details);
                }
            };
            if (feedback) {
                feedback.addEventListener('click', (e) => {
                    const b = e.target.closest('[data-points]');
                    if (!b) return;
                    const pts = parseInt(b.dataset.points, 10);
                    if (!pts) return;
                    if (input) input.value = String(pts);
                    apply(pts);
                });
            }

            const remove = async () => {
                setFb('Removing…', null);
                try {
                    const res = await API.removeLoyaltyPoints();
                    if (res && res.ok) {
                        if (typeof PaymentPage !== 'undefined') PaymentPage.pointsRefused = false;
                        await refreshFromCart();
                        setFb('Points removed.', null);
                    }
                    else setFb(errText(res && res.code, res && res.error), 'err');
                } catch (err) {
                    setFb(errText(err && err.code, err), 'err');
                }
            };

            if (form) {
                form.addEventListener('submit', (e) => {
                    e.preventDefault();
                    const pts = parseInt(input && input.value, 10);
                    if (!pts || pts <= 0) { setFb('Enter how many points to use.', 'err'); return; }
                    apply(pts);
                });
            }
            if (maxBtn) {
                maxBtn.addEventListener('click', () => {
                    const max = (lastLoyalty && lastLoyalty.max_redeemable_points) || 0;
                    if (max <= 0) return;
                    if (input) input.value = String(max);
                    apply(max);
                });
            }
            if (removeBtn) removeBtn.addEventListener('click', remove);

            // PaymentPage re-reads through this after a refused points order (ERR-362).
            this.refreshLoyalty = refreshFromCart;

            // Initial state from the authoritative server cart (includes already-applied points)
            refreshFromCart();
        },

        /**
         * Take the applied coupon off the cart and repaint the summary from the
         * server cart. ONE owner, two callers: the pill's Remove link and the
         * Remove coupon button PaymentPage shows when POST /api/orders refuses
         * the coupon (backend note 29 Nov §1, ERR-410) — a refusal leaves the
         * coupon on the cart, so every new attempt is refused the same way
         * until it is removed. Throws when the server did not remove it.
         */
        async removeAppliedCoupon() {
            const res = await API.removeCoupon();
            // 404 = no coupon on the cart any more: the state we wanted.
            if (res && res.ok === false && res.code !== 'NOT_FOUND') throw new Error(API.extractErrorMessage(res, 'Could not remove coupon'));
            this.appliedCoupon = null;
            this.totals.discount = 0;
            if (typeof Cart !== 'undefined') {
                Cart.appliedCoupon = null;
                Cart.discountAmount = 0;
            }
            document.querySelector('.checkout-summary__coupon .coupon-applied')?.remove();
            const formEl = document.querySelector('.coupon-form');
            if (formEl) {
                formEl.style.display = '';
                const input = formEl.querySelector('.coupon-form__input');
                const applyBtn = formEl.querySelector('.coupon-form__btn');
                if (input) { input.value = ''; input.placeholder = 'Enter code'; }
                if (applyBtn) { applyBtn.textContent = 'Apply'; applyBtn.disabled = false; applyBtn.style.background = ''; }
            }

            // Resync totals from server
            try {
                const fresh = await API.getCart();
                const s = fresh?.data?.summary;
                if (s) {
                    if (s.subtotal != null) this.totals.subtotal = s.subtotal;
                    this._adoptCartShipping(s);
                    this._adoptLineSavings(s);
                }
            } catch (e) { /* ignore */ }

            const discountRow = document.getElementById('checkout-discount-row');
            const discountEl = document.getElementById('checkout-discount');
            if (discountRow && discountEl) {
                discountRow.hidden = true;
                discountEl.textContent = '-$0.00';
            }
            const subtotalEl = document.getElementById('checkout-subtotal');
            if (subtotalEl) subtotalEl.textContent = formatPrice(this.totals.subtotal);
            this._repaintShippingAndTotal();
        },

        // Re-sync the coupon UI and totals from the authoritative server cart.
        // If a coupon is applied, show a pill with a Remove button instead of the input.
        async refreshAppliedCouponUI() {
            const formEl = document.querySelector('.coupon-form');
            const wrapper = document.querySelector('.checkout-summary__coupon');
            if (!formEl || !wrapper) return;

            let cartRes;
            try { cartRes = await API.getCart(); } catch (e) { return; }

            const summary = cartRes?.data?.summary;
            this._adoptLineSavings(summary);
            const coupon = cartRes?.data?.coupon || summary?.coupon;
            const discountRow = document.getElementById('checkout-discount-row');
            const discountEl = document.getElementById('checkout-discount');

            // Drop any existing applied-pill before re-rendering
            const existingPill = wrapper.querySelector('.coupon-applied');
            if (existingPill) existingPill.remove();

            if (coupon && coupon.code) {
                this.appliedCoupon = coupon.code;
                this.totals.discount = coupon.discount_amount || this._couponPart(summary, cartRes?.data);
                if (typeof Cart !== 'undefined') {
                    Cart.appliedCoupon = coupon.code;
                    Cart.discountAmount = this.totals.discount;
                }
                formEl.style.display = 'none';

                // A coupon the backend reduced against the volume-pricing floor
                // (BF-035) shows a smaller "Saved" figure than the code promises.
                // The reason rides in the pill so it cannot be missed — this is
                // the last screen before payment. escapeHtml because the message
                // is backend-supplied and this is an innerHTML template.
                const clamped = this.isCouponClamped(coupon);
                const clampHtml = clamped
                    ? `<span class="coupon-applied__desc">${Security.escapeHtml(this.couponClampText(coupon))}</span>`
                    : '';

                const pill = document.createElement('div');
                pill.className = 'coupon-applied' + (clamped ? ' coupon-applied--limited' : '');
                pill.innerHTML = `
                    <span class="coupon-applied__code">${Security.escapeHtml(coupon.code)}</span>
                    <span class="coupon-applied__saved">Saved ${formatPrice(this.totals.discount)}</span>
                    ${clampHtml}
                    <button type="button" class="coupon-applied__remove btn btn--link" aria-label="Remove coupon">Remove</button>
                `;
                wrapper.appendChild(pill);

                pill.querySelector('.coupon-applied__remove').addEventListener('click', async () => {
                    const btn = pill.querySelector('.coupon-applied__remove');
                    btn.disabled = true;
                    btn.textContent = 'Removing...';
                    try {
                        await this.removeAppliedCoupon();
                    } catch (err) {
                        DebugLog.error('Remove coupon failed:', err);
                        btn.disabled = false;
                        btn.textContent = 'Remove';
                        alert('Could not remove coupon. Please try again.');
                    }
                });

                if (discountRow && discountEl && this.totals.discount > 0) {
                    discountRow.hidden = false;
                    discountEl.textContent = `-${formatPrice(this.totals.discount)}`;
                }
            } else {
                this.appliedCoupon = null;
                this.totals.discount = 0;
                if (typeof Cart !== 'undefined') {
                    Cart.appliedCoupon = null;
                    Cart.discountAmount = 0;
                }
                if (discountRow && discountEl) {
                    discountRow.hidden = true;
                    discountEl.textContent = '-$0.00';
                }
            }
            // The fresh summary can carry another sale saving (ERR-427).
            this._repaintShippingAndTotal();
        },

        // Clear all validation errors from the form
        clearValidationErrors(form) {
            form.querySelectorAll('.is-error').forEach(el => el.classList.remove('is-error'));
            form.querySelectorAll('.form-error').forEach(el => el.remove());
            form.querySelectorAll('.delivery-type-options.is-error').forEach(el => el.classList.remove('is-error'));
            form.querySelectorAll('.delivery-type-prompt').forEach(el => el.remove());
            document.getElementById('delivery-type-section')?.classList.remove('needs-attention');
        },

        // Validate all required fields, show red error styling, scroll to first error
        validateFormFields(form) {
            this.clearValidationErrors(form);

            let firstInvalid = null;

            // Validate all required inputs/selects
            const requiredFields = form.querySelectorAll('input[required], select[required], textarea[required]');
            const checkedRadioGroups = new Set();

            requiredFields.forEach(field => {
                // For radio buttons, validate once per group
                if (field.type === 'radio') {
                    if (checkedRadioGroups.has(field.name)) return;
                    checkedRadioGroups.add(field.name);

                    const groupChecked = form.querySelector(`input[name="${field.name}"]:checked`);
                    if (!groupChecked) {
                        const container = field.closest('.delivery-type-options') || field.closest('.form-group');
                        if (container) {
                            container.classList.add('is-error');
                            // Ask the element we APPEND to, not the one we search
                            // from. This read `container.querySelector` while
                            // appending to `container.parentElement`, so the guard
                            // could never see the message it had just created and
                            // stacked a fresh "Please select an option" on every
                            // failed click. The sibling copy in
                            // _validateAccordionSection always had this right.
                            if (!container.parentElement.querySelector('.form-error')) {
                                const errorMsg = document.createElement('div');
                                errorMsg.className = 'form-error';
                                errorMsg.textContent = 'Please select an option';
                                container.parentElement.appendChild(errorMsg);
                            }
                        }
                        // Also add attention state to the delivery section
                        if (field.name === 'delivery_type') {
                            document.getElementById('delivery-type-section')?.classList.add('needs-attention');
                        }
                        if (!firstInvalid) firstInvalid = container || field;
                    }
                    return;
                }

                if (!field.value.trim() || !field.checkValidity()) {
                    field.classList.add('is-error');
                    const group = field.closest('.form-group');
                    if (group && !group.querySelector('.form-error')) {
                        const errorMsg = document.createElement('div');
                        errorMsg.className = 'form-error';
                        errorMsg.textContent = field.validationMessage || 'This field is required';
                        group.appendChild(errorMsg);
                    }
                    if (!firstInvalid) firstInvalid = field;
                }
            });

            if (firstInvalid) {
                firstInvalid.scrollIntoView({ behavior: 'smooth', block: 'center' });
                if (firstInvalid.focus) firstInvalid.focus({ preventScroll: true });
                return false;
            }

            return true;
        },

        // Handle "Continue to Payment" - validates form, saves data, redirects to payment page
        /**
         * Shopify's one button (ERR-316 phase 4): "Pay now" calls this first.
         * Runs every check the old "Continue to Payment" ran — verification,
         * delivery area, required fields, the backend email gate, billing —
         * then builds checkoutData. Returns it, or null after showing the
         * shopper what to fix (scrolled into view). Never navigates.
         * @returns {Promise<object|null>}
         */
        async collectCheckoutData(form) {
            form = form || document.getElementById('checkout-form');
            if (!form || this.isSubmitting) return null;

            // Block unverified authenticated users from proceeding to payment
            if (!this.isEmailVerified && typeof Auth !== 'undefined' && Auth.isAuthenticated()) {
                this.showVerificationRequired();
                // The message is inserted at the TOP of the form — Pay is at the
                // bottom, so show the shopper why nothing happened (ERR-371).
                const msg = document.getElementById('verification-required');
                if (msg) msg.scrollIntoView({ behavior: 'smooth', block: 'center' });
                const resend = document.getElementById('resend-verification-btn');
                if (resend) resend.focus({ preventScroll: true });
                return null;
            }

            // If delivery type hasn't been selected yet, prompt at it
            const deliverySection = document.getElementById('delivery-type-section');
            const deliveryAlreadySelected = deliverySection?.querySelector('input[name="delivery_type"]:checked');
            if (!deliveryAlreadySelected) {
                if (deliverySection) {
                    deliverySection.classList.add('needs-attention');
                    // At once, and focus the first choice (ERR-371): the old 300ms
                    // delayed scroll left keyboard and screen-reader users on Pay.
                    deliverySection.scrollIntoView({ behavior: 'smooth', block: 'center' });
                    const first = deliverySection.querySelector('input[name="delivery_type"]');
                    if (first) first.focus({ preventScroll: true });
                }
                return null;
            }

            // Validate form with custom error display
            if (!this.validateFormFields(form)) {
                return null;
            }

            // The backend's verdict on a guest email, BEFORE /payment (item 15).
            if (!(await this._emailPassesGate())) {
                return null;
            }

            // Validate billing address if different billing is checked
            const differentBilling = document.getElementById('different-billing')?.checked;
            if (differentBilling) {
                const billingValidation = this.validateBillingAddress();
                if (!billingValidation.valid) {
                    const field = document.getElementById(billingValidation.focusField);
                    if (field) {
                        field.classList.add('is-error');
                        const group = field.closest('.form-group');
                        if (group && !group.querySelector('.form-error')) {
                            const errorMsg = document.createElement('div');
                            errorMsg.className = 'form-error';
                            errorMsg.textContent = billingValidation.message;
                            group.appendChild(errorMsg);
                        }
                        field.scrollIntoView({ behavior: 'smooth', block: 'center' });
                        field.focus({ preventScroll: true });
                    }
                    return null;
                }
            }

            // No Terms tick (ERR-305, §8.4, owner 2026-10-05): agreement is the
            // "By placing this order you agree…" line beside Pay on /payment.

            this.isSubmitting = true;

            try {
                // Collect all form data
                const formData = new FormData(form);

                // Combine country code and phone number
                const phoneCountry = formData.get('phone-country') || '+64';
                const rawPhone = formData.get('phone') || '';
                // Strip any existing country code prefix to prevent doubling on form restore after retry
                const phoneNumber = rawPhone.replace(/^\+\d{1,3}\s?/, '');
                const fullPhone = phoneNumber ? `${phoneCountry} ${phoneNumber}` : '';

                // THE RECORD, NOT THE QUOTE — and the difference is the whole point.
                //
                // The backend removed its own Joi `.default('urban')` from
                // order-create (2026-09-10) so that a client which says nothing
                // records NULL instead of a guess. That was OUR ask, argued on
                // exactly this ground: "'urban' there is not a fact, it is a
                // guess that will look like data forever." A `|| 'urban'` here
                // hands that guess straight back one order at a time, and
                // recorded-urban stops being distinguishable from assumed-urban
                // the moment it ships. Measured 2026-09-12: the column is live
                // (order 2026091201 recorded `urban`, basis `recorded`) and null
                // on the other 166, so the window to get this right is open now
                // and closes a little with every order.
                //
                // THE QUOTE SITES KEEP THEIR `|| 'urban'` ON PURPOSE — line 485
                // (`POST /api/shipping/options`), `ask()` in
                // _refreshDeliveryPrices(), Shipping.calculate(), account.js and
                // shipping-rates.js. Those answer "what would this cost", where
                // urban is the conservative figure and matches the backend's own
                // quote default. Nothing a customer is charged changes here:
                // `POST /api/orders` re-prices server-side regardless.
                //
                // In practice this is a dead branch, and that is the argument for
                // it rather than against it. _normaliseDeliveryType() leaves
                // exactly one radio checked on every load (ERR-235) and both
                // carry `required`, so validateFormFields() cannot pass the
                // submit with none selected. It fires only when the control is
                // missing outright — a broken page, which is precisely when
                // inventing a value does the most damage and is least visible.
                const deliveryType = document.querySelector('input[name="delivery_type"]:checked')?.value || null;
                if (!deliveryType) {
                    DebugLog.error('[checkout] submitting with NO delivery_type checked. Recording nothing rather '
                        + 'than inventing "urban": the order will carry NULL and the admin will say "not recorded". '
                        + 'The radio group is absent or was un-checked after _normaliseDeliveryType() ran — that is '
                        + 'the bug to chase, not the null.');
                }

                // GA4 add_shipping_info backstop (ERR-256). A no-op when the
                // section's Continue already emitted this tier; the only emitter
                // when the shopper reached Payment by clicking a heading, which
                // bypasses that handler. Passing no section skips the containment
                // check - by here the delivery area IS committed.
                this._emitShippingInfo(null);

                // Build checkout data object to pass to payment page
                const checkoutData = {
                    // Contact
                    email: formData.get('email'),
                    phone: fullPhone,
                    // Shipping address
                    firstName: formData.get('firstName'),
                    lastName: formData.get('lastName'),
                    company: formData.get('company'),
                    address1: formData.get('address1'),
                    address2: formData.get('address2'),
                    city: formData.get('city'),
                    region: formData.get('region'),
                    // The option's LABEL, for display only (ERR-305, §8.5): /payment
                    // printed the slug — "Auckland, auckland 0627". `region` stays the
                    // slug the API and Stripe receive.
                    regionLabel: (() => {
                        const sel = document.getElementById('region');
                        const opt = sel && sel.selectedIndex > 0 ? sel.options[sel.selectedIndex] : null;
                        return opt ? opt.text.trim() : '';
                    })(),
                    postcode: formData.get('postcode'),
                    // Billing
                    sameAsShipping: !differentBilling,
                    billingFirstName: formData.get('billingFirstName'),
                    billingLastName: formData.get('billingLastName'),
                    billingAddress1: formData.get('billingAddress1'),
                    billingAddress2: formData.get('billingAddress2'),
                    billingCity: formData.get('billingCity'),
                    billingRegion: formData.get('billingRegion'),
                    billingPostcode: formData.get('billingPostcode'),
                    // Notes
                    orderNotes: formData.get('orderNotes'),
                    // Save address preference
                    saveAddress: formData.get('saveAddress') === 'on',
                    // Shipping tier and zone (for backend)
                    shippingTier: this._shippingResult?.tier || 'standard',
                    shippingZone: this._shippingResult?.zone || '',
                    // null, never 'urban' — see the block above. `null` and not
                    // `undefined` because this object round-trips through
                    // sessionStorage as JSON, where `undefined` keys vanish and
                    // payment-page.js could not tell "not asked" from "not saved".
                    deliveryType: deliveryType,
                    estimatedShipping: this.totals.shipping,
                    // Reorder-reminder consent (item 19): true ONLY when ticked.
                    reminderConsent: document.getElementById('reminder-consent')?.checked === true,
                    // Terms accepted
                    // Timestamp
                    savedAt: Date.now()
                };

                // Save to sessionStorage
                sessionStorage.setItem('checkoutData', JSON.stringify(checkoutData));
                DebugLog.log('Checkout data collected for payment');
                this.isSubmitting = false;
                return checkoutData;

            } catch (error) {
                DebugLog.error('Error saving checkout data:', error);
                showToast('Something went wrong reading your details. Please try again.', 'error');
                this.isSubmitting = false;
                return null;
            }
        },

        /**
         * Mount the card form now and make "Pay now" collect the details first
         * (PaymentPage.attach with no data; PaymentPage.collect is this page's
         * collectCheckoutData). The card form is open from the first paint, as
         * on Shopify.
         */
        _mountPayment(form) {
            if (typeof PaymentPage === 'undefined' || !document.getElementById('payment-form')) return;
            PaymentPage.collect = () => this.collectCheckoutData(form);
            // Pay re-quotes first, so it always charges a current fee, and it
            // compares the order's total with what this panel shows (item 52).
            PaymentPage.requote = () => this.updateShippingCost();
            PaymentPage.shownTotal = () => (Number.isFinite(this.totals.total) ? this.totals.total : null);
            PaymentPage.showServerTotal = (order) => this.showOrderTotal(order);
            PaymentPage.removeCoupon = () => this.removeAppliedCoupon();
            Promise.resolve(PaymentPage.attach(null)).then(() => this._resumePayPalRedirect());
        },

        /**
         * The order came back with a total this panel did not show: paint the
         * order's own figures (its shipping and its total) so the shopper sees
         * what Pay will charge before anything is confirmed (item 52, ERR-376).
         */
        showOrderTotal(order) {
            const ship = Number(order && order.shipping_cost);
            const total = Number(order && order.total_amount);
            if (Number.isFinite(ship)) this.totals.shipping = ship;
            if (Number.isFinite(total)) this.totals.total = total;
            this._orderShown = Number.isFinite(total)
                ? { key: this._orderKey(), shipping: Number.isFinite(ship) ? ship : null, total } : null;
            this._shippingSource = 'order';
            this.updateTotalsDisplay();
        },

        /**
         * PayPal sent the buyer back by redirect (item 57, ERR-376): vercel.json
         * maps /checkout/paypal-return to ?paypal=return and
         * /checkout/paypal-cancel to ?paypal=cancelled. Runs once, then the
         * query is dropped so a reload cannot capture twice.
         */
        async _resumePayPalRedirect() {
            let params;
            try { params = new URLSearchParams(window.location.search); } catch (_) { return; }
            const mode = params.get('paypal');
            if (!mode) return;
            try { window.history.replaceState(null, '', '/checkout'); } catch (_) { /* ignore */ }
            if (mode === 'cancelled') {
                PaymentPage.showError('PayPal payment was cancelled. You can try again or use a different payment method.');
                return;
            }
            if (mode !== 'return') return;
            showToast('Completing your PayPal payment\u2026', 'info');
            const result = await PaymentPage.resumePayPalReturn(params.get('token'));
            if (result && result.status === 'refused') PaymentPage.showError(result.text, result.actions, 'paypal');
        },



        // Check auth and prefill form
        async checkAuthAndPrefill() {
            await new Promise(resolve => setTimeout(resolve, 100));

            const loginPrompt = document.getElementById('login-prompt');
            const welcomeMessage = document.getElementById('welcome-message');
            const userDisplayName = document.getElementById('user-display-name');

            if (typeof Auth !== 'undefined' && Auth.isAuthenticated()) {
                const user = Auth.getUser();

                if (loginPrompt) loginPrompt.style.display = 'none';
                if (welcomeMessage) welcomeMessage.style.display = 'flex';

                // Show "Save address for next time" checkbox for authenticated users
                const saveAddressRow = document.getElementById('save-address-row');
                if (saveAddressRow) {
                    saveAddressRow.style.display = 'block';
                }

                const displayName = user?.user_metadata?.full_name ||
                                   user?.email?.split('@')[0] ||
                                   'Customer';
                if (userDisplayName) userDisplayName.textContent = displayName;

                // Pre-fill email
                const emailInput = document.getElementById('email');
                if (emailInput && user?.email) {
                    emailInput.value = user.email;
                }

                // Pre-fill name if available
                const fullName = user?.user_metadata?.full_name;
                if (fullName) {
                    const nameParts = fullName.split(' ');
                    const firstNameInput = document.getElementById('first-name');
                    const lastNameInput = document.getElementById('last-name');

                    if (firstNameInput && nameParts[0]) {
                        firstNameInput.value = nameParts[0];
                    }
                    if (lastNameInput && nameParts.length > 1) {
                        lastNameInput.value = nameParts.slice(1).join(' ');
                    }
                }

                // Pre-fill phone if available (handles E.164 "+6402040437370" and spaced "+64 021234567" formats)
                const phone = user?.user_metadata?.phone;
                if (phone) {
                    const phoneInput = document.getElementById('phone');
                    const phoneCountrySelect = document.getElementById('phone-country');

                    if (phoneCountrySelect && phoneInput) {
                        // Check each dropdown country code option (longest first to match correctly)
                        const countryCodes = Array.from(phoneCountrySelect.options)
                            .map(o => o.value)
                            .filter(v => v.startsWith('+'))
                            .sort((a, b) => b.length - a.length);

                        let matched = false;
                        for (const code of countryCodes) {
                            if (phone.startsWith(code)) {
                                phoneCountrySelect.value = code;
                                const remainder = phone.slice(code.length).replace(/^\s+/, '');
                                // Convert to local format with leading 0
                                phoneInput.value = '0' + remainder;
                                matched = true;
                                break;
                            }
                        }
                        if (!matched) {
                            phoneInput.value = phone;
                        }
                    } else if (phoneInput) {
                        phoneInput.value = phone;
                    }
                }

                // Load profile from backend to fill any remaining gaps
                try {
                    const profileRes = await API.getProfile();
                    if (profileRes.ok && profileRes.data) {
                        const profile = profileRes.data;

                        const emailInput = document.getElementById('email');
                        if (emailInput && !emailInput.value && profile.email) {
                            emailInput.value = profile.email;
                        }

                        const firstNameInput = document.getElementById('first-name');
                        const lastNameInput = document.getElementById('last-name');
                        if (firstNameInput && !firstNameInput.value && profile.first_name) {
                            firstNameInput.value = profile.first_name;
                        }
                        if (lastNameInput && !lastNameInput.value && profile.last_name) {
                            lastNameInput.value = profile.last_name;
                        }

                        // Fill phone from profile if not already filled from Supabase metadata
                        const phoneInput = document.getElementById('phone');
                        if (phoneInput && !phoneInput.value && profile.phone) {
                            const phoneCountrySelect = document.getElementById('phone-country');
                            if (phoneCountrySelect) {
                                const countryCodes = Array.from(phoneCountrySelect.options)
                                    .map(o => o.value)
                                    .filter(v => v.startsWith('+'))
                                    .sort((a, b) => b.length - a.length);

                                let matched = false;
                                for (const code of countryCodes) {
                                    if (profile.phone.startsWith(code)) {
                                        phoneCountrySelect.value = code;
                                        const remainder = profile.phone.slice(code.length).replace(/^\s+/, '');
                                        phoneInput.value = '0' + remainder;
                                        matched = true;
                                        break;
                                    }
                                }
                                if (!matched) {
                                    phoneInput.value = profile.phone;
                                }
                            } else {
                                phoneInput.value = profile.phone;
                            }
                        }
                    }
                } catch (e) {
                    DebugLog.log('Could not load profile for prefill:', e.message);
                }

                // Try to load saved addresses
                this.loadSavedAddresses();
            }
        },

        // Load saved addresses for authenticated users
        async loadSavedAddresses() {
            try {
                const response = await API.getAddresses();
                if (response.ok && response.data) {
                    const addresses = Array.isArray(response.data) ? response.data : (response.data.addresses || []);
                    this.savedAddresses = addresses;
                    const defaultAddress = addresses.find(a => a.is_default) || addresses[0];

                    if (defaultAddress) {
                        this.fillAddressFields(defaultAddress);
                    }

                    // Render address picker if multiple addresses
                    if (addresses.length > 1) {
                        this.renderAddressPicker(addresses, defaultAddress);
                    }
                }
            } catch (error) {
                DebugLog.log('Could not load saved addresses:', error.message);
            }
        },

        // Fill shipping form fields from an address object
        fillAddressFields(address) {
            const fields = {
                'first-name': address.first_name || address.recipient_name?.split(' ')[0] || '',
                'last-name': address.last_name || address.recipient_name?.split(' ').slice(1).join(' ') || '',
                'company': address.company || '',
                'address1': address.address_line1 || '',
                'address2': address.address_line2 || '',
                'city': address.city || '',
                'region': address.region?.toLowerCase().replace(/\s+/g, '-') || '',
                'postcode': address.postal_code || ''
            };

            Object.entries(fields).forEach(([id, value]) => {
                const input = document.getElementById(id);
                if (input) {
                    input.value = value;
                }
            });

            // A saved address now carries a REAL delivery_type. It used to carry
            // 'urban' unconditionally — account.js read a radio group that does
            // not exist on the addresses form and fell through to `|| 'urban'`
            // every time (ERR-235), which is why this line used to refuse it.
            // The control exists now, so the value means something.
            if (address.delivery_type) {
                this._setDeliveryType(address.delivery_type);
            }
            // Still let the address text speak: it can upgrade Urban to Rural on
            // an RD token, and it will not override the value above unless the
            // address itself says rural.
            this._applyRuralHint();

            this.updateShippingCost();
        },

        // Render address picker UI
        renderAddressPicker(addresses, selectedAddress) {
            const picker = document.getElementById('saved-addresses-picker');
            if (!picker) return;

            const selectedId = selectedAddress?.id || '';
            const cards = addresses.map(addr => {
                const id = addr.id;
                const isSelected = id === selectedId;
                const name = Security.escapeHtml(
                    addr.recipient_name ||
                    [addr.first_name, addr.last_name].filter(Boolean).join(' ') ||
                    ''
                );
                const line1 = Security.escapeHtml(addr.address_line1 || '');
                const city = Security.escapeHtml(addr.city || '');
                const region = Security.escapeHtml(addr.region || '');
                const postcode = Security.escapeHtml(addr.postal_code || '');
                const defaultBadge = addr.is_default ? ' <span class="address-card__badge">Default</span>' : '';

                return `<label class="address-card${isSelected ? ' address-card--selected' : ''}">
                    <input type="radio" name="saved_address" value="${Security.escapeAttr(id)}"${isSelected ? ' checked' : ''} class="address-card__radio">
                    <div class="address-card__content">
                        <div class="address-card__name">${name}${defaultBadge}</div>
                        <div class="address-card__detail">${line1}</div>
                        <div class="address-card__detail">${city}${region ? ', ' + region : ''} ${postcode}</div>
                    </div>
                </label>`;
            }).join('');

            picker.innerHTML = '<div class="address-picker__label">Saved addresses</div>' + cards;
            picker.style.display = '';

            // Bind radio change events
            picker.querySelectorAll('input[name="saved_address"]').forEach(radio => {
                radio.addEventListener('change', (e) => {
                    this.selectSavedAddress(e.target.value);
                    // Update visual selection
                    picker.querySelectorAll('.address-card').forEach(c => c.classList.remove('address-card--selected'));
                    e.target.closest('.address-card').classList.add('address-card--selected');
                });
            });
        },

        // Select a saved address by ID and fill the form
        selectSavedAddress(addressId) {
            if (!this.savedAddresses) return;
            const address = this.savedAddresses.find(a => String(a.id) === String(addressId));
            if (address) {
                this.fillAddressFields(address);
            }
        },

        // Initialize address autocomplete for shipping and billing address fields.
        // The dropdown/debounce/provider logic lives in the shared
        // AddressAutocomplete module (js/address-autocomplete.js, ERR-096) so
        // checkout and the account addresses modal can't drift.
        initAddressAutocomplete() {
            if (typeof AddressAutocomplete === 'undefined') return;
            const onApply = () => {
                // An autocomplete apply is an address change; it just does not
                // fire `change` on the inputs it fills. Read the RD token here
                // too or a rural address picked from the dropdown reads as urban.
                this._applyRuralHint?.();
                this.updateShippingCost?.();
            };
            AddressAutocomplete.attach('address1', {
                line1: 'address1',
                line2: 'address2',
                city: 'city',
                region: 'region',
                postcode: 'postcode'
            }, { onApply });
            AddressAutocomplete.attach('billing-address1', {
                line1: 'billing-address1',
                line2: 'billing-address2',
                city: 'billing-city',
                region: 'billing-region',
                postcode: 'billing-postcode'
            }, { onApply });
        }
    };

    // Initialize checkout page
    document.addEventListener('DOMContentLoaded', () => {
        CheckoutPage.init();
    });
