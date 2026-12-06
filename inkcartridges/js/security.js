/**
 * Security Utilities for InkCartridges.co.nz
 *
 * Centralized security functions to prevent XSS, open redirects,
 * and other client-side vulnerabilities.
 *
 * Include this script BEFORE any scripts that render dynamic content.
 */

const Security = {

    /**
     * Escape HTML special characters to prevent XSS when inserting
     * dynamic data into innerHTML templates.
     *
     * Threat: DOM XSS — attacker-controlled strings (product names,
     * search queries, user input) rendered via innerHTML execute as HTML.
     *
     * @param {*} str - Value to escape (coerced to string)
     * @returns {string} HTML-safe string
     */
    escapeHtml(str) {
        if (str == null) return '';
        const s = String(str);
        // Use a lookup object for performance over repeated replace calls
        const map = {
            '&': '&amp;',
            '<': '&lt;',
            '>': '&gt;',
            '"': '&quot;',
            "'": '&#x27;',
            '/': '&#x2F;',
            '`': '&#96;'
        };
        return s.replace(/[&<>"'/`]/g, char => map[char]);
    },

    /**
     * Escape a value for use inside an HTML attribute (double-quoted).
     * Covers the same chars as escapeHtml — use this when building
     * attribute strings like src="...", alt="...", data-*="...".
     *
     * Threat: Attribute breakout — a `"` in a value closes the attribute,
     * allowing injection of onerror, onload, or other event handlers.
     *
     * @param {*} str - Value to escape
     * @returns {string} Attribute-safe string
     */
    escapeAttr(str) {
        // Same implementation — escapeHtml covers attribute context too
        return Security.escapeHtml(str);
    },

    /**
     * Sanitize a URL for use in href/src attributes.
     * Only allows http:, https:, and relative paths.
     *
     * Threat: JavaScript injection via javascript: URLs or data: URLs
     * in href/src attributes.
     *
     * @param {*} url - URL to sanitize
     * @param {string} fallback - Fallback URL if invalid
     * @returns {string} Safe URL string
     */
    sanitizeUrl(url, fallback = '#') {
        if (url == null) return fallback;
        const s = String(url).trim();
        // Allow relative URLs (starting with / but not //)
        if (s.startsWith('/') && !s.startsWith('//')) return s;
        // Allow http and https
        if (s.startsWith('https://') || s.startsWith('http://')) return s;
        // Allow empty string and fragment-only
        if (s === '' || s.startsWith('#')) return s;
        // Block everything else (javascript:, data:, vbscript:, //, etc.)
        return fallback;
    },

    /**
     * Reduce untrusted HTML to a small formatting allow-list, for HTML that
     * must render as HTML (product `description_html` on the PDP).
     *
     * Threat: Stored XSS — the admin app writes description_html straight to
     * the products table through its Supabase client, past the backend
     * sanitiser, and the PDP inserts it with insertAdjacentHTML.
     *
     * Parsed inertly (DOMParser: no script runs, no image loads). Kept:
     * b strong i em u p div br ul ol li span h2 h3 h4, and <a> with an
     * http/https/mailto href; every other attribute goes. Active elements go
     * with their content; any other element is unwrapped and its text kept.
     *
     * @param {*} html - Untrusted HTML
     * @returns {string} Safe HTML
     */
    sanitizeHtml(html) {
        if (html == null) return '';
        // DIV: the admin editor writes one per line; unwrapping it would run the lines together.
        const allowed = new Set(['B', 'STRONG', 'I', 'EM', 'U', 'A', 'P', 'DIV', 'BR', 'UL', 'OL', 'LI', 'SPAN', 'H2', 'H3', 'H4']);
        const doc = new DOMParser().parseFromString(String(html), 'text/html');
        doc.body.querySelectorAll('script, style, iframe, object, embed, link, meta, base, form, template, noscript, svg, math, textarea, select, title')
            .forEach(el => el.remove());
        // Deepest first, so unwrapping a parent never skips a child.
        [...doc.body.querySelectorAll('*')].reverse().forEach(el => {
            if (!allowed.has(el.tagName)) { el.replaceWith(...el.childNodes); return; }
            for (const { name } of [...el.attributes]) {
                if (!(el.tagName === 'A' && name === 'href')) el.removeAttribute(name);
            }
            if (el.tagName === 'A' && !/^(https?:|mailto:)/i.test(el.getAttribute('href') || '')) el.removeAttribute('href');
        });
        return doc.body.innerHTML;
    },

    /**
     * Validate a redirect URL to prevent open redirects.
     * Only allows same-origin paths (relative URLs starting with /).
     *
     * Threat: Open redirect — attacker crafts a login URL with
     * ?redirect=https://evil.com, and after auth the user is sent
     * to a phishing page.
     *
     * Exploit path:
     *   1. Attacker sends victim: login?redirect=https://evil.com/phish
     *   2. Victim logs in successfully
     *   3. Code reads redirect param, navigates to evil.com
     *   4. Phishing page mimics InkCartridges, steals credentials
     *
     * @param {string} url - The redirect target to validate
     * @param {string} fallback - Safe default if URL is invalid
     * @returns {string} A safe redirect URL (always same-origin)
     */
    safeRedirect(url, fallback = '/account') {
        if (!url || typeof url !== 'string') return fallback;
        const trimmed = url.trim();
        // Must start with exactly one / (not // which is protocol-relative).
        // Browsers read "\" as "/" and DROP tab/CR/LF inside a URL, so "/\evil.com"
        // and "/<TAB>/evil.com" both navigate to //evil.com. Judge the URL the
        // browser will actually follow, not the string we were handed (ERR-297).
        const followed = trimmed.replace(/[\t\n\r]/g, '').replace(/\\/g, '/');
        if (followed.startsWith('/') && !followed.startsWith('//')) {
            return trimmed;
        }
        // Reject absolute URLs, protocol-relative URLs, javascript:, data:, etc.
        return fallback;
    },

    /**
     * Strip sensitive data from objects before logging.
     *
     * Threat: Information leakage — full API error responses logged
     * to console may contain tokens, internal server details, or user PII.
     * An XSS attacker with console access can harvest this.
     *
     * @param {*} data - Data to sanitize for logging
     * @returns {*} Sanitized copy
     */
    sanitizeForLog(data) {
        if (data == null) return data;
        if (typeof data === 'string') return data;
        if (typeof data !== 'object') return data;

        const sensitiveKeys = [
            'token', 'access_token', 'refresh_token', 'authorization',
            'password', 'secret', 'client_secret', 'api_key',
            'credit_card', 'card_number', 'cvv', 'cvc'
        ];

        const sanitized = Array.isArray(data) ? [...data] : { ...data };
        for (const key of Object.keys(sanitized)) {
            const lowerKey = key.toLowerCase();
            if (sensitiveKeys.some(sk => lowerKey.includes(sk))) {
                sanitized[key] = '[REDACTED]';
            } else if (typeof sanitized[key] === 'object' && sanitized[key] !== null) {
                sanitized[key] = Security.sanitizeForLog(sanitized[key]);
            }
        }
        return sanitized;
    }
};

// Freeze to prevent tampering
Object.freeze(Security);
