    // Order confirmation page
    const ConfirmationPage = {
        orderData: null,
        detectedPaymentMethod: null,
        // Set once per pageload by markConversion(); the cross-reload guard is
        // CONVERSION_KEY in localStorage.
        _conversionFired: false,
        _paymentSucceeded: true,

        async init() {
            // Get order number from URL or sessionStorage
            const urlParams = new URLSearchParams(window.location.search);
            const orderNumber = urlParams.get('order');

            // Handle Stripe redirect params (payment_intent, redirect_status)
            const redirectStatus = urlParams.get('redirect_status');
            // url-secrets.js took payment_intent out of the URL before analytics loaded.
            const paymentIntentId = (typeof UrlSecrets !== 'undefined' && UrlSecrets.get('payment_intent'))
                || urlParams.get('payment_intent');

            // Infer payment method from URL context
            if (paymentIntentId) {
                this.detectedPaymentMethod = 'stripe';
            }
            // ERR-362 — a $0 order paid entirely by points (PaymentPage.createPointsOrder)
            // arrives already `paid`, with no Stripe redirect params.
            const paidByPoints = urlParams.get('paid') === 'points';
            if (paidByPoints) this.detectedPaymentMethod = 'points';

            if (redirectStatus && redirectStatus !== 'succeeded') {
                // Payment failed or is pending after Stripe redirect
                this.showPaymentPendingBanner(redirectStatus === 'failed' ? 'failed' : 'pending');
                // …and it is NOT a completed order. This page renders for a
                // failed 3DS the same as for a paid one, so the conversion
                // signals have to be gated on the redirect status rather than on
                // "we got here". See markConversion().
                this._paymentSucceeded = false;
            }

            // If redirected from Stripe with a successful payment, clear cart
            // Preserve guest session ID — clearCart() removes it, but we need it
            // for the order API call below
            if (redirectStatus === 'succeeded' || paidByPoints) {
                const guestSessionId = typeof API !== 'undefined' ? API.getGuestSessionId() : null;
                try {
                    if (typeof API !== 'undefined') await API.clearCart();
                } catch (e) { /* ignore */ }
                // Restore guest session so the order fetch can authenticate
                if (guestSessionId && typeof API !== 'undefined') {
                    API.setGuestSessionId(guestSessionId);
                }
                if (typeof Cart !== 'undefined') {
                    Cart.items = [];
                    // A pending removal refers to a cart that no longer exists. Leaving
                    // it would fire a DELETE against the shopper's NEXT cart (ERR-136).
                    if (typeof Cart.purgePendingOps === 'function') Cart.purgePendingOps('order completed');
                    document.querySelectorAll('.cart-count, .cart-badge, #cart-count').forEach(el => { el.textContent = '0'; });
                }
                localStorage.removeItem('inkcartridges_cart');
            }

            // Load order data from sessionStorage or localStorage backup
            let storedData = this.loadStoredOrderData(orderNumber);

            // Wait for Auth so API calls include the auth token
            if (typeof Auth !== 'undefined' && Auth.readyPromise) {
                await Auth.readyPromise;
            }

            // Load full order details from API, fall back to sessionStorage data
            if (orderNumber) {
                await this.loadOrderFromAPI(orderNumber, storedData);
            } else if (storedData && storedData.items) {
                // No order number in URL but we have full data from sessionStorage
                this.orderData = this.transformAPIOrder(storedData);
                this.renderOrderDetails();
                this.markConversion();
            }
        },

        /**
         * Record that an order completed — ONE place, for every payment method
         * and every path onto this page.
         *
         * WHY IT LIVES HERE AND NOT ON THE PAYMENT PAGE
         * `checkout_completed` last fired on 2026-03-11. Commit 633d045 (the
         * PayPal SDK rewrite, 2026-03-12 — the very next day) deleted both
         * `CartAnalytics.trackOrderCompleted(...)` calls from payment-page.js
         * while keeping the lines around them, and nothing has emitted the event
         * since: 4 rows in `cart_analytics_events`, for the whole of history.
         * The funnel has had no bottom for five months.
         *
         * It is NOT restored where it was deleted. Both Stripe paths write
         * `lastOrder` and call `stripe.confirmPayment()` immediately after — the
         * order exists, but the payment has not been taken yet, and a 3DS
         * challenge can still fail. An event fired there counts attempts, not
         * orders, which is a worse number than none because it looks plausible.
         * Every successful path — Stripe redirect, Stripe inline, PayPal capture
         * — lands here, so here is the one place that means "it actually
         * happened".
         *
         * THREE GUARDS
         * 1. `_paymentSucceeded` — Stripe sends failed and pending 3DS results
         *    to this same URL with `?redirect_status=`. Those are not orders.
         * 2. `_conversionFired` — one per pageload, because loadOrderFromAPI has
         *    two success paths and the caller should not have to know which ran.
         * 3. CONVERSION_KEY — one per ORDER NUMBER, across reloads and across
         *    the localStorage backup path that deliberately survives a hard
         *    refresh for an hour. A customer who refreshes their receipt (or
         *    leaves the tab open and comes back) must not be counted twice.
         *
         * Guard 3 also closes a live defect in the Google Ads conversion, which
         * previously fired inline in both branches with no dedupe of any kind: a
         * single refresh of this page reported a second purchase of the same
         * order to Google Ads, at full value.
         */
        markConversion() {
            if (this._conversionFired) return false;
            if (!this._paymentSucceeded) return false;
            const order = this.orderData;
            if (!order || !order.orderNumber) return false;

            // One per order number, across reloads. Bounded: keeps the last 20.
            const CONVERSION_KEY = 'ink_conversion_recorded';
            try {
                const seen = JSON.parse(localStorage.getItem(CONVERSION_KEY) || '[]');
                if (Array.isArray(seen) && seen.indexOf(order.orderNumber) !== -1) {
                    this._conversionFired = true;
                    return false;
                }
                const next = (Array.isArray(seen) ? seen : []).concat([order.orderNumber]).slice(-20);
                localStorage.setItem(CONVERSION_KEY, JSON.stringify(next));
            } catch (_) {
                // Storage unavailable (private mode). Fall through and record:
                // the per-pageload guard still holds, and under-counting a
                // conversion is worse than a duplicate we cannot prevent.
            }
            this._conversionFired = true;

            // Google Ads purchase conversion, now with the SKUs bought (ERR-302):
            // the conversion carries them for reporting, and the label-less
            // `purchase` below is what fills the "Past buyers" audience.
            const adsItems = typeof AdsRemarketing !== 'undefined' ? AdsRemarketing.items(order.items) : [];
            // ERR-362 — a $0 points-paid order is an order, not a sale: no money
            // changed hands, so no ad platform hears "purchase" (the backend
            // skips the GA4 purchase and the Ads upload for it too). The
            // first-party funnel below still records the completed order.
            // A test order (is_test_order / testMode, CLAUDE.md 14.1) is not a sale
            // either: the backend already withholds it from GA4 and the Ads upload.
            const paidNothing = Number(order.total) === 0
                || order.is_test_order === true || !!order.testMode
                || (order.paymentMethod || this.detectedPaymentMethod) === 'points';
            if (!paidNothing && typeof gtag === 'function') {
                const conversion = {
                    send_to: 'AW-18032498762/W1laCPGzpJQcEMqwyJZD',
                    value: order.total,
                    currency: 'NZD',
                    transaction_id: order.orderNumber
                };
                if (adsItems.length) conversion.items = adsItems;
                gtag('event', 'conversion', conversion);
            }
            if (!paidNothing && typeof AdsRemarketing !== 'undefined') AdsRemarketing.event('purchase', order.items);

            // Microsoft Advertising purchase conversion (UET).
            //
            // Deliberately the line after its Google twin, inside the SAME
            // guards, fed from the SAME `order` object. Both ad accounts are
            // therefore bidding on the same number by construction — a second
            // call site would have to reimplement `_paymentSucceeded`, the
            // per-pageload latch and the per-order-number localStorage key, and
            // the first refresh of a receipt would tell the two platforms
            // different stories with nothing to reconcile them.
            //
            // Unlike GA4 (which refuses a browser purchase because the server
            // already posts one via the Measurement Protocol), NOTHING posts to
            // Microsoft server-side. This is the only path revenue has to that
            // account. See the UET block in gtag.js for why that is not a
            // loophole in the double-count rule.
            if (!paidNothing && typeof UetTag !== 'undefined') {
                UetTag.purchase({
                    total: order.total,
                    orderNumber: order.orderNumber
                });
            }

            // Meta Pixel purchase: same guards, eventID = order number (CAPI dedup).
            // Skips test orders itself.
            if (!paidNothing && typeof MetaPixel !== 'undefined') MetaPixel.purchase(order);

            // First-party funnel bottom — `checkout_completed` in
            // cart_analytics_events. order-confirmation.html did not load
            // cart-analytics.js before this change, so a call here would have
            // been a silent no-op; the enrolment test now makes that impossible
            // to reintroduce.
            if (typeof CartAnalytics !== 'undefined') {
                CartAnalytics.trackOrderCompleted({
                    order_number: order.orderNumber,
                    total: order.total,
                    items: order.items || []
                });
            }
            return true;
        },

        /**
         * Load stored order data from sessionStorage (primary) or localStorage backup.
         * Saves to localStorage on first load so hard refreshes still show data.
         */
        loadStoredOrderData(orderNumber) {
            let storedData = null;
            const STORAGE_KEY = 'ink_order_confirmation';

            // Try sessionStorage first (set by payment page)
            const sessionRaw = sessionStorage.getItem('lastOrder');
            if (sessionRaw) {
                try {
                    storedData = JSON.parse(sessionRaw);
                    // Back up to localStorage so hard refresh works
                    localStorage.setItem(STORAGE_KEY, JSON.stringify({
                        data: storedData,
                        expires: Date.now() + (60 * 60 * 1000) // 1 hour TTL
                    }));
                } catch (e) {
                    DebugLog.error('Failed to parse stored order:', e);
                }
            }

            // Fall back to localStorage backup
            if (!storedData && orderNumber) {
                try {
                    const backupRaw = localStorage.getItem(STORAGE_KEY);
                    if (backupRaw) {
                        const backup = JSON.parse(backupRaw);
                        if (backup.expires > Date.now() && backup.data?.order_number === orderNumber) {
                            storedData = backup.data;
                        } else {
                            localStorage.removeItem(STORAGE_KEY);
                        }
                    }
                } catch (e) { /* ignore */ }
            }

            // Pre-fill visible fields immediately
            if (storedData) {
                if (storedData.email) {
                    const emailEl = document.getElementById('confirmation-email');
                    if (emailEl) emailEl.textContent = storedData.email;
                }
                if (storedData.order_number) {
                    const orderNumEl = document.getElementById('order-number');
                    if (orderNumEl) orderNumEl.textContent = `#${storedData.order_number}`;
                }
                if (storedData.payment_method) {
                    this.detectedPaymentMethod = storedData.payment_method;
                }
            }

            return storedData;
        },

        async loadOrderFromAPI(orderNumber, storedData) {
            try {
                const response = await API.getOrder(orderNumber);
                if (response.ok && response.data) {
                    this.orderData = this.transformAPIOrder(response.data);
                    this.renderOrderDetails();
                    this.markConversion();
                    return;
                }
            } catch (error) {
                DebugLog.warn('API order fetch failed, using stored data:', error.message);
            }

            // API failed — use sessionStorage data if available
            if (storedData && storedData.items && storedData.items.length > 0) {
                this.orderData = this.transformAPIOrder(storedData);
                this.renderOrderDetails();
                this.markConversion();
            } else {
                this.showFallback(orderNumber);
            }
        },

        showFallback(orderNumber) {
            const orderNumEl = document.getElementById('order-number');
            if (orderNumEl) orderNumEl.textContent = `#${orderNumber}`;

            // Clear loading states so they don't mislead
            const paymentEl = document.getElementById('payment-method');
            if (paymentEl) paymentEl.textContent = '--';
            const totalEl = document.getElementById('order-total');
            if (totalEl) totalEl.textContent = '--';
            const shippingMethodEl = document.getElementById('shipping-method');
            if (shippingMethodEl) shippingMethodEl.textContent = '--';
            const dateEl = document.getElementById('order-date');
            if (dateEl) dateEl.textContent = new Date().toLocaleDateString('en-NZ', { day: 'numeric', month: 'long', year: 'numeric' });
            const addressEl = document.getElementById('shipping-address');
            if (addressEl) addressEl.innerHTML = '<span class="text-muted">Details will be in your confirmation email</span>';
            const itemsList = document.getElementById('order-items');
            if (itemsList) itemsList.innerHTML = '<li class="confirmation-item--fallback"><p>Order details will be in your confirmation email.</p></li>';
            const subtotalEl = document.getElementById('totals-subtotal');
            if (subtotalEl) subtotalEl.textContent = '--';
            const shippingCostEl = document.getElementById('totals-shipping');
            if (shippingCostEl) shippingCostEl.textContent = '--';
            const totalPaidEl = document.getElementById('totals-total');
            if (totalPaidEl) totalPaidEl.textContent = '--';
        },

        transformAPIOrder(apiOrder) {
            // Every money figure comes from the shared normaliser so this page,
            // /account/order-detail and the receipt PDF read the payload the same
            // way. `null` here means NOT REPORTED and must never become 0.
            const money = (typeof OrderTotals !== 'undefined')
                ? OrderTotals.normalise(apiOrder)
                : {
                    loyaltyDiscount: null, loyaltyPoints: null, b2bDiscount: null,
                    b2bMeta: null, otherDiscount: null, couponCode: null, pointsEarned: null
                };

            // Build shipping address from flat fields (backend returns shipping_recipient_name, etc.)
            const shippingAddress = apiOrder.shipping_address || {
                recipient_name: apiOrder.shipping_recipient_name || '',
                phone: apiOrder.shipping_phone || '',
                address_line1: apiOrder.shipping_address_line1 || '',
                address_line2: apiOrder.shipping_address_line2 || '',
                city: apiOrder.shipping_city || '',
                region: apiOrder.shipping_region || '',
                postal_code: apiOrder.shipping_postal_code || '',
                country: apiOrder.shipping_country || 'NZ'
            };

            return {
                orderNumber: apiOrder.order_number || apiOrder.id,
                is_test_order: !!apiOrder.is_test_order,
                email: apiOrder.email || apiOrder.customer_email || apiOrder.guest_email,
                total: apiOrder.total,
                subtotal: apiOrder.subtotal,
                gstAmount: apiOrder.gst_amount || 0,
                shipping: apiOrder.shipping_tier || apiOrder.shipping_method || 'Standard Shipping',
                deliveryZone: apiOrder.delivery_zone || null,
                estimatedDelivery: apiOrder.estimated_delivery || null,
                shippingCost: apiOrder.shipping_fee || apiOrder.shipping_cost || 0,
                items: (apiOrder.order_items || apiOrder.items || []).map(item => ({
                    name: item.product?.name || item.product_name || item.name,
                    sku: item.product?.sku || item.product_sku || item.sku,
                    quantity: item.quantity,
                    price: item.unit_price || item.price,
                    image_url: typeof storageUrl === 'function' ? storageUrl(item.product?.image_url || item.image_url) : (item.product?.image_url || item.image_url || null),
                    brand: item.product?.brand?.name || item.brand || null,
                    // BF-040 (ERR-286): the line's SALE-TIME snapshot first, then
                    // the product's current source, through the one vocabulary.
                    // Unknown stays null ⇒ no badge; a name never decides it.
                    source: (typeof BrandSource !== 'undefined')
                        ? BrandSource.of({ source: item.source, product: item.product })
                        : null
                })),
                shippingAddress: shippingAddress,
                status: apiOrder.status,
                paymentMethod: apiOrder.payment_method,
                createdAt: apiOrder.created_at,
                customerNotes: apiOrder.customer_notes || null,
                // Tracking-on-demand (May 2026): trackingNumber intentionally NOT
                // surfaced here — the confirmation page must not leak the carrier
                // number ahead of an explicit /track-order request. Pinned by
                // tests/tracking-on-demand-may2026.test.js.
                invoiceNumber: apiOrder.invoice?.invoice_number || null,
                invoiceDate: apiOrder.invoice?.invoice_date || null,
                googleCustomerReviews: apiOrder.google_customer_reviews || null,
                // ERR-296 (turnaround doc #11). Tri-state: true / false as sent,
                // null when the key is ABSENT (an older payload, or the offline
                // sessionStorage copy) — absence is "not reported", never "no".
                businessAccountOffer: Object.prototype.hasOwnProperty.call(apiOrder, 'business_account_offer')
                    ? apiOrder.business_account_offer === true
                    : null,
                // FE master checklist 2026-10-05 item 13. Tri-state as sent:
                // undefined = key ABSENT (older payload / offline copy), null =
                // the backend says there is no offer, else the offer object.
                // Only nextOrderLine() decides whether it is printable.
                nextOrderOffer: Object.prototype.hasOwnProperty.call(apiOrder, 'next_order_offer')
                    ? apiOrder.next_order_offer
                    : undefined,
                // Checklist item 38 (ERR-372). Tri-state: undefined = key ABSENT
                // (offline sessionStorage copy, older payload) — NOT "never
                // asked"; null = the buyer has not said yes; else the time they
                // did (checkout box or an email button). Only null shows the card.
                reminderConsentAt: Object.prototype.hasOwnProperty.call(apiOrder, 'reminder_consent_at')
                    ? apiOrder.reminder_consent_at
                    : undefined,
                // Money is normalised by the ONE shared helper (js/order-totals.js)
                // rather than by hand-rolled `?? 0` chains here — see DEC-006.
                // Those chains collapsed UNKNOWN into 0, which is how the points
                // estimate came to treat unreported shipping as free shipping and
                // overstate every figure it produced (ERR-127).
                //
                // renderTotals() re-normalises from this object rather than
                // trusting these fields, so the offline sessionStorage path gets
                // the identical treatment. They are kept on the transform output
                // because analytics and the header total read them.
                loyaltyDiscount: money.loyaltyDiscount,
                loyaltyPoints: money.loyaltyPoints,
                b2bDiscount: money.b2bDiscount,
                b2bMeta: money.b2bMeta,
                saleDiscount: money.saleDiscount,
                otherDiscount: money.otherDiscount,
                couponCode: money.couponCode,
                pointsEarned: money.pointsEarned
            };
        },

        renderOrderDetails() {
            if (!this.orderData) return;

            const order = this.orderData;

            // Show test mode banner if applicable (support both formats)
            if (order.testMode || order.is_test_order) {
                this.showTestModeBanner();
            }

            // Show payment pending/failed banner if order is not paid
            if (order.status && order.status !== 'paid' && order.status !== 'processing' && order.status !== 'shipped' && order.status !== 'delivered') {
                this.showPaymentPendingBanner(order.status);
            }

            // Order number (support both formats)
            const orderNumEl = document.getElementById('order-number');
            if (orderNumEl) {
                orderNumEl.textContent = `#${order.orderNumber || order.order_number}`;
            }

            // Invoice number (if available)
            const invoiceNumber = order.invoiceNumber || order.invoice_number;
            if (invoiceNumber) {
                const invoiceRowEl = document.getElementById('invoice-row');
                const invoiceNumEl = document.getElementById('invoice-number');
                if (invoiceRowEl) invoiceRowEl.style.display = '';
                if (invoiceNumEl) invoiceNumEl.textContent = invoiceNumber;
            }

            // Email
            const emailEl = document.getElementById('confirmation-email');
            if (emailEl && order.email) {
                emailEl.textContent = order.email;
            }

            // Order date (support both formats)
            const dateEl = document.getElementById('order-date');
            if (dateEl) {
                const dateValue = order.createdAt || order.created_at;
                const date = dateValue ? new Date(dateValue) : new Date();
                dateEl.textContent = date.toLocaleDateString('en-NZ', {
                    day: 'numeric',
                    month: 'long',
                    year: 'numeric'
                });
            }

            // Payment method (support both formats, fall back to detected method from URL)
            const paymentEl = document.getElementById('payment-method');
            const paymentMethod = order.paymentMethod || order.payment_method || this.detectedPaymentMethod;
            if (paymentEl && paymentMethod) {
                const paymentLabels = {
                    'stripe': 'Credit/Debit Card',
                    'card': 'Credit/Debit Card',
                    'paypal': 'PayPal',
                    'net30': 'Net 30 Invoice',
                    'points': 'Loyalty points'
                };
                paymentEl.textContent = paymentLabels[paymentMethod] || paymentMethod;
            }

            // Order total
            const totalEl = document.getElementById('order-total');
            // `!= null`, not truthiness: a points-paid order totals $0.00 (ERR-362).
            if (totalEl && order.total != null && Number.isFinite(parseFloat(order.total))) {
                totalEl.textContent = `$${parseFloat(order.total).toFixed(2)} NZD`;
            }

            // Shipping address (support both formats)
            const addressEl = document.getElementById('shipping-address');
            const addr = order.shippingAddress || order.shipping_address;
            if (addressEl) {
                if (addr && Object.keys(addr).length > 0) {
                    const name = addr.firstName && addr.lastName
                        ? `${addr.firstName} ${addr.lastName}`
                        : (addr.first_name && addr.last_name ? `${addr.first_name} ${addr.last_name}` : addr.recipient_name || '');

                    const parts = [
                        name ? `<strong>${name}</strong>` : '',
                        addr.company,
                        addr.address1 || addr.address_line1,
                        addr.address2 || addr.address_line2,
                        addr.city,
                        `${this.formatRegion(addr.region)} ${addr.postcode || addr.postal_code || ''}`.trim(),
                        'New Zealand'
                    ].filter(Boolean);

                    if (parts.length > 1) {
                        addressEl.innerHTML = parts.join('<br>');
                    } else {
                        addressEl.innerHTML = '<span class="text-muted">Address details not available</span>';
                    }
                } else {
                    addressEl.innerHTML = '<span class="text-muted">Address details not available</span>';
                }
            }

            // Shipping method — format shipping_tier + delivery_zone into readable label
            const shippingMethodEl = document.getElementById('shipping-method');
            if (shippingMethodEl && order.shipping) {
                const tierLabels = {
                    'urban': 'Urban Delivery',
                    'rural': 'Rural Delivery',
                    'overnight': 'Overnight Express',
                    'express': 'Express Delivery',
                    'standard': 'Standard Delivery'
                };
                const tierLabel = tierLabels[order.shipping.toLowerCase()] || order.shipping;
                const zoneLabel = order.deliveryZone
                    ? ` — ${order.deliveryZone.charAt(0).toUpperCase() + order.deliveryZone.slice(1)}`
                    : '';
                shippingMethodEl.textContent = tierLabel + zoneLabel;
            }

            // Tracking-on-demand (May 2026): the visible "Estimated Delivery"
            // row on the confirmation page was removed (the #estimated-delivery
            // <span> no longer ships in the HTML). Customers request tracking
            // via /track-order once dispatched. The estimated-delivery date is
            // still computed in getEstimatedDeliveryDate() for the Google
            // Customer Reviews opt-in (Google data feed only — not customer UI).
            // Pinned by tests/tracking-on-demand-may2026.test.js.

            // Order items
            if (order.items && order.items.length > 0) {
                this.renderOrderItems(order.items);
            }

            // Update totals
            this.renderTotals(order);

            // Google Customer Reviews opt-in
            this.renderGoogleReviewsOptIn(order);

            // The one reorder-reminder ask (item 38).
            this.renderReminderCard(order);

            // Only an explicit `true` shows the card (see transformAPIOrder).
            const bizOffer = document.getElementById('business-account-offer');
            if (bizOffer) bizOffer.hidden = order.businessAccountOffer !== true;

            // The order (and its email) can land after Auth has already said
            // "guest" — renderAccountForm is idempotent, so ask again here.
            if (typeof Auth !== 'undefined' && Auth.readyPromise) {
                // The points line and next_order_offer need the ORDER (its earned
                // row, its offer); the DOMContentLoaded call usually runs before
                // the order lands and printed the no-number sentence.
                Auth.readyPromise.then(() => {
                    if (Auth.isAuthenticated()) return;
                    this.renderAccountForm();
                    this.renderGuestPointsLine();
                });
            }
        },

        /**
         * "Remind me when it's time to reorder" — one click, on the page every
         * buyer reads right after paying (checklist item 38, owner 2026-10-15:
         * retention). A one-time buyer may only get a reorder reminder after
         * saying yes (NZ spam law); 0 of 20 paid orders since 7 Oct ticked the
         * checkout box and the email button had never been pressed.
         *
         * Shown ONLY when the server says `reminder_consent_at === null` (an
         * absent key is not "never asked") and the order is not cancelled /
         * failed. Same card for guests and signed-in buyers: the POST carries
         * the same authority as GET /api/orders/:n (Bearer, else X-Guest-Session,
         * both from API.request). Consent is recorded ONLY on the press; nothing
         * is pre-selected. One ask only: the "Set a Reminder" printer card is
         * suppressed while this one is on the page (_reminderAsked).
         */
        renderReminderCard(order) {
            const card = document.getElementById('reminder-consent-card');
            if (!card) return;
            const status = String((order && order.status) || '').toLowerCase();
            const eligible = !!order && order.reminderConsentAt === null && !!order.orderNumber
                && !['cancelled', 'canceled', 'failed', 'refunded'].includes(status);
            card.hidden = !eligible;
            if (!eligible) return;
            this._reminderAsked = true;
            const savePrinter = document.getElementById('save-printer-prompt');
            if (savePrinter) savePrinter.hidden = true;
            const btn = document.getElementById('reminder-consent-btn');
            const statusEl = document.getElementById('reminder-consent-status');
            if (!btn || btn.dataset.bound === '1') return;
            btn.dataset.bound = '1';
            btn.addEventListener('click', async () => {
                if (btn.disabled) return;
                btn.disabled = true;
                if (statusEl) { statusEl.hidden = true; statusEl.textContent = ''; }
                let res = null;
                try { res = await API.setReminderConsent(order.orderNumber); } catch (_) { res = null; }
                if (res && res.ok && res.data && res.data.reminder_consent === true) {
                    const email = await this._supportEmail();
                    const done = document.createElement('p');
                    done.className = 'confirmation-card__done';
                    done.setAttribute('role', 'status');
                    done.textContent = this.reminderOutcome(res.data, email);
                    card.innerHTML = '';
                    card.appendChild(done);
                    card.dataset.reminder = res.data.delivery_blocked ? `blocked-${res.data.delivery_blocked}` : 'done';
                    return;
                }
                btn.disabled = false;
                if (statusEl) {
                    statusEl.textContent = "Sorry, that didn't save. Please try again.";
                    statusEl.hidden = false;
                }
                card.dataset.reminder = 'error';
            });
        },

        /**
         * The line that replaces the card after a 200 — the backend's outcome
         * words (checklist item 38, matching the email button). PURE.
         * @param {{reminders_resumed?: boolean, delivery_blocked?: string|null}} data
         * @param {string} email  contact.support_email
         */
        reminderOutcome(data, email) {
            const d = data || {};
            switch (d.delivery_blocked) {
                case 'bounced':
                    return `We've noted your request, but emails to this address have been bouncing, so reminders can't reach you. Contact us at ${email} to update your email address.`;
                case 'unsubscribed':
                    return `We've noted your request, but this address is unsubscribed from our emails, so we can't send reminders. To get them, contact us at ${email} and we'll switch emails back on.`;
                case 'recommendations_off':
                    return "We've noted your request, but product recommendation emails are switched off in your account, and reorder reminders follow that setting. Turn them back on under email preferences in your account.";
                default:
                    return d.reminders_resumed === true
                        ? "Done. Reorder reminders are back on. We'll email you around when they should run low, and once more a week later if you haven't reordered."
                        : "Done. We'll email you around when they should run low, and once more a week later if you haven't reordered.";
            }
        },

        /** `contact.support_email` from /api/site/trust; LegalConfig only if that read fails. */
        async _supportEmail() {
            try {
                const data = (typeof TrustStats !== 'undefined') ? await TrustStats.raw() : null;
                const e = data && data.contact && typeof data.contact.support_email === 'string' ? data.contact.support_email.trim() : '';
                if (e) return e;
            } catch (_) { /* fall through */ }
            return (typeof LegalConfig !== 'undefined' && LegalConfig.email) || 'support@inkcartridges.co.nz';
        },

        renderGoogleReviewsOptIn(order) {
            if (!order || !order.email || !order.orderNumber) return;

            // Prefer backend-provided google_customer_reviews data
            const gcr = order.googleCustomerReviews;
            const data = gcr ? {
                merchant_id: gcr.merchant_id || "5748243992",
                order_id: gcr.order_id || String(order.orderNumber),
                email: gcr.email || order.email,
                delivery_country: gcr.delivery_country || 'NZ',
                estimated_delivery_date: gcr.estimated_delivery_date || this.getEstimatedDeliveryDate(order.shipping),
                products: gcr.products
            } : {
                merchant_id: "5748243992",
                order_id: String(order.orderNumber),
                email: order.email,
                delivery_country: 'NZ',
                estimated_delivery_date: this.getEstimatedDeliveryDate(order.shipping)
            };

            // Remove undefined keys (products may not exist in fallback)
            Object.keys(data).forEach(k => data[k] === undefined && delete data[k]);

            // Store for renderOptIn callback (fires when platform.js loads)
            window._googleReviewsOptInData = data;

            // platform.js may already have loaded (renderOptIn ran before this
            // data existed): hand over to footer.js's gated renderer. Never call
            // gapi.surveyoptin.render here — that skipped the consent check
            // (ERR-227) and, before surveyoptin was loaded, rendered nothing.
            if (typeof window.__gcrRenderSurvey === 'function') {
                window.__gcrRenderSurvey();
            }
        },

        getEstimatedDeliveryDate(shippingMethod) {
            const shipping = (shippingMethod || '').toLowerCase();
            let businessDays;
            if (shipping.includes('overnight')) {
                businessDays = 1;
            } else if (shipping.includes('express')) {
                businessDays = 2;
            } else {
                businessDays = 5;
            }

            const date = new Date();
            let added = 0;
            while (added < businessDays) {
                date.setDate(date.getDate() + 1);
                const day = date.getDay();
                if (day !== 0 && day !== 6) added++;
            }
            return date.toISOString().split('T')[0];
        },

        // Uses ProductColors from utils.js for color lookups.
        //
        // Genuine-no-color-tile invariant: when image_url is missing, only
        // compatible items may show the colored tile. Genuine items fall
        // through to the neutral placeholder. The new genuine packs (HP,
        // Lexmark, OKI, Canon) ship with image_url=NULL until composite
        // images are generated; without this gate they would render a
        // striped gradient that misreads as a third-party product on the
        // confirmation page.
        getItemImageHtml(item) {
            const isCompatibleItem = item.source === 'compatible'
                || ((typeof Cart !== 'undefined' && Cart._isCompatible) ? Cart._isCompatible(item) : false);
            const rawColorStyle = typeof ProductColors !== 'undefined' ? ProductColors.getProductStyle(item) : null;
            const colorStyle = isCompatibleItem ? rawColorStyle : null;
            // Stale-swatch fallback — drop the per-SKU placeholder so admin
            // color edits flow through. See utils.js
            // ProductColors.isPlaceholderSwatchImage.
            const swatchStale = typeof ProductColors !== 'undefined' && ProductColors.isPlaceholderSwatchImage(item.image_url) && colorStyle;

            // escAttr() provided by utils.js
            if (item.image_url && !swatchStale) {
                if (colorStyle) {
                    return `<img src="${escAttr(item.image_url)}" alt="${escAttr(item.name)}" loading="lazy"
                                data-fallback="color-block">
                            <div class="confirmation-item__color-block" style="display: none; ${colorStyle} width: 100%; height: 100%; border-radius: 6px;"></div>`;
                } else {
                    // ERR-301: a genuine image that fails falls back to the GENUINE tile.
                    const fallbackTile = typeof BrandSource !== 'undefined' ? BrandSource.tile(item, { cls: 'genuine-tile--sm', hidden: true }) : '';
                    return `<img src="${escAttr(item.image_url)}" alt="${escAttr(item.name)}" loading="lazy" data-fallback="placeholder-svg">${fallbackTile}`;
                }
            } else if (colorStyle) {
                return `<div class="confirmation-item__color-block" style="${colorStyle} width: 100%; height: 100%; border-radius: 6px;"></div>`;
            } else {
                // ERR-301: a genuine line with no photo shows the GENUINE brand tile.
                return (typeof BrandSource !== 'undefined' && BrandSource.tile(item, { cls: 'genuine-tile--sm' }))
                    || this.getPlaceholderSvg();
            }
        },

        renderOrderItems(items) {
            const itemsList = document.getElementById('order-items');
            if (!itemsList) return;

            itemsList.innerHTML = items.map(item => {
                // Create image HTML - use actual product image, color block, or placeholder
                const imageHtml = this.getItemImageHtml(item);

                // Build meta info
                const metaParts = [];
                if (item.sku) metaParts.push(`<span>SKU: ${esc(item.sku)}</span>`);
                if (item.brand) metaParts.push(`<span>${esc(item.brand)}</span>`);
                // Only a PROVEN source gets a badge (ERR-157). The old
                // `item.source === 'genuine' ? … : 'Compatible'` labelled ANY
                // other non-empty value "Compatible" — a binary default.
                if (item.source === 'genuine') metaParts.push('<span class="badge badge--primary">Genuine</span>');
                else if (item.source === 'compatible') metaParts.push('<span class="badge badge--secondary">Compatible</span>');

                return `
                    <li class="confirmation-item">
                        <div class="confirmation-item__image">
                            ${imageHtml}
                        </div>
                        <div class="confirmation-item__details">
                            <h3 class="confirmation-item__title">${esc(item.name)}</h3>
                            <p class="confirmation-item__meta">${metaParts.join(' ') || 'N/A'}</p>
                        </div>
                        <div class="confirmation-item__quantity">Qty: ${item.quantity}</div>
                        <div class="confirmation-item__price">$${(item.price * item.quantity).toFixed(2)}</div>
                    </li>
                `;
            }).join('');

            // Bind image fallback handlers
            itemsList.querySelectorAll('img[data-fallback]').forEach(img => {
                img.addEventListener('error', function() {
                    if (this.dataset.fallback === 'color-block') {
                        this.style.display = 'none';
                        const sibling = this.nextElementSibling;
                        if (sibling) sibling.style.display = 'flex';
                    } else if (this.dataset.fallback === 'placeholder-svg') {
                        this.removeAttribute('data-fallback');
                        if (typeof BrandSource !== 'undefined' && BrandSource.revealTile(this)) return;
                        this.parentElement.innerHTML = ConfirmationPage.getPlaceholderSvg();
                    }
                }, { once: true });
            });
        },

        getPlaceholderSvg() {
            return `<svg width="60" height="60" viewBox="0 0 60 60" fill="none" aria-hidden="true">
                <rect width="60" height="60" rx="8" fill="#F3F4F6"/>
                <rect x="20" y="10" width="20" height="40" rx="3" stroke="#9CA3AF" stroke-width="2" fill="none"/>
                <rect x="25" y="35" width="10" height="10" fill="#9CA3AF"/>
            </svg>`;
        },

        /**
         * The money block.
         *
         * Every figure comes from OrderTotals.rows() (js/order-totals.js) — the
         * SAME array /account/order-detail and the receipt PDF walk, so the three
         * surfaces cannot drift apart (DEC-006). Nothing here computes a number.
         *
         * The old version derived a subtotal from line items when the backend
         * omitted one, defaulted unknown shipping to 0, and reimplemented the
         * backend's points-earn rule inline — all three are gone.
         */
        /**
         * The guest's points, told to the guest (conversion handoff 2026-09-23
         * §4.2; worded per FE master checklist 2026-10-05 item 13 — see
         * guestPointsText). True since 2026-09-23: the backend credits past guest
         * orders on first sign-in (POST /api/account/sync → `retro`). Also prints
         * next_order_offer under it when the order carries a usable one.
         *
         * N is the SAME figure the totals block shows — the backend's exact earn
         * when reported, else OrderTotals' marked estimate ("about N") — never a
         * third computation. No figure ⇒ the sentence without a number. The
         * welcome bonus comes only from /api/site/value-props; unavailable ⇒ the
         * clause is omitted, not defaulted.
         */
        async renderGuestPointsLine() {
            const el = document.getElementById('create-account-points');
            if (!el) return;
            let welcome = null;
            if (typeof ValueProps !== 'undefined') {
                const vp = await ValueProps.load();
                const loyalty = vp.ok ? ValueProps.loyalty(vp.data) : null;
                if (loyalty && loyalty.welcomeBonus) welcome = loyalty.welcomeBonus;
            }
            // Read AFTER the await: the order may have landed meanwhile.
            const row = this._earnedRow;
            el.textContent = this.guestPointsText(row, welcome);
            el.hidden = false;

            const offerEl = document.getElementById('create-account-offer');
            if (offerEl) {
                const line = this.nextOrderLine(this.orderData && this.orderData.nextOrderOffer);
                offerEl.textContent = line;
                offerEl.hidden = !line;
            }
        },

        /**
         * The benefits sentence (FE master checklist item 13): "You get {N} points
         * for this order plus {W} welcome points." N is the backend's earned row
         * (OrderTotals: exact, else its marked estimate on goods excluding
         * shipping — never a third computation here). W is the live welcome
         * bonus. Either missing ⇒ its clause is dropped, never defaulted.
         * @param {{amount:number, note?:string}|null} row  OrderTotals 'earned' row
         * @param {number|null} welcome
         */
        guestPointsText(row, welcome) {
            const fmt = (n) => (typeof OrderTotals !== 'undefined' && OrderTotals.formatPoints)
                ? OrderTotals.formatPoints(n) : Number(n).toLocaleString('en-NZ');
            const n = row && row.amount > 0 ? `${row.note ? 'about ' : ''}${fmt(row.amount)}` : null;
            const w = Number.isInteger(welcome) && welcome > 0 ? fmt(welcome) : null;
            if (n && w) return `You get ${n} points for this order plus ${w} welcome points.`;
            if (n) return `You get ${n} points for this order.`;
            if (w) return `You get ${w} welcome points, and this order's points are added when you first sign in.`;
            return "This order's points are added to your account when you first sign in.";
        },

        /**
         * "Your next order by 19 October earns 150 bonus points ($1.50)." from
         * GET /api/orders/:orderNumber `next_order_offer` ({points, dollars, by,
         * guest}). '' — print nothing — when the offer is null, ABSENT, or any
         * part of it is unusable: a half-formed promise is worse than none.
         */
        nextOrderLine(offer) {
            if (!offer || typeof offer !== 'object') return '';
            const points = Number(offer.points);
            const dollars = Number(offer.dollars);
            if (!Number.isInteger(points) || points <= 0 || !Number.isFinite(dollars) || dollars < 0) return '';
            const by = new Date(typeof offer.by === 'string' ? offer.by : NaN);
            if (Number.isNaN(by.getTime())) return '';
            const date = by.toLocaleDateString('en-NZ', { day: 'numeric', month: 'long', timeZone: 'Pacific/Auckland' });
            const money = dollars.toLocaleString('en-NZ', { style: 'currency', currency: 'NZD', minimumFractionDigits: 2 });
            return `Your next order by ${date} earns ${points.toLocaleString('en-NZ')} bonus points (${money}).`;
        },

        /**
         * The one-field account form on the guest card (ERR-296, turnaround doc
         * #14). The order already holds the email; a password is all that is
         * missing. Supabase sends the verify link; on first sign-in
         * POST /api/account/sync attaches this and every earlier guest order and
         * its points (auth.js SIGNED_IN).
         *
         * No email on the order ⇒ the form stays hidden and the full register
         * link is the only way in — we never ask for an email we would have to
         * trust the guest to retype identically.
         */
        renderAccountForm() {
            const form = document.getElementById('confirmation-account-form');
            const email = this._orderEmail;
            if (!form || !email || typeof Auth === 'undefined' || typeof Auth.signUp !== 'function') return;
            const emailEl = document.getElementById('confirmation-account-email');
            if (emailEl) emailEl.value = email;
            form.hidden = false;
            if (form.dataset.bound === '1') return;
            form.dataset.bound = '1';
            const status = document.getElementById('confirmation-account-status');
            const pw = document.getElementById('confirmation-account-password');
            const terms = document.getElementById('confirmation-account-terms');
            const btn = form.querySelector('button[type="submit"]');
            const say = (text, isError) => {
                status.textContent = text;
                status.classList.toggle('is-error', !!isError);
            };
            form.addEventListener('submit', async (e) => {
                e.preventDefault();
                const result = ConfirmationPage.accountFormError(pw.value, terms.checked);
                if (result) { say(result, true); (result.includes('agree') ? terms : pw).focus(); return; }
                btn.disabled = true;
                say('Creating your account…', false);
                const name = (this.orderData && this.orderData.shippingAddress && this.orderData.shippingAddress.recipient_name) || '';
                let outcome;
                try {
                    const { data, error } = await Auth.signUp(email, pw.value, name ? { full_name: name } : undefined);
                    outcome = ConfirmationPage.signUpOutcome(data, error);
                } catch (err) {
                    outcome = { ok: false, message: 'We could not create your account just now. Please try the full sign-up form.' };
                }
                if (outcome.ok) {
                    form.innerHTML = `<p class="confirmation-account-form__done" role="status">Check your inbox at <strong>${Security.escapeHtml(email)}</strong> and click the link to finish. This order, any earlier guest orders and their points are added when you first sign in.</p>`;
                    return;
                }
                btn.disabled = false;
                say(outcome.message, true);
                if (outcome.exists) {
                    status.insertAdjacentHTML('beforeend', ' <a href="/account/login">Sign in</a>');
                }
            });
        },

        /** Client-side checks, the same two the register form makes. '' = fine. */
        accountFormError(password, termsChecked) {
            if (!password || password.length < 8) return 'Password must be at least 8 characters.';
            if (!termsChecked) return 'Please agree to the Terms & Conditions and Privacy Policy.';
            return '';
        },

        /**
         * Supabase's signUp answer, read the way login-page.js reads it. An EXISTING
         * email comes back as a fake success with `identities: []` — treating that
         * as success would tell a customer to check an inbox that gets nothing.
         */
        signUpOutcome(data, error) {
            const exists = 'An account with this email already exists.';
            if (error) {
                const msg = String(error.message || '');
                if (/already (been )?registered/i.test(msg)) return { ok: false, exists: true, message: exists };
                return { ok: false, message: msg || 'Registration failed. Please try again.' };
            }
            if (data && data.user && Array.isArray(data.user.identities) && data.user.identities.length === 0) {
                return { ok: false, exists: true, message: exists };
            }
            if (!data || !data.user) return { ok: false, message: 'Registration failed. Please try again.' };
            return { ok: true };
        },

        renderTotals(order) {
            if (typeof OrderTotals === 'undefined') {
                DebugLog.error('order-totals.js missing — cannot render order totals');
                return;
            }

            const t = OrderTotals.normalise(order);

            // Consistency gate (the ERR-113 habit): the customer always sees the
            // backend's figures verbatim, but if they cannot foot we say so in the
            // console rather than letting the mismatch sit silently on screen.
            if (t.footing.checkable && !t.footing.reconciles) {
                DebugLog.warn(
                    `order ${t.orderNumber}: totals do not foot — ` +
                    `expected ${t.footing.expected}, backend total ${t.total} (delta ${t.footing.delta})`
                );
            }

            const byKey = {};
            OrderTotals.rows(t).forEach((r) => { byKey[r.key] = r; });
            // Kept for the guest account card (guestPointsLine), which renders
            // later, once Auth has said this visitor is a guest.
            this._earnedRow = byKey.earned || null;
            this._orderEmail = order && order.email ? String(order.email) : '';

            const setText = (id, value) => {
                const el = document.getElementById(id);
                if (el) el.textContent = value;
            };
            /** Show or hide an optional row, filling its value element. */
            const setOptional = (rowId, valueId, row) => {
                const rowEl = document.getElementById(rowId);
                const valEl = document.getElementById(valueId);
                if (!rowEl || !valEl) return;
                if (row) {
                    valEl.textContent = row.value;
                    rowEl.hidden = false;
                } else {
                    rowEl.hidden = true;
                }
            };

            setText('totals-subtotal', byKey.subtotal.value);

            const shippingEl = document.getElementById('totals-shipping');
            if (shippingEl) {
                if (byKey.shipping.kind === 'free') {
                    shippingEl.innerHTML = '<span class="text-success">FREE</span>';
                } else {
                    shippingEl.textContent = byKey.shipping.value;
                }
            }

            setOptional('totals-loyalty-row', 'totals-loyalty', byKey.loyalty);
            if (byKey.loyalty) setText('totals-loyalty-label', byKey.loyalty.label);

            setOptional('totals-b2b-row', 'totals-b2b', byKey.b2b);
            if (byKey.b2b) setText('totals-b2b-label', byKey.b2b.label);

            setOptional('totals-coupon-row', 'totals-coupon', byKey.coupon);
            if (byKey.coupon) setText('totals-coupon-label', byKey.coupon.label);

            // GST: the reported dollar component, or the "Included" fail-soft.
            // Never the hardcoded literal this replaced.
            setText('totals-gst', byKey.gst.value);

            setText('totals-total', byKey.total.kind === 'unknown'
                ? byKey.total.value
                : `${byKey.total.value} NZD`);

            // Points earned. `rows()` marks an estimate with ≈ and supplies the
            // sentence explaining why — a lone glyph is not a disclosure.
            setOptional('totals-earned-row', 'totals-earned', byKey.earned);
            const noteEl = document.getElementById('totals-earned-note');
            if (noteEl) {
                if (byKey.earned && byKey.earned.note) {
                    noteEl.textContent = byKey.earned.note;
                    noteEl.hidden = false;
                } else {
                    noteEl.hidden = true;
                }
            }

            // Receipt download — only when there is a real total and real line
            // items to put on it.
            const receiptBtn = document.getElementById('download-receipt-btn');
            if (receiptBtn && typeof OrderReceipt !== 'undefined') {
                if (t.total !== null && t.items.length > 0) {
                    receiptBtn.hidden = false;
                    OrderReceipt.attach(receiptBtn, () => this.orderData);
                } else {
                    receiptBtn.hidden = true;
                }
            }
        },

        showPaymentPendingBanner(status) {
            // Update header to reflect payment status
            const titleEl = document.querySelector('.confirmation-header__title');
            const messageEl = document.querySelector('.confirmation-header__message');
            const iconEl = document.querySelector('.confirmation-header__icon');
            const headerSecure = document.querySelector('.checkout-header__secure span');

            if (status === 'pending') {
                if (titleEl) titleEl.textContent = 'Payment Pending';
                if (messageEl) messageEl.innerHTML = 'Your order was created but <strong>payment has not been completed</strong>. Please return to checkout to complete your payment, or contact us if you need assistance.';
                if (headerSecure) headerSecure.textContent = 'Payment Pending';
            } else if (status === 'cancelled' || status === 'failed') {
                if (titleEl) titleEl.textContent = 'Payment Failed';
                if (messageEl) messageEl.innerHTML = 'Your payment could not be processed. Please <a href="/cart">return to your cart</a> and try again, or contact us for assistance.';
                if (headerSecure) headerSecure.textContent = 'Payment Failed';
            }

            // Swap the green checkmark icon for a warning icon
            if (iconEl && (status === 'pending' || status === 'cancelled' || status === 'failed')) {
                const color = status === 'pending' ? '#F59E0B' : '#EF4444';
                const bgColor = status === 'pending' ? '#FFFBEB' : '#FEF2F2';
                iconEl.innerHTML = `<svg width="80" height="80" viewBox="0 0 80 80" fill="none" aria-hidden="true">
                    <circle cx="40" cy="40" r="38" stroke="${color}" stroke-width="4" fill="${bgColor}"/>
                    <path d="M40 24V46" stroke="${color}" stroke-width="5" stroke-linecap="round"/>
                    <circle cx="40" cy="54" r="3" fill="${color}"/>
                </svg>`;
            }

            // Add a warning banner
            const banner = document.createElement('div');
            banner.className = 'payment-pending-banner';
            const isPending = status === 'pending';
            banner.innerHTML = `
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/>
                    <line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/>
                </svg>
                <span><strong>${isPending ? 'Payment Pending' : 'Payment Failed'}</strong> — ${isPending
                    ? 'This order has not been paid yet. Please complete your payment to process the order.'
                    : 'Payment was not successful. Please try placing your order again.'}</span>
            `;
            document.querySelector('.confirmation-content')?.prepend(banner);
        },

        showTestModeBanner() {
            const banner = document.createElement('div');
            banner.className = 'test-mode-banner';
            banner.innerHTML = `
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/>
                    <line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/>
                </svg>
                <span><strong>Test Order</strong> - This order was placed in test mode. No actual payment was processed.</span>
            `;
            document.querySelector('.confirmation-content')?.prepend(banner);
        },

        formatRegion(region) {
            if (!region) return '';
            // Convert slug back to display name
            const regionMap = {
                'northland': 'Northland',
                'auckland': 'Auckland',
                'waikato': 'Waikato',
                'bay-of-plenty': 'Bay of Plenty',
                'gisborne': 'Gisborne',
                'hawkes-bay': "Hawke's Bay",
                'taranaki': 'Taranaki',
                'manawatu-wanganui': 'Manawatu-Whanganui',
                'wellington': 'Wellington',
                'tasman': 'Tasman',
                'nelson': 'Nelson',
                'marlborough': 'Marlborough',
                'west-coast': 'West Coast',
                'canterbury': 'Canterbury',
                'otago': 'Otago',
                'southland': 'Southland'
            };
            return regionMap[region.toLowerCase()] || region;
        }
    };

    // Initialize on page load
    document.addEventListener('DOMContentLoaded', () => {
        ConfirmationPage.init();

        // Show account creation prompt for guest users
        if (typeof Auth !== 'undefined') {
            Auth.readyPromise.then(() => {
                if (!Auth.isAuthenticated()) {
                    const prompt = document.getElementById('create-account-prompt');
                    if (prompt) prompt.hidden = false;
                    ConfirmationPage.renderGuestPointsLine();
                    ConfirmationPage.renderAccountForm();
                } else if (!ConfirmationPage._reminderAsked) {
                    // One ask only (item 38): not beside the reminder card.
                    const savePrinter = document.getElementById('save-printer-prompt');
                    if (savePrinter) savePrinter.hidden = false;
                }
            });
        }
    });
