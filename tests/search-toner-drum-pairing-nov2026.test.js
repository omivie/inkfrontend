'use strict';
/**
 * ERR-405 (2026-11-29) — /search for a toner or drum code shows its partners.
 *
 * Measured live: /api/search/smart?q=TN1070 = 2 toners, ?q=DR1070 = 2 drums,
 * while /shop?brand=brother&category=toner&code=TN1070 = 2 toners + 2 drums.
 * The /shop code pages pair correctly (sweep 2026-11-29: 293 tiles, 0 missing);
 * search did not pair at all. ShopPage._searchPartnerRows asks the backend's
 * paired listing (the code page's own call) and the search page appends the
 * partner-type rows. The FE computes no pairing.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { SeriesCodes } = require('../inkcartridges/js/utils.js');

const SHOP_SRC = fs.readFileSync(path.join(__dirname, '..', 'inkcartridges', 'js', 'shop-page.js'), 'utf8');

function extractMethod(src, name) {
    const re = new RegExp(`\\n\\s+(?:async\\s+)?${name}\\s*\\(([^)]*)\\)\\s*\\{`);
    const m = re.exec(src);
    assert.ok(m, `${name}() must exist`);
    const open = m.index + m[0].length - 1;
    let depth = 0;
    for (let i = open; i < src.length; i++) {
        if (src[i] === '{') depth++;
        else if (src[i] === '}' && --depth === 0) {
            return `${/async\s/.test(m[0]) ? 'async ' : ''}${name}(${m[1]}) ${src.slice(open, i + 1)}`;
        }
    }
    throw new Error(`unbalanced ${name}`);
}

function load(getShopData) {
    const calls = [];
    const warnings = [];
    const API = { getShopData: async (params) => { calls.push(params); return getShopData(params); } };
    const DebugLog = { warn: (m) => warnings.push(m) };
    const window = { SeriesCodes };
    // eslint-disable-next-line no-new-func
    const obj = new Function('API', 'DebugLog', 'window',
        `return { ${extractMethod(SHOP_SRC, '_searchPartnerRows')} };`)(API, DebugLog, window);
    return { obj, calls, warnings };
}

const brother = { slug: 'brother' };
const row = (sku, product_type, series_codes) => ({ sku, product_type, series_codes, brand: brother });
const TONERS = [row('GTN1070BK', 'toner_cartridge', ['TN1070']), row('CTN1070BK', 'toner_cartridge', ['TN1070'])];
const DRUMS = [row('GDR1070BK', 'drum_unit', ['DR1070', 'TN1070']), row('CDR1070BK', 'drum_unit', ['DR1070', 'TN1070'])];
const PAIRED = { ok: true, data: { products: [...DRUMS, ...TONERS] } };

test('a toner code search appends the drums from the backend paired listing', async () => {
    const { obj, calls } = load(async () => PAIRED);
    const out = await obj._searchPartnerRows(TONERS, 'tn1070');
    assert.deepEqual(calls, [{ brand: 'brother', category: 'toner', code: 'TN1070', limit: 200 }]);
    assert.deepEqual(out.rows.map((p) => p.sku), ['GDR1070BK', 'CDR1070BK']);
    assert.equal(out.status, 'added');
});

test('a drum code search appends the toners; "brother dr-1070" and XL forms count', async () => {
    const { obj, calls } = load(async () => PAIRED);
    const out = await obj._searchPartnerRows(DRUMS, 'brother dr-1070');
    assert.equal(calls[0].category, 'drums');
    assert.equal(calls[0].code, 'DR1070');
    assert.deepEqual(out.rows.map((p) => p.sku), ['GTN1070BK', 'CTN1070BK']);
    const xl = load(async () => PAIRED);
    assert.equal((await xl.obj._searchPartnerRows(TONERS, 'TN1070XL')).status, 'added');
});

test('"dr251cl" names the DR251 series (letters after the code); "tn2530" never names TN253', async () => {
    const dr = [row('CDR251CLBK', 'drum_unit', ['DR251'])];
    const { obj, calls } = load(async () => ({ ok: true, data: { products: [row('GTN251BK', 'toner_cartridge', ['TN251'])] } }));
    const out = await obj._searchPartnerRows(dr, 'dr251cl');
    assert.equal(calls[0].code, 'DR251');
    assert.equal(out.code, 'DR251');
    assert.deepEqual(out.rows.map((p) => p.sku), ['GTN251BK']);
    assert.equal((await obj._searchPartnerRows([row('GTN253BK', 'toner_cartridge', ['TN253'])], 'tn2530')).status, 'none');
    assert.equal(calls.length, 1);
});

test('rows already on the page are not added twice', async () => {
    const { obj } = load(async () => PAIRED);
    const out = await obj._searchPartnerRows([...TONERS, DRUMS[0]], 'tn1070');
    assert.deepEqual(out.rows.map((p) => p.sku), ['CDR1070BK']);
});

test('a word query, an ink row, or a code no row carries asks nothing', async () => {
    const { obj, calls } = load(async () => PAIRED);
    assert.equal((await obj._searchPartnerRows(TONERS, 'brother toner')).status, 'none');
    assert.equal((await obj._searchPartnerRows([row('GLC3317BK', 'ink_cartridge', ['LC3317'])], 'lc3317')).status, 'none');
    // DR258: no drum carries it (catalogue gap), so the toner rows on screen do not trigger a lookup.
    assert.equal((await obj._searchPartnerRows([row('GDR2530BK', 'drum_unit', ['DR2530'])], 'dr258')).status, 'none');
    assert.equal(calls.length, 0);
});

test('a failed lookup keeps the search rows, says failed (never "no drums") and warns', async () => {
    const { obj, warnings } = load(async () => { throw Object.assign(new Error('x'), { code: 'RATE_LIMITED' }); });
    const out = await obj._searchPartnerRows(TONERS, 'tn1070');
    assert.equal(out.status, 'failed');
    assert.deepEqual(out.rows, []);
    assert.match(warnings[0], /partner lookup failed for brother toner TN1070/);
    const notOk = load(async () => ({ ok: false }));
    assert.equal((await notOk.obj._searchPartnerRows(TONERS, 'tn1070')).status, 'failed');
});

test('the search page appends the rows on page 1 and shows a note when the lookup failed', () => {
    assert.match(SHOP_SRC, /if \(requestedPage === 1 && products\.length\) \{\s*partners = await this\._searchPartnerRows\(products, searchQuery\);/);
    assert.match(SHOP_SRC, /if \(partners\.rows\.length\) products = products\.concat\(partners\.rows\);/);
    assert.match(SHOP_SRC, /if \(partners && partners\.status === 'failed'\) this\.renderPartnerFailedNote\(partners\);/);
});
