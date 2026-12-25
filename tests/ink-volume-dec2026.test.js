/**
 * Ink volume (ml) on the product page — admin request, 22 Dec 2026
 * =================================================================
 *
 * `products.ink_volume_ml` (backend migration 264) is the cartridge fill in
 * millilitres. The PDP shows it as a spec pill ("72 ml of ink") next to the
 * page yield; the admin product editor sets it.
 *
 *   1. renderSpecs: one "Ink volume" row for a positive number (or numeric
 *      string from PostgREST); NO row for null, absent, 0, negative or junk —
 *      an unknown volume is never guessed (Merchant Center reads a made-up
 *      spec as fabricated).
 *   2. Admin editor: #edit-ink-volume number input prefilled from the row, and
 *      the ONE payload reader (sourcingPayload) sends `ink_volume_ml` as a
 *      number, or null when empty.
 *
 * Run with: node --test tests/ink-volume-dec2026.test.js
 */

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const READ = (rel) => fs.readFileSync(path.join(ROOT, 'inkcartridges', rel), 'utf8');

// Lift renderSpecs out of the PDP controller and run it against a stub element.
function renderSpecs(info) {
    const src = READ('js/product-detail-page.js');
    const m = src.match(/\n {8}renderSpecs\(info\) \{\n([\s\S]*?)\n {8}\},\n/);
    assert.ok(m, 'renderSpecs(info) must exist in product-detail-page.js');
    const el = { innerHTML: '', hidden: true };
    const document = { getElementById: (id) => (id === 'product-specs' ? el : null) };
    const Security = { escapeHtml: (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`), escapeAttr: (s) => String(s) };
    const self = { plausibleYield: () => null, rollSpecRows: () => [], getColorStyle: () => '' };
    // eslint-disable-next-line no-new-func
    new Function('document', 'Security', 'info', m[1]).call(self, document, Security, info);
    return el;
}

test('PDP: a positive volume renders one "Ink volume" pill that names itself', () => {
    for (const [v, text] of [[109, '109 ml of ink'], ['7.5', '7.5 ml of ink'], [42.5, '42.5 ml of ink']]) {
        const el = renderSpecs({ ink_volume_ml: v });
        assert.equal(el.hidden, false);
        assert.equal((el.innerHTML.match(/Ink volume/g) || []).length, 1);
        assert.ok(el.innerHTML.includes(`<span class="product-info__spec-value">${text}</span>`), el.innerHTML);
    }
});

test('PDP: null, absent, 0, negative, empty or junk volume renders no row', () => {
    for (const v of [null, undefined, 0, -3, '', 'lots', NaN]) {
        const el = renderSpecs({ ink_volume_ml: v });
        assert.ok(!el.innerHTML.includes('Ink volume'), `value ${String(v)} must not render`);
        assert.equal(el.hidden, true);
    }
});

test('Admin: #edit-ink-volume is prefilled from the row and sourcingPayload sends a number or null', () => {
    const src = READ('js/admin/pages/products.js');
    assert.match(src, /id="edit-ink-volume"[^>]*value="\$\{esc\(p\.ink_volume_ml \?\? ''\)\}"/);
    const m = src.match(/\nfunction sourcingPayload\(val\) \{\n([\s\S]*?)\n\}\n/);
    assert.ok(m, 'sourcingPayload must exist');
    // eslint-disable-next-line no-new-func
    const payload = (fields) => new Function('val', m[1])((id) => fields[id] ?? '');
    assert.equal(payload({ 'edit-ink-volume': '72' }).ink_volume_ml, 72);
    assert.equal(payload({ 'edit-ink-volume': '7.5' }).ink_volume_ml, 7.5);
    assert.equal(payload({}).ink_volume_ml, null);
});
