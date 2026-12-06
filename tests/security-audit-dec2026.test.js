/**
 * Security audit fixes — Dec 2026
 * ===============================
 * One pin per fix from the static security audit of the storefront + admin app.
 * Where the code is a pure function or a small DOM-free renderer it is RUN in a
 * vm; where it needs a real DOM (the two HTML sanitisers parse with DOMParser,
 * which Node lacks and this repo has no jsdom for) the pin is on the source.
 *
 *   F1  /review + /order-confirmation: url-secrets.js runs above the gtag tags and
 *       takes the review token / Stripe payment_intent + client secret out of the
 *       URL before any analytics reads location; the page code reads the capture.
 *   F2  admin router: only a known route slug is redirected, owner-gated or imported.
 *   F3  DataTable: a column with no render() is escaped text.
 *   F4  rich-text-editor sanitizeHTML: inert DOMParser parse, active elements, on*
 *       and unsafe href/src removed.
 *   F5  jsPDF + autotable carry SRI wherever they load (static and lazy).
 *   F7  the PDP's description_html sink goes through Security.sanitizeHtml.
 *   F8  ribbon-brand upload refuses anything but png/jpg/jpeg/webp/gif with a matching MIME.
 *   F9  planner PostgREST filters are encoded; data-derived admin hrefs pass sanitizeUrl.
 *
 * Run: node --test tests/security-audit-dec2026.test.js
 */

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const stripComments = require('./helpers/strip-comments');

const ROOT = path.join(__dirname, '..', 'inkcartridges');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

/** `name(...) { ... }` or `function name(...) { ... }`, brace-matched. */
function extractFn(src, headRe) {
    const m = headRe.exec(src);
    assert.ok(m, `${headRe} must exist`);
    const open = m.index + m[0].length - 1;
    let depth = 0;
    for (let i = open; i < src.length; i++) {
        if (src[i] === '{') depth++;
        else if (src[i] === '}') { depth--; if (depth === 0) return { params: m[1], body: src.slice(open, i + 1), full: src.slice(m.index, i + 1) }; }
    }
    throw new Error(`unbalanced ${headRe}`);
}

function securityGlobal() {
    const ctx = vm.createContext({});
    vm.runInContext(read('js/security.js') + '\n;this.Security = Security;', ctx);
    return ctx.Security;
}

// ─────────────────────────────────────────────────────────────────────────────
// F1 — secrets leave the URL before analytics
// ─────────────────────────────────────────────────────────────────────────────

/** Run url-secrets.js against a fake page at `href`, sharing `store` (sessionStorage). */
function runUrlSecrets(href, store) {
    const calls = [];
    const loc = new URL(href);
    const ctx = vm.createContext({
        URL,
        location: { href: loc.href, pathname: loc.pathname, search: loc.search },
        history: { state: null, replaceState: (_s, _t, u) => calls.push(u) },
        sessionStorage: {
            getItem: (k) => (Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null),
            setItem: (k, v) => { store[k] = String(v); },
        },
        window: {},
    });
    vm.runInContext(read('js/url-secrets.js'), ctx);
    return { UrlSecrets: ctx.window.UrlSecrets, replaced: calls };
}

test('F1 review token: captured, removed from the URL, still readable on a same-tab reload', () => {
    const store = {};
    const first = runUrlSecrets('https://www.inkcartridges.co.nz/review?token=SIGNED.tok-123', store);
    assert.deepEqual(first.replaced, ['/review'], 'the token must be replaced out of the address');
    assert.equal(first.UrlSecrets.get('token'), 'SIGNED.tok-123');
    assert.doesNotMatch(JSON.stringify(store), /payment_intent_client_secret/);

    const reload = runUrlSecrets('https://www.inkcartridges.co.nz/review', store);
    assert.deepEqual(reload.replaced, [], 'a clean URL is left alone');
    assert.equal(reload.UrlSecrets.get('token'), 'SIGNED.tok-123', 'a reload of the cleaned URL keeps working in the tab');

    const elsewhere = runUrlSecrets('https://www.inkcartridges.co.nz/review', {});
    assert.equal(elsewhere.UrlSecrets.get('token'), null, 'a new tab has nothing to read');
});

test('F1 Stripe return: payment_intent + client secret removed; order + redirect_status stay; secret never stored', () => {
    const store = {};
    const href = 'https://www.inkcartridges.co.nz/order-confirmation?order=IC-2026-0001'
        + '&payment_intent=pi_123&payment_intent_client_secret=pi_123_secret_x&redirect_status=succeeded';
    const r = runUrlSecrets(href, store);
    assert.deepEqual(r.replaced, ['/order-confirmation?order=IC-2026-0001&redirect_status=succeeded']);
    assert.equal(r.UrlSecrets.get('payment_intent'), 'pi_123');
    assert.equal(r.UrlSecrets.get('payment_intent_client_secret'), null, 'nothing reads the client secret, so it is dropped');
    assert.doesNotMatch(JSON.stringify(store), /pi_123_secret/);

    const reload = runUrlSecrets('https://www.inkcartridges.co.nz/order-confirmation?order=IC-2026-0001&redirect_status=succeeded', store);
    assert.equal(reload.UrlSecrets.get('payment_intent'), 'pi_123');
    const otherOrder = runUrlSecrets('https://www.inkcartridges.co.nz/order-confirmation?order=IC-2026-0002', store);
    assert.equal(otherOrder.UrlSecrets.get('payment_intent'), null, 'another order never inherits the capture');
});

test('F1 url-secrets.js is synchronous and ABOVE every analytics tag on both pages', () => {
    for (const page of ['html/review.html', 'html/order-confirmation.html']) {
        const html = read(page);
        const tag = html.match(/<script([^>]*)src="\/js\/url-secrets\.js\?v=[^"]+"([^>]*)><\/script>/);
        assert.ok(tag, `${page} must load /js/url-secrets.js`);
        assert.doesNotMatch(tag[1] + tag[2], /\b(defer|async|type="module")\b/, `${page}: url-secrets.js must run during parsing`);
        const at = html.indexOf(tag[0]);
        for (const later of ['googletagmanager.com/gtag/js', '/js/gtag.js', '/js/consent-banner.js', '/js/cart-analytics.js', '/js/analytics.js']) {
            const i = html.indexOf(later);
            if (i !== -1) assert.ok(at < i, `${page}: url-secrets.js must come before ${later}`);
        }
    }
});

test('F1 page code reads the captured value first, the URL second', () => {
    assert.match(stripComments(read('js/review-page.js')),
        /const token = \(typeof UrlSecrets !== 'undefined' && UrlSecrets\.get\('token'\)\)\s*\|\| new URLSearchParams\(window\.location\.search\)\.get\('token'\);/);
    assert.match(stripComments(read('js/order-confirmation-page.js')),
        /const paymentIntentId = \(typeof UrlSecrets !== 'undefined' && UrlSecrets\.get\('payment_intent'\)\)\s*\|\| urlParams\.get\('payment_intent'\);/);
});

// ─────────────────────────────────────────────────────────────────────────────
// F2 — admin route allow-list
// ─────────────────────────────────────────────────────────────────────────────

const APP = read('js/admin/app.js');

function routeGuard() {
    const nav = APP.slice(APP.indexOf('const NAV_ITEMS = ['), APP.indexOf('// ---- Owner-only route gating'));
    const byKey = APP.match(/const NAV_BY_KEY = .*\n/)[0];
    const extra = APP.match(/const EXTRA_OWNER_ROUTES = .*\n/)[0];
    const redirects = APP.slice(APP.indexOf('const ROUTE_REDIRECTS = {'), APP.indexOf('// ---- Route allow-list'));
    const known = extractFn(APP, /function isKnownRoute\s*\(([^)]*)\)\s*\{/).full;
    const ctx = vm.createContext({});
    vm.runInContext(`${nav}\n${byKey}\n${extra}\n${redirects}\n${known}\nthis.isKnownRoute = isKnownRoute;`, ctx);
    return ctx.isKnownRoute;
}

test('F2 isKnownRoute rejects path tricks and unknown names, accepts real routes', () => {
    const isKnownRoute = routeGuard();
    for (const bad of ['./expenses', 'x/../pricing', 'Pricing', 'a/b', 'expenses/', '../pages/expenses', '__proto__', 'constructor', 'nope', '']) {
        assert.equal(isKnownRoute(bad), false, `"${bad}" must not be a route`);
    }
    for (const good of ['expenses', 'pricing', 'orders', 'dashboard', 'contacts', 'margin']) {
        assert.equal(isKnownRoute(good), true, `"${good}" is a real route`);
    }
});

test('F2 navigate() validates BEFORE the redirect map and the import', () => {
    const nav = extractFn(APP, /async function navigate\s*\(([^)]*)\)\s*\{/).body;
    assert.match(nav, /const knownRoute = isKnownRoute\(pageName\);/);
    assert.match(nav, /if \(knownRoute && ROUTE_REDIRECTS\[pageName\]\)/);
    assert.match(nav, /const page = knownRoute \? await loadPage\(pageName\) : null;/);
    assert.ok(nav.indexOf('isKnownRoute(pageName)') < nav.indexOf('ROUTE_REDIRECTS[pageName]'));
    assert.equal((APP.match(/loadPage\(/g) || []).length, 2, 'loadPage has one definition and one caller (navigate)');
});

// ─────────────────────────────────────────────────────────────────────────────
// F3 — DataTable default cell is escaped
// ─────────────────────────────────────────────────────────────────────────────

test('F3 a column without render() is escaped; render() columns, numbers and the dash fallback still show', () => {
    const src = read('js/admin/components/table.js').replace(/^export \{ DataTable \};?\s*$/m, '');
    const ctx = vm.createContext({ Security: securityGlobal(), document: { addEventListener() {}, removeEventListener() {} } });
    vm.runInContext(src + '\n;this.DataTable = DataTable;', ctx);
    const container = { innerHTML: '', querySelectorAll: () => [], querySelector: () => null };
    const t = new ctx.DataTable(container, {
        columns: [
            { key: 'keyword', label: 'Keyword' },
            { key: 'count', label: 'Count' },
            { key: 'missing', label: 'Missing' },
            { key: 'html', label: 'Rendered', render: () => '<strong>ok</strong>' },
        ],
    });
    t.setData([{ keyword: '<img src=x onerror=alert(1)>', count: 42 }]);
    const html = container.innerHTML;
    assert.doesNotMatch(html, /<img/, 'a raw cell value must not become markup');
    assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
    assert.match(html, />42<\/td>/);
    assert.match(html, />—<\/td>/);
    assert.match(html, /<strong>ok<\/strong>/, 'render() output is the column\'s own markup');
});

// ─────────────────────────────────────────────────────────────────────────────
// F4 + F7 — the two HTML sanitisers
// ─────────────────────────────────────────────────────────────────────────────

const RTE = read('js/admin/components/rich-text-editor.js');

test('F4 rich-text isSafeUrl keeps http(s)/mailto/relative and refuses script schemes', () => {
    const fn = extractFn(RTE, /function isSafeUrl\s*\(([^)]*)\)\s*\{/).full;
    const ctx = vm.createContext({});
    vm.runInContext(fn + '\n;this.isSafeUrl = isSafeUrl;', ctx);
    for (const ok of ['https://www.inkcartridges.co.nz/shop', 'http://x.nz', 'mailto:support@inkcartridges.co.nz', '/shop?brand=hp', 'page.html?a=b:c', '#top', '']) {
        assert.equal(ctx.isSafeUrl(ok), true, ok);
    }
    for (const bad of ['javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'java\tscript:alert(1)', ' \u0001javascript:alert(1)', 'data:text/html,<script>', 'vbscript:x']) {
        assert.equal(ctx.isSafeUrl(bad), false, JSON.stringify(bad));
    }
});

test('F4 sanitizeHTML parses inertly and strips script/iframe/…, on* and unsafe href/src', () => {
    const body = stripComments(extractFn(RTE, /function sanitizeHTML\s*\(\s*(html)\s*\)\s*\{/).body);
    assert.match(body, /new DOMParser\(\)\.parseFromString\(html == null \? '' : String\(html\), 'text\/html'\)/);
    assert.doesNotMatch(body, /document\.createElement\('div'\)|tmp\.innerHTML\s*=/, 'never parse into a live element');
    assert.match(body, /querySelectorAll\(UNSAFE_ELEMENTS\)\.forEach\(el => el\.remove\(\)\)/);
    assert.match(body, /\/\^on\/i\.test\(name\)/, 'every on* attribute goes');
    assert.match(body, /URL_ATTRS\.has\(name\.toLowerCase\(\)\) && !isSafeUrl\(value\)/);
    assert.match(body, /return tmp\.innerHTML;/, 'still returns an HTML string');
    const list = RTE.match(/const UNSAFE_ELEMENTS = '([^']+)'/)[1].split(/,\s*/);
    for (const tag of ['script', 'iframe', 'object', 'embed', 'link', 'meta', 'style', 'form', 'base']) {
        assert.ok(list.includes(tag), `UNSAFE_ELEMENTS must include ${tag}`);
    }
    assert.ok(RTE.match(/const URL_ATTRS = new Set\(\[([^\]]+)\]\)/)[1].includes("'href'"));
    assert.ok(RTE.match(/const URL_ATTRS = new Set\(\[([^\]]+)\]\)/)[1].includes("'src'"));
});

test('F4 the editor never puts unsanitised HTML into its live element', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'inkcartridges', 'js', 'admin', 'components', 'rich-text-editor.js'), 'utf8');
    const sinks = src.split('\n').filter((line) => /(editor|_editor)\.innerHTML\s*=/.test(line));
    assert.ok(sinks.length >= 4, 'expected the initial value, source toggle (both ways) and setValue sinks');
    for (const line of sinks) {
        assert.match(line, /sanitizeHTML\(|= normalized;/, `raw HTML reaches the live editor: ${line.trim()}`);
    }
});

test('F7 Security.sanitizeHtml: inert parse, small allow-list (no img), only http/https/mailto hrefs', () => {
    const src = read('js/security.js');
    const body = stripComments(extractFn(src, /\n\s+sanitizeHtml\s*\(([^)]*)\)\s*\{/).body);
    assert.match(body, /new DOMParser\(\)\.parseFromString\(String\(html\), 'text\/html'\)/);
    const allowed = body.match(/const allowed = new Set\(\[([^\]]+)\]\)/)[1].match(/'([A-Z0-9]+)'/g).map((s) => s.slice(1, -1)).sort();
    assert.deepEqual(allowed, ['A', 'B', 'BR', 'DIV', 'EM', 'H2', 'H3', 'H4', 'I', 'LI', 'OL', 'P', 'SPAN', 'STRONG', 'U', 'UL'].sort());
    assert.match(body, /querySelectorAll\('script, style, iframe, object, embed, link, meta, base, form/);
    assert.match(body, /el\.replaceWith\(\.\.\.el\.childNodes\)/, 'any other element is unwrapped, its text kept');
    assert.match(body, /if \(!\(el\.tagName === 'A' && name === 'href'\)\) el\.removeAttribute\(name\)/, 'every attribute but <a href> goes (on* included)');
    assert.match(body, /\/\^\(https\?:\|mailto:\)\/i\.test\(el\.getAttribute\('href'\) \|\| ''\)/);
    // The href allow-list, run: prefix-anchored, so javascript: and control-char tricks fail.
    const rx = /^(https?:|mailto:)/i;
    for (const ok of ['https://x.nz', 'HTTP://x.nz', 'mailto:support@inkcartridges.co.nz']) assert.ok(rx.test(ok), ok);
    for (const bad of ['javascript:alert(1)', ' javascript:alert(1)', '\u0001https://x', 'data:text/html,x', '/relative']) assert.ok(!rx.test(bad), bad);
});

test('F7 the PDP description_html sink passes through Security.sanitizeHtml', () => {
    const pdp = stripComments(read('js/product-detail-page.js'));
    const fn = extractFn(pdp, /\n\s+renderRibbonDescription\s*\(([^)]*)\)\s*\{/).body;
    assert.match(fn, /\$\{Security\.sanitizeHtml\(info\.description_html\)\}/);
    assert.doesNotMatch(fn, /\$\{info\.description_html\}/);
    // No other storefront sink renders description_html.
    const sinks = [];
    for (const dir of ['js', 'html']) {
        for (const f of fs.readdirSync(path.join(ROOT, dir))) {
            if (!/\.(js|html)$/.test(f)) continue;
            const s = stripComments(read(`${dir}/${f}`));
            if (/\$\{[^}]*description_html[^}]*\}/.test(s)) sinks.push(`${dir}/${f}`);
        }
    }
    assert.deepEqual(sinks, ['js/product-detail-page.js']);
});

// ─────────────────────────────────────────────────────────────────────────────
// F5 — SRI on jsPDF + autotable everywhere they load from jsDelivr
// ─────────────────────────────────────────────────────────────────────────────

const SRI = {
    'https://cdn.jsdelivr.net/npm/jspdf@2.5.2/dist/jspdf.umd.min.js': 'sha384-en/ztfPSRkGfME4KIm05joYXynqzUgbsG5nMrj/xEFAHXkeZfO3yMK8QQ+mP7p1/',
    'https://cdn.jsdelivr.net/npm/jspdf-autotable@3.8.4/dist/jspdf.plugin.autotable.min.js': 'sha384-Xl/CUCfJbzsngMp0CFxkmF0VW/8C160IsGujqeQlIhaGxKz2+JsIGORFqtCPeldF',
};

test('F5 static jsPDF/autotable tags carry integrity + crossorigin (admin shell and products stub)', () => {
    for (const page of ['html/admin/index.html', 'html/admin/products.html']) {
        const html = read(page);
        for (const [url, hash] of Object.entries(SRI)) {
            const tag = html.match(new RegExp(`<script[^>]*src="${url.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}"[^>]*>`));
            assert.ok(tag, `${page} loads ${url}`);
            assert.match(tag[0], new RegExp(`integrity="${hash.replace(/[+/]/g, '\\$&')}"`), `${page}: ${url} SRI`);
            assert.match(tag[0], /crossorigin="anonymous"/);
        }
        // Every jsDelivr script on the admin shell is pinned.
        for (const m of html.matchAll(/<script[^>]*src="https:\/\/cdn\.jsdelivr\.net[^"]*"[^>]*>/g)) {
            assert.match(m[0], /integrity="sha384-[A-Za-z0-9+/=]+"/, `${page}: ${m[0]}`);
        }
    }
});

test('F5 the lazy jsPDF loaders set the same SRI on the injected script', () => {
    for (const file of ['js/order-receipt.js', 'js/business-invoice-pdf.js', 'js/admin/pages/products.js']) {
        const src = stripComments(read(file));
        for (const hash of Object.values(SRI)) assert.ok(src.includes(hash), `${file} must carry ${hash}`);
        assert.match(src, /s\.integrity = /, `${file} must set integrity on the injected <script>`);
        assert.match(src, /s\.crossOrigin = 'anonymous'/, `${file} must set crossOrigin`);
    }
});

// ─────────────────────────────────────────────────────────────────────────────
// F8 — ribbon-brand image upload allow-list
// ─────────────────────────────────────────────────────────────────────────────

test('F8 uploadRibbonBrandImage refuses non-image extensions/MIME types before uploading', async () => {
    const api = read('js/admin/api.js');
    const { params, body } = extractFn(api, /\n\s+async uploadRibbonBrandImage\s*\(([^)]*)\)\s*\{/);
    const uploads = [];
    const sb = {
        storage: { from: () => ({
            upload: async (p, _f, opts) => { uploads.push([p, opts.contentType]); return { error: null }; },
            getPublicUrl: (p) => ({ data: { publicUrl: `https://cdn.example/${p}` } }),
        }) },
        from: () => ({ update: () => ({ eq: async () => ({ error: null }) }) }),
    };
    const ctx = vm.createContext({ Auth: { supabase: sb }, DebugLog: { warn() {} } });
    const upload = vm.runInContext(`(async function (${params}) ${body})`, ctx);

    for (const file of [
        { name: 'logo.svg', type: 'image/svg+xml' },
        { name: 'logo.html', type: 'text/html' },
        { name: 'logo.png', type: 'text/html' },
        { name: 'logo.html', type: 'image/png' },
        { name: 'logo.gif', type: 'image/svg+xml' },
        { name: 'logo.jpg', type: 'image/png' },
        { name: 'logo', type: 'image/png' },
    ]) {
        await assert.rejects(upload(7, file), /PNG, JPEG, WebP or GIF/, JSON.stringify(file));
    }
    assert.deepEqual(uploads, [], 'nothing reaches the public bucket when refused');

    await upload(7, { name: 'Logo.PNG', type: 'image/png' });
    await upload(7, { name: 'a.jpeg', type: 'image/jpeg' });
    await upload(7, { name: 'a.webp', type: 'image/webp' });
    assert.deepEqual(uploads, [
        ['ribbon-brands/7.png', 'image/png'],
        ['ribbon-brands/7.jpeg', 'image/jpeg'],
        ['ribbon-brands/7.webp', 'image/webp'],
    ]);
});

// ─────────────────────────────────────────────────────────────────────────────
// F9 — encoded PostgREST filters; sanitised admin hrefs
// ─────────────────────────────────────────────────────────────────────────────

test('F9a planner filters encode every interpolated value', () => {
    const api = stripComments(read('js/admin/api.js'));
    assert.match(api, /parts\.push\(`owner=eq\.\$\{encodeURIComponent\(owner\)\}`\)/);
    assert.doesNotMatch(api, /`owner=eq\.\$\{owner\}`/);
    assert.doesNotMatch(api, /planner_(tasks|notes)\?id=eq\.\$\{id\}/);
    assert.doesNotMatch(api, /due_date=(gte|lte)\.\$\{(fromDate|toDate)\}/);
});

test('F9b data-derived hrefs in cc2-links and page-copy pass Security.sanitizeUrl', () => {
    const links = stripComments(read('js/admin/pages/cc2-links.js'));
    const copy = stripComments(read('js/admin/pages/page-copy.js'));
    for (const [src, exprs] of [[links, ["r.url || '#'", 's.page_url', "row.url || '#'"]], [copy, ['doc.url', 'data.previewUrl', 'data.prUrl']]]) {
        for (const e of exprs) {
            assert.ok(src.includes(`href="\${esc(Security.sanitizeUrl(${e}))}"`), `href for ${e} must be sanitised`);
            assert.ok(!src.includes(`href="\${esc(${e})}"`), `bare escaped href for ${e} must be gone`);
        }
    }
});
