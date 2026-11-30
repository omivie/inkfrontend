#!/usr/bin/env node
/**
 * probe-toner-drum-pairing.mjs
 * ============================
 * Does every toner code page show the drums that fit the same printers, and
 * every drum code page the toners? (ERR-405, owner 2026-11-29: "drums are still
 * not showing on the toner pages for some products".)
 *
 * For each brand that sells a drum_unit, for each toner/drums tile:
 *   own      = rows of the page's own type in the `?code=` listing
 *   expected = partner-type rows (drum_unit ⇄ toner_cartridge) of the same brand
 *              that share ≥1 `compatible_printer_slugs` entry with `own`
 *   shown    = partner-type rows in the `?code=` listing
 *
 *   MISSING                  a partner exists in the catalogue, the page hides it  ⇒ exit 1
 *   NO-PARTNER-IN-CATALOGUE  no partner product exists at all (info: a missing
 *                            product, or a toner with a built-in drum — HP, Canon…)
 *   NO-OWN-ROWS              a drums-page tile for a waste box/belt/fax roll (info)
 *
 * --search also asks /api/search/smart?q=<code> per OK tile and says whether the
 * search page's partner merge (ShopPage._searchPartnerRows) would fire: it needs
 * an own-type row carrying the code. Search EXACT = the backend's exact_product
 * redirect to a PDP (no results page to pair on).
 *
 * Measured 2026-11-29: 293 tiles OK, 0 MISSING; Brother TN200/TN240/TN258/TN259/
 * TN645 = NO-PARTNER-IN-CATALOGUE (no drum product sold).
 *
 * READ-ONLY by default: GET only, no credentials, no fixture written.
 * --search is NOT read-only for the backend: every /api/search/* GET writes a
 * search_analytics row (ERR-254), so a full Brother run adds ~70 real-code rows.
 * The notice below is printed on every run.
 * PACED (PROBE_PACE_MS, default 700ms): the origin limiter is shared per IP with
 * the owner's browser. RATE_LIMITED STOPS the probe with exit 2 — an unmeasured
 * tile is a skip, and a skip is not a pass. Never run beside other API traffic.
 *
 *   npm run probe:toner-drum-pairing                 # every brand
 *   npm run probe:toner-drum-pairing -- brother      # one brand
 *   npm run probe:toner-drum-pairing -- brother --search
 */
import { SEARCH_ANALYTICS_NOTICE } from './lib/probe-search-notice.mjs';

const API = process.env.API_BASE || 'https://api.inkcartridges.co.nz';
const PACE = Number(process.env.PROBE_PACE_MS || 700);
const args = process.argv.slice(2);
const withSearch = args.includes('--search');
const onlyBrand = args.find(a => !a.startsWith('--'));
const OWN = { toner: 'toner_cartridge', drums: 'drum_unit' };
const PARTNER = { toner: 'drum_unit', drums: 'toner_cartridge' };
const PAGE = 200;

console.error(`probe:toner-drum-pairing — MODE: ${withSearch ? 'GET only, BUT --search WRITES search_analytics rows' : 'READ-ONLY (GET only)'} against ${API}, paced ${PACE}ms`);
console.error(SEARCH_ANALYTICS_NOTICE);

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
let calls = 0;
const counts = {};
const missing = [];

async function get(path, params) {
    await sleep(PACE);
    calls++;
    let res;
    for (let attempt = 1; ; attempt++) {
        try { res = await fetch(`${API}${path}${params ? `?${new URLSearchParams(params)}` : ''}`); break; }
        catch (err) { if (attempt === 3) throw err; await sleep(5000); }
    }
    const body = await res.json().catch(() => null);
    if (body?.error?.code === 'RATE_LIMITED') {
        console.error(`\nSTOPPED: RATE_LIMITED after ${calls} calls — results below are INCOMPLETE (not a pass).`);
        report();
        process.exit(2);
    }
    if (!body || body.ok !== true) throw new Error(`${res.status} ${path} ${JSON.stringify(params)}`);
    return body.data;
}

async function listing(brand, category, code) {
    const rows = [];
    for (let page = 1; ; page++) {
        const d = await get('/api/shop', { brand, category, ...(code ? { code } : {}), page, limit: PAGE });
        rows.push(...d.products);
        if (d.products.length < PAGE) return rows;
    }
}

// utils.js SeriesCodes.collapseChipList: yield variants are one tile.
const norm = (c) => String(c ?? '').trim().toUpperCase().replace(/[\s-]/g, '');
const base = (c) => norm(c).replace(/^([A-Z]*\d+)(X{1,3}L)$/, '$1');
function tiles(series) {
    const t = new Map();
    for (const chip of series) {
        const b = base(chip.code);
        if (!b) continue;
        if (!t.has(b)) t.set(b, new Set());
        t.get(b).add(norm(chip.code));
    }
    return t;
}

const slugs = (r) => new Set(r.compatible_printer_slugs || []);
function tally(tag) { counts[tag] = (counts[tag] || 0) + 1; }

async function probeBrand(brand) {
    const full = { toner: await listing(brand, 'toner'), drums: await listing(brand, 'drums') };
    const all = [...full.toner, ...full.drums];
    if (!all.some(r => r.product_type === 'drum_unit')) { console.error(`  ${brand}: no drum_unit rows — not paired`); return; }
    for (const category of ['toner', 'drums']) {
        const pool = all.filter(r => r.product_type === PARTNER[category]);
        const chips = tiles((await get('/api/shop', { brand, category })).series || []);
        for (const [code, aliases] of [...chips].sort()) {
            const rows = new Map();
            for (const a of aliases) for (const r of await listing(brand, category, a)) rows.set(r.id, r);
            const own = [...rows.values()].filter(r => r.product_type === OWN[category]);
            const P = new Set(own.flatMap(r => r.compatible_printer_slugs || []));
            const expected = new Set(pool.filter(r => [...slugs(r)].some(s => P.has(s))).map(r => r.sku));
            const shown = new Set([...rows.values()].filter(r => r.product_type === PARTNER[category]).map(r => r.sku));
            const miss = [...expected].filter(s => !shown.has(s));
            let tag = !own.length ? 'NO-OWN-ROWS'
                : miss.length ? 'MISSING'
                : (!expected.size && !shown.size) ? 'NO-PARTNER-IN-CATALOGUE' : 'OK';
            let search = '';
            if (withSearch && tag === 'OK') {
                const d = await get('/api/search/smart', { q: code, limit: 100 });
                const fires = (d.products || []).some(r => r.product_type === OWN[category]
                    && (r.series_codes || []).some(c => base(c) === code));
                search = d.exact_product ? '\tsearch=EXACT' : `\tsearch=${fires ? 'pairs' : 'NO-TRIGGER'}`;
            }
            tally(tag);
            const line = `${tag}\t${brand}\t${category}\t${code}\town=${own.length} printers=${P.size} shown=${shown.size} expected=${expected.size}${miss.length ? `\tmissing=${miss.join(',')}` : ''}${search}`;
            if (tag === 'MISSING') missing.push(line);
            if (tag !== 'OK' || search) console.log(line);
        }
    }
}

function report() {
    console.log(`\n# ${calls} GETs`);
    for (const [k, v] of Object.entries(counts)) console.log(`#   ${k}: ${v}`);
    console.log(`# MISSING (partner in catalogue, hidden on the code page): ${missing.length}`);
}

let brands = onlyBrand ? [onlyBrand] : null;
if (!brands) {
    const data = await get('/api/brands');
    brands = Array.isArray(data) ? data.map(b => b.slug).filter(Boolean) : [];
    if (!brands.length) { console.error('STOPPED: /api/brands gave no brands — nothing measured (not a pass).'); process.exit(2); }
}
for (const brand of brands) await probeBrand(brand);
report();
process.exit(missing.length ? 1 : 0);
