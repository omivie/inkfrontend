/**
 * The CSP names jsdelivr by PATH, never by bare host (Dec 2026 security audit, C5).
 *
 * jsdelivr serves every npm and GitHub file, so a bare `https://cdn.jsdelivr.net`
 * in script-src lets any HTML injection load a script-gadget library and walk
 * past the allow-list. The policy lists one path source per library instead:
 * a source ending in `/` matches that prefix, one without matches the exact URL.
 *
 * The other half of the contract: every jsdelivr URL the site can load (script
 * tags AND the dynamic loaders in js/**) must be covered, or the browser blocks
 * it silently. Bumping a library version without editing vercel.json fails here.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ICR = path.join(__dirname, '..', 'inkcartridges');
const vercel = JSON.parse(fs.readFileSync(path.join(ICR, 'vercel.json'), 'utf8'));
const CSPS = vercel.headers.flatMap((h) => h.headers)
    .filter((h) => h.key === 'Content-Security-Policy').map((h) => h.value);

function directive(csp, name) {
    const d = csp.split(';').map((s) => s.trim()).find((s) => s.startsWith(name + ' '));
    return d ? d.split(/\s+/).slice(1) : [];
}

function files(dir, out = []) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) { if (e.name !== 'node_modules') files(p, out); }
        else if (/\.(html|js)$/.test(e.name)) out.push(p);
    }
    return out;
}

// Every jsdelivr URL in the served HTML and JS (the root pages, html/**, js/**).
const LOADED = new Set();
for (const f of [...files(path.join(ICR, 'html')), ...files(path.join(ICR, 'js')),
    ...fs.readdirSync(ICR).filter((n) => n.endsWith('.html')).map((n) => path.join(ICR, n))]) {
    for (const m of fs.readFileSync(f, 'utf8').matchAll(/https:\/\/cdn\.jsdelivr\.net\/[^\s"'`<>)]+/g)) {
        LOADED.add(m[0]);
    }
}

const covers = (sources, url) => sources.some((s) => (s.endsWith('/') ? url.startsWith(s) : url === s));
const uncovered = (csp) => [...LOADED].filter((u) => !covers(directive(csp, 'script-src'), u));

test('the scan finds the libraries the site really loads (never passes on an empty set)', () => {
    assert.ok([...LOADED].some((u) => u.includes('/npm/@supabase/supabase-js@')), [...LOADED].join('\n'));
    assert.ok(LOADED.size >= 5, [...LOADED].join('\n'));
});

test('no directive names jsdelivr by bare host or by an unversioned package', () => {
    assert.ok(CSPS.length > 0);
    for (const csp of CSPS) {
        for (const d of csp.split(';')) {
            for (const src of d.trim().split(/\s+/).filter((t) => t.includes('jsdelivr'))) {
                assert.match(src, /^https:\/\/cdn\.jsdelivr\.net\/npm\/(@[^/]+\/)?[^/@]+@\d+\.\d+\.\d+(\/|$)/,
                    `${d.trim().split(/\s+/)[0]} lists ${src}: name jsdelivr by package@version path`);
            }
        }
    }
});

test('every jsdelivr URL in html/** and js/** is covered by a script-src path source', () => {
    for (const csp of CSPS) {
        assert.deepEqual(uncovered(csp), [], 'blocked by the CSP — add a path source to vercel.json');
    }
});

test('RED-PROOF: removing one path source is caught', () => {
    const mutant = CSPS[0].replace(' https://cdn.jsdelivr.net/npm/jspdf@2.5.2/', '');
    assert.notEqual(mutant, CSPS[0]);
    assert.ok(uncovered(mutant).some((u) => u.includes('/npm/jspdf@2.5.2/')));
});
