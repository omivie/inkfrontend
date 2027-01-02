'use strict';
// Issues #1 and #4: the two pure helpers on the product page.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const SRC = fs.readFileSync(path.join(__dirname, '..', 'inkcartridges', 'js', 'product-detail-page.js'), 'utf8');
const formatPrice = (n) => '$' + Number(n).toFixed(2);
function method(name) {
    const m = SRC.match(new RegExp(`\\n        ${name}\\(([^)]*)\\) \\{([\\s\\S]*?)\\n        \\},`));
    assert.ok(m, name);
    return new Function('formatPrice', `return function (${m[1]}) {${m[2]}}`)(formatPrice);
}

test('costPer1000Text: page counts only', () => {
    const self = { MIN_PLAUSIBLE_YIELD: 50, plausibleYield: method('plausibleYield'), f: method('costPer1000Text') };
    assert.equal(self.f(41, '1,000'), '$41.00 per 1,000 pages');
    assert.equal(self.f(12.3, 3000), '$4.10 per 1,000 pages');
    assert.equal(self.f(11, 'Up to 550'), '$20.00 per 1,000 pages');
    for (const y of [undefined, null, '', '72ml', '15.24metres', '62mm x 30.48 metres', '400 per roll', '200-300']) {
        assert.equal(self.f(10, y), '', String(y));
    }
    assert.equal(self.f(0, 1000), '');
});

test('freeShipProgressText: gap, reached, unknown threshold', () => {
    const f = method('freeShipProgressText');
    assert.equal(f(100, 0, 40), 'Add $60.00 more for free shipping');
    assert.equal(f(100, 0, 120), 'This order ships free');
    assert.equal(f(100, 60, 40), 'This order ships free');
    assert.equal(f(null, 0, 40), '');
    assert.equal(f(undefined, 0, 40), '');
    assert.equal(f(100, NaN, 40), '');
});
