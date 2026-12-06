/**
 * Soft 404, Dec 2026: /shop?printer_slug=<slug> with no brand was a 200 app shell
 * for crawlers (Search Console failed its validation on exactly this shape).
 * It now goes to the backend's redirects router, like the legacy ?printer= shape:
 * a known printer 301s to /shop?brand=&printer_slug=, an unknown one to /shop?search=.
 */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const vercel = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'inkcartridges', 'vercel.json'), 'utf8'));
const keys = (list) => (list || []).filter((c) => c.type === 'query').map((c) => c.key).sort();

test('a bare ?printer_slug= (no brand) is rewritten to the backend redirects router', () => {
    const rule = vercel.rewrites.find((r) => r.source === '/shop' && keys(r.has).join() === 'printer_slug');
    assert.ok(rule, 'rewrite for /shop with printer_slug is missing');
    assert.strictEqual(rule.destination, 'https://api.inkcartridges.co.nz/shop');
    // With a brand it is the canonical printer URL and must stay on the storefront:
    // without this the backend's 301 target would be rewritten again (a loop).
    assert.deepStrictEqual(keys(rule.missing), ['brand', 'printer']);
});

test('the rule sits before any catch-all /shop rewrite, beside the legacy ?printer= rule', () => {
    const rw = vercel.rewrites;
    const bare = rw.findIndex((r) => r.source === '/shop' && keys(r.has).join() === 'printer_slug');
    const legacy = rw.findIndex((r) => r.source === '/shop' && keys(r.has).join() === 'printer');
    assert.ok(legacy >= 0 && bare === legacy + 1, 'expected directly after the ?printer= rule');
    const plain = rw.findIndex((r) => r.source === '/shop' && !r.has);
    assert.ok(plain === -1 || bare < plain, 'a plain /shop rewrite would shadow it');
});
