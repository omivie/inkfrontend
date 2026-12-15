/**
 * Brand page printer-model directory (crawler/human parity with the backend prerender).
 * Run with: node --test tests/brand-printer-directory-dec2026.test.js
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SRC = fs.readFileSync(path.resolve(__dirname, '..', 'inkcartridges/js/shop-page.js'), 'utf8');
const API_SRC = fs.readFileSync(path.resolve(__dirname, '..', 'inkcartridges/js/api.js'), 'utf8');

function methodSource(name) {
    const m = new RegExp(`\\n {8}(async )?${name}\\(`).exec(SRC);
    assert.ok(m, `${name} must exist`);
    const start = m.index + 1;
    let depth = 0;
    for (let j = SRC.indexOf('{\n', start); j < SRC.length; j++) {
        if (SRC[j] === '{') depth++;
        else if (SRC[j] === '}' && --depth === 0) return SRC.slice(start, j + 1).trim();
    }
    assert.fail('unbalanced');
}

const escapeHtml = (s) => String(s).replace(/[&<>"'/`]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#x27;', '/': '&#x2F;', '`': '&#96;' }[c]));

function make(answer, nav = { v: 1 }) {
    const inserted = [];
    const host = { querySelectorAll: () => ({ forEach() {} }) };
    const grid = { parentNode: host, insertAdjacentHTML: (w, h) => inserted.push([w, h]) };
    const sandbox = {
        Security: { escapeHtml },
        DebugLog: { warn() {} },
        API: { getPrinterDirectory: async () => answer() },
    };
    vm.createContext(sandbox);
    const shop = vm.runInContext(`({
        state: { brand: 'hp' }, navigationVersion: 1, elements: {},
        ${methodSource('_printerDirectoryHtml')},
        ${methodSource('_loadBrandPrinterDirectory')}
    })`, sandbox);
    shop.elements.categoriesGrid = grid;
    return { shop, inserted };
}

const DATA = { brand: { name: 'HP', slug: 'hp' }, total: 2, printers: [
    { slug: 'laserjet-1020', display_name: 'LaserJet 1020' },
    { slug: 'x&y"<b>', display_name: '<img src=x onerror=1>' },
] };

test('renders details/summary/ul markup with encoded hrefs and escaped text', () => {
    const { shop } = make(() => null);
    const html = shop._printerDirectoryHtml(DATA);
    assert.match(html, /^<details class="brand-printer-directory"><summary>Find HP supplies by printer model \(2\)<\/summary><ul>/);
    assert.ok(html.includes('href="/shop?brand=hp&amp;printer_slug=laserjet-1020">LaserJet 1020</a>'));
    assert.ok(html.includes('printer_slug=x%26y%22%3Cb%3E'));
    assert.ok(!html.includes('<img'));
});

test('empty list or missing brand renders nothing', () => {
    const { shop } = make(() => null);
    assert.equal(shop._printerDirectoryHtml({ brand: DATA.brand, printers: [], total: 0 }), '');
    assert.equal(shop._printerDirectoryHtml(null), '');
});

test('inserts after the grid on success; nothing on error, 404, throw or stale navigation', async () => {
    let r = make(() => ({ ok: true, data: DATA }));
    await r.shop._loadBrandPrinterDirectory(1);
    assert.equal(r.inserted.length, 1);
    assert.equal(r.inserted[0][0], 'afterend');

    for (const answer of [() => ({ ok: false, status: 404 }), () => { throw new Error('x'); }]) {
        r = make(answer);
        await r.shop._loadBrandPrinterDirectory(1);
        assert.equal(r.inserted.length, 0);
    }
    r = make(() => ({ ok: true, data: DATA }));
    r.shop.navigationVersion = 2;
    await r.shop._loadBrandPrinterDirectory(1);
    assert.equal(r.inserted.length, 0, 'stale navVersion is dropped');
});

test('loadCategories kicks the directory after the tiles; api wrapper hits the directory route', () => {
    const lc = methodSource('loadCategories');
    assert.ok(lc.indexOf('levelCategories.hidden = false') < lc.indexOf('_loadBrandPrinterDirectory(navVersion)'));
    assert.match(API_SRC, /getPrinterDirectory\(brand\)[\s\S]{0,200}\/api\/printers\/directory\//);
});
