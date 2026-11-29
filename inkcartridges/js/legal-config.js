/**
 * LEGAL-CONFIG.JS
 * ===============
 * Single source of truth for every business variable used across the
 * compliance / legal / info pages (Terms, Privacy, Returns, Shipping,
 * About, FAQ, Contact). Updating any value here propagates to all
 * pages on the next render — never hardcode these in HTML.
 *
 * Pulls the existing storefront facts (address, phone, email, hours,
 * free-shipping threshold) so the legal pages stay consistent with the
 * rest of the site.
 *
 * Optional fields (gstNumber, nzbn) render conditionally — leave the
 * empty string to hide. Do NOT fill these with placeholders; the pages
 * deliberately omit them rather than risk misrepresentation.
 */
(function (root) {
    'use strict';

    // Read LAZILY, and from the right place. This used to be a `var` initialised
    // at IIFE load time from `Config.FREE_SHIPPING_THRESHOLD` — a property that
    // does not exist (the value lives at `Config.settings.FREE_SHIPPING_THRESHOLD`,
    // reachable via Config.getSetting). So it always fell through to the literal
    // 100 below, and the "$100" printed on /shipping and /about could never follow
    // a change to the API setting. Reading the correct property eagerly would not
    // have fixed it either: this file is evaluated before Config.loadSettings()
    // resolves. A getter defers the read to bind time (legal-page.js), which is
    // after the settings have landed.
    function freeShippingThreshold() {
        return (typeof Config !== 'undefined' && typeof Config.getSetting === 'function')
            ? Config.getSetting('FREE_SHIPPING_THRESHOLD', 100)
            : 100;
    }

    var LegalConfig = {
        // ─── Identity ─────────────────────────────────────────────────────
        // Mirrors backend src/utils/trustSignals.js — single source of truth
        // for the Google Ads "Business Transparency" appeal. Updating these
        // values without also updating the backend is a cloaking risk.
        tradingName: 'InkCartridges.co.nz',
        legalEntity: 'Office Consumables Ltd',          // NZ-registered limited company
        gstNumber:   '94-509-459',                      // formatted with dashes — IRD form
        nzbn:        '9429033934204',                   // New Zealand Business Number
        companyNumber: '1853414',                       // NZ Companies Office registration number
        nzOwned:     true,                              // controls "100% NZ Owned" framing

        // ─── Banned claims ────────────────────────────────────────────────
        // Assertions about the PRINTER MANUFACTURER's warranty. This claim
        // class is what suspended the Google Ads account (Google
        // "Unacceptable Business Practices" / "Misrepresentation"): we may
        // describe OUR OWN guarantee and the statutory CGA rights, but we
        // may never characterise what an OEM will or won't honour.
        //
        // Consumed by the compliance test sweep — tests/google-ads-compliance-may2026.test.js
        // and tests/genuine-vs-compatible-warranty.test.js — which scan every
        // shipped source file for copy matching these. ONE list, so the sweep and
        // the ban can never drift apart.
        //
        // NEVER reintroduce a hand-maintained FILES_TO_SCAN allowlist in front of
        // that sweep: an allowlist that forgot a file is exactly why banned copy
        // shipped through two "fixed" reports (ERR-063). The sweep walks the tree.
        //
        // There used to be a second consumer — legal-page.js screened CMS override
        // rows against this list before writing them to the DOM. That CMS was
        // retired on 2026-07-14 (ERR-069); there is no longer any runtime path that
        // injects remote copy into a legal page, so there is nothing to screen.
        //
        // Patterns are ASSERTION-shaped, never a bare `warranty` or `void`:
        // "genuine cartridges carry the manufacturer's own warranty" and
        // "check the manufacturer's warranty terms" are both legitimate, and
        // the admin invoice "Void" status must not trip this.
        BANNED_CLAIM_PATTERNS: [
            /does\s+not\s+void/i,
            /won['’]?t\s+void/i,
            /will\s+not\s+void/i,
            /voids?\s+(your|the|my)\s+(printer\s+)?warranty/i,
            /refuse\s+to\s+honou?r/i,
            /cannot\s+refuse/i,
            /cannot\s+require\s+you\s+to\s+use/i,
            /warranty\s+(is|remains)\s+(unaffected|intact|valid)/i,
            /warranty\s+stays\s+(intact|valid)/i,
        ],

        // ─── Contact ──────────────────────────────────────────────────────
        address: {
            street:     '37A Archibald Road',
            suburb:     'Kelston',
            city:       'Auckland',
            postcode:   '0602',
            country:    'New Zealand',
            countryISO: 'NZ',
        },
        phoneDisplay:  '027 474 0115',
        phoneE164:     '+64274740115',
        email:         'support@inkcartridges.co.nz',
        // No opening hours and no reply-time promise (backend handoff 2 Nov
        // 2026, ERR-377: removed from every bot page on 1 Nov; customers are not
        // met at the address). `hoursDisplay` / `responseSLA` are deleted, not
        // blanked — never re-add them.

        // Geo (used for LocalBusiness schema + the static map embed on /contact).
        // Pinned to 1/37 Archibald Road — the actual office on the corner of
        // Archlynn Road, opposite Kelston Boys High School.
        geo: { lat: -36.9005, lng: 174.6669 },          // 1/37 Archibald Rd, Kelston

        // ─── Privacy / data handling ──────────────────────────────────────
        privacyOfficerName:  'Privacy Officer, Office Consumables Ltd',
        privacyOfficerEmail: 'support@inkcartridges.co.nz',
        // Cookie / processor disclosure — every party in our CSP that
        // touches user data, named explicitly so the Privacy Policy is
        // not vague (Privacy Act 2020 §22 IPP3 transparency requirement).
        dataProcessors: [
            { name: 'Supabase, Inc.',           purpose: 'Account, authentication, and order data hosting',     region: 'United States / EU' },
            { name: 'Stripe Payments NZ Ltd.',  purpose: 'Card payment processing',                              region: 'New Zealand / United States' },
            { name: 'PayPal Pte. Ltd.',         purpose: 'PayPal payment processing',                            region: 'Singapore / United States' },
            { name: 'Render Services, Inc.',    purpose: 'Backend application hosting',                          region: 'United States' },
            { name: 'Vercel Inc.',              purpose: 'Frontend hosting and CDN',                             region: 'Global edge / United States' },
            { name: 'Cloudflare, Inc.',         purpose: 'Bot protection (Turnstile CAPTCHA) and edge security', region: 'Global edge / United States' },
            { name: 'Google LLC',               purpose: 'Analytics (GA4), Tag Manager',                         region: 'United States' },
            // Item 35 (checklist 2026-10-22, owner-approved 13 Oct): the SAME words
            // the backend's prerendered privacy page carries (commit 54e6dce), so
            // the page bots read and the page people read match. js/gtag.js loads
            // the Ads tag (AW-18032498762) and UET (bat.bing.com) on every page.
            { name: 'Google Ads / Microsoft Advertising', purpose: 'Advertising measurement: ad-click identifiers, the value of orders that followed an ad click, and cookie-based audiences of site visitors', region: 'United States' },
            // Item 50 (handoff 26 Oct, owner-approved 24 Oct, ERR-376): byte for
            // byte the prerendered page's list item — the row reads "Google
            // Customer Reviews" then this sentence. footer.js
            // renderSurveyIfConsented hands Google these fields on the
            // confirmation page (`google_customer_reviews` in the order).
            { name: 'Google Customer Reviews', purpose: '(an optional survey Google may offer after an order) \u2014 only if you opt in: your email address, order number, delivery country, estimated delivery date and the barcodes of the products you ordered, so Google can send you the survey.', region: 'United States' },
            { name: 'New Zealand Post Ltd.',    purpose: 'Order delivery (tracked courier)',                     region: 'New Zealand' },
            { name: 'Aramex New Zealand Ltd.',  purpose: 'Order delivery (tracked courier)',                     region: 'New Zealand' },
        ],
        cookies: [
            { category: 'Strictly necessary',    examples: 'Session, cart, CSRF, Cloudflare Turnstile',       optional: false },
            { category: 'Functional',            examples: 'Saved address, login persistence (Supabase — “Remember me”)', optional: false },
            { category: 'Analytics',             examples: 'Google Analytics 4 (anonymised IP)',              optional: true  },
            { category: 'Advertising / reviews', examples: 'Google Customer Reviews opt-in survey',           optional: true  },
            // Behind the consent bar since patch 0030 (ERR-407): Google ad
            // consent is denied and UET does not load until Accept.
            { category: 'Advertising',           examples: 'Google Ads tag, Microsoft Advertising (UET) tag',  optional: true, status: 'Optional (off until you accept)' },
        ],

        // ─── Shipping ─────────────────────────────────────────────────────
        // These mirror inkcartridges/js/shipping.js so the policy text
        // stays in lock-step with the calculator. Update both together.
        currency:               'NZD',
        currencySymbol:         '$',
        get freeShippingThreshold() { return freeShippingThreshold(); },
        // The carriers the shipping policy names. NZ Couriers joined the roster in
        // Sep 2026 (it is in the backend's carrier registry, and the admin can now
        // record a ticket number against an order) — a policy page that still
        // named two carriers while parcels went out on a third was a statement
        // about our own service that had stopped being true.
        //
        // This is POLICY COPY, not a source of truth about what the system can
        // handle: the real registry is server-side and reaches the frontend via
        // GET /api/admin/shipping/carriers. Nothing derives behaviour from this
        // array — see js/admin/utils/shipping-info.js.
        carriers:               ['NZ Post', 'Aramex (CourierPost network)', 'NZ Couriers'],
        handlingTime:           'Auckland metro orders placed before 12:00pm NZT on a business day are dispatched same-day. Orders placed after 12:00pm, on weekends, or on NZ public holidays dispatch the next working day.',
        shippingZones: [
            { zone: 'Auckland metro',        urban: '$7.00', rural: '$14.00', eta: '1–2 working days' },
            { zone: 'North Island',          urban: '$7.00 – $12.00', rural: '$14.00 – $20.00', eta: '1–3 working days' },
            { zone: 'South Island',          urban: '$7.00 – $22.00', rural: '$14.00 – $30.00', eta: '1–3 working days' },
        ],
        // ─── Returns ──────────────────────────────────────────────────────
        // Two windows mirror the backend trustSignals.js contract:
        //   - returnWindowDaysFaulty  — faulty/damaged/incorrect (30 days)
        //   - returnWindowDaysChange  — change-of-mind, unopened (30 days)
        // `returnWindowDays` is preserved as the faulty-default for any
        // historical `[data-legal-bind="return-window"]` binding.
        // Change-of-mind aligned to 30 days (backend SITE_CHANGE_OF_MIND_DAYS,
        // 2026-07-07) so /api/site/trust.returns.change_of_mind_days matches.
        returnWindowDays:        30,
        returnWindowDaysFaulty:  30,
        returnWindowDaysChange:  30,
        // NOTE (2026-07-15, ERR-078): the 12-month compatible-cartridge
        // "replacement warranty" claim was a misrepresentation — the business
        // does not offer it. Compatibles are covered by the 30-day satisfaction
        // guarantee (see returnWindowDays) + statutory CGA-1993 rights. The
        // `compatibleWarrantyMonths` constant and the `compatible-warranty`
        // data-legal-bind were retired; page copy now states the guarantee as
        // prose to stay byte-identical with the backend prerender.
        dispatchCutoffDisplay:   '12pm NZT, Auckland metro, business days',
        returnsAddressSameAsBusiness: true,
        // CGA-aligned return rules. Note: faulty / not-as-described returns
        // are NEVER time-barred by the 30-day window — that's a Consumer
        // Guarantees Act §43 right which a retailer cannot contract out of
        // for consumer transactions ("In Trade").
        restockingFeePercent:   0,                      // No restocking fee on unopened, change-of-mind returns

        // ─── Invoicing ────────────────────────────────────────────────────
        // Seeds the admin Invoices page seller block + bank-payment footer.
        // Seller identity/address/GST are read from the fields above
        // (legalEntity, gstNumber, formatAddressMultiLine); these are the
        // invoice-specific extras the storefront config doesn't already hold.
        // Values mirror the operator's existing invoice template; the seller
        // block + footer remain editable per-invoice on the page.
        invoice: {
            contactName:    'Trevor Walker',
            phone:          '027 474 0115',         // must match phoneDisplay — the retired 09 813 3882 landline
                                                    // was still printing on customer invoices (ERR-064)
            bankAcctName:   'Office Consumables Ltd',
            bankAcctNumber: '01 0186 0335027 00',
            thankYou:       'Thank you very much for your business and for checking out InkCartridges.co.nz.',
        },

        // ─── Operations ───────────────────────────────────────────────────
        paymentMethods: ['Visa', 'Mastercard', 'American Express', 'PayPal', 'Apple Pay', 'Google Pay', 'Klarna', 'Afterpay'],
        // Effective / last-updated date for all policy pages. Bumped on
        // any substantive policy change. Read by legal-page.js to render
        // the "Last updated" stamp.
        // 2026-11-30: patch 0030 — §6 cookie bar now governs advertising
        // (owner: bump to the day it goes live; ERR-407).
        policyEffectiveDate:    '2026-11-30',
        policyVersion:          '2026.11.2',

        // ─── Helpers ──────────────────────────────────────────────────────
        formatAddressOneLine: function () {
            var a = this.address;
            return a.street + ', ' + a.suburb + ', ' + a.city + ' ' + a.postcode + ', ' + a.country;
        },
        formatAddressMultiLine: function () {
            var a = this.address;
            return [a.street, a.suburb + ', ' + a.city + ' ' + a.postcode, a.country];
        },
        formatPolicyDate: function () {
            // Renders "5 May 2026" from policyEffectiveDate ISO string.
            var parts = (this.policyEffectiveDate || '').split('-');
            if (parts.length !== 3) return this.policyEffectiveDate || '';
            var months = ['January','February','March','April','May','June','July','August','September','October','November','December'];
            var d = parseInt(parts[2], 10);
            var m = parseInt(parts[1], 10) - 1;
            var y = parts[0];
            if (isNaN(d) || isNaN(m) || m < 0 || m > 11) return this.policyEffectiveDate;
            return d + ' ' + months[m] + ' ' + y;
        },
        // True if any GST/NZBN identifier was filled in. Used to gate the
        // "GST registration" line on the legal pages — we never render the
        // line empty, since "GST: " with no number reads as a defect.
        hasTaxIdentifiers: function () {
            return !!(this.gstNumber || this.nzbn);
        },
        // Plain-text disambiguation sentence required by Google Ads
        // "Business Transparency" — surfaced on every page the trading
        // name appears prominently (footer, About hero, contact card).
        // Backend mirror: src/utils/trustSignals.js disambiguationLine().
        disambiguationLine: function () {
            return this.tradingName
                + ' is operated by ' + this.legalEntity
                + ' (NZBN ' + this.nzbn + ', GST ' + this.gstNumber + ').';
        },
        // Returns "© 2026 Office Consumables Ltd. All rights reserved." —
        // the canonical copyright string for SPA + prerender parity. The
        // year is computed at render time so it auto-rolls each Jan 1.
        copyrightLine: function () {
            return '© ' + new Date().getFullYear()
                + ' ' + this.legalEntity + '. All rights reserved.';
        },
    };

    root.LegalConfig = LegalConfig;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this));
