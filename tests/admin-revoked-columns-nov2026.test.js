/**
 * ERR-406 — admin after the database permission change (backend note 29 Nov
 * 2026 §3: migrations 226 + 228 on 28 Nov, 230 + 231 on 29 Nov).
 *
 * Measured 29 Nov, signed in as the owner (READ-ONLY GETs):
 *   - the products list's own select       → 403 / 42501 on EVERY load
 *   - RIBBON_PRODUCT_COLS                   → 403 / 42501
 *   - refused one by one: cost_price, reviewed_by_email, internal_notes,
 *     supplier, supplier_sku
 *   - rpc/count_missing_compatibility       → 404 PGRST202 (never existed)
 *   - /api/admin/products rows carry supplier, supplier_sku, pack_type,
 *     cost_price, reviewed_by_email (backend reads with its own role)
 *
 * PostgREST refuses the WHOLE statement for one refused column, so one name in
 * a column list takes the whole read down. This gate keeps every direct admin
 * select free of them.
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ADMIN = path.join(__dirname, '..', 'inkcartridges', 'js', 'admin');
const API = fs.readFileSync(path.join(ADMIN, 'api.js'), 'utf8');
const PRODUCTS = fs.readFileSync(path.join(ADMIN, 'pages', 'products.js'), 'utf8');

const REVOKED = ['cost_price', 'reviewed_by_email', 'internal_notes', 'supplier', 'supplier_sku'];

const stripComments = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

function adminFiles() {
    const out = [];
    const walk = (dir) => {
        for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
            const p = path.join(dir, e.name);
            if (e.isDirectory()) walk(p);
            else if (e.name.endsWith('.js')) out.push(p);
        }
    };
    walk(ADMIN);
    return out;
}

/** Column lists that reach PostgREST: `.select('…')` literals and `*_COLS` / `selectCols` constants. */
function columnLists(src) {
    const out = [];
    let m;
    const lit = /\.from\(\s*'products'\s*\)\s*\.select\(\s*(['"`])([\s\S]*?)\1/g;
    while ((m = lit.exec(src)) !== null) out.push(m[2]);
    const cst = /const\s+(\w*(?:_COLS|[Ss]electCols)\w*)\s*=\s*(['"`])([\s\S]*?)\2/g;
    while ((m = cst.exec(src)) !== null) out.push(m[3]);
    return out;
}

test('no direct admin products read names a column `authenticated` can no longer read', () => {
    const offenders = [];
    for (const file of adminFiles()) {
        const src = stripComments(fs.readFileSync(file, 'utf8'));
        for (const list of columnLists(src)) {
            const cols = list.replace(/\w+\([^)]*\)/g, '').split(',').map((c) => c.trim());
            const hit = REVOKED.filter((c) => cols.includes(c));
            if (hit.length) offenders.push(`${path.relative(ADMIN, file)}: ${hit.join(', ')}`);
        }
    }
    assert.deepEqual(offenders, [], 'PostgREST refuses the whole statement (403 / 42501):\n  ' + offenders.join('\n  '));
});

test('the gate is live: it catches the list this fix removed (negative control)', () => {
    const old = "const RIBBON_PRODUCT_COLS = 'id, sku, reviewed_by_email, supplier, internal_notes';";
    const cols = columnLists(old)[0].split(',').map((c) => c.trim());
    assert.deepEqual(REVOKED.filter((c) => cols.includes(c)), ['reviewed_by_email', 'internal_notes', 'supplier']);
});

test('RIBBON_PRODUCT_COLS still exists for the cost-exposure gate and the mig132 probe', () => {
    assert.match(API, /const RIBBON_PRODUCT_COLS = '[^']*\bsku\b[^']*';/);
});

test('deleteRibbonProduct is gone (its last step is refused AFTER ten related deletes)', () => {
    assert.doesNotMatch(stripComments(API), /deleteRibbonProduct/);
});

test('setRelatedProductSkus writes [] for an empty list, never null', () => {
    const body = API.slice(API.indexOf('async setRelatedProductSkus'), API.indexOf('async setRelatedProductSkus') + 900);
    assert.match(body, /\.update\(\{ related_product_skus: clean \}\)/);
    assert.doesNotMatch(body, /: null \}\)/);
});

test('count_missing_compatibility RPC is not called; the tile reads the backend diagnostics count', () => {
    assert.doesNotMatch(stripComments(PRODUCTS), /count_missing_compatibility/);
    assert.match(PRODUCTS, /diagKpi\('Missing Compatibility', d\?\.missing_compatibility \?\? MISSING\)/);
    assert.match(PRODUCTS, /summary\?\.missing_compatibility \?\? null/, 'an absent count stays null (a dash), never 0');
});

// ── compatible-printer counts: ONE batched admin call per page ────────────

function loadCompat({ skus, answer, hidden = [] }) {
    const start = PRODUCTS.indexOf('async function loadCompatCounts()');
    const end = PRODUCTS.indexOf('\n}\n', start) + 2;
    const fnSrc = PRODUCTS.slice(start, end);
    const calls = [];
    const cells = skus.map((sku) => ({ dataset: { compatSku: sku }, outerHTML: 'placeholder', isConnected: true }));
    const ctx = {
        document: { querySelectorAll: () => cells },
        window: {
            API: {
                getAdminCompatCounts: async (list) => {
                    calls.push(list);
                    if (answer instanceof Error) throw answer;
                    return answer;
                },
            },
        },
        AbortController,
        _hiddenColumns: new Set(hidden),
        _compatController: null,
    };
    vm.createContext(ctx);
    vm.runInContext(`${fnSrc}\n;globalThis.__run = loadCompatCounts;`, ctx);
    return { run: ctx.__run, calls, cells };
}

test('compat column hidden ⇒ no request at all', async () => {
    const { run, calls } = loadCompat({ skus: ['A'], answer: { ok: true, data: { counts: { A: 1 } } }, hidden: ['compat'] });
    await run();
    assert.equal(calls.length, 0);
});

test('one request for the whole page; a number is a count, null is "not counted", never "None"', async () => {
    const { run, calls, cells } = loadCompat({
        skus: ['a1', 'B2', 'C3'],
        answer: { ok: true, data: { counts: { A1: 2, B2: 0, C3: null } } },
    });
    await run();
    assert.equal(calls.length, 1);
    assert.deepEqual(Array.from(calls[0]), ['a1', 'B2', 'C3']);
    assert.match(cells[0].outerHTML, /2 printers/, 'the answer is keyed by upper-cased SKU');
    assert.match(cells[1].outerHTML, /⚠ None/);
    assert.match(cells[2].outerHTML, /Not counted/);
    assert.doesNotMatch(cells[2].outerHTML, /None/);
});

test('a failed call marks every cell "could not load", never "None"', async () => {
    for (const answer of [new Error('boom'), { ok: false, code: 'RATE_LIMITED' }, { ok: true, data: {} }]) {
        const { run, cells } = loadCompat({ skus: ['A', 'B'], answer });
        await run();
        for (const c of cells) assert.match(c.outerHTML, /Could not load/);
    }
});

test('the per-row public search call is gone from the list', () => {
    const start = PRODUCTS.indexOf('async function loadCompatCounts()');
    const fnSrc = PRODUCTS.slice(start, PRODUCTS.indexOf('\n}\n', start));
    assert.doesNotMatch(fnSrc, /getCompatiblePrinters/);
    assert.match(fnSrc, /await window\.API\.getAdminCompatCounts\(skus\)/);
});
