/**
 * Soft 404 -> real 404: a crawler on a product/printer the backend prerender
 * answers 404 for gets HTTP 404 + noindex, not the indexable SPA shell.
 * Brand/category/shop 404s keep the fall-through; humans are untouched.
 *
 * Run: node --test tests/soft-404-real-404-dec2026.test.js
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const SRC = fs.readFileSync(path.join(__dirname, '..', 'inkcartridges', 'middleware.js'), 'utf8');
const GOOGLEBOT = 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)';
const HUMAN = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Safari/605.1.15';

let fn = null;
let tmp = null;
async function middleware() {
    if (fn) return fn;
    tmp = path.join(os.tmpdir(), `ic-mw-soft404-${process.pid}-${Date.now()}.mjs`);
    fs.writeFileSync(tmp, SRC);
    fn = (await import(`file://${tmp}`)).default;
    return fn;
}
test.after(() => { if (tmp && fs.existsSync(tmp)) fs.unlinkSync(tmp); });

const req = (p, ua) => ({
    url: `https://www.inkcartridges.co.nz${p}`,
    headers: { get: (n) => (String(n).toLowerCase() === 'user-agent' ? ua : null) },
});

async function run(p, backend, ua = GOOGLEBOT) {
    const mw = await middleware();
    const seen = [];
    const original = globalThis.fetch;
    globalThis.fetch = async (target) => { seen.push(String(target)); return backend(); };
    try { return { res: await mw(req(p, ua)), seen }; } finally { globalThis.fetch = original; }
}
const status = (s, headers) => () => new Response(s === 301 ? null : '<html>x</html>', { status: s, headers });

for (const p of [
    '/products/zz/NOSUCHSKU',
    '/product/zz-not-a-slug',
    '/p/NOSUCHSKU',
    '/html/product?sku=NOSUCHSKU',
    '/shop?brand=hp&printer_slug=zz-not-a-printer',
]) {
    test(`crawler + backend 404 on ${p} => real 404 + noindex`, async () => {
        const { res } = await run(p, status(404));
        assert.ok(res, 'middleware must answer');
        assert.equal(res.status, 404);
        assert.equal(res.headers.get('x-robots-tag'), 'noindex');
        assert.equal(res.headers.get('x-prerender-not-found'), 'true');
        assert.match(await res.text(), /noindex/);
        const cc = res.headers.get('cache-control');
        assert.doesNotMatch(cc, /s-maxage|max-age=[1-9]/);
    });
}

test('crawler + backend 404 on a brand page falls through (unchanged)', async () => {
    const { res } = await run('/shop?brand=zz-not-a-brand', status(404));
    assert.equal(res, undefined);
});

test('backend 500 and 429 on a product still 503', async () => {
    for (const s of [500, 429]) {
        const { res } = await run('/products/zz/NOSUCHSKU', status(s));
        assert.equal(res.status, 503);
    }
});

test('backend 200 still the prerender body', async () => {
    const { res } = await run('/products/zz/SOMESKU', status(200));
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('x-prerendered'), 'true');
});

test('backend 301 still passed through as 301', async () => {
    const { res } = await run('/p/SOMESKU', status(301, { Location: 'https://www.inkcartridges.co.nz/products/new/SOMESKU' }));
    assert.equal(res.status, 301);
    assert.equal(res.headers.get('x-prerender-redirect'), 'true');
});

test('human UA: no fetch, no response', async () => {
    const { res, seen } = await run('/products/zz/NOSUCHSKU', status(404), HUMAN);
    assert.equal(res, undefined);
    assert.equal(seen.length, 0);
});
