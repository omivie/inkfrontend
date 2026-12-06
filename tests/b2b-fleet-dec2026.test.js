/**
 * Business printer fleet (Dec 2026): storefront side. Source scans.
 * No benefit/price/comparison claim is hard-coded; sell-text comes from the API.
 */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const read = (p) => fs.readFileSync(path.join(__dirname, '..', 'inkcartridges', p), 'utf8');
// Built from halves so this file holds no banned word itself (the backend scans patch text).
const BANNED = new RegExp('\\b(' + [['cheap', 'er'], ['cheap', 'est'], ['sav', 'es?'], ['sav', 'ing'], ['be', 'st'],
    ['low', 'est'], ['guarant', 'eed?'], ['unbeat', 'able']].map((h) => h.join('')).join('|') + ')\\b|\\d\\s*%', 'i');
/** Text between two markers (inclusive start, exclusive end). */
const region = (src, start, end) => {
    const i = src.indexOf(start);
    assert.ok(i >= 0, `marker not found: ${start}`);
    const j = src.indexOf(end, i + start.length);
    assert.ok(j > i, `end marker not found: ${end}`);
    return src.slice(i, j);
};

test('vercel.json: business printer rewrites exist, /business still maps to /html/business', () => {
    const v = JSON.parse(read('vercel.json'));
    const rw = v.rewrites;
    const find = (s) => rw.find((r) => r.source === s);
    assert.strictEqual(find('/business/printers').destination, 'https://api.inkcartridges.co.nz/business/printers');
    assert.strictEqual(find('/business/printers/:brand/:printer').destination, 'https://api.inkcartridges.co.nz/business/printers/:brand/:printer');
    assert.strictEqual(find('/business').destination, '/html/business');
    // no header rule noindexes the new paths
    for (const h of v.headers || []) {
        if (/robots/i.test(JSON.stringify(h.headers))) {
            assert.ok(!new RegExp('^' + h.source + '$').test('/business/printers'), `noindex rule ${h.source} matches /business/printers`);
        }
    }
});

test('printers page sends unit_count / monthly_pages and handles ?add=', () => {
    const js = read('js/account.js');
    assert.match(js, /How many of this printer\?/);
    assert.match(js, /Pages per month \(optional\)/);
    assert.match(js, /updateUserPrinter\(btn\.dataset\.id, \{ unit_count: count, monthly_pages: pages \}\)/);
    assert.match(js, /rawPages === '' \? null/);
    assert.match(js, /searchParams\.get\('add'\)/);
    assert.match(js, /addUserPrinter\(\{ slug \}\)/);
    assert.match(js, /searchParams\.delete\('add'\)/);
});

test('business dashboard calls fleet, reorder and referral endpoints', () => {
    const js = read('js/business-page.js');
    assert.match(js, /\/api\/business\/fleet'/);
    assert.match(js, /\/api\/business\/fleet\/reorder', \{\}/);
    assert.match(js, /\/api\/business\/referral\/claim/);
    const html = read('html/business.html');
    assert.match(html, /Your printer fleet/);
    assert.match(html, /Add fleet supplies to cart/);
    assert.match(html, /href="\/account\/printers">Edit printers/);
    assert.match(html, /href="\/business\/printers">Business printer supplies by model/);
    assert.match(js, /No printers saved yet/);
    assert.match(js, /Businesses referred: /);
});

test('product page fleet block: sentences come only from the API', () => {
    const js = read('js/product-detail-page.js');
    const r = region(js, '// Business fleet block', 'this.syncPointsLine();');
    assert.match(r, /business_fleet/);
    assert.match(r, /bf\.detail/);
    assert.match(r, /Set up a business account/);
    const strings = r.match(/'[^']*'|`[^`]*`/g) || [];
    for (const s of strings) assert.ok(!BANNED.test(s), `banned wording in: ${s}`);
});

test('no banned wording in strings added to the fleet surfaces', () => {
    const regions = [
        region(read('js/business-page.js'), '// ── Referral capture', 'reload(what) {'),
        region(read('js/cart.js'), 'renderMarginOffers: function', 'Load cart from server'),
        region(read('js/account.js'), 'async saveFleetFields', 'Render large printer card'),
        read('html/business.html').slice(read('html/business.html').indexOf('id="fleet-section"'), read('html/business.html').indexOf('id="top-products-section"')),
    ];
    for (const r of regions) {
        const strings = r.match(/'[^'\n]*'|`[^`\n]*`|>[^<>\n]+</g) || [];
        for (const s of strings) assert.ok(!BANNED.test(s), `banned wording in: ${s}`);
    }
});

test('cart renders the fleet label and margin_offers', () => {
    const js = read('js/cart.js');
    assert.match(js, /fleet_price_applied: item\.fleet_price_applied === true/);
    assert.match(js, /item\.fleet_price_applied === true \? ' <span class="cart-item__fleet-price">Fleet price<\/span>'/);
    assert.match(js, /responseData\.margin_offers/);
    assert.match(js, /this\.renderMarginOffers\(cartItems\)/);
    assert.match(js, /data-margin-offer-add/);
    assert.match(js, /quantity: Number\(btn\.dataset\.quantity\)/);
    // The offer row is captioned with the product page's heading, word for word (no savings text).
    assert.ok(js.includes('<span class="compat-alt__facts">Our compatible version</span>'));
    assert.ok(read('js/product-detail-page.js').includes("'Our compatible version'"));
});

test('fleet reorder says why nothing was added', () => {
    const js = read('js/business-page.js');
    assert.match(js, /d\.printers_without_supplies/);
    assert.ok(js.includes("'Nothing was added to your cart.'"));
    assert.ok(js.includes('We have no supplies available right now for ${none} of your printers.'));
    assert.ok(!/\$\{esc\(added\)\} line\$\{added === 1 \? '' : 's'\} added to your cart` \+ \(skipped \? `, \$\{esc\(skipped\)\} skipped` : ''\) \+ '\. <a/.test(js), 'the bare "0 lines added" message is back');
});

test('referral capture: regex, storage key, claim handling', () => {
    const js = read('js/business-page.js');
    assert.ok(js.includes('/^[A-HJ-NP-Z2-9]{8}$/i'));
    assert.match(js, /localStorage\.setItem\('ink_b2b_ref', ref\.toUpperCase\(\)\)/);
    assert.match(js, /removeItem\('ink_b2b_ref'\)/);
    assert.match(js, /INVALID_REFERRAL_CODE/);
    assert.match(js, /referral\/claim', \{ code \}/);
    // The account row exists only after approval: the claim runs once the fleet card has loaded
    // (an active account), never at page load or at application time, where a 400 would burn the code.
    assert.equal((js.match(/this\.claimReferral\(\)/g) || []).length, 1);
    assert.match(js, /card\.hidden = false;\s*this\.claimReferral\(\);/);
});

test('style hooks: the five fleet elements have rules in pages.css', () => {
    const css = read('css/pages.css');
    for (const sel of ['.printer-card__fleet', '#fleet-section', '.product-value-lines__fleet', '.cart-margin-offer', '.cart-item__fleet-price']) {
        assert.ok(css.includes(sel), `pages.css lacks ${sel}`);
    }
});
