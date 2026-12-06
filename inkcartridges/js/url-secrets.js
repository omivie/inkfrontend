/**
 * URL-SECRETS.JS — take secrets out of the address bar before analytics reads it
 * ==============================================================================
 * Two pages arrive with a secret in the query string:
 *   /review?token=…              the signed per-order review token (review-page.js)
 *   /order-confirmation?order=…&payment_intent=…&payment_intent_client_secret=…
 *                                what Stripe appends to return_url
 * gtag sends location.href to Google as page_location, and the next page reports
 * it again as the referrer. So this file is loaded WITHOUT defer/async, ABOVE the
 * googletagmanager.com tag: it runs before that tag can execute, before gtag.js
 * queues its first `config`, and before any other analytics script.
 *
 * Each secret is captured once into the tab (sessionStorage, keyed by the CLEANED
 * path + query, so a different order's URL never sees it) and the URL is replaced
 * with history.replaceState. Page code reads UrlSecrets.get(name), with the URL as
 * fallback. A reload of the cleaned URL in the same tab finds the value again; a
 * new tab or another browser does not (the review page then asks for the email link).
 * The client secret is dropped, not kept: nothing on the page reads it.
 */
(function () {
    'use strict';
    var SECRET_PARAMS = ['token', 'payment_intent', 'payment_intent_client_secret'];
    var DROP_ONLY = { payment_intent_client_secret: true };
    var kept = {};
    try {
        var url = new URL(location.href);
        var found = {};
        var any = false;
        SECRET_PARAMS.forEach(function (name) {
            if (!url.searchParams.has(name)) return;
            any = true;
            if (!DROP_ONLY[name]) found[name] = url.searchParams.get(name);
            url.searchParams.delete(name);
        });
        var key = 'ink_url_secrets:' + url.pathname + url.search;
        if (any) {
            kept = found;
            history.replaceState(history.state, '', url.pathname + url.search + url.hash);
            try { sessionStorage.setItem(key, JSON.stringify(found)); } catch (_) { /* private mode: this pageload still has `kept` */ }
        } else {
            try { kept = JSON.parse(sessionStorage.getItem(key) || '{}') || {}; } catch (_) { kept = {}; }
        }
    } catch (_) { /* no URL/history API: page code falls back to location.search */ }
    window.UrlSecrets = {
        get: function (name) {
            return Object.prototype.hasOwnProperty.call(kept, name) ? kept[name] : null;
        }
    };
})();
