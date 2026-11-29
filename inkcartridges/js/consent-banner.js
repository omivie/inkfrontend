/**
 * CONSENT-BANNER.JS
 * =================
 * Writes the `cookie_consent` key that gtag.js has always read and nobody ever set.
 *
 * THE BUG THIS FIXES (ERR-227)
 * ----------------------------
 * js/gtag.js line 9 opens every page with:
 *
 *     gtag('consent', 'default', {
 *         analytics_storage: localStorage.getItem('cookie_consent') === 'accepted'
 *             ? 'granted' : 'denied'
 *     });
 *
 * That key was READ in exactly one place and WRITTEN in none — zero writes in the
 * whole repository. So the ternary took its right-hand branch for 100% of visitors
 * since the day it shipped: GA4 ran in cookieless ping mode for everyone, forever,
 * and nothing anywhere said so. A consent gate with no way to consent is not a
 * privacy feature, it is an off switch that looks like one.
 *
 * ANALYTICS AND ADVERTISING, SINCE PATCH 0030 (owner 28 + 29 Nov 2026, ERR-407)
 * ------------------------------------------------------------------------------
 * Until 0030 this bar controlled analytics_storage only, and ads ran for everyone
 * (a revenue decision, ERR-227). The owner reversed it, knowing the cost:
 *   - Accept grants analytics_storage, ad_storage, ad_user_data and
 *     ad_personalization, and loads Microsoft UET (gtag.js listens for
 *     `consent:change`).
 *   - Decline, or no choice yet, keeps all four denied and UET unloaded.
 *   - CONSENT.version 2 asks again everyone who accepted the old
 *     analytics-only bar: that consent did not cover ads.
 *   - "Cookie settings" (footer, /privacy §6) reopens the bar. A Decline
 *     deletes the first-party _gcl_*, _gac_*, _uetsid and _uetvid cookies,
 *     and after an earlier Accept reloads the page — UET cannot be unloaded
 *     in place.
 * The gclid capture in main.js is NOT consent-gated (owner: no) — /privacy §6
 * says so. gtag.js's consentAccepted() is the one reader; CONSENT_VERSION
 * there is the pinned twin of CONSENT.version here.
 *
 * DO NOT ROUTE THIS THROUGH setStorage() FROM utils.js
 * ---------------------------------------------------
 * `setStorage` JSON-stringifies, so it would persist `"accepted"` WITH QUOTES,
 * and gtag.js compares against the bare string `accepted`. The tidy-looking
 * refactor to the house helper re-breaks consent permanently and silently — the
 * banner would disappear on click and analytics would stay denied for ever. The
 * raw localStorage calls below are deliberate, and
 * tests/consent-mode-sep2026.test.js pins them.
 *
 * SHAPE
 * -----
 * A slim bottom bar, never a full-screen interstitial. This ships days after
 * ERR-224, where 400px of dead whitespace and an 858px summary put the first
 * checkout field 1,621px down an 844px viewport; adding an overlay that covers a
 * phone screen would be the same mistake wearing a different hat. While the bar is
 * visible it adds its own measured height as bottom padding on <body>, so it can
 * never sit on top of a Continue button. `npm run probe:mobile-checkout-fold`
 * measures that on the live checkout rather than trusting this comment.
 *
 * Not a dialog: no role="dialog", no aria-modal, no focus trap, no scroll lock.
 * Nothing here may block a shopper from reaching the catalogue.
 *
 * Enrolled on every page that loads gtag.js (38 of 43), pinned by the enrolment
 * test in tests/consent-mode-sep2026.test.js — ERR-214 is what hand-maintained
 * enrolment does: markup hash-locked across 30 pages, the runtime added by hand,
 * and 10 pages drifted for four months while looking fine.
 */

(function () {
    'use strict';

    /* Every tunable and every string lives here, so copy changes never go hunting
       through DOM code. Bump `version` to re-ask everyone after a policy change:
       a stored decision from an older version is treated as unanswered. */
    var CONSENT = {
        version: 2,                     // 0030: re-asks the analytics-only accepts (ERR-407)
        storageKey: 'cookie_consent',   // fixed by gtag.js:9 — not ours to rename
        versionKey: 'cookie_consent_v',
        accepted: 'accepted',
        declined: 'declined',
        skipPathPrefixes: ['/admin'],   // staff tooling, not a public visitor
        heading: 'Analytics and advertising cookies',
        /* 0030 (ERR-407): the bar now governs ads too, so it says so. A cookie
           bar must not deny — or omit — what the privacy page discloses
           (item 35). /privacy §6 carries the long form, word for word. */
        body: 'Accept to let Google Analytics, Google Ads and Microsoft Advertising set cookies that show us which pages and ads lead to an order. Decline keeps them off.',
        /* The ≤768px wording. The long body + heading made the bar 148px on a
           390x664 phone — 22% of the screen, over the Add button (conversion
           handoff 2026-09-23 D-P0-2). One line beside inline buttons targets
           56–64px. Same meaning, same link, same two choices. */
        bodyShort: 'We use analytics and ad cookies.',
        acceptText: 'Accept',
        declineText: 'Decline',
        privacyText: 'Privacy policy',
        privacyHref: '/privacy'
    };

    var EL_ID = 'consent-banner';

    /* ── Storage. Raw, deliberately. See the file header. ────────────────────── */

    function readDecision() {
        try {
            var v = localStorage.getItem(CONSENT.storageKey);
            if (v !== CONSENT.accepted && v !== CONSENT.declined) return null;
            /* A decision recorded under an older policy version is not a decision
               about this one. Absent version = version 1, so existing accepts are
               honoured rather than re-prompted on the day this ships. */
            var stored = parseInt(localStorage.getItem(CONSENT.versionKey) || '1', 10);
            if (stored !== CONSENT.version) return null;
            return v;
        } catch (_) {
            /* Private mode / storage disabled. Returning null shows the banner;
               the click handler will fail to persist and the banner will return on
               the next page. That is the honest behaviour — pretending a decision
               was stored when it was not is how a consent record becomes fiction. */
            return null;
        }
    }

    function writeDecision(value) {
        try {
            localStorage.setItem(CONSENT.storageKey, value);
            localStorage.setItem(CONSENT.versionKey, String(CONSENT.version));
            return true;
        } catch (_) {
            return false;
        }
    }

    /* ── Consent Mode ────────────────────────────────────────────────────────── */

    function applyConsent(value) {
        /* gtag.js is a blocking <head> script so `gtag` is normally defined by now,
           but an ad blocker can remove it. Never let analytics plumbing throw into
           a click handler whose real job is dismissing the bar. */
        try {
            if (typeof gtag === 'function') {
                var g = value === CONSENT.accepted ? 'granted' : 'denied';
                gtag('consent', 'update', {
                    analytics_storage: g,
                    ad_storage: g,
                    ad_user_data: g,
                    ad_personalization: g
                });
                gtag('set', 'ads_data_redaction', g !== 'granted');
            }
        } catch (_) { /* analytics never gates UX */ }
    }

    /* ── The bar ─────────────────────────────────────────────────────────────── */

    /* Built with createElement + textContent throughout: no innerHTML, so there is
       no escaping question to get wrong and no dependency on `Security` (which is a
       bare const and is NOT on window — ERR-167). */
    function build() {
        var el = document.createElement('section');
        el.id = EL_ID;
        el.className = 'consent-banner';
        el.setAttribute('role', 'region');
        el.setAttribute('aria-label', CONSENT.heading);

        var text = document.createElement('div');
        text.className = 'consent-banner__text';

        var strong = document.createElement('strong');
        strong.className = 'consent-banner__heading';
        strong.textContent = CONSENT.heading;
        text.appendChild(strong);

        var p = document.createElement('p');
        p.className = 'consent-banner__body';
        var longText = document.createElement('span');
        longText.className = 'consent-banner__body-long';
        longText.textContent = CONSENT.body;
        var shortText = document.createElement('span');
        shortText.className = 'consent-banner__body-short';
        shortText.textContent = CONSENT.bodyShort;
        p.appendChild(longText);
        p.appendChild(shortText);

        var link = document.createElement('a');
        link.className = 'consent-banner__link';
        link.href = CONSENT.privacyHref;
        link.textContent = CONSENT.privacyText;
        p.appendChild(document.createTextNode(' '));
        p.appendChild(link);
        text.appendChild(p);

        var actions = document.createElement('div');
        actions.className = 'consent-banner__actions';

        var decline = document.createElement('button');
        decline.type = 'button';
        decline.className = 'consent-banner__btn consent-banner__btn--decline';
        decline.textContent = CONSENT.declineText;

        var accept = document.createElement('button');
        accept.type = 'button';
        accept.className = 'consent-banner__btn consent-banner__btn--accept';
        accept.textContent = CONSENT.acceptText;

        actions.appendChild(decline);
        actions.appendChild(accept);

        el.appendChild(text);
        el.appendChild(actions);

        decline.addEventListener('click', function () { decide(CONSENT.declined); });
        accept.addEventListener('click', function () { decide(CONSENT.accepted); });

        return el;
    }

    /* Reserve exactly the space the bar occupies, so a fixed bar at the bottom of
       the viewport can never cover a primary action (the Continue button on
       checkout is the one that matters). Measured from the rendered box rather
       than assumed from a constant — a constant reserving space for content is a
       measurement someone declined to take (ERR-189/196). */
    function reserveSpace(el) {
        try {
            var h = Math.ceil(el.getBoundingClientRect().height);
            if (h > 0) document.body.style.setProperty('--consent-banner-height', h + 'px');
            document.body.classList.add('has-consent-banner');
        } catch (_) { /* non-fatal: the bar still works, it just may overlap */ }
    }

    /* ERR-233: measuring ONCE was not enough, and the second reader made that
       visible. This bar's height is not a constant: its text wraps, so it is
       61px on a wide desktop and 148px on a phone, and it re-wraps whenever the
       viewport changes or anything alters its padding.

       Until now the only consumer was body padding-bottom, where a stale value
       is a cosmetic gap nobody reports. Then the badge-lift rule in
       components.css started spending the same property to move a fixed element
       out of the bar's way, and a stale value became an overlap: measured on the
       deployed site, the bar grew 61px -> 78px, the lift still moved the badge
       61px, and 17px of the collision came straight back.

       So keep the measurement live for as long as the bar exists. Observing the
       element is exact and cheap; a resize listener alone would miss a re-wrap
       caused by anything other than the window changing size. */
    function watchSize(el) {
        try {
            if (typeof ResizeObserver !== 'function') {
                var onResize = function () { reserveSpace(el); };
                window.addEventListener('resize', onResize);
                return function () { window.removeEventListener('resize', onResize); };
            }
            var ro = new ResizeObserver(function () {
                if (document.getElementById(EL_ID)) reserveSpace(el);
            });
            ro.observe(el);
            return function () { ro.disconnect(); };
        } catch (_) {
            return function () {};
        }
    }

    function releaseSpace() {
        try {
            document.body.classList.remove('has-consent-banner');
            document.body.style.removeProperty('--consent-banner-height');
        } catch (_) { /* non-fatal */ }
    }

    var unwatchSize = null;

    /* Announce the decision so surfaces that gate on consent can act on it the
       moment it is made, rather than only on the next page load.

       js/footer.js is the one listener today: the Google Customer Reviews
       opt-in survey is declared `optional: true` in legal-config.js:125 and was
       loading unconditionally. On the order-confirmation page this bar and that
       survey are on screen together, so without an event a shopper who accepts
       would see no survey until they navigated away and back.

       Every guard here is deliberate. tests/consent-mode-sep2026.test.js runs
       this file in a VM against a hand-rolled DOM that has no dispatchEvent and
       no CustomEvent, and an analytics nicety must never throw into a click
       handler whose real job is dismissing the bar. */
    function announce(value) {
        try {
            if (typeof CustomEvent !== 'function') return;
            if (!document || typeof document.dispatchEvent !== 'function') return;
            document.dispatchEvent(new CustomEvent('consent:change', {
                detail: { value: value, accepted: value === CONSENT.accepted }
            }));
        } catch (_) { /* consent never gates UX */ }
    }

    /* The first-party ad cookies a withdrawal must remove (owner, 29 Nov).
       Google's conversion linker sets _gcl_au / _gcl_aw / _gcl_gb… and _gac_*;
       UET sets _uetsid / _uetvid (and mirrors them in localStorage with _exp
       twins, removed too). A cookie is deleted only with the domain it was set
       on, so each name is expired host-only AND on the registrable domain. */
    var AD_COOKIE_PREFIXES = ['_gcl_', '_gac_'];
    var AD_COOKIE_NAMES = ['_uetsid', '_uetvid'];

    function isAdCookie(name) {
        if (AD_COOKIE_NAMES.indexOf(name) !== -1) return true;
        for (var i = 0; i < AD_COOKIE_PREFIXES.length; i++) {
            if (name.indexOf(AD_COOKIE_PREFIXES[i]) === 0) return true;
        }
        return false;
    }

    function deleteAdCookies() {
        var removed = [];
        try {
            var host = String(location.hostname || '');
            var domains = ['', host, '.' + host.replace(/^www\./, '')];
            var names = String(document.cookie || '').split(';')
                .map(function (c) { return c.split('=')[0].trim(); })
                .filter(isAdCookie);
            names.forEach(function (n) {
                domains.forEach(function (d) {
                    document.cookie = n + '=; Max-Age=0; path=/' + (d ? '; domain=' + d : '');
                });
                removed.push(n);
            });
            AD_COOKIE_NAMES.forEach(function (n) {
                try { localStorage.removeItem(n); localStorage.removeItem(n + '_exp'); } catch (_) { /* storage blocked */ }
            });
        } catch (_) { /* consent never gates UX */ }
        return removed;
    }

    function decide(value) {
        var wasAccepted = readDecision() === CONSENT.accepted;
        writeDecision(value);
        applyConsent(value);
        if (value === CONSENT.declined) deleteAdCookies();
        announce(value);
        if (unwatchSize) { unwatchSize(); unwatchSize = null; }
        var el = document.getElementById(EL_ID);
        if (el && el.parentNode) el.parentNode.removeChild(el);
        releaseSpace();
        /* Withdrawal after an Accept on this policy version: UET is loaded and
           cannot be unloaded in place, so start a clean page. */
        if (wasAccepted && value === CONSENT.declined) {
            try { location.reload(); } catch (_) { /* nothing else to do */ }
        }
    }

    function skipped() {
        var p = location.pathname || '';
        for (var i = 0; i < CONSENT.skipPathPrefixes.length; i++) {
            if (p.indexOf(CONSENT.skipPathPrefixes[i]) === 0) return true;
        }
        return false;
    }

    /* `force` = the visitor asked for it ("Cookie settings"): shown even after
       a decision, so the choice can be changed or withdrawn. */
    function show(force) {
        if (skipped()) return;
        if (force !== true && readDecision() !== null) return;
        if (document.getElementById(EL_ID)) return;

        var el = build();
        document.body.appendChild(el);
        reserveSpace(el);
        unwatchSize = watchSize(el);

        /* Two-step reveal so the CSS transition runs (the retired rewards-nudge.js pattern). */
        void el.offsetWidth;
        el.classList.add('is-open');
    }

    function open() { show(true); }

    /* "Cookie settings" links (footer.js, /privacy §6): any element carrying
       data-cookie-settings reopens the bar. Delegated, so a footer rendered
       later by footer.js needs no wiring of its own. */
    if (document.addEventListener) {
        document.addEventListener('click', function (e) {
            var t = e && e.target && e.target.closest ? e.target.closest('[data-cookie-settings]') : null;
            if (!t) return;
            if (e.preventDefault) e.preventDefault();
            open();
        });
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', function () { show(); });
    } else {
        show();
    }

    /* Test/debug surface only. Deliberately assigned to window (unlike Config and
       Security, whose bare-const invisibility is a documented hazard) so the live
       probe can read the decision back without reaching into localStorage itself. */
    window.ConsentBanner = {
        read: readDecision,
        decide: decide,
        open: open,
        CONSENT: CONSENT
    };
})();
