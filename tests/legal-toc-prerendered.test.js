'use strict';
/**
 * The legal/guide pages ship their table of contents in the HTML.
 * legal-page.js used to build it after first paint; on phones the aside sits above
 * the article, so the article jumped (CLS 0.03-0.12 on /returns, /terms, guides).
 * This test fails when a section is added, renamed or reordered without
 * regenerating the pre-rendered list (ids, labels, order, in document order).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', 'inkcartridges', 'html');
const files = [ROOT, path.join(ROOT, 'guides')]
  .flatMap((d) => fs.readdirSync(d).filter((f) => f.endsWith('.html')).map((f) => path.join(d, f)))
  .filter((f) => fs.readFileSync(f, 'utf8').includes('data-legal-toc'));

const NAMED = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', rsquo: '\u2019', lsquo: '\u2018',
  ldquo: '\u201C', rdquo: '\u201D', mdash: '\u2014', ndash: '\u2013', hellip: '\u2026', times: '\u00D7',
};
const text = (h) => h.replace(/<[^>]*>/g, '')
  .replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') return String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
    assert.ok(e in NAMED, `unhandled entity ${m} in a section heading: extend NAMED in this test`);
    return NAMED[e];
  })
  .trim();

test('there are pages carrying data-legal-toc', () => assert.ok(files.length >= 17, `found ${files.length}`));

for (const f of files) {
  test(`${path.relative(ROOT, f)}: pre-rendered TOC matches its .policy-section headings`, () => {
    const html = fs.readFileSync(f, 'utf8');
    const expected = [...html.matchAll(/<section class="policy-section" id="([^"]+)">[\s\S]*?<h2[^>]*>([\s\S]*?)<\/h2>/g)]
      .map((m) => ({ id: m[1], label: text(m[2]) }));
    const aside = html.match(/<aside class="legal-toc" data-legal-toc>([\s\S]*?)<\/aside>/);
    assert.ok(aside, 'aside[data-legal-toc] missing or has extra classes');
    const actual = [...aside[1].matchAll(/<li><a href="#([^"]+)">([\s\S]*?)<\/a><\/li>/g)]
      .map((m) => ({ id: m[1], label: text(m[2]) }));
    assert.ok(expected.length > 0, 'no .policy-section found');
    assert.deepEqual(actual, expected, 'regenerate the TOC (lane-b/toc-gen.js --write logic: buildTOC markup)');
    assert.match(aside[1], /^<nav aria-label="On this page" class="legal-toc__nav"><p class="legal-toc__heading">On this page<\/p><ol class="legal-toc__list">/);
  });
}
