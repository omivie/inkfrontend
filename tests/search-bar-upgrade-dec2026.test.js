'use strict';
// Search typeahead upgrade (Dec 2026): highlighting, close() cleanup, Escape,
// clear button, zero-result recovery, listbox id.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', 'inkcartridges');
const JS = fs.readFileSync(path.join(ROOT, 'js', 'search.js'), 'utf8');
const CSS = fs.readFileSync(path.join(ROOT, 'css', 'search.css'), 'utf8');

const start = JS.indexOf('function highlightSegments(');
const end = JS.indexOf('// Applies highlightSegments', start);
assert.ok(start !== -1 && end > start, 'highlightSegments not found');
const highlightSegments = new Function(`${JS.slice(start, end)}; return highlightSegments;`)();

const hits = (segs) => segs.filter(s => s.hit);
const joined = (segs) => segs.map(s => s.text).join('');

test('tn2450 marks TN-2450 as one hit', () => {
    const segs = highlightSegments('Brother TN-2450 Toner', 'tn2450');
    assert.equal(hits(segs).length, 1);
    assert.equal(hits(segs)[0].text, 'TN-2450');
});

test('entity-like tokens cannot hit anything but real text', () => {
    assert.equal(hits(highlightSegments('AT&T Ribbon', 'amp')).length, 0);
});

test('lc 3319 marks LC3319 as ONE hit, and never the tail of XLC', () => {
    // Two touching marks are merged: with padding they read as "LC 3319".
    assert.deepEqual(hits(highlightSegments('LC3319XL Black', 'lc 3319')).map(s => s.text), ['LC3319']);
    // A hit starts a word or a code step, not mid-word / mid-number.
    assert.deepEqual(hits(highlightSegments('LC3319XLC Compatible Ink for Brother', 'lc 3319')).map(s => s.text), ['LC3319']);
    assert.equal(hits(highlightSegments('Pink Ribbon 13319', 'ink 3319')).length, 0);
});

test('a separator is tolerated only where a code steps letter<->digit', () => {
    // Allowed between ANY two characters, "hp" marked the "h P" in "High
    // Performance" and "ink" the "in K" in "Twin Kit".
    assert.equal(hits(highlightSegments('High Performance Ink', 'hp')).length, 0);
    assert.equal(hits(highlightSegments('Twin Kit', 'ink')).length, 0);
    assert.deepEqual(hits(highlightSegments('Canon CLI 526 / PG-640', 'cli526 pg640')).map(s => s.text), ['CLI 526', 'PG-640']);
});

test('refocus re-asks when the panel holds the answer to another query', () => {
    const i = JS.indexOf("addEventListener('focus'");
    const body = JS.slice(i, i + 700);
    assert.match(body, /state\.shownQuery !== q\) onInput\(\)/, 'close() cancels a pending search; focus must not show a stale answer');
    assert.match(JS, /renderResults\(data\);\s*state\.shownQuery = query;/);
});

test('a degraded answer (backend main search failed) is never cached', () => {
    assert.match(JS, /degraded: data\.degraded === true/);
    assert.match(JS, /if \(answer\.degraded\) return answer;[^\n]*\n\s*if \(inactiveCheck !== 'failed'\) cacheSet\(query, answer\);/);
});

test('one-character tokens are ignored', () => {
    assert.equal(hits(highlightSegments('Black Ink', 'b')).length, 0);
});

test('regex metacharacters do not throw and pieces re-join', () => {
    const input = 'C++ (x) [y]';
    const segs = highlightSegments(input, 'c++ (x');
    assert.equal(joined(segs), input);
});

test('pieces always re-join to the input', () => {
    for (const [t, q] of [['Brother TN-2450 Toner', 'tn2450 toner'], ['', 'ab'], ['abc', ''], ['a&b "c"', 'amp quot']]) {
        assert.equal(joined(highlightSegments(t, q)), t);
    }
});

test('close() cancels pending work', () => {
    const i = JS.indexOf('function close()');
    const body = JS.slice(i, JS.indexOf('Below this width', i));
    assert.match(body, /state\.abort\.abort\(\)/);
    assert.match(body, /clearTimeout\(state\.debounceTimer\)/);
    assert.match(body, /clearTimeout\(state\.skeletonTimer\)/);
});

test('Escape leaves search: closes the panel and blurs, as main.js does for the header bar', () => {
    // Keeping focus was tried (Dec 2026) and measured in a browser: main.js
    // collapses the expanded header search on the same keydown and blurs the
    // box anyway, so the two handlers must agree.
    const i = JS.indexOf("case 'Escape':");
    const body = JS.slice(i, JS.indexOf("case 'Tab':", i));
    assert.match(body, /close\(\);\s*state\.input\.blur\(\);/);
    const main = fs.readFileSync(path.join(ROOT, 'js', 'main.js'), 'utf8');
    assert.match(main, /e\.key === 'Escape' && primaryNav\.classList\.contains\('search-active'\)[\s\S]{0,200}searchInput\.blur\(\)/);
});

test('fetchSmart keeps data.recovery', () => {
    assert.match(JS, /recovery: data\.recovery \|\| null/);
});

test('aria-controls points at the listbox element itself', () => {
    assert.match(JS, /class="smart-ac__list" id="\$\{listboxId\}" role="listbox"/);
    assert.doesNotMatch(JS, /wrap\.id = listboxId/);
    assert.match(JS, /setAttribute\('aria-controls', listboxId\)/);
});

test('clear button is a typed, labelled button; native cancel is hidden', () => {
    assert.match(JS, /clearBtn\.type = 'button'/);
    assert.match(JS, /className = 'search-form__clear'/);
    assert.match(JS, /setAttribute\('aria-label', 'Clear search'\)/);
    assert.match(CSS, /::-webkit-search-cancel-button\s*\{[^}]*display:\s*none/);
});
