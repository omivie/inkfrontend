/**
 * ERR-408 — the backend's FE patch series 0011–0030, rebuilt from its 29 Nov
 * 2026 note (§4 live check, §5 list). The patch files themselves never reached
 * this repo; each fix below is written from the note's description of the bug
 * and the code it points at. 0010 was already live. 0030 (consent) is ERR-407
 * (tests/consent-mode-sep2026.test.js §7, tests/uet-tag-sep2026.test.js §5c).
 * 0011, 0013, 0016, 0023, 0024, 0026 and 0029 are only NAMED in the note —
 * not rebuilt; the 29 Nov reply asks the backend to resend them.
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..', 'inkcartridges');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

/** Extract `name(args) { … }` from an object-literal source by brace matching. */
function method(src, name) {
    const at = src.indexOf(`    ${name}(`);
    assert.ok(at >= 0, `${name} not found`);
    const open = src.indexOf('{', src.indexOf(')', at));
    let depth = 0;
    for (let i = open; i < src.length; i++) {
        if (src[i] === '{') depth++;
        else if (src[i] === '}' && --depth === 0) return src.slice(at, i + 1).trim();
    }
    throw new Error(`unbalanced ${name}`);
}

// ── 0012 ────────────────────────────────────────────────────────────────────
test('0012: a spaces-only ?q= is no search (browse page, no "Search:" crumb)', () => {
    const src = read('js/shop-page.js');
    assert.match(src, /this\.state\.search = \(params\.get\('search'\) \|\| params\.get\('q'\) \|\| ''\)\.trim\(\) \|\| null;/);
    const parse = (qs) => { const params = new URLSearchParams(qs); return (params.get('search') || params.get('q') || '').trim() || null; };
    assert.equal(parse('q=%20%20'), null);
    assert.equal(parse('q=+tn258+'), 'tn258');
    assert.equal(parse(''), null);
});

// ── 0014 ────────────────────────────────────────────────────────────────────
test('0014: a failed log-in never calls signUp (it created accounts for strangers)', () => {
    const src = strip(read('js/login-page.js'));
    const loginBlock = src.slice(src.indexOf("getElementById('login-form')"), src.indexOf("getElementById('register-form')"));
    assert.ok(loginBlock.length > 200, 'login block located');
    assert.doesNotMatch(loginBlock, /signUp\(/);
    assert.match(loginBlock, /Email not confirmed/, 'the real unverified signal still gets the resend offer');
});

// ── 0015 ────────────────────────────────────────────────────────────────────
test('0015: every form with a password field posts — a password never lands in the address bar', () => {
    const htmlDir = path.join(ROOT, 'html');
    const files = [];
    const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (e.name.endsWith('.html')) files.push(p); } };
    walk(htmlDir);
    const offenders = [];
    let checked = 0;
    for (const f of files) {
        const html = fs.readFileSync(f, 'utf8');
        for (const m of html.matchAll(/<form\b[^>]*>[\s\S]*?<\/form>/g)) {
            if (!/type="password"/.test(m[0])) continue;
            checked++;
            const tag = m[0].slice(0, m[0].indexOf('>') + 1);
            if (!/method="post"/i.test(tag)) offenders.push(`${path.relative(htmlDir, f)}: ${tag.slice(0, 80)}`);
        }
    }
    assert.ok(checked >= 4, `found ${checked} password forms`);
    assert.deepEqual(offenders, []);
});

// ── 0017 / 0028 ─────────────────────────────────────────────────────────────
function loadLoginUrl(pathname, search) {
    const src = read('js/auth.js');
    const ctx = { window: { location: { pathname, search, origin: 'https://www.inkcartridges.co.nz' } }, URL, encodeURIComponent };
    vm.createContext(ctx);
    vm.runInContext(`globalThis.o = { ${method(src, 'loginUrl')} };`, ctx);
    return (...a) => ctx.o.loginUrl(...a);
}

test('0017/0028: the sign-in redirect keeps the page\'s query', () => {
    assert.equal(loadLoginUrl('/account/orders', '?x=1')(), '/account/login?redirect=%2Faccount%2Forders%3Fx%3D1');
    assert.equal(loadLoginUrl('/account/order-detail', '?id=ORD-1')(), '/account/login?redirect=%2Faccount%2Forder-detail%3Fid%3DORD-1');
    assert.equal(loadLoginUrl('/account', '')(null, '&tab=register'), '/account/login?redirect=%2Faccount&tab=register');
});

test('0017/0028: an absolute or protocol-relative target keeps only its own path', () => {
    const u = loadLoginUrl('/x', '');
    assert.equal(u('https://evil.example/phish?a=1'), '/account/login?redirect=%2Fphish%3Fa%3D1');
    assert.equal(u('//evil.example/p'), '/account/login?redirect=%2Fp');
});

test('0017/0028: every "sign in to see this page" redirect goes through Auth.loginUrl', () => {
    for (const f of ['js/account.js', 'js/account-reviews-page.js', 'js/favourites-page.js', 'js/track-order-page.js', 'js/loyalty-page.js', 'js/order-detail-page.js']) {
        const src = strip(read(f));
        assert.match(src, /Auth\.loginUrl\(/, f);
        assert.doesNotMatch(src, /\/account\/login\?redirect=' \+ encodeURIComponent\(window\.location\.pathname\)/, f);
    }
    assert.match(read('js/auth.js'), /window\.location\.href = this\.loginUrl\(redirectUrl\);/, 'requireAuth uses it too');
});

// ── 0018 ────────────────────────────────────────────────────────────────────
test('0018: verify-email no longer throws on a missing #current-year, and waits on readyPromise', () => {
    const src = strip(read('js/verify-email-page.js'));
    assert.doesNotMatch(src, /current-year/);
    assert.doesNotMatch(src, /await Auth\.initialized/, 'Auth.initialized is a boolean');
    assert.match(src, /Promise\.resolve\(Auth\.readyPromise\)\.then\(/);
    // NOT awaited before the hash-callback listener: auth.js emits SIGNED_IN
    // during init, before readyPromise resolves (review finding, 30 Nov).
    const handler = src.slice(src.indexOf("addEventListener('DOMContentLoaded'"));
    const listen = handler.indexOf('onAuthStateChange(');
    assert.ok(listen > 0, 'listener present');
    assert.doesNotMatch(handler.slice(0, listen), /await Auth\.readyPromise/);
    const html = read('html/account/verify-email.html');
    assert.match(html, /id="resend-btn"/);
});

// ── 0019 ────────────────────────────────────────────────────────────────────
test('0019: a 404 product gets a not-found title, noindex and no canonical', () => {
    const src = read('js/product-detail-page.js');
    const removed = [];
    const robots = { attrs: { content: 'index, follow' }, setAttribute(k, v) { this.attrs[k] = v; } };
    const doc = {
        title: 'Product | InkCartridges.co.nz',
        querySelector: (sel) => (sel === 'meta[name="robots"]' ? robots : null),
        querySelectorAll: () => [{ remove: () => removed.push('canonical') }, { remove: () => removed.push('hreflang') }],
        head: { appendChild() {} },
    };
    const ctx = { document: doc };
    vm.createContext(ctx);
    vm.runInContext(`globalThis.o = { ${method(src, 'markNotFound')} };`, ctx);
    ctx.o.markNotFound();
    assert.equal(doc.title, 'Product not found | InkCartridges.co.nz');
    assert.equal(robots.attrs.content, 'noindex, follow');
    assert.deepEqual(removed, ['canonical', 'hreflang']);
});

test('0019: only a genuine 404 marks it — a 5xx/network failure is not a removal', () => {
    const pdp = read('js/product-detail-page.js');
    assert.match(pdp, /if \(response && response\.not_found === true\) this\.markNotFound\(\);/);
    assert.doesNotMatch(pdp.slice(pdp.indexOf("this.showError('Failed to load product')") - 200, pdp.indexOf("this.showError('Failed to load product')")), /markNotFound/);
    assert.match(read('js/api.js'), /\{ not_found: true \}\);/, 'API.getProduct flags the genuine-missing branch');
});

// ── 0020 ────────────────────────────────────────────────────────────────────
test('0020: /faq FAQPage JSON-LD carries every visible question, word for word', () => {
    const html = read('html/faq.html');
    const ld = JSON.parse(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(html)[1]);
    const decode = (s) => s.replace(/<br\s*\/?>/g, ' ').replace(/<\/(p|li)>/g, ' ').replace(/<[^>]+>/g, '')
        .replace(/&rsquo;/g, '’').replace(/&lsquo;/g, '‘').replace(/&ldquo;/g, '“').replace(/&rdquo;/g, '”')
        .replace(/&mdash;/g, '—').replace(/&ndash;/g, '–').replace(/&amp;/g, '&').replace(/&nbsp;/g, ' ')
        .replace(/\s+/g, ' ').trim();
    const visible = [...html.matchAll(/<details class="faq-item"[^>]*>\s*<summary>([\s\S]*?)<\/summary>\s*<div class="faq-item__body">([\s\S]*?)<\/div>\s*<\/details>/g)]
        .map((m) => [decode(m[1]), decode(m[2])]);
    assert.equal(visible.length, 20);
    assert.equal(ld.mainEntity.length, visible.length);
    ld.mainEntity.forEach((q, i) => {
        assert.equal(q.name, visible[i][0], `question ${i + 1}`);
        assert.equal(q.acceptedAnswer.text, visible[i][1], `answer ${i + 1}`);
    });
});

// ── 0021 ────────────────────────────────────────────────────────────────────
test('0021: Escape closes the open mobile menu and returns focus to the toggle', () => {
    const src = read('js/main.js');
    const nav = src.slice(src.indexOf('function initNavigation()'), src.indexOf('function initNavigation()') + 3000);
    assert.match(nav, /e\.key !== 'Escape' \|\| !navMenu \|\| !navMenu\.classList\.contains\('is-open'\)/);
    assert.match(nav, /navMenu\.classList\.remove\('is-open'\);[\s\S]{0,200}navToggle\.focus\(\);/);
});

// ── 0022 / 0027 ─────────────────────────────────────────────────────────────
test('0022/0027: an empty or spaces-only finder submit stays on the page (native required + pattern)', () => {
    // BOTH homepages: / serves inkcartridges/index.html; html/index.html is its twin.
    for (const f of ['index.html', 'html/index.html']) {
        const page = read(f);
        const cart = page.slice(page.indexOf('id="cartridge-code-input"'), page.indexOf('id="cartridge-code-input"') + 900);
        assert.match(cart, /required/, f);
        assert.match(cart, /pattern="\.\*\\S\.\*"/, f);
    }
    const idx = read('index.html');
    const shop = read('html/shop.html');
    const inp = shop.slice(shop.indexOf('id="landing-printer-search-input"'), shop.indexOf('id="landing-printer-search-input"') + 400);
    assert.match(inp, /required pattern="\.\*\\S\.\*"/);
    // The pattern rejects whitespace-only and accepts real input.
    const re = /^(?:.*\S.*)$/;
    assert.equal(re.test('   '), false);
    assert.equal(re.test('HP 63'), true);
    // Neither form opts out of validation.
    assert.doesNotMatch(idx.slice(idx.indexOf('ink-finder__cartridge-form') - 50, idx.indexOf('ink-finder__cartridge-form') + 120), /novalidate/);
    assert.doesNotMatch(shop.slice(shop.indexOf('id="landing-printer-search-form"') - 80, shop.indexOf('id="landing-printer-search-form"') + 120), /novalidate/);
});

// ── 0025 ────────────────────────────────────────────────────────────────────
test('0025: order detail waits for the session before GET /api/orders/:id', () => {
    const src = strip(read('js/order-detail-page.js'));
    const init = src.slice(src.indexOf('async init()'), src.indexOf('async loadOrder('));
    const wait = init.indexOf('await Auth.readyPromise');
    const load = init.indexOf('await this.loadOrder(orderNumber)');
    assert.ok(wait > 0 && load > wait, 'readyPromise is awaited before the order request');
    assert.match(init, /if \(!Auth\.isAuthenticated\(\)\) \{\s*window\.location\.href = Auth\.loginUrl\(\);/);
});
