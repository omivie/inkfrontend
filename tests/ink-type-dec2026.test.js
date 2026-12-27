/**
 * Ink type (pigment / dye) on compatible ink — owner, 21 Dec 2026
 * ================================================================
 *
 * The owner sets `ink_type` (pigment | dye) per product in the admin product
 * editor (backend migration 263). The PDP prints the matching paragraph below
 * Add (CSS order 1, like the LC436 chip notice).
 *
 *   1. renderInkType: pigment / dye copy for compatible rows, inserted after
 *      .product-info__header (CSS order 1 = below Add); the owner's exact
 *      LC436 wording on LC436 pigment rows; NOTHING for genuine rows, null,
 *      an unknown value, or a second call (no duplicate block).
 *   2. Admin editor: one "Ink type" select (#edit-ink-type) in the shared
 *      sourcing fields, prefilled from the row, and the ONE payload reader
 *      (sourcingPayload) sends `ink_type` on create and edit.
 *
 * Run with: node --test tests/ink-type-dec2026.test.js
 */

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const READ = (rel) => fs.readFileSync(path.join(ROOT, 'inkcartridges', rel), 'utf8');

// Lift renderInkType out of the PDP controller and run it against a stub DOM.
function loadRenderInkType() {
    const src = READ('js/product-detail-page.js');
    const m = src.match(/\n {8}renderInkType\(info\) \{\n([\s\S]*?)\n {8}\},\n/);
    assert.ok(m, 'renderInkType(info) must exist in product-detail-page.js');
    // eslint-disable-next-line no-new-func
    return new Function('document', 'info', m[1]);
}

function run(info) {
    const inserted = [];
    let block = null;
    const document = {
        getElementById(id) {
            return id === 'ink-type' ? block : null;
        },
        querySelector(sel) {
            if (sel !== '.product-info__header') return null;
            return { insertAdjacentHTML(pos, html) { inserted.push({ pos, html }); block = {}; } };
        }
    };
    const fn = loadRenderInkType();
    fn(document, info);
    return { inserted, again: () => fn(document, info) };
}

const LC436_TEXT = 'The pigmented LC436P ink range can be advantageous when prints need to last or withstand handling. Compared with dye ink, it generally offers:';
const LC436_NB = 'Don\'t mix the LC436P pigment inks with the standard more common LC436 dye ink range as mixing ink types can cause poor results or loss of pigment suspension causing printhead problems.';

test('pigment compatible row: pigment heading + generic pigment paragraph', () => {
    const { inserted } = run({ source: 'compatible', ink_type: 'pigment', sku: 'C220XLBK', name: 'Epson Compatible 220XL Black' });
    assert.equal(inserted.length, 1);
    assert.equal(inserted[0].pos, 'afterend');
    assert.match(inserted[0].html, /id="ink-type"/);
    assert.match(inserted[0].html, /Ink type: Pigment-based/);
    assert.match(inserted[0].html, /Pigment ink can be advantageous/);
    assert.match(inserted[0].html, /<strong>NB:<\/strong> Don't mix pigment inks with dye inks as mixing/);
    assert.doesNotMatch(inserted[0].html, /LC43[67]/);
});

test('LC436 pigment row: the owner\'s exact LC436 wording', () => {
    const { inserted } = run({ source: 'compatible', ink_type: 'pigment', sku: 'CLC436XLPBK', name: 'Brother Pigment Compatible LC436XL Black' });
    assert.equal(inserted.length, 1);
    assert.ok(inserted[0].html.includes(LC436_TEXT));
    assert.ok(inserted[0].html.includes(LC436_NB));
    assert.match(inserted[0].html, /<li>Better resistance to water and smudging\.<\/li>/);
    assert.match(inserted[0].html, /<li>Better resistance to fading from light\.<\/li>/);
});

test('dye compatible row: dye heading + dye paragraph (also on LC436)', () => {
    const { inserted } = run({ source: 'compatible', ink_type: 'dye', sku: 'CLC436XLBK', name: 'Brother Compatible LC436XL Black' });
    assert.equal(inserted.length, 1);
    assert.match(inserted[0].html, /Ink type: Dye-based/);
    assert.match(inserted[0].html, /This is a dye-based ink\./);
    assert.doesNotMatch(inserted[0].html, /pigment/i);
});

test('nothing for genuine, null, unknown value, or missing info', () => {
    for (const info of [
        { source: 'genuine', ink_type: 'pigment', sku: 'LC437BK' },
        { source: 'compatible', ink_type: null, sku: 'CLC436XLBK' },
        { source: 'compatible', sku: 'CLC436XLBK' },
        { source: 'compatible', ink_type: 'solvent', sku: 'X' },
        null
    ]) {
        assert.equal(run(info).inserted.length, 0, JSON.stringify(info));
    }
});

test('a second call does not add a second block', () => {
    const r = run({ source: 'compatible', ink_type: 'dye', sku: 'X' });
    r.again();
    assert.equal(r.inserted.length, 1);
});

test('renderProduct calls renderInkType; CSS styles .ink-type', () => {
    assert.match(READ('js/product-detail-page.js'), /this\.renderInkType\(info\);/);
    const css = READ('css/pages.css');
    assert.match(css, /\.ink-type \{/);
    assert.match(css, /\.product-info > #ink-type \{ order: 1; \}/);
});

test('admin editor: Ink type select prefilled from the row, sent by sourcingPayload', () => {
    const src = READ('js/admin/pages/products.js');
    assert.match(src, /id="edit-ink-type"/);
    assert.match(src, /\(p\.ink_type \|\| ''\) === v \? ' selected' : ''/);
    const payload = src.match(/function sourcingPayload\(val\) \{([\s\S]*?)\n\}/);
    assert.ok(payload, 'sourcingPayload must exist');
    assert.match(payload[1], /ink_type: val\('edit-ink-type'\) \|\| null/);
    // Both the create and the edit payload spread the one reader.
    const spreads = src.match(/\.\.\.sourcingPayload\(val\)/g) || [];
    assert.ok(spreads.length >= 2, `sourcingPayload spread ${spreads.length}x`);
});
