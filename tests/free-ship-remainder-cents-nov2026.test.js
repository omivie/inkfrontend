'use strict';
// QA C1 (27 Nov 2026): in floats 100 - 86.49 is 13.510000000000005, so a bare
// Math.ceil on cents showed "spend $13.52 more" on the fallback path. The
// epsilon drops the noise and keeps ceil's never-short rounding for sub-cent
// subtotals.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const SRC = fs.readFileSync(path.resolve(__dirname, '..', 'inkcartridges', 'js', 'shipping.js'), 'utf8');

test('C1 getSpendMore: cents without float noise', () => {
    assert.match(SRC, /needed: Math\.ceil\(\(threshold - subtotal\) \* 100 - 1e-6\) \/ 100,/);
    const needed = (threshold, subtotal) => Math.ceil((threshold - subtotal) * 100 - 1e-6) / 100;
    assert.equal(needed(100, 86.49), 13.51);
    assert.equal(needed(100, 87), 13);
    assert.equal(needed(100, 86.4945), 13.51, 'a sub-cent subtotal still rounds up');
});
