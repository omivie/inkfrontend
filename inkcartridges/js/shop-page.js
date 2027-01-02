    // The `product_type` values behind the "Drums & Supplies" tile — every
    // non-cartridge consumable. Three predicates in this file used to spell the
    // list out longhand, so each one was its own chance to miss a new type, and
    // in Aug 2026 all three did: the backend added `maintenance_box` and the
    // brand facet counted 0 for products /shop was itself listing. They all read
    // this constant now.
    //
    // It MUST stay identical to API._CATEGORY_PRODUCT_TYPES.drums in js/api.js,
    // which is the same membership on the request side; a client-side facet that
    // disagrees with the query it labels is a wrong number, not a missing one.
    // tests/product-type-vocabulary-aug2026.test.js pins the two together, and
    // `npm run audit:types` checks both against the live catalogue.
    const CONSUMABLE_PRODUCT_TYPES = [
        'drum_unit', 'waste_toner', 'maintenance_box', 'belt_unit', 'fuser_kit',
        'fax_film', 'fax_film_refill',
    ];

    // ============================================
    // SEARCH RESULT RECONCILIATION HELPERS
    // ============================================
    // The typeahead dropdown (search.js → /api/search/suggest) and the full
    // results page (/search → /api/search/smart) hit different backend
    // endpoints, so they could disagree: /smart classifies "intent" and will
    // autocorrect a query it judges ambiguous, while /suggest does a plain
    // literal-substring match. For numeric cartridge codes the /smart
    // autocorrect misfires hard — q=511 became "Lexmark MX 511" and returned
    // four Lexmark products that contain "511" nowhere, while the dropdown
    // correctly showed the CL511 / CT3511xx family. These helpers let
    // loadSearchResults detect that divergence and reconcile the results page
    // back to what the dropdown promised. Pinned by
    // tests/search-results-parity-may2026.test.js.

    // MOVED TO utils.js AS `SearchMatch` (ERR-226). These were private to this
    // file, which loads on ONE page; the header typeahead runs on 34 and had no
    // did-you-mean rule at all, so the two surfaces disagreed on the same
    // response. `utils.js` is the only home loaded everywhere both callers run.
    //
    // Do NOT re-add local copies. A second copy is a second vocabulary, and a
    // second vocabulary drifts — that is ERR-150/160, and a test now pins that
    // neither this file nor search.js carries one.
    //
    // Called at CALL time only: every script here is `defer`, so shop-page.js
    // executes before utils.js and `SearchMatch` does not exist yet at IIFE
    // evaluation. Reference it inside functions, never at module scope.
    const normalizeForMatch = (s) => SearchMatch.normalizeForMatch(s);
    const productMatchesQuery = (product, query) => SearchMatch.productMatchesQuery(product, query);

    // Adapt a /suggest payload row to the product shape the card renderer
    // expects. Mirrors search.js's adaptForCard — /suggest sends `price` +
    // `is_genuine`; the shop cards read `retail_price` + `source`.
    function adaptSuggestProduct(p) {
        return Object.assign({}, p, {
            retail_price: p.retail_price != null ? p.retail_price : p.price,
            sku: p.sku || '',
            // ONE brand-source vocabulary (BrandSource, utils.js, ERR-157).
            // The old expression INVENTED 'compatible' for a row carrying
            // neither `source` nor `is_genuine`, because `undefined ? … : …`
            // takes the false branch. BrandSource reads `source` first, then
            // `is_genuine` but only when it is a real boolean, and answers null
            // otherwise — an unknown row is now sorted as unknown rather than
            // silently asserted third-party.
            // /api/search/suggest sends `is_genuine` on every row (verified
            // live 2026-08-12), so real payloads resolve exactly as before.
            source: BrandSource.of(p),
            brand: p.brand || null,
            category: p.category || null,
        });
    }

    // Union the dropdown's ranked shortlist (/suggest) with the full literal
    // search set (/api/products?search=). Dropdown order is preserved first,
    // then any products-search rows the dropdown did not surface. Deduped by
    // id, then sku, then normalized name. When the same product appears in
    // both lists the richer /api/products object wins the slot (it carries
    // canonical_url + discount fields the /suggest payload omits) but keeps
    // the dropdown's position. Guarantees the results page is a superset of —
    // never a subset of — what the dropdown showed.
    // The ONE product-identity vocabulary for de-duplication on the search
    // path: id, then upper-cased sku, then normalized name. Two rows are the
    // same product when they share ANY key — /suggest and /api/products
    // disagree about which fields they populate, so a single key is not enough.
    // Extracted (ERR-133) so mergeLiteralResults and the compat-row
    // preservation below cannot drift into two different notions of "same
    // product"; behaviour is byte-identical to the inline version it replaced.
    function productIdentityKeys(product) {
        const keys = [];
        if (!product) return keys;
        if (product.id != null && product.id !== '') keys.push('id:' + String(product.id));
        if (product.sku) keys.push('sku:' + String(product.sku).toUpperCase());
        const n = normalizeForMatch(product.name);
        if (n) keys.push('name:' + n);
        return keys;
    }

    const skuOf = (product) => (product && product.sku ? String(product.sku).toUpperCase() : '');

    // An index of "products already accounted for", and the ONE place that
    // decides whether a new row is one of them. Every dedup on the search path
    // goes through this so they cannot drift into separate notions of "same
    // product" — the drift ERR-133 extracted productIdentityKeys to prevent.
    //
    // THE SKU VETO (ERR-277). A name match alone used to be enough, so two rows
    // with DIFFERENT, KNOWN SKUs were merged into one card whenever their titles
    // normalized equal — and the row we dropped was the one the customer might
    // have wanted. That is the assertion `ProductIdentity` (utils.js) says the
    // frontend must never make: deciding two database rows are one product is a
    // claim about identity we cannot support, and the cards path deliberately
    // MARKS look-alikes instead of hiding either (ERR-195).
    //
    // The name key still has a real job: /api/search/suggest rows can arrive
    // without a sku (adaptSuggestProduct defaults it to ''), and without the
    // name we would show the same product twice. So the rule is:
    //   id match                      -> same product
    //   sku match                      -> same product
    //   name match, neither side naming a DIFFERENT sku -> same product
    //   name match, two different known skus            -> TWO products
    // The backend asked for exactly this in the Sep 2026 duplicate-pack
    // retirement hand-off §4: a name-based dedup is unsafe because HP DesignJet
    // sells one series in several volumes (G728130MLCMY $583.49 vs
    // G728300MLCMY $1158.49 — both live, both in the `728` drilldown, verified
    // 2026-09-20) which a loose comparison reads as duplicates.
    function identityIndex() {
        const byId = new Map();    // id   -> stored value (true when none given)
        const bySku = new Map();   // SKU  -> stored value
        // normalized name -> { sku: the SKU that claimed it ('' if none), value }
        const byName = new Map();

        // The stored value for the row this product is already accounted for
        // by, or undefined when it is a product we have not seen.
        function find(product) {
            if (!product) return undefined;
            const id = (product.id != null && product.id !== '') ? String(product.id) : '';
            if (id && byId.has(id)) return byId.get(id);
            const sku = skuOf(product);
            if (sku && bySku.has(sku)) return bySku.get(sku);
            const n = normalizeForMatch(product.name);
            if (!n || !byName.has(n)) return undefined;
            const claim = byName.get(n);
            // THE VETO — two rows that each name a sku, and name different
            // ones, are two products however identical their titles read.
            if (sku && claim.sku && sku !== claim.sku) return undefined;
            return claim.value;
        }

        return {
            add(product, value) {
                if (!product) return;
                const v = value === undefined ? true : value;
                const id = (product.id != null && product.id !== '') ? String(product.id) : '';
                const sku = skuOf(product);
                if (id && !byId.has(id)) byId.set(id, v);
                if (sku && !bySku.has(sku)) bySku.set(sku, v);
                const n = normalizeForMatch(product.name);
                if (n && !byName.has(n)) byName.set(n, { sku, value: v });
            },
            find,
            has(product) { return find(product) !== undefined; },
        };
    }

    // Rows from `candidates` that are not already present in `existing`.
    // Order-preserving. Used to carry compat rows across a reconciliation swap
    // without duplicating any row the literal set already supplied. Identity is
    // identityIndex's, so the SKU veto above applies here too.
    // Pinned by tests/ribbon-compat-search-additive-jul2026.test.js.
    function rowsNotAlreadyIn(candidates, existing) {
        if (!Array.isArray(candidates)) return [];
        const seen = identityIndex();
        for (const p of (Array.isArray(existing) ? existing : [])) seen.add(p);
        return candidates.filter((p) => (p ? !seen.has(p) : false));
    }

    // REGIONAL ALIAS (backend re-check 2026-09-28 §5a-e, ERR-294). A query for a
    // code that is sold under another name here ("canon pg540" — PG-540 is the
    // UK/EU code, NZ printers take PG-640) comes back from /smart with NO
    // products of its own, no correction, and:
    //   alias_suggestion: { from, to[], note, search_query }
    //   alias_results:    [ …the rows for `to`… ]
    // Returns { note, searchQuery, from, rows } when that answer is usable, else
    // null. Only when /smart's own list is empty: the backend documents the
    // shape for that case, and a query with rows of its own keeps them.
    function searchAlias(smartData, products) {
        if (!smartData || (Array.isArray(products) && products.length)) return null;
        const s = smartData.alias_suggestion;
        const rows = Array.isArray(smartData.alias_results)
            ? smartData.alias_results.filter((p) => p && typeof p.sku === 'string' && p.sku)
            : [];
        if (!s || typeof s !== 'object' || typeof s.note !== 'string' || !s.note.trim() || !rows.length) return null;
        const to = Array.isArray(s.to) ? s.to.filter((t) => typeof t === 'string' && t) : [];
        return {
            note: s.note.trim(),
            from: typeof s.from === 'string' ? s.from : '',
            to,
            searchQuery: typeof s.search_query === 'string' && s.search_query.trim() ? s.search_query.trim() : (to[0] || ''),
            rows,
        };
    }

    // PRINTER FINDER, NO MATCH (ERR-296, turnaround doc #7). The finder on
    // /ink-cartridges and /toner-cartridges submits /shop?q=<model>&from=finder.
    // True when THAT search came back with rows but no printer: the rows match
    // the words typed, not a machine we know. Pure, so a test can run it.
    function finderSearchWithoutPrinter(smartData, search) {
        if (!smartData || (smartData.matched_printer && smartData.matched_printer.name)) return false;
        if (!Array.isArray(smartData.products) || !smartData.products.length) return false;
        return new URLSearchParams(search || '').get('from') === 'finder';
    }

    // The way out when we cannot name the printer: a person, a photo, or the
    // code on the old cartridge. Phone from LegalConfig (the one owner of it),
    // with the same literal the static header ships as the fallback.
    function finderHelpHtml() {
        const L = (typeof window !== 'undefined' && window.LegalConfig) || {};
        const display = L.phoneDisplay || '027 474 0115';
        const e164 = L.phoneE164 || '+64274740115';
        return `<span class="finder-help"><a href="/quote">Send us a photo or your list</a> · `
            + `<a href="tel:${Security.escapeAttr(e164)}">Call ${Security.escapeHtml(display)}</a></span>`;
    }

    // A section heading's text, after its badge: whitespace collapsed, and a
    // leading source word dropped because the badge already says it — the
    // shopper reads "Compatible Brother Cartridges", never "Compatible
    // Compatible …" (ERR-294). Pinned by tests/four-replies-backend-response-sep2026.test.js.
    function sectionTitleText(text) {
        return String(text == null ? '' : text).replace(/\s+/g, ' ').trim()
            .replace(/^(compatible|genuine|original)\s+/i, '');
    }

    function mergeLiteralResults(suggestList, fallbackProducts) {
        const fallback = Array.isArray(fallbackProducts) ? fallbackProducts : [];
        const suggest = Array.isArray(suggestList) ? suggestList : [];
        const byId = new Map();
        const bySku = new Map();
        for (const p of fallback) {
            if (p && p.id != null && p.id !== '') byId.set(String(p.id), p);
            if (p && p.sku) bySku.set(String(p.sku).toUpperCase(), p);
        }
        const seen = identityIndex();
        const out = [];
        const used = new Set();
        const mark = (p) => seen.add(p);
        const isSeen = (p) => seen.has(p);
        for (const s of suggest) {
            const adapted = adaptSuggestProduct(s);
            const richer = (adapted.id != null && byId.get(String(adapted.id)))
                || (adapted.sku && bySku.get(adapted.sku.toUpperCase()))
                || null;
            const row = richer || adapted;
            if (isSeen(row)) continue;
            mark(row);
            if (richer) used.add(richer);
            out.push(row);
        }
        for (const p of fallback) {
            if (used.has(p) || isSeen(p)) continue;
            mark(p);
            out.push(p);
        }
        return out;
    }

    // True when `query` names a REAL product code on `product` — not an
    // incidental substring. Used to strip the off-topic flood from the literal-
    // search fallback union for digit queries: q=220 must keep "220" and
    // "220XL" but drop "220V" (voltage), "(220 pages)" (page count), and digits
    // embedded in a longer code ("72200.01", "IDK22205", "106R01220", "B220Z00",
    // "CT351220"). Two signals, series_codes preferred:
    //   1. product.series_codes contains the query (optionally + a yield suffix).
    //   2. the query appears in name/sku as a boundary-delimited code token
    //      (optionally + a yield suffix), and is NOT followed by "page(s)".
    // Boundaries use the RAW text (not normalizeForMatch, which would collapse
    // "220 pages" → "220pages" and re-admit it).
    //
    // The two rules this encodes — respect token BOUNDARIES, and reject
    // "<code> page(s)" — are the same two rules the PDP's related-products
    // filter needs, and the same two that two `ilike('name','%code%')` call
    // sites got wrong badly enough to sell a customer a cartridge that didn't
    // fit their printer (ERR-135). They now live in exactly one place,
    // CompatSource (utils.js). This function is the shop-page adapter that
    // normalizes the query first; the matching itself is no longer local.
    function queryCodeMatch(product, query) {
        if (!product) return false;
        const q = normalizeForMatch(query);
        if (!q) return false;
        const cs = (typeof window !== 'undefined' && window.CompatSource) || null;
        if (!cs) {
            // utils.js is loaded on every page that loads shop-page.js, so this
            // is unreachable in the browser. Say so out loud if it ever happens
            // rather than silently answering "no match" — a mute false here
            // would quietly strip the on-topic filter off every digit query.
            DebugLog.error('queryCodeMatch: CompatSource unavailable — utils.js did not load');
            return false;
        }
        // 1. series_codes (backend-canonical), normalized on both sides.
        const codes = Array.isArray(product.series_codes) ? product.series_codes : [];
        const codeRe = cs.codeExactRegex(q);
        for (const c of codes) {
            const nc = normalizeForMatch(c);
            if (nc && (nc === q || codeRe.test(nc))) return true;
        }
        // 2. bounded code token in name/sku, rejecting "<q> page(s)".
        for (const field of [product.name, product.sku]) {
            if (cs.textHasCodeToken(field, q)) return true;
        }
        return false;
    }

    // True when the /smart result set contains at least one COMPATIBILITY
    // match — a row the backend surfaced because the query names a machine in
    // the product's free-text "for use in" list (e.g. q=VP6000 → the AP800
    // ribbon 307.11), tagged match_reason:"compatibility". Pure so it stays
    // unit-testable via the window hook. Pinned by
    // tests/compat-search-badge-jul2026.test.js.
    //
    // NOTE (ERR-133): this is a *predicate*, no longer a veto. Until Jul 2026
    // the backend emitted compat rows only as a last-resort fallback, so "any
    // compat row" implied "the whole set is compat" and suppressing the
    // reconciliation paths was a safe way to protect them. Backend commit
    // 1d43034 made compat matches ADDITIVE — they now ride along beside real
    // cartridge/toner hits — and that equivalence broke: one ribbon could
    // switch off the literal repair for the direct rows next to it. Use
    // partitionCompatRows below to reconcile the direct rows and PRESERVE the
    // compat ones, which is strictly stronger than suppressing the repair.
    function hasCompatibilityMatch(products) {
        return Array.isArray(products)
            && products.some(p => p && p.match_reason === 'compatibility');
    }

    // Split a /smart result set into the rows that matched the query directly
    // (name / SKU / tsvector / structured printer compat) and the rows the
    // backend surfaced only because the query names a machine in their
    // free-text "for use in" list (match_reason:"compatibility").
    //
    // The two groups obey different rules, which is the whole reason to
    // separate them:
    //   • direct rows are what the literal-search reconciliation below is
    //     allowed to second-guess and replace;
    //   • compat rows are a weaker answer than a name/SKU hit, so they must
    //     never be counted among the rows the literal set is competing to
    //     beat, never outrank a direct hit, and never be dropped by a swap.
    //
    // ⚠️ ERR-144 — the reason this partition exists changed underneath it.
    // Until backend `99d798b` (2026-08-04) a compat row literally did NOT
    // appear in name/SKU, so the literal union (/api/products?search= ∪
    // /api/search/suggest) could never contain one; replacing a set with that
    // union therefore DELETED them (ERR-083, and again via exact mode in
    // ERR-133), and "carry them across the swap" was the whole fix. That
    // commit made the "for use in" blob searchable on /api/search/suggest too,
    // so the literal union CAN now contain compat rows — but the typeahead
    // payload carries no match_reason, so they arrive UNTAGGED and this
    // function classifies them as `direct`. See reattachCompatProvenance
    // below: the reconciliation re-labels them from /smart's own rows BEFORE
    // partitioning, so everything downstream of that point is sound again.
    // Do not "simplify" this by trusting the literal set's provenance — it
    // has none.
    //
    // STABLE: backend order is preserved within each group, so callers can
    // concat direct+compat to get "direct hits first, then also-fits rows"
    // without ever comparing two rows' relevance_score. That keeps the
    // no-client-resort rule (see loadSearchResults) intact — this is a
    // partition by provenance, not a re-rank.
    //
    // Pure + null-safe so it stays unit-testable via the window hook. Pinned
    // by tests/ribbon-compat-search-additive-jul2026.test.js.
    function partitionCompatRows(products) {
        const direct = [];
        const compat = [];
        if (!Array.isArray(products)) return { direct, compat };
        for (const p of products) {
            if (!p) continue;
            if (p.match_reason === 'compatibility') compat.push(p);
            else direct.push(p);
        }
        return { direct, compat };
    }

    // ERR-144 — restore the provenance a dedup would otherwise throw away.
    //
    // THE FRONTEND NEVER ASSERTS COMPATIBILITY (ERR-135). This function does
    // not violate that, and the distinction is the whole justification for it:
    // A COMPAT ROW MAY BE RE-LABELLED, NEVER LABELLED. Every match_reason /
    // matched_token written here is copied off /smart's OWN row, for the SAME
    // product, resolved in the SAME request cycle for the SAME query. Nothing
    // is derived, guessed, or matched locally — if /smart did not call a
    // product a compatibility hit, nothing here can make it one.
    //
    // Why it's needed: backend `99d798b` made the "for use in" blob searchable
    // on /api/search/suggest, which this page uses as its literal-match CONTROL
    // SET (loadSearchResults below), not as a dropdown feed. Those rows carry
    // no match_reason — the typeahead endpoints deliberately omit it — so the
    // same ribbon exists twice: tagged in /smart's set, untagged in the literal
    // union. mergeLiteralResults prefers the literal copy (it carries richer
    // fields), and rowsNotAlreadyIn then sees the row as "already supplied" and
    // re-appends nothing. Net effect before this fix: the "Fits <model>" chip
    // ERR-133 shipped silently vanished on every swap path, and the row sorted
    // among the direct hits. Measured live 2026-08-04 on AP830, AP8100, VP6000,
    // AP1000, SP1000, TR910, GX6750, AX220, CE50, CE60.
    //
    // Identity goes through productIdentityKeys — the SAME notion of "same
    // product" as mergeLiteralResults and rowsNotAlreadyIn. Do not invent a
    // second one; three implementations is how the ERR-135 pair drifted.
    //
    // Pure, order-preserving, non-mutating (rows are copied, never patched in
    // place), never drops a row, and IDEMPOTENT — a row that already carries a
    // match_reason of its own is returned untouched, so a /smart-sourced set
    // passes through unchanged and running it twice changes nothing.
    // Pinned by tests/ribbon-typeahead-compat-aug2026.test.js.
    function reattachCompatProvenance(rows, compatRows) {
        if (!Array.isArray(rows)) return [];
        if (!Array.isArray(compatRows) || compatRows.length === 0) return rows;
        const byKey = identityIndex();
        let tagged = 0;
        for (const c of compatRows) {
            if (!c || c.match_reason !== 'compatibility') continue;
            byKey.add(c, c);
            tagged++;
        }
        if (tagged === 0) return rows;
        return rows.map((row) => {
            // An own match_reason is the backend's verdict for THIS row — never
            // overwrite it. Only a row the backend told us nothing about can be
            // re-labelled, and only from a row it did speak about.
            if (!row || row.match_reason) return row;
            // Same identity rule as the merges — a title collision alone must
            // not stamp one product's provenance onto a different SKU.
            const found = byKey.find(row);
            const source = (found && found !== true) ? found : null;
            if (!source) return row;
            return Object.assign({}, row, {
                match_reason: source.match_reason,
                matched_token: source.matched_token,
            });
        });
    }

    // search-ux-frontend-jul2026 §1 — tally the provenance tags /smart stamps on
    // rows that aren't a literal keyword hit (`match_reason`: semantic | fuzzy |
    // compatibility | null). The result decides HOW we label the set:
    //   • all rows semantic → one "Best matches for your search" section notice.
    //   • some rows semantic → a per-card "Suggested" chip on just those rows.
    //   • any fuzzy row      → a "Showing results similar to '<token>'" banner
    //                          (SKU/model typo; token from the first fuzzy row).
    //   • compatibility      → per-card "Fits <token>" chip (handled elsewhere).
    // Never surface the raw enum. Pure so it stays unit-testable via the window
    // hook; safe on null/empty/malformed input. Pinned by
    // tests/search-match-reason-labelling-jul2026.test.js.
    function summarizeMatchReasons(products) {
        const summary = {
            total: 0, semantic: 0, fuzzy: 0, compatibility: 0,
            fuzzyToken: null, hasSemantic: false, allSemantic: false,
        };
        if (!Array.isArray(products)) return summary;
        for (const p of products) {
            if (!p) continue;
            summary.total++;
            const reason = p.match_reason;
            if (reason === 'semantic') summary.semantic++;
            else if (reason === 'fuzzy') {
                summary.fuzzy++;
                if (!summary.fuzzyToken && p.matched_token) summary.fuzzyToken = p.matched_token;
            } else if (reason === 'compatibility') summary.compatibility++;
        }
        summary.hasSemantic = summary.semantic > 0;
        // "all" means every returned row is a semantic hit — the whole set is a
        // best-guess answer, so a single header reads truer than N chips.
        summary.allSemantic = summary.total > 0 && summary.semantic === summary.total;
        return summary;
    }

    // Test hook — exercised by tests/search-results-parity-may2026.test.js,
    // tests/compat-search-badge-jul2026.test.js,
    // tests/ribbon-compat-search-additive-jul2026.test.js and
    // tests/ribbon-typeahead-compat-aug2026.test.js. Also loaded by
    // scripts/audit-ribbon-typeahead.mjs so the live audit runs the SHIPPED
    // helpers rather than a copy of them.
    // Not a public surface; product code calls the locals directly.
    if (typeof window !== 'undefined') {
        window._searchParityHelpers = {
            normalizeForMatch, productMatchesQuery, adaptSuggestProduct, mergeLiteralResults,
            queryCodeMatch, hasCompatibilityMatch, summarizeMatchReasons,
            partitionCompatRows, productIdentityKeys, rowsNotAlreadyIn, identityIndex,
            reattachCompatProvenance, searchAlias, sectionTitleText,
            finderSearchWithoutPrinter, finderHelpHtml,
        };
    }

    // ============================================
    // DRILL-DOWN NAVIGATION STATE MACHINE
    // ============================================
    const DrilldownNav = {
        // Current state
        state: {
            level: 'brands',
            brand: null,
            category: null,
            code: null,
            printer: null,      // For printer-based product lookup
            printerName: null,  // Display name for the printer
            type: null,         // 'genuine' or 'compatible' filter
            // Mobile Filter & Sort sheet (mobile-ux-audit-jul2026 §2b). Both are
            // client-side refinements applied at render time over the loaded
            // rows — there is no backend facet endpoint (audit §7).
            sort: 'recommended', // recommended | price_asc | price_desc | name_asc | name_desc
            inStock: false,      // in-stock-only toggle
            page: 1             // Pagination — only meaningful on search-results level
        },

        // Allowed values for the Filter & Sort sheet's sort control. Named
        // to match the backend's /api/shop `sort` param vocabulary even though
        // the sort itself is applied client-side (audit §2b/§7).
        SORT_OPTIONS: ['recommended', 'price_asc', 'price_desc', 'name_asc', 'name_desc'],

        // Navigation version to prevent race conditions
        // Incremented on each navigation, checked before rendering
        navigationVersion: 0,

        // Whether the /api/shop endpoint is available (set to false on first 404/error)
        _shopEndpointAvailable: true,

        // Cached data
        cache: {
            brands: null,
            products: {}
        },

        // Static categories - mapped to backend API values
        categories: [
            { id: 'ink',          name: 'Ink Cartridges',  icon: 'droplet',   apiCategory: 'ink' },
            { id: 'toner',        name: 'Toner Cartridges', icon: 'box',       apiCategory: 'toner' },
            { id: 'consumable',   name: 'Drums & Supplies', icon: 'disc',      apiCategory: 'drums' },
            { id: 'label_tape',   name: 'Label Tape',       icon: 'tag',       apiCategory: 'label' },
            { id: 'paper',        name: 'Paper',             icon: 'image',     apiCategory: 'paper' },
            { id: 'ribbons',      name: 'Printer Ribbons',  icon: 'file-text', apiCategory: 'ribbons' }
        ],

        // Toner ⇄ drums. Since backend 5c8b73b (2026-11-20) the backend owns
        // pairing: `series[].count` and the own-category `?code=` listing both
        // include the drums that fit a toner's printers (and vice versa), and a
        // DR code is never a toner tile. The FE recount walk + printer join that
        // used to do this (ERR-337/358/379) were DELETED (ERR-384). The one job
        // left here: an old tile link `?category=toner&code=DR…` (or drums+TN…)
        // now lists nothing in its own category, so it is moved to the
        // category whose tile that code IS (_adoptPartnerCategory).
        RELATED_CATEGORY: { toner: 'consumable', consumable: 'toner' },

        // URL-boundary translation between the backend's canonical category
        // slugs (ink, toner, ribbon, drums, label, paper — IA reorg Jul 2026)
        // and this controller's internal tab ids. Internal ids stay untouched
        // everywhere else (tab state, cache keys, counts, display names);
        // ONLY what we read from and write to the address bar is translated.
        CATEGORY_INTERNAL_BY_CANONICAL: { drums: 'consumable', label: 'label_tape', ribbon: 'ribbons' },
        CATEGORY_CANONICAL_BY_INTERNAL: { consumable: 'drums', label_tape: 'label', ribbons: 'ribbon' },

        // (`compatiblePrefix` field removed 2026-05-03 — five duplicate
        // `isCompatibleProduct` definitions used to fall back to
        // `name.includes(compatiblePrefix)` for legacy data; all now trust
        // `product.source === 'compatible'`. Search audit: SEARCH_AUDIT.md.)

        // Brand display info with local logos
        brandInfo: {
            brother: { name: 'Brother', logo: '/assets/brands/brother.png' },
            canon: { name: 'Canon', logo: '/assets/brands/canon.png' },
            epson: { name: 'Epson', logo: '/assets/brands/epson.png' },
            hp: { name: 'HP', logo: '/assets/brands/hp.png' },
            samsung: { name: 'Samsung', logo: '/assets/brands/samsung.svg' },
            lexmark: { name: 'Lexmark', logo: '/assets/brands/lexmark.png' },
            oki: { name: 'OKI', logo: '/assets/brands/oki.svg' },
            'fuji-xerox': { name: 'Fuji Xerox', logo: '/assets/brands/fuji-xerox.png' },
            kyocera: { name: 'Kyocera', logo: '/assets/brands/kyocera.svg' },
            dymo: { name: 'Dymo', logo: 'https://lmdlgldjgcanknsjrcxh.supabase.co/storage/v1/object/public/public-assets/logos/dymo.png' }
        },

        // DOM Elements
        elements: {
            breadcrumbList: document.getElementById('breadcrumb-list'),
            title: document.getElementById('drilldown-title'),
            productTypeLabel: document.getElementById('product-type-label'),
            levelBrands: document.getElementById('level-brands'),
            levelCategories: document.getElementById('level-categories'),
            levelCodes: document.getElementById('level-codes'),
            levelProducts: document.getElementById('level-products'),
            brandsGrid: document.getElementById('brands-grid'),
            ribbonsBrandsGrid: document.getElementById('ribbons-brands-grid'),
            categoriesGrid: document.getElementById('categories-grid'),
            codesGrid: document.getElementById('codes-grid'),
            genuineProducts: document.getElementById('genuine-products'),
            compatibleProducts: document.getElementById('compatible-products'),
            genuineSection: document.getElementById('genuine-section'),
            compatibleSection: document.getElementById('compatible-section'),
            sourceSections: document.getElementById('source-sections'),
            sourceJump: document.getElementById('source-jump'),
            sourceJumpCompatible: document.getElementById('source-jump-compatible'),
            compatibleTitleText: document.getElementById('compatible-title-text'),
            genuineTitleText: document.getElementById('genuine-title-text'),
            // category-page-contract-may2026.md §2 — the page-level
            // "For Use In: …" aggregation has been retired from list views.
            // Backend never emits a top-level compatible_printers[] for
            // list endpoints; the previous client-side aggregation has
            // been stripped. The PDP keeps its per-product printer block.
            yieldBanner: document.getElementById('yield-banner'),
            yieldValue: document.getElementById('yield-value'),
            loading: document.getElementById('drilldown-loading'),
            empty: document.getElementById('drilldown-empty'),
            emptyMessage: document.getElementById('empty-message'),
            // shop-transient-failure-recovery-may2026.md — separate error pane
            // (with Retry button) so a real failure is visually distinct from
            // "no products in this category" and doesn't look terminal to the
            // user when api.js's transient retry was exhausted.
            error: document.getElementById('drilldown-error'),
            errorMessage: document.getElementById('error-message'),
            errorRetryBtn: document.getElementById('drilldown-retry-btn'),
            // Skeleton elements
            skeletonBrands: document.getElementById('skeleton-brands'),
            skeletonCategories: document.getElementById('skeleton-categories'),
            skeletonCodes: document.getElementById('skeleton-codes'),
            skeletonProducts: document.getElementById('skeleton-products')
        },

        // =========================================
        // INITIALIZATION
        // =========================================
        async init() {
            // ERR-327 jump buttons — Compatible is stacked above Genuine and
            // each section's head row carries a button to the OTHER one: cyan
            // (beside the Compatible heading) goes down to Genuine, yellow
            // (beside the Genuine heading) back up to Compatible, landing its
            // head row — cyan button included — fully on screen (gaps are
            // scroll-margin-top in pages.css). Shown only by
            // _syncSourceColumns. No hash: the route lives in the query.
            [['sourceJump', 'genuineSection'], ['sourceJumpCompatible', 'compatibleSection']]
                .forEach(([btnKey, sectionKey]) => {
                    const btn = this.elements[btnKey];
                    if (!btn) return;
                    btn.addEventListener('click', () => {
                        const target = this.elements[sectionKey];
                        if (target && target.scrollIntoView) {
                            target.scrollIntoView({ behavior: 'smooth', block: 'start' });
                        }
                    });
                });

            // Re-run the current level once admin preview turns on (ERR-234).
            //
            // Admin preview resolves over the network and is deliberately never
            // awaited before first paint, so an admin's first grid is the public
            // one — without an admin-only product in it. This repaints when the
            // answer arrives. One shot: it re-enters loadCurrentLevel through the
            // normal navigationVersion guard, so a repaint that lands after the
            // shopper has navigated away is discarded like any other stale load.
            try {
                window.addEventListener('admin-preview:ready', async () => {
                    // ERR-264 — THE REPAINT MAY NOT DESTROY A GOOD PAGE.
                    //
                    // This second pass exists only to ADD admin-only rows to a grid
                    // the shopper's route already rendered. If it fails it has
                    // nothing to contribute, and the correct outcome is the page the
                    // admin is already looking at — not an error pane over it. That
                    // inversion is exactly what was reported: a signed-out visitor
                    // saw nineteen cards on /search?q=273h while the admin saw
                    // "We couldn't load products", because the mirror leg of the
                    // repaint failed and showError() painted over a good render.
                    //
                    // api.js now degrades a failing mirror to the public route
                    // (_catalogReadWithPublicFallback), so this flag is the second
                    // line of defence, not the first. Both are wanted: the fallback
                    // fixes the cause, this fixes the blast radius.
                    this._adminRepaint = true;
                    try {
                        this.navigationVersion++;
                        await this.loadCurrentLevel(this.navigationVersion);
                    } finally {
                        this._adminRepaint = false;
                    }
                }, { once: true });
            } catch (_) { /* no window (tests) */ }

            // Parse URL params to restore state
            this.parseURLState();

            // ERR-403 — ask early whether the brand has a page, so the answer is
            // usually in before the level renders its breadcrumb.
            if (this.state.brand) this._brandPage(this.state.brand);

            // Inject CollectionPage / BreadcrumbList JSON-LD for the current
            // view BEFORE the level loads (backend handoff 2026-09-28 §3): it
            // needs only brand/category/printer, which parseURLState has just
            // set, and waiting made /api/schema/collection start after the
            // slowest level request. It is not awaited. navigateTo and popstate
            // re-inject when the view changes.
            this.injectCollectionSchema();

            // Load initial level based on state
            this.navigationVersion++;
            await this.loadCurrentLevel(this.navigationVersion);

            // Render active filter indicators
            this.renderActiveFilters();

            // Set up browser navigation
            window.addEventListener('popstate', (e) => {
                if (e.state) {
                    this.state = e.state;
                } else {
                    this.parseURLState();
                }
                this.navigationVersion++;
                this.loadCurrentLevel(this.navigationVersion);
                this.renderActiveFilters();
                this.injectCollectionSchema();
            });

            // BFCACHE / NAVIGATION-AWAY GUARDS (bfcache-restore-may2026.md)
            // Symptom: clicking a product card → pressing Back fast pinned a
            // sticky "Failed to load products. Please try again." state on
            // the shop page. Two cooperating fixes:
            //   1. `pagehide` bumps navigationVersion. Every loader's catch
            //      block early-returns when navigationVersion changes, so
            //      an in-flight fetch that rejects during unload no longer
            //      writes the empty-error DOM that gets snapshotted into
            //      the back/forward cache.
            //   2. `pageshow` with event.persisted === true means the
            //      browser restored a bfcache snapshot; DOMContentLoaded
            //      did NOT fire, so any stale empty/error DOM is still
            //      visible. Re-run loadCurrentLevel against the now-current
            //      URL to refresh the view.
            window.addEventListener('pagehide', () => {
                this._unloading = true;
                this.navigationVersion++;
            });
            window.addEventListener('pageshow', (e) => {
                this._unloading = false;
                if (!e.persisted) return;
                if (this.elements.empty) this.elements.empty.hidden = true;
                if (this.elements.error) this.elements.error.hidden = true;
                this.parseURLState();
                this.navigationVersion++;
                this.loadCurrentLevel(this.navigationVersion);
                this.renderActiveFilters();
                this.injectCollectionSchema();
            });

            // Set up search form to preserve current filters
            this.setupSearchForm();

            // Mobile Filter & Sort sheet wiring (mobile-ux-audit-jul2026 §2b).
            this.initFilterSort();
        },

        // Embed CollectionPage / BreadcrumbList JSON-LD for the current view.
        // Routes to:
        //   - Schema.injectPrinter(slug) when on a printer page (`?printer_slug=...`)
        //   - Schema.injectCollection(brand, category) for everything else
        // Both fall back to the local _writeJsonLdScripts pathway if the
        // unified Schema module isn't loaded (defence in depth).
        async injectCollectionSchema() {
            const brand = this.state.brand;
            const category = this.state.category;
            const printer = this.state.printer;

            // Printer page wins — backend has a dedicated CollectionPage for it.
            if (printer) {
                if (typeof Schema !== 'undefined' && Schema.injectPrinter) {
                    Schema.injectPrinter(printer);
                    if (typeof Schema.remove === 'function') {
                        Schema.remove(['collection-jsonld-collection-page', 'collection-jsonld-breadcrumbs']);
                    }
                    return;
                }
                // Fallback if Schema module didn't load.
                try {
                    const res = await API.getPrinterSchema(printer);
                    if (res && res.ok && res.data) {
                        this._writeJsonLdScripts({
                            'printer-jsonld-collection-page': res.data.collectionPage,
                            'printer-jsonld-breadcrumbs': res.data.breadcrumbs,
                        });
                    }
                } catch (_) { /* additive */ }
                this._removeCollectionSchema();
                return;
            }

            // Need at least one of brand/category for a meaningful CollectionPage entry.
            if (!brand && !category) {
                this._removeCollectionSchema();
                if (typeof Schema !== 'undefined' && Schema.remove) {
                    Schema.remove(['printer-jsonld-collection-page', 'printer-jsonld-breadcrumbs']);
                }
                return;
            }

            if (typeof Schema !== 'undefined' && Schema.injectCollection) {
                Schema.injectCollection(brand, category);
                if (typeof Schema.remove === 'function') {
                    Schema.remove(['printer-jsonld-collection-page', 'printer-jsonld-breadcrumbs']);
                }
                return;
            }

            try {
                const res = await API.getCollectionSchema({ brand: brand || undefined, category: category || undefined });
                if (!res || !res.ok || !res.data) {
                    this._removeCollectionSchema();
                    return;
                }
                this._writeJsonLdScripts({
                    'collection-jsonld-collection-page': res.data.collectionPage,
                    'collection-jsonld-breadcrumbs': res.data.breadcrumbs,
                });
            } catch (_) {
                // Non-critical — JSON-LD is additive
            }
        },

        _writeJsonLdScripts(map) {
            Object.keys(map).forEach(id => {
                const value = map[id];
                if (!value) return;
                let el = document.getElementById(id);
                if (!el) {
                    el = document.createElement('script');
                    el.type = 'application/ld+json';
                    el.id = id;
                    document.head.appendChild(el);
                }
                el.textContent = JSON.stringify(value);
            });
        },

        _removeCollectionSchema() {
            ['collection-jsonld-collection-page', 'collection-jsonld-breadcrumbs'].forEach(id => {
                const el = document.getElementById(id);
                if (el) el.remove();
            });
        },

        // Reuses the site-wide nav search form. Hidden brand/type inputs are
        // injected at submit time so the navbar markup stays byte-identical
        // across every page (see project_navbar_parity_may2026).
        setupSearchForm() {
            const searchForm = document.getElementById('site-search-form');
            if (!searchForm) return;

            const upsertHidden = (name, value) => {
                let field = searchForm.querySelector(`input[type="hidden"][name="${name}"]`);
                if (value == null || value === '') {
                    if (field) field.remove();
                    return;
                }
                if (!field) {
                    field = document.createElement('input');
                    field.type = 'hidden';
                    field.name = name;
                    searchForm.appendChild(field);
                }
                field.value = value;
            };

            searchForm.addEventListener('submit', () => {
                upsertHidden('brand', this.state.brand);
                upsertHidden('source', this.state.type);
            });
        },

        // Clear all filters and reset to initial state
        clearAllFilters() {
            // Clear cache to ensure fresh data
            this.cache.products = {};

            // Reset state
            this.state = {
                level: 'brands',
                brand: null,
                category: null,
                code: null,
                printer: null,
                printerName: null,
                printerModel: null,
                printerModelDisplay: null,
                search: null,
                type: null,
                sort: 'recommended',
                inStock: false,
                page: 1
            };

            // Clear URL
            history.pushState(this.state, '', window.location.pathname);

            // Reload brands level
            this.navigationVersion++;
            this.loadCurrentLevel(this.navigationVersion);
        },

        // Remove a specific filter
        removeFilter(filterType) {
            switch (filterType) {
                case 'type':
                    this.state.type = null;
                    break;
                case 'search':
                    this.state.search = null;
                    this.state.page = 1;
                    // If we were in search-results, go back to brands or current nav level
                    if (this.state.level === 'search-results') {
                        if (this.state.code) {
                            this.state.level = 'products';
                        } else if (this.state.category) {
                            this.state.level = 'codes';
                        } else if (this.state.brand) {
                            this.state.level = 'categories';
                        } else {
                            this.state.level = 'brands';
                        }
                    }
                    break;
                case 'brand':
                    this.state.brand = null;
                    this.state.category = null;
                    this.state.code = null;
                    this.state.level = 'brands';
                    break;
                case 'category':
                    this.state.category = null;
                    this.state.code = null;
                    this.state.level = 'categories';
                    break;
            }

            // Invalidate cache
            this.cache.products = {};

            // Series-page source filter handoff (2026-10-08): removing the
            // source chip REPLACES the entry. The ad landed on ?source=…, and
            // Back should leave the page, not restore a filter just dismissed.
            this.updateURL({ replace: filterType === 'type' });
            this.navigationVersion++;
            this.loadCurrentLevel(this.navigationVersion);
            this.renderActiveFilters();
        },

        // The source chip — "Compatible only ×" / "Genuine only ×".
        //
        // Series-page source filter handoff (2026-10-08): ads land on
        // /shop?brand=…&code=…&source=compatible|genuine, and the shopper must
        // be able to SEE the page is narrowed and undo it. This method used to
        // write into #active-filters, a bar removed from shop.html in Mar 2026
        // (19580524), so it returned early on every call and a `?type=` filter
        // narrowed the grid with nothing on screen saying so. It now owns one
        // element in the header row (#source-filter-chip), next to the
        // breadcrumb, so it adds no row to the first screen (ERR-301). Its
        // callers (init, popstate, pageshow, removeFilter, Filter & Sort Apply)
        // are every place `state.type` can change.
        //
        // The label names the product type ONLY — no price wording anywhere on
        // this page (backend invariant 13).
        renderActiveFilters() {
            const chip = document.getElementById('source-filter-chip');
            if (!chip) return;
            const label = this.state.type === 'genuine' ? 'Genuine only'
                : this.state.type === 'compatible' ? 'Compatible only'
                : null;
            if (!label) {
                chip.hidden = true;
                chip.textContent = '';
                chip.onclick = null;
                return;
            }
            chip.innerHTML = `<span>${label}</span><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>`;
            chip.setAttribute('aria-label', `Remove filter: ${label}`);
            chip.onclick = () => this.removeFilter('type');
            chip.hidden = false;
        },

        /**
         * `trust_signals.compatibility_promise.label` ("Not sure it fits? 30-day
         * returns on unopened items"), read from the API, never typed here
         * (handoff 2 Nov, item 46.4, ERR-377). Sources, first non-empty wins:
         *   1. /api/site/trust (TrustStats): not sent today, asked in the outbox;
         *   2. the cart envelope (GET /api/cart) when this page read one;
         *   3. the first listed product's own payload (GET /api/products/:sku,
         *      edge-cached): a first-time visitor never reads /api/cart.
         * Memoised once found; '' when no source carries it.
         */
        async _compatPromiseLabel(sku) {
            if (this._promiseLabel) return this._promiseLabel;
            const pick = (ts) => {
                const l = ts && ts.compatibility_promise && ts.compatibility_promise.label;
                return typeof l === 'string' ? l.trim() : '';
            };
            let label = '';
            try { label = pick(typeof TrustStats !== 'undefined' ? await TrustStats.raw() : null); } catch { label = ''; }
            if (!label && typeof Cart !== 'undefined' && Cart.serverCartMeta) label = pick(Cart.serverCartMeta.trust_signals);
            if (!label && sku && typeof API !== 'undefined') {
                try {
                    const r = await API.getProduct(sku);
                    label = pick(r && r.ok && r.data && r.data.trust_signals);
                } catch { label = ''; }
            }
            if (label) this._promiseLabel = label;
            return label;
        },

        /**
         * ONE writer for the promise line under each Add on a printer page
         * (item 46.4). Fills every `[data-promise]` slot under `root` as text;
         * `data-promise` records ok | absent so a missing label is visible in
         * the DOM, and the slot stays hidden rather than showing typed copy.
         */
        async renderPromiseLines(root) {
            const slots = root ? Array.from(root.querySelectorAll('[data-promise]')) : [];
            if (!slots.length) return 'none';
            const card = slots[0].closest('[data-sku]');
            const label = await this._compatPromiseLabel(card && card.getAttribute('data-sku'));
            for (const el of slots) {
                el.textContent = label;
                el.hidden = !label;
                el.dataset.promise = label ? 'ok' : 'absent';
            }
            return label ? 'ok' : 'absent';
        },

        /**
         * Where an exact search match should go instead of the results list
         * (item 37), or null. PURE.
         *   {kind:'product', href:'/products/…'}  from `exact_product.url`
         *   {kind:'printer'}                      from `matched_printer.exact === true`
         * Page 1 only (a pager click is a shopper browsing results on purpose).
         * The product URL must be one of OUR product paths — a relative
         * `/products/…` or the same path on inkcartridges.co.nz — never an
         * arbitrary redirect target taken from a payload.
         */
        _exactSearchTarget(data, page) {
            if (!data || typeof data !== 'object' || (page && page !== 1)) return null;
            const ep = data.exact_product;
            if (ep && typeof ep.url === 'string') {
                let path = null;
                try {
                    const u = new URL(ep.url, 'https://www.inkcartridges.co.nz');
                    if (/(^|\.)inkcartridges\.co\.nz$/.test(u.hostname)) path = u.pathname;
                } catch (_) { path = null; }
                if (path && /^\/products\/[^/]+\/[^/]+\/?$/.test(path)) return { kind: 'product', href: path };
            }
            const mp = data.matched_printer;
            if (mp && mp.exact === true && typeof mp.slug === 'string' && mp.slug) return { kind: 'printer' };
            return null;
        },

        /**
         * first-paint.js (render-blocking) sets <html data-landing> / <html data-finder>
         * so the first paint already has the final h1 and the finder's space
         * (ERR-370). They describe the URL the page LOADED with; once this
         * controller has rendered (h1 text written, finder shown or hidden by
         * renderLandingPrinterSearch) they would only be stale, and a pushState
         * navigation away from a landing would keep their CSS. Dropped here.
         */
        /**
         * Write the brands-level h1 WITHOUT repainting it when the first paint
         * already shows that text (item 32 fix 2, backend reply 2026-10-25:
         * replacing a first-screen heading moves the LCP to the replacement).
         * shop.html ships the three texts as spans and <html data-landing>
         * picks one; when the shown span already says `text`, the hidden
         * siblings are removed and the kept span loses its landing class, so
         * dropping the hint later cannot hide it. Same text node, no new paint.
         */
        _writeTitle(text) {
            const el = this.elements.title;
            if (!el) return;
            if (el.textContent === text) return;
            const spans = el.querySelectorAll ? Array.from(el.querySelectorAll('.drilldown-title__default, .drilldown-title__landing')) : [];
            const shown = spans.find((sp) => sp.textContent === text
                && typeof getComputedStyle === 'function' && getComputedStyle(sp).display !== 'none');
            if (shown) {
                for (const sp of spans) if (sp !== shown) sp.remove();
                shown.className = '';
                return;
            }
            el.textContent = text;
        },

        /**
         * The how-to guides a printer or series page links back to (item 41,
         * backend reply 2026-10-25 Appendix A §6: "each of those printer pages
         * links back to the guide"). ONE rule, read from the rows the page
         * actually lists — brand + product_type + series_codes — so a page links
         * a guide only when it sells what the guide is about. PURE. At most two.
         */
        GUIDES: {
            toner: { href: '/guides/replace-brother-toner', label: 'How to replace the toner in a Brother printer' },
            drum: { href: '/guides/replace-brother-drum-unit', label: 'How to replace a Brother drum unit' },
            hpInk: { href: '/guides/change-hp-ink-cartridge', label: 'How to change an HP ink cartridge' },
            canonInk: { href: '/guides/change-canon-pixma-ink-cartridge', label: 'How to change Canon PIXMA PG-645 / CL-646 cartridges' },
            ecotank: { href: '/guides/refill-epson-ecotank', label: 'How to refill an Epson EcoTank (522 and 502 bottles)' },
            detect: { href: '/guides/brother-cannot-detect-ink', label: 'Brother printer says "Cannot Detect Ink"? What to check' },
        },
        _guideFor(brand, rows) {
            const b = String(brand || '').toLowerCase();
            const list = Array.isArray(rows) ? rows : [];
            const codes = new Set();
            const types = new Set();
            for (const p of list) {
                if (!p) continue;
                types.add(String(p.product_type || '').toLowerCase());
                for (const c of (Array.isArray(p.series_codes) ? p.series_codes : [])) codes.add(String(c || '').toUpperCase());
            }
            const has = (re) => [...codes].some((c) => re.test(c));
            const out = [];
            if (b === 'brother') {
                if (has(/^LC(431|3317|73)(XL)?$/)) out.push(this.GUIDES.detect);
                if (types.has('toner_cartridge')) out.push(this.GUIDES.toner);
                if (types.has('drum_unit')) out.push(this.GUIDES.drum);
            } else if (b === 'hp' && types.has('ink_cartridge')) {
                out.push(this.GUIDES.hpInk);
            } else if (b === 'canon' && has(/^(PG645|CL646)/)) {
                out.push(this.GUIDES.canonInk);
            } else if (b === 'epson' && has(/^T?(522|502)$/)) {
                out.push(this.GUIDES.ecotank);
            }
            return out.slice(0, 2);
        },

        /** ONE writer of #guide-link: the guides for what this page lists, or hidden. */
        _renderGuideLink(rows) {
            // Called from the listing loaders AFTER the cards render: a throw
            // here must never turn a loaded page into the error pane.
            try {
                const el = typeof document !== 'undefined' ? document.getElementById('guide-link') : null;
                if (!el) return;
                const guides = rows ? this._guideFor(this.state.brand || (rows[0] && rows[0].brand && rows[0].brand.slug), rows) : [];
                el.innerHTML = guides.map((g) => `<a href="${Security.escapeAttr(g.href)}">${Security.escapeHtml(g.label)} &rarr;</a>`).join(' ');
                el.hidden = guides.length === 0;
            } catch (e) {
                if (typeof DebugLog !== 'undefined') DebugLog.warn('[guides] guide link not rendered:', e);
            }
        },

        _dropFirstPaintHints() {
            const root = (typeof document !== 'undefined') ? document.documentElement : null;
            if (!root) return;
            root.removeAttribute('data-landing');
            root.removeAttribute('data-finder');
        },

        /** Longest a category picker waits for brand counts before showing tiles (ERR-370). */
        BRAND_COUNTS_WAIT_MS: 1200,

        /** True on /ink-cartridges and /toner-cartridges — the paid Search landings. */
        _isPaidLanding() {
            const p = (window.location.pathname || '').replace(/\/+$/, '');
            return p === '/ink-cartridges' || p === '/toner-cartridges';
        },

        /** Per-landing h1, or null for every other brands-level URL. */
        landingH1() {
            const p = (window.location.pathname || '').replace(/\/+$/, '');
            if (p === '/ink-cartridges') return 'Ink Cartridges NZ — Genuine & Compatible';
            if (p === '/toner-cartridges') return 'Toner Cartridges NZ — Genuine & Compatible';
            return null;
        },

        parseURLState() {
            const params = new URLSearchParams(window.location.search);
            this.state.brand = params.get('brand');
            // Category-landing routes: /ink-cartridges and /toner-cartridges
            // are mounted directly at this SPA (rewrite, not redirect) so the
            // page URL matches the backend's CollectionPage.url canonical
            // (brand-canonical audit, May 2026). An explicit ?category= query
            // param wins over the path so legacy /shop?category=ink URLs and
            // brand-narrowing drilldowns keep working.
            const pathCategory = (window.location.pathname === '/ink-cartridges' || window.location.pathname === '/ink-cartridges/')
                ? 'ink'
                : (window.location.pathname === '/toner-cartridges' || window.location.pathname === '/toner-cartridges/')
                    ? 'toner'
                    : (window.location.pathname === '/receipt-rolls' || window.location.pathname === '/receipt-rolls/')
                        ? 'receipt'   // ERR-368 — the receipt-roll landing route
                        : null;
            // Canonicalize the incoming slug (IA reorg Jul 2026): the address
            // bar speaks the backend's canonical slugs (drums/label/ribbon…)
            // while internal state keeps the historical tab ids
            // (consumable/label_tape/ribbons). Legacy params (consumable,
            // label_tape, drum) map to their canonical equivalents; params
            // with no canonical form (cartridge, junk) are dropped. The
            // `typeof` guard keeps vm-sandboxed tests (url-consolidation)
            // working without a canonicalizeCategory stub.
            const _rawCategory = params.get('category');
            const _canonCategory = _rawCategory
                ? ((typeof canonicalizeCategory === 'function') ? canonicalizeCategory(_rawCategory) : _rawCategory)
                : null;
            this.state.category = _canonCategory
                ? (this.CATEGORY_INTERNAL_BY_CANONICAL[_canonCategory] || _canonCategory)
                : pathCategory;
            // Fix a non-canonical param in the address bar without a reload
            // (replaceState fires no popstate, so this can't loop). The edge
            // middleware already 301s document loads; this covers SPA-internal
            // entries (pushState/popstate) and non-Vercel environments.
            if (_rawCategory && _canonCategory !== _rawCategory) {
                const _fixed = new URLSearchParams(window.location.search);
                if (_canonCategory) _fixed.set('category', _canonCategory);
                else _fixed.delete('category');
                const _qs = _fixed.toString();
                history.replaceState(history.state, '', window.location.pathname + (_qs ? `?${_qs}` : ''));
            }
            const _rawCode = params.get('code');
            this.state.code = (typeof window !== 'undefined' && window.SeriesCodes && _rawCode)
                ? window.SeriesCodes.collapseYieldSuffix(_rawCode)
                : _rawCode;
            // ERR-301 (ad-clicks-to-orders §5) — KEEP THE AD'S INTENT. The code
            // above collapses 288XL → 288 so the page shows the whole family
            // (chips, canonical, breadcrumb all key on it). What the visitor
            // actually searched — "epson 288xl" — used to be thrown away right
            // here, so the page led with standard 288. `intent` remembers it:
            // the requested code is SENT to /api/shop unchanged (alongside the
            // family code: 288XL alone returns only the 7 XL rows), its yield
            // tier sorts first, and `pack=value_pack` passes through. It is
            // stale — ignored — as soon as state.code moves to another family.
            this.state.intent = this._parseIntent(_rawCode, this.state.code, params.get('pack'));
            // Canonical printer query param is `printer_slug` per
            // docs: search-dropdown-routing.md (May 2026). The legacy
            // `printer` form is still accepted to keep bookmarks, cached
            // crawls, and the /printers/:slug → /shop?printer=:slug Vercel
            // redirect working. updateURL() and every new emission across
            // the storefront use the canonical name.
            this.state.printer = params.get('printer_slug') || params.get('printer');
            this.state.printerModel = params.get('printer_model');
            this.state.printerBrand = params.get('printer_brand'); // Brand of printer (for display, not filtering)
            // Support both 'search' and 'q'. Trimmed: a spaces-only query is NO
            // query — /shop?q=%20%20 showed a "Search:" crumb instead of the
            // browse page (patch 0012, ERR-408).
            this.state.search = (params.get('search') || params.get('q') || '').trim() || null;
            this.state.type = this._sourceFilterFrom(params);
            // Filter & Sort refinements (mobile-ux-audit-jul2026 §2b).
            const _rawSort = params.get('sort');
            this.state.sort = this.SORT_OPTIONS.includes(_rawSort) ? _rawSort : 'recommended';
            this.state.inStock = params.get('in_stock') === '1';
            // search-ux-frontend-jul2026 §2 — `exact=1` means "search literally
            // what I typed, don't let /smart auto-correct me." It's set by the
            // correction banner's "Search instead for X" link so re-running the
            // raw query shows the honest literal result set (or a real zero-state
            // + recovery rails), instead of /smart silently re-correcting the
            // query back and looping. Consumed in loadSearchResults.
            this.state.exact = params.get('exact') === '1';
            // Pagination — `page` only applies on the search-results level, but
            // we parse it unconditionally so popstate restores the right page.
            const rawPage = parseInt(params.get('page'), 10);
            this.state.page = (Number.isInteger(rawPage) && rawPage > 0) ? rawPage : 1;

            // Ribbons category → redirect to dedicated ribbons page
            if (this.state.category === 'ribbons' && this.state.brand) {
                window.location.replace(`/ribbons?printer_brand=${encodeURIComponent(this.state.brand)}`);
                return;
            }

            // Determine level from state - search takes priority when combined with filters
            if (this.state.search) {
                // Text search mode (may be combined with brand/type filters)
                this.state.level = 'search-results';
            } else if (this.state.printerModel) {
                // Filter products by printer model (from compatible_printers field)
                this.state.level = 'printer-model-products';
            } else if (this.state.printer) {
                // Special case: loading products for a specific printer
                this.state.level = 'printer-products';
            } else if (this.state.code) {
                this.state.level = 'products';
            } else if (this.state.category === 'receipt') {
                // ERR-368 — receipt rolls have one maker (Okin) and no series
                // codes, so neither the brand picker nor the chip grid has
                // anything to offer: one tile, then an empty chip row. The
                // listing IS the category, with or without ?brand=okin.
                this.state.level = 'products';
            } else if (this.state.category && this.state.brand) {
                this.state.level = 'codes';
            } else if (this.state.category) {
                // mobile-parity-may2026 S0.3 — category set but no brand. The
                // chip grid is meaningless without a brand (/api/products/series
                // 422s without one), which used to dump deep-linked users into
                // the "server may be warming up" error state forever. Show the
                // brand picker instead; picking a brand drills into the chips.
                this.state.level = 'brands';
            } else if (this.state.brand) {
                this.state.level = 'categories';
            } else {
                this.state.level = 'brands';
            }

        },

        /**
         * The genuine/compatible filter, from the URL. `source` is the name the
         * ads and /api/shop use (series-page source filter handoff, 2026-10-08);
         * `type` is the older name, still read so existing links keep working.
         * Only the two values the API accepts survive: anything else is IGNORED
         * (null), because /api/shop answers `source=<other>` with a 400
         * VALIDATION_FAILED — forwarding it would blank the page.
         */
        _sourceFilterFrom(params) {
            for (const key of ['source', 'type']) {
                const v = String(params.get(key) || '').trim().toLowerCase();
                if (v === 'genuine' || v === 'compatible') return v;
            }
            return null;
        },

        /**
         * ERR-301 — the ad's intent, from the raw URL. Returns null when the
         * URL asks for nothing beyond the family. Only `pack=value_pack` is
         * honoured: it is the one pack filter the API documents.
         */
        _parseIntent(rawCode, code, rawPack) {
            const raw = rawCode ? String(rawCode).trim().toUpperCase().replace(/[\s-]/g, '') : '';
            const suffix = (code && raw.startsWith(String(code).toUpperCase())) ? raw.slice(String(code).length) : '';
            const yieldPref = suffix === 'XL' ? 1 : (suffix === 'XXL' || suffix === 'XXXL') ? 2 : null;
            const pack = rawPack === 'value_pack' ? 'value_pack' : null;
            if (!code || (!yieldPref && !pack)) return null;
            return { code, requested: yieldPref ? raw : null, yieldPref, pack };
        },

        /** The intent, only while the page is still on the family it was for. */
        _freshIntent() {
            const i = this.state.intent;
            return i && this.state.code && i.code === this.state.code ? i : null;
        },

        updateURL({ replace = false } = {}) {
            // Category-landing path: /ink-cartridges and /toner-cartridges
            // are the canonical URLs for the category-only state (no brand /
            // code / search / printer filters). Any extra filter switches the
            // URL back to /shop?... so /ink-cartridges?brand=hp doesn't appear
            // (the brand drilldown shape has always been /shop?brand=...).
            const isCategoryOnly = !this.state.brand
                && !this.state.code
                && !this.state.search
                && !this.state.printer
                && !this.state.printerModel
                && !this.state.type
                && this.state.category;

            // /receipt-rolls joined the landings when the backend set the
            // taxonomy landingPath (reply 2026-10-25 §3; nav `landing: true`).
            const categoryLandings = { ink: '/ink-cartridges', toner: '/toner-cartridges', receipt: '/receipt-rolls' };
            const onReceiptLanding = window.location.pathname === '/receipt-rolls';
            const onCategoryLanding = window.location.pathname === '/ink-cartridges'
                || window.location.pathname === '/toner-cartridges'
                || onReceiptLanding;

            let pathname;
            if (isCategoryOnly && categoryLandings[this.state.category]) {
                pathname = categoryLandings[this.state.category];
            } else if (onCategoryLanding) {
                // Leaving the category-landing for a filtered state — switch
                // back to /shop so the URL shape matches the canonical
                // shop-filter route.
                pathname = '/shop';
            } else {
                pathname = window.location.pathname;
            }

            const params = new URLSearchParams();
            if (this.state.brand) params.set('brand', this.state.brand);
            // On a category-landing path the category is implied by pathname;
            // omitting the param keeps the URL canonical (no /ink-cartridges?category=ink).
            const categoryImpliedByPath = pathname === '/ink-cartridges' || pathname === '/toner-cartridges'
                || pathname === '/receipt-rolls';
            // Emit the backend's canonical slug, never the internal tab id
            // (consumable→drums etc. — IA reorg Jul 2026).
            if (this.state.category && !categoryImpliedByPath) params.set('category', this.CATEGORY_CANONICAL_BY_INTERNAL[this.state.category] || this.state.category);
            // ERR-301: while the visitor is on the family they came in on, the
            // address bar keeps what the ad asked for (288XL, pack=value_pack).
            const _intent = this._freshIntent();
            if (this.state.code) params.set('code', (_intent && _intent.requested) || this.state.code);
            if (_intent && _intent.pack) params.set('pack', _intent.pack);
            // `source`, not the legacy `type`: one name for the filter in the
            // address bar, the ads and the /api/shop request.
            if (this.state.type) params.set('source', this.state.type);
            // Filter & Sort refinements — omit the defaults to keep URLs clean.
            if (this.state.sort && this.state.sort !== 'recommended') params.set('sort', this.state.sort);
            if (this.state.inStock) params.set('in_stock', '1');
            if (this.state.search) params.set('q', this.state.search);
            // Preserve exact-search intent across in-app navigation (e.g.
            // paginating a "search instead" result set) — search-ux-frontend
            // -jul2026 §2. A fresh header search navigates without it, so it
            // naturally clears when the shopper searches something new.
            if (this.state.search && this.state.exact) params.set('exact', '1');
            // `page` is meaningful only on search-results and only beyond p1;
            // omitting it on p1 keeps the canonical URL clean and the browser
            // history short.
            if (this.state.search && this.state.level === 'search-results' && this.state.page > 1) {
                params.set('page', String(this.state.page));
            }

            const newURL = params.toString()
                ? `${pathname}?${params.toString()}`
                : pathname;

            if (replace) history.replaceState({ ...this.state }, '', newURL);
            else history.pushState({ ...this.state }, '', newURL);
        },

        // =========================================
        // MOBILE FILTER & SORT SHEET (mobile-ux-audit-jul2026 §2b/§8.2)
        // =========================================
        // The list levels get a bottom "Filter & Sort" action bar (thumb zone)
        // that opens a full-screen sheet. Sort is client-side over the loaded
        // rows; Source reuses `state.type` (URL `source=`); In-stock is a
        // client-side toggle. Facet counts are NOT available from the backend
        // (audit §7) so the bar shows an active-refinement count instead.
        FILTER_SORT_LEVELS: ['products', 'printer-products', 'printer-model-products', 'search-results'],

        // True when the current view is a product list with something rendered.
        _isProductListLevel() {
            return this.FILTER_SORT_LEVELS.includes(this.state.level)
                && this.elements.levelProducts
                && !this.elements.levelProducts.hidden;
        },

        // Number of non-default refinements currently applied (for the bar badge).
        _activeRefinementCount() {
            let n = 0;
            if (this.state.sort && this.state.sort !== 'recommended') n++;
            if (this.state.type) n++;
            if (this.state.inStock) n++;
            return n;
        },

        updateFilterSortBar() {
            const bar = document.getElementById('filter-sort-bar');
            if (!bar) return;
            const show = this._isProductListLevel();
            bar.hidden = !show;
            // Genuine / Compatible means nothing on a roll (ERR-368): "Genuine"
            // would empty the list. Sort and in-stock still apply.
            const sourceGroup = document.querySelector('#filter-sort-sheet input[name="fs-source"]')?.closest('fieldset');
            if (sourceGroup) sourceGroup.hidden = this._isReceiptListing();
            const countEl = document.getElementById('filter-sort-count');
            if (countEl) {
                const n = this._activeRefinementCount();
                countEl.textContent = n ? String(n) : '';
                countEl.hidden = n === 0;
            }
        },

        initFilterSort() {
            const bar = document.getElementById('filter-sort-bar');
            const sheet = document.getElementById('filter-sort-sheet');
            if (!bar || !sheet) return; // fail-soft when markup absent

            const openBtn = document.getElementById('filter-sort-open');
            const closeEls = sheet.querySelectorAll('[data-filter-sort-close]');
            const applyBtn = document.getElementById('filter-sort-apply');
            const clearBtn = document.getElementById('filter-sort-clear');
            let lastFocus = null;

            // Reflect current state into the sheet controls before opening.
            const syncControls = () => {
                const sortInput = sheet.querySelector(`input[name="fs-sort"][value="${this.state.sort || 'recommended'}"]`);
                if (sortInput) sortInput.checked = true;
                const srcInput = sheet.querySelector(`input[name="fs-source"][value="${this.state.type || ''}"]`);
                if (srcInput) srcInput.checked = true;
                const stock = document.getElementById('fs-instock');
                if (stock) stock.checked = !!this.state.inStock;
            };

            const openSheet = () => {
                syncControls();
                lastFocus = document.activeElement;
                sheet.hidden = false;
                document.body.classList.add('filter-sort-open');
                const first = sheet.querySelector('input, button');
                if (first) first.focus();
                document.addEventListener('keydown', onKeydown);
            };

            const closeSheet = () => {
                sheet.hidden = true;
                document.body.classList.remove('filter-sort-open');
                document.removeEventListener('keydown', onKeydown);
                if (lastFocus && typeof lastFocus.focus === 'function') lastFocus.focus();
            };

            const onKeydown = (e) => {
                if (e.key === 'Escape') { e.preventDefault(); closeSheet(); }
            };

            const applySheet = () => {
                const sortVal = (sheet.querySelector('input[name="fs-sort"]:checked') || {}).value || 'recommended';
                const srcVal = (sheet.querySelector('input[name="fs-source"]:checked') || {}).value || '';
                const stockEl = document.getElementById('fs-instock');
                this.state.sort = this.SORT_OPTIONS.includes(sortVal) ? sortVal : 'recommended';
                this.state.type = (srcVal === 'genuine' || srcVal === 'compatible') ? srcVal : null;
                this.state.inStock = !!(stockEl && stockEl.checked);
                this.updateURL();
                closeSheet();
                // Re-run the current level so the type filter re-splits sections
                // and the client-side sort/in-stock refinements re-render.
                this.navigationVersion++;
                this.loadCurrentLevel(this.navigationVersion);
                this.renderActiveFilters();
            };

            const clearSheet = () => {
                const rec = sheet.querySelector('input[name="fs-sort"][value="recommended"]');
                if (rec) rec.checked = true;
                const allSrc = sheet.querySelector('input[name="fs-source"][value=""]');
                if (allSrc) allSrc.checked = true;
                const stock = document.getElementById('fs-instock');
                if (stock) stock.checked = false;
            };

            if (openBtn) openBtn.addEventListener('click', openSheet);
            closeEls.forEach((el) => el.addEventListener('click', closeSheet));
            if (applyBtn) applyBtn.addEventListener('click', applySheet);
            if (clearBtn) clearBtn.addEventListener('click', clearSheet);
        },

        // =========================================
        // NAVIGATION METHODS
        // =========================================
        async navigateTo(level, data = {}) {
            // Increment navigation version to cancel any pending renders
            this.navigationVersion++;
            const thisNavVersion = this.navigationVersion;

            // Preserve type filter + Filter & Sort refinements across navigation
            const currentType = this.state.type;
            const currentSort = this.state.sort || 'recommended';
            const currentInStock = !!this.state.inStock;

            // Update state
            switch (level) {
                case 'brands':
                    this.state = { level: 'brands', brand: null, category: null, code: null, type: currentType, sort: currentSort, inStock: currentInStock };
                    break;
                case 'categories':
                    this.state = { level: 'categories', brand: data.brand, category: null, code: null, type: currentType, sort: currentSort, inStock: currentInStock };
                    break;
                case 'codes':
                    // data.brand is supplied by the S0.3 category-picker path
                    // (brand was null until the user picked one); the normal
                    // categories→codes drilldown omits it and keeps the
                    // already-selected brand.
                    this.state = { level: 'codes', brand: data.brand || this.state.brand, category: data.category, code: null, type: currentType, sort: currentSort, inStock: currentInStock };
                    break;
                case 'products':
                    this.state = { level: 'products', brand: this.state.brand, category: this.state.category, code: data.code, type: currentType, sort: currentSort, inStock: currentInStock };
                    break;
            }

            this.updateURL();
            window.scrollTo(0, 0);
            await this.loadCurrentLevel(thisNavVersion);
        },

        async loadCurrentLevel(navVersion) {
            this._renderGuideLink(null); // item 41: a level that lists nothing links no guide
            // Use current version if not provided (for direct calls)
            const expectedVersion = navVersion ?? this.navigationVersion;

            // Hide all levels first
            this.hideAllLevels();
            // CSS hook: the short-laptop compact card skips search results (ERR-326).
            document.querySelector('.shop-page')?.setAttribute('data-level', this.state.level);
            // Before the level's own await: the finder's visibility is a fact of
            // the URL, so it paints with the skeleton instead of shifting the grid.
            this.renderLandingPrinterSearch(this._printerFinderBrand());

            // search-click-tracking-aug2026 — the click beacon is armed-OFF by
            // default. /search is a Vercel rewrite to this same shop HTML, so
            // ONE controller serves both search results and /shop browsing;
            // disarming here means only loadSearchResults can re-arm it, and no
            // other drilldown level can ever log a click as a search click.
            const clickBeacon = (typeof window !== 'undefined' && window.SearchClickBeacon) || null;
            if (clickBeacon) clickBeacon.disarm();

            switch (this.state.level) {
                case 'brands':
                    await this.loadBrands(expectedVersion);
                    break;
                case 'categories':
                    await this.loadCategories(expectedVersion);
                    break;
                case 'codes':
                    await this.loadProductCodes(expectedVersion);
                    break;
                case 'products':
                    await this.loadProducts(expectedVersion);
                    break;
                case 'printer-products':
                    await this.loadPrinterProducts(expectedVersion);
                    break;
                case 'printer-model-products':
                    await this.loadPrinterModelProducts(expectedVersion);
                    break;
                case 'search-results':
                    await this.loadSearchResults(expectedVersion);
                    break;
            }

            // Only update UI if this is still the current navigation
            if (this.navigationVersion === expectedVersion) {
                // Again, now that brand rows are loaded: the label names the brand
                // properly ("HP", not a slug-cased fallback).
                this.renderLandingPrinterSearch(this._printerFinderBrand());
                this.updateBreadcrumb();
                this.updateTitle();
                this._dropFirstPaintHints();
                this.updateSEO();
                this.updateFilterSortBar();
            }
        },

        hideAllLevels() {
            this.elements.levelBrands.hidden = true;
            this.elements.levelCategories.hidden = true;
            this.elements.levelCodes.hidden = true;
            this.elements.levelProducts.hidden = true;
            this.elements.empty.hidden = true;
            if (this.elements.error) this.elements.error.hidden = true;
        },

        showLoading(show, level = null) {
            this.elements.loading.hidden = !show;

            // Hide all skeletons first
            if (this.elements.skeletonBrands) this.elements.skeletonBrands.hidden = true;
            if (this.elements.skeletonCategories) this.elements.skeletonCategories.hidden = true;
            if (this.elements.skeletonCodes) this.elements.skeletonCodes.hidden = true;
            if (this.elements.skeletonProducts) this.elements.skeletonProducts.hidden = true;

            // Show appropriate skeleton based on level
            if (show) {
                const currentLevel = level || this.state.level;
                switch (currentLevel) {
                    case 'brands':
                        if (this.elements.skeletonBrands) this.elements.skeletonBrands.hidden = false;
                        break;
                    case 'categories':
                        if (this.elements.skeletonCategories) this.elements.skeletonCategories.hidden = false;
                        break;
                    case 'codes':
                        if (this.elements.skeletonCodes) this.elements.skeletonCodes.hidden = false;
                        break;
                    case 'products':
                    case 'printer-products':
                    case 'printer-model-products':
                    case 'search-results':
                        if (this.elements.skeletonProducts) this.elements.skeletonProducts.hidden = false;
                        break;
                }
            }
        },

        showEmpty(message) {
            // bfcache-restore-may2026.md: when the page is unloading
            // (the browser is about to snapshot it into bfcache), do not
            // mutate the DOM. Otherwise an in-flight fetch that rejects
            // mid-navigation would write a sticky "Failed to load…" state
            // that gets snapshotted and then shown when the user presses
            // Back. The pageshow/persisted handler in init() will refetch.
            if (this._unloading) return;
            this.elements.emptyMessage.textContent = message;
            this.elements.empty.hidden = false;
            if (this.elements.error) this.elements.error.hidden = true;
        },

        // shop-transient-failure-recovery-may2026.md
        // Distinct-from-empty pane. Use this on a real fetch failure (api.js
        // exhausted its transient retries, or a non-5xx error like a 502 that
        // doesn't fit the retry classifier) instead of dumping the user into
        // .drilldown-empty with "Failed to load products…" text — which looks
        // like a permanent "no products" state and offers no recovery path.
        //
        // The Retry button re-runs the supplied loader against the current
        // navigationVersion, keeping the skeleton visible during the retry
        // (so the user gets immediate visual feedback, not a flash to empty
        // and back). bfcache guard: same `_unloading` check as showEmpty so a
        // mid-unload reject can't poison the snapshot.
        /**
         * Is there already a rendered grid or chip wall on screen? (ERR-264)
         *
         * Asks the DOM, not a flag: the flag would have to be cleared on every
         * path that empties these containers, and a stale "yes" would suppress a
         * legitimate error pane. `hidden` plus real children is the same test the
         * shopper's eye makes.
         */
        _hasRenderedCatalogue() {
            const populated = (el) => !!(el && !el.hidden && el.children && el.children.length > 0);
            return populated(this.elements.genuineProducts)
                || populated(this.elements.compatibleProducts)
                || populated(this.elements.levelCodes);
        },

        /**
         * Is the retryable error pane currently on screen? (ERR-266)
         *
         * Asked of the DOM for the same reason as _hasRenderedCatalogue above: the
         * only instance flag that tracks a degraded load, `_chipsDegraded`, is set
         * in two places and cleared in none, so a stale "yes" would suppress a
         * legitimate empty pane on the next navigation.
         *
         * What makes the DOM read trustworthy is loadCurrentLevel's own invariant:
         * hideAllLevels() runs before EVERY level loader (:1152) and hides this pane
         * (:1201), and showError's Try again hides it again before re-running the
         * loader. So a pane that is visible when we look belongs to the navigation
         * currently in flight — never to the previous one.
         */
        _errorPaneShowing() {
            const el = this.elements.error;
            return !!(el && el.hidden === false);
        },

        /**
         * Did this catalogue read FAIL, as opposed to honestly returning nothing?
         * (ERR-266)
         *
         * KEYED ON THE CODE, NEVER ON THE STATUS — the same trap api.js:953-959
         * documents. `request()` stamps `status` on the 5xx envelope ALONE
         * (api.js:471-478), so a `status >= 500` test would exclude 401/403/404 and
         * every thrown RATE_LIMITED by a field that merely happens to be absent,
         * and would silently interpret them as "no products". A guard that can only
         * be right by accident is the defect, not the fix.
         *
         * NOT_FOUND is excluded deliberately: an absent route or an unknown code is
         * a real answer meaning "we have none of that", and dressing it up as an
         * outage would hide it behind a Try again button that can never succeed.
         * Same boundary as _catalogReadWithPublicFallback (api.js:975-979).
         */
        _isCatalogueFailure(resp) {
            if (!resp) return true;             // nothing came back at all
            if (resp.ok === true) return false; // an answer, even an empty one
            return resp.code !== 'NOT_FOUND';
        },

        showError(message, onRetry) {
            if (this._unloading) return;
            // ERR-264 — an admin-preview repaint that failed keeps the page it was
            // given. See the listener in init() for why. Deliberately NOT silent:
            // an admin whose mirror is down is looking at the shopper's catalogue,
            // which is a real (if benign) degradation and belongs in the console.
            if (this._adminRepaint && this._hasRenderedCatalogue()) {
                DebugLog.warn(
                    '[Shop.showError] suppressed during an admin-preview repaint — a grid is ' +
                    `already rendered, so the admin keeps the shopper's view. Message was: ${message}`);
                return;
            }
            if (!this.elements.error) {
                // Defensive fallback for legacy DOMs that haven't picked up
                // the new pane yet — degrade to the empty state rather than
                // showing nothing.
                this.showEmpty(message || 'Failed to load products. Please try again.');
                return;
            }
            if (this.elements.errorMessage && message) {
                this.elements.errorMessage.textContent = message;
            }
            this.elements.empty.hidden = true;
            this.elements.error.hidden = false;
            // Item 33 (ERR-369): the Retry state names its failing request in
            // traffic_events — `client_error` "shop-drilldown GET /api/shop?… 429".
            if (typeof ClientBeacon !== 'undefined') ClientBeacon.error('shop-drilldown');

            const btn = this.elements.errorRetryBtn;
            if (btn && typeof onRetry === 'function') {
                // Replace the click handler each time so successive showError
                // calls don't stack listeners. Cloning is cheaper than tracking
                // listener identity by hand.
                const fresh = btn.cloneNode(true);
                btn.parentNode.replaceChild(fresh, btn);
                this.elements.errorRetryBtn = fresh;
                fresh.addEventListener('click', async () => {
                    if (this._unloading) return;
                    fresh.disabled = true;
                    try {
                        if (this.elements.error) this.elements.error.hidden = true;
                        this.showLoading(true);
                        // Bump nav version so any zombie in-flight fetch from the
                        // first attempt can't paint over the retry's result.
                        this.navigationVersion++;
                        await onRetry(this.navigationVersion);
                    } finally {
                        fresh.disabled = false;
                    }
                });
            }
        },

        // =========================================
        // LEVEL LOADERS
        // =========================================
        /**
         * Fill `this.cache.brands` — and NOTHING else.
         *
         * Lifted out of loadBrands() in Sep 2026 so the zero-results recovery rail
         * can read the same rows the /shop grid reads. loadBrands() also drives the
         * loading skeleton, `levelBrands.hidden` and the ribbon grid, none of which
         * exist on a search-results view; sharing the whole method would have meant
         * either a second fetch or a second copy of the fallback rules — and a second
         * copy of a membership rule is exactly what ERR-192 deleted.
         *
         * NEVER THROWS. Resolves to the rows, or to null when the navigation moved
         * under us — in which case the caller must render nothing at all.
         */
        async _ensureBrandsLoaded(navVersion) {
            const stale = () => navVersion !== undefined && this.navigationVersion !== navVersion;
            if (this.cache.brands) return stale() ? null : this.cache.brands;

            try {
                const response = await API.getBrands();
                if (stale()) return null;
                if (response.ok && Array.isArray(response.data)) {
                    this.cache.brands = response.data;
                    this._brandsAreOffline = false;
                    return this.cache.brands;
                }
            } catch (error) {
                DebugLog.error('Failed to load brands:', error);
                if (stale()) return null;
            }

            // BOTH failure shapes land here — a thrown request and an `ok:false`
            // envelope. They used to be two separate copies of these three lines,
            // one in the `if` and one in loadBrands()'s catch.
            this.cache.brands = this._staticBrandFallback();
            this._brandsAreOffline = true;
            return this.cache.brands;
        },

        async loadBrands(navVersion) {
            this.showLoading(true);

            try {
                const brands = await this._ensureBrandsLoaded(navVersion);
                if (!brands) return;   // navigation moved during the fetch

                this.renderBrands(brands);
                await this.renderRibbonBrands();
                // ERR-370: on a category picker (/ink-cartridges, /toner-cartridges)
                // a brand with 0 products in that category is HIDDEN when counts
                // land — and every tile after it jumped a slot (0.044 CLS on
                // /toner-cartridges once the entrance fade stopped masking it).
                // Show the grid once, after counts: the skeleton holds the space
                // meanwhile, and a slow or failed count read never holds it
                // longer than BRAND_COUNTS_WAIT_MS (tiles then stay, unmeasured).
                if (this.state.category && !this.state.brand && this._brandCountsReady) {
                    await Promise.race([
                        this._brandCountsReady.catch(() => {}),
                        new Promise((r) => setTimeout(r, this.BRAND_COUNTS_WAIT_MS)),
                    ]);
                    if (navVersion !== undefined && this.navigationVersion !== navVersion) return;
                }
                this.elements.levelBrands.hidden = false;
            } catch (error) {
                DebugLog.error('Failed to load brands:', error);
                // Check if navigation changed
                if (navVersion !== undefined && this.navigationVersion !== navVersion) return;

                this.cache.brands = this._staticBrandFallback();
                this._brandsAreOffline = true;
                this.renderBrands(this.cache.brands);
                await this.renderRibbonBrands();
                this.elements.levelBrands.hidden = false;
            }

            this.showLoading(false);
        },

        /**
         * The offline brand list, built from the local `brandInfo` map.
         *
         * This fallback is KEPT deliberately. `/api/brands` being unreadable used to
         * mean an empty shop landing page, and removing a fallback is a behaviour
         * change rather than cleanup (ERR-158). But it is now marked: `_brandsAreOffline`
         * makes the degraded state legible to renderBrands instead of letting a
         * frozen ten-brand list pass for the live grid.
         *
         * Note these rows deliberately carry NO `show_on_shop`. They are not a
         * membership answer — they are the ten brands we happen to ship logos for.
         */
        _staticBrandFallback() {
            return Object.keys(this.brandInfo).map(id => ({
                id,
                name: this.brandInfo[id].name,
                slug: id,
            }));
        },

        /**
         * Display name for a brand slug.
         *
         * Resolution order: the API row, then the local map, then a titleised slug.
         * NEVER the bare slug — eleven call sites used to read
         * `this.brandInfo[slug]?.name || slug`, so the moment a brand existed that
         * the hardcoded map had never heard of, the tile said "Ricoh" while the
         * category heading, the breadcrumb and the SEO title all said "ricoh".
         * Half the page knowing the name and half not is the failure this replaces.
         */
        brandName(slug) {
            const key = String(slug || '');
            if (!key) return '';
            const row = this._brandRow(key);
            if (row && row.name) return row.name;
            const info = this.brandInfo[key];
            if (info && info.name) {
                // The API answered, and it did not know this brand while our
                // hardcoded map did. That is drift, and it is the exact way
                // `brandInfo` would quietly become the source of truth again
                // (ERR-167: if the fallback is the only branch that ever runs,
                // the guard IS the bug). Say so once per page load.
                if (!this._brandsAreOffline && !this._warnedBrandNameDrift) {
                    this._warnedBrandNameDrift = true;
                    DebugLog.warn(`[brands] "${key}" resolved from the local brandInfo map, not `
                        + 'from /api/brands. The hardcoded map and the database disagree.');
                }
                return info.name;
            }
            return key.split('-').map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
        },

        /**
         * Do we recognise this brand slug at all?
         *
         * Consults the LIVE list first and the local map second, for the same
         * reason brandName() does: `this.brandInfo[slug]` as a membership test
         * answers "no" for every brand added after this file was last deployed,
         * which silently disables whatever it gates.
         */
        _knowsBrand(slug) {
            const key = String(slug || '');
            if (!key) return false;
            return !!this._brandRow(key) || !!this.brandInfo[key];
        },

        /** The `/api/brands` row for a slug, or null. */
        _brandRow(slug) {
            const list = this.cache.brands;
            if (!Array.isArray(list)) return null;
            const key = String(slug || '');
            return list.find(b => (b.slug || b.id || '') === key) || null;
        },

        /**
         * ERR-403 — does `/shop?brand=<slug>` exist as a page? 'yes' | 'no' | 'unknown'.
         *
         * 26 printers of 7 brands (silver-reed, verifone, …) have a printer page but
         * no brand page (backend update 2026-11-27). Their brand crumb led to an empty
         * listing, and FE-2b turns that URL into a 404. Only /api/schema/collection
         * can tell (404 = no page): /api/shop answers 200 for those brands, and
         * /api/brands lists neither them nor Okin, which DOES have a page.
         *
         * A brand we know (an /api/brands row, or the local brandInfo map — printer
         * pages never load /api/brands) has a page; probe:brandless-printers §2
         * pins both lists, so the common case costs no request. Otherwise the first call
         * starts the check and answers 'unknown'; a 'no' re-renders the crumb and
         * #shop-schema. A failed check is 'unknown' (crumb kept, as before), is
         * never memoised (ERR-264), and says so once.
         */
        _brandPage(slug) {
            const key = String(slug || '').toLowerCase();
            if (!key) return 'unknown';
            if (this._knowsBrand(key)) return 'yes';
            const memo = this._brandPageMemo || (this._brandPageMemo = {});
            if (memo[key]) return memo[key] === 'pending' ? 'unknown' : memo[key];
            if (typeof API === 'undefined' || !API.getCollectionSchema) return 'unknown';
            memo[key] = 'pending';
            Promise.resolve(API.getCollectionSchema({ brand: key })).catch(() => null).then((res) => {
                const answer = res && res.collectionPage ? 'yes'
                    : (res && res.code === 'NOT_FOUND') ? 'no' : 'unknown';
                if (answer === 'unknown') {
                    delete memo[key];
                    if (!this._warnedBrandPage) {
                        this._warnedBrandPage = true;
                        DebugLog.warn(`[brands] could not tell whether "${key}" has a brand page; its crumb stays.`);
                    }
                    return;
                }
                memo[key] = answer;
                // Same brand still on screen (any later level load reads the memo itself).
                if (answer === 'no' && String((this.state && this.state.brand) || '').toLowerCase() === key) {
                    this.updateBreadcrumb();
                    this.updateSEO();
                }
            });
            return 'unknown';
        },

        /**
         * Logo URL for a brand, or '' when it has none.
         *
         * `logo_url` first: it is the field named as a URL, and measured 2026-08-31
         * it is byte-identical to `logo_path` on every row that has either. The
         * local asset is the last resort so a brand added in the admin renders
         * immediately, and a brand with no logo at all falls through to '' — which
         * is what puts it on the text branch rather than rendering a broken image.
         * Twelve of the twenty-seven live brands have no logo, so that path is
         * load-bearing, not theoretical.
         */
        brandLogo(slug) {
            const row = this._brandRow(slug);
            const info = this.brandInfo[String(slug || '')];
            return (row && (row.logo_url || row.logo_path)) || (info && info.logo) || '';
        },

        /**
         * Intrinsic size of each shipped brand logo AS SERVED below (raster
         * logos through /api/images/optimize at w=LOGO_W; SVGs scaled to the
         * same width), measured 2026-10-26. It feeds the <img> width/height so
         * the tile reserves the logo's shape before it loads (mobile-speed
         * spec fix 5/6). A brand the owner adds later has no entry and simply
         * renders without the attributes — the CSS max-height cap still holds.
         */
        LOGO_W: 280,
        LOGO_DIMS: {
            brother: [280, 65], canon: [280, 61], epson: [280, 69], hp: [280, 280],
            lexmark: [280, 55], 'fuji-xerox': [280, 56], dymo: [280, 187],
            samsung: [280, 43], oki: [280, 140], kyocera: [280, 62],
        },

        /**
         * The brand tile's <img> (or '' when no safe logo URL). Raster logos
         * come through the image optimiser as WebP at LOGO_W — 2x the widest
         * tile — instead of the full-size PNG (HP's is 66 KB; 6 KB served).
         * `lazy` for tiles below the first screen.
         */
        brandLogoImg(slug, displayName, { lazy = false } = {}) {
            const raw = Security.sanitizeUrl(this.brandLogo(slug), '');
            if (!raw) return '';
            const isRemoteRaster = /^https?:\/\//i.test(raw) && !/\.svg(\?|$)/i.test(raw);
            const src = isRemoteRaster && typeof optimizedImageUrl === 'function'
                ? optimizedImageUrl(raw, this.LOGO_W, 'webp') : raw;
            const dims = this.LOGO_DIMS[String(slug || '')];
            const size = dims ? ` width="${dims[0]}" height="${dims[1]}"` : '';
            return `<img src="${Security.escapeAttr(src)}" alt="${Security.escapeAttr(displayName)}"${size}${lazy ? ' loading="lazy"' : ''} decoding="async" class="drilldown-box__logo drilldown-box__logo--${Security.escapeAttr(slug)}">`;
        },

        /**
         * The brand rows /shop puts on its grid: `show_on_shop === true`, ordered by
         * `sort_order` then name. The single answer to "which brands do we show?".
         *
         * Until Aug 2026 this was a hardcoded `preferredOrder` array of ten slugs used
         * as a FILTER, so a brand present in the database but absent from the array
         * appeared in search, in the admin and on its own product pages and rendered
         * NO TILE on /shop, with no error anywhere. Seventeen live brands were in that
         * state and nothing in the system could say so. The backend owns it now:
         *
         *   show_on_shop  bool  render a tile
         *   sort_order    int   the order to render them in
         *
         * `=== true` on purpose: an ABSENT field must not read as visible.
         *
         * TRI-STATE, like `brandShopVisibility()` in the admin: **null** means the
         * list we hold is the offline fallback, whose rows carry no `show_on_shop` at
         * all. Null is "unmeasured", never "none" — a caller that filters rows lacking
         * the field renders an empty grid, which is the worst available failure for a
         * shop landing page. Each caller decides what unmeasured means for its surface.
         */
        _shopBrandTiles(rows = this.cache.brands) {
            if (this._brandsAreOffline) return null;
            if (!Array.isArray(rows)) return null;
            return rows
                .filter(b => b.show_on_shop === true)
                .sort((a, b) => {
                    const ao = Number.isFinite(a.sort_order) ? a.sort_order : Number.MAX_SAFE_INTEGER;
                    const bo = Number.isFinite(b.sort_order) ? b.sort_order : Number.MAX_SAFE_INTEGER;
                    if (ao !== bo) return ao - bo;
                    return (a.name || '').localeCompare(b.name || '');
                });
        },

        /**
         * Example printer per brand for the finder placeholder (item 37). Real,
         * current models; a brand not listed gets the generic wording.
         */
        PRINTER_FINDER_EXAMPLES: {
            brother: 'Brother MFC-J4340DW',
            canon: 'Canon PIXMA TS5360',
            hp: 'HP OfficeJet Pro 9010',
            epson: 'Epson WorkForce WF-2850',
            samsung: 'Samsung Xpress M2020W',
            kyocera: 'Kyocera ECOSYS M2540dn',
            lexmark: 'Lexmark MS312dn',
            oki: 'OKI C332dn',
            'fuji-xerox': 'Fuji Xerox DocuPrint CP225w',
            fujifilm: 'Fujifilm ApeosPort C2410SD',
        },

        /** Categories whose buyers know a PRINTER model (not ribbons, labels, rolls). */
        PRINTER_FINDER_CATEGORIES: ['ink', 'toner', 'consumable'],

        /**
         * Where the printer finder shows, and for which brand (checklist item 37,
         * owner 2026-10-13, P0). Returns:
         *   ''      the paid landings /ink-cartridges, /toner-cartridges (all brands)
         *   '<slug>' a brand page (/shop?brand=X) or a brand + printer-category
         *           code grid (/shop?brand=X&category=ink|toner|drums)
         *   null    everywhere else (hidden)
         * Measured 2–16 Oct: paid visitors who TYPED their printer placed 8 orders
         * from 108 sessions; those who only browsed the code grid placed 0 from
         * 114. 65 of 137 first clicks on the landings were a brand tile, which
         * opens the code grid — so the finder now leads that page too.
         */
        _printerFinderBrand() {
            const level = this.state.level;
            if (level === 'brands') return this._isPaidLanding() ? '' : null;
            const brand = this.state.brand;
            if (!brand) return null;
            if (level === 'categories') return brand;
            if (level === 'codes' && this.PRINTER_FINDER_CATEGORIES.includes(this.state.category)) return brand;
            return null;
        },

        /**
         * "Find your printer" (conversion handoff 2026-09-27 §8.1; item 37).
         * Typeahead over GET /api/printers/search?q=&brand= (NOT /api/search/* —
         * no search_analytics row is written, ERR-254); each suggestion links to
         * that printer's page. Enter / Find submits the native form to /shop?q=…,
         * the site's smart search.
         *
         * ONE section, ONE writer: it sits under the h1, outside every level, and
         * this method is the only thing that shows, hides or relabels it.
         * @param {string|null} brand  '' = all brands, slug = that brand, null = hide
         */
        renderLandingPrinterSearch(brand) {
            const section = document.getElementById('landing-printer-search');
            if (!section) return;
            const show = brand !== null && brand !== undefined && brand !== false;
            section.hidden = !show;
            if (!show) return;
            const label = document.getElementById('landing-printer-search-label');
            const input = document.getElementById('landing-printer-search-input');
            const list = document.getElementById('landing-printer-search-results');
            const name = brand ? this.brandName(brand) : '';
            if (label) label.textContent = brand ? `Find your ${name} printer` : 'Enter your printer model';
            if (input) {
                input.placeholder = 'e.g. ' + (brand
                    ? (this.PRINTER_FINDER_EXAMPLES[brand] || `${name} model number`)
                    : 'Brother MFC-J5930DW');
            }
            if (section.dataset.brand !== String(brand) && list) { list.hidden = true; list.innerHTML = ''; }
            section.dataset.brand = String(brand);
            if (section.dataset.bound === '1') return;
            section.dataset.bound = '1';
            if (!input || !list || typeof API === 'undefined') return;
            let seq = 0;
            const clear = () => { list.hidden = true; list.innerHTML = ''; };
            const run = async () => {
                const q = input.value.trim();
                const mine = ++seq;
                if (q.length < 2) { clear(); return; }
                // ONE request: `/api/printers/search` matches on a separator-free
                // key since BF-096 (backend 2026-10-06; measured "Brother
                // MFC-J5930DW", "MFC J5930DW" and "MFCJ5930DW" → the same one
                // printer), so the two-spelling fan-out is gone.
                // Brand pages filter by the brand slug (live backend filter).
                const finderBrand = section.dataset.brand || null;
                const resp = await API.searchPrinters(q, finderBrand).catch(() => null);
                const answered = !!(resp && resp.ok && Array.isArray(resp.data));
                const printers = answered ? resp.data : [];
                if (mine !== seq) return;
                const items = printers.slice(0, 6).map(p => {
                    const href = (typeof buildPrinterUrl === 'function' && buildPrinterUrl(p)) || `/shop?q=${encodeURIComponent(p.full_name || q)}`;
                    const name = (typeof PrinterName !== 'undefined') ? PrinterName.of(p) : (p.full_name || '');
                    return `<li><a class="landing-printer-search__hit" href="${Security.escapeAttr(href)}">${Security.escapeHtml(name)}</a></li>`;
                });
                if (!answered) {
                    // A failed lookup is NOT "no such printer": say so, never
                    // the no-match copy (fail-soft must be loud).
                    list.innerHTML = `<li class="landing-printer-search__none" data-finder-state="unavailable"><strong>Printer lookup isn't answering right now.</strong> Please try again in a moment, or search for the code printed on your old cartridge.${finderHelpHtml()}</li>`;
                } else if (!items.length) {
                    // ERR-296 (turnaround doc #7): never imply a text search will
                    // find cartridges that FIT an unmatched printer.
                    list.innerHTML = `<li class="landing-printer-search__none"><strong>We couldn't match that printer.</strong> Check the code printed on your old cartridge and search for that instead, or send us a photo.${finderHelpHtml()}</li>`;
                } else {
                    list.innerHTML = items.join('');
                }
                list.hidden = false;
            };
            const debounced = (typeof debounce === 'function') ? debounce(run, 250) : run;
            input.addEventListener('input', debounced);
            input.addEventListener('keydown', (e) => { if (e.key === 'Escape') clear(); });
        },

        renderBrands(brands) {
            const grid = this.elements.brandsGrid;
            grid.innerHTML = '';

            // mobile-parity-may2026 S0.3 — when we arrived here via a
            // category-only URL (/shop?category=ink, /ink-cartridges) the brand
            // picker is a "choose a brand to see <category>" step. Re-label the
            // section, hide the unrelated typewriter-ribbon picker, and route
            // tile clicks straight to the chip grid for brand + category.
            const categoryPicker = !this.state.brand && !!this.state.category;
            const ribbonsSection = document.getElementById('ribbons-section');
            const receiptSection = document.getElementById('receipt-rolls-section');
            // Scoped to the card that HOLDS THE BRAND GRID, not to "the first
            // .shop-section-card__title inside #level-brands". From ERR-236 until
            // ERR-290 a popular-products shelf sat above it and the unscoped query
            // would have relabelled the shelf; the shelf is gone, but a positional
            // selector still means something else the moment anything moves.
            const sectionTitle = grid.closest('.shop-section-card')?.querySelector('.shop-section-card__title');
            if (categoryPicker) {
                // Keys are the INTERNAL tab ids (see this.categories).
                const labels = { ink: 'ink cartridges', toner: 'toner', consumable: 'drums & supplies', label_tape: 'label tape', paper: 'photo paper' };
                const label = labels[this.state.category] || `${this.state.category} products`;
                if (sectionTitle) sectionTitle.textContent = `Choose a brand to see ${label}`;
                if (ribbonsSection) ribbonsSection.hidden = true;
                if (receiptSection) receiptSection.hidden = true;
                // No "Popular … right now" / "Full colour sets" rows here or
                // anywhere (owner, 2026-09-28, ERR-290): a best-seller shows
                // cartridges for printers the visitor does not own. The printer
                // search and the brand picker are the whole landing.
            } else {
                if (sectionTitle) sectionTitle.textContent = 'Select your ink cartridge or toner brand';
                if (ribbonsSection) ribbonsSection.hidden = false;
                if (receiptSection) receiptSection.hidden = false;
            }

            // WHICH BRANDS APPEAR IS DATA, NOT A LIST IN THIS FILE — and the rule
            // lives in exactly ONE place, `_shopBrandTiles()`, because there are now
            // TWO surfaces asking it (this grid and the zero-results recovery rail).
            // `?? [...brands]` is the offline branch: null means the rows cannot
            // answer the question, not that the answer is "none".
            const offline = !!this._brandsAreOffline;
            const inkBrands = this._shopBrandTiles(brands) ?? [...brands];

            if (offline) {
                // LOUD, not silent. The customer is looking at a brand list frozen at
                // the last deploy; anything the owner has added since is missing and
                // nothing on the page says so. A silent fallback that renders a
                // plausible page is how the hardcoded allowlist filtered the database
                // for months without anyone noticing (ERR-158).
                DebugLog.error('[brands] /api/brands was unreadable — /shop is rendering the '
                    + `${inkBrands.length}-brand fallback baked into shop-page.js. Brands added `
                    + 'since this deploy are absent from the grid.');
            }

            inkBrands.forEach((brand, i) => {
                const brandId = brand.slug || brand.id || '';
                const box = document.createElement('button');
                box.className = 'drilldown-box drilldown-box--brand';
                box.dataset.brand = brandId;
                // brandLogoImg runs sanitizeUrl with an EMPTY fallback, not the
                // default '#': `logo_url` is admin-writable, and a rejected URL has
                // to fall through to the text tile rather than emit <img src="#">.
                const displayName = this.brandName(brandId) || brand.name || brandId;
                // The first six tiles are the first screen on a phone (2 x 3);
                // the rest (Lexmark, Samsung, Dymo…) load lazily.
                const inner = this.brandLogoImg(brandId, displayName, { lazy: i >= 6 })
                    || `<span class="drilldown-box__name">${Security.escapeHtml(displayName)}</span>`;
                box.innerHTML = `${inner}<span class="drilldown-box__count" data-count="${Security.escapeAttr(brandId)}" aria-hidden="true"></span>`;
                box.addEventListener('click', () => categoryPicker
                    ? this.navigateTo('codes', { brand: brandId, category: this.state.category })
                    : this.navigateTo('categories', { brand: brandId }));
                const prefetch = () => {
                    if (!this._prefetchedBrands) this._prefetchedBrands = new Set();
                    if (this._prefetchedBrands.has(brandId)) return;
                    this._prefetchedBrands.add(brandId);
                    API.getShopData({ brand: brandId }).catch(() => {
                        this._prefetchedBrands.delete(brandId);
                    });
                };
                box.addEventListener('mouseenter', prefetch);
                box.addEventListener('focus', prefetch);
                grid.appendChild(box);
            });

            // Lazy-load product counts per brand (non-blocking, graceful on failure).
            // The promise is kept so loadBrands can wait for it on a category
            // picker, where a 0 count HIDES a tile (see below).
            this._brandCountsReady = this._loadBrandCounts(inkBrands);
        },

        /**
         * Per-brand product counts for the brand tiles — ONE request (ERR-284).
         *
         * History: this issued one `/api/products/counts?brand=` per brand (ten
         * on a default /shop, up to twenty-seven if the owner flips
         * `show_on_shop` everywhere) and read `data.count` from each. The
         * endpoint has never returned `count` — it returns per-category counts,
         * `{ink, toner, drums, paper, …}` — so every tile's count was blank from
         * the day this was written, and the requests painted nothing.
         *
         * The backend now takes `brands=a,b,c` (<= 30 slugs, 2026-09-21) and
         * returns `data` keyed by slug, with unknown slugs listed in
         * `meta.unknown_brands` and omitted from `data`. Slugs are sorted so the
         * same grid always asks the same URL and shares one edge-cache entry.
         *
         * WHICH NUMBER a tile shows depends on the page (backend re-check
         * 2026-09-28 §5a-c, ERR-294). On /shop (no category) it is the brand's
         * sum across categories. On a category picker — /ink-cartridges,
         * /toner-cartridges, /shop?category=… — it is THAT category's count,
         * `data[brand][category]`: the sum printed "HP 870" on both landings and
         * listed Dymo (103 label tapes) on the toner page.
         *
         * On a category picker a brand whose count is 0 or ABSENT is hidden.
         * The counts endpoint omits keys it has nothing for (`dymo: {label:
         * 103}`). Until BF-091 an absent key could also be an UNDERCOUNT (epson
         * drums absent vs 5 served), so each 0 got a confirming ?category= read.
         * The backend now builds counts from the same taxonomy as ?category=
         * (migration 193); re-measured 2026-09-29, drums epson 5/5, canon
         * 12/12, brother 61/61, hp 33/33 — so absent means 0 and the confirming
         * read is gone (ERR-299). probe:four-replies §B keeps comparing the two
         * on every run: THAT is the drift detector now, not a per-visit request.
         *
         * A brand the endpoint returns NO entry for, or a failed request, keeps
         * its tile: that is unmeasured, not empty.
         *
         * Still fail-quiet on the count itself — a missing count is a cosmetic
         * absence on a tile that already works (the span is aria-hidden), not a
         * reason to break the grid. Absent stays BLANK, never "0 products".
         */
        async _loadBrandCounts(brands) {
            const MAX_PER_REQUEST = 30;
            const navVersion = this.navigationVersion;
            const cat = this.state.brand ? null : this.categories.find(c => c.id === this.state.category);
            // The counts endpoint keys ribbons as `ribbon`; every other key is the apiCategory.
            const key = cat ? (cat.apiCategory === 'ribbons' ? 'ribbon' : cat.apiCategory) : null;
            const setCount = (brandId, n) => {
                const el = this.elements.brandsGrid?.querySelector(`[data-count="${CSS.escape(brandId)}"]`);
                if (el) el.textContent = `${n} product${n === 1 ? '' : 's'}`;
            };
            const ids = [...new Set(brands.map(b => b.slug || b.id || '').filter(Boolean))].sort();
            for (let i = 0; i < ids.length; i += MAX_PER_REQUEST) {
                const chunk = ids.slice(i, i + MAX_PER_REQUEST);
                let byBrand;
                try {
                    const res = await API.getProductCounts({ brands: chunk.join(',') });
                    byBrand = res && res.ok !== false ? res.data : null;
                } catch { byBrand = null; }
                if (this.navigationVersion !== navVersion) return;   // a newer page owns the grid
                if (!byBrand || typeof byBrand !== 'object') continue;
                for (const brandId of chunk) {
                    const counts = byBrand[brandId] ?? byBrand[brandId.toLowerCase()];
                    if (!counts || typeof counts !== 'object') continue;
                    if (key) {
                        const n = counts[key];
                        if (Number.isFinite(n) && n > 0) { setCount(brandId, n); continue; }
                        const box = this.elements.brandsGrid?.querySelector(`[data-brand="${CSS.escape(brandId)}"]`);
                        if (box) box.hidden = true;
                        continue;
                    }
                    // A `total` key, if the backend ever adds one, is the answer
                    // — summing it with the categories would double-count.
                    const values = Number.isFinite(counts.total)
                        ? [counts.total]
                        : Object.values(counts).filter(v => Number.isFinite(v));
                    if (!values.length) continue;
                    setCount(brandId, values.reduce((a, b) => a + b, 0));
                }
            }
        },

        async renderRibbonBrands() {
            const grid = this.elements.ribbonsBrandsGrid;
            if (!grid) return;

            // Use cached device brands or fetch from API
            // Try ribbon_brands table first (same source as navbar dropdown), fall back to legacy API
            if (!this.cache.ribbonDeviceBrands) {
                try {
                    let brands = [];
                    const res = await API.getRibbonBrandsList();
                    const ribbonBrands = res?.data?.brands || [];
                    if (ribbonBrands.length > 0) {
                        brands = ribbonBrands.map(b => ({
                            value: b.slug || b.name.toLowerCase(),
                            label: b.name,
                        }));
                    } else {
                        const legacyRes = await API.getRibbonBrands();
                        const rawBrands = legacyRes?.data?.brands || [];
                        brands = rawBrands
                            .filter(name => name.toLowerCase() !== 'universal')
                            .map(name => ({ value: name.toLowerCase(), label: name }));
                    }
                    this.cache.ribbonDeviceBrands = brands;
                } catch (e) {
                    this.cache.ribbonDeviceBrands = [];
                }
            }

            grid.innerHTML = '';
            this.cache.ribbonDeviceBrands.forEach((b, i) => {
                const box = document.createElement('a');
                box.className = 'drilldown-box drilldown-box--ribbon';
                box.href = `/ribbons?printer_brand=${encodeURIComponent(b.value)}`;
                box.innerHTML = `<span class="drilldown-box__label">${Security.escapeHtml(b.label)}</span>`;
                grid.appendChild(box);
            });
        },

        async loadCategories(navVersion) {
            const grid = this.elements.categoriesGrid;
            grid.innerHTML = '';
            this.showLoading(true);

            const icons = {
                droplet: '<svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M12 2.69l5.66 5.66a8 8 0 1 1-11.31 0z"/></svg>',
                box: '<svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/><polyline points="3.27 6.96 12 12.01 20.73 6.96"/><line x1="12" y1="22.08" x2="12" y2="12"/></svg>',
                disc: '<svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="3"/></svg>',
                package: '<svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><line x1="16.5" y1="9.4" x2="7.5" y2="4.21"/><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/><polyline points="3.27 6.96 12 12.01 20.73 6.96"/><line x1="12" y1="22.08" x2="12" y2="12"/></svg>',
                image: '<svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/></svg>',
                'file-text': '<svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/><polyline points="10 9 9 9 8 9"/></svg>',
                tag: '<svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z"/><line x1="7" y1="7" x2="7.01" y2="7"/></svg>'
            };

            // Check cache for category counts
            // v5: v4 entries were built by reading an absent facet key as zero, which
            // hid a non-empty category (ERR-215). Bumping the key retires them.
            const cacheKey = `${this.state.brand}-category-counts-v5`;
            let categoryCounts = this.cache.products[cacheKey];

            if (!categoryCounts) {
                try {
                    // No ribbons count here any more (backend handoff 2026-09-28
                    // §3). A `getRibbons({limit:1})` ran beside this and was
                    // awaited before the tiles painted — 8.6 s for Brother before
                    // the backend fix — for a number nothing showed:
                    // availableCategories below drops `ribbons` (they are reached
                    // from the nav only), so its tile and redirect never ran.
                    const shopPromise = this._shopEndpointAvailable
                        ? API.getShopData({ brand: this.state.brand })
                        : Promise.resolve(null);

                    if (this._shopEndpointAvailable) {
                        const response = await shopPromise;
                        if (navVersion !== undefined && this.navigationVersion !== navVersion) return;

                        if (response.ok && response.data?.counts) {
                            const counts = response.data.counts;
                            const totalCount = (counts.ink || 0) + (counts.toner || 0) +
                                (counts.drums || 0) + (counts.label_tape || counts.label || 0) + (counts.paper || 0);
                            if (totalCount > 0) {
                                categoryCounts = {
                                    ink: counts.ink || 0,
                                    toner: counts.toner || 0,
                                    consumable: counts.drums || 0,
                                    label_tape: counts.label_tape || counts.label || 0,
                                    paper: counts.paper || 0,
                                    ribbons: 0
                                };
                                // A zero here is an answer since BF-091: the facet and
                                // ?category= share one taxonomy (ERR-299; was ERR-215's
                                // confirming read). probe:four-replies §B watches drift.
                            }
                        } else {
                            this._shopEndpointAvailable = false;
                        }
                    }

                    // Legacy fallback: fetch all products and count client-side
                    if (!categoryCounts) {
                        const fetchAllProducts = async (params) => {
                            let allProducts = [];
                            let page = 1;
                            let hasMore = true;
                            while (hasMore) {
                                const response = await API.getProducts({ ...params, page, limit: 100 });
                                if (navVersion !== undefined && this.navigationVersion !== navVersion) return null;
                                if (response.ok && response.data?.products) {
                                    allProducts = allProducts.concat(response.data.products);
                                    const pagination = response.data.pagination;
                                    hasMore = pagination && page < pagination.total_pages;
                                    page++;
                                } else {
                                    hasMore = false;
                                }
                            }
                            return allProducts;
                        };

                        const countByProductType = (products, categoryId) => {
                            return products.filter(p => {
                                const productType = (p.product_type || '').toLowerCase();
                                if (categoryId === 'ink') {
                                    return productType === 'ink_cartridge' || productType === 'ink_bottle';
                                } else if (categoryId === 'toner') {
                                    return productType === 'toner_cartridge';
                                } else if (categoryId === 'consumable') {
                                    return CONSUMABLE_PRODUCT_TYPES.includes(productType);
                                } else if (categoryId === 'label_tape') {
                                    return productType === 'label_tape';
                                } else if (categoryId === 'paper') {
                                    return productType === 'photo_paper';
                                }
                                return true;
                            }).length;
                        };

                        // Fetch all products for brand (no category filter — /api/products doesn't support it)
                        // Client-side countByProductType() already separates ink/toner/consumable
                        const allProducts = await fetchAllProducts({ brand: this.state.brand });
                        if (allProducts === null) return;

                        categoryCounts = {};
                        categoryCounts['ink'] = countByProductType(allProducts, 'ink');
                        categoryCounts['toner'] = countByProductType(allProducts, 'toner');
                        categoryCounts['consumable'] = countByProductType(allProducts, 'consumable');
                        categoryCounts['label_tape'] = countByProductType(allProducts, 'label_tape');
                        categoryCounts['paper'] = countByProductType(allProducts, 'paper');
                        categoryCounts['ribbons'] = 0;
                    }


                    this.cache.products[cacheKey] = categoryCounts;
                } catch (error) {
                    DebugLog.error('Error fetching category counts:', error);
                    if (navVersion !== undefined && this.navigationVersion !== navVersion) return;
                    categoryCounts = {};
                    this.categories.forEach(cat => categoryCounts[cat.id] = 1);
                }
            }

            // Check if navigation changed before rendering
            if (navVersion !== undefined && this.navigationVersion !== navVersion) return;

            // Filter categories to only those with products.
            // Ribbons are intentionally excluded from shop — only reachable via the
            // "Typewriter & Printer Ribbons" nav dropdown.
            const availableCategories = this.categories.filter(cat => cat.id !== 'ribbons' && categoryCounts[cat.id] > 0);

            this.showLoading(false);

            if (availableCategories.length === 0) {
                this.showEmpty('No products available for this brand.');
                return;
            }

            // If there's only one category, skip the selection step and go straight to codes
            if (availableCategories.length === 1) {
                const onlyCat = availableCategories[0];
                this.navigateTo('codes', { category: onlyCat.id });
                return;
            }

            availableCategories.forEach(cat => {
                const box = document.createElement('button');
                box.className = 'drilldown-box drilldown-box--category';
                box.dataset.category = cat.id;
                const count = categoryCounts[cat.id];
                box.innerHTML = `
                    <span class="drilldown-box__icon">${icons[cat.icon]}</span>
                    <span class="drilldown-box__name">${cat.name}</span>
                    <span class="drilldown-box__count">${count} product${count !== 1 ? 's' : ''}</span>
                `;
                box.addEventListener('click', () => this.navigateTo('codes', { category: cat.id }));
                grid.appendChild(box);
            });

            this.elements.levelCategories.hidden = false;
            // After the tiles have painted; never awaited.
            this._loadBrandPrinterDirectory(navVersion);
        },

        // Markup for the crawlable printer-model list; '' when there is nothing to show.
        _printerDirectoryHtml(data) {
            const printers = data && Array.isArray(data.printers) ? data.printers : [];
            const brand = data && data.brand;
            if (!printers.length || !brand || !brand.slug) return '';
            const items = printers.filter(p => p && p.slug).map(p =>
                `<li><a href="/shop?brand=${encodeURIComponent(brand.slug)}&amp;printer_slug=${encodeURIComponent(p.slug)}">${Security.escapeHtml(p.display_name || p.slug)}</a></li>`
            ).join('');
            if (!items) return '';
            const n = Number.isFinite(data.total) ? data.total : printers.length;
            return `<details class="brand-printer-directory"><summary>Find ${Security.escapeHtml(brand.name || brand.slug)} supplies by printer model (${n})</summary><ul>${items}</ul></details>`;
        },

        async _loadBrandPrinterDirectory(navVersion) {
            const grid = this.elements.categoriesGrid;
            const host = grid.parentNode;
            host.querySelectorAll('.brand-printer-directory').forEach(n => n.remove());
            try {
                const res = await API.getPrinterDirectory(this.state.brand);
                if (navVersion !== undefined && this.navigationVersion !== navVersion) return;
                if (!res || !res.ok) return;
                const html = this._printerDirectoryHtml(res.data);
                if (!html) return;
                host.querySelectorAll('.brand-printer-directory').forEach(n => n.remove());
                grid.insertAdjacentHTML('afterend', html);
            } catch (error) {
                DebugLog.warn('Printer directory unavailable:', error);
            }
        },

        async loadProductCodes(navVersion) {
            this.showLoading(true);

            try {
                // Get the API category value
                const categoryConfig = this.categories.find(c => c.id === this.state.category);
                const apiCategory = categoryConfig?.apiCategory || this.state.category;
                const brandName = this.brandName(this.state.brand);

                // Include type filter in cache key to prevent stale results when switching genuine/compatible.
                // v9 (Jul 2026 truncated-code repair): API._repairTruncatedSeries
                // re-homes Canon's truncated colour codes (CL51 → CL511/CL513)
                // onto the pair chip that owns them, so chip counts and the
                // `products` payload both change shape. Bumping invalidates v8
                // caches still carrying the split CL51/CL64 tiles.
                // v8 (May 2026 series-codes-thin-extractor): backend commit 5c99462
                // now projects `series_codes` on /api/products responses too, so
                // PRIORITY 0 is authoritative and the legacy regex/IB-combo/B-code
                // fallback branches are deleted. Bumping invalidates any in-memory
                // v7 chip counts that may still carry phantom combo chips
                // (LC37LC57, IB3757, LC39KCMY2) from the old fallback paths.
                // v7 (May 2026 yield-collapse): XL/XXL collapse into base chip.
                // v6 (May 2026 catalog overhaul): Epson specialty → base T-series.
                // v5 (legacy): /api/shop endpoint for server-side series extraction.
                const typeKey = this.state.type || 'all';
                const categoryId = this.state.category;
                const cacheKey = `${this.state.brand}-${categoryId}-${typeKey}-codes-v9`;
                const codesCacheKey = `${cacheKey}-final`;

                // Check if we have cached codes with counts already
                // Paper categories skip the early return (need to fetch products which aren't cached in series objects)
                if (this.cache.products[codesCacheKey] &&
                        this.state.category !== 'paper') {
                    const cachedCodes = this.cache.products[codesCacheKey];
                    if (cachedCodes.length === 0) {
                        this.showEmpty('No products found for this category.');
                    } else {
                        this.renderProductCodes(cachedCodes);
                        this.elements.levelCodes.hidden = false;
                    }
                    this.showLoading(false);
                    return;
                }

                let codes = null;
                // ERR-264 — "we could not ask" is a THIRD state, distinct from both
                // "here are the products" and "there are none". It is set by the
                // legacy product walk below and read once, at the render decision, so
                // a backend outage cannot be mistaken for an empty catalogue.
                let productsUnavailable = false;
                // The freshly-built legacy set, held separately from the cache so a
                // failed walk can still paint whatever partial data it has without
                // that partial data becoming the session's cached answer.
                let freshLegacyProducts = null;

                if (this._shopEndpointAvailable) {
                    // Use /api/shop endpoint for server-side series extraction
                    const apiParams = { brand: this.state.brand, category: apiCategory };
                    if (this.state.type === 'genuine' || this.state.type === 'compatible') {
                        apiParams.source = this.state.type;
                    }

                    // ERR-216 — A THROWN FETCH IS ALSO AN UNAVAILABLE ENDPOINT.
                    //
                    // `API.request()` has two failure shapes: it RETURNS
                    // `{ ok: false }` for a structured error, and it THROWS for a
                    // network failure or a non-JSON body (same split as ERR-188).
                    // Only the returned shape reached the `else` below, so on the
                    // commonest failure of all — the request not completing — the
                    // throw escaped to the outer catch and the client-side
                    // fallback underneath was never reached. Verified in a browser
                    // on 2026-09-06 by aborting /api/shop: 3 attempts, then
                    // "Failed to load product codes", and the legacy path (which
                    // has the data it needs — /api/products returns all 433 rows
                    // with their stems) never ran. The fallback was dead code on
                    // the one path it exists for.
                    let response;
                    try {
                        response = await API.getShopData(apiParams);
                    } catch (shopErr) {
                        DebugLog.warn(
                            `[Shop.loadProductCodes] /api/shop threw (${shopErr && shopErr.message}) — ` +
                            'treating it as unavailable and falling through to client-side chips');
                        response = { ok: false, error: shopErr };
                    }
                    if (navVersion !== undefined && this.navigationVersion !== navVersion) return;

                    if (response.ok && response.data?.series) {
                        codes = response.data.series;
                        this._chipsDerivedFrom = 'backend';
                    } else {
                        // Endpoint failed — fall back to legacy for the rest of the session
                        //
                        // ERR-216: SAY SO. This flag is sticky for the whole SPA
                        // session and silently swaps the authoritative chip grid
                        // for a client-side reconstruction. Before the gate above
                        // it did that by rebuilding the retired MPN vocabulary,
                        // and nothing anywhere said the grid had changed source.
                        this._shopEndpointAvailable = false;
                        this._chipsDegraded = true;
                        DebugLog.warn(
                            '[Shop.loadProductCodes] /api/shop unavailable — chip grid falls back to ' +
                            'client-side extraction for the rest of this session ' +
                            `(brand=${this.state.brand}, category=${this.state.category}). ` +
                            'Chips are now derived, not backend-authoritative.');
                    }
                }

                // Legacy fallback: fetch all products and extract codes client-side
                if (codes === null) {
                    const legacyCacheKey = `${this.state.brand}-${categoryId}-${typeKey}-codes-v4`;

                    if (!this.cache.products[legacyCacheKey]) {
                        const categoryConfig = this.categories.find(c => c.id === this.state.category);
                        const legacyApiCategory = categoryConfig?.apiCategory || this.state.category;

                        // ERR-264 — A FAILED PAGE IS NOT THE LAST PAGE.
                        //
                        // `API.getProducts` has the same two failure shapes as every
                        // other read on this client (ERR-188/216): it RESOLVES
                        // `{ ok: false, status: 5xx }` for a structured error
                        // (api.js:471) and it THROWS for a non-JSON body, a network
                        // drop or a timeout (api.js:333, :210). This loop answered
                        // both with `hasMore = false` and handed back whatever it had,
                        // so a backend outage reached the caller as a perfectly
                        // ordinary EMPTY CATALOGUE — and the page said "No products
                        // found for this category."
                        //
                        // Measured live 2026-09-17: every route in the /api/products
                        // and /api/shop family 500'd for ~10 minutes, INCLUDING
                        // `?limit=1` with no filters at all, and
                        // /shop?brand=epson&category=ink rendered the empty pane with
                        // no error and no Try again while three of its calls failed.
                        //
                        // The partial-ness now lives in the RETURN VALUE, the same
                        // shape ERR-216 gave the chip grid a hundred lines up.
                        // `failed` is sticky across pages: a walk that dies on page 3
                        // holds three real pages and an unknown tail, which is not the
                        // same object as a complete two-page answer.
                        //
                        // A 200 whose envelope simply carries no `products` array is
                        // NOT counted as a failure — that is an empty answer, and
                        // calling it an outage would paint a red pane over a brand
                        // that genuinely stocks nothing.
                        const fetchAllProducts = async (params) => {
                            let allProducts = [];
                            let page = 1;
                            let hasMore = true;
                            let failed = false;
                            let status = null;
                            while (hasMore) {
                                let response;
                                try {
                                    response = await API.getProducts({ ...params, page, limit: 100 });
                                } catch (fetchErr) {
                                    failed = true;
                                    status = (fetchErr && fetchErr.status) || null;
                                    break;
                                }
                                if (!response || response.ok !== true) {
                                    failed = true;
                                    status = (response && response.status) || null;
                                    hasMore = false;
                                } else if (Array.isArray(response.data?.products)) {
                                    allProducts = allProducts.concat(response.data.products);
                                    const pagination = response.data.pagination;
                                    hasMore = !!(pagination && page < pagination.total_pages);
                                    page++;
                                } else {
                                    hasMore = false;
                                }
                            }
                            return { products: allProducts, failed, status };
                        };

                        // Trust product.brand.slug — backend canonical field
                        // (search audit, 2026-05-03). The previous name+brand-name
                        // text-match fallback walked every product, lowercased and
                        // no-space-stripped its name and brand, then substring-
                        // matched against every variant of the brand keyword.
                        // Backend has returned `product.brand: { id, slug, name }`
                        // since the structured-brand migration; the no-space
                        // collapse and "Compatible <Brand>"-prefix stripping were
                        // workarounds for a data shape that no longer exists.
                        const brandSlug = this.state.brand.toLowerCase();
                        const filterByBrand = (products) => products.filter(p =>
                            (p.brand?.slug || '').toLowerCase() === brandSlug
                        );

                        const apiParams = { brand: this.state.brand };
                        if (this.state.type === 'genuine' || this.state.type === 'compatible') {
                            apiParams.source = this.state.type;
                        }

                        // ERR-264 — a FAILED walk is never retried under the display
                        // name. That retry exists for a brand whose slug the backend
                        // does not recognise; "the server is down" is not that.
                        // Measured 2026-09-17: /api/products?brand=Epson (the display
                        // name) answers `200 {"total":0}` while ?brand=epson returns
                        // rows — so retrying an outage here buys a second zero that is
                        // indistinguishable from a real one, and burns a round trip.
                        const FAILED_WALK = () => ({ products: [], failed: true, status: null });
                        const brandFetchPromise = fetchAllProducts(apiParams)
                            .then(async (walk) => {
                                if (walk.failed || walk.products.length > 0) return walk;
                                apiParams.brand = brandName;
                                return fetchAllProducts(apiParams);
                            })
                            .catch(FAILED_WALK);

                        const searchPromises = [
                            fetchAllProducts({ search: brandName }).catch(FAILED_WALK)
                        ];
                        if (this.state.brand === 'fuji-xerox') {
                            for (const variant of ['Fuji-Xerox', 'FujiXerox', 'Xerox']) {
                                searchPromises.push(fetchAllProducts({ search: variant }).catch(FAILED_WALK));
                            }
                        }

                        const settled = await Promise.allSettled([brandFetchPromise, ...searchPromises]);
                        const [brandResult, ...searchResults] = settled.map(
                            r => (r.status === 'fulfilled' ? r.value : FAILED_WALK()));

                        // ERR-264 — ONLY THE PRIMARY BRAND WALK DECIDES. The
                        // brand-name and variant searches beside it are compat-recovery
                        // sidecars: they have always been allowed to fail silently
                        // (they are `.catch()`-wrapped by design, and have been since
                        // this path was written) and the page is correct without them.
                        // Letting a sidecar raise the error pane would put a red screen
                        // over a complete, correct chip grid.
                        productsUnavailable = !!brandResult.failed;
                        let searchProducts = searchResults.flatMap(w => w.products);

                        if (searchProducts.length === 0) {
                            try {
                                searchProducts = (await fetchAllProducts({ search: brandName })).products;
                            } catch (searchError) { /* continue */ }
                        }

                        let compatibleProducts = searchProducts.filter(p => {
                            const productType = (p.product_type || '').toLowerCase();
                            if (categoryId === 'ink') return productType === 'ink_cartridge' || productType === 'ink_bottle';
                            if (categoryId === 'toner') return productType === 'toner_cartridge';
                            if (categoryId === 'consumable') return CONSUMABLE_PRODUCT_TYPES.includes(productType);
                            if (categoryId === 'label_tape') return productType === 'label_tape';
                            if (categoryId === 'paper') return productType === 'photo_paper';
                            return true;
                        });
                        compatibleProducts = filterByBrand(compatibleProducts);

                        const seenIds = new Set();
                        const allProducts = [];
                        for (const p of [...brandResult.products, ...compatibleProducts]) {
                            if (!seenIds.has(p.id)) { seenIds.add(p.id); allProducts.push(p); }
                        }
                        // ERR-264 — NEVER MEMOISE AN OUTAGE. `legacyCacheKey` is read
                        // on every later visit to this brand+category in the SPA
                        // session, so writing a set the backend never actually supplied
                        // turns a ten-minute blip into a permanently empty brand page
                        // until a hard reload. `freshLegacyProducts` carries the
                        // partial set to the render below WITHOUT it becoming the
                        // answer every subsequent navigation reads.
                        freshLegacyProducts = allProducts;
                        if (!productsUnavailable) {
                            this.cache.products[legacyCacheKey] = allProducts;
                        }
                    }

                    let allProducts = this.cache.products[legacyCacheKey] || freshLegacyProducts || [];
                    allProducts = allProducts.filter(p => {
                        const productType = (p.product_type || '').toLowerCase();
                        if (categoryId === 'ink') return productType === 'ink_cartridge' || productType === 'ink_bottle';
                        if (categoryId === 'toner') return productType === 'toner_cartridge';
                        if (categoryId === 'consumable') return CONSUMABLE_PRODUCT_TYPES.includes(productType);
                        if (categoryId === 'label_tape') return productType === 'label_tape';
                        if (categoryId === 'paper') return productType === 'photo_paper';
                        return true;
                    });

                    if (navVersion !== undefined && this.navigationVersion !== navVersion) return;
                    codes = this.extractProductCodes(allProducts);
                    // ERR-216 — the partial-ness belongs in the RETURN VALUE, not
                    // only in a log line. `_chipsDerivedFrom` lets a test, a probe
                    // or a future surface ask "where did these chips come from?"
                    // instead of inferring it from a flag set somewhere else.
                    this._chipsDerivedFrom = 'client-extraction';
                    const withBackendCodes = allProducts.filter(
                        p => Array.isArray(p.series_codes) && p.series_codes.length).length;
                    DebugLog.warn(
                        `[Shop.loadProductCodes] built ${codes.length} chips client-side from ` +
                        `${allProducts.length} products (${withBackendCodes} carried backend series_codes). ` +
                        'Backend-authoritative chips were not available.');
                }

                // Collapse XL/XXL/XXXL yield variants into their base chip so
                // the customer sees one tile per series (200/200XL → 200,
                // 604/604XL → 604, T312/T312XL → T312). Each consolidated
                // chip carries `aliases` so loadProducts can fan out to
                // /api/shop?code=<alias> for every yield level — backend
                // filters strictly on series_codes contains, so a "604" chip
                // alone misses 604XL genuines.
                if (typeof window !== 'undefined' && window.SeriesCodes) {
                    codes = window.SeriesCodes.collapseChipList(codes);
                }

                // Cache the final codes with counts — but ONLY when they describe
                // an answer the backend actually gave (ERR-264). `codesCacheKey` is
                // consulted at the top of this function on every later visit (:2029),
                // so memoising an outage-derived [] is precisely what makes a
                // transient 500 look permanent for the rest of the session.
                if (!productsUnavailable) {
                    this.cache.products[codesCacheKey] = codes;
                }

                if (productsUnavailable) {
                    // ERR-264 — partial-ness is LOUD even when something rendered.
                    this._chipsDegraded = true;
                    DebugLog.error(
                        `[Shop.loadProductCodes] product fetch FAILED (brand=${this.state.brand}, ` +
                        `category=${this.state.category}); built ${codes.length} chips from whatever ` +
                        'arrived. Nothing was cached, so a retry can succeed.');
                }

                if (productsUnavailable && codes.length === 0) {
                    // ERR-264 — A FETCH THAT NEVER LANDED IS AN ERROR, NOT AN EMPTY
                    // CATALOGUE. showError() is the pane that says so, and it is the
                    // very one this function's own catch already uses (:2290) — a
                    // structured 5xx simply never reached it, because API.request()
                    // RESOLVES those rather than throwing (api.js:471-478). So the
                    // commonest backend failure of all took the one path that had no
                    // error state, and the shopper was told the brand was empty.
                    this.showError(
                        "We couldn't load products. The server may be warming up — please try again.",
                        (v) => this.loadProductCodes(v)
                    );
                } else if (codes.length === 0) {
                    this.showEmpty('No products found for this category.');
                } else if (this.state.category === 'paper') {
                    // Paper categories: skip code selection, show all products with images directly
                    const seenIds = new Set();
                    let allPaperProducts = [];

                    // Legacy path: extractProductCodes populates entry.products — use directly
                    for (const entry of codes) {
                        for (const p of (entry.products || [])) {
                            if (!seenIds.has(p.id)) { seenIds.add(p.id); allPaperProducts.push(p); }
                        }
                    }

                    // Shop-endpoint path: series objects have no products — fetch each code individually
                    if (allPaperProducts.length === 0 && codes.length > 0) {
                        const results = await Promise.all(
                            codes.map(({ code }) =>
                                API.getShopData({ brand: this.state.brand, category: apiCategory, code, limit: 200 })
                                    .then(r => (r.ok && r.data?.products) ? r.data.products : [])
                                    .catch(() => [])
                            )
                        );
                        if (navVersion !== undefined && this.navigationVersion !== navVersion) return;
                        for (const products of results) {
                            for (const p of products) {
                                if (!seenIds.has(p.id)) { seenIds.add(p.id); allPaperProducts.push(p); }
                            }
                        }
                    }
                    // Trust product.source — backend canonical field (search audit, 2026-05-03).
                    const isCompatibleProduct = (p) => p.source === 'compatible';
                    let genuine = allPaperProducts.filter(p => !isCompatibleProduct(p));
                    let compatible = allPaperProducts.filter(p => isCompatibleProduct(p));
                    if (this.state.type === 'genuine') compatible = [];
                    else if (this.state.type === 'compatible') genuine = [];
                    await this.displayProductInfo(allPaperProducts);
                    if (navVersion !== undefined && this.navigationVersion !== navVersion) return;
                    this.renderProducts(compatible, this.elements.compatibleProducts, this.elements.compatibleSection, true);
                    this.renderProducts(genuine, this.elements.genuineProducts, this.elements.genuineSection, false);
                    if (genuine.length === 0 && compatible.length === 0) {
                        // ERR-264 — same rule as the chip grid above: an empty screen
                        // that came from a failed fetch is an error, not an answer.
                        if (productsUnavailable) {
                            this.showError(
                                "We couldn't load products. The server may be warming up — please try again.",
                                (v) => this.loadProductCodes(v)
                            );
                        } else {
                            this.showEmpty('No products found for this category.');
                        }
                    } else {
                        this.state.level = 'products';
                        this.elements.levelProducts.hidden = false;
                    }
                } else {
                    this.renderProductCodes(codes);
                    this.elements.levelCodes.hidden = false;
                }
            } catch (error) {
                DebugLog.error('Failed to load product codes:', error);
                // Check if navigation changed
                if (navVersion !== undefined && this.navigationVersion !== navVersion) return;
                // shop-transient-failure-recovery-may2026.md — api.js already
                // retried 5xx/network/timeout on idempotent GETs; reaching here
                // means the backend is truly unavailable (or returned a
                // structured error we don't classify as retryable). Show a
                // recoverable error state with a Retry button instead of the
                // permanent-looking "No products found / Failed to load…" pane.
                this.showError(
                    "We couldn't load products. The server may be warming up — please try again.",
                    (v) => this.loadProductCodes(v)
                );
            }

            this.showLoading(false);
        },

        // ERR-361 — the backend's real printer slug replaces a retired one in
        // state and in the address bar (`printer_slug`, the canonical param;
        // a legacy `printer` param is dropped). No navigation, no history entry.
        _adoptPrinterSlug(slug) {
            if (typeof slug !== 'string' || !slug || slug === this.state.printer) return false;
            this.state.printer = slug;
            const params = new URLSearchParams(window.location.search);
            params.delete('printer');
            params.set('printer_slug', slug);
            history.replaceState(history.state, '', `${window.location.pathname}?${params.toString()}`);
            return true;
        },

        /**
         * ERR-384 — `?category=toner&code=DR2415` (and drums + TN…) came from
         * tiles the storefront showed until 2026-11-20; bookmarks and crawlers
         * still hold them, and the own-category listing is now empty. Ask the
         * partner category once with the same code(s). Rows ⇒ the page BECOMES
         * that category (state + replaceState — a correction of the address,
         * not a navigation, same as the retired-stem adopt) and they render.
         * No rows / a failed ask ⇒ null and the normal empty state stands; a
         * failure is logged, because then "no products" is a guess.
         * @returns {Promise<Array|null>}
         */
        async _adoptPartnerCategory(aliases, { packFilter = null, sourceFilter = null } = {}) {
            const partner = this.RELATED_CATEGORY[this.state.category];
            if (!partner || !this.state.code) return null;
            const apiCategory = this.categories.find(c => c.id === partner)?.apiCategory || partner;
            const responses = await Promise.all((aliases || [this.state.code]).map(alias =>
                API.getShopData({
                    brand: this.state.brand,
                    category: apiCategory,
                    code: alias,
                    limit: 200,
                    ...(packFilter ? { pack: packFilter } : {}),
                    ...(sourceFilter ? { source: sourceFilter } : {})
                }).catch(err => ({ ok: false, code: (err && err.code) || 'FETCH_FAILED' }))));
            const rows = [];
            const seen = new Set();
            for (const r of responses) {
                if (!r || r.ok !== true || !Array.isArray(r.data?.products)) {
                    DebugLog.warn(`[Shop._adoptPartnerCategory] ${partner} ?code=${this.state.code} ask failed ` +
                        `(${(r && r.code) || 'no answer'}) — showing the empty ${this.state.category} result, which may be wrong.`);
                    continue;
                }
                for (const p of r.data.products) {
                    const key = p && (p.id || p.sku);
                    if (key == null || seen.has(key)) continue;
                    seen.add(key);
                    rows.push(p);
                }
            }
            if (!rows.length) return null;
            DebugLog.warn(`[Shop._adoptPartnerCategory] ${this.state.code} is a ${partner} tile, not ` +
                `${this.state.category} — moved there (old tile link, ERR-384).`);
            this.state.category = partner;
            this.updateURL({ replace: true });
            return rows;
        },

        extractProductCodes(products) {
            if (!products || products.length === 0) return [];

            const codeMap = new Map();
            const brand = this.state.brand.toLowerCase();

            // Brand-specific regex patterns for extracting product codes
            // These patterns match the manufacturer part number format
            const patterns = {
                // Brother: LC (ink), TN (toner), DR (drum), TZe/DK (labels), PC (fax), BU/WT (belt/waste), BT (bottles), HC, PRINK, PR (laser), LEB (maintenance), HL (printer model)
                brother: /\b((?:IB)?LC[-]?\d{2,5}(?:X{1,3}L)?[A-Z]{0,3}|(?:IB)?TN[-]?\d{3,4}(?:X{1,3}L)?[A-Z]{0,4}|(?:IB)?DR[-]?\d{3,4}[A-Z]{0,5}|TZE?[-]?[A-Z]{0,3}\d{3,4}|DK[-]?\d{4,5}|PC[-]?\d{3}|BU[-]?\d{3}[A-Z]{0,2}|WT[-]?\d{3,6}[A-Z]{0,2}|BT[-]?\d{3,4}[A-Z]{0,3}|HC\d{2,4}[A-Z]{0,3}|PRINK[A-Z]?|PR[-]?\d{4}[A-Z0-9]*|LEB[-]?\d{5,6}|HLL?\d{4,5}[A-Z]*)\b/gi,
                // Canon: PG/CL/PGI/CLI/BCI (ink), GI (bottles), PFI (pro ink), CART (toner), FX (fax), EP, NPG, TG/GPR, T, LK, NB, MC, WT
                canon: /\b((?:ICPGI|PG|CL|PGI|CLI|BCI|GI|PFI)[-]?\d{1,4}(?:X{1,3}L)?[A-Z]{0,3}|RP[-]?\d{2,3}|CART[-]?\d{3}[A-Z]{0,4}(?:II)?|EP[-]?\d{2,3}|NPG[-]?\d{2,3}|TG[-]?\d{2,3}|GPR[-]?\d{2,3}|FX[-]?\d{1,2}|T\d{2}[A-Z]?|LK[-]?\d{2,3}|NB[-]?CP\d[A-Z]*|MC[-]?G\d{2}|WT[-]?[A-Z]\d|\d[A-Z]{2}\d{2}[A-Z])\b/gi,
                // Epson: T series, C13T (OEM), ERC (ribbon), N-suffix codes (73N, 81N), numeric codes
                epson: /\b((?:IET)\d{3,4}(?:X{1,3}L)?|T\d{2,4}(?:X{1,3}L)?[A-Z]?|C13T\d+|ERC[-]?\d{2,3}|\d{2,3}N|\d{2,3}(?:ML|XXL|XL|S)|S\d{4,5}|\d{2,5}(?:XL)?)\b/gi,
                // HP: numeric series, CF/CE/CC/W/Q/C series, alphanumeric large format codes
                hp: /\b((?:IHP|HI)\d{2,4}[A-Z]?|\d{2,3}(?:X{1,3}L)?[A-Z]?|C[A-Z]?\d{3,4}[A-Z]{0,2}|CC\d{3}[A-Z]{0,2}|CF\d{3}[A-Z]{0,2}|CE\d{3}[A-Z]{0,2}|W\d{4}[A-Z]{0,2}|Q\d{4}[A-Z]{0,2}|[A-Z]\d[A-Z]\d{2}[A-Z]|\d[A-Z]{1,2}\d{2}[A-Z])\b/gi,
                // Samsung: MLT-D/R/W (toner/drum/waste), CLT-C/K/M/Y/W/R/P (color toner/waste/drum/pack)
                samsung: /\b((?:IS)\d{3}|(?:MLT[-]?[DRW]|CLT[-]?[CKMYWRP])\d{3}[A-Z]?|(?:ML|CLP|CLX|SCX|SL[-]?[MC])\d{3,5})\b/gi,
                // Lexmark: 7-char alphanumeric codes (20N3HC0, C540H1CG, 50F3000, 78C6UCE, etc.)
                lexmark: /\b((?:LX)\d{3,4}[A-Z]?|\d{5}[A-Z]{2}|\d{2}[A-Z][A-Z0-9]{4,5}|[CBXETW]\d{2,4}[A-Z0-9]{2,5})\b/gi,
                // OKI: B/C/MC model codes (with optional DN suffix)
                oki: /\b((?:IOC|O)\d{3,4}|[BCM]{1,2}\d{3,4}[A-Z]{0,2}|\d{7,8})\b/gi,
                // Fuji Xerox: CT, CWAA, Xerox numeric (106R, 108R), E/EC/EL prefix codes
                'fuji-xerox': /\b((?:IX|XCP)\d{3}|CT\d{6}|CWAA\d{4}|\d{3}[A-Z]\d{5}|E[CL]?\d{5,7})\b/gi,
                // Kyocera: TK (toner), DK (drum), WT (waste) — allow color suffix on TK
                kyocera: /\b((?:IKTK)\d{3,4}|TK[-]?\d{3,4}[A-Z]?|DK[-]?\d{3,4}|WT[-]?\d{3,4})\b/gi
            };

            // Brand prefixes used in SKUs (internal codes, not manufacturer codes)
            const brandPrefixes = {
                brother: 'B',
                canon: 'C',
                epson: 'E',
                hp: 'H',
                samsung: 'S',
                lexmark: 'L',
                oki: 'O',
                'fuji-xerox': 'F',
                kyocera: 'K'
            };

            products.forEach(product => {
                const name = product.name || '';
                const sku = product.sku || '';
                const mpn = product.manufacturer_part_number || '';
                const pattern = patterns[brand];

                // Collect ALL codes found in this product
                const foundCodes = new Set();

                // Trust backend-supplied `series_codes` (the only path now).
                //
                // The May 2026 catalog overhaul (api-changes-may2026.md §2) ships
                // `series_codes: string[]` on /api/shop responses, and backend
                // commit 5c99462 (series-codes-thin-extractor, May 2026) extends
                // the same projection to /api/products. Both endpoints now run
                // the canonical server-side `extractSeriesCodes`, so the legacy
                // client-side fallback ladder (per-brand name/MPN regex,
                // IB-combo splitter, B-code inference, SKU-prefix-strip,
                // boilerplate name-split) has been deleted — those branches
                // generated phantom chips like `LC37LC57`, `IB3757`, and
                // `LC39KCMY2` whenever the regex over-matched a multi-code
                // pack name. With backend authoritative, the cache key is
                // bumped to v8 to invalidate any stale in-memory chip counts
                // from the previous SPA navigation. The additive SKU regex
                // below is preserved as a no-op safety net (it only adds
                // codes the per-brand pattern already matches; with v8 it
                // should never fire because series_codes already covers
                // every product the regex would match).
                // ERR-216 — TAKE THE BACKEND'S VALUE AS GIVEN.
                //
                // This used to read `this.normalizeCode(raw, brand)`. That
                // function is a per-brand SKU/NAME GRAMMAR: it exists to pull a
                // code out of `G20N3HK0BK`, and it returns null for anything
                // that doesn't look like one. Running authoritative data through
                // it turns a parser into a VALIDATOR, and a validator with a
                // grammar older than the data silently rejects the data.
                //
                // On 2026-09-06, measured against the live catalogue, it rejected
                // 20 of 20 Lexmark chip stems and 2 of 10 OKI stems — every one
                // of `20`, `54`, `C236`, `T650`, `808`, `711`, `332DN` → null —
                // because the backend collapsed Lexmark/OKI `series_codes` from
                // full MPNs to platform stems. The comment above already said
                // "trust it"; the code did not. THE COMMENT AND THE CODE
                // DISAGREED, and the code won.
                //
                // `SeriesCodes.normalize` canonicalises case/whitespace and
                // NOTHING ELSE, so it can never drop a code the backend emitted.
                // Same vocabulary as collapseChipList (utils.js) — one grammar.
                let backendCodeCount = 0;
                if (Array.isArray(product.series_codes) && product.series_codes.length) {
                    for (const raw of product.series_codes) {
                        const code = (typeof window !== 'undefined' && window.SeriesCodes)
                            ? window.SeriesCodes.normalize(raw)
                            : String(raw || '').trim().toUpperCase().replace(/[\s-]/g, '');
                        if (!code) continue;
                        // A backend code shorter than the gate is a real code we
                        // are choosing not to show. Say so — never drop silently.
                        if (code.length < 2) {
                            DebugLog.warn(
                                `[Shop.extractProductCodes] dropped 1-char backend series_code "${code}" ` +
                                `on ${product.sku || product.id} — chip grid will not offer it`);
                            continue;
                        }
                        foundCodes.add(code);
                        backendCodeCount++;
                    }
                }

                // Defensive SKU sweep — the safety net for a product that
                // arrived with NO usable series_codes (transient backend issue).
                //
                // ERR-216 GATED IT. It used to run un-gated, and its own comment
                // claimed that was harmless because "series_codes already covers
                // every product the regex would match". That stopped being true
                // the moment the backend collapsed Lexmark/OKI to stems: with
                // PRIORITY 0 rejecting `20`, this sweep re-derived `20N3HK0`,
                // `C236HK0` and `C540H1CG` straight back out of the SKU, so a
                // single /api/shop failure rebuilt the entire pre-collapse
                // 308-chip Lexmark grid client-side, with no error on screen.
                //
                // This is a GATE, not a deletion (the fallback still fires for
                // the case it was written for). Removing a fallback is a
                // behaviour change; downgrading it to last-resort is the fix.
                if (pattern && sku && backendCodeCount === 0) {
                    pattern.lastIndex = 0;
                    const skuMatches = sku.matchAll(pattern);
                    for (const match of skuMatches) {
                        const code = this.normalizeCode(match[0], brand);
                        if (code && code.length >= 2) {
                            foundCodes.add(code);
                        }
                    }
                }

                // For HP: prefer numeric series codes over OEM part numbers
                // Product names like "HP 62 Ink Cartridge Black (C2P04AA)" contain both
                // the series (62) and OEM code (C2P04) — only keep the numeric series
                if (brand === 'hp' && foundCodes.size > 1) {
                    const numericCodes = new Set();
                    const otherCodes = new Set();
                    foundCodes.forEach(code => {
                        if (/^\d{2,3}$/.test(code)) {
                            numericCodes.add(code);
                        } else {
                            otherCodes.add(code);
                        }
                    });
                    if (numericCodes.size > 0 && otherCodes.size > 0) {
                        foundCodes.clear();
                        numericCodes.forEach(code => foundCodes.add(code));
                    }
                }

                // Add product to EACH code it matches
                foundCodes.forEach(code => {
                    if (!codeMap.has(code)) {
                        codeMap.set(code, { code, count: 0, products: [] });
                    }
                    const entry = codeMap.get(code);
                    entry.count++;
                    entry.products.push(product);
                });
            });

            // Sort codes alphabetically/numerically
            return Array.from(codeMap.values()).sort((a, b) => {
                // Extract numeric portion for comparison
                const numA = parseInt(a.code.replace(/\D/g, '')) || 0;
                const numB = parseInt(b.code.replace(/\D/g, '')) || 0;
                if (numA !== numB) return numA - numB;
                return a.code.localeCompare(b.code);
            });
        },

        formatPaperCodeLabel(code) {
            let s = code;
            // Strip brand prefix (e.g. CANON-KC-18IS → KC-18IS)
            s = s.replace(/^(CANON|BROTHER|EPSON|HP|SAMSUNG)[-\s]?/i, '');
            // Size patterns: 4X6 → 4×6, 5X5 → 5×5, 10X15 → 10×15
            s = s.replace(/(\d+)X(\d+)/gi, (_, a, b) => `${a}×${b}`);
            // Long descriptive words → clean equivalents
            s = s.replace(/GLOSSYPHOTOPAPER/gi, ' Glossy Photo ');
            s = s.replace(/PHOTOPAPER/gi, ' Photo Paper ');
            s = s.replace(/GLOSSY/gi, ' Glossy ');
            // Pack/sheet suffixes: -100P → 100-Pack, 20SHEETS → 20 Sheets
            s = s.replace(/-?(\d+)P$/i, ' $1-Pack');
            s = s.replace(/-?(\d+)SHEETS$/i, ' $1 Sheets');
            // Clean up whitespace
            return s.replace(/\s+/g, ' ').trim();
        },

        normalizeCode(code, brand = null) {
            // Remove hyphens and spaces, uppercase
            let normalized = code.replace(/[-\s]/g, '').toUpperCase();

            // Strip internal prefixes (IB = Ink Brother, etc.)
            if (normalized.startsWith('IB')) {
                normalized = normalized.substring(2);
            }

            // For Brother: LC/TN/DR/TZe/DK/PC/BU/WT/BT/HC/PRINK
            if (brand === 'brother') {
                // LC (ink) — strip color suffix, support XXL
                const lcMatch = normalized.match(/^(LC\d{2,5}(?:X{1,3}L)?)/i);
                if (lcMatch) return lcMatch[1];
                // TN (toner) — strip color suffix, support XXL
                const tnMatch = normalized.match(/^(TN\d{3,4}(?:X{1,3}L)?)/i);
                if (tnMatch) return tnMatch[1];
                // DR (drum) — strip CL/color suffix
                const drMatch = normalized.match(/^(DR\d{3,4})/i);
                if (drMatch) return drMatch[1];
                // TZe label tapes (TZe231, TZEFX431, etc.) — normalize to TZE + digits
                const tzeMatch = normalized.match(/^TZE?[A-Z]{0,3}(\d{3,4})/i);
                if (tzeMatch) return 'TZE' + tzeMatch[1];
                // DK label rolls
                const dkMatch = normalized.match(/^(DK\d{4,5})/i);
                if (dkMatch) return dkMatch[1];
                // PC fax film
                const pcMatch = normalized.match(/^(PC\d{3})/i);
                if (pcMatch) return pcMatch[1];
                // BU belt unit — strip suffix
                const buMatch = normalized.match(/^(BU\d{3})/i);
                if (buMatch) return buMatch[1];
                // WT waste toner — strip suffix
                const wtMatch = normalized.match(/^(WT\d{3})/i);
                if (wtMatch) return wtMatch[1];
                // BT ink bottles — strip color suffix
                const btMatch = normalized.match(/^(BT\d{3,4})/i);
                if (btMatch) return btMatch[1];
                // HC high-capacity ink
                const hcMatch = normalized.match(/^(HC\d{2,4})/i);
                if (hcMatch) return hcMatch[1];
                // PRINK ribbon
                if (normalized.startsWith('PRINK')) return 'PRINK';
                // PR laser toner — strip color/suffix
                const prMatch = normalized.match(/^(PR\d{4})/i);
                if (prMatch) return prMatch[1];
                // LEB maintenance box
                const lebMatch = normalized.match(/^(LEB\d{5,6})/i);
                if (lebMatch) return lebMatch[1];
                // HL printer model (e.g., HLL5210) — normalize to HL-L series
                const hlMatch = normalized.match(/^(HLL?\d{4,5})/i);
                if (hlMatch) return hlMatch[1];
                return null;
            }
            // For Canon: PG/CL/PGI/CLI/BCI/GI/PFI (ink), CART (toner), FX (fax), EP, NPG, TG, GPR, T, LK, NB, MC, WT
            else if (brand === 'canon') {
                // ICPGI prefix (internal code for ink cartridge packs) → strip IC prefix
                const icpgiMatch = normalized.match(/^ICPGI(\d{1,4}(?:X{1,3}L)?)/i);
                if (icpgiMatch) return 'PGI' + icpgiMatch[1];
                // RP series (photo paper/ink combo packs)
                const rpMatch = normalized.match(/^(RP\d{2,3})/i);
                if (rpMatch) return rpMatch[1];
                // Ink: PG, CL, PGI, CLI, BCI, GI, PFI — support single-digit and XXL
                const inkMatch = normalized.match(/^((?:PGI?|CLI?|BCI|GI|PFI)\d{1,4}(?:X{1,3}L)?)/i);
                if (inkMatch) return inkMatch[1];
                // Toner/drum: CART + number (strip color/HY suffixes, keep II)
                const cartMatch = normalized.match(/^(CART\d{3}(?:II)?)/i);
                if (cartMatch) return cartMatch[1];
                // FX fax series
                const fxMatch = normalized.match(/^(FX\d{1,2})/i);
                if (fxMatch) return fxMatch[1];
                // EP series
                const epMatch = normalized.match(/^(EP\d{2,3})/i);
                if (epMatch) return epMatch[1];
                // NPG series (strip color suffix)
                const npgMatch = normalized.match(/^(NPG\d{2,3})/i);
                if (npgMatch) return npgMatch[1];
                // TG/GPR series (strip color suffix)
                const tgMatch = normalized.match(/^(TG\d{2,3})/i);
                if (tgMatch) return tgMatch[1];
                const gprMatch = normalized.match(/^(GPR\d{2,3})/i);
                if (gprMatch) return gprMatch[1];
                // T series toner (T10, T12)
                const tMatch = normalized.match(/^(T\d{2})/i);
                if (tMatch) return tMatch[1];
                // LK, NB, MC, WT series
                const miscMatch = normalized.match(/^(LK\d{2,3}|NBCP\d[A-Z]*|MCG\d{2}|WT[A-Z]\d)/i);
                if (miscMatch) return miscMatch[1];
                // OEM alphanumeric part numbers (e.g., 3ED49A)
                const oemMatch = normalized.match(/^(\d[A-Z]{2}\d{2}[A-Z])/i);
                if (oemMatch) return oemMatch[1];
                return null;
            }
            // For Epson: T series, ERC ribbons, N-suffix codes
            else if (brand === 'epson') {
                // IET value pack codes → strip IET prefix, normalize to T-series
                const ietMatch = normalized.match(/^IET(\d{3,4}(?:X{1,3}L)?)/i);
                if (ietMatch) return 'T' + ietMatch[1];
                const tMatch = normalized.match(/^(T\d{2,4}(?:X{1,3}L)?)/i);
                if (tMatch) return tMatch[1];
                // C13T OEM codes — extract base T-series (C13T306696 → T306)
                const c13Match = normalized.match(/^C13T(\d{2,4})/i);
                if (c13Match) return 'T' + c13Match[1].substring(0, 3);
                const ercMatch = normalized.match(/^(ERC\d{2,3})/i);
                if (ercMatch) return ercMatch[1];
                // S-series maintenance codes (e.g., S2100)
                const sMatch = normalized.match(/^(S\d{4,5})/i);
                if (sMatch) return sMatch[1];
                // N-suffix codes (e.g., 73N, 81N)
                const nMatch = normalized.match(/^(\d{2,3}N)/i);
                if (nMatch) return nMatch[1];
                // Numeric+suffix codes (e.g., 26ML, 46S, 50ML, 80ML, 812XXL)
                const numSuffixMatch = normalized.match(/^(\d{2,3}(?:ML|XXL|XL|S))/i);
                if (numSuffixMatch) return numSuffixMatch[1];
                // Numeric codes (e.g., 502, 522, 277, 288)
                const numMatch = normalized.match(/^(\d{2,5})(?:XL)?/i);
                if (numMatch) return numMatch[1];
                return null;
            }
            // For HP: numeric codes, part number codes (CE, CF, CC, W, Q, C series), alphanumeric large format
            else if (brand === 'hp') {
                // Internal HP prefix codes (IHP564, HI712) → strip prefix, keep number
                const ihpMatch = normalized.match(/^(?:IHP|HI)(\d{2,4})/i);
                if (ihpMatch) return ihpMatch[1];
                // Numeric codes like 05, 119, 143 (strip letter/XL suffix)
                const numMatch = normalized.match(/^(\d{2,3})(?:X{1,3}L)?[A-Z]?/i);
                if (numMatch) return numMatch[1];
                // Part number codes (CB459A, CE505A, CF226X, CC530A, W2090A, Q3984A, C4096A)
                const partMatch = normalized.match(/^(C[A-Z]?\d{3,4}|W\d{3,4}|Q\d{3,4})[A-Z]{0,2}/i);
                if (partMatch) return partMatch[1];
                // Alphanumeric large format codes (P2V68A, L0R08A)
                const alphaMatch = normalized.match(/^([A-Z]\d[A-Z]\d{2})/i);
                if (alphaMatch) return alphaMatch[1];
                // Digit-starting alphanumeric codes (3WX35A, 3ED50A)
                const digitAlphaMatch = normalized.match(/^(\d[A-Z]{1,2}\d{2})/i);
                if (digitAlphaMatch) return digitAlphaMatch[1];
                return null;
            }
            // For Samsung: MLT-D/R/W, CLT-C/K/M/Y/W/R/P, printer models (ML, CLP, CLX, SCX, SL)
            else if (brand === 'samsung') {
                // Internal Samsung prefix (IS365 → CLT365)
                const isMatch = normalized.match(/^IS(\d{3})/i);
                if (isMatch) return 'CLT' + isMatch[1];
                // MLT/CLT toner codes — strip suffix letter (S/L/C etc.)
                const samsungMatch = normalized.match(/^((?:MLT[DRW]|CLT[CKMYWRP])\d{3})/i);
                if (samsungMatch) return samsungMatch[1];
                // Samsung printer model codes as fallback (ML1660, CLP360, CLX3305, etc.)
                const modelMatch = normalized.match(/^((?:ML|CLP|CLX|SCX|SL[MC]?)\d{3,5})/i);
                if (modelMatch) return modelMatch[1];
                return null;
            }
            // For Lexmark: 7-char alphanumeric codes (diverse formats)
            else if (brand === 'lexmark') {
                // Internal Lexmark prefix (LX203H → keep as LX203)
                const lxMatch = normalized.match(/^(LX\d{3,4})/i);
                if (lxMatch) return lxMatch[1];
                // 5-digit + 2-letter OEM codes: 12017SR, 24017SR, 64017HR, 64080HW
                const oemMatch = normalized.match(/^(\d{5}[A-Z]{2})/i);
                if (oemMatch) return oemMatch[1];
                // Numeric-start 7-char codes: 20N3HC0, 50F3000, 71C1HC0, 78C6UCE, etc.
                const numMatch = normalized.match(/^(\d{2}[A-Z][A-Z0-9]{4,5})/i);
                if (numMatch) return numMatch[1];
                // Letter-prefix codes: C540H1CG, C236HK0, X203A11G, B226H00, E250A11P, T650A11P, W850H21G
                const letterMatch = normalized.match(/^([CBXETW]\d{2,4}[A-Z0-9]{2,5})/i);
                if (letterMatch) return letterMatch[1];
                return null;
            }
            // For OKI: B/C/MC model codes — strip DN suffix
            else if (brand === 'oki') {
                // Internal OKI prefix (IOC301 → C301, O301 → C301)
                const ioMatch = normalized.match(/^(?:IOC|O)(\d{3,4})/i);
                if (ioMatch) return 'C' + ioMatch[1];
                // Model codes — strip letter suffixes (C711N → C711)
                const okiMatch = normalized.match(/^([BCM]{1,2}\d{3,4})/i);
                if (okiMatch) return okiMatch[1];
                // 8-digit OEM part numbers (42126676, 43487728)
                const oemMatch = normalized.match(/^(\d{7,8})/);
                if (oemMatch) return oemMatch[1];
                return null;
            }
            // For Fuji Xerox: CT, CWAA, Xerox numeric codes (106R, 108R), E/EC/EL prefix
            else if (brand === 'fuji-xerox') {
                // Internal Xerox prefix (IX105 → CT105, XCP225 → CT225)
                const ixMatch = normalized.match(/^(?:IX|XCP)(\d{3})/i);
                if (ixMatch) return 'CT' + ixMatch[1];
                const ctMatch = normalized.match(/^(CT\d{6})/i);
                if (ctMatch) return ctMatch[1];
                const cwaaMatch = normalized.match(/^(CWAA\d{4})/i);
                if (cwaaMatch) return cwaaMatch[1];
                // Xerox numeric codes: 106R01160, 108R00645, 013R00623, 604K91170
                const xeroxMatch = normalized.match(/^(\d{3}[A-Z]\d{5})/);
                if (xeroxMatch) return xeroxMatch[1];
                // E/EC/EL prefix codes: E3300067, EC101791, EL300637
                const eMatch = normalized.match(/^(E[CL]?\d{5,7})/i);
                if (eMatch) return eMatch[1];
                return null;
            }
            // For Kyocera: TK (strip color suffix), DK, WT
            else if (brand === 'kyocera') {
                // Internal Kyocera prefix (IKTK5144 → TK5144)
                const ikMatch = normalized.match(/^IKTK(\d{3,4})/i);
                if (ikMatch) return 'TK' + ikMatch[1];
                const tkMatch = normalized.match(/^(TK\d{3,4})/i);
                if (tkMatch) return tkMatch[1];
                const dkMatch = normalized.match(/^(DK\d{3,4})/i);
                if (dkMatch) return dkMatch[1];
                const wtMatch = normalized.match(/^(WT\d{3,4})/i);
                if (wtMatch) return wtMatch[1];
                return null;
            }
            // For other brands, try to extract a valid-looking code
            else {
                const genericMatch = normalized.match(/^([A-Z]{1,4}\d{1,6}(?:XL)?)/i);
                if (genericMatch) {
                    return genericMatch[1];
                }
            }

            return null; // Reject unrecognized codes
        },

        renderProductCodes(codes) {
            const grid = this.elements.codesGrid;
            grid.innerHTML = '';

            codes.forEach(({ code, count, products }) => {
                // A real LINK, not a <button> (ERR-286). The backend shipped
                // sitemap-series.xml on 2026-09-21 — 535 `?brand=&code=` URLs,
                // "chip pages are safe to link now" — and a crawler cannot
                // follow a button. The href is the two-param canonical (brand +
                // code, category dropped: see the canonical block below and
                // ERR-270), so the link, the sitemap and <link rel=canonical>
                // name ONE URL. A plain click still navigates in place; a
                // modified click (new tab) is left to the browser.
                const box = document.createElement('a');
                box.className = 'drilldown-box drilldown-box--code';
                box.dataset.code = code;
                box.href = this.codeChipHref(code);
                // ERR-216 — escape the label. `code` is backend-controlled text
                // interpolated into innerHTML; the house rule is that every
                // dynamic value goes through Security, with no exceptions
                // earned by "it's only a product code". Reference `Security`
                // directly — it is a bare const, NOT on window (ERR-167), so a
                // `window.Security?.` guard here would be an off switch.
                const label = (this.state.category === 'paper')
                    ? this.formatPaperCodeLabel(code)
                    : String(code).replace(/-/g, '');
                // An absent count used to render "undefined product", and a
                // zero rendered "0 product". Neither is a number the customer
                // should be shown; say nothing rather than say something false.
                const n = Number(count);
                const countText = Number.isFinite(n) && n > 0
                    ? `${n} product${n === 1 ? '' : 's'}`
                    : '';
                box.innerHTML = `
                    <span class="drilldown-box__code">${Security.escapeHtml(label)}</span>
                    ${countText ? `<span class="drilldown-box__count">${Security.escapeHtml(countText)}</span>` : ''}
                `;
                box.addEventListener('click', (e) => {
                    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
                    e.preventDefault();
                    this.navigateTo('products', { code });
                });
                grid.appendChild(box);
            });
        },

        /**
         * The chip's crawlable URL. Brand + code is the canonical chip page
         * (sitemap-series.xml lists exactly that shape); a codes view reached
         * without a brand keeps its category instead, so the link still lands
         * on the same filter the click does.
         */
        codeChipHref(code) {
            const q = new URLSearchParams();
            if (this.state.brand) q.set('brand', this.state.brand);
            else if (this.state.category) q.set('category', this.state.category);
            q.set('code', code);
            return `/shop?${q.toString()}`;
        },

        // Lookup the raw yield aliases (e.g. ['604', '604XL']) that collapsed
        // into the given consolidated chip code. Returns null when no chip
        // cache is populated yet — caller falls back to a single-code request.
        // ERR-216 — the stem the BACKEND stamped on these rows, when the code
        // the visitor asked for is no longer one of them.
        //
        // WHY THIS IS NOT A CLIENT-SIDE MAPPING. The backend hand-off asked,
        // correctly, that the frontend not reimplement its collapse — a second
        // implementation drifts, and theirs has refusal cases (Lexmark `200` is
        // an inkjet series and must never resolve to CS431 toner). So this does
        // not derive anything. It READS `series_codes` off the rows the backend
        // just returned and asks one question: "is the code I requested still a
        // member of this family?" The answer comes entirely from backend data.
        //
        // IT IS SELF-DISABLING, in four separate ways:
        //   1. any returned row still carrying the requested code → null
        //      (this is what makes OKI `?code=711` a no-op: its rows carry
        //      ['C710','711'], so 711 is still a member);
        //   2. any row with no series_codes at all → null (we cannot prove it);
        //   3. no single stem shared by EVERY row → null (ambiguous);
        //   4. brands the backend never touched → the code is always a member,
        //      so branch 1 fires and nothing happens.
        // Measured 2026-09-06: fires for Lexmark `20N3HK0`→`20`; no-ops for OKI
        // `711`, OKI `332DN`, and every Canon/HP/Epson/Brother code.
        _backendStemFor(products, requestedCode) {
            const norm = (v) => (typeof window !== 'undefined' && window.SeriesCodes)
                ? window.SeriesCodes.normalize(v)
                : String(v || '').trim().toUpperCase().replace(/[\s-]/g, '');
            const want = norm(requestedCode);
            if (!want || !Array.isArray(products) || products.length === 0) return null;

            const sets = [];
            for (const p of products) {
                const codes = (Array.isArray(p && p.series_codes) ? p.series_codes : [])
                    .map(norm).filter(Boolean);
                if (!codes.length) return null;        // (2) cannot prove anything
                if (codes.includes(want)) return null; // (1) still a member — leave it alone
                sets.push(new Set(codes));
            }
            let shared = [...sets[0]];
            for (let i = 1; i < sets.length; i++) shared = shared.filter(c => sets[i].has(c));
            if (shared.length !== 1) {                 // (3) ambiguous — say so, change nothing
                DebugLog.warn(
                    `[Shop._backendStemFor] "${want}" is not a member of the returned rows, but they ` +
                    `share ${shared.length} stems (${shared.join(', ') || 'none'}) — leaving the URL alone`);
                return null;
            }
            return shared[0];
        },

        _codeAliasesFor(collapsedCode) {
            if (!collapsedCode) return null;
            const target = String(collapsedCode).trim().toUpperCase();
            const categoryId = this.state.category;
            const typeKey = this.state.type || 'all';
            const cacheKey = `${this.state.brand}-${categoryId}-${typeKey}-codes-v9-final`;
            const cached = this.cache.products[cacheKey];
            if (!Array.isArray(cached)) return null;
            const entry = cached.find(c => c && c.code && String(c.code).toUpperCase() === target);
            if (!entry || !Array.isArray(entry.aliases) || entry.aliases.length === 0) return null;
            return entry.aliases.slice();
        },

        async loadProducts(navVersion) {
            // ERR-368 — a code-less products level with category=receipt is the roll listing.
            if (this.state.category === 'receipt' && !this.state.code) return this.loadReceiptRolls(navVersion);
            this.showLoading(true);

            try {
                const code = this.state.code;
                const categoryId = this.state.category;
                const typeKey = this.state.type || 'all';

                // ERR-301 — the ad's intent: the requested yield code is fetched
                // alongside the family, and a pack filter changes the ANSWER, so
                // it is part of the cache key and bypasses the chip cache (which
                // holds the whole family).
                const intent = this._freshIntent();
                const packFilter = intent && intent.pack ? intent.pack : null;
                // Series-page source filter handoff (2026-10-08): the ad's
                // `source` goes on EVERY /api/shop request this level makes —
                // the requested code, the family code and the stem reload.
                // Until then only the client-side split below honoured it, so
                // the page fetched both versions and an unfiltered edge entry
                // answered a filtered ad. `state.type` is already validated
                // (_sourceFilterFrom); typeKey keeps it in the cache key.
                const sourceFilter = this.state.type || null;

                // Per-code product cache key
                const productCacheKey = `${this.state.brand}-${categoryId}-${typeKey}-products-${code}${packFilter ? `-pack-${packFilter}` : ''}`;

                let mergedProducts = this.cache.products[productCacheKey] || [];
                let adoptedCategory = false;   // ERR-384 — set by _adoptPartnerCategory

                // ERR-266 — "we could not ask" is a THIRD state, distinct from both
                // "here are the products" and "there are none". This is the same rule
                // the chip grid one level up already follows (:2087-2092), which
                // ERR-264 established and this level was simply left out of: every
                // failure shape below used to fall through to
                // showEmpty('No products found for this code.') and tell the shopper
                // the shelf was bare while the catalogue was perfectly healthy.
                //
                // `unavailableCode` carries WHICH failure, because RATE_LIMITED needs
                // different copy from a 5xx — see the render decision at the bottom.
                let productsUnavailable = false;
                let unavailableCode = null;

                if (mergedProducts.length === 0 && !packFilter) {
                    // Try the codes cache, newest first
                    // (v9 Jul 2026 truncated-code repair, v8 series_codes-only extractor,
                    //  v7 yield-collapse, v6 specialty collapse, v5 /api/shop legacy).
                    const codesCacheKey9 = `${this.state.brand}-${categoryId}-${typeKey}-codes-v9-final`;
                    const codesCacheKey7 = `${this.state.brand}-${categoryId}-${typeKey}-codes-v7-final`;
                    const codesCacheKey6 = `${this.state.brand}-${categoryId}-${typeKey}-codes-v6-final`;
                    const codesCacheKey5 = `${this.state.brand}-${categoryId}-${typeKey}-codes-v5-final`;
                    const codesCacheKey4 = `${this.state.brand}-${categoryId}-${typeKey}-codes-v4-final`;

                    for (const cacheKey of [codesCacheKey9, codesCacheKey7, codesCacheKey6, codesCacheKey5, codesCacheKey4]) {
                        if (this.cache.products[cacheKey]) {
                            const codeEntry = this.cache.products[cacheKey].find(c => c.code === code);
                            if (codeEntry?.products) {
                                mergedProducts = codeEntry.products;
                                break;
                            }
                        }
                    }
                }

                // If still no products, fetch via /api/shop or legacy.
                //
                // Yield-variant fan-out: a chip's `aliases` list contains
                // every raw code that collapsed into it (e.g. chip "604"
                // → aliases ['604', '604XL']). The /api/shop?code=X filter
                // is strict — series_codes must contain X exactly — so to
                // populate the consolidated tile we issue one request per
                // alias in parallel. Falls back to a single request with
                // the bare collapsed code when the chip cache hasn't been
                // populated yet (deep-link / hard refresh path).
                if (mergedProducts.length === 0) {
                    if (this._shopEndpointAvailable) {
                        const loadCategoryConfig = this.categories.find(c => c.id === this.state.category);
                        const loadApiCategory = loadCategoryConfig?.apiCategory || this.state.category;

                        const aliases = (this._codeAliasesFor(code) || [code]).slice();
                        // ERR-301: the code the ad asked for goes FIRST and goes
                        // UNCHANGED (code=288XL), next to the family code — on a
                        // cold deep link the chip cache is empty and only the
                        // collapsed code used to be sent.
                        if (intent && intent.requested && !aliases.includes(intent.requested)) aliases.unshift(intent.requested);
                        // ?code= asks the OWN category only — since backend 5c8b73b
                        // that listing already holds the paired drums/toners (ERR-384).
                        const requests = aliases.map(alias => ({ alias, category: loadApiCategory }));
                        const responses = await Promise.all(requests.map(({ alias, category }) =>
                            API.getShopData({
                                brand: this.state.brand,
                                category,
                                code: alias,
                                limit: 200,
                                ...(packFilter ? { pack: packFilter } : {}),
                                ...(sourceFilter ? { source: sourceFilter } : {})
                            // ERR-266 — a throw is a FAILED ASK, not an empty shelf.
                            // This used to be `.catch(() => null)`, which erased the
                            // difference. api.js throws for a non-JSON 5xx (:326-343),
                            // for a network drop or the 15s timeout, and for
                            // RATE_LIMITED (:128-132) — and that last one an admin
                            // meets routinely, because /api/admin/catalog/* is served
                            // `private, no-store` and so spends the shared 100-per-60s
                            // origin budget on EVERY read, where a shopper rides an
                            // edge HIT that costs nothing.
                            }).catch((err) => ({
                                ok: false,
                                code: (err && err.code) || 'FETCH_FAILED',
                            }))
                        ));
                        if (navVersion !== undefined && this.navigationVersion !== navVersion) return;

                        const seenIds = new Set();
                        for (const response of responses) {
                            if (response && response.ok && response.data?.products) {
                                for (const p of response.data.products) {
                                    const key = (p && (p.id || p.sku)) || null;
                                    if (key == null || seenIds.has(key)) continue;
                                    seenIds.add(key);
                                    mergedProducts.push(p);
                                }
                            } else if (this._isCatalogueFailure(response)) {
                                // A RESOLVED {ok:false} envelope lands here too — it
                                // used to be discarded by the `response.ok` test above
                                // without leaving a trace, which is exactly how the
                                // commonest backend failure of all became "no products".
                                productsUnavailable = true;
                                if (!unavailableCode) unavailableCode = response && response.code;
                            }
                        }

                        // ERR-384 — an old tile link lists nothing here now: the
                        // backend stopped filing drum codes on toners (5c8b73b), so
                        // `?category=toner&code=DR2415` is empty. Move the visitor to
                        // the category whose tile that code IS, instead of a dead end.
                        if (!mergedProducts.length && !productsUnavailable) {
                            const adopted = await this._adoptPartnerCategory(aliases, { packFilter, sourceFilter });
                            if (navVersion !== undefined && this.navigationVersion !== navVersion) return;
                            if (adopted) {
                                adoptedCategory = true;
                                mergedProducts.push(...adopted);
                            }
                        }
                    }

                    // Legacy fallback: trigger loadProductCodes to populate cache
                    if (mergedProducts.length === 0) {
                        await this.loadProductCodes(navVersion);
                        // ERR-266 — DO NOT PAINT OVER AN ERROR SOMEONE ELSE RAISED.
                        // ERR-264 taught loadProductCodes to put up a retryable error
                        // pane when its walk failed; this function then ran on to
                        // showEmpty() at the bottom, which hides that pane (:1248) —
                        // so the fix was defeated on precisely this route. Adopting
                        // its verdict keeps ONE owner of the final pane: the decision
                        // below. Asked of the DOM rather than a flag, for the reason
                        // _hasRenderedCatalogue() documents at :1264-1270.
                        if (this._errorPaneShowing()) productsUnavailable = true;
                        this.elements.levelCodes.hidden = true;
                        if (navVersion !== undefined && this.navigationVersion !== navVersion) return;

                        const codesCacheKey9 = `${this.state.brand}-${categoryId}-${typeKey}-codes-v9-final`;
                        const codesCacheKey7 = `${this.state.brand}-${categoryId}-${typeKey}-codes-v7-final`;
                        const codesCacheKey6 = `${this.state.brand}-${categoryId}-${typeKey}-codes-v6-final`;
                        const codesCacheKey5 = `${this.state.brand}-${categoryId}-${typeKey}-codes-v5-final`;
                        const codesCacheKey4 = `${this.state.brand}-${categoryId}-${typeKey}-codes-v4-final`;
                        for (const cacheKey of [codesCacheKey9, codesCacheKey7, codesCacheKey6, codesCacheKey5, codesCacheKey4]) {
                            if (this.cache.products[cacheKey]) {
                                const codeEntry = this.cache.products[cacheKey].find(c => c.code === code);
                                if (codeEntry?.products) {
                                    mergedProducts = codeEntry.products;
                                    break;
                                }
                            }
                        }
                    }

                    // Cache the fetched products for this code.
                    //
                    // ERR-266 — NEVER MEMOISE AN OUTAGE, same rule as :2306. The
                    // length test alone is not enough: with a yield-variant fan-out
                    // one alias can answer while another 429s, and caching that
                    // partial set under `productCacheKey` would freeze a 27-second
                    // rate-limit window into the answer for the rest of the session.
                    // The partial set still RENDERS — fail-soft — it just never
                    // becomes what the next navigation reads.
                    // An adopted category is a redirect, not this key's answer: cached
                    // under the OLD category it would paint drums under a toner heading
                    // on the next visit, skipping the adopt.
                    if (adoptedCategory) {
                        // Not cached: see the comment above — a redirect, not an answer.
                    } else if (mergedProducts.length > 0 && !productsUnavailable) {
                        this.cache.products[productCacheKey] = mergedProducts;
                    } else if (mergedProducts.length > 0) {
                        // Partial-ness belongs in the STATE, not only in a log line
                        // — the rule ERR-063/068/073/075/076/149/150 keeps re-teaching.
                        // `_chipsDegraded` is the same flag one level up (:2400).
                        this._productsDegraded = true;
                        DebugLog.error(
                            `[Shop.loadProducts] PARTIAL result for code=${code} ` +
                            `(brand=${this.state.brand}): showing ${mergedProducts.length} row(s) from the ` +
                            `aliases that answered, but at least one failed (${unavailableCode || 'unknown'}). ` +
                            'Nothing was cached, so a retry can succeed.');
                    }
                }

                // Check if navigation changed before rendering
                if (navVersion !== undefined && this.navigationVersion !== navVersion) return;

                // ERR-216 — a link written before the Sep 2026 Lexmark/OKI
                // collapse names a code that is no longer a family. It still
                // resolves (the backend collapses the input), but to a SUBSET:
                // measured live, `?code=20N3HK0` returns 3 products where the
                // `20` chip the grid now shows returns 18 — and the breadcrumb,
                // <title> and canonical all kept saying "20N3HK0", a code that
                // appears nowhere in the grid the visitor is looking at.
                //
                // Adopt the stem the backend put on the rows, then re-fetch the
                // whole family so the page shows what the chip would have shown.
                // updateBreadcrumb / updateTitle / updateSEO run after this in
                // navigateTo(), so they pick up the new state.code for free.
                if (this.state.code && mergedProducts.length) {
                    const stem = this._backendStemFor(mergedProducts, this.state.code);
                    if (stem) {
                        const was = this.state.code;
                        DebugLog.warn(
                            `[Shop.loadProducts] "${was}" is a retired code — the rows it returned are ` +
                            `filed under "${stem}". Adopting the backend's stem and reloading the family.`);
                        this.state.code = stem;

                        const stemCategoryConfig = this.categories.find(c => c.id === this.state.category);
                        const stemApiCategory = stemCategoryConfig?.apiCategory || this.state.category;
                        const stemRes = await API.getShopData({
                            brand: this.state.brand,
                            category: stemApiCategory,
                            code: stem,
                            limit: 200,
                            ...(packFilter ? { pack: packFilter } : {}),
                            ...(sourceFilter ? { source: sourceFilter } : {})
                        }).catch(() => null);
                        if (navVersion !== undefined && this.navigationVersion !== navVersion) return;

                        if (stemRes && stemRes.ok && Array.isArray(stemRes.data?.products) && stemRes.data.products.length) {
                            mergedProducts = stemRes.data.products;
                            this.cache.products[`${this.state.brand}-${categoryId}-${typeKey}-products-${stem}${packFilter ? `-pack-${packFilter}` : ''}`] = mergedProducts;
                        } else {
                            // Fail-soft, but not silent: we keep the narrower set
                            // we already have rather than blanking the page, and
                            // the URL still becomes the stem so the label matches
                            // the grid. Partial-ness goes in the log AND the flag.
                            this._codeStemReloadFailed = true;
                            DebugLog.warn(
                                `[Shop.loadProducts] adopted "${stem}" but could not reload the full family — ` +
                                `showing the ${mergedProducts.length} row(s) "${was}" returned.`);
                        }

                        // replaceState, not pushState: this is a correction of
                        // the address the visitor arrived on, not a navigation.
                        // Back must return to where they came from, not to the
                        // retired code we just rewrote.
                        const fixed = new URLSearchParams(window.location.search);
                        fixed.set('code', stem);
                        history.replaceState(history.state, '',
                            `${window.location.pathname}?${fixed.toString()}${window.location.hash}`);
                    }
                }

                // Separate genuine and compatible — trust the API's source field
                // (search audit, 2026-05-03; the previous name-substring fallback
                // was for legacy data that no longer exists).
                const isCompatibleProduct = (product) => product.source === 'compatible';

                let genuine = mergedProducts.filter(p => !isCompatibleProduct(p));
                let compatible = mergedProducts.filter(p => isCompatibleProduct(p));

                // Apply type filter if specified (from URL parameter)
                if (this.state.type === 'genuine') {
                    compatible = []; // Hide compatible products
                } else if (this.state.type === 'compatible') {
                    genuine = []; // Hide genuine products
                }

                // Extract and display product info (yield) and fetch compatible printers
                await this.displayProductInfo(mergedProducts);

                // Check if navigation changed before rendering
                if (navVersion !== undefined && this.navigationVersion !== navVersion) return;

                this.renderProducts(compatible, this.elements.compatibleProducts, this.elements.compatibleSection, true);
                this.renderProducts(genuine, this.elements.genuineProducts, this.elements.genuineSection, false);
                this._renderGuideLink(compatible.concat(genuine));

                if (genuine.length === 0 && compatible.length === 0) {
                    // ERR-266 — an empty screen that came from a failed fetch is an
                    // ERROR, not an answer. Same decision as the chip grid at :2419
                    // and the printer level at :3246, which both already got this
                    // right; the code level was the one that never did.
                    if (productsUnavailable) {
                        this.showError(
                            unavailableCode === 'RATE_LIMITED'
                                ? "We're handling a lot of requests right now. Please wait a moment and try again."
                                : "We couldn't load products for this code. The server may be warming up — please try again.",
                            (v) => this.loadProducts(v)
                        );
                    } else {
                        // The positive control this branch exists for: a code that
                        // genuinely has no rows must still say so, in these words.
                        this.showEmpty('No products found for this code.');
                    }
                } else {
                    this.elements.levelProducts.hidden = false;
                }
            } catch (error) {
                DebugLog.error('Failed to load products:', error);
                // Check if navigation changed
                if (navVersion !== undefined && this.navigationVersion !== navVersion) return;
                this.showError(
                    "We couldn't load products for this code. The server may be warming up — please try again.",
                    (v) => this.loadProducts(v)
                );
            }

            this.showLoading(false);
        },

        /**
         * ERR-368 — the receipt-roll category (backend handoff 2026-10-23).
         * True on /shop?category=receipt, /shop?brand=okin&category=receipt and
         * /receipt-rolls; never once a search, printer or code narrows the page.
         */
        _isReceiptListing() {
            return this.state.category === 'receipt' && this.state.level === 'products'
                && !this.state.code && !this.state.search && !this.state.printer && !this.state.printerModel;
        },

        /** The h1 the prerender serves for the roll category — byte-identical (cloaking check). */
        RECEIPT_H1: 'Receipt Rolls NZ — Buy Online at InkCartridges.co.nz',

        /**
         * ERR-368 — every receipt roll in ONE request, in the backend's order.
         *
         * `/api/products?category=receipt` needs no brand (handoff option A), so
         * there is no one-tile Okin picker and no empty chip row. Rows render
         * into the compatible column because that is where `source` puts them;
         * `_syncSourceColumns` hides that column's COMPATIBLE badge here.
         * A page that holds fewer rows than `meta.total` says so on screen.
         */
        async loadReceiptRolls(navVersion) {
            this.showLoading(true);
            const stale = () => navVersion !== undefined && this.navigationVersion !== navVersion;
            const fail = () => this.showError(
                "We couldn't load receipt rolls. The server may be warming up — please try again.",
                (v) => this.loadReceiptRolls(v)
            );
            const note = typeof document !== 'undefined' ? document.getElementById('receipt-rolls-partial') : null;
            if (note) note.hidden = true;
            try {
                const response = await API.getProducts({ category: 'receipt', limit: 100 });
                if (stale()) return;
                const rows = response && response.ok && Array.isArray(response.data) ? response.data
                    : (response && response.ok && Array.isArray(response.data?.products) ? response.data.products : null);
                if (!rows) {
                    fail();
                } else if (rows.length === 0) {
                    this.showEmpty('No receipt rolls are available right now.');
                } else {
                    const total = Number(response.meta && response.meta.total);
                    if (Number.isFinite(total) && total > rows.length) {
                        DebugLog.warn(`[Shop.loadReceiptRolls] PARTIAL: ${rows.length} of ${total} rolls loaded`);
                        if (note) {
                            note.textContent = `Showing ${rows.length} of ${total} receipt rolls.`;
                            note.hidden = false;
                        }
                    }
                    this.elements.compatibleTitleText.textContent = sectionTitleText('Receipt Rolls');
                    this.elements.genuineTitleText.textContent = sectionTitleText('Receipt Rolls');
                    // The type filter is hidden on this page, but a pasted
                    // ?source=genuine must not leave the shopper with nothing:
                    // every roll renders whatever the address bar says.
                    this.renderProducts(rows, this.elements.compatibleProducts, this.elements.compatibleSection, true);
                    this.renderProducts([], this.elements.genuineProducts, this.elements.genuineSection, false);
                    this.elements.levelProducts.hidden = false;
                }
            } catch (error) {
                DebugLog.error('Failed to load receipt rolls:', error);
                if (stale()) return;
                fail();
            }
            this.showLoading(false);
        },

        // Load products compatible with a specific printer
        async loadPrinterProducts(navVersion) {
            this.showLoading(true);

            // Backend returns 404 NOT_FOUND for unknown/retired printer slugs
            // (thrown by API layer), and 400 VALIDATION_FAILED for slugs that
            // don't match the backend's allowed-character regex (returned
            // as { ok:false, code:'VALIDATION_FAILED' }). Both mean "this
            // slug isn't a real printer" — redirect to /shop rather than
            // showing a "Failed to load" error so stale sitemap entries
            // and old crawler URLs never look like a broken page.
            const isPrinterNotFound = (err) => /printer (?:model )?not found|NOT_FOUND/i.test(err && err.message || '');
            const isBadPrinterSlug = (resp) => resp && resp.ok === false && (resp.code === 'NOT_FOUND' || resp.code === 'VALIDATION_FAILED');

            try {
                // Fetch compatible products for the printer slug.
                // The backend lives on Render and can cold-start: the first call
                // may 5xx or time out. Retry once after a short delay before
                // surfacing a "Failed to load products" error to the user.
                let response;
                try {
                    response = await API.getProductsByPrinter(this.state.printer);
                } catch (firstErr) {
                    if (navVersion !== undefined && this.navigationVersion !== navVersion) return;
                    if (isPrinterNotFound(firstErr)) {
                        window.location.replace('/shop');
                        return;
                    }
                    await new Promise(r => setTimeout(r, 800));
                    response = await API.getProductsByPrinter(this.state.printer);
                }

                // Check if navigation changed during fetch
                if (navVersion !== undefined && this.navigationVersion !== navVersion) return;

                if (isBadPrinterSlug(response)) {
                    window.location.replace('/shop');
                    return;
                }

                if (response.ok && response.data) {
                    const printerData = response.data.printer;
                    // ERR-361 — a retired duplicate slug (brother-dpc-1510) 301s
                    // to its real row and the fetch follows it silently; the
                    // body names the real slug. Adopt it BEFORE the breadcrumb,
                    // title and canonical read state.printer, and fix the bar.
                    this._adoptPrinterSlug(printerData && printerData.slug);
                    // API returns 'products' array (per product_pages.md documentation)
                    const products = response.data.products || response.data.compatible_products || [];

                    // Store printer name for display
                    // Named once, here, so the breadcrumb, the H1 fallback and the
                    // section headings all print the name the backend's page prints
                    // ("Brother HL-L2375DW", not "Brother HL L2375DW"): the printer
                    // object's own display_name (BF-093/094), else the raw name.
                    const rawPrinterName = printerData?.full_name || this.state.printer;
                    this.state.printerName = (typeof PrinterName !== 'undefined' && printerData && PrinterName.of(printerData))
                        || rawPrinterName;
                    this.updateBreadcrumb();
                    this.updateTitle();

                    // Trust product.source — backend canonical field (search audit, 2026-05-03).
                    const isCompatibleProduct = (product) => product.source === 'compatible';

                    let genuine = products.filter(p => !isCompatibleProduct(p));
                    let compatible = products.filter(p => isCompatibleProduct(p));

                    // Apply type filter if specified (from URL parameter)
                    if (this.state.type === 'genuine') {
                        compatible = []; // Hide compatible products
                    } else if (this.state.type === 'compatible') {
                        genuine = []; // Hide genuine products
                    }

                    // The badge carries the source word (displayProductInfo): "Compatible
                    // cartridges for Brother HL-L2375DW", never "… Compatible Products".
                    const printerDisplayName = this.state.printerName || '';
                    const forPrinter = sectionTitleText(printerDisplayName ? `cartridges for ${printerDisplayName}` : 'cartridges');
                    this.elements.compatibleTitleText.textContent = forPrinter;
                    this.elements.genuineTitleText.textContent = forPrinter;

                    // Item 42.3 (ERR-372): what the printer page lists, for the SPA's
                    // fallback meta description (SeoMeta mirrors the backend's
                    // buildPrinterPageMeta from it).
                    const listed = compatible.concat(genuine);
                    const cats = new Set(listed.map((p) => String((p.category && (p.category.slug || p.category)) || p.product_type || '').toLowerCase()));
                    this._printerListing = {
                        count: listed.length,
                        sources: [...new Set(listed.map((p) => (p.source === 'compatible' ? 'compatible' : 'genuine')))],
                        noun: [...cats].every((c) => /ink/.test(c)) ? 'ink' : [...cats].every((c) => /toner/.test(c)) ? 'toner' : '',
                    };

                    // Render compatible first, then genuine
                    this.renderProducts(compatible, this.elements.compatibleProducts, this.elements.compatibleSection, true);
                    this.renderProducts(genuine, this.elements.genuineProducts, this.elements.genuineSection, false);
                    this._renderGuideLink(compatible.concat(genuine));

                    if (genuine.length === 0 && compatible.length === 0) {
                        this.showEmpty('No compatible products found for this printer.');
                    } else {
                        this.elements.levelProducts.hidden = false;
                    }
                } else {
                    this.showError(
                        "We couldn't load compatible products for this printer. The server may be warming up — please try again.",
                        (v) => this.loadPrinterProducts(v)
                    );
                }
            } catch (error) {
                DebugLog.error('Failed to load printer products:', error);
                // Check if navigation changed
                if (navVersion !== undefined && this.navigationVersion !== navVersion) return;
                if (isPrinterNotFound(error)) {
                    window.location.replace('/shop');
                    return;
                }
                this.showError(
                    "We couldn't load products for this printer. The server may be warming up — please try again.",
                    (v) => this.loadPrinterProducts(v)
                );
            }

            this.showLoading(false);
        },

        // "Colour Pack Bundles" (loadColorPacks) is DELETED, not hidden: both
        // color-packs routes 404 since the backend removed them on 2026-04-01
        // (`98ab64e`), so the block never rendered and cost one dead request per
        // printer page. A printer's packs already come back in its own product
        // list (backend re-check 2026-09-28 §4/§5a-a, ERR-294).

        // =====================================================================
        // ?printer_model=<free text> — RESOLVE, THEN HAND OFF (ERR-135)
        //
        // This route used to be a second, much weaker compatibility path
        // alongside the canonical `?brand=&printer_slug=` one, and it is how the
        // frontend came to make wrong-family "compatible" claims of its own —
        // independently of the bad `product_compatibility` rows the backend
        // removed. Its five-strategy ladder ended in two rungs that invented
        // compatibility out of nothing:
        //
        //   Strategy 4  ran `getProducts({ search: <BRAND NAME> })` and merged
        //               up to 100 results. Measured on live data:
        //               `?search=Brother&limit=100` → 100 products across 71
        //               distinct series families — label tapes (DK-11201),
        //               drums (DR-2425), photo paper (BP71GA4), ribbons — every
        //               one of them rendered under the heading
        //               "Compatible Products for <the customer's printer>".
        //
        //   Strategy 5  looked the printer up in a hardcoded printer→code table
        //               and ran `ilike('name', '%<code>%')` per code. Measured:
        //               `%200%` matched 141 products, because "(9,200 pages)"
        //               contains "200"; `%85A%` returned CB435A when the table
        //               meant CE285A. The table was stale on top of that — it
        //               had no entry for any printer in the incident, and
        //               several of its mappings were simply wrong.
        //
        // Both are deleted. Neither is replaced, because there is nothing to
        // replace them with: the frontend cannot know what fits a printer.
        //
        //     THE FRONTEND NEVER ASSERTS COMPATIBILITY.
        //
        // What remains is a router. Resolve the free text to a real printer and
        // hand off to the canonical URL, which has always done this correctly
        // via `product_compatibility`; or, failing that, hand off to search,
        // where results are labelled as search results and the existing
        // did-you-mean banner offers the correct spelling. Either way this
        // function never renders a product grid, so it can never mislabel one.
        // =====================================================================

        // Resolve free text to a real `printer_models` slug, or null.
        //
        // Every previous attempt at this compared raw strings and therefore
        // missed: `printer_models` holds "Brother DCP J1050DW" (spaces) next to
        // "Brother DCP-J1260W" (dash), and the customer types a third way again,
        // so `full_name ilike '%Brother DCP-J1050DW%'` returns nothing for a
        // printer that is sitting right there in the table. Comparison is on
        // CompatSource.printerKey, which collapses separators and case.
        async resolvePrinterModelSlug(printerModel) {
            const cs = (typeof window !== 'undefined' && window.CompatSource) || null;
            if (!cs) return null;

            const wanted = cs.printerKey(printerModel);
            if (!wanted) return null;
            const wantedBare = cs.printerKey(cs.stripBrandPrefix(printerModel));

            // Brand comes from ?printer_brand= / ?brand= when present, else from
            // the leading manufacturer word in the model text itself.
            let brandSlug = this.state.printerBrand || this.state.brand || null;
            if (!brandSlug) {
                const word = cs.brandPrefixOf(printerModel);
                if (word) {
                    brandSlug = (typeof slugifyBrand === 'function')
                        ? slugifyBrand(word)
                        : word.toLowerCase().replace(/[^a-z0-9]+/g, '');
                }
            }

            const rowMatches = (row) => {
                if (!row) return false;
                const keys = [
                    cs.printerKey(row.slug),
                    cs.printerKey(row.full_name),
                    cs.printerKey(row.model_name)
                ];
                // A slug carries its brand ("brother-dcp-j1050dw"), so also
                // compare it with that prefix removed against the brand-stripped
                // form of the query ("dcpj1050dw").
                if (row.slug && brandSlug) {
                    keys.push(cs.printerKey(String(row.slug).replace(brandSlug + '-', '')));
                }
                return keys.some(k => k && (k === wanted || (wantedBare && k === wantedBare)));
            };

            // Stage 1 — the brand's printer pool. One request, already
            // edge-cached, and matching happens locally so every spelling of
            // every separator resolves.
            if (brandSlug) {
                try {
                    const resp = await API.getPrintersByBrand(brandSlug, { grouped: false });
                    const d = (resp && resp.ok && resp.data) ? resp.data : null;
                    const rows = d
                        ? (d.printers || d.models
                            || (Array.isArray(d.series_groups)
                                ? d.series_groups.reduce((acc, g) => acc.concat(g.models || []), [])
                                : [])
                            || [])
                        : [];
                    const hit = rows.find(rowMatches);
                    if (hit && hit.slug) return hit.slug;
                } catch (e) {
                    // Brand pool unavailable — fall through to stage 2.
                }
            }

            // Stage 2 — ask the backend directly: stage 1's pool is capped
            // server-side (HP came back at exactly 1000 rows), so a real
            // printer can still be missing above. ONE request: since BF-096
            // (backend 2026-10-06) `/api/printers/search` matches a
            // separator-free key as a substring, so "DCP-J1050DW",
            // "DCP J1050DW" and "DCPJ1050DW" all find the same row — the
            // five-spelling fan-out this replaced is gone.
            try {
                const resp = await API.searchPrinters(printerModel, brandSlug || null);
                const d = (resp && resp.ok && resp.data) ? resp.data : null;
                const rows = d ? (d.printers || d.results || (Array.isArray(d) ? d : [])) : [];
                const hit = (rows || []).find(rowMatches);
                if (hit && hit.slug) return hit.slug;
            } catch (e) {
                // Search unavailable — fall through to null (search hand-off).
            }

            return null;
        },

        async loadPrinterModelProducts(navVersion) {
            this.showLoading(true);

            const printerModel = this.state.printerModel;
            this.state.printerModelDisplay = printerModel;

            let slug = null;
            try {
                slug = await this.resolvePrinterModelSlug(printerModel);
            } catch (error) {
                DebugLog.error('Printer-model resolution failed:', error);
            }

            // Navigation moved on while we were resolving — do not redirect the
            // user away from wherever they went (async-after-destroy guard).
            if (navVersion !== undefined && this.navigationVersion !== navVersion) return;

            const cs = (typeof window !== 'undefined' && window.CompatSource) || null;

            if (slug) {
                // Canonical printer hub. `product_compatibility` decides what
                // renders, the URL is prerenderable and edge-cacheable, and this
                // route stops being a separate code path. `replace` (not
                // `assign`) so Back returns to wherever the customer came from
                // rather than bouncing through this redirect again.
                let brandSlug = this.state.printerBrand || this.state.brand || null;
                if (!brandSlug && cs) {
                    const word = cs.brandPrefixOf(printerModel);
                    if (word) {
                        brandSlug = (typeof slugifyBrand === 'function')
                            ? slugifyBrand(word)
                            : word.toLowerCase().replace(/[^a-z0-9]+/g, '');
                    }
                }
                const url = (typeof buildPrinterUrl === 'function')
                    ? buildPrinterUrl({ slug, brand_slug: brandSlug }, { allowUnbranded: true })
                    : null;
                window.location.replace(url || `/shop?printer_slug=${encodeURIComponent(slug)}`);
                return;
            }

            // Unresolved. There is no honest product list to show here, so send
            // the customer to search: the results are labelled as search results
            // rather than as things that fit their printer, and /smart's
            // did-you-mean banner recovers the common case, which is a typo or a
            // slightly-off model name ("Brother MFC-J9999DW" → "Did you mean
            // Brother MFC J475DW?"). A dead end would be honest but useless.
            if (printerModel) {
                window.location.replace(`/search?q=${encodeURIComponent(printerModel)}`);
                return;
            }

            window.location.replace('/shop');
        },

        async loadSearchResults(navVersion) {
            this.showLoading(true);

            try {
                const searchQuery = this.state.search;
                // Page-based pagination — backend caps `limit` at 100 on every
                // search endpoint, so to surface the full result set ("compat"
                // returns 600+ rows) the frontend has to walk pages. We always
                // request `limit: 100` and pass `state.page` straight through;
                // the page number arrives via the URL and is wired through
                // parseURLState/updateURL so the back button works.
                const SEARCH_PAGE_SIZE = 100;
                const requestedPage = Math.max(1, parseInt(this.state.page, 10) || 1);

                // ─────────────────────────────────────────────────────────────
                // Branch decision: which API path do we take?
                //
                // Single-path search: backend /smart owns intent classification
                // (`data.intent.type/category/source/matched_brand_slug`),
                // ribbon inclusion (intent.type==='ribbon' returns ribbon rows
                // inline at score 150), and source filtering (intent.source
                // populated from `genuine`/`compatible` queries — `q=genuine`
                // returns 1000 source=genuine rows). The pre-flight type-detect
                // and source-keyword shims plus the parallel `getRibbons`
                // refetch were retired 2026-05-11 once the backend search
                // contract shipped (Vieland verified live: ribbon=116 inline,
                // genuine=1000, compatible=911).
                let products = [];
                // Smart-search envelope (matched_printer / did_you_mean /
                // corrected_from / facets / pagination / intent / recovery).
                let smartData = null;
                // B7: /smart resolved a failure envelope (e.g. a JSON 5xx).
                let smartFailed = false;
                let alias = null;
                let pagination = null;
                // SKUs /api/search/smart returned for THIS query — the click
                // beacon's provenance allow-list (search-click-beacon.js rule 2).
                const smartSkus = new Set();
                // Read off `window`, never as a bare identifier: a module that
                // hasn't loaded is `undefined` here, whereas a bare name would
                // throw in the temporal dead zone (the CompatSource lesson).
                const clickBeacon = (typeof window !== 'undefined' && window.SearchClickBeacon) || null;

                // SPECULATIVE LITERAL SET (backend handoff 2026-09-28 §1). The
                // repair reads below (/api/products?search= + /api/search/suggest)
                // are decided by /smart's answer, so they used to start only
                // after it: a missed digit query (tn2450) painted at 7.5 s,
                // 1.7 s of it waiting for them. The repair triggers that need
                // digits (softMiss) or are known up front (exactMode) are where
                // this bites, so for those queries both start WITH /smart and
                // are simply dropped when no trigger fires. Word queries do not
                // speculate. The cost, accepted by the owner: two extra reads
                // per digit search, one of them a /suggest analytics row.
                // Removing these calls instead would re-open ERR-133/144/264 —
                // they are the literal-match repair, not duplicates of /smart.
                const speculate = /\d/.test(String(searchQuery || '')) || !!this.state.exact;
                const speculative = speculate ? {
                    fallback: API.getProducts({ search: searchQuery, limit: SEARCH_PAGE_SIZE, page: requestedPage }),
                    suggest: requestedPage === 1 ? API.searchSuggest(searchQuery, 20) : Promise.resolve([]),
                } : null;
                // A rejection nobody awaits (no trigger fired) must not surface
                // as an unhandled rejection; the awaited copy below still sees it.
                if (speculative) speculative.fallback.catch(() => {});

                {
                    const response = await API.smartSearch(searchQuery, {
                        limit: SEARCH_PAGE_SIZE,
                        page: requestedPage,
                        include: 'compat,description'
                    });
                    if (navVersion !== undefined && this.navigationVersion !== navVersion) return;
                    // Keyed on the code, never the status (_isCatalogueFailure).
                    // NOT_FOUND and VALIDATION_FAILED are answers, not outages. The
                    // literal repair below still runs; the zero-results branch
                    // turns a failure it could not rescue into the Retry pane.
                    smartFailed = this._isCatalogueFailure(response) && response?.code !== 'VALIDATION_FAILED';
                    smartData = (response && response.ok) ? (response.data || null) : null;
                    products = (smartData && Array.isArray(smartData.products)) ? smartData.products : [];
                    // A regional alias answers the query with ANOTHER code's rows
                    // (searchAlias). They are /smart's own rows, so they count as
                    // smart-sourced for the click beacon below.
                    alias = searchAlias(smartData, products);
                    if (alias) products = alias.rows;

                    // search-click-tracking-aug2026 — snapshot which SKUs came
                    // from /smart, HERE, before the reconciliation block below
                    // can null `smartData`. The click beacon may only fire for
                    // /smart-sourced cards, and a swapped page is a MIX: the
                    // literal union replaces `products` but PRESERVES /smart's
                    // compat rows, so a page-level "was this smart?" flag would
                    // be wrong in both directions. Per-SKU provenance is exact.
                    for (const p of products) {
                        if (p && typeof p.sku === 'string' && p.sku) smartSkus.add(p.sku);
                    }
                    // An alias page is a curated set whose pagination counts the
                    // searched code (total 0), not the rows on screen: no pager.
                    if (!alias && smartData && smartData.pagination && smartData.pagination.total_pages != null) {
                        pagination = smartData.pagination;
                    }

                    // matched_printer with no products → user typed a printer
                    // model and the backend has no compat-mapped cartridges.
                    // Hand off to the dedicated printer-products page so they
                    // get the strict view (which can fall back to brand-level
                    // recovery) instead of an ambiguous mixed result set.
                    // ── Exact match ⇒ straight to it (checklist item 37 part 2) ──
                    // The shopper named one product or one printer: open it rather
                    // than a results list. ONLY on the backend's explicit word
                    // (`exact_product`, `matched_printer.exact === true`) — today's
                    // matched_printer is a best guess ("brother mfc-j4340dw" →
                    // the MFC-J4340DW XL; "canon g7060" once → GX7060, different
                    // ink), so without the flag nothing changes.
                    const exactTarget = this._exactSearchTarget(smartData, requestedPage);
                    if (exactTarget && exactTarget.kind === 'product') {
                        window.location.replace(exactTarget.href);
                        return;
                    }
                    if ((products.length === 0 || exactTarget) && smartData?.matched_printer?.slug) {
                        const p2 = smartData.matched_printer;
                        // Canonical printer URL per brand-canonical audit (May 2026):
                        // /shop?brand=<brand_slug>&printer_slug=<slug>. /smart's
                        // matched_printer payload carries brand_slug/brand_name;
                        // buildPrinterUrl slugifies the name as a last-resort
                        // fallback. If even that yields no brand_slug, we still
                        // emit the unbranded form (history-only URL — this is a
                        // user-already-typed-something flow, not an indexed
                        // anchor); a follow-up crawl 301s it via slug_redirects.
                        const branded = (typeof buildPrinterUrl === 'function')
                            ? buildPrinterUrl(p2)
                            : null;
                        const printerHref = branded
                            || (typeof buildPrinterUrl === 'function'
                                ? buildPrinterUrl(p2, { allowUnbranded: true })
                                : `/shop?printer_slug=${encodeURIComponent(p2.slug)}`);
                        history.replaceState({}, '', printerHref);
                        this.state.search = null;
                        this.state.printer = p2.slug;
                        this.state.printerName = p2.name || '';
                        this.state.level = 'printer-products';
                        await this.loadPrinterProducts(navVersion);
                        return;
                    }
                    // ── Reconcile /smart against the literal query ──────────
                    // /smart classifies "intent" and will autocorrect a query
                    // it judges ambiguous. The typeahead dropdown hits a
                    // different endpoint (/api/search/suggest — plain literal
                    // substring match), so the two surfaces could disagree.
                    // For numeric / short cartridge codes /smart's autocorrect
                    // misfires hard: q=511 → corrected_from:"511",
                    // did_you_mean:"Lexmark MX 511", and a result set of four
                    // Lexmark products that contain "511" NOWHERE — while the
                    // dropdown correctly shows the CL511 / CT3511xx family.
                    // We reconcile here so the results page shows what the
                    // dropdown promised. Pinned by
                    // tests/search-results-parity-may2026.test.js.
                    //
                    // Fallback fires in three cases, all routed through the
                    // same literal-substring path the dropdown uses:
                    //   hardMiss — /smart returned no products at all.
                    //   softMiss — digit query, /smart returned a thin (<50)
                    //              set with no printer match. Empirically
                    //              "650" makes /smart return only the ~15
                    //              cartridges with "(650 pages)" in their copy
                    //              and zero Canon PGI650 rows; /api/products
                    //              ?search=650 ships PGI650/PGI650XL via
                    //              substring matching on name+sku.
                    //   hijack   — /smart admits it corrected the query AND
                    //              none of its products literally match the
                    //              original input. A genuine typo ("cannon")
                    //              also trips this, but the literal endpoints
                    //              return zero rows for a typo so the swap is
                    //              declined and /smart's correction stands.
                    // search-ux-frontend-jul2026 §2 — exact mode ("Search instead
                    // for X" from the correction banner): honour the raw query
                    // literally. Force the literal-substring path and prefer it
                    // unconditionally, so /smart's autocorrect can't re-hijack the
                    // query back into a loop. An empty literal set then falls
                    // through to the honest zero-result recovery screen.
                    const exactMode = !!this.state.exact;
                    const queryHasDigits = /\d/.test(String(searchQuery || ''));
                    const smartCount = products.length;
                    const SOFT_MISS_THRESHOLD = 50;
                    // Scanning the whole set is safe: by backend contract a row is
                    // tagged match_reason:"compatibility" only when it matched via
                    // the "for use in" blob and NOT via name/SKU/tsvector, so a
                    // compat row can never satisfy productMatchesQuery anyway.
                    const smartHasLiteralMatch = products.some(p => productMatchesQuery(p, searchQuery));
                    const smartCorrected = !!(smartData?.corrected_from || smartData?.did_you_mean);
                    // compat-search-jul2026 / ERR-133 — split the set by provenance.
                    // A compat row (q names a machine in a product's "for use in"
                    // list, e.g. q=VP6000 → the AP800 ribbon) is a real backend hit
                    // that is a WEAKER answer than a name/SKU hit. Two consequences,
                    // and they are the entire point of this partition:
                    //   1. compat rows must NOT be counted among the rows the
                    //      literal set has to out-number — they inflate the bar with
                    //      rows a name/SKU search cannot be expected to supply.
                    //      Measured live 2026-07-30: q=CE50 returned 3 direct +
                    //      2 compat, and the 5-row literal set (which had two
                    //      cartridges /smart missed, G05ABK + G05XBK) failed `> 5`
                    //      and was declined. Compare against directCount and it
                    //      correctly wins `> 3`.
                    //   2. compat rows must SURVIVE a swap. Until ERR-133 they were
                    //      protected by suppressing softMiss/hijack outright, which
                    //      only worked while compat sets were mutually exclusive with
                    //      direct hits (backend 1d43034 made them additive) and never
                    //      covered exactMode at all — so /search?q=VP6000&exact=1
                    //      rendered a ZERO-RESULTS screen over three good ribbons.
                    //      Preserving them across the swap is strictly stronger than
                    //      suppressing the repair, and it covers every path.
                    //
                    // ⚠️ ERR-144 — BOTH consequences used to rest on "the literal
                    // union cannot contain a compat row". Backend `99d798b`
                    // (2026-08-04) put the "for use in" blob search on
                    // /api/search/suggest as well, and that endpoint is half of the
                    // literal union below. So the union CAN now contain compat rows,
                    // it supplies them with NO match_reason (the typeahead payloads
                    // omit it by design), and both consequences quietly inverted:
                    // the bar got inflated from the literal side instead, and the
                    // rows survived a swap only by shedding the very tag that makes
                    // them legible. reattachCompatProvenance + the mergedSplit
                    // direct-vs-direct bar below restore both properties
                    // symmetrically.
                    const { direct: directRows, compat: compatRows } = partitionCompatRows(products);
                    const directCount = directRows.length;
                    const hardMiss = products.length === 0 && !smartData?.matched_printer;
                    // An alias answer is not a miss (searchAlias): the backend chose
                    // those rows on purpose, and a literal "pg540" search can only
                    // undo that. hardMiss and hijack cannot fire on one (its rows are
                    // non-empty and it carries no correction); softMiss could, so it
                    // is gated. exactMode still wins — the shopper asked for the raw query.
                    const softMiss = queryHasDigits
                        && smartCount > 0
                        && directCount < SOFT_MISS_THRESHOLD
                        && !smartData?.matched_printer
                        && !smartData?.did_you_mean
                        && !alias;
                    const hijack = smartCorrected
                        && smartCount > 0
                        && !smartHasLiteralMatch
                        && !smartData?.matched_printer;
                    if (hardMiss || softMiss || hijack || exactMode) {
                        // /api/products?search= → the full, paginated literal
                        // set. /api/search/suggest → the dropdown's exact
                        // ranked shortlist (incl. loose digit matches that
                        // /products misses, e.g. the "165.11" ribbon for
                        // q=511). Fired in parallel; suggest only on page 1
                        // (it is a typeahead endpoint with no pager). Already in
                        // flight since before /smart for a speculated query.
                        const [fallback, suggestList] = await Promise.all(speculative
                            ? [speculative.fallback, speculative.suggest]
                            : [
                                API.getProducts({ search: searchQuery, limit: SEARCH_PAGE_SIZE, page: requestedPage }),
                                requestedPage === 1
                                    ? API.searchSuggest(searchQuery, 20)
                                    : Promise.resolve([]),
                            ]);
                        if (navVersion !== undefined && this.navigationVersion !== navVersion) return;
                        // ERR-264 — DISTINGUISH "the literal search found nothing"
                        // from "the literal search never ran". Both used to arrive
                        // here as `[]`, and that empty array then fed the swap
                        // decision below as if it were a measurement. On a
                        // /api/products outage (measured 2026-09-17, the whole family
                        // 500'd for ten minutes) the softMiss comparison
                        // `mergedSplit.direct.length > directCount` was being made
                        // against a literal set that did not exist, and the hijack /
                        // hardMiss arms would have declined a swap they had no
                        // evidence either way about.
                        //
                        // A 5xx RESOLVES as `{ ok: false }` here (api.js:471-478) —
                        // it does not throw — so nothing upstream noticed.
                        const fallbackFailed = !fallback || fallback.ok !== true;
                        const fallbackProducts = (!fallbackFailed && fallback.data?.products) ? fallback.data.products : [];
                        if (fallbackFailed) {
                            DebugLog.warn(
                                `[Shop.loadSearchResults] literal fallback unavailable for "${searchQuery}" ` +
                                `(status ${fallback && fallback.status}); keeping /smart's results rather than ` +
                                'swapping against a result set we never received.');
                        }
                        // Union dropdown shortlist + full literal set, dropdown
                        // order first, deduped — guarantees the results page is
                        // a superset of (never a subset of) the dropdown.
                        const merged = mergeLiteralResults(suggestList, fallbackProducts);
                        // /api/products?search=<digits> matches the digits as a
                        // bare substring, so e.g. q=220 drags in "220V" fuser
                        // kits, "(220 pages)" copy, and embedded codes
                        // (72200.01, IDK22205, 106R01220). For digit queries,
                        // strip those to genuine "220"-code products (keeps
                        // 220 + 220XL). Safety: never let the filter empty the
                        // set or trim it to nothing — fall back to `merged`.
                        let mergedUsed = merged;
                        let mergedFiltered = false;
                        if (queryHasDigits) {
                            const onTopic = merged.filter(p => queryCodeMatch(p, searchQuery));
                            if (onTopic.length > 0 && onTopic.length < merged.length) {
                                mergedUsed = onTopic;
                                mergedFiltered = true;
                            }
                        }
                        // ERR-144 — re-label the compat rows /api/search/suggest
                        // now smuggles into the literal union. They arrive with no
                        // match_reason, so without this every downstream test of
                        // provenance ("is this a weaker also-fits row?") answers
                        // "no" for them: the swap bar counts them as direct hits,
                        // compatLast sorts them among real name/SKU matches, and
                        // createProductCard drops the "Fits <model>" chip. The tag
                        // is copied off /smart's own row for the same product —
                        // re-labelled, never labelled (see the helper's contract).
                        // Runs AFTER the on-topic filter so we only pay for rows
                        // that actually survive to the page.
                        mergedUsed = reattachCompatProvenance(mergedUsed, compatRows);
                        // Provenance-aware view of the literal set, needed twice
                        // below. Post-reattach, so a smuggled ribbon counts as
                        // compat on BOTH sides of every comparison.
                        const mergedSplit = partitionCompatRows(mergedUsed);
                        // exactMode: always take the literal set (even when
                        // empty) so the raw query is honoured verbatim and the
                        // correction banner never re-appears — the honest
                        // zero-result screen shows instead of a re-correction.
                        // hijack / hardMiss: any literal hit beats /smart's set
                        // (it is empty or provably wrong). softMiss: only swap
                        // when the literal set strictly out-counts the DIRECT
                        // rows, so we never trade away a good ranking for a flat
                        // one — and never lose the comparison to compat rows a
                        // name/SKU search could not be expected to supply
                        // (ERR-133).
                        //
                        // ERR-144 — the softMiss comparison is DIRECT-vs-DIRECT.
                        // Counting the whole of mergedUsed reintroduced the exact
                        // asymmetry ERR-133 removed, only mirrored: compat rows
                        // were excluded from directCount but included in the
                        // literal tally, so a set of pure also-fits rows could
                        // "out-count" the direct hits and win a swap it had not
                        // earned. Measured live 2026-08-04: q=VP6000 (0 direct,
                        // 3 compat) had an empty literal set in July and kept
                        // /smart's three badged rows; post-99d798b /suggest
                        // returned those same three ribbons, 3 > 0 swapped, and
                        // the page rendered them stripped of their chips.
                        //
                        // ERR-264 — when the literal leg FAILED, decline every swap
                        // that rests on comparing the two sets. `exactMode` is the one
                        // exception and it is deliberate: the shopper explicitly asked
                        // for the raw query ("Search instead for X"), and honouring it
                        // with /api/search/suggest alone is still honouring it —
                        // re-correcting them back into the loop would be worse. Every
                        // other arm is a comparison, and a comparison against a set we
                        // never received is not a comparison.
                        const shouldUseFallback = exactMode
                            ? true
                            : fallbackFailed && mergedUsed.length === 0
                                ? false
                                : (hijack || hardMiss)
                                    ? mergedUsed.length > 0
                                    : mergedSplit.direct.length > directCount;
                        if (shouldUseFallback) {
                            // ERR-133 — carry the compat rows across. Assigning the
                            // literal union raw is what deleted the ribbons on every
                            // swap path, exactMode included. rowsNotAlreadyIn keeps
                            // the union authoritative for any row it does supply (it
                            // carries richer fields), and re-appends only the
                            // genuinely absent compat rows, after the direct results.
                            //
                            // ERR-144 — this line is no longer sufficient ON ITS OWN.
                            // A compat row that /api/search/suggest also supplied is
                            // "already in" mergedUsed, so nothing is re-appended and
                            // the union's untagged copy is what renders. That copy is
                            // the RIGHT row to keep — it is richer — but it needs its
                            // provenance back, which is why reattachCompatProvenance
                            // ran above. The two mechanisms are complementary and
                            // both are load-bearing: re-attach covers the rows the
                            // union DID supply, re-append covers the rows it did not.
                            // Dropping either one loses chips on a different corpus.
                            //
                            // The "Fits <model>" chip keeps rendering on them even
                            // though smartData is nulled below: createProductCard
                            // reads match_reason/matched_token off the row itself,
                            // not off the envelope.
                            const preservedCompat = rowsNotAlreadyIn(compatRows, mergedUsed);
                            products = mergedUsed.concat(preservedCompat);
                            smartData = null;
                            // A filtered set is a curated single page — the
                            // backend's total_pages counts the unfiltered union,
                            // so suppress the pager to avoid phantom pages.
                            //
                            // Re-appending compat rows curates the page the same
                            // way (ERR-133): the rows are not in the literal set
                            // fallback.meta counted, so `total` would under-report
                            // what is on screen, and adjusting it would put total /
                            // limit / total_pages into contradiction — the exact
                            // cross-field disagreement ERR-113 exists to prevent.
                            // Measured 2026-07-30: every query that yields compat
                            // rows has a literal set of ≤5 rows (total_pages ≤ 1),
                            // so the pager is already hidden in all reachable
                            // cases; gating on preservedCompat.length keeps it fully
                            // functional whenever nothing was appended.
                            //
                            // ERR-144 — gate on "any compat row is on this page",
                            // not just "we re-appended one". A compat row that
                            // arrived via /api/search/suggest is uncounted by
                            // fallback.meta in exactly the same way as a re-appended
                            // one (meta comes from /api/products alone), so the old
                            // gate went trivially true the moment 99d798b shipped
                            // and would have restored a pager over a curated page.
                            if (!mergedFiltered && preservedCompat.length === 0
                                && mergedSplit.compat.length === 0
                                // ERR-264 — optional-chained to match the guard the
                                // same object gets above. `fallback` is only non-null
                                // by luck of API.request() resolving an envelope for a
                                // structured 5xx; a THROWN failure is caught outside
                                // this block, but a future caller that passes a bare
                                // null must not take the page down here.
                                && fallback?.meta && fallback.meta.total_pages != null) {
                                pagination = {
                                    total: fallback.meta.total,
                                    page: fallback.meta.page,
                                    limit: fallback.meta.limit,
                                    total_pages: fallback.meta.total_pages,
                                    has_next: !!fallback.meta.has_next,
                                    has_prev: !!fallback.meta.has_prev,
                                };
                            } else {
                                pagination = null;
                            }
                        }
                    }
                }

                // Admin preview (ERR-317): /api/search/smart never returns an
                // admin-only (TEST-/ADMIN- SKU) row, mirror included. Measured
                // 2026-10-12 as super_admin: mirror /smart?q=admin test gave two
                // compat ribbons, mirror /api/products?search= gave ADMIN-INK-001
                // and TEST-ADMIN-001. So ask the literal route and put those rows
                // first. Admins only, page 1 only, adds rows and never removes one.
                if (requestedPage === 1 && window.AdminPreview?.isGranted?.()) {
                    const lit = await (speculative
                        ? speculative.fallback
                        : API.getProducts({ search: searchQuery, limit: SEARCH_PAGE_SIZE, page: requestedPage })
                    ).catch(() => null);
                    if (navVersion !== undefined && this.navigationVersion !== navVersion) return;
                    if (!lit || lit.ok !== true) {
                        DebugLog.warn(`[Shop.loadSearchResults] admin-only lookup failed for "${searchQuery}" — admin-only products may be missing from this page.`);
                    } else {
                        const have = new Set(products.map(p => String(p?.sku || '').toUpperCase()));
                        const adminRows = (Array.isArray(lit.data?.products) ? lit.data.products : [])
                            .filter(p => /^(TEST|ADMIN)-/i.test(p?.sku || '') && !have.has(String(p.sku).toUpperCase()));
                        if (adminRows.length) products = adminRows.concat(products);
                    }
                }

                // ERR-405 — a toner/drum code search shows its partners, as the
                // /shop code page does. /smart returns the typed type only (q=TN1070:
                // 2 toners; the TN1070 code page: 2 toners + 2 drums). The partner
                // rows come from the backend's paired listing; the FE pairs nothing.
                const oldPartnerNote = document.getElementById('search-partner-note');
                if (oldPartnerNote) oldPartnerNote.remove();
                let partners = null;
                if (requestedPage === 1 && products.length) {
                    partners = await this._searchPartnerRows(products, searchQuery);
                    if (navVersion !== undefined && this.navigationVersion !== navVersion) return;
                    if (partners.rows.length) products = products.concat(partners.rows);
                }

                // Spec §2.2 — banners for did-you-mean / corrected_from /
                // matched_printer must show on results AND on the empty state,
                // so render before either branch.
                //
                // did_you_mean sanity: when /smart kept its own products AND
                // those products literally match the query (e.g. q=664 →
                // real T664 cartridges plus a spurious did_you_mean:
                // "Triumph-Adler 64"), the correction banner contradicts the
                // results. Drop it — clone first so the SWR-cached envelope is
                // never mutated.
                let bannerData = smartData;
                if (smartData
                    && (smartData.did_you_mean || smartData.corrected_from)
                    && !smartData.matched_printer
                    && Array.isArray(smartData.products)
                    && smartData.products.some(p => productMatchesQuery(p, searchQuery))) {
                    // The correction contradicts the results (they literally match
                    // the raw query), so drop BOTH the did-you-mean AND the
                    // corrected_from banner — otherwise we'd claim to have swapped
                    // a query we actually honoured ("Showing results for X. Search
                    // instead for Y." when Y's own results are on the page). Clone
                    // first so the SWR-cached envelope is never mutated.
                    bannerData = Object.assign({}, smartData, { did_you_mean: null, corrected_from: null });
                }
                this.renderSearchBanners(bannerData, searchQuery);
                if (partners && partners.status === 'failed') this.renderPartnerFailedNote(partners);

                // ERR-328 — the "Fits Your Printer" chip (Spec §3.3 Case A) is
                // owner-removed (2026-10-13); the printer banner already says it.

                // search-ux-frontend-jul2026 §1 — when only SOME rows are semantic
                // best-guesses, tag those rows for the per-card "Suggested" chip.
                // When ALL rows are semantic the set gets one "Best matches for
                // your search" section notice instead (renderSearchBanners), so we
                // deliberately DON'T tag chips in that case. Tags the live objects
                // by reference so brand-narrowing/filtering below preserves them —
                // same pattern as the old _fitsPrinter tag. When reconciliation swapped
                // to literal results (smartData nulled) these rows carry no
                // match_reason, so the summary is empty and nothing is tagged.
                const reasonSummary = summarizeMatchReasons(products);
                if (reasonSummary.hasSemantic && !reasonSummary.allSemantic) {
                    for (const p of products) {
                        if (p && p.match_reason === 'semantic') p._suggestedChip = true;
                    }
                }

                // Backend intent: type/source/matched_brand_slug come from
                // /smart's `data.intent`. `isTypeQuery` is true when the user
                // typed a category-shaped query (`ribbon`, `toner`, …) — used
                // below to switch section titles to "Compatible Toner Products"
                // instead of "Compatible Products for 'toner'".
                const isTypeQuery = !!(smartData?.intent?.type);

                if (products.length > 0) {
                    let filteredProducts = products;

                    // Brand-narrowing: when /smart's intent classifier said the
                    // query named a single brand (e.g. "brother toner"), narrow
                    // the result set to that brand. The first-product fallback
                    // (used pre-2026-05-11) is gone — backend classifier is the
                    // single source of truth, so unranked soft-miss results
                    // never get spuriously brand-narrowed.
                    let detectedBrand = null;
                    if (!isTypeQuery) {
                        const intentBrand = smartData?.intent?.matched_brand_slug;
                        if (intentBrand && this._knowsBrand(intentBrand)) {
                            const narrowed = products.filter(p => p.brand?.slug === intentBrand);
                            // Only narrow if the candidate brand actually
                            // dominates the result set (≥40%). Prevents a single
                            // Brother result in a mostly-Canon page from
                            // filtering out the Canon products.
                            if (narrowed.length >= Math.max(2, products.length * 0.4)) {
                                detectedBrand = intentBrand;
                                filteredProducts = narrowed;
                            }
                        }
                    }

                    // Separate genuine and compatible by `product.source` —
                    // backend canonical field. The previous fallback that
                    // checked `product.name.includes(this.compatiblePrefix)`
                    // was for legacy data that no longer exists.
                    const isCompatibleProduct = (product) => product.source === 'compatible';

                    let genuine = filteredProducts.filter(p => !isCompatibleProduct(p));
                    let compatible = filteredProducts.filter(p => isCompatibleProduct(p));

                    // Apply type filter if specified
                    if (this.state.type === 'genuine') {
                        compatible = [];
                    } else if (this.state.type === 'compatible') {
                        genuine = [];
                    }

                    // Update section titles
                    const brandDisplay = detectedBrand ? this.brandName(detectedBrand) + ' ' : '';
                    const typeDisplay = isTypeQuery ? searchQuery.charAt(0).toUpperCase() + searchQuery.slice(1).toLowerCase() + ' ' : '';


                    await this.displayProductInfo(filteredProducts, { skipPrinters: true });

                    // AFTER displayProductInfo, which writes its own brand/category
                    // headings: set before it (as this was until ERR-294), the
                    // search headings were overwritten on every search and the
                    // page read " Compatible Cartridges" for any query.
                    // No source word — the badge says it (displayProductInfo). An
                    // alias page names the code whose rows these are ("canon pg640"),
                    // not the code typed: the banner above says why.
                    const titleQuery = alias ? alias.searchQuery : searchQuery;
                    const searchTitle = sectionTitleText(isTypeQuery
                        ? `${typeDisplay}products`
                        : `${brandDisplay}products for "${titleQuery}"`);
                    this.elements.compatibleTitleText.textContent = searchTitle;
                    this.elements.genuineTitleText.textContent = searchTitle;


                    if (navVersion !== undefined && this.navigationVersion !== navVersion) return;

                    // Render in /smart's API order — sortByRelevance is now
                    // server-side (May 2026 catalog hierarchy + relevance
                    // tiebreak), and bundle-pack pinning when matched_printer
                    // is set is also server-side. No client resort.
                    //
                    // The one exception is ERR-133's provenance partition, applied
                    // inside renderProducts: "for use in" compat rows trail the
                    // direct hits within each section. Not a resort — it never
                    // compares two rows' relevance_score. Note these two sections
                    // are rendered Compatible-then-Genuine regardless of API order,
                    // so /smart's row order never reaches the DOM anyway.
                    this.renderProducts(compatible, this.elements.compatibleProducts, this.elements.compatibleSection, true);
                    this.renderProducts(genuine, this.elements.genuineProducts, this.elements.genuineSection, false);

                    // search-click-tracking-aug2026 — arm the click beacon for
                    // the cards now painted. `searchQuery` is the string sent to
                    // /smart verbatim (NOT the backend's corrected form), so CTR
                    // is attributed to the query that actually ran.
                    if (clickBeacon) {
                        clickBeacon.arm({
                            query: searchQuery,
                            page: requestedPage,
                            skus: smartSkus,
                        });
                    }

                    if (genuine.length === 0 && compatible.length === 0) {
                        this.renderSearchPagination(null);
                        await this.renderZeroResultsRecovery(searchQuery, navVersion, smartData);
                    } else {
                        this.elements.levelProducts.hidden = false;
                        this.renderSearchPagination(pagination);
                    }
                } else {
                    this.renderSearchPagination(null);
                    // B7: /smart failed and nothing rescued it, so this is an
                    // outage, not "no results": the catch shows Retry.
                    if (smartFailed) throw new Error('Search unavailable');
                    await this.renderZeroResultsRecovery(searchQuery, navVersion, smartData);
                }
            } catch (error) {
                DebugLog.error('Failed to search products:', error);
                if (navVersion !== undefined && this.navigationVersion !== navVersion) return;
                this.showError(
                    "We couldn't load search results. The server may be warming up — please try again.",
                    (v) => this.loadSearchResults(v)
                );
            }

            this.showLoading(false);
        },

        // Render the search-results pager beneath the genuine/compatible
        // grids. Backend caps `limit` at 100 on every search endpoint, so
        // queries with more than 100 hits ("compat" → 600+) need a real
        // pager — without one only the first 100 cards are reachable.
        //
        // Pagination shape is normalised in loadSearchResults to the
        // smart-search envelope: { total, page, limit, total_pages,
        // has_next, has_prev }. Pass `null` to tear down any existing pager.
        renderSearchPagination(pagination) {
            const existing = document.getElementById('search-pagination');
            if (existing) existing.remove();

            // Hide pager when there's only one page or no metadata.
            if (!pagination || pagination.total_pages == null || pagination.total_pages <= 1) return;

            const current = pagination.page;
            const total = pagination.total_pages;
            const limit = pagination.limit || 100;
            const totalItems = pagination.total != null ? pagination.total : 0;

            // Page-number range (1, 2, 3, …, last) — same algorithm as
            // products.js Products.renderPagination so the look matches the
            // shop pager.
            const range = (() => {
                if (total <= 7) return Array.from({ length: total }, (_, i) => i + 1);
                if (current <= 3) return [1, 2, 3, 4, 5, '...', total];
                if (current >= total - 2) return [1, '...', total - 4, total - 3, total - 2, total - 1, total];
                return [1, '...', current - 1, current, current + 1, '...', total];
            })();

            const start = (current - 1) * limit + 1;
            const end = Math.min(current * limit, totalItems);

            const nav = document.createElement('nav');
            nav.id = 'search-pagination';
            nav.className = 'pagination search-pagination';
            nav.setAttribute('aria-label', 'Search results pagination');

            const pageButtons = range.map(p => {
                if (p === '...') return '<span class="pagination__ellipsis" aria-hidden="true">…</span>';
                const isActive = p === current;
                const ariaCurrent = isActive ? ' aria-current="page"' : '';
                return `<button type="button" class="pagination__btn pagination__btn--page${isActive ? ' active' : ''}" data-page="${p}"${ariaCurrent}>${p}</button>`;
            }).join('');

            nav.innerHTML = `
                <p class="pagination__info">
                    Showing ${start}–${end} of ${totalItems} products
                </p>
                <div class="pagination__controls">
                    <button type="button" class="pagination__btn pagination__btn--prev" data-page="${current - 1}"${pagination.has_prev ? '' : ' disabled'} aria-label="Previous page">
                        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><polyline points="15 18 9 12 15 6"></polyline></svg>
                        <span>Previous</span>
                    </button>
                    ${pageButtons}
                    <button type="button" class="pagination__btn pagination__btn--next" data-page="${current + 1}"${pagination.has_next ? '' : ' disabled'} aria-label="Next page">
                        <span>Next</span>
                        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><polyline points="9 18 15 12 9 6"></polyline></svg>
                    </button>
                </div>
            `;

            // Mount inside #level-products so the pager sits under both the
            // compatible and genuine sections, and so it gets cleared along
            // with the rest of the search-level DOM on the next navigation.
            this.elements.levelProducts.appendChild(nav);

            nav.querySelectorAll('.pagination__btn[data-page]').forEach(btn => {
                btn.addEventListener('click', () => {
                    if (btn.disabled) return;
                    const targetPage = parseInt(btn.dataset.page, 10);
                    if (!Number.isInteger(targetPage) || targetPage < 1) return;
                    if (targetPage === this.state.page) return;
                    this.state.page = targetPage;
                    this.updateURL();
                    this.navigationVersion++;
                    const v = this.navigationVersion;
                    // Scroll to the top of the results so the pager click
                    // doesn't leave the user mid-grid on the previous page.
                    const anchor = document.getElementById('search-banners')
                        || this.elements.levelProducts;
                    if (anchor && anchor.scrollIntoView) {
                        anchor.scrollIntoView({ behavior: 'smooth', block: 'start' });
                    } else {
                        window.scrollTo({ top: 0, behavior: 'smooth' });
                    }
                    this.loadSearchResults(v);
                });
            });
        },

        // search-ux-frontend-jul2026 §1/§2/§5 — render, above the grids, every
        // notice that explains WHY the result set looks the way it does:
        //   • printer hero              (matched_printer, §4)
        //   • correction banner         (corrected_from + did_you_mean, §2)
        //   • did-you-mean banner       (did_you_mean alone, §2)
        //   • "similar results" banner  (any fuzzy row, §1)
        //   • "best matches" notice     (all rows semantic, §1)
        //   • intent chip row           (brand / category / source, §5)
        // Mounted just inside #level-products so they appear whether or not we
        // have results. Each notice is appended only when it applies and the
        // wrapper is mounted only if at least one exists. Pinned by
        // tests/search-match-reason-labelling-jul2026.test.js.
        renderSearchBanners(smartData, searchQuery) {
            // Tear down any previous banners on this load
            const existing = document.querySelector('#search-banners');
            if (existing) existing.remove();

            if (!smartData) return;

            // The regional-alias note leads (searchAlias): the rows below it are
            // for a DIFFERENT code than the one typed, and the shopper must be
            // told why before they read a single card.
            const alias = searchAlias(smartData, smartData.products);
            const matchedPrinter = smartData.matched_printer;
            const didYouMean = smartData.did_you_mean;
            const correctedFrom = smartData.corrected_from;

            const wrap = document.createElement('div');
            wrap.id = 'search-banners';
            wrap.className = 'search-banners';

            if (alias) {
                const banner = document.createElement('div');
                banner.className = 'search-alias-banner';
                banner.setAttribute('role', 'note');
                const toLabel = alias.to.length ? alias.to.join(' / ') : alias.searchQuery;
                banner.innerHTML = `
                    <p class="search-alias-banner__note">${Security.escapeHtml(alias.note)}</p>
                    ${alias.searchQuery ? `<a class="search-alias-banner__link" href="/search?q=${encodeURIComponent(alias.searchQuery)}">Search ${Security.escapeHtml(toLabel)}</a>` : ''}
                `;
                wrap.appendChild(banner);
            }

            // ERR-296 (turnaround doc #7): the printer finder's Find button lands
            // here as /shop?q=<model>&from=finder. When the backend matched no
            // printer, the rows are TEXT matches — "Brother HL-L2350DW" (a model
            // Brother NZ never sold) listed TN2345/DR2315 as if they fit. Say so
            // above the first card. Only for the finder's own submissions: a
            // typed search box query carries no claim to be a printer.
            if (!alias && !(matchedPrinter && matchedPrinter.name) && finderSearchWithoutPrinter(smartData, window.location.search)) {
                const banner = document.createElement('div');
                banner.className = 'search-alias-banner search-finder-nomatch';
                banner.setAttribute('role', 'note');
                banner.innerHTML = `<p class="search-alias-banner__note"><strong>These match your words, not your printer.</strong> Check the code on your old cartridge before you order.</p>${finderHelpHtml()}`;
                wrap.appendChild(banner);
            }

            // Hero banner — printer match takes precedence (spec §3.1).
            if (matchedPrinter && matchedPrinter.name) {
                const total = smartData.total != null ? smartData.total : (Array.isArray(smartData.products) ? smartData.products.length : 0);
                const subtext = total > 0
                    ? `${total} cartridge${total === 1 ? '' : 's'} available — genuine and compatible options below.`
                    : `Cartridges that fit your printer.`;
                const hero = document.createElement('div');
                hero.className = 'printer-hero';
                hero.innerHTML = `
                    <div class="printer-hero__icon" aria-hidden="true">
                        <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 6 2 18 2 18 9"/><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><rect x="6" y="14" width="12" height="8"/></svg>
                    </div>
                    <div class="printer-hero__body">
                        <h2 class="printer-hero__title">Cartridges for ${Security.escapeHtml(matchedPrinter.name)}</h2>
                        <p class="printer-hero__subtitle">${Security.escapeHtml(subtext)}</p>
                    </div>
                `;
                wrap.appendChild(hero);
            }

            // §2 — two mutually-exclusive query-correction notices:
            //
            // (a) corrected_from SET → the backend auto-corrected the query and
            //     is showing results for the correction (e.g. q=511 →
            //     corrected_from:"511", did_you_mean:"Lexmark MX 511"). We say so
            //     plainly and offer a link that re-runs the ORIGINAL raw query.
            //     This is honest — the query really was swapped — and does NOT
            //     revive the misleading copy retired in
            //     category-page-contract-may2026.md §3 (that was about
            //     did_you_mean, where the query was never actually changed).
            //     Note: when reconciliation preferred the literal set it nulls
            //     smartData, so bannerData is null and we never reach here.
            //
            // (b) did_you_mean ALONE → results are weak/none; the honest framing
            //     is a clickable "Did you mean X?" suggestion.
            if (correctedFrom && didYouMean) {
                const banner = document.createElement('div');
                banner.className = 'search-correction-banner';
                banner.innerHTML = `
                    <span>Showing results for <strong>${Security.escapeHtml(didYouMean)}</strong>.</span>
                    <a class="search-correction-banner__link" href="/search?q=${encodeURIComponent(correctedFrom)}&exact=1">Search instead for “${Security.escapeHtml(correctedFrom)}”</a>
                `;
                wrap.appendChild(banner);
            } else if (didYouMean) {
                const banner = document.createElement('div');
                banner.className = 'search-did-you-mean';
                banner.innerHTML = `
                    Did you mean
                    <a href="/search?q=${encodeURIComponent(didYouMean)}"><strong>${Security.escapeHtml(didYouMean)}</strong></a>?
                `;
                wrap.appendChild(banner);
            }

            // §1 — provenance notices driven by per-row match_reason. A fuzzy row
            // means the query was a SKU/model typo; an all-semantic set means the
            // whole answer is a natural-language best guess. Compatibility rows
            // get a per-card "Fits" chip in createProductCard, and a partial
            // semantic set gets per-card "Suggested" chips (tagged in
            // loadSearchResults) — so neither is handled here.
            const reasons = summarizeMatchReasons(smartData.products);
            if (reasons.fuzzyToken) {
                const banner = document.createElement('div');
                banner.className = 'search-similar-banner';
                banner.innerHTML = `Showing results similar to <strong>“${Security.escapeHtml(reasons.fuzzyToken)}”</strong>`;
                wrap.appendChild(banner);
            }
            if (reasons.allSemantic) {
                const notice = document.createElement('div');
                notice.className = 'search-best-matches';
                notice.textContent = 'Best matches for your search';
                wrap.appendChild(notice);
            }

            // §5 — reflect the backend's intent read as a compact, non-filtering
            // chip row so the result set reads as intentional. Brand links to
            // "More <Brand> →"; category (ink/toner) and source (genuine/
            // compatible) are shown as static context chips. We deliberately do
            // NOT pre-select the mobile Filter-&-Sort source radio — that would
            // hard-filter (suppress a section), and the spec says reflect, don't
            // filter. Only chips that add signal are rendered.
            const intent = smartData.intent;
            if (intent) {
                const chips = [];
                const brandSlug = intent.matched_brand_slug;
                // Resolve through brandName(), not the hardcoded map: the backend's
                // matched_brand_slug can name any brand in the database, and keying
                // this on brandInfo meant no chip at all for the seventeen brands
                // that map has never contained.
                const brandLabel = brandSlug ? this.brandName(brandSlug) : '';
                if (brandLabel) {
                    chips.push(`<a class="search-intent-chip search-intent-chip--brand" href="/shop?brand=${encodeURIComponent(brandSlug)}">More ${Security.escapeHtml(brandLabel)} →</a>`);
                }
                if (intent.category) {
                    const cat = String(intent.category);
                    const catLabel = cat.charAt(0).toUpperCase() + cat.slice(1);
                    chips.push(`<span class="search-intent-chip">${Security.escapeHtml(catLabel)}</span>`);
                }
                if (intent.source === 'genuine' || intent.source === 'compatible') {
                    const srcLabel = intent.source === 'genuine' ? 'Genuine' : 'Compatible';
                    chips.push(`<span class="search-intent-chip">${srcLabel}</span>`);
                }
                if (chips.length > 0) {
                    const row = document.createElement('div');
                    row.className = 'search-intent-chips';
                    row.innerHTML = chips.join('');
                    wrap.appendChild(row);
                }
            }

            // Mount only if at least one notice was appended.
            if (!wrap.firstChild) return;

            // Insert at the top of #level-products (which holds the grids).
            const host = this.elements.levelProducts;
            if (host) host.insertBefore(wrap, host.firstChild);
        },

        /**
         * ERR-405 — the partner rows (drums for a toner code, toners for a drum
         * code) for a search that named one toner/drum series code. The code
         * counts only when a toner/drum result row carries it in `series_codes`
         * (yield suffix collapsed: TN258XL ⇒ TN258), so a word search or an
         * unknown code (DR258: no such drum) asks nothing.
         *
         * The rows are the backend's own pairing: `/api/shop?code=` over the
         * row's category, the call the /shop code page makes (ERR-384).
         *
         * @returns {Promise<{rows:Array, status:'none'|'added'|'failed', code:string, brand?:string, category?:string}>}
         *   'failed' = the lookup failed; partners MAY exist and are not shown.
         *   Never read 'failed' as "this code has no drums".
         */
        async _searchPartnerRows(products, searchQuery) {
            const SC = (typeof window !== 'undefined' && window.SeriesCodes) || null;
            const none = { rows: [], status: 'none', code: '' };
            if (!SC || !Array.isArray(products)) return none;
            // "tn258", "TN-258XL", "brother tn258": the whole query, then each word.
            const q = String(searchQuery || '');
            const candidates = [q, ...q.split(/\s+/)].map((s) => SC.collapseYieldSuffix(s)).filter((s) => /\d/.test(s));
            const PAIR = {
                toner_cartridge: { category: 'toner', partner: 'drum_unit' },
                drum_unit: { category: 'drums', partner: 'toner_cartridge' },
            };
            // The series code, or the series code plus letters only: "DR251CL" and
            // "TN2445BK" name the DR251 / TN2445 series. A digit after it never
            // matches (TN2530 is not TN253).
            const names = (typed, series) => typed === series
                || (typed.startsWith(series) && /^[A-Z]+$/.test(typed.slice(series.length)));
            const seriesOf = (p) => (Array.isArray(p?.series_codes) ? p.series_codes : []);
            let code = '';
            let hit = null;
            for (const typed of candidates) {
                for (const p of products) {
                    if (!p || !PAIR[p.product_type] || !p.brand?.slug) continue;
                    const s = seriesOf(p).map((c) => SC.collapseYieldSuffix(c)).find((c) => c && names(typed, c));
                    if (s) { hit = p; code = s; break; }
                }
                if (hit) break;
            }
            if (!hit) return none;
            const carries = (p) => seriesOf(p).filter((c) => SC.collapseYieldSuffix(c) === code);
            const brand = hit.brand.slug;
            const { category, partner } = PAIR[hit.product_type];
            // Every raw code that collapses to the typed one (TN258, TN258XL): the
            // backend filters ?code= by exact series code.
            const codes = [...new Set(products
                .filter((p) => p && p.brand?.slug === brand && p.product_type === hit.product_type)
                .flatMap((p) => carries(p).map((c) => String(c).trim().toUpperCase())))];
            const responses = await Promise.all(codes.map((c) =>
                API.getShopData({ brand, category, code: c, limit: 200 })
                    .catch((err) => ({ ok: false, code: (err && err.code) || 'FETCH_FAILED' }))));
            const have = new Set(products.map((p) => String(p?.sku || '').toUpperCase()));
            const rows = [];
            let failed = false;
            for (const r of responses) {
                if (!r || r.ok !== true || !Array.isArray(r.data?.products)) { failed = true; continue; }
                for (const p of r.data.products) {
                    const sku = String(p?.sku || '').toUpperCase();
                    if (!sku || p.product_type !== partner || have.has(sku)) continue;
                    have.add(sku);
                    rows.push(p);
                }
            }
            if (failed && typeof DebugLog !== 'undefined' && DebugLog.warn) {
                DebugLog.warn(`[Shop.search] partner lookup failed for ${brand} ${category} ${code} — matching ${partner === 'drum_unit' ? 'drums' : 'toners'} may be missing from this page.`);
            }
            return { rows, status: failed ? 'failed' : (rows.length ? 'added' : 'none'), code, brand, category };
        },

        /** ERR-405 — say on the page that the partner rows did not load, with the code page as the way out. */
        renderPartnerFailedNote(partners) {
            const host = this.elements.levelProducts;
            if (!host || !partners || !partners.brand) return;
            const what = partners.category === 'toner' ? 'drums' : 'toners';
            const href = `/shop?brand=${encodeURIComponent(partners.brand)}&category=${encodeURIComponent(partners.category)}&code=${encodeURIComponent(partners.code)}`;
            const note = document.createElement('div');
            note.id = 'search-partner-note';
            note.className = 'search-alias-banner';
            note.setAttribute('role', 'note');
            note.innerHTML = `<p class="search-alias-banner__note">Matching ${what} could not load.</p>`
                + `<a class="search-alias-banner__link" href="${Security.escapeAttr(href)}">See everything for ${Security.escapeHtml(partners.code)}</a>`;
            const banners = document.getElementById('search-banners');
            if (banners && banners.parentNode === host) host.insertBefore(note, banners.nextSibling);
            else host.insertBefore(note, host.firstChild);
        },

        // Spec §2.3 — recovery rails when /smart returns no products.
        // Three rails: (1) compatible printers for SKU-shaped queries,
        // (2) cartridges-for-your-printer via /by-printer,
        // (3) the brand grid — the SAME tiles /shop renders, from the SAME rows.
        //
        // Rail 3 was a hardcoded six-item category array until Sep 2026: six brands
        // out of twenty-seven, frozen at whatever was typed here in May, while /shop
        // three lines up the same file had already been moved onto `show_on_shop`
        // (ERR-192). Flipping a brand's visibility in the admin moved one surface and
        // not the other. The six tiles survive as the offline fallback below — a
        // fallback is not deleted just because it stopped being the default (ERR-158).
        async renderZeroResultsRecovery(query, navVersion, smartData) {
            // Hide both genuine/compatible sections; we'll render our own UI.
            this.elements.compatibleSection.hidden = true;
            this.elements.genuineSection.hidden = true;
            this._syncSourceColumns();
            this.elements.empty.hidden = true;
            this.elements.levelProducts.hidden = false;

            // Tear down any previous recovery panel
            const old = document.querySelector('#search-recovery');
            if (old) old.remove();

            const panel = document.createElement('div');
            panel.id = 'search-recovery';
            panel.className = 'search-recovery';
            panel.innerHTML = `
                <div class="search-recovery__head">
                    <h2 class="search-recovery__title">No results for “${Security.escapeHtml(query)}”</h2>
                    <p class="search-recovery__subtitle">Here are some ways to find what you need.</p>
                </div>
                <div class="search-recovery__rails"></div>
            `;
            const railsHost = panel.querySelector('.search-recovery__rails');
            // The panel takes the skeleton's place; appended above a skeleton
            // still on screen it pushed every placeholder card down 103px.
            this.showLoading(false);
            this.elements.levelProducts.appendChild(panel);

            // Backend `data.recovery.rails[]` lists exactly which rails to
            // fire (compat-printers when SKU lookup hit ≥1 printer, by-printer
            // when /by-printer would return ≥1 product). Pre-2026-05-11 we
            // ran a `looksLikeSku` regex + always-fire-by-printer heuristic;
            // both retired now that backend tells us upfront.
            const backendRails = Array.isArray(smartData?.recovery?.rails)
                ? smartData.recovery.rails
                : [];

            // The compat-printers rail ships its `printers: [...]` inline, so
            // we skip the second `API.getCompatiblePrinters` round-trip when
            // the payload is present. by-printer still needs a follow-up fetch
            // for the product cards.
            //
            // `kind: "popular"` is GONE from the backend as of 2026-09-28
            // (owner's decision, ERR-290) and is not rendered here: a best-seller
            // is a cartridge for a printer the visitor does not own. Any kind we
            // do not know — including a stale cached `popular` — is skipped.
            const railPromises = [];
            for (const rail of backendRails) {
                if (rail.kind === 'compat-printers') {
                    if (Array.isArray(rail.printers)) {
                        railPromises.push(Promise.resolve({ kind: 'compat', data: { compatible_printers: rail.printers } }));
                    } else {
                        const sku = rail.sku || query;
                        railPromises.push(
                            API.getCompatiblePrinters(sku)
                                .then(r => ({ kind: 'compat', data: r?.ok ? r.data : null }))
                                .catch(() => ({ kind: 'compat', data: null }))
                        );
                    }
                } else if (rail.kind === 'by-printer') {
                    const q = rail.query || query;
                    railPromises.push(
                        API.searchByPrinter(q, { limit: 6 })
                            .then(r => ({ kind: 'by-printer', data: r?.ok ? r.data : null }))
                            .catch(() => ({ kind: 'by-printer', data: null }))
                    );
                }
            }

            // Brands load ALONGSIDE the rails, not after them. API.getBrands() is
            // SWR-cached for five minutes and shared with /shop, so this is usually a
            // warm hit — but a cold one must not add a serial round trip to a page the
            // customer is already unhappy with.
            const [results] = await Promise.all([
                Promise.all(railPromises),
                this._ensureBrandsLoaded(navVersion),
            ]);
            if (navVersion !== undefined && this.navigationVersion !== navVersion) return;

            let renderedAny = false;

            for (const r of results) {
                if (r.kind === 'compat') {
                    const printers = (r.data && Array.isArray(r.data.compatible_printers)) ? r.data.compatible_printers : [];
                    if (printers.length === 0) continue;
                    const cards = printers.slice(0, 4).map(p => {
                        const name = Security.escapeHtml((typeof PrinterName !== 'undefined' && PrinterName.of(p)) || p.name || p.full_name || p.model_name || '');
                        // Canonical printer URL per brand-canonical audit (May
                        // 2026): /shop?brand=&printer_slug=. compatible_printers
                        // ships brand.slug + brand_name, so buildPrinterUrl in
                        // strict mode always yields the branded shape. If a
                        // future payload is missing brand, hide the card rather
                        // than emit a non-canonical <a> (these tiles are
                        // publicly indexed via /shop search-result pages).
                        const href = (typeof buildPrinterUrl === 'function')
                            ? buildPrinterUrl(p)
                            : null;
                        if (!href) return '';
                        return `<a class="recovery-printer-card" href="${Security.escapeAttr(href)}">
                                    <span class="recovery-printer-card__name">${name}</span>
                                </a>`;
                    }).filter(Boolean).join('');
                    if (!cards) continue;
                    renderedAny = true;
                    railsHost.insertAdjacentHTML('beforeend', `
                        <section class="search-recovery__rail">
                            <h3 class="search-recovery__rail-title">This cartridge fits these printers</h3>
                            <div class="search-recovery__rail-grid">${cards}</div>
                        </section>
                    `);
                } else if (r.kind === 'by-printer') {
                    const list = (r.data && Array.isArray(r.data.products)) ? r.data.products : [];
                    if (list.length === 0) continue;
                    renderedAny = true;
                    const cards = list.slice(0, 6).map((p, i) => Products.renderCard(p, i)).join('');
                    railsHost.insertAdjacentHTML('beforeend', `
                        <section class="search-recovery__rail">
                            <h3 class="search-recovery__rail-title">Cartridges for your printer</h3>
                            <div class="search-recovery__rail-grid product-grid">${cards}</div>
                        </section>
                    `);
                }
            }

            // Rail 3: the brand grid — always render as the safety net.
            //
            // Same rows, same rule, same order and same logo CSS as /shop's own grid:
            // `_shopBrandTiles()` is the one place that answers "which brands do we
            // show?", so one admin write to `show_on_shop` moves BOTH surfaces.
            //
            // Anchors, not the <button> + pushState that renderBrands() uses. That
            // button only works inside the drilldown state machine; this page is
            // publicly indexed and its tiles have to survive a middle-click.
            //
            // Deliberately NO per-brand count: _loadBrandCounts() would fire up to
            // twenty-seven /api/products/counts requests off a page the customer
            // reached by failing, against a rate limiter shared with the whole
            // storefront. A count is cosmetic; getting them out of here is not.
            const brandTiles = this._shopBrandTiles();
            if (brandTiles && brandTiles.length > 0) {
                const brandCards = brandTiles.map((b) => {
                    const slug = b.slug || b.id || '';
                    if (!slug) return '';
                    const displayName = this.brandName(slug) || b.name || slug;
                    // brandLogoImg sanitizes with '' as the fallback rather than
                    // sanitizeUrl's default '#': a rejected URL must render the brand
                    // NAME, not an <img src="#"> that re-requests this page.
                    // `.drilldown-box__logo` is reused from pages.css so the per-slug
                    // heights AND the base max-height cap apply here for free — the cap
                    // is what keeps a logo we have no rule for (Brother's PNG is
                    // 3461x809) from blowing the tile apart.
                    const inner = this.brandLogoImg(slug, displayName, { lazy: true })
                        || `<span class="drilldown-box__name">${Security.escapeHtml(displayName)}</span>`;
                    return `<a class="recovery-tile recovery-tile--brand" href="/shop?brand=${encodeURIComponent(slug)}">${inner}</a>`;
                }).filter(Boolean).join('');
                railsHost.insertAdjacentHTML('beforeend', `
                    <section class="search-recovery__rail">
                        <h3 class="search-recovery__rail-title">Browse by brand</h3>
                        <div class="search-recovery__rail-grid search-recovery__rail-grid--brands">${brandCards}</div>
                    </section>
                `);
            } else {
                // LOUD, not silent. Two ways to land here and both are worth saying
                // out loud: /api/brands was unreadable (so these tiles are frozen at
                // the last deploy), or it answered and NO row is flagged show_on_shop
                // — in which case /shop's own grid is empty too and this page is the
                // second symptom, not the problem.
                DebugLog.error('[brands] zero-results recovery could not read the shop brand grid '
                    + `(${this._brandsAreOffline ? '/api/brands unreadable' : 'no row has show_on_shop'})`
                    + ' — falling back to the six hardcoded category tiles.');
                const categoryTiles = [
                    { label: 'Brother Ink',   href: '/shop?brand=brother&category=ink' },
                    { label: 'HP Toner',      href: '/shop?brand=hp&category=toner' },
                    { label: 'Canon Ink',     href: '/shop?brand=canon&category=ink' },
                    { label: 'Epson Ink',     href: '/shop?brand=epson&category=ink' },
                    { label: 'Samsung Toner', href: '/shop?brand=samsung&category=toner' },
                    { label: 'OKI Toner',     href: '/shop?brand=oki&category=toner' },
                ];
                const categoryCards = categoryTiles.map(p =>
                    `<a class="recovery-tile" href="${Security.escapeAttr(p.href)}">${Security.escapeHtml(p.label)}</a>`
                ).join('');
                railsHost.insertAdjacentHTML('beforeend', `
                    <section class="search-recovery__rail">
                        <h3 class="search-recovery__rail-title">Browse by category</h3>
                        <div class="search-recovery__rail-grid">${categoryCards}</div>
                    </section>
                `);
            }

            // Rail 4: the printer finder — always. When the backend sends no
            // `recovery` at all (neither printer rail applies) this and the brand
            // grid are the whole answer, and the backend asked for the printer
            // finder and contact help there (ERR-290). Contact is NOT repeated
            // here: html/shop.html's `.need-help` box (phone + email) already sits
            // under every /search page, and a second copy one screen above it is
            // noise. Static link: no request, cannot fail.
            railsHost.insertAdjacentHTML('beforeend', `
                <section class="search-recovery__rail search-recovery__rail--help">
                    <h3 class="search-recovery__rail-title">Still can’t find it?</h3>
                    <div class="search-recovery__rail-grid">
                        <a class="recovery-tile" href="/?scroll=ink-finder">Find cartridges by printer model</a>
                    </div>
                </section>
            `);

            // Bind add-to-cart on any product cards in the by-printer rail
            if (typeof Products !== 'undefined' && Products.attachCardListeners) {
                Products.attachCardListeners(railsHost);
            }

            // If even the brand/category tiles didn't render (unreachable, but safe),
            // fall back to the legacy empty state.
            if (!renderedAny && railsHost.children.length === 0) {
                panel.remove();
                this.showEmpty(`No products found for "${query}".`);
            }
        },

        // Get color style (delegates to shared ProductColors utility)
        getColorStyle(colorName) {
            // Use shared utility with default gray fallback for unknown colors
            return ProductColors.getStyle(colorName, 'background-color: #e0e0e0;');
        },

        // `isValuePack()` was DELETED here in Aug 2026 (ERR-141). It had zero
        // call sites and classified `color === 'colour'`, `color === 'cmyk'`
        // and any name containing ' pack' / 'multi' / 'bundle' as a pack — so
        // the day anyone wired it up it would have mislabelled all 35 live
        // Tri-Colour SINGLES as multi-cartridge packs. The tested answers are
        // `ProductSort.packRank(product)` (reads `pack_type`) and
        // `ProductSort.PACK_NAME_REGEX_3` / `_4`, both in js/utils.js.

        // Render products with the canonical (code → yield → color) override.
        //
        // The May 2026 catalog overhaul makes the backend authoritative for
        // `(accessoryTier, yieldTier, seriesBase, colorOrder, packRank, name)`.
        // The storefront then imposes the customer-facing convention:
        //
        //   645    K, C, M, Y, CMY, KCMY      ← std yield      row 1
        //   645XL  K, C, M, Y, CMY, KCMY      ← XL/HY yield    row 2
        //   645XXL K, C, M, Y, CMY, KCMY      ← XXL yield      row 3
        //
        // `ProductSort.byCodeThenColor` groups by familyKey (preserving
        // backend order between families), then forces yield ascending and
        // color into K→KCMY canonical order. `rowBreakIndices` returns the
        // boundaries where (familyKey, yieldTier) changes; we splice in a
        // zero-height flex breaker so each yield-code starts a fresh row in
        // the wrapping flex grid.
        //
        // Spec: readfirst/code-yield-grouping-may2026.md
        // Pinned by tests/code-yield-grouping-may2026.test.js.
        /**
         * Client-side comparator for the Filter & Sort sheet. Never computes or
         * mutates prices — it reads the backend's canonical `retail_price`
         * (GST-inclusive) and `name` only. Missing prices sink to the bottom in
         * both directions so a null price can't hijack the top of the list.
         */
        _sortProductsBy(list, mode) {
            const arr = list.slice();
            const priceOf = (p) => {
                const n = parseFloat(p.retail_price);
                return Number.isFinite(n) ? n : null;
            };
            const nameOf = (p) => (p.name || '').toLowerCase();
            const byPrice = (dir) => (a, b) => {
                const pa = priceOf(a); const pb = priceOf(b);
                if (pa === null && pb === null) return 0;
                if (pa === null) return 1;   // nulls last
                if (pb === null) return -1;
                return dir * (pa - pb);
            };
            switch (mode) {
                case 'price_asc':  arr.sort(byPrice(1)); break;
                case 'price_desc': arr.sort(byPrice(-1)); break;
                case 'name_asc':   arr.sort((a, b) => nameOf(a).localeCompare(nameOf(b))); break;
                case 'name_desc':  arr.sort((a, b) => nameOf(b).localeCompare(nameOf(a))); break;
                case 'printer_fit': {
                    // Item 46. Stock rank from getStockStatus (the ONE stock
                    // reader, ERR-263): buyable 0, unknown 1, contact-us 2. Then
                    // accessoryTier (cartridges 0, drums 1, parts 2, other 3),
                    // then price ascending (nulls last). Where two compatibles
                    // replace the same OEM part the cheaper one therefore leads.
                    // Ties keep the server's order (index), so this is stable on
                    // every engine.
                    const stockRank = (p) => {
                        const st = (typeof getStockStatus === 'function') ? getStockStatus(p) : null;
                        if (!st || st.known === false) return 1;
                        return st.class === 'in-stock' ? 0 : 2;
                    };
                    const tier = (p) => ((typeof ProductSort !== 'undefined' && ProductSort.accessoryTier)
                        ? ProductSort.accessoryTier(p) : 0);
                    const price = byPrice(1);
                    const keyed = arr.map((p, i) => ({ p, i, s: stockRank(p), t: tier(p) }));
                    keyed.sort((a, b) => (a.s - b.s) || (a.t - b.t) || price(a.p, b.p) || (a.i - b.i));
                    return keyed.map((k) => k.p);
                }
            }
            return arr;
        },

        /**
         * Compatible on TOP, Genuine underneath (2026-10-13; was side by side).
         * Whether BOTH sources have rows is decided HERE, in one place, from the
         * sections' `hidden` state. It writes --split (both) / --single (one)
         * on the wrapper, which tests and probes read off the DOM, and shows
         * the #source-jump button only when there is a Compatible section to
         * jump past. Neither modifier changes the grid any more.
         *
         * Called after every `section.hidden = …` assignment, which means twice
         * per paint (once per section). Both calls are synchronous in the same
         * task, so the first one's half-answer never reaches the screen.
         */
        _syncSourceColumns() {
            const wrap = this.elements.sourceSections;
            if (!wrap) return;
            const shown = ['compatibleSection', 'genuineSection']
                .filter((k) => this.elements[k] && !this.elements[k].hidden).length;
            wrap.classList.toggle('products-sections--split', shown === 2);
            wrap.classList.toggle('products-sections--single', shown !== 2);
            // The jump buttons only mean something when both sections are there.
            for (const k of ['sourceJump', 'sourceJumpCompatible']) {
                if (this.elements[k]) this.elements[k].hidden = shown !== 2;
            }
            // A receipt roll is no compatible cartridge (ERR-368): its column
            // keeps the heading but drops the COMPATIBLE badge. ONE writer.
            const badge = wrap.querySelector('.products-section__badge--compatible');
            if (badge) badge.hidden = this._isReceiptListing();
        },

        renderProducts(products, container, section, isCompatible = false, _options = {}) {
            container.innerHTML = '';

            // Mobile Filter & Sort refinements (mobile-ux-audit-jul2026 §2b).
            // Applied here so EVERY product-list level (code drilldown, printer,
            // printer-model, search results, paper) inherits it — they all funnel
            // through renderProducts. 'recommended' preserves the server-canonical
            // byCodeThenColor yield-grouping + row breaks; an explicit price/name
            // sort flattens to a single sorted run (grouping no longer applies).
            // The in-stock filter narrows `products` in place first so the
            // byCodeThenColor(products) grouping below still sees the same array.
            if (this.state.inStock) {
                products = products.filter((p) => {
                    const st = (typeof getStockStatus === 'function') ? getStockStatus(p) : null;
                    return !st || st.class === 'in-stock';
                });
            }

            if (products.length === 0) {
                section.hidden = true;
                this._syncSourceColumns();
                return;
            }

            section.hidden = false;
            this._syncSourceColumns();

            // ERR-133 — direct hits first, "also fits your machine" rows after,
            // applied AFTER the sort because this is the only place row order is
            // actually decided. A "for use in" row (match_reason:"compatibility")
            // is a weaker answer than a name/SKU hit, so it must never sit above
            // one inside the same section.
            //
            // This has to live here, not on the flat /smart array: loadSearchResults
            // re-partitions rows by `source` into the Compatible and Genuine
            // sections and each section is re-sorted below, so ANY ordering imposed
            // upstream is discarded before it reaches the DOM. Verified in a real
            // browser 2026-07-30 — an earlier attempt to order the flat array was a
            // measurable no-op.
            //
            // Still not the client re-rank the search path forbids: it never
            // compares two rows' relevance_score, and byCodeThenColor's ordering is
            // preserved inside each group. Runs before rowBreakIndices so the
            // yield-group breaks are computed against the final order. A no-op on
            // every surface that has no compat rows, which is all of them except
            // search.
            // ERR-286: the backend says the ranking fix landed (q=AP1000 now
            // returns G45BK, G45BK-2PK, then the three tier-3 ribbons), which
            // makes this a no-op on today's payload. Kept, not retired: a
            // stable partition cannot reorder rows already in that order, and
            // proving the no-op needs a live search, which writes to prod
            // analytics (ERR-254/271).
            const compatLast = (rows) => {
                const split = partitionCompatRows(rows);
                return split.compat.length ? split.direct.concat(split.compat) : rows;
            };

            const sortMode = this.state.sort || 'recommended';
            let sortedProducts;
            let breaks;
            if (sortMode !== 'recommended') {
                sortedProducts = compatLast(this._sortProductsBy(products, sortMode));
                breaks = new Set(); // flat sorted run — no yield-group row breaks
            } else if (this.state.level === 'printer-products') {
                // Item 46 (checklist 2026-10-22): a printer page sells what fits.
                // Buyable first, cartridges before drums/parts, then cheapest —
                // inside each source section, and the Compatible section already
                // renders above Genuine (ERR-327). Printer pages convert ~1.3%
                // against 4.2% for other landings. Flat run, no yield-group breaks.
                sortedProducts = compatLast(this._sortProductsBy(products, 'printer_fit'));
                breaks = new Set();
            } else if (products.every((p) => p && p.product_type === 'receipt_roll')) {
                // ERR-368 — the API already orders rolls by paper (bond,
                // carbonless, thermal) then size; byCodeThenColor would regroup
                // them by name-derived "families" (handoff: do not re-sort).
                sortedProducts = products;
                breaks = new Set();
            } else {
                // ERR-301: the yield the ad asked for (288XL) leads each family.
                const _intent = this._freshIntent();
                sortedProducts = compatLast((typeof ProductSort !== 'undefined' && ProductSort.byCodeThenColor)
                    ? ProductSort.byCodeThenColor(products, { preferYield: _intent ? _intent.yieldPref : null })
                    : products);
                breaks = (typeof ProductSort !== 'undefined' && ProductSort.rowBreakIndices)
                    ? new Set(ProductSort.rowBreakIndices(sortedProducts))
                    : new Set();
            }

            // Two rows a shopper cannot tell apart get their SKU printed on the
            // card (ERR-195). Runs on the SORTED list so a group is always
            // adjacent, and marks only — it never filters or reorders.
            if (typeof ProductIdentity !== 'undefined') ProductIdentity.markLookalikes(sortedProducts);

            sortedProducts.forEach((product, i) => {
                if (breaks.has(i)) {
                    const breaker = document.createElement('div');
                    breaker.className = 'products-row__break';
                    breaker.setAttribute('aria-hidden', 'true');
                    container.appendChild(breaker);
                }
                const card = this.createProductCard(product, isCompatible, i);
                container.appendChild(card);
            });
            // Item 43.1 (ERR-369): the first product card is on the page — one
            // `grid_ready <ms>` per page load (ClientBeacon dedupes later grids).
            if (sortedProducts.length && typeof ClientBeacon !== 'undefined') ClientBeacon.gridReady();
            // Item 46.4 (ERR-377): the promise line under each Add on a printer
            // page. Here so a sort / filter re-render refills its slots too.
            // async: a fault becomes a rejection, never a throw into the grid.
            if (typeof this.renderPromiseLines === 'function') this.renderPromiseLines(container).catch(() => {});

            // Bind image error fallback handlers
            if (typeof Products !== 'undefined' && Products.bindImageFallbacks) {
                Products.bindImageFallbacks(container);
            }

            // ONE delegated quantity-stepper listener for the whole grid
            // (ERR-218). The − and + move a local number and touch neither the
            // cart nor the network; only the CTA mutates, once, with the whole
            // quantity. onChange re-resolves the bulk ladder the card is already
            // showing, so "BULK PRICE $17.75 ea" becomes a live answer to the
            // quantity in the box rather than a standing advertisement.
            if (typeof QtyStepper !== 'undefined') {
                QtyStepper.bind(container, {
                    onChange: (qty, card) => {
                        if (typeof Business !== 'undefined' && Business.syncCardQuantity) {
                            Business.syncCardQuantity(card, qty);
                        }
                    }
                });
            }

            // Bulk-price overlay, for every shopper. ingest() takes the ladder
            // straight off the payload this grid was rendered from, so the
            // overlay costs no request; the card renderer itself stays
            // synchronous and untouched.
            if (typeof Business !== 'undefined') {
                Business.ingest(products);
                Business.decorateCards(container).catch(e =>
                    DebugLog.warn('[Shop] bulk pricing overlay failed:', e && e.message));
            }
        },

        createProductCard(product, isCompatible, index) {
            // First row of the results grid loads eagerly at high priority — it
            // is the landing page's LCP candidate on /ink-cartridges and /shop
            // (conversion handoff 2026-09-23 §2). Mirrors Products.renderCard's
            // `index < 4` rule (products.js); everything after stays lazy.
            // Priority belongs to the first 4 images of the PAGE, not of each section
            // (index restarts per section): count what is already high-priority.
            const loadAttrs = typeof index === 'number' && index < 4
                && (typeof document.querySelectorAll !== 'function'
                    || document.querySelectorAll('img[fetchpriority="high"]').length < 4)
                ? 'fetchpriority="high" decoding="async"'
                : 'loading="lazy" decoding="async"';
            const card = document.createElement('article');
            card.className = 'product-card';
            // Business-pricing overlay finds cards by SKU (see Business.decorateCards).
            if (product && product.sku) card.setAttribute('data-sku', product.sku);

            // Use retail_price from backend API
            const price = product.retail_price || 0;
            // Savings fields: backend now sends original_price + discount_amount +
            // discount_percent on every discounted product (May 2026 enrichment —
            // search-enrichment-may2026.md). Fall back to compare_price for
            // legacy responses (e.g. /by-printer RPC path may omit these). Never
            // compute the discount client-side when the backend has supplied the
            // canonical numbers — the backend does GST-aware rounding that a
            // client-side `compare - retail` won't replicate.
            const originalPrice = product.original_price != null
                ? product.original_price
                : (product.compare_price && product.compare_price > price ? product.compare_price : null);
            const discountAmount = product.discount_amount != null
                ? product.discount_amount
                : (originalPrice ? originalPrice - price : null);
            const discountPercent = product.discount_percent != null
                ? product.discount_percent
                : (originalPrice && originalPrice > 0 ? Math.round(((originalPrice - price) / originalPrice) * 100) : null);
            const showDiscount = originalPrice && originalPrice > price;

            // GST trust label is the static "Incl. GST" copy (no dollar
            // breakdown — pinned by tests/inc-gst-amount-removed.test.js).
            const stockStatus = getStockStatus(product);
            const inStock = stockStatus.class === 'in-stock';
            const brandName = product.brand?.name || '';
            const color = product.color || '';

            // Keep full product name including "Compatible" prefix; de-double the
            // redundant compact code token in genuine names (display only —
            // stored name/slug untouched). See ProductName in utils.js.
            const displayName = (typeof ProductName !== 'undefined') ? ProductName.clean(product) : (product.name || '');

            // Show product image if available, otherwise color block for compatible only, or placeholder for genuine
            const placeholderSvg = `<svg width="60" height="60" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1">
                        <rect x="6" y="2" width="12" height="20" rx="2"/>
                        <path d="M9 6h6M9 10h6"/>
                    </svg>`;
            let imageContent;
            // Prefer the backend's optimized image fields (mobile-ux-audit-jul2026
            // §3a/§6), falling back to the hand-built /api/images/optimize URLs.
            // Must stay in parity with Products.getProductImageHTML (products.js).
            const resolvedImageUrl = product.image_thumbnail_url
                || (typeof storageUrl === 'function' ? storageUrl(product.image_url) : product.image_url);
            const srcsetAttr = product.image_srcset
                || (typeof imageSrcset === 'function' && product.image_url ? imageSrcset(product.image_url) : '');
            const sizesAttr = '(max-width: 480px) 200px, (max-width: 768px) 300px, 400px';
            const colorStyle = ProductColors.getProductStyle(product);
            // Get raw (non-optimized) image URL for fallback when optimization endpoint fails (429/error)
            const rawImageUrl = product.image_url && typeof storageUrlRaw === 'function' ? storageUrlRaw(product.image_url) : product.image_url;
            // Stale-swatch fallback — see Products.getProductImageHTML in
            // products.js for the rationale. We strip the static swatch image
            // and fall through to a freshly-styled color block whenever the
            // canonical `color` is set, so admin color edits propagate
            // visually without an image re-upload.
            const swatchStale = ProductColors.isPlaceholderSwatchImage(product.image_url) && colorStyle;
            // Parity with Products.getProductImageHTML: a receipt roll rides in
            // the compatible column but is no cartridge, so it never gets the
            // colour block — no photo ⇒ the neutral placeholder (ERR-368).
            const colourTile = isCompatible
                && !(typeof BrandSource !== 'undefined' && BrandSource.isSourceless(product));
            if (resolvedImageUrl && resolvedImageUrl !== '/assets/images/placeholder-product.svg' && !swatchStale) {
                const srcsetHtml = srcsetAttr ? ` srcset="${Security.escapeAttr(srcsetAttr)}" sizes="${sizesAttr}"` : '';
                const rawAttr = rawImageUrl && rawImageUrl !== resolvedImageUrl ? ` data-raw-src="${Security.escapeAttr(rawImageUrl)}"` : '';
                // COMPATIBLE-ONLY colour fallback (ERR-143) — see
                // Products.getProductImageHTML. Gating on `colorStyle` alone
                // let a genuine card reveal a striped tile when its image
                // failed to load, which is the one path the
                // genuine-no-colour-tile invariant was never tested on.
                if (colorStyle && colourTile) {
                    imageContent = `<img src="${Security.escapeAttr(resolvedImageUrl)}" alt="${Security.escapeAttr(product.name)}"${srcsetHtml} ${loadAttrs} data-fallback="color-block"${rawAttr}>
                        <div class="product-card__color-block" style="${colorStyle}; display: none;"></div>`;
                } else {
                    // ERR-301: a genuine image that fails to load falls back to
                    // the GENUINE tile (hidden sibling) before the placeholder.
                    const fallbackTile = (!isCompatible && typeof BrandSource !== 'undefined') ? BrandSource.tile(product, { hidden: true }) : '';
                    imageContent = `<img src="${Security.escapeAttr(resolvedImageUrl)}" alt="${Security.escapeAttr(product.name)}"${srcsetHtml} ${loadAttrs} data-fallback="placeholder"${rawAttr}>${fallbackTile}`;
                }
            } else if (colourTile) {
                imageContent = `<div class="product-card__color-block" style="${colorStyle || 'background-color: #1a1a1a;'}"></div>`;
            } else {
                // ERR-301: a GENUINE row with no photo gets the brand tile, not
                // the grey "No Image" box. Gated on the row's own source
                // (BrandSource), not on the section it landed in — an
                // unknown-source row sits in this section too, and keeps the
                // placeholder.
                imageContent = (typeof BrandSource !== 'undefined' && BrandSource.tile(product))
                    || `<img src="/assets/images/placeholder-product.svg" alt="${Security.escapeAttr(product.name)}" loading="lazy">`;
            }

            // Check if product is already a favourite
            const isFav = typeof Favourites !== 'undefined' && Favourites.isFavourite && Favourites.isFavourite(product.id);

            // compat-search-jul2026 — "Fits <model>" badge when /smart surfaced
            // this product via its free-text "for use in" compatibility list.
            // Backend tags such rows match_reason:"compatibility" +
            // matched_token:"<the machine the user searched>" (e.g. q=VP6000 →
            // the AP800 ribbon 307.11). The badge answers "why is this here when
            // I searched VP6000?"; the tooltip
            // carries the full "Compatible with <model>" phrase.
            const compatMatchBadge = (product.match_reason === 'compatibility' && product.matched_token)
                ? `<span class="product-card__badge product-card__badge--compat-match" title="Compatible with ${Security.escapeAttr(product.matched_token)}">Fits ${Security.escapeHtml(product.matched_token)}</span>`
                : '';

            // search-ux-frontend-jul2026 §1 — "Suggested" chip for a partial
            // semantic set (some but not all rows are natural-language best
            // guesses). loadSearchResults tags `_suggestedChip` on the semantic
            // rows; an all-semantic set gets one section notice instead of N
            // chips, so nothing is tagged there.
            const suggestedBadge = product._suggestedChip
                ? `<span class="product-card__badge product-card__badge--suggested" title="Suggested match for your search">Suggested</span>`
                : '';

            // source-chip-removal-may2026.md — the per-card
            // COMPATIBLE/GENUINE chip is retired. The section heading above
            // each grid (e.g. "Brother Compatible Inkjet Cartridges") and
            // the product name itself already declare source; the per-card
            // chip was redundant. The compat-match + suggested chips keep the
            // top-left chip-stack alive.

            // Spec §4 — bundle-pack visual differentiation.
            const packTypeRibbon = (() => {
                const pt = (product.pack_type || '').toLowerCase();
                // Value-pack ribbon (conversion handoff 2026-09-27 §8.4): the
                // pack should read as the better buy, not a dearer single.
                // "Three-colour value pack" / "Four-colour value pack" from
                // ProductColors.packLabel — same label as products.js.
                if (pt === 'value_pack') return `<span class="product-card__ribbon product-card__ribbon--value-pack">${Security.escapeHtml(ProductColors.packLabel(product))}</span>`;
                if (pt === 'multipack')  return `<span class="product-card__ribbon product-card__ribbon--multipack">Multipack</span>`;
                return '';
            })();

            // Prefer backend-supplied canonical_url (absolute). Reduce to a
            // path so router-based navigation stays in-app, falling back to the
            // legacy slug/sku reconstruction when canonical_url is missing.
            const cardHref = (() => {
                const base = (() => {
                    if (product.canonical_url) {
                        try { return new URL(product.canonical_url).pathname; }
                        catch (_) { return product.canonical_url; }
                    }
                    return product.slug && product.sku
                        ? `/products/${encodeURIComponent(product.slug)}/${encodeURIComponent(product.sku)}`
                        : `/p/${encodeURIComponent(product.sku || '')}`;
                })();
                // Carry printer context through to the PDP
                // (traffic-conversion-jul2026 §3). When the shopper is browsing
                // /shop?brand=…&printer_slug=…, the PDP can ask the backend for
                // `bought_for_this_printer` — "14 bought in the last 90 days for
                // your Brother MFC-J5330DW" — which is only computable if it
                // knows WHICH printer the shopper came from. Nothing carried it
                // before this, so the field could never have been returned.
                //
                // Safe for SEO: the PDP's <link rel=canonical> is built from the
                // backend's canonical_url, which never includes the param.
                const ctx = this.state && this.state.printer;
                if (!ctx || base.indexOf('?') !== -1) return base;
                return `${base}?printer_slug=${encodeURIComponent(ctx)}`;
            })();

            // Info-row pills (rendered as a tight horizontal strip beneath the
            // image — never on top of the photo). Empty string when neither
            // pill applies, so the layout collapses cleanly. Free-shipping
            // qualification is delegated to qualifiesForFreeShipping (api.js)
            // so the threshold matches Config + cart + PDP surfaces.
            const showSavingsPill = showDiscount && discountAmount != null;
            const showFreeShipPill = qualifiesForFreeShipping(product);
            const sale = SaleOffer.read(product); // limited-unit sale (ERR-427)
            // FREE SHIPPING is rendered first so it always sits on the top
            // line of the info-row — gives a consistent visual baseline across
            // cards that have both pills vs only one.
            // Aggregate review stars (traffic-conversion-jul2026 §1). The shop
            // grid is the highest-traffic card surface on the site and was the
            // ONLY renderer without them — Products.renderCard (search dropdown,
            // PDP related, recovery rail) has carried this block since Jun 2026.
            //
            // The gate is deliberately byte-identical to js/products.js: render
            // ONLY when review_count > 0. A product with no reviews shows
            // nothing at all — no empty star row, no "0 reviews". Review volume
            // is low today, so almost every card takes the empty branch; this
            // lights up on its own as the review-request emails land.
            //
            // _miniStars is reused rather than re-implemented so the two
            // renderers cannot drift; products.js loads before shop-page.js on
            // every page that has a grid, but the guard keeps this defensive.
            const ratingHTML = (product.average_rating && product.review_count > 0 && typeof Products !== 'undefined')
                ? `<div class="product-card__rating">${Products._miniStars(Math.round(parseFloat(product.average_rating)))} <span class="product-card__review-count">(${parseInt(product.review_count, 10)})</span></div>`
                : '';

            const infoRowHTML = (showSavingsPill || showFreeShipPill)
                ? `<div class="product-card__info-row">
                        ${showFreeShipPill ? '<span class="product-card__free-shipping">Free Shipping</span>' : ''}
                        ${showSavingsPill ? `<span class="product-card__savings">Save ${formatPrice(discountAmount)}${(discountPercent && !((product.pack_type || '').toString().toLowerCase() === 'value_pack' || (product.pack_type || '').toString().toLowerCase() === 'multipack')) ? ` (${discountPercent}%)` : ''}</span>` : ''}
                    </div>`
                : '';

            card.innerHTML = `
                <a href="${Security.escapeAttr(cardHref)}" class="product-card__link">
                    <div class="product-card__image-wrapper">
                        ${imageContent}
                        ${(compatMatchBadge || suggestedBadge) ? `<div class="product-card__chip-stack">${compatMatchBadge}${suggestedBadge}</div>` : ''}
                        ${packTypeRibbon}
                    </div>
                    <div class="product-card__content">
                        ${infoRowHTML}
                        <h3 class="product-card__title" title="${Security.escapeAttr(displayName)}">${Security.escapeHtml(displayName)}</h3>
                        ${product._lookalikeSku ? `<p class="product-card__sku">SKU ${Security.escapeHtml(product._lookalikeSku)}</p>` : ''}
                        ${ratingHTML}
                        <div class="product-card__footer">
                            <div class="product-card__footer-row">
                                ${color ? `<span class="product-card__color">${Security.escapeHtml(color)}</span>` : '<span></span>'}
                                <span class="product-card__stock product-card__stock--${stockStatus.class}">${Security.escapeHtml(stockStatus.text)}</span>
                            </div>
                            <div class="product-card__footer-row">
                                <div class="product-card__pricing">
                                    <span class="product-card__price">${formatPrice(sale ? sale.price : price)}</span>
                                    ${sale ? ` <span class="product-card__compare-price" aria-label="Normal price ${formatPrice(sale.normal)}">${formatPrice(sale.normal)}</span>`
                                        : showDiscount ? ` <span class="product-card__compare-price" aria-label="Was ${formatPrice(originalPrice)}">${formatPrice(originalPrice)}</span>` : ''}
                                    ${sale ? `<span class="product-card__sale-left" data-testid="card-sale-left">${Security.escapeHtml(SaleOffer.leftLabel(sale))}</span>` : ''}
                                    ${price > 0 ? `<span class="product-card__gst">Incl. GST</span>` : ''}
                                </div>
                                ${(() => {
                                    // contact-button-may2026.md — any OOS product
                                    // (out_of_stock, contact_us, or
                                    // stock_quantity≤0) renders ONE primary
                                    // "Contact us" CTA navigating to /contact. The
                                    // waitlist_available field is intentionally
                                    // ignored; the waitlist API stays mounted but
                                    // no UI surface calls it. Spec wants <a> for
                                    // anchor semantics; we render <button> because
                                    // the card is wrapped in a parent <a> and a
                                    // nested <a> auto-closes the outer one,
                                    // breaking the layout. The handler below
                                    // navigates to /contact and stops the bubble.
                                    // ERR-263: same object as the pill (stockStatus,
                                    // via `inStock` above). One precedence order, in
                                    // getStockStatus() — never re-derived here.
                                    const oos = !inStock;
                                    if (oos) {
                                        return `<button type="button"
                                                class="btn btn--primary btn--sm product-card__cart-btn product-card__contact-btn"
                                                data-action="contact"
                                                aria-label="Contact us about ${Security.escapeAttr(displayName)}">
                                            Contact us
                                        </button>`;
                                    }
                                    // type="button" — defensive against any future surface
                                    // (search dropdown, modal) that mounts the shop card list
                                    // inside a <form>. Bare <button> defaults to type="submit"
                                    // and would become an implicit-Enter target.
                                    // Pinned by tests/search-enter-key-may2026.test.js.
                                    // ERR-218: the CTA shares a row with a quantity
                                    // stepper and the visible label shortens to
                                    // "Add" / "Add 3" — the row is 140.3px wide and
                                    // "Add to Cart" needs 95.4px of it beside a 76px
                                    // stepper. The aria-label keeps the full sentence.
                                    const hasStepper = typeof QtyStepper !== 'undefined';
                                    if (!hasStepper && typeof DebugLog !== 'undefined') {
                                        DebugLog.error('QtyStepper missing — shop cards fall back to single-unit add (ERR-218)');
                                    }
                                    const ctaText = hasStepper ? QtyStepper.ctaLabel(1) : 'Add to Cart';
                                    const ctaAria = hasStepper
                                        ? QtyStepper.ctaAriaLabel(1, displayName)
                                        : `Add ${displayName} to cart`;
                                    // data-track (item 43.2, ERR-369): the grid Add files the
                                    // same add_to_cart click the PDP does, with the product id.
                                    const cta = `<button type="button" class="btn btn--primary btn--sm product-card__cart-btn"
                                            data-track="add_to_cart:${Security.escapeAttr(String(product.id))}"
                                            data-product-id="${product.id}"
                                            data-product-name="${Security.escapeAttr(displayName)}"
                                            aria-label="${Security.escapeAttr(ctaAria)}">
                                        ${Security.escapeHtml(ctaText)}
                                    </button>`;
                                    if (!hasStepper) return cta;
                                    return `<div class="product-card__buy">${QtyStepper.markup({ value: 1, stock: SaleOffer.stockOf(product) })}${cta}</div>`;
                                })()}
                            </div>
                        </div>
                        ${inStock && this.state.level === 'printer-products' ? '<p class="product-card__promise" data-promise hidden></p>' : ''}
                    </div>
                </a>
                <button type="button" class="favourite-btn product-card__fav-btn ${isFav ? 'favourite-btn--active' : ''}"
                        data-product-id="${Security.escapeAttr(product.id)}"
                        data-product-sku="${Security.escapeAttr(product.sku || '')}"
                        data-product-name="${Security.escapeAttr(displayName)}"
                        data-product-price="${Security.escapeAttr(price)}"
                        data-product-image="${Security.escapeAttr(resolvedImageUrl || '')}"
                        data-product-brand="${Security.escapeAttr(brandName)}"
                        data-product-color="${Security.escapeAttr(color)}"
                        aria-pressed="${isFav}"
                        title="${isFav ? 'Remove from favourites' : 'Add to favourites'}">
                    <svg class="favourite-btn__icon favourite-btn__icon--outline" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                        <path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/>
                    </svg>
                    <svg class="favourite-btn__icon favourite-btn__icon--filled" width="20" height="20" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="2">
                        <path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/>
                    </svg>
                </button>
            `;

            // Add cart button event listener.
            //   - Contact-us (OOS CTA per contact-button-may2026.md): navigate
            //     to /contact and stop the click bubbling up to the wrapping
            //     card-link <a> (which targets the PDP).
            //   - Add-to-cart: standard handler.
            const cartBtn = card.querySelector('.product-card__cart-btn');
            if (cartBtn && cartBtn.dataset.action === 'contact') {
                cartBtn.addEventListener('click', (e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    window.location.href = '/contact';
                });
            } else if (cartBtn) {
                cartBtn.addEventListener('click', async (e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    await this.addToCart(product, cartBtn);
                });
            }

            return card;
        },

        // Add to cart functionality using Cart.addItem (server-first)
        async addToCart(product, button) {
            const originalText = button.textContent;
            // ERR-218: read the stepper BEFORE the button goes busy, and hold the
            // value — the shopper can keep tapping + while the request is in
            // flight, and what we add must be what the label said when clicked.
            const quantity = (typeof QtyStepper !== 'undefined') ? QtyStepper.read(button) : 1;
            if (typeof QtyStepper !== 'undefined') QtyStepper.busy(button, true);
            button.textContent = 'Adding...';
            button.disabled = true;

            try {
                // Use Cart.addItem - server-first for authenticated users,
                // localStorage for guest users
                const result = await Cart.addItem({
                    id: product.id,
                    name: product.name,
                    price: product.retail_price || 0,
                    sku: product.sku || '',
                    image: typeof storageUrl === 'function' ? storageUrl(product.image_url) : (product.image_url || ''),
                    brand: product.brand?.name || '',
                    color: product.color || '',
                    quantity,
                    product_source: product.source || null,
                    // Item 17: the cart caps the new line at stock at once.
                    stock_quantity: SaleOffer.stockOf(product),
                    // The printer hub the shopper is browsing, if any
                    // (data-tracking-capture aug2026 §1.2). `state.printer` is
                    // the parsed ?printer_slug= at :853 — the same value already
                    // appended to every product-card href.
                    printer_slug: (this.state && this.state.printer) || null
                });
                // A refusal (ok:false) was rolled back and toasted by addItem; the
                // button must not then claim "Added!" (ERR-321). The catch resets it.
                if (result && result.ok === false) throw new Error(result.error || 'Add refused');

                button.textContent = 'Added!';
                button.classList.add('btn--success');

                setTimeout(() => {
                    button.classList.remove('btn--success');
                    button.disabled = false;
                    if (typeof QtyStepper !== 'undefined') {
                        QtyStepper.busy(button, false);
                        // Back to 1 — the quantity just added is spent, and a card
                        // still reading "Add 10" invites adding ten more.
                        QtyStepper.reset(button);
                    } else {
                        button.textContent = originalText;
                    }
                }, 1500);
            } catch (error) {
                DebugLog.error('Add to cart error:', error);
                button.textContent = 'Error';
                button.classList.add('btn--error');

                setTimeout(() => {
                    button.classList.remove('btn--error');
                    button.disabled = false;
                    // The add FAILED, so the quantity is not spent — restore the
                    // label the shopper chose rather than resetting to 1 and
                    // quietly discarding what they asked for.
                    if (typeof QtyStepper !== 'undefined') {
                        QtyStepper.busy(button, false);
                        button.textContent = QtyStepper.ctaLabel(QtyStepper.read(button));
                    } else {
                        button.textContent = originalText;
                    }
                }, 2000);
            }
        },

        // =========================================
        // UI UPDATES
        // =========================================
        updateBreadcrumb() {
            const list = this.elements.breadcrumbList;
            list.innerHTML = '';

            // Always show Shop
            const shopItem = this.createBreadcrumbItem('Shop', this.state.level === 'brands', () => {
                this.navigateTo('brands');
            });
            list.appendChild(shopItem);

            // Brand level. Never on the roll listing (ERR-368): Okin is kept out
            // of the brand nav on purpose — its brand copy is about cartridges.
            // ERR-403 — nor as a link to a brand with no page of its own (the 26
            // silver-reed/verifone/… printer pages): that URL is empty, then a 404.
            const brandPage = this.state.brand ? this._brandPage(this.state.brand) : '';
            list.dataset.brandPage = brandPage;
            const isBrandCurrent = this.state.level === 'categories';
            if (this.state.brand && this.state.category !== 'receipt' && (isBrandCurrent || brandPage !== 'no')) {
                const brandName = this.brandName(this.state.brand);
                const isCurrent = isBrandCurrent;
                const brandItem = this.createBreadcrumbItem(brandName, isCurrent, () => {
                    this.navigateTo('categories', { brand: this.state.brand });
                });
                list.appendChild(brandItem);
            }

            // Category level
            if (this.state.category) {
                const cat = this.categories.find(c => c.id === this.state.category);
                const catName = cat?.name || (this.state.category === 'receipt' ? 'Receipt Rolls' : this.state.category);
                const isCurrent = this.state.level === 'codes' || this._isReceiptListing();
                const catItem = this.createBreadcrumbItem(catName, isCurrent, () => {
                    this.navigateTo('codes', { category: this.state.category });
                });
                list.appendChild(catItem);
            }

            // Code level
            if (this.state.code) {
                const codeItem = this.createBreadcrumbItem(this.state.code, true);
                list.appendChild(codeItem);
            }

            // Printer level (special case for printer-based navigation)
            if (this.state.printer) {
                const printerItem = this.createBreadcrumbItem(this.state.printerName || this.state.printer, true);
                list.appendChild(printerItem);
            }

            // Printer model level (from ink finder)
            if (this.state.printerModel) {
                const printerModelItem = this.createBreadcrumbItem(this.state.printerModelDisplay || this.state.printerModel, true);
                list.appendChild(printerModelItem);
            }

            // Search results level
            if (this.state.search) {
                const searchItem = this.createBreadcrumbItem(`Search: "${this.state.search}"`, true);
                list.appendChild(searchItem);
            }
        },

        // Returns MAX(updated_at) across products in the current view if
        // any product carries an updated_at field; falls back to render
        // time. Matches the contract in readfirst/ai-search-readiness-may2026.md.
        _collectionDateModified() {
            try {
                const pools = [this.allProducts, this.products, this.state?.products].filter(Array.isArray);
                let max = 0;
                for (const pool of pools) {
                    for (const p of pool) {
                        const t = p && p.updated_at ? Date.parse(p.updated_at) : NaN;
                        if (!isNaN(t) && t > max) max = t;
                    }
                }
                return new Date(max || Date.now()).toISOString();
            } catch (_) {
                return new Date().toISOString();
            }
        },

        createBreadcrumbItem(text, isCurrent, onClick = null) {
            const li = document.createElement('li');
            li.className = 'drilldown-breadcrumb__item';

            if (isCurrent) {
                li.classList.add('drilldown-breadcrumb__item--current');
                // textContent: the search crumb carries the raw ?q= (ERR-403).
                const span = document.createElement('span');
                span.textContent = text;
                li.appendChild(span);
            } else {
                const link = document.createElement('button');
                link.className = 'drilldown-breadcrumb__link';
                link.textContent = text;
                if (onClick) link.addEventListener('click', onClick);
                li.appendChild(link);
            }

            return li;
        },

        // Base product-type label for the current category, WITHOUT any
        // genuine/compatible prefix. The section headers add their own
        // "Compatible"/"Original" word, so they must use this base to avoid
        // "Compatible Compatible …" / "Original Original …" (MC audit, Jul 2026).
        getBaseProductTypeLabel() {
            const typeMap = {
                'ink': 'Inkjet Cartridges',
                'toner': 'Toner Cartridges',
                'consumable': 'Drums & Supplies',
                'paper': 'Paper',
                'receipt': 'Receipt Rolls'
            };
            return typeMap[this.state.category] || 'Cartridges';
        },

        // Product type label with the active type-filter prefix applied. Used by
        // updateSEO (single-heading contexts), NOT by the two section headers.
        getProductTypeLabel() {
            let label = this.getBaseProductTypeLabel();
            // A roll has no genuine/compatible reading (ERR-368).
            if (this.state.category === 'receipt') return label;

            // Add type filter prefix if specified
            if (this.state.type === 'genuine') {
                label = 'Original ' + label;
            } else if (this.state.type === 'compatible') {
                label = 'Compatible ' + label;
            }

            return label;
        },

        // Update section titles + yield info. The "For Use In: …"
        // aggregation has been retired from list pages per
        // category-page-contract-may2026.md §2 — that block now lives
        // ONLY on the PDP. The skipPrinters parameter is kept for call-
        // site compatibility but is no longer load-bearing.
        async displayProductInfo(products, { skipPrinters = false } = {}) {
            this.elements.yieldBanner.hidden = true;

            const brandName = this.brandName(this.state.brand) || '';
            // Base label only, and NO source word: each <h2> already opens with
            // its badge ("Compatible" / "Genuine", shop.html), so the text span
            // saying it again read "Compatible Compatible Cartridges" whenever
            // the brand was empty (backend re-check 2026-09-28 §5a-f, ERR-294;
            // the MC audit had removed only the doubled word INSIDE the span).
            const productType = this.getBaseProductTypeLabel();

            this.elements.compatibleTitleText.textContent = sectionTitleText(`${brandName} ${productType}`);
            this.elements.genuineTitleText.textContent = sectionTitleText(`${brandName} ${productType}`);
        },

        updateSEO() {
            const BASE = 'https://www.inkcartridges.co.nz';
            const brand = this.state.brand;
            const category = this.state.category;
            const code = this.state.code;
            const brandName = this.brandName(brand) || '';
            // Keys are the INTERNAL tab ids (see this.categories).
            const categoryLabels = {
                ink: 'Ink Cartridges', toner: 'Toner Cartridges',
                consumable: 'Drums & Supplies', label_tape: 'Label Tape',
                paper: 'Photo Paper', receipt: 'Receipt Rolls'
            };
            const catLabel = categoryLabels[category] || 'Printing Supplies';

            let title, description, canonical;

            // Canonical URL: lowercase brand/category/printer slugs (the consolidation
            // spec requires a single canonical form per page so Google doesn't see
            // /shop?brand=Canon and /shop?brand=canon as separate URLs). Product
            // codes preserve case (PG-540 etc.). Search 'q' preserves user input.
            //
            // Category-only states canonical to the dedicated landing URLs
            // (/ink-cartridges, /toner-cartridges) per brand-canonical audit
            // (May 2026). The backend's CollectionPage schema nominates these
            // URLs so the rendered page URL must match.
            const lc = (v) => (v == null ? v : String(v).toLowerCase());
            const isCategoryOnly = !brand && !code && !this.state.printer && !this.state.search;
            const categoryLandings = { ink: '/ink-cartridges', toner: '/toner-cartridges' };
            const receiptListing = this._isReceiptListing();
            if (isCategoryOnly && category && categoryLandings[lc(category)]) {
                canonical = `${BASE}${categoryLandings[lc(category)]}`;
            } else if (receiptListing) {
                // ERR-368 — the roll category's canonical is whatever the backend
                // taxonomy nominates (its prerender emits the same). Its
                // landingPath is /receipt-rolls since 2026-10-25 (§3 of that
                // reply), so that is the static value; the nav feed's answer
                // below still wins if the backend ever moves it again.
                // ?brand=okin is the same listing and canonicalises with it.
                canonical = `${BASE}/receipt-rolls`;
            } else {
                // Printer URLs, two corrections (ERR-242).
                //
                // 1. THE SLUG. `printer_models` holds some printers under two
                //    spellings, and since the backend unioned their link sets both
                //    twins ship in sitemap-printers.xml with identical content.
                //    PrinterSlug.canonical (utils.js) names the winner; it is
                //    identity for the 4,058 slugs that are not duplicates.
                // 2. THE BRAND. A bare ?printer_slug= with no brand= used to
                //    canonical to ITSELF, even though middleware.js only treats
                //    the BRANDED form as a canonical shape (it gates the printer
                //    prerender on brandSlug && printerSlug) and buildPrinterUrl
                //    refuses to emit the unbranded form for indexable links.
                //    `printerBrand || brand` is the same recovery this file
                //    already uses at :3236 and :3351.
                //
                // Neither is the whole fix and this one is not even the half Google
                // reads: on these URLs middleware prerenders to the backend, which
                // writes its own canonical. See printer-canonicals-backend-brief.
                const printerSlug = this.state.printer
                    ? (typeof PrinterSlug !== 'undefined' ? PrinterSlug.canonical(lc(this.state.printer)) : lc(this.state.printer))
                    : null;
                const printerBrand = printerSlug ? (this.state.printerBrand || brand || null) : null;

                const params = new URLSearchParams();
                if (brand || printerBrand) params.set('brand',       lc(brand || printerBrand));
                // `category` is dropped once `code` is set (ERR-270). Google does
                // not read this line on a brand URL — middleware.js prerenders it
                // and the BACKEND writes that page's canonical — and for a code
                // the backend RESOLVES, it drops the category itself.
                //
                // The backend's actual rule, measured 2026-09-20, is about
                // RESOLUTION, not precedence:
                //   ?category=toner&code=LC73   -> canonical ...?brand=brother&code=LC73
                //   ?category=ink&code=LC73     -> canonical ...?brand=brother&code=LC73
                //   ?code=LC73XL                -> canonical ...?brand=brother&code=LC73
                //        (it collapses the yield suffix itself — no edge copy of
                //         SeriesCodes.collapseYieldSuffix is needed)
                //   ?category=toner&code=TN2330 -> canonical ...?brand=brother&category=toner
                //   ?code=TN2330                -> canonical ...?brand=brother
                //
                // TN2330 is not a code this endpoint resolves, so it falls back to
                // the category (or the bare brand). It is NOT that "category beats
                // code" — a resolved code wins over the category every time. One
                // unresolved sample reads exactly like the opposite rule, so
                // re-measure with a code you have confirmed resolves before
                // changing this line.
                //
                // We cannot know resolution status here, so we follow the resolved
                // case: it is the one that is linked, sitemapped and indexable. For
                // an unresolved code this canonical differs from the prerender's,
                // which is no worse than the three-param canonical it replaces —
                // that one matched neither — and `brand && category && code`
                // already emits noindex below, so it is moot there.
                //
                // Emitting a three-param canonical while the prerender emits the
                // two-param one is ERR-242's duplicate-canonical shape arriving
                // from our side of the fence: two URLs, identical content, each
                // nominating a different canonical.
                if (category && !code)    params.set('category',     lc(this.CATEGORY_CANONICAL_BY_INTERNAL[category] || category));
                if (code)                 params.set('code',         code);
                if (printerSlug)          params.set('printer_slug', printerSlug);
                if (this.state.search)    params.set('q',            this.state.search);
                const qs = params.toString() ? '?' + params.toString() : '';
                canonical = `${BASE}/shop${qs}`;
            }

            switch (this.state.level) {
                case 'categories':
                    title       = `${brandName} Ink Cartridges & Toner NZ | InkCartridges.co.nz`;
                    description = `Shop genuine and compatible ${brandName} ink cartridges, toner, and printing supplies. Free NZ-wide shipping over $100.`;
                    break;
                case 'codes':
                    title       = `${brandName} ${catLabel} NZ | InkCartridges.co.nz`;
                    description = `Browse all ${brandName} ${catLabel.toLowerCase()} — genuine and compatible options with free NZ shipping over $100.`;
                    break;
                case 'products': {
                    if (receiptListing) {
                        // The prerender's own <title>; SeoMeta.render() below
                        // reconciles the description byte-for-byte as well.
                        title       = 'Thermal Receipt & EFTPOS Rolls NZ | InkCartridges.co.nz';
                        description = 'Thermal EFTPOS and receipt printer rolls, bond and 2-ply carbonless rolls. Free shipping over $100.';
                        break;
                    }
                    const codeStr = code ? code.replace(/-/g, ' ').toUpperCase() : '';
                    title       = `${brandName} ${codeStr} ${catLabel} NZ | InkCartridges.co.nz`;
                    description = `Shop ${brandName} ${codeStr} ${catLabel.toLowerCase()} — genuine and compatible. Free NZ shipping over $100.`;
                    break;
                }
                case 'search-results':
                    title       = `Search: "${this.state.search}" | InkCartridges.co.nz`;
                    description = `Search results for "${this.state.search}" — ink cartridges, toner, and printing supplies NZ.`;
                    break;
                case 'printer-products':
                case 'printer-model-products': {
                    // The printer's display_name (state.printerName, set by
                    // loadPrinterProducts via PrinterName.of) — never the URL
                    // slug — and no "Compatible Ink" on a genuine-only printer
                    // (handoff 2 Nov, item 61.3, ERR-377). SeoMeta then mirrors
                    // the prerender's exact title over this.
                    const printerDisplay = this.state.printerModelDisplay || this.state.printerModel || this.state.printer || '';
                    const pBrandName = this.state.printerBrand
                        ? this.brandName(this.state.printerBrand) : '';
                    const printerFull = this.state.printerName || [pBrandName, printerDisplay].filter(Boolean).join(' ');
                    title       = `${printerFull} Cartridges | InkCartridges.co.nz`;
                    description = `Genuine and compatible cartridges for the ${printerFull}. Free NZ-wide shipping over $100.`;
                    break;
                }
                default: // brands level
                    title       = 'Shop Ink Cartridges & Toner NZ | InkCartridges.co.nz';
                    description = 'Browse all printing supplies — ink cartridges, toner, drums and accessories. Filter by brand, type, and compatibility.';
                    // No canonical overwrite here (IA reorg Jul 2026): the
                    // category-only landings run at the brands level too (the
                    // S0.3 brand picker), and a hardcoded `${BASE}/shop` was
                    // stomping their computed canonical (/ink-cartridges,
                    // /shop?category=drums, …). The builder above already
                    // yields `${BASE}/shop` when no filter is set.
            }

            document.title = title;

            const set = (id, attr, val) => { const el = document.getElementById(id); if (el) el[attr] = val; };
            set('meta-description', 'content', description);
            set('og-title',         'content', title);
            set('og-description',   'content', description);
            set('og-url',           'content', canonical);
            // shop.html ships no canonical (one file serves every listing URL).
            if (!document.getElementById('canonical-url')) {
                document.head.appendChild(Object.assign(document.createElement('link'), { id: 'canonical-url', rel: 'canonical' }));
            }
            set('canonical-url',    'href',    canonical);
            // Keep hreflang alternates pointed at the live canonical (single
            // locale, self-referential) so filtered views don't go stale.
            set('hreflang-en',      'href',    canonical);
            set('hreflang-default', 'href',    canonical);
            if (receiptListing && typeof API !== 'undefined' && API.getCategoryPath) {
                const navSeen = this.navigationVersion;
                API.getCategoryPath('receipt', '/receipt-rolls').then((path) => {
                    if (this.navigationVersion !== navSeen || !this._isReceiptListing()) return;
                    const url = `${BASE}${path}`;
                    for (const [id, attr] of [['og-url', 'content'], ['canonical-url', 'href'], ['hreflang-en', 'href'], ['hreflang-default', 'href']]) set(id, attr, url);
                });
            }

            // Update JSON-LD CollectionPage schema
            const schemaEl = document.getElementById('shop-schema');
            if (schemaEl) {
                const breadcrumbItems = [
                    { "@type": "ListItem", "position": 1, "name": "Home", "item": `${BASE}/` },
                    { "@type": "ListItem", "position": 2, "name": "Shop", "item": `${BASE}/shop` }
                ];
                const crumb = (name, item) => breadcrumbItems.push({ "@type": "ListItem", "position": breadcrumbItems.length + 1, name, item });
                if (receiptListing) {
                    crumb(catLabel, canonical);
                } else {
                    // ERR-403 — the brand crumb points at the brand's own page, and
                    // is left out for a brand that has none (silver-reed, …).
                    if (brandName && this._brandPage(brand) !== 'no') crumb(brandName, `${BASE}/shop?brand=${encodeURIComponent(lc(brand))}`);
                    // Last crumb = this page. A printer page names the printer, not
                    // the 'Printing Supplies' default the category label falls back to.
                    if (catLabel && brandName) crumb((this.state.printer && this.state.printerName) || catLabel, canonical);
                }

                // The ONE #shop-schema writer (ERR-403 deleted updateSchemaLD, whose
                // output this block always overwrote — including the dateModified
                // below, which therefore never reached the page until it moved here).
                schemaEl.textContent = JSON.stringify({
                    "@context": "https://schema.org",
                    "@type": "CollectionPage",
                    "name": title.replace(' | InkCartridges.co.nz', ''),
                    "description": description,
                    "url": canonical,
                    // May 2026 AI search readiness: DOM-reading agents see freshness.
                    "dateModified": this._collectionDateModified(),
                    "breadcrumb": { "@type": "BreadcrumbList", "itemListElement": breadcrumbItems }
                }, null, 2);
            }

            // Noindex deep filter combinations to avoid thin content
            let robotsMeta = document.querySelector('meta[name="robots"]');
            // Search results are noindexed too (backend re-check 2026-09-28 §5
            // P0 — /shop?search= was the main Soft-404 source). vercel.json sends
            // the same answer as an X-Robots-Tag header, so a crawler that never
            // runs this script reads it as well: BOTH sides of the mirror.
            if ((brand && category && code) || this.state.level === 'search-results') {
                if (!robotsMeta) {
                    robotsMeta = document.createElement('meta');
                    robotsMeta.name = 'robots';
                    document.head.appendChild(robotsMeta);
                }
                robotsMeta.content = 'noindex, follow';
            } else if (robotsMeta) {
                robotsMeta.content = 'index, follow';
            }

            // SERP title + meta-description parity (seo-meta-rewrite-may2026).
            // The strings set above are the immediate, no-network values and
            // remain authoritative for surfaces that have NO bot prerender
            // (search results, code-filtered/deep-filter views, category-only
            // /shop). For the prerendered surfaces (/shop landing, brand hub,
            // printer hub, /ink-cartridges, /toner-cartridges) SeoMeta mirrors
            // the backend's exact <title>/<meta name=description> so the SPA
            // render is byte-identical to what crawlers are served (no cloaking
            // penalty). SeoMeta derives the surface + prerender endpoint from
            // window.location and is a no-op when there is no prerender. The
            // hints feed only the fail-open fallback copy (prerender down).
            if (typeof SeoMeta !== 'undefined') {
                const printerFull = this.state.printerName || [
                    this.state.printerBrand
                        ? this.brandName(this.state.printerBrand)
                        : '',
                    this.state.printerModelDisplay || this.state.printerModel || this.state.printer || '',
                ].filter(Boolean).join(' ');
                SeoMeta.render({
                    hints: {
                        brand: brandName || null,
                        printer: printerFull || null,
                        printerListing: this.state.level === 'printer-products' ? (this._printerListing || null) : null,
                    },
                });
            }
        },

        /**
         * ERR-301 — on a pack-only landing (?pack=value_pack, from an ad), a
         * link back to the whole family: same URL minus `pack`, family code.
         */
        _renderFamilyAllLink() {
            const link = typeof document !== 'undefined' ? document.getElementById('family-all-link') : null;
            if (!link) return;
            const intent = this._freshIntent();
            if (this.state.level !== 'products' || !intent || !intent.pack) { link.hidden = true; return; }
            const params = new URLSearchParams(window.location.search);
            params.delete('pack');
            params.set('code', this.state.code);
            link.href = `${window.location.pathname}?${params.toString()}`;
            link.textContent = `See all ${this.state.code} cartridges`;
            link.hidden = false;
        },

        // Brand page H1 from the category counts loadCategories cached (empty/absent = unknown).
        _brandH1() {
            const brand = this.brandName(this.state.brand) || '';
            const c = this.cache.products[`${this.state.brand}-category-counts-v5`] || {};
            const ink = c.ink > 0, toner = c.toner > 0;
            const what = ink && toner ? 'Ink & Toner Cartridges' : ink ? 'Ink Cartridges' : toner ? 'Toner Cartridges' : 'Printer Supplies';
            return `${brand} ${what}`.trim();
        },

        updateTitle() {
            // Hide product type label by default
            this.elements.productTypeLabel.hidden = true;
            const _allLink = typeof document !== 'undefined' ? document.getElementById('family-all-link') : null;
            if (_allLink) _allLink.hidden = true;

            if (this.state.level === 'printer-products') {
                // A printer hub prints the SAME visible <h1> the crawler gets
                // (backend re-check 2026-09-28 §5a-d, ERR-294): SeoMeta mirrors
                // the prerender's <h1> ("Brother HL-L2375DW Toner NZ"); until it
                // lands — or if the prerender is down — the printer's display
                // name stands in. It used to stay visually hidden on the generic
                // "Shop Ink Cartridges & Toner NZ", which the crawler never saw.
                const mirrored = (typeof SeoMeta !== 'undefined' && SeoMeta.h1For && typeof window !== 'undefined')
                    ? SeoMeta.h1For(SeoMeta.prerenderPathForLocation(window.location))
                    : null;
                const name = this.state.printerName || this.state.printer || '';
                this.elements.title.textContent = mirrored || name || 'Compatible Ink & Toner';
                this.elements.title.hidden = false;
                this.elements.title.classList.remove('visually-hidden');
            } else if (this.state.level === 'products' || this.state.level === 'printer-model-products' || this.state.level === 'search-results') {
                // Hide main title on products level (keep accessible for SEO)
                this.elements.title.hidden = false;
                this.elements.title.classList.add('visually-hidden');

                // Show product type inline with breadcrumb
                let productType = this.getProductTypeLabel();
                if (this.state.level === 'printer-model-products') {
                    productType = this.state.printerModelDisplay || this.state.printerModel || 'Products';
                } else if (this.state.level === 'search-results') {
                    productType = `Search Results for "${this.state.search}"`;
                }
                // ERR-301 (ad-clicks-to-orders §3): a CODE page's h1 names the
                // code. It read "Shop Ink Cartridges & Toner NZ" on every one —
                // the static shop.html text, never replaced at this level —
                // while the <title> already said "Epson 288 / 288XL Ink
                // Cartridges NZ". The h1 stays visually hidden (it costs the
                // grid no height on a short laptop); the visible label beside
                // the breadcrumb prints the SAME words, so what a shopper reads
                // is what the crawler indexes (ERR-270). SeoMeta mirrors the
                // prerender's own h1 into both when it lands; until then — or
                // if the prerender is down — brand + code + type stands in.
                if (this._isReceiptListing()) {
                    // ERR-368 — the roll category's h1 is the prerender's, word for
                    // word (cloaking check). SeoMeta mirrors it once the prerender
                    // lands; the constant is that same string for the gap.
                    const mirrored = (typeof SeoMeta !== 'undefined' && SeoMeta.h1For && typeof window !== 'undefined')
                        ? SeoMeta.h1For(SeoMeta.prerenderPathForLocation(window.location))
                        : null;
                    productType = mirrored || this.RECEIPT_H1;
                    this.elements.title.textContent = productType;
                } else if (this.state.level === 'products' && this.state.code) {
                    const mirrored = (typeof SeoMeta !== 'undefined' && SeoMeta.h1For && typeof window !== 'undefined')
                        ? SeoMeta.h1For(SeoMeta.prerenderPathForLocation(window.location))
                        : null;
                    const brand = this.brandName(this.state.brand) || '';
                    productType = mirrored || [brand, this.state.code, productType].filter(Boolean).join(' ');
                    this.elements.title.textContent = productType;
                }
                this.elements.productTypeLabel.textContent = productType;
                this.elements.productTypeLabel.hidden = false;
                this._renderFamilyAllLink();
                // Note: yieldBanner is shown/hidden by displayProductInfo based on data
            } else {
                // Hide yield banner on non-product levels
                this.elements.yieldBanner.hidden = true;

                const titles = {
                    categories: this._brandH1(),
                    codes: `Select a Product Code`
                };

                const titleText = titles[this.state.level] || '';
                if (titleText) {
                    this.elements.title.textContent = titleText;
                    this.elements.title.hidden = false;
                    this.elements.title.classList.remove('visually-hidden');
                } else {
                    // Brands level — visible H1 for SEO and heading hierarchy.
                    // The two paid landing pages get their OWN h1 (conversion
                    // handoff 2026-09-23 D-P0-4 / §6.4): the "Toner NZ" ad group
                    // landed on a page titled "Shop Ink Cartridges & Toner NZ",
                    // identical to the ink page.
                    this._writeTitle(this.landingH1() || 'Shop Ink Cartridges & Toner NZ');
                    this.elements.title.hidden = false;
                    this.elements.title.classList.remove('visually-hidden');
                }
            }
        }
    };

    // Initialize when DOM is ready
    document.addEventListener('DOMContentLoaded', () => {
        DrilldownNav.init();
    });
