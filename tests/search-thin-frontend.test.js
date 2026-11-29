/**
 * Search — thin-frontend contract tests
 * ======================================
 *
 * Pins the search-bar audit outcome (2026-05-03 audit + 2026-05-11 backend
 * thin-contract delivery). Durable spec lives in this file's assertions.
 *
 * Every test below is a *regression guard* for the audit's outcome:
 *
 *   - Dead code (SearchNormalize.normalize / correctSpelling /
 *     detectPrinterModel / getSpellingAlternative, _inferCorrectedTerm,
 *     initBasicAutocomplete) stays deleted.
 *   - Backend response fields (`data.intent`, `data.recovery`) are read
 *     when present, with the local shim used only as a fallback.
 *   - Direct Supabase queries from ink-finder/account stay deleted —
 *     printer-by-brand goes through the API exclusively.
 *
 * Run with: node --test tests/search-thin-frontend.test.js
 */

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const JS = (rel) => path.join(ROOT, 'inkcartridges', 'js', rel);
const READ = (rel) => fs.readFileSync(JS(rel), 'utf8');

// Strip JS comments so regression-guard regexes can't match docstring/comment
// mentions of code patterns we're about to forbid (e.g. a comment reading
// "the previous `.from('printer_models')` lookup was deleted" should not
// trigger a regex that bans the live call).
// stripComments now has ONE owner (ERR-253). Every test file used to carry its
// own two-regex copy that removed block comments first, so a line comment
// containing a starred path silently deleted live code — 22,251 characters of
// it across 35 suites. See tests/helpers/strip-comments.js.
const stripComments = require('./helpers/strip-comments');

// Cached source reads. The *_CODE variants have comments stripped.
// Note: js/search-normalize.js was deleted 2026-05-11 once backend shipped
// data.intent (the last live caller went away). The deletion is asserted
// directly below — no source read needed.
const SHOP_PAGE_JS        = READ('shop-page.js');
const MAIN_JS             = READ('main.js');
const INK_FINDER_JS       = READ('ink-finder.js');
const ACCOUNT_JS          = READ('account.js');

const SHOP_PAGE_CODE        = stripComments(SHOP_PAGE_JS);
const MAIN_CODE             = stripComments(MAIN_JS);
const INK_FINDER_CODE       = stripComments(INK_FINDER_JS);
const ACCOUNT_CODE          = stripComments(ACCOUNT_JS);

// ─────────────────────────────────────────────────────────────────────────────
// Bucket B regression guards — dead code stays deleted
// ─────────────────────────────────────────────────────────────────────────────

test('search-normalize.js module is fully deleted (zero callers after backend intent shipped)', () => {
    // 2026-05-11: backend `/smart` and `/suggest` now emit `data.intent`,
    // so the last live caller in shop-page.js (`detectProductType`) was
    // removed. The whole module deletes — no FE file imports SearchNormalize
    // and no script tag loads it. This guard prevents accidental
    // resurrection.
    const file = path.join(ROOT, 'inkcartridges', 'js', 'search-normalize.js');
    assert.strictEqual(fs.existsSync(file), false,
        'inkcartridges/js/search-normalize.js must stay deleted — backend owns intent classification');
    assert.doesNotMatch(SHOP_PAGE_CODE, /\bSearchNormalize\b/,
        'shop-page.js must not reference SearchNormalize — read smartData.intent.type instead');
    const SHOP_HTML = fs.readFileSync(path.join(ROOT, 'inkcartridges', 'html', 'shop.html'), 'utf8');
    assert.doesNotMatch(SHOP_HTML, /search-normalize\.js/,
        'shop.html must not load search-normalize.js — module is deleted');
});

test('shop-page.js — _inferCorrectedTerm heuristic is deleted', () => {
    // The heuristic counted brand frequencies across the result set to guess
    // a correction term when backend returned `corrected_from` without
    // `did_you_mean`. That guess was often wrong AND it hid the real backend
    // bug (missing field). Backend now owns the correction copy entirely.
    assert.doesNotMatch(SHOP_PAGE_CODE, /\b_inferCorrectedTerm\b/,
        '_inferCorrectedTerm removed — backend always populates did_you_mean when corrected_from is set (passover task 2)');
});

// Extract just the loadSearchResults function body — these tests are scoped
// to the search-bar refactor; other level-loaders (loadBrandProducts etc.)
// have their own duplicate copies of the same anti-patterns that this audit
// did NOT touch (they're tracked separately, see end of SEARCH_AUDIT.md).
function loadSearchResultsBody() {
    const m = SHOP_PAGE_CODE.match(/async\s+loadSearchResults\s*\([^)]*\)\s*\{[\s\S]+?\n\s{8}\},\s*\n/);
    assert.ok(m, 'expected loadSearchResults function in shop-page.js');
    return m[0];
}

test('shop-page.js loadSearchResults — brand text-match filter is replaced by direct brand.slug read', () => {
    const body = loadSearchResultsBody();
    // The previous implementation walked every product, lowercased and
    // stripped its name, and substring-matched against every brand keyword.
    // Replaced with `product.brand?.slug` reads inside the search-results path.
    assert.doesNotMatch(body, /\bnameNoSpace\b/,
        'loadSearchResults: brand-detection-by-string-match deleted — read product.brand.slug instead');
    assert.doesNotMatch(body, /\bbrandNameNoSpace\b/,
        'loadSearchResults: brand-detection-by-string-match deleted — read product.brand.slug instead');
    assert.match(body, /product\.brand\?\.slug|p\.brand\?\.slug/,
        'loadSearchResults must read brand.slug directly from each product');
});

test('shop-page.js loadSearchResults — isCompatibleProduct trusts product.source (no name-substring fallback)', () => {
    const body = loadSearchResultsBody();
    // The previous implementation fell back to `name.includes(this.compatiblePrefix)`
    // for legacy data. That data no longer exists; the substring fallback
    // would silently mislabel any future product whose name happens to match.
    const m = body.match(/const\s+isCompatibleProduct\s*=\s*[\s\S]+?;/);
    assert.ok(m, 'expected an isCompatibleProduct definition inside loadSearchResults');
    assert.doesNotMatch(m[0], /compatiblePrefix/,
        'loadSearchResults isCompatibleProduct must not fall back to name-substring matching');
    assert.match(m[0], /\.source\s*===\s*['"]compatible['"]/,
        'loadSearchResults isCompatibleProduct must read source === "compatible"');
});

test('main.js — initBasicAutocomplete and its DOM are deleted', () => {
    // SmartSearch (search.js) is loaded synchronously before main.js on every
    // page that has a search form. The basic-autocomplete fallback was
    // unreachable in practice and ~210 lines of duplicated logic.
    assert.doesNotMatch(MAIN_CODE, /\bfunction\s+initBasicAutocomplete\b/);
    assert.doesNotMatch(MAIN_CODE, /API\.getAutocomplete\b/,
        'main.js: basic fallback used /api/search/autocomplete — gone, SmartSearch drives the dropdown off /api/search/smart');
});

test('api.js — dead autocomplete wrappers stay deleted (getAutocomplete, getAutocompleteRich)', () => {
    // initBasicAutocomplete was deleted; nothing in the storefront calls
    // /api/search/autocomplete any more — still true, re-verified 2026-08-04.
    // As of Jun 2026 the dropdown also drives off /api/search/smart (search.js
    // fetchSmart — same endpoint as the results page, limit 40, grouped like
    // the product grid).
    //
    // ERR-144 corrects the rest of what this comment used to claim. /suggest is
    // NOT "retired from the storefront": API.searchSuggest still calls it, from
    // shop-page.js loadSearchResults, as the results page's literal-match
    // control set. That one surviving caller is why backend `99d798b` — which
    // added ribbon "for use in" blob matches to /suggest and /autocomplete —
    // reached this app at all, despite touching no endpoint the dropdown uses.
    //
    // searchByPart was previously listed here as "never called" — it's now
    // restored intentionally for the May 2026 search-enrichment contract
    // (search-enrichment-may2026.md). Symmetric pair with searchByPrinter,
    // both go through _normalizeRpcSearchResponse so RPC-path products with
    // `product_id` instead of `id` get normalized for the renderer.
    const API_CODE = stripComments(READ('api.js'));
    assert.doesNotMatch(API_CODE, /\basync\s+getAutocomplete\s*\(/,
        'api.js: getAutocomplete was unused after basic-autocomplete deletion');
    assert.doesNotMatch(API_CODE, /\basync\s+getAutocompleteRich\s*\(/,
        'api.js: getAutocompleteRich was never called');
    // Confirm the survivors:
    assert.match(API_CODE, /\basync\s+smartSearch\s*\(/,
        'smartSearch is canonical; must stay');
    assert.match(API_CODE, /\basync\s+searchByPrinter\s*\(/,
        'searchByPrinter wraps /api/search/by-printer; must stay');
    assert.match(API_CODE, /\basync\s+searchByPart\s*\(/,
        'searchByPart wraps /api/search/by-part; must stay (May 2026 enrichment)');
});

test('api.js — dead `searchConfig` fallback in smartSearch is deleted', () => {
    // The previous code: `(typeof searchConfig !== 'undefined' ? searchConfig.apiUrl : '/api/search/smart')`
    // — `searchConfig` was never defined anywhere; the right-hand fallback was
    // the only branch ever taken. Inlined to its actual value.
    const API_CODE = stripComments(READ('api.js'));
    assert.doesNotMatch(API_CODE, /typeof\s+searchConfig\s*!==/,
        'api.js: dead searchConfig defensive check deleted');
    // Sanity: smartSearch still hits /api/search/smart.
    assert.match(API_CODE, /['"`]\/api\/search\/smart\?\$\{params\}['"`]|\/api\/search\/smart/,
        'api.js: smartSearch still calls /api/search/smart');
});

test('shop-page.js — `compatiblePrefix` field and all four duplicate substring fallbacks are deleted', () => {
    // The 2026-05-03 audit removed the search-results substring fallback
    // first. The four remaining duplicates (loadCategoryProducts /
    // loadCodeProducts / loadPrinterProducts / and the paper-products inline)
    // all checked `name.includes(this.compatiblePrefix)` for legacy data shape
    // that no longer exists. Sweeping all five turns isCompatibleProduct into
    // a one-liner everywhere and lets us delete the now-orphan
    // `compatiblePrefix` config field.
    assert.doesNotMatch(SHOP_PAGE_CODE, /\bcompatiblePrefix\s*:\s*['"]/,
        'shop-page.js: compatiblePrefix config field deleted (no remaining callers)');
    assert.doesNotMatch(SHOP_PAGE_CODE, /this\.compatiblePrefix/,
        'shop-page.js: no isCompatibleProduct may reference this.compatiblePrefix');
    // Every isCompatibleProduct definition must be the one-liner shape now.
    const defs = SHOP_PAGE_CODE.match(/const\s+isCompatibleProduct\s*=\s*[^;]+;/g) || [];
    assert.ok(defs.length >= 1, 'expected at least one isCompatibleProduct definition');
    for (const d of defs) {
        assert.match(d, /\.source\s*===\s*['"]compatible['"]/,
            `isCompatibleProduct must read .source === "compatible". Got: ${d}`);
    }
});

test('shop-page.js loadBrandProducts — brand text-match fallback is replaced by direct brand.slug filter', () => {
    // The previous filterByBrand walked every product, lowercased and stripped
    // both name and brand-name, substring-matched against brandNameNoSpace,
    // and even tried `name.replace(/^(compatible|genuine)\s+/, '')` to handle
    // names with the source prefix. All workarounds for a data shape that no
    // longer exists. Replaced with `p.brand?.slug === brandSlug`.
    assert.doesNotMatch(SHOP_PAGE_CODE, /\bbrandNameNoSpace\b/,
        'shop-page.js loadBrandProducts: collapsed brand-keyword matching deleted');
    assert.doesNotMatch(SHOP_PAGE_CODE, /\bnameWithoutPrefix\b/,
        'shop-page.js loadBrandProducts: source-prefix stripping fallback deleted');
});

test('html — no page loads search-normalize.js (module deleted 2026-05-11)', () => {
    // search-normalize.js was retired once backend shipped data.intent;
    // every script tag must be gone or shop.html will 404 on load.
    const fs = require('node:fs');
    const path = require('node:path');
    function listHtml(dir, acc = []) {
        for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
            if (e.isDirectory()) {
                if (e.name === 'node_modules' || e.name === '.vercel') continue;
                listHtml(path.join(dir, e.name), acc);
            } else if (e.name.endsWith('.html')) acc.push(path.join(dir, e.name));
        }
        return acc;
    }
    const htmls = listHtml(path.join(ROOT, 'inkcartridges'));
    const loaders = htmls.filter(p => /<script[^>]*src="\/js\/search-normalize\.js/.test(fs.readFileSync(p, 'utf8')));
    const rels = loaders.map(p => path.relative(path.join(ROOT, 'inkcartridges'), p)).sort();
    assert.deepStrictEqual(rels, [],
        `search-normalize.js must not be loaded anywhere. Found loaders: ${rels.join(', ')}`);
});

test('ink-finder.js — direct Supabase query path is deleted', () => {
    // The browser shouldn't be reaching into Supabase tables — schema names
    // were leaking into the bundle (`brands.id`, `printer_models.brand_id`).
    // Single API round-trip via /api/printers/search now.
    assert.doesNotMatch(INK_FINDER_CODE, /supabaseClient\.from\(/,
        'ink-finder.js must not query Supabase directly');
    assert.doesNotMatch(INK_FINDER_CODE, /\.from\(\s*['"]printer_models['"]\s*\)/,
        'ink-finder.js must not reference the printer_models table directly');
    assert.doesNotMatch(INK_FINDER_CODE, /\.from\(\s*['"]brands['"]\s*\)/,
        'ink-finder.js must not reference the brands table directly');
});

test('account.js — direct Supabase query path is deleted', () => {
    // Same change as ink-finder.js — printer registration tab.
    assert.doesNotMatch(ACCOUNT_CODE, /\.from\(\s*['"]printer_models['"]\s*\)/,
        'account.js must not reference the printer_models table directly');
});

// ─────────────────────────────────────────────────────────────────────────────
// Bucket C forward-compat — backend response fields are read when present
// ─────────────────────────────────────────────────────────────────────────────

test('shop-page.js — reads smartData.intent.matched_brand_slug for brand narrowing', () => {
    // When backend ships `data.intent.matched_brand_slug`, shop-page.js
    // should prefer it over the first-product heuristic.
    assert.match(SHOP_PAGE_CODE, /smartData\?\.intent\?\.matched_brand_slug/,
        'shop-page.js must prefer intent.matched_brand_slug from backend (passover task 1) over local heuristic');
});

test('shop-page.js — does NOT re-fire getRibbons on the search-results path (backend includes ribbons inline)', () => {
    // 2026-05-11: backend `/smart` returns ribbon-typed rows inline at score
    // 150 when intent.type==='ribbon'. The parallel API.getRibbons fallback
    // was deleted from loadSearchResults — the only remaining API.getRibbons
    // call is the ribbon-page count probe at the top of shop-page.js.
    const body = loadSearchResultsBody();
    assert.doesNotMatch(body, /API\.getRibbons/,
        'loadSearchResults must not call API.getRibbons — backend ships ribbons inline in /smart');
    // The looksLikeSku heuristic also retired the same day.
    assert.doesNotMatch(SHOP_PAGE_CODE, /\blooksLikeSku\b/,
        'looksLikeSku heuristic deleted — backend `data.recovery.rails` is the source of truth');
});

test('shop-page.js — reads smartData.recovery.rails as the source of truth', () => {
    // Backend `data.recovery.rails[]` lists exactly which rails to fire.
    // We trust the list directly — no probing fallback.
    assert.match(SHOP_PAGE_CODE, /smartData\?\.recovery\?\.rails/,
        'shop-page.js must read recovery.rails from backend');
    // The `compat-printers` rail ships printers inline so we skip the
    // round-trip when present.
    assert.match(SHOP_PAGE_CODE, /Array\.isArray\(rail\.printers\)/,
        'shop-page.js must use rail.printers inline when present (backend ships them in the rail payload)');
});

// ─────────────────────────────────────────────────────────────────────────────
// Bucket A — UX-only behaviors stay on frontend (sanity check)
// ─────────────────────────────────────────────────────────────────────────────

test('search.js — debounce / abort / recent-cache / trending-cache stay on frontend', () => {
    const SEARCH_CODE = stripComments(READ('search.js'));
    assert.match(SEARCH_CODE, /DEBOUNCE_MS\s*=\s*250/,
        'debounce stays on frontend — UX-only, server can\'t do this');
    assert.match(SEARCH_CODE, /AbortController/,
        'AbortController stays on frontend — cancels stale inflight requests');
    assert.match(SEARCH_CODE, /RECENT_KEY/,
        'recent searches in localStorage stay on frontend — user-private, no round-trip needed');
    assert.match(SEARCH_CODE, /TRENDING_CACHE_KEY/,
        'trending cache stays on frontend — bandwidth optimization (1 h TTL)');
});

// ─────────────────────────────────────────────────────────────────────────────
// File-size sanity — main.js stays slim after the autocomplete deletion
// ─────────────────────────────────────────────────────────────────────────────

test('main.js — slimmed (initBasicAutocomplete deletion takes ~210 lines)', () => {
    const lines = MAIN_JS.split('\n').length;
    // 520 floor was set after the May 2026 search-thin-frontend audit; the
    // navbar-parity rollout (May 2026) added initActiveNavLink (~33 lines)
    // lifting the ceiling to 555; the admin-header-link rollout (May 2026)
    // added initAdminHeaderLink (~70 lines incl. doc comment) lifting it to
    // 635; the recent-chip-no-submit fix (Jun 2026,
    // search-recent-chip-no-submit-jun2026.md) added focus/change resync of the
    // submit button (~5 lines) lifting it to 640. If main.js grows past this,
    // audit before bumping — the spirit of this test is "don't re-grow the
    // deleted autocomplete logic".
    // The MC audit (Jul 2026) rewrote initAdminHeaderLink to CREATE + inject the
    // admin link for verified admins (ensureLink/removeLink builders) instead of
    // un-hiding static markup, so /admin is never in public page source — ~27
    // lines, lifting the ceiling to 690.
    // The mobile-ux audit (Jul 2026, mobile-ux-audit-jul2026.md §2a) added
    // initStickyHeader — an rAF-throttled scroll toggle that pins the mobile
    // header — ~35 lines incl. doc comment, lifting the ceiling to 725.
    // The mobile-nav-drawer scroll fix (Jul 2026, ERR-103) added setNavMenuBound
    // — measures the open drawer's top and bounds its max-height to the viewport
    // so the brands grid can't fall below the fold — ~25 lines incl. doc comment
    // and a resize listener, lifting the ceiling to 750.
    // The mobile admin entry (Aug 2026, ERR-172) added ensureNavItem to
    // initAdminHeaderLink — the header shortcut is hidden below 1100px
    // (ERR-148), so a verified admin on a phone had no route to /admin; the
    // same reveal now also injects an "Admin Centre" row into the nav drawer
    // — ~30 lines incl. doc comment, lifting the ceiling to 780.
    // The admin outage/refusal split (Aug 2026, ERR-188) rewrote the verify
    // callback in initAdminHeaderLink to branch on AdminAccess.classify()
    // instead of `res.ok && res.data`: a JSON 5xx or 401 envelope does not
    // throw, so the old test was false for a backend outage as well as for a
    // real refusal, and a hiccup silently deleted the admin's own Admin link
    // and wiped the session hint. ~18 lines incl. comments, lifting the
    // ceiling to 790.
    //
    // This ceiling is a tripwire for RE-GROWN SEARCH LOGIC, not a general
    // budget: raise it only for a documented header/nav feature like the ones
    // above, and never for anything that touches the search dropdown. A
    // feature with its own geometry belongs in its own file (see landing.js /
    // window.InkFinderScroll, ERR-137), not here.
    //
    // Sep 2026 (conversion handoff D-P0-4): hide-on-scroll-down /
    // show-on-scroll-up for the pinned phone header, in initStickyHeader —
    // a header feature, nothing to do with search. ~36 lines incl. comments,
    // lifting the ceiling to 830.
    //
    // Oct 2026 (mobile-speed spec fix 4, backend reply 2026-10-25):
    // loadSearchJs/attachSmartSearch run search.js on the first focus,
    // pointer or touch on the box instead of shipping it as a <script>. It is
    // the LOADER only — no suggestion, ranking or dropdown logic; SmartSearch
    // still owns all of that. ~40 lines incl. comments, lifting it to 875.
    // Patch 0021 (Nov 2026, ERR-408) added the Escape-closes-the-mobile-menu
    // handler to initNavigation — a keyboard-trap fix, nothing to do with
    // search. ~12 lines incl. comment, lifting it to 890.
    assert.ok(lines <= 890,
        `main.js is ${lines} lines; expected ≤890. If you've added a load-bearing feature, document it; if you've re-introduced deleted search logic, see readfirst/SEARCH_AUDIT.md.`);
});
