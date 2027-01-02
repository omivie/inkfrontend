    // ============================================
    // RELATED-PRODUCT FAMILY CODE CANDIDATES
    // ============================================
    // Related Products fetches a product's family with
    // `/api/shop?brand=…&category=…&code=<code>`, and the backend filters that
    // strictly on `series_codes` contains. Historically we sent exactly ONE
    // code — `extractProductCode(info)`, i.e. `series_codes[0]` — and if that
    // code's family came back with no siblings the section silently hid.
    //
    // But `series_codes` is a LIST, and for a product that spans models the
    // first entry is not always the one carrying the family. Measured live
    // (ERR-132), three products lose their whole Related Products section this
    // way even though another of their OWN codes resolves:
    //   CB412DNBK-2  ['B412','B432','B512','3K'] → ?code=B412  = 1 (itself)
    //                                            → ?code=B432  = 3
    //   CB401BK      → ?code=B401  = 1           → ?code=MB451 = 3
    //   C45ABK       → ?code=45    = 1           → ?code=42    = 2
    //
    // So try every code the product actually carries, in backend order, and
    // take the first whose family has a sibling. Order matters: `series_codes[0]`
    // stays FIRST so the overwhelming majority of products (2,931 of 3,801
    // non-ribbon PDPs resolve on the first candidate) keep hitting the exact
    // same edge-cache URL they already hit — this is a fallback, never a
    // re-ordering. `extractProductCode`'s own answer is appended last so the
    // brand-regex path still contributes when `series_codes` is absent.
    //
    // Pure — exposed on window._pdpRelatedHelpers for tests.
    function familyCodeCandidates(seriesCodes, extractedCode) {
        const out = [];
        const seen = new Set();
        const push = (raw) => {
            const c = String(raw == null ? '' : raw).trim().replace(/-/g, '').toUpperCase();
            if (!c || seen.has(c)) return;
            seen.add(c);
            out.push(c);
        };
        if (Array.isArray(seriesCodes)) seriesCodes.forEach(push);
        push(extractedCode);
        return out;
    }

    // ============================================
    // RIBBON RELATED CARDS (BF-092, ERR-299)
    // ============================================
    // GET /api/ribbons/:sku resolves the curated related_product_skus itself as
    // `related_products` (see renderRelatedProducts). Each card is a /api/ribbons
    // list item — `sale_price` and a string `brand` — and Products.renderCard
    // reads `retail_price` and `brand.name`: the same renaming the PDP applies to
    // the ribbon itself on load. A rename, never arithmetic (the FE never prices).
    //   related_products array  → those cards, in the server's (saved) order
    //   null, or absent while SKUs are curated → failed: the error pane, LOUD
    //   absent with nothing curated → nothing to show, no error
    // Pure — exposed on window._pdpRelatedHelpers for tests.
    function ribbonRelatedCards(info) {
        const list = info && info.related_products;
        if (Array.isArray(list)) {
            return {
                failed: false,
                cards: list.filter(c => c && c.sku).map(c => ({
                    ...c,
                    retail_price: c.retail_price ?? c.sale_price ?? null,
                    brand: typeof c.brand === 'string' ? { name: c.brand } : (c.brand || null),
                })),
            };
        }
        const curated = info && Array.isArray(info.related_product_skus) && info.related_product_skus.length > 0;
        return { failed: list === null || curated, cards: [] };
    }

    if (typeof window !== 'undefined') {
        window._pdpRelatedHelpers = { familyCodeCandidates, ribbonRelatedCards };
    }

    // ============================================
    // DYNAMIC PRODUCT PAGE
    // ============================================
    const ProductPage = {
        product: null,

        // Delegate to shared ProductColors utility
        getColorStyle(colorName) {
            return ProductColors.getStyle(colorName);
        },

        detectColorFromName(name) {
            return ProductColors.detectFromName(name);
        },

        // Smallest page-yield we treat as trustworthy. Real cartridge yields
        // run from the low hundreds into the thousands; single/double-digit
        // values (e.g. a stray "3") are almost always a data-entry error, so
        // we suppress them rather than print a misleading spec. No data is
        // faked — an unreliable value is simply not shown.
        MIN_PLAUSIBLE_YIELD: 50,

        // Returns a clean integer page-yield only when the value is a plausible
        // cartridge yield; otherwise null (caller then renders nothing).
        plausibleYield(value) {
            if (value == null) return null;
            const n = parseInt(String(value).replace(/[,\s]/g, '').replace(/pages?/gi, ''), 10);
            if (!Number.isFinite(n) || n < this.MIN_PLAUSIBLE_YIELD) return null;
            return n;
        },

        /**
         * Re-run the page once admin preview turns on (ERR-234).
         *
         * An admin's FIRST load necessarily takes the public route: preview
         * resolves over the network and we refuse to block first paint on it
         * (ERR-124 removed exactly that wait, and a test pins it removed). So an
         * admin opening an admin-only product gets a 404 first, and would sit on
         * "Product not found" forever without this.
         *
         * One shot, and only when nothing loaded — a page that already rendered
         * must never be yanked out from under the reader.
         */
        _armAdminPreviewRetry() {
            if (this._adminRetryArmed) return;
            this._adminRetryArmed = true;
            try {
                window.addEventListener('admin-preview:ready', () => {
                    if (this.product || this._adminRetried) return;
                    this._adminRetried = true;
                    // ERR-401: the public 404 already ran showError(), which hides
                    // the buy box. The render below never un-hides it, so an admin
                    // got the product with no Availability and no Add button.
                    // Undo exactly what showError() hid (#product-promise has its
                    // own writer, renderPromise, which sets its hidden itself).
                    ['.product-info__gst', '#product-stock', '.product-info__actions', '#product-terms']
                        .forEach((s) => { const el = document.querySelector(s); if (el) el.hidden = false; });
                    this.init();
                }, { once: true });
            } catch (_) { /* no window (tests) */ }
        },

        async init() {
            this._armAdminPreviewRetry();
            const params = new URLSearchParams(window.location.search);
            let sku = params.get('sku');
            this._productType = params.get('type') || null; // 'ribbon' or null

            // Printer context (traffic-conversion-jul2026 §3). Shop cards append
            // ?printer_slug= when the shopper is browsing a specific printer, and
            // the backend uses it to return `bought_for_this_printer`.
            //
            // Captured HERE, before any history rewrite runs. The /p/:sku
            // resolver below rewrites to `/products/:slug/:sku` with NO query
            // string, so reading this later would lose it. The value then lives
            // on the controller for the lifetime of the page.
            //
            // The canonical-path normaliser does preserve window.location.search,
            // so the URL bar generally keeps ?printer_slug= — which is fine and
            // mildly useful (a shared link carries the same context). SEO is
            // unaffected: <link rel=canonical> comes from the backend's
            // canonical_url, which never includes it.
            this._printerSlug = (params.get('printer_slug') || '').trim() || null;

            // Handle clean URL: /ribbon/:sku
            const ribbonPath = window.location.pathname.match(/^\/ribbon\/(.+)$/);
            if (ribbonPath) {
                sku = decodeURIComponent(ribbonPath[1]);
                this._productType = 'ribbon';
            }

            // Handle SEO URL: /products/:slug/:sku
            if (!sku) {
                const productPath = window.location.pathname.match(/^\/products\/[^/]+\/(.+)$/);
                if (productPath) sku = decodeURIComponent(productPath[1]);
            }

            // Short SKU URL: /p/:sku — in production this is rewritten to the
            // backend's 301 handler, but on localhost (and as a resilience
            // fallback if the backend is unreachable) we resolve client-side.
            // After the product loads the canonical-path normaliser below
            // rewrites the URL bar to the polished /products/:slug/:sku form.
            if (!sku) {
                const shortPath = window.location.pathname.match(/^\/p\/(.+)$/);
                if (shortPath) {
                    sku = decodeURIComponent(shortPath[1]);
                }
            }

            // Legacy slug-only URL: /product/:slug or ?slug=
            if (!sku) {
                let slug = params.get('slug');
                if (!slug) {
                    const legacy = window.location.pathname.match(/^\/product\/([^/]+)\/?$/);
                    if (legacy) slug = decodeURIComponent(legacy[1]);
                }
                if (slug) {
                    sku = await this.resolveSkuFromSlug(slug);
                    if (!sku) {
                        const q = slug.replace(/-/g, ' ').trim();
                        window.location.replace('/shop?q=' + encodeURIComponent(q));
                        return;
                    }
                    // Canonicalise URL in history so reloads/sharing work.
                    const cleanSku = encodeURIComponent(sku);
                    const cleanSlug = encodeURIComponent(slug);
                    window.history.replaceState({}, '', `/products/${cleanSlug}/${cleanSku}`);
                }
            }

            if (!sku) {
                this.markNotFound();
                this.showError('No product specified');
                return;
            }

            // No auth wait here (ERR-124). This used to `await Auth.readyPromise`
            // so a bearer token would be attached for admin-gated products. That
            // is now actively wrong: /api/products/:sku is edge-cached by
            // Cloudflare and a bearer token does NOT change the cache key, so an
            // admin's view of an unpublished product could be stored in the
            // SHARED public entry and served to shoppers. The product read is
            // anonymous by contract (API._rawJsonFetch), so waiting bought
            // nothing — and dropping the wait takes a session round-trip off the
            // critical path of every product page's first paint.

            try {
                let response;
                if (this._productType === 'ribbon') {
                    response = await API.getRibbon(sku);
                    if (response.ok && response.data) {
                        const r = response.data;
                        // Normalize ribbon fields to match product page expectations
                        if (r.retail_price == null && r.sale_price != null) r.retail_price = r.sale_price;
                        if (r.image_url == null && r.image_path) r.image_url = typeof storageUrl === 'function' ? storageUrl(r.image_path) : r.image_path;
                        if (r.active == null) r.active = r.is_active !== false;
                    }
                } else {
                    response = await API.getProduct(sku, { printerSlug: this._printerSlug });
                }

                if (!response.ok || !response.data) {
                    // API.getProduct returns a richer error message when the
                    // singular detail endpoint threw (5xx/network/timeout) and
                    // the search-smart fallback also couldn't recover; surface
                    // it so users see "temporarily unavailable" + a Try Again
                    // button rather than a misleading "not found" for what is
                    // actually a server hiccup.
                    //
                    // response.error may be a string (legacy path) or the
                    // backend's typed `{ code, message }` object. Funnel through
                    // API.extractErrorMessage so the renderer never paints
                    // "[object Object]" — see errors.md "[object Object] on
                    // product 404" for the regression this guards against.
                    if (response && response.not_found === true) this.markNotFound();
                    this.showError(API.extractErrorMessage(response, 'Product not found'));
                    return;
                }

                this.product = response.data;

                // The "FOR USE IN" list starts now and is NOT awaited before the
                // gallery (backend handoff 2026-09-28 §2). It used to gate the
                // first paint; renderCompatiblePrinters awaits the promise and
                // paints the machine list when it lands.
                // The SKU from the RESPONSE, not the URL: a renamed product is
                // reached through its old SKU (/products/x/C65BK serves C65XLBK's
                // row), and for-use-in keyed on the URL SKU 404s — backend re-check
                // 2026-09-28 §5a-b, ERR-294.
                this._forUseInPromise = this._fetchForUseIn(this.product.sku || sku);

                // Codes: the backend applies the owner-manual ribbon rule itself
                // since 2026-09-28 (BF-085, ERR-086) — a ribbon carries only its
                // product_codes override, else `series_codes: []` (measured: 691.01
                // and 72200.01 → [], C-OKI-720-RIB-BK → ["720"]). The direct
                // product_codes read that used to correct it is deleted (ERR-294).
                const hasOwn = (k) => Object.prototype.hasOwnProperty.call(this.product, k);

                // `description_html`, `related_product_skus` and `id` ride on BOTH
                // GET /api/products/:sku and GET /api/ribbons/:sku (BF-084, built
                // 2026-09-28; 72200.01 → 142-char description, ["72200.02"]). The
                // direct Supabase enrich is now a FALLBACK ONLY — the smart-search
                // path API.getProduct takes on a 5xx, or an endpoint regression —
                // and it is LOUD on every row it runs for, ribbons included.
                // hasOwn, not `== null`: an ABSENT key means "not sent", null
                // means "none" (ERR-199).
                //
                // `compatible_devices_html` is DELIBERATELY NOT in this select
                // (ERR-243): read this way the admin-authored machine list was
                // bulk-dumpable. It comes from /api/products/:sku/for-use-in.
                const needsEnrich = this.product.id == null
                    || !hasOwn('description_html') || !hasOwn('related_product_skus');
                if (needsEnrich) {
                    if (typeof DebugLog !== 'undefined' && DebugLog.warn) {
                        DebugLog.warn('[PDP] product row lacks description_html/related_product_skus/id; '
                            + 'falling back to the direct Supabase read', { sku });
                    }
                    try {
                        const enrichUrl = `${Config.SUPABASE_URL}/rest/v1/products?sku=eq.${encodeURIComponent(this.product.sku || sku)}&select=id,description_html,related_product_skus&limit=1`;
                        const enrichResp = await fetch(enrichUrl, {
                            headers: {
                                'apikey': Config.SUPABASE_ANON_KEY,
                                'Accept': 'application/json',
                            },
                        });
                        if (enrichResp.ok) {
                            const rows = await enrichResp.json();
                            const extra = rows[0];
                            if (extra) {
                                if (this.product.id == null) this.product.id = extra.id;
                                if (this.product.description_html == null) this.product.description_html = extra.description_html;
                                if (this.product.related_product_skus == null) this.product.related_product_skus = extra.related_product_skus;
                            }
                        }
                    } catch (_) { /* non-critical enrichment */ }
                }

                // Hide an admin-only product from anyone the server has not called
                // an admin (ERR-234). LIVE since 2026-09-09; it was dormant from
                // ERR-124 until the uncached admin catalogue mirror gave admin
                // preview a route that cannot poison the shared edge cache.
                //
                // THIS IS THE SECOND LOCK, NOT THE LOCK. The enforcement that
                // matters is server-side: the public /api/products/:sku never
                // returns an admin-only row, so a shopper 404s before reaching
                // this line. What this catches is the row arriving anyway — a
                // backend filter regressing, or a cached response from before the
                // filter landed. A second lock is worth having precisely because
                // the first one is somebody else's deploy.
                //
                // `!this.product.active` is GONE from the condition. It was one of
                // three permanently-false terms this gate carried: `admin_only` has
                // never existed as a column (measured 2026-09-09: PostgREST answers
                // 42703), and `isCachedSuperAdmin()` is a hard `return false` stub.
                // Requiring an admin-only product to ALSO be inactive would mean the
                // live test product — which must be active to be purchasable — was
                // visible to everyone. Admin-only is now sufficient on its own.
                if (this._isTestProduct(this.product)
                    && !(typeof AdminPreview !== 'undefined' && AdminPreview.isGranted())) {
                    this.markNotFound();
                    this.showError('Product not found');
                    return;
                }

                // Normalize URL bar to the polished canonical slug whenever the
                // current path differs — covers /p/:sku entries, /products/<loser>/<sku>
                // entries, and legacy /product/:slug entries. Bots that render JS
                // observe the canonical URL; bots that don't still consume the
                // <link rel="canonical"> tag rendered below. The hard 301 for
                // loser slugs is enforced by the backend's prerender route on
                // /p/:sku and /html/products/:slug/:sku — this is the
                // client-side companion that handles direct SPA entries.
                const canonicalPath = (() => {
                    if (this.product.canonical_url) {
                        try { return new URL(this.product.canonical_url).pathname; }
                        catch (_) { return null; }
                    }
                    if (this.product.slug && this.product.sku) {
                        return `/products/${encodeURIComponent(this.product.slug)}/${encodeURIComponent(this.product.sku)}`;
                    }
                    return null;
                })();
                if (canonicalPath && canonicalPath !== window.location.pathname) {
                    window.history.replaceState({}, '', canonicalPath + window.location.search + window.location.hash);
                }

                this.renderProduct();
                // Item 43.1 (ERR-369): the product page's main card is painted.
                if (typeof ClientBeacon !== 'undefined') ClientBeacon.gridReady();
                // Item 40 (ERR-372): the reorder-reminder control, once Auth knows.
                if (typeof ReorderReminders !== 'undefined') {
                    const ready = (typeof Auth !== 'undefined' && Auth.readyPromise) ? Auth.readyPromise : Promise.resolve();
                    const row = this.product;
                    ready.then(() => ReorderReminders.mountPdp(row)).catch(() => {});
                }

                /* GA4 view_item (ERR-256).
                 *
                 * HERE, not inside renderProduct(), and not inside
                 * setupEventListeners(): this is renderProduct's ONLY caller, so
                 * this line is exactly one fire per page load. By now the product
                 * is fully enriched - manual series_codes applied above, canonical
                 * path normalised - and `this.product` is the RAW payload, which
                 * is deliberate: Ga4Ecommerce wants the authoritative `brand` and
                 * the raw `product_type` enum, not getProductInfo()'s normalised
                 * display bucket or its 'Unknown' brand fallback.
                 *
                 * THE TEST PRODUCT NEVER ENTERS GA4. A shopper 404s at the
                 * _isTestProduct gate above, but an admin holding an AdminPreview
                 * grant falls THROUGH it and renders the page - and an operator
                 * checking a control SKU is not a shopper viewing a product
                 * (ERR-234/246). The gate above protects the shopper; this one
                 * protects the data. */
                if (typeof Ga4Ecommerce !== 'undefined' && !this._isTestProduct(this.product)) {
                    const ga4 = Ga4Ecommerce.viewItem(this.product);

                    /* Microsoft's twin, gated on GA4's OWN result rather than
                     * on a second copy of the same condition. viewItem is
                     * one-shot per SKU per page load and that guard lives in
                     * Ga4Ecommerce; re-implementing it here would be a second
                     * owner of one question, free to drift, with nothing
                     * spanning the two ad accounts to notice. The test-product
                     * gate above still covers both (ERR-234/246). */
                    if (typeof UetTag !== 'undefined') {
                        UetTag.viewItem(this.product, ga4);
                    }
                    // Ads remarketing twin (ERR-302): the "Product viewers" audience keys on the event NAME.
                    if (ga4 && ga4.sent && typeof AdsRemarketing !== 'undefined') {
                        AdsRemarketing.event('view_item', [this.product]);
                    }
                }

                this.loadReviews();
            } catch (error) {
                DebugLog.error('Error loading product:', error);
                this.showError('Failed to load product');
            }
        },

        getProductInfo() {
            const p = this.product;
            const name = p.name || '';
            const category = this.normalizeProductType(p.product_type) || this.normalizeCategory(p.category) || this.detectCategory(name);
            const isRibbonProduct = category === 'ribbon';
            // ERR-368 — a receipt roll is its maker's own product, not a
            // replacement for a printer brand's part. The API still sends
            // `source: 'compatible'` (its supplier is the compatible one), so
            // the VIEW MODEL drops the source: every `info.source` reader —
            // the badge, the compliance disclaimer, the colour tile, the
            // related-heading badge, the meta fallback — then renders nothing,
            // exactly as for an unknown-source ribbon. `this.product.source`
            // stays raw for the cart line and analytics.
            const isRoll = category === 'receipt';
            // Trust `p.source`. The legacy `name.includes('compatible')`
            // fallback was for a pre-source-field data shape that no longer
            // exists, and it would now overmatch on the May 2026 compatible
            // name format ("Compatible <Type> Cartridge Replacement for ...")
            // rather than disambiguating anything new.
            const isCompatible = !isRibbonProduct && !isRoll && p.source === 'compatible';
            // De-double redundant compact code tokens in genuine names (display only;
            // stored `name` stays raw for slug/identity). See ProductName in utils.js.
            const displayName = (typeof ProductName !== 'undefined') ? ProductName.clean(p) : name;
            const brandName = p.brand?.name || (typeof p.brand === 'string' ? p.brand : null) || this.extractBrand(name) || 'Unknown';
            const pageYield = p.page_yield || p.yield || null;

            return {
                ...p,
                source: isRoll ? null : p.source,
                isRoll,
                isCompatible,
                displayName,
                brandName,
                category,
                pageYield,
                color: p.color || null,
                image_url: typeof storageUrl === 'function' ? storageUrl(p.image_url) : (p.image_url || ''),
                image_url_raw: p.image_url || ''
            };
        },

        extractBrand(name) {
            const brands = ['Brother', 'Canon', 'Epson', 'HP', 'Samsung'];
            for (const brand of brands) {
                if (name.toLowerCase().includes(brand.toLowerCase())) {
                    return brand;
                }
            }
            return null;
        },

        normalizeProductType(pt) {
            if (!pt) return null;
            switch (pt.toLowerCase()) {
                case 'ink_cartridge':
                case 'ink_bottle':      return 'ink';
                case 'toner_cartridge': return 'toner';
                case 'drum_unit':
                case 'waste_toner':
                // Waste-ink collectors got their own type in Aug 2026
                // (migration 136). Without this case GT502 "Epson Genuine T502
                // Maintenance Box" fell through to normalizeCategory('CON-INK')
                // → 'ink' and its Related Products queried the ink family — the
                // exact ERR-132 failure the comment below this switch describes,
                // repeated four products later.
                case 'maintenance_box':
                case 'belt_unit':
                case 'fuser_kit':       return 'drum';
                case 'ribbon':
                case 'printer_ribbon':
                case 'typewriter_ribbon':
                case 'correction_tape': return 'ribbon';
                case 'label_tape':      return 'label_tape';
                case 'photo_paper':     return 'paper';
                case 'receipt_roll':    return 'receipt';   // ERR-368
                // Fax films are filed under /api/shop?category=drums (verified
                // live: all 7 — Brother PC201/PC301/PC302RF/PC402RF/PC501 and
                // Canon FX3/FX12). Without these cases the chain fell through
                // to normalizeCategory('CON-LASER') → null → detectCategory(),
                // which reads "Toner Cartridge" out of the Canon FX names and
                // answers 'toner' (wrong category ⇒ empty family), or 'default'
                // for the Brother ones — and apiCategoryMap has no 'default'
                // key, so the whole Related Products branch was skipped. ERR-132.
                case 'fax_film':
                case 'fax_film_refill': return 'drum';
                default:                return null;
            }
        },

        normalizeCategory(raw) {
            if (!raw) return null;
            // Accept both shapes: canonical /api/products/<sku> returns
            // category as a string code ("CON-RIBBON"), but the search-smart
            // fallback path may pass through { name, slug } if api.js's
            // flattening misses an edge case. Coerce defensively so the
            // renderer can't crash with "toLowerCase is not a function".
            const str = typeof raw === 'string' ? raw
                : (raw && typeof raw === 'object') ? (raw.slug || raw.name || '')
                : String(raw);
            const lower = str.toLowerCase();
            if (lower.includes('ink')) return 'ink';
            if (lower.includes('toner')) return 'toner';
            if (lower.includes('drum')) return 'drum';
            if (lower.includes('ribbon')) return 'ribbon';
            // The detail endpoint only ever returns three category codes —
            // verified live across a 138-SKU stratified sample: CON-INK,
            // CON-LASER, CON-RIBBON. "CON-LASER" is how every toner arrives,
            // and none of the tests above match it, so this returned null for
            // the entire toner catalogue. Today that is masked because
            // `product_type` is always present and normalizeProductType() runs
            // first (getProductInfo), but the moment that field is absent from
            // a payload every toner PDP loses its category. ERR-132.
            if (lower.includes('laser')) return 'toner';
            return null;
        },

        detectCategory(name) {
            // Check product_type field first (authoritative DB field)
            const p = this.product;
            const ptCategory = p ? this.normalizeProductType(p.product_type) : null;
            if (ptCategory) return ptCategory;
            if (this._productType === 'ribbon') return 'ribbon';
            const lower = name.toLowerCase();
            if (lower.includes('ribbon')) return 'ribbon';
            if (lower.includes('toner')) return 'toner';
            if (lower.includes('drum')) return 'drum';
            if (lower.includes('ink') || lower.includes('cartridge')) return 'ink';
            return 'default';
        },

        /**
         * Resolve the primary product code (e.g. "LC37") for "related products".
         *
         * Preferred source: `info.series_codes` — the backend's `extractSeriesCodes`
         * output, shipped on /api/shop and /api/products/:sku since the May
         * 2026 catalog overhaul. Trust it; the same regex set lives backend-side.
         *
         * Fallbacks (legacy responses + the new compatible name format that puts
         * the type words BEFORE the brand): manufacturer_part_number, then a
         * brand-specific regex over the name with the leading marketing prefix
         * (`Compatible Ink Cartridge Replacement for <Brand>` or `<Brand>
         * Genuine`) stripped so the regex anchors on the model number, not
         * the boilerplate.
         */
        extractProductCode(info) {
            // Backend-supplied — trust it.
            if (Array.isArray(info.series_codes) && info.series_codes.length) {
                const first = String(info.series_codes[0] || '').trim();
                if (first) return first.replace(/-/g, '').toUpperCase();
            }

            const brand = (info.brandName || '').toLowerCase();
            const patterns = {
                brother: /\b(LC[-]?\d{2,5}(?:XL)?|TN[-]?\d{3,4}|DR[-]?\d{3,4})\b/i,
                canon: /\b((?:PG|CL|PGI|CLI)[-]?\d{2,4}(?:XL)?)\b/i,
                epson: /\b(T\d{2,4}(?:XL)?|C13T\d+)\b/i,
                hp: /\b(\d{2,3}(?:XL)?[AX]?|CF\d{3}[AX]?|CE\d{3}[AX]?|W\d{4}[AX]?)\b/i,
                samsung: /\b((?:MLT[-]?D|CLT[-]?[CKMY])\d{3}[SL]?)\b/i,
                oki: /\b(C\d{3,4}|B\d{3,4})\b/i,
                'fuji-xerox': /\b(CT\d{6}|CWAA\d{4})\b/i,
                kyocera: /\b(TK[-]?\d{3,4}|DK[-]?\d{3,4})\b/i,
                lexmark: /\b(\d{2}[A-Z]\d{3,6}[A-Z]?)\b/i
            };

            const pattern = patterns[brand] || patterns[brand.replace(/[\s-]/g, '')] ||
                /\b[A-Z]{1,3}[-]?\d{2,4}(?:XL)?\b/i;

            // Strip the marketing prefix so the brand regex anchors on the
            // model code. The May 2026 compatible name format is
            // `Compatible <Type> Cartridge Replacement for <Brand> <Codes> <Color>`,
            // so we strip "Compatible <words> for <Brand>" as well as the
            // legacy "<Brand>" leading variant.
            const nameWithoutPrefix = (info.name || '')
                .replace(/^Compatible\s+[A-Za-z\s]+?\s+for\s+/i, '')
                .replace(/^Compatible\s+/i, '')
                .replace(new RegExp('^' + info.brandName + '\\s+(?:Genuine\\s+)?', 'i'), '');
            const sources = [info.manufacturer_part_number, nameWithoutPrefix, info.name];

            for (const source of sources) {
                if (!source) continue;
                const match = source.match(pattern);
                if (match) {
                    // Normalize: remove dashes, uppercase
                    return match[1] ? match[1].replace(/-/g, '').toUpperCase() : match[0].replace(/-/g, '').toUpperCase();
                }
            }
            return null;
        },

        renderProduct() {
            const info = this.getProductInfo();
            const price = parseFloat(info.retail_price || 0);
            const seo = info.seo || {};
            const og = seo.og || {};

            // Canonical URL — backend now owns this on every product (info.canonical_url).
            // Falls back to seo.canonical, then a constructed slug URL for legacy responses.
            const slug = info.slug || info.sku.toLowerCase();
            const canonicalUrl = info.canonical_url || seo.canonical || `https://www.inkcartridges.co.nz/products/${slug}/${info.sku}`;

            // Page title and meta description — prefer API seo fields, fall back to computed
            // Only assert "Genuine" when the trusted `source` field explicitly
            // says so — never from `!isCompatible`, which is also true for
            // ribbons and unknown-source items (a false "Genuine …" claim in
            // the indexed <title>). MC audit, Jul 2026.
            // The descriptive title (ERR-341) already says "Genuine"; never twice.
            const genuinePrefix = info.source === 'genuine' && !/\bGenuine\b/i.test(info.displayName) ? 'Genuine ' : '';
            const computedTitle = `${genuinePrefix}${info.displayName} NZ | InkCartridges.co.nz`;
            document.title = seo.title || computedTitle;

            const metaDescription = seo.description || this.generateMetaDescription(info);
            document.getElementById('meta-description').content = metaDescription;

            // Keywords — set when provided
            const keywordsEl = document.getElementById('meta-keywords');
            if (keywordsEl) keywordsEl.content = seo.keywords || '';

            // Open Graph tags — prefer seo.og.* fields
            document.getElementById('og-title').content = og.title || `${info.displayName} | InkCartridges.co.nz`;
            document.getElementById('og-description').content = og.description || metaDescription;
            document.getElementById('og-url').content = canonicalUrl;
            // No product image ⇒ the backend's default share card. `/assets/images/logo.png`
            // never existed (404 — ERR-300).
            document.getElementById('og-image').content = og.image || info.image_url || 'https://api.inkcartridges.co.nz/og-default.png';
            document.getElementById('og-type').content = og.type || 'product';
            document.getElementById('og-price').content = price.toFixed(2);

            // Twitter tags mirror OG
            document.getElementById('twitter-title').content = og.title || `${info.displayName} | InkCartridges.co.nz`;
            document.getElementById('twitter-description').content = og.description || metaDescription;
            if (og.image || info.image_url) {
                document.getElementById('twitter-image').content = og.image || info.image_url;
            }

            // Canonical URL. The shell ships none (an empty href resolves to the
            // current URL, tracking params included), so create it here.
            if (!document.getElementById('canonical-url')) {
                document.head.appendChild(Object.assign(document.createElement('link'), { id: 'canonical-url', rel: 'canonical' }));
            }
            document.getElementById('canonical-url').href = canonicalUrl;

            // hreflang alternates track the canonical (single locale, self-referential).
            const hrefEn = document.getElementById('hreflang-en');
            const hrefDefault = document.getElementById('hreflang-default');
            if (hrefEn) hrefEn.href = canonicalUrl;
            if (hrefDefault) hrefDefault.href = canonicalUrl;

            // Structured data (Product / BreadcrumbList / FAQPage) is deliberately
            // NOT emitted client-side. See marketing-audit-may-2026.md §4 and the
            // comment block in html/product/index.html: the backend prerender
            // layer (/api/prerender/product/:sku) is the single source of product
            // JSON-LD for every Google crawler. A second client-side copy created
            // two Product nodes with different @ids on the same URL — a Google
            // Merchant Center "Unacceptable Business Practices" trigger.
            //
            // The backend's FAQPage object is still read — but only to populate
            // the *visible* FAQ accordion (renderFaqAccordion below). That is
            // on-page UI, not JSON-LD markup, so it carries no duplication risk.
            // The visible answers MUST be the prerender's FAQPage answers word for
            // word (invariant 11), so they come from the backend and never from
            // copy of ours. `/api/products/:sku` carries it as `faqJsonLd`; the
            // older `seo.jsonLd.faq_schema` key is ABSENT on prod (measured
            // 2026-10-02: `seo` has no `jsonLd`), which hid the accordion on every
            // PDP (ERR-300). The old key stays as the second read.
            const faq = (info.faqJsonLd && typeof info.faqJsonLd === 'object')
                ? info.faqJsonLd
                : (seo.jsonLd && typeof seo.jsonLd === 'object' ? seo.jsonLd.faq_schema : null);
            if (faq && Array.isArray(faq.mainEntity)) {
                this._faqSchema = faq;
            }

            // Breadcrumb
            const isRibbon = info.category === 'ribbon';
            const ribbonSubtypeLabel = info.product_type === 'typewriter_ribbon' ? 'Typewriter Ribbons' :
                                       info.product_type === 'correction_tape'   ? 'Correction Tape' :
                                       info.product_type === 'printer_ribbon'    ? 'Printer Ribbons' : 'Ribbons';
            const categoryName = isRibbon ? ribbonSubtypeLabel :
                                 info.category === 'toner' ? 'Toner Cartridges' :
                                 info.category === 'drum' ? 'Drums' : 'Ink Cartridges';
            const brandSlug = info.brandName.toLowerCase().replace(/\s+/g, '-');
            // Emit the backend's canonical category slug in breadcrumb links
            // (IA reorg Jul 2026): the product payload's `category` can be the
            // singular 'drum', which the /shop redirect layer would strip.
            const canonCategory = (typeof canonicalizeCategory === 'function' && canonicalizeCategory(info.category)) || info.category;
            if (info.isRoll) {
                // ERR-368 — the prerender's crumbs are Shop › Okin › Receipt Rolls.
                // Same words here, but Okin is TEXT: there is no Okin brand page
                // (kept out of the brand nav on purpose), and the category link
                // goes to the one listing that holds every roll.
                document.getElementById('breadcrumb-category').innerHTML = '<a href="/shop?category=receipt">Receipt Rolls</a>';
                document.getElementById('breadcrumb-brand').innerHTML = `<span>${Security.escapeHtml(info.brandName)}</span>`;
            } else if (isRibbon) {
                document.getElementById('breadcrumb-category').innerHTML = `<a href="/ribbons">${Security.escapeHtml(categoryName)}</a>`;
                document.getElementById('breadcrumb-brand').innerHTML = `<a href="/ribbons?printer_brand=${Security.escapeAttr(info.brandName.toLowerCase())}">${Security.escapeHtml(info.brandName)}</a>`;
            } else {
                document.getElementById('breadcrumb-category').innerHTML = `<a href="/shop?brand=${Security.escapeAttr(brandSlug)}&category=${Security.escapeAttr(canonCategory)}">${Security.escapeHtml(categoryName)}</a>`;
                document.getElementById('breadcrumb-brand').innerHTML = `<a href="/shop?brand=${Security.escapeAttr(brandSlug)}">${Security.escapeHtml(info.brandName)}</a>`;
            }

            // Add product code breadcrumb (e.g., LC37) — skip for ribbons and rolls
            if (!isRibbon && !info.isRoll) {
                const productCode = this.extractProductCode(info);
                const breadcrumbCode = document.getElementById('breadcrumb-code');
                if (productCode && breadcrumbCode) {
                    // The two-param canonical chip URL (brand + code), the one
                    // sitemap-series.xml lists and <link rel=canonical> names
                    // (ERR-270/286). The three-param form is `noindex, follow`,
                    // so the breadcrumb was spending its link on a page Google
                    // is told not to index. encodeURIComponent, not escapeAttr:
                    // in a query VALUE a bare `+` decodes as a space — the bug
                    // the backend fixed in its own prerender links on 09-21.
                    breadcrumbCode.innerHTML = `<a href="/shop?brand=${encodeURIComponent(brandSlug)}&amp;code=${encodeURIComponent(productCode)}">${Security.escapeHtml(productCode)}</a>`;
                    breadcrumbCode.hidden = false;
                }
            }

            document.getElementById('breadcrumb-product').textContent = info.displayName;

            // BreadcrumbList JSON-LD is intentionally not emitted here — the
            // backend prerender layer owns it (marketing-audit-may-2026.md §4).
            // The visible breadcrumb nav above is the only client-side breadcrumb.

            // Product badge — a visible Genuine/Compatible status pill, keyed
            // off the trusted `source` field (issue #8). We never assert a
            // status we don't know: universal / unknown-source items (some
            // ribbons) keep the badge hidden rather than guess.
            const badge = document.getElementById('product-badge');
            if (info.source === 'genuine') {
                badge.textContent = 'GENUINE';
                badge.className = 'product-info__badge product-info__badge--genuine';
                badge.hidden = false;
            } else if (info.source === 'compatible') {
                badge.textContent = 'COMPATIBLE';
                badge.className = 'product-info__badge product-info__badge--compatible';
                badge.hidden = false;
            } else {
                badge.hidden = true;
            }
            // Factual explainer link beside the badge (MC audit, Jul 2026) so a
            // shopper can learn what genuine vs compatible means. Only shown when
            // we actually have a source to explain.
            if ((info.source === 'genuine' || info.source === 'compatible')
                && badge.parentNode && !badge.parentNode.querySelector('.product-info__badge-help')) {
                badge.insertAdjacentHTML('afterend',
                    ' <a href="/genuine-vs-compatible" class="product-info__badge-help">What’s the difference?</a>');
            }
            if (info.isCompatible) {
                document.querySelector('.product-detail__layout').classList.add('product-detail__layout--compatible');
            }

            // Title and SKU
            const titleEl = document.getElementById('product-title');
            titleEl.textContent = info.displayName;
            // A short laptop window clamps the title to two lines (pages.css,
            // ERR-313); the tooltip keeps the full name one hover away.
            titleEl.title = info.displayName;
            // "Model:" only on a genuine row. On a compatible row the
            // manufacturer_part_number is the SUPPLIER's own code (CTN2345BK →
            // "IBTN2345"), which names no printer and no OEM part (backend
            // re-check 2026-09-28 §5 #9, ERR-294).
            // A roll (source nulled, ERR-368) shows "Model: ITR80X80" — the
            // backend's prerender prints it, and parity is the rule.
            // A ribbon keeps it even when compatible (handoff 2 Nov, item 59,
            // ERR-377): on a ribbon it is the group buyers search for ("Group 24").
            const showModel = info.manufacturer_part_number && (info.source !== 'compatible' || info.category === 'ribbon');
            document.getElementById('product-sku').textContent = `SKU: ${info.sku}${showModel ? ' | Model: ' + info.manufacturer_part_number : ''}`;

            // Aggregate rating badge — surface accumulating ratings at the top of
            // the buy-box so the review flywheel is visible (review-flywheel FE,
            // Jul 2026). Gated EXACTLY like the product-card rating
            // (products.js) so cards and PDP agree on when a rating "exists".
            // Display-only; the backend prerender owns aggregateRating JSON-LD.
            this.renderRatingBadge(info);

            // Quick-spec list (Colour · Page yield) — issue #8. Only real,
            // reliable API values; suspicious yields are suppressed.
            this.renderSpecs(info);

            // Price - use formatPrice() for consistent locale-aware currency display.
            // Also set the schema.org `content` attribute so the Offer microdata
            // (wrapping <dl class="buy-box">) carries the numeric value — Google
            // Merchant Center reads itemprop="price" content, not the visible
            // formatted string. product-page-buybox-may2026.md §"prerender HTML".
            const priceEl = document.getElementById('product-price');
            priceEl.textContent = formatPrice(price);
            if (Number.isFinite(price) && price > 0) {
                priceEl.setAttribute('content', price.toFixed(2));
            }
            // Ex-GST for business accounts (ERR-296) — BESIDE #product-price,
            // never inside it: the microdata price stays GST-inclusive retail.
            const exGstEl = document.getElementById('product-exgst');
            if (exGstEl && typeof decorateExGst === 'function') {
                exGstEl.setAttribute('data-exgst', Number.isFinite(price) ? String(price) : '');
                decorateExGst(exGstEl.parentElement);
            }

            // Four-row buy-box (Price · Availability · Delivery · Returns).
            // Price + Availability rows are filled by the existing renderers
            // above/below; Delivery + Returns come from the May 2026 additive
            // payload objects (data.delivery_estimate, data.trust_signals.returns).
            // Production may still be on a pre-May-2026 deploy that doesn't ship
            // these fields, so we fall back to the locked copy from the spec
            // rather than rendering a blank row.
            this.renderBuyBoxDeliveryAndReturns(info);

            // Compatible-product compliance disclaimer (Google Ads re-appeal,
            // Jul 2026). For source === 'compatible' only, render the vetted
            // trademark / third-party / CGA panel directly under the buy box so
            // the SPA mirrors the copy the backend already serves to bots
            // (parity = no cloaking). Genuine / unknown-source render nothing.
            this.renderComplianceDisclaimer(info);
            this.renderChipNotice(info);

            // Value-pack upsell from the backend's pack_suggestion field
            // (IA reorg Jul 2026). Fail-soft: stays hidden unless the payload
            // carries a complete, sane suggestion.
            this.renderPackSuggestion(info);

            // Pack-vs-singles savings, out-of-stock waitlist proof, and
            // printer-scoped purchase proof (traffic-conversion-jul2026 §3).
            // Each is driven by an OPTIONAL backend field that is absent unless
            // its condition is met, so each renderer hides its own element and
            // the page looks identical to today when nothing qualifies.
            this.renderPackSavingsVsSingles(info);

            // The inline "Fits:" line and "Check your printer" box were removed
            // at the owner's call (12 Oct 2026); the printer list now sits above
            // the image (renderCompatiblePrinters → #product-compat-slot).
            this._unitPrice = price;
            this.syncSale();
            this.renderPromise(info);
            this.renderCompatibleAlternatives(info);
            const valueLinesDone = this.renderValueLines(info);

            this.renderWaitlistProof(info);
            this.renderPrinterPurchaseProof(info);

            // Compare price & savings — prefer backend-derived original_price/discount_percent;
            // fall back to local compare_price math for legacy responses.
            const originalPrice = info.original_price != null
                ? parseFloat(info.original_price)
                : parseFloat(info.compare_price || 0);
            if (originalPrice && originalPrice > price) {
                const savingsAmount = info.discount_amount != null
                    ? parseFloat(info.discount_amount)
                    : (originalPrice - price);
                const savingsPct = info.discount_percent != null
                    ? info.discount_percent
                    : Math.round((savingsAmount / originalPrice) * 100);
                // Value packs / multipacks render dollars only — the pack
                // already broadcasts its "savings vs singles" via the Value
                // Pack ribbon, so the percent reads as redundant copy.
                const _packType = (info.pack_type || '').toString().toLowerCase();
                const _isPack = _packType === 'value_pack' || _packType === 'multipack';
                priceEl.insertAdjacentHTML('afterend',
                    `<span class="product-detail__compare-price">Was ${formatPrice(originalPrice)}</span>
                     <span class="product-detail__savings">Save ${formatPrice(savingsAmount)}${_isPack ? '' : ` (${savingsPct}%)`}</span>`);
            }

            // Cost-per-page value anchor — marketing-audit-may-2026.md §1.1.
            // The strongest persuasion lever for B2B / office buyers: it
            // reframes a $X cartridge as a fraction of a cent per printed
            // page. The backend emits `cost_per_page_display` (a pre-formatted
            // string — "3.0¢ per page" or "$0.123 per page") ONLY when the
            // maths is meaningful: a single cartridge with a real page yield.
            // It is deliberately absent on value packs and ml-rated bottles.
            // When absent we render nothing — never compute it client-side
            // (page yield / pack semantics live with the backend). Painted in
            // the price accent colour, never buried in the spec table.
            // ERR-301: it sits in #product-terms, BELOW Add — the first screen
            // on a laptop is price, stock and the button; this is reassurance.
            if (info.cost_per_page_display) {
                const termsEl = document.getElementById('product-terms');
                if (termsEl) {
                    termsEl.insertAdjacentHTML('afterbegin',
                        `<span class="product-cost-per-page" data-testid="cost-per-page">${Security.escapeHtml(String(info.cost_per_page_display))}</span>`);
                }
            }

            // Business-account VOLUME price breaks. Async and additive: the
            // retail price above is rendered and correct for everyone, and the
            // ladder appears afterwards only for a signed-in business customer.
            // Guests and retail shoppers fire no request at all.
            const volumeDone = this.renderVolumePricing(info);
            // Item 32 (ERR-374 follow-up): reveal the Add row only once the rows
            // ABOVE it (value lines, volume ladder) have their final height.
            this._revealBuyBox([valueLinesDone, volumeDone]);
            Promise.allSettled([valueLinesDone, volumeDone]).then(() => this.syncFreeShip());

            // GST trust signal lives in the static "Incl. GST" badge rendered
            // beside the price (html/product/index.html). The dollar breakdown
            // was redundant alongside the badge, so it is intentionally not
            // injected here — pinned by tests/inc-gst-amount-removed.test.js.

            // Shipping callout — superseded by the Delivery row of the four-row
            // buy-box (product-page-buybox-may2026.md). The free-shipping promise
            // now lives in data.trust_signals.shipping_promise.promise; we still
            // route the lookup through qualifiesForFreeShipping so any future
            // surface that re-enables a free-shipping pill stays in lockstep
            // with the cart-progress threshold (and so the regression guard in
            // tests/free-shipping-pill.test.js keeps tracking the PDP). The
            // computed flag is also dropped onto the element as a data attribute
            // so a future feature can light it up without a JS edit.
            const shippingNoteEl = document.getElementById('product-shipping-note');
            if (shippingNoteEl) {
                shippingNoteEl.hidden = true;
                shippingNoteEl.innerHTML = '';
                shippingNoteEl.dataset.qualifiesFreeShipping = qualifiesForFreeShipping(info) ? 'true' : 'false';
            }

            // Stock status — dynamic based on API fields
            const stockStatus = getStockStatus(info);
            const stockEl = document.getElementById('product-stock');
            const stockIcons = {
                'in-stock': '<polyline points="20 6 9 17 4 12"/>',
                'out-of-stock': '<circle cx="12" cy="12" r="10"/><line x1="15" y1="9" x2="9" y2="15"/><line x1="9" y1="9" x2="15" y2="15"/>',
                'contact-us': '<path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"/>'
            };
            stockEl.innerHTML = `<span class="stock-status stock-status--${stockStatus.class}">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">${stockIcons[stockStatus.class] || stockIcons['in-stock']}</svg>
                ${Security.escapeHtml(stockStatus.text)}
            </span>`;

            // Stock-urgency cue — marketing-audit-may-2026.md §1.2. The backend
            // emits `stock_urgency` ONLY for genuine products: compatibles are
            // pinned at stock_quantity = 100 by business rule, so an urgency
            // label there would be a lie. 'low' (1–4 units left) earns the
            // labelled pill ("Only N left") AND flips the buy box to an
            // attention-red treatment; 'medium' (5–14) shows the calmer "Low
            // stock" label with NO box restyle — urgency without alarm.
            // 'high' / 'out' / an absent field render nothing. We re-gate on
            // `source === 'genuine'` defensively even though the backend
            // already does, so a future endpoint that leaks the field onto a
            // compatible row still can't paint a false scarcity claim.
            const stockUrgency = info.stock_urgency;
            if (info.source === 'genuine'
                && (stockUrgency === 'low' || stockUrgency === 'medium')
                && info.stock_urgency_label) {
                stockEl.insertAdjacentHTML('beforeend',
                    `<span class="stock-urgency stock-urgency--${stockUrgency}" data-testid="stock-urgency">${Security.escapeHtml(String(info.stock_urgency_label))}</span>`);
                if (stockUrgency === 'low') {
                    const buyBox = document.querySelector('.product-info__actions');
                    if (buyBox) buyBox.classList.add('product-info__actions--urgent');
                }
            }

            // Out-of-stock CTA per contact-button-may2026.md — both
            // 'out-of-stock' and 'contact-us' classes collapse into one
            // primary "Contact us" anchor → /contact. The waitlist UI
            // is removed; the waitlist API stays mounted (so cached
            // bundles don't 404) but no surface calls it. The PDP main
            // CTA is unique on the page (not nested in another <a>) so
            // we use a real <a> here per spec.
            const contactCtaLabel = `Contact us about ${Security.escapeAttr(info.displayName || info.name || 'this product')}`;
            const contactCtaPdp = `<a href="/contact"
                        class="btn btn--primary btn--lg product-info__add-to-cart"
                        aria-label="${contactCtaLabel}"
                        style="text-decoration:none;display:inline-flex;align-items:center;justify-content:center;gap:8px;">
                        Contact us
                    </a>`;
            if (stockStatus.class === 'out-of-stock' || stockStatus.class === 'contact-us') {
                const addBtn = document.getElementById('add-to-cart-btn');
                if (addBtn) addBtn.outerHTML = contactCtaPdp;
                const qtyInput = document.getElementById('product-quantity');
                if (qtyInput) qtyInput.disabled = true;
            }

            // Sync sticky mobile Add-to-Cart bar with stock status
            const stickyBtn = document.getElementById('sticky-atc-btn');
            const stickyBar = document.getElementById('sticky-atc');
            if (stickyBtn && stickyBar) {
                if (stockStatus.class === 'out-of-stock' || stockStatus.class === 'contact-us') {
                    stickyBtn.outerHTML = `<a href="/contact"
                        class="btn btn--primary sticky-atc__btn"
                        aria-label="${contactCtaLabel}"
                        style="text-decoration:none;display:inline-flex;align-items:center;justify-content:center;gap:8px;">
                        Contact us
                    </a>`;
                }
            }

            // Product image with color fallback. The hero is the PDP's LCP
            // element: `fetchpriority="high"` so it is not queued behind the
            // below-fold rails' images (conversion handoff 2026-09-23 §2). The
            // box is already reserved by .product-gallery__main { aspect-ratio: 1 }.
            const productImageEl = document.getElementById('product-image');
            const colorStyle = ProductColors.getProductStyle(info);
            // Build srcset for responsive product detail images (400/600/800w)
            const detailSrcset = typeof imageSrcset === 'function' && info.image_url_raw ? imageSrcset(info.image_url_raw, [400, 600, 800]) : '';
            // NO width/height on the hero <img> (ERR-374 follow-up, measured
            // 2026-10-26): `.product-gallery__main` already reserves the square
            // (aspect-ratio: 1). Adding 800x800 alongside the inline
            // `height: auto` moved .product-info__actions on load — Lighthouse
            // mobile CLS 0.30 on GLC233BK vs 0.00–0.01 without them.
            const detailSrcsetHtml = detailSrcset ? ` srcset="${Security.escapeAttr(detailSrcset)}" sizes="(max-width: 480px) 400px, (max-width: 768px) 600px, 800px"` : '';
            // High-res source for the hover-magnify zoom state. Prefer the
            // un-optimized raw URL (crisp when scaled up); fall back to the
            // optimized URL. Swapped in lazily on first hover — see
            // initProductImageZoom() below.
            const zoomSrcHtml = ` data-zoom-src="${Security.escapeAttr(Security.sanitizeUrl(info.image_url_raw || info.image_url))}"`;
            // Stale-swatch fallback — if the product image is the legacy
            // per-SKU "color-swatch-vN.png" we hand-uploaded once, drop it
            // and render the canonical color block instead so admin color
            // edits propagate without needing a fresh upload. See
            // ProductColors.isPlaceholderSwatchImage in utils.js for the
            // detection rule. Pinned by tests/stale-color-swatch.test.js.
            const _swatchStale = ProductColors.isPlaceholderSwatchImage(info.image_url) && colorStyle && info.isCompatible;
            if (info.image_url && !_swatchStale) {
                // COMPATIBLE-ONLY colour fallback (ERR-143) — see
                // Products.getProductImageHTML. Gating on `colorStyle` alone
                // meant a genuine PDP whose hero image 404'd swapped in a
                // striped tile, the visual language of a compatible cartridge.
                if (colorStyle && info.isCompatible) {
                    // Image with color fallback on error
                    productImageEl.innerHTML = `
                        <img src="${Security.escapeAttr(Security.sanitizeUrl(info.image_url))}" alt="${Security.escapeAttr(info.displayName)}"${detailSrcsetHtml}${zoomSrcHtml} fetchpriority="high" decoding="async" style="max-width: 100%; height: auto;"
                             data-fallback="color-block">
                        <div class="product-gallery__color-block" style="${colorStyle}; display: none;"></div>`;
                } else {
                    // Image with placeholder fallback — the GENUINE tile first
                    // when the row is known-genuine (ERR-301).
                    const fallbackTile = typeof BrandSource !== 'undefined' ? BrandSource.tile(info, { cls: 'genuine-tile--hero', hidden: true }) : '';
                    productImageEl.innerHTML = `<img src="${Security.escapeAttr(Security.sanitizeUrl(info.image_url))}" alt="${Security.escapeAttr(info.displayName)}"${detailSrcsetHtml}${zoomSrcHtml} fetchpriority="high" decoding="async" style="max-width: 100%; height: auto;"
                        data-fallback="placeholder">${fallbackTile}`;
                }

                // Bind image fallback handlers
                productImageEl.querySelectorAll('img[data-fallback]').forEach(img => {
                    img.addEventListener('error', function() {
                        if (this.dataset.fallback === 'color-block') {
                            this.style.display = 'none';
                            const sibling = this.nextElementSibling;
                            if (sibling) sibling.style.display = 'flex';
                        } else if (this.dataset.fallback === 'placeholder') {
                            this.removeAttribute('data-fallback');
                            if (!(typeof BrandSource !== 'undefined' && BrandSource.revealTile(this))) {
                                this.src = '/assets/images/placeholder-product.svg';
                            }
                        }
                        // A failed image must not stay hover-zoomable — the
                        // fallback tile/placeholder is not a photo to magnify.
                        productImageEl.classList.remove('product-gallery__main--zoomable');
                        productImageEl.removeAttribute('data-enlarge');
                        this.style.transform = '';
                    }, { once: true });
                });

                // Hover-to-magnify: cursor-follow inner zoom on the main photo.
                initProductImageZoom(productImageEl);
                // Click/tap to see it large — every pointer type, not just hover.
                initProductImageLightbox(productImageEl);
            } else {
                // No image (or stale swatch image stripped above). Genuine-no-
                // color-tile invariant: only compatible products may show a
                // color tile when image_url is missing. Genuine packs
                // (KCMY/CMY) ship with image_url=NULL while the composite-
                // image generator runs separately — they MUST fall through to
                // the placeholder, never a striped gradient tile.
                if (info.isCompatible && colorStyle) {
                    // colorStyle is safe — sourced from hardcoded ProductColors.map
                    productImageEl.classList.add('product-gallery__main--color-only');
                    productImageEl.closest('.product-detail__layout').classList.add('product-detail__layout--color-only');
                    productImageEl.innerHTML = `<div class="product-gallery__color-block" style="${colorStyle}"></div>`;
                } else if (info.isCompatible) {
                    // Compatible with no known color — default to black
                    productImageEl.classList.add('product-gallery__main--color-only');
                    productImageEl.closest('.product-detail__layout').classList.add('product-detail__layout--color-only');
                    productImageEl.innerHTML = `<div class="product-gallery__color-block" style="background-color: #1a1a1a;"></div>`;
                } else {
                    // Genuine with no photo: the GENUINE brand tile (ERR-301) —
                    // neutral, never a colour block. Unknown source keeps the
                    // placeholder.
                    const tile = typeof BrandSource !== 'undefined' ? BrandSource.tile(info, { cls: 'genuine-tile--hero' }) : '';
                    productImageEl.innerHTML = tile
                        || `<img src="/assets/images/placeholder-product.svg" alt="${Security.escapeAttr(info.displayName)}" style="max-width: 100%; height: auto;">`;
                }
            }

            // OEM-verified trust badge — marketing-audit-may-2026.md §1.3.
            // The backend sets `is_oem_verified` when a genuine product's photo
            // cleared the 4-layer Claude Vision check (blocklist → filename
            // match → edge density → vision, verdict VERIFIED_BOX /
            // VERIFIED_PRODUCT). Surfaced as a small badge under the gallery,
            // it counters the Trade Me / AliExpress fake-cartridge anxiety
            // that suppresses genuine-toner conversion. The verifier never
            // runs on compatibles, so the field is absent there — we render
            // the badge only on a strict `=== true`, never on a falsy/missing
            // value, so "unverified" never reads as "fake".
            if (info.is_oem_verified === true) {
                const galleryEl = document.querySelector('.product-gallery');
                if (galleryEl) {
                    galleryEl.insertAdjacentHTML('beforeend',
                        `<div class="oem-verified" data-testid="oem-verified" title="This product image was verified as a genuine manufacturer product by automated image analysis.">
                            <svg class="oem-verified__icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 12l2 2 4-4"/><circle cx="12" cy="12" r="10"/></svg>
                            <span>Verified genuine product image</span>
                        </div>`);
                }
            }

            // Compatible devices: printers/typewriters
            this.renderCompatiblePrinters(info);

            // What's in the box + page yields, under the printer list.
            this.renderPackContents(info);

            // Frequently bought together
            this.renderBoughtTogether(info);

            // Compatible products for ALL categories — started near the
            // viewport or once the hero image has loaded (item 32 fix 3).
            this._startRelatedWhenNeeded(info);

            // Ribbon description — render below related products
            this.renderRibbonDescription(info);
            // Pigment / dye paragraph (products.ink_type, backend mig 263).
            this.renderInkType(info);

            // FAQ accordion from API JSON-LD
            this.renderFaqAccordion();

            // Set up event listeners
            this.setupEventListeners(info);

        },

        /**
         * Four-row buy-box — Delivery and Returns.
         *
         * Spec: readfirst/product-page-buybox-may2026.md (locked copy, in the
         * exact order Price · Availability · Delivery · Returns).
         *
         * Data: `data.delivery_estimate` and `data.trust_signals.returns` —
         * additive payload objects shipped with the May 2026 SEO meta cleanup.
         * Both come from the single source the cart/checkout/account already
         * read, so the numbers cannot drift between surfaces.
         *
         * Fallbacks: production may still be running a pre-May-2026 build that
         * omits these objects. Rather than render a blank row (which would mark
         * the page as cloaking — the prerender ships the full copy regardless),
         * we fall back to the locked spec copy. The fallback strings are the
         * exact same strings the backend ships, so the SPA and prerender match
         * even on the legacy payload.
         */
        // Quick-spec list: Colour and (reliable) Page yield. Rendered outside
        // the pinned buy-box so it can't disturb SERP/prerender parity. Stays
        // hidden unless at least one trustworthy spec exists.
        renderSpecs(info) {
            const el = document.getElementById('product-specs');
            if (!el) return;
            const rows = [];
            if (info.color) {
                // Map-derived style only (a fixed palette), never product data.
                const dotStyle = this.getColorStyle(String(info.color));
                const dot = dotStyle ? `<span class="product-info__spec-dot" style="${Security.escapeAttr(dotStyle)}" aria-hidden="true"></span>` : '';
                rows.push(`<li class="product-info__spec">${dot}<span class="product-info__spec-label">Colour</span><span class="product-info__spec-value">${Security.escapeHtml(String(info.color))}</span></li>`);
            }
            const yieldN = this.plausibleYield(info.pageYield);
            if (yieldN) {
                rows.push(`<li class="product-info__spec"><span class="product-info__spec-label">Page yield</span><span class="product-info__spec-value">${yieldN.toLocaleString()} pages (approx.)</span></li>`);
            }
            // Ink fill in ml (backend migration 264, admin "Ink volume"). Null,
            // 0 or junk = no row: an unknown volume is never guessed. The label
            // is visually hidden (pill), so the value names itself: "72 ml of ink".
            const inkMl = Number(info.ink_volume_ml);
            if (info.ink_volume_ml != null && Number.isFinite(inkMl) && inkMl > 0) {
                rows.push(`<li class="product-info__spec"><span class="product-info__spec-label">Ink volume</span><span class="product-info__spec-value">${Security.escapeHtml(String(inkMl))} ml of ink</span></li>`);
            }
            for (const [label, value] of this.rollSpecRows(info)) {
                rows.push(`<li class="product-info__spec"><span class="product-info__spec-label">${Security.escapeHtml(label)}</span><span class="product-info__spec-value">${Security.escapeHtml(value)}</span></li>`);
            }
            if (rows.length) {
                el.innerHTML = rows.join('');
                el.hidden = false;
            } else {
                el.innerHTML = '';
                el.hidden = true;
            }
        },

        /**
         * ERR-368 — a receipt roll's spec rows from the backend's
         * `specifications` (handoff 2026-10-23), in the handoff's order. Only
         * these keys, only when present: no copy of our own about roll length,
         * FSC or which devices a roll fits — there is no reliable source for any
         * of it. `bpa_free` is sent on thermal rolls only; `core` only on the
         * coreless 57x25. Returns [label, text] pairs; the caller escapes.
         */
        rollSpecRows(info) {
            const spec = info && info.isRoll && info.specifications;
            if (!spec || typeof spec !== 'object') return [];
            const num = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null);
            const text = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);
            const rows = [];
            const add = (label, value) => { if (value != null) rows.push([label, String(value)]); };
            // The pill text must read on its own: #product-specs keeps its
            // label visually hidden (screen readers get "Roll width 80 mm wide").
            add('Roll width', num(spec.roll_width_mm) && `${spec.roll_width_mm} mm wide`);
            add('Roll diameter', num(spec.roll_diameter_mm) && `${spec.roll_diameter_mm} mm diameter`);
            add('Paper', text(spec.paper) && `${text(spec.paper)} paper`);
            add('Paper weight', num(spec.paper_weight_gsm) && `${spec.paper_weight_gsm} gsm`);
            if (typeof spec.bpa_free === 'boolean') add('BPA', spec.bpa_free ? 'BPA free' : 'Contains BPA');
            add('Core', text(spec.core));
            const perPack = num(spec.rolls_per_pack);
            add('Rolls per pack', perPack && `${perPack} ${perPack === 1 ? 'roll' : 'rolls'} per pack`);
            return rows;
        },

        renderBuyBoxDeliveryAndReturns(info) {
            const SPEC_DELIVERY_CUTOFF = '12pm';
            const SPEC_RETURNS_DAYS = 30;
            const SPEC_RETURNS_URL = '/returns';

            // Delivery row — `${label} · Order before ${cutoff} NZT for same-day dispatch`.
            //
            // The label comes ONLY from `delivery_estimate.label` (CRO handoff
            // 2026-10-04). There used to be a hard-coded '1–4 business days'
            // fallback here; the backend's promise moved to "1–3", so the
            // fallback would have printed a slower promise than the one we
            // make everywhere else. A delivery window is a promise, not a
            // default: when the label is absent the WHOLE row (dt + dd) is
            // hidden and the row is marked `data-delivery="absent"`, so the
            // gap is visible in the DOM instead of papered over.
            const delivery = (info && info.delivery_estimate) || {};
            const dLabel = typeof delivery.label === 'string' && delivery.label.trim()
                ? delivery.label.trim()
                : null;
            const dCutoff = typeof delivery.dispatch_cutoff_human === 'string' && delivery.dispatch_cutoff_human.trim()
                ? delivery.dispatch_cutoff_human.trim()
                : SPEC_DELIVERY_CUTOFF;
            const deliveryEl = document.getElementById('product-delivery');
            if (deliveryEl) {
                const deliveryDt = deliveryEl.previousElementSibling;
                if (dLabel) {
                    deliveryEl.innerHTML =
                        `<span class="buy-box__delivery-label">${Security.escapeHtml(dLabel)}</span>`
                        + this._dispatchClause(delivery, dCutoff);
                    deliveryEl.hidden = false;
                    deliveryEl.dataset.delivery = 'ok';
                } else {
                    deliveryEl.innerHTML = '';
                    deliveryEl.hidden = true;
                    deliveryEl.dataset.delivery = 'absent';
                    DebugLog.warn('[PDP] delivery_estimate.label absent — delivery row hidden, no fallback promise printed');
                }
                if (deliveryDt && deliveryDt.tagName === 'DT') deliveryDt.hidden = !dLabel;
            }

            // Returns row — `${days}-day returns · Policy ›` linking to ${url_path}.
            const returns = (info && info.trust_signals && info.trust_signals.returns) || {};
            const rDaysNum = Number(returns.days);
            const rDays = Number.isFinite(rDaysNum) && rDaysNum > 0 ? rDaysNum : SPEC_RETURNS_DAYS;
            const rUrlRaw = typeof returns.url_path === 'string' && returns.url_path.trim()
                ? returns.url_path.trim()
                : SPEC_RETURNS_URL;
            // Sanitise the URL — only same-origin relative paths or
            // https://www.inkcartridges.co.nz absolute URLs are allowed through.
            const rUrl = this._safeReturnsUrl(rUrlRaw, SPEC_RETURNS_URL);
            const returnsEl = document.getElementById('product-returns');
            if (returnsEl) {
                returnsEl.innerHTML =
                    `<span class="buy-box__returns-days">${rDays}-day returns</span>`
                    + ` <span class="buy-box__sep" aria-hidden="true">·</span> `
                    + `<a class="buy-box__returns-link" href="${Security.escapeAttr(rUrl)}">Policy <span aria-hidden="true">›</span></a>`;
            }

            // Same-day dispatch countdown (traffic-conversion-jul2026 §4).
            // STRICTLY ADDITIVE — it lives in its own element after the buy-box
            // <dl> and the locked "Order before ${cutoff} NZT for same-day
            // dispatch" copy above is untouched. That matters twice over: the
            // copy is pinned by tests/product-buybox-may2026.test.js, and it is
            // the string the backend prerender ships, so rewriting it here would
            // desync the SPA from what bots see.
            //
            // When same_day_eligible is false (weekends, after cutoff) this
            // renders nothing and the locked row is the fallback framing, which
            // is exactly the behaviour the handoff asks for.
            const countdownEl = document.getElementById('product-dispatch-countdown');
            if (countdownEl && typeof DispatchCountdown !== 'undefined') {
                DispatchCountdown.mount(countdownEl, delivery);
            }
        },

        /**
         * The dispatch clause after the delivery label, driven by
         * `delivery_estimate.same_day_eligible` (conversion handoff 2026-09-23 §3).
         *
         * Until Sep 2026 the "Order before <cutoff> NZT for same-day dispatch" line
         * printed UNCONDITIONALLY: at 20:55 NZT the PDP made that promise while
         * the same response said `same_day_eligible: false` — a claim the
         * business could not keep, on a page paid ad clicks land on.
         *
         *   true   → the locked copy (still pinned verbatim by
         *            product-buybox-may2026 §C), scoped "(Auckland metro)" when
         *            the backend's own promise text scopes it that way
         *   false  → "Ships next business day"
         *   absent → NO clause. Unknown eligibility is not a promise either way.
         */
        _dispatchClause(delivery, dCutoff) {
            const sep = ` <span class="buy-box__sep" aria-hidden="true">·</span> `;
            const eligible = delivery ? delivery.same_day_eligible : undefined;
            if (eligible === true) {
                const scope = DispatchCountdown.scope(delivery);   // utils.js loads first (defer order)
                return sep + `<span class="buy-box__delivery-cutoff">Order before ${Security.escapeHtml(dCutoff)} NZT for same-day dispatch${scope}</span>`;
            }
            if (eligible === false) {
                // Short enough to stay on the delivery row's one line at desktop
                // width — two lines here cost the Add button its first screen.
                return sep + '<span class="buy-box__delivery-cutoff">Ships next business day</span>';
            }
            return '';
        },

        /**
         * Compatible-product compliance disclaimer (Google Ads re-appeal,
         * Jul 2026). Renders the vetted trademark / third-party / Consumer
         * Guarantees Act panel between the buy box and the description for
         * COMPATIBLE products only. Keyed off the trusted `source` field, NOT
         * `isCompatible` (which is force-false for ribbons, so a compatible
         * ribbon must still get the disclaimer). The copy is vetted legal
         * phrasing — keep the trademark / third-party / supplier attribution
         * exactly as written, and never assert anything about the OEM's own
         * warranty. (Condensed 2026-07-15, owner request: the panel is now the
         * leanest compliant form — third-party / not-made-or-endorsed-by-OEM /
         * named legal entity. The "30-day satisfaction guarantee. …Consumer
         * Guarantees Act 1993 are unaffected." sentence was REMOVED here; CGA
         * disclosure still ships site-wide in js/footer.js. This intentionally
         * supersedes the ERR-078 parity restoration — the human panel is now
         * SHORTER than the backend prerender, so the prerender/meta re-sync is
         * owed backend-side, tracked as §5b in readfirst/backend-open-items-jul2026.md.
         * That is the SAFE cloaking direction — bots see more disclaimer than
         * humans, not less. The retired "12-month replacement warranty" claim
         * must NOT return.) Genuine / unknown-source products render nothing.
         */
        renderComplianceDisclaimer(info) {
            // Desktop headline twin (ERR-293): ONE line under the title, the
            // owner's wording; the full panel below still carries every word.
            this._setHeadline('product-headline-compliance',
                info && info.source === 'compatible'
                    ? `Compatible — not made by ${Security.escapeHtml(info.brandName || 'the printer manufacturer')}`
                    : '');
            if (!info || info.source !== 'compatible') return;
            const pricingEl = document.querySelector('.product-info__pricing');
            if (!pricingEl || document.getElementById('compat-disclaimer')) return;

            // Human product-type label, lowercased — mirrors the map used by
            // generateMetaDescription(); falls back to a generic noun.
            const typeLabels = {
                'ink': 'ink cartridge',
                'toner': 'toner cartridge',
                'drum': 'drum unit',
                'ribbon': 'printer ribbon'
            };
            const type = typeLabels[info.category] || 'cartridge';
            const oem = Security.escapeHtml(info.brandName || 'the printer manufacturer');

            const html = `
                <div class="compat-disclaimer" id="compat-disclaimer">
                    Compatible (third-party) ${type} for ${oem} printers — not made or endorsed by ${oem}. Sold by Office Consumables Ltd.
                </div>`;
            pricingEl.insertAdjacentHTML('afterend', html);
        },

        /**
         * Chip serial-number notice for compatible Brother LC436 / LC436XL
         * cartridges (owner, 21 Dec 2026). Each chip carries a serial label
         * (e.g. A1N2); the printer refuses a new cartridge whose serial matches
         * the one it last used. Compatible LC436 rows only; genuine Brother
         * cartridges never hit this. Static copy, always open (owner: never
         * collapsed). Left column, under Pack contents (owner, 21 Dec 2026: it
         * was 354px of the right column and left the left side empty); phones
         * show it after the buy box (CSS order 1).
         */
        renderChipNotice(info) {
            if (!info || info.source !== 'compatible' || document.getElementById('chip-notice')) return;
            if (!/LC436/i.test(`${info.sku || ''} ${info.name || ''}`)) return;
            // Last child of the left column, i.e. after Pack contents.
            const gallery = document.querySelector('.product-detail__layout .product-gallery');
            if (!gallery) return;
            gallery.insertAdjacentHTML('beforeend', `
                <div class="chip-notice" id="chip-notice">
                    <p class="chip-notice__title">Before you install: chip serial numbers</p>
                    <p><strong>LC436 and LC436XL</strong> cartridges have an authentication chip with a serial number. Brother uses it to check for genuine cartridges. If you install a cartridge with the same serial number too soon after the last one, the printer can show an error and refuse the cartridge.</p>
                    <p><strong>New users:</strong> if you have only used genuine Brother cartridges before, your first compatible cartridge will work without any problem.</p>
                    <p><strong>Tracking serial numbers:</strong> the serial is printed on the box and on the cartridge chip (for example <span class="chip-notice__code">A1N2</span>).</p>
                    <p><strong>Example:</strong> your printer has compatible cartridges labelled <span class="chip-notice__code">A1N2</span>. New cartridges also labelled <span class="chip-notice__code">A1N2</span> will be rejected, but cartridges labelled <span class="chip-notice__code chip-notice__code--ok">A1N3</span> will work. After you have used <span class="chip-notice__code chip-notice__code--ok">A1N3</span>, new <span class="chip-notice__code">A1N2</span> cartridges work again, because the printer only remembers the last serial number.</p>
                </div>`);
        },

        /**
         * Fill (or clear, with '') one line of #product-headline — the desktop
         * strip under the title (ERR-293). `html` is ALREADY ESCAPED by the
         * caller. The strip hides itself when both lines are empty, and CSS
         * hides it below 1100px, where the full blocks already sit above Add.
         */
        _setHeadline(id, html) {
            const line = document.getElementById(id);
            if (!line) return;
            line.innerHTML = html;
            line.hidden = !html;
            const strip = document.getElementById('product-headline');
            if (strip) strip.hidden = !strip.querySelector('.product-headline__line:not([hidden])');
        },

        /**
         * Business-account VOLUME price breaks (business-account-pricing v2,
         * Jul 2026).
         *
         * For a signed-in business customer, GET /api/business/pricing returns a
         * ladder of quantity breaks, each already capped by the "never sell at a
         * loss" floor. Every number here is rendered verbatim. We never compute
         * `retail x (1 - discount_percent)`: `discount_percent` is a CEILING, and
         * on a thin-margin item the floor reduces the realised discount
         * (`floored:true`), so the computed figure would be a promise checkout
         * does not keep.
         *
         * WHY THIS IS A LADDER AND NOT A PRICE. Under v2 there is no such thing
         * as "the business price" of a product: no band has ever had a qty-1
         * rung, so at quantity 1 a business account pays full retail. A single
         * business price with no quantity beside it — which is what v1 rendered
         * — is now simply wrong.
         *
         * The entry rung itself is BAND-DEPENDENT and this comment used to claim
         * otherwise ("3+ across every live band", true until 2026-08-02). It is
         * now 2+ in the three bands from $100 up and 3+ in the three below, which
         * is why `renderVolumePricing` reads `ladder.entry` and never a constant.
         *
         * Deliberately NOT touched: the itemprop="price" `content` attribute
         * of #product-price. That microdata mirrors the backend prerender and
         * feeds Google Merchant Center — writing a quantity or per-account
         * price into it would be cloaking. The element's visible TEXT does
         * follow the quantity box (syncVolumePricing, ERR-417); at quantity 1,
         * which is all a crawler sees, text and `content` are the same retail.
         *
         * Fail-soft: guests and retail accounts fire no request; any error, any
         * unfound SKU and any SKU whose band has no ladder leave the page exactly
         * as it is.
         */
        /**
         * The buy box below the price (.product-info__actions and everything
         * after it) ships `visibility: hidden` until `.product-info[data-ready]`
         * (pages.css). Measured 2026-10-26: #volume-pricing (212px) and the
         * value lines land ABOVE the Add row when the product renders, and once
         * the self-hosted fonts stopped holding first paint (ERR-374) Lighthouse
         * counted that move — mobile CLS 0.30 on GLC233BK. A row nobody has
         * seen yet does not count as a shift. Waits for the given renders, at
         * most REVEAL_CAP_MS; CSS reveals it anyway after 8s if this never runs.
         */
        REVEAL_CAP_MS: 1500,
        _revealBuyBox(pending) {
            const box = document.querySelector('.product-info');
            if (!box || box.hasAttribute('data-ready')) return;
            const done = () => box.setAttribute('data-ready', '');
            const cap = new Promise((r) => setTimeout(r, this.REVEAL_CAP_MS));
            Promise.race([Promise.allSettled(pending || []), cap]).then(done, done);
        },

        async renderVolumePricing(info) {
            const sku = info && info.sku;
            const section = document.getElementById('volume-pricing');
            if (!sku || !section || typeof Business === 'undefined') return;

            let ladder;
            let contract = null;
            try {
                // The product payload carries the public ladder — hand it over
                // first so this resolves with no request and no auth wait, for
                // guests included.
                Business.ingest(this.product);
                ladder = await Business.getLadderFor(sku);
                // This account's own negotiated price, if it has one. Separate
                // call on purpose: getLadderFor() answers from the PUBLIC cache
                // first and would never see a contract price. B2B users only —
                // getContractPrice() returns null without an active account, so
                // a guest fires nothing. See the docblock in js/business.js.
                contract = await Business.getContractPrice(sku);
            } catch (e) {
                DebugLog.warn('[PDP] volume pricing unavailable:', e && e.message);
                return;
            }

            // The shopper may have navigated to another product while the
            // request was in flight — never paint a stale ladder.
            if (!this.product || this.product.sku !== sku) return;

            this._contractPrice = contract || null;
            // A contract price is worth showing even when there is no ladder at
            // all: it IS the price this customer pays. Returning early on a null
            // ladder would hide the negotiated rate on every product whose band
            // has no volume discount.
            this.renderContractPrice();
            if (!ladder) { this.syncBreakLine(null); this.syncSale(); return; }

            this._volumeLadder = ladder;
            this.syncBreakLine(ladder);

            const qtyInput = document.getElementById('qty-input');
            const maxQty = this._qtyMax();

            const chips = ladder.breaks.map(rung => {
                // A break beyond the quantity box's own cap can be shown but must
                // not be tappable — silently setting a different number than the
                // chip advertises is the kind of small lie this whole module
                // exists to avoid.
                const reachable = rung.minQuantity <= maxQty;
                const pct = rung.percent != null
                    ? `<span class="volume-pricing__chip-pct">&minus;${Security.escapeHtml(Business.formatPercent(rung.percent))}</span>`
                    : '';
                return (
                    `<${reachable ? 'button' : 'span'} class="volume-pricing__chip"` +
                        (reachable ? ` type="button" data-qty="${rung.minQuantity}"` : ' aria-disabled="true"') +
                        ` data-testid="volume-chip"` +
                        (rung.floored ? ' data-floored="1"' : '') + '>' +
                        `<span class="volume-pricing__chip-qty">${Security.escapeHtml(Business.breakLabel(rung))}</span>` +
                        `<span class="volume-pricing__chip-price">${Security.escapeHtml(formatPrice(rung.businessPrice))}</span>` +
                        pct +
                    `</${reachable ? 'button' : 'span'}>`
                );
            }).join('');

            // Shown only when the floor actually bit on this SKU. `collapsed`
            // says how many rungs the API sent that buy nothing extra — they are
            // not rendered, so the customer is never told to buy 20 for the price
            // they already get at 10.
            const flooredNote = ladder.anyFloored
                ? `<p class="volume-pricing__note">This item is already close to cost, so its bulk pricing stops earlier than usual — the prices above are the lowest we can go.</p>`
                : '';

            section.innerHTML =
                `<p class="volume-pricing__eyebrow">Buy more, save more</p>` +
                `<div class="volume-pricing__chips" role="group" aria-label="Quantity price breaks">${chips}</div>` +
                `<p class="volume-pricing__status" id="volume-pricing-status" data-testid="volume-status" role="status" aria-live="polite"></p>` +
                flooredNote +
                // ERR-296 (turnaround doc #13): the ladder is where a bulk buyer
                // looks; /quote takes a photo, a pasted list, NZBN and PO.
                `<p class="volume-pricing__quote"><a href="/quote">Buying for several printers? Get a quote</a></p>`;
            section.hidden = false;

            section.querySelectorAll('.volume-pricing__chip[data-qty]').forEach(chip => {
                chip.addEventListener('click', () => {
                    if (!qtyInput) return;
                    qtyInput.value = chip.getAttribute('data-qty');
                    // Go through the box's own change handler so the shared clamp
                    // (and everything else listening) runs exactly as if the
                    // shopper had typed it.
                    qtyInput.dispatchEvent(new Event('change', { bubbles: true }));
                    qtyInput.focus();
                });
            });

            this.syncVolumePricing();
            // The ladder can arrive after the points line rendered at retail.
            this.syncPointsLine();
        },

        /**
         * The quantity box's real ceiling. setupEventListeners() clamps to
         * Cart.maxQuantityFor(stock); before it runs, fall back to the input's own
         * max attribute. Read rather than duplicated so the chips and the clamp
         * cannot disagree about what is reachable.
         * @returns {number}
         */
        _qtyMax() {
            const qtyInput = document.getElementById('qty-input');
            const max = qtyInput ? Number(qtyInput.max) : NaN;
            return Number.isFinite(max) && max > 0 ? max : 99;
        },

        /**
         * Repaint everything that depends on the CURRENT quantity: which chip is
         * active, the live "at this quantity you pay X" line, and the sticky
         * buy-bar's price.
         *
         * Called after the ladder renders and again on every quantity change.
         * Cheap, synchronous, and a no-op when there is no ladder — so the
         * quantity handlers can call it unconditionally.
         */
        /**
         * "Your price $104.90 — Jackson · saves $29.59 (22%)".
         *
         * ── WHAT THIS MUST NEVER TOUCH ────────────────────────────────────
         *
         * `#product-price` and its `itemprop="price"` content attribute. That
         * markup feeds Merchant Center and is crawled ANONYMOUSLY, so it must
         * keep showing the public list price: writing one account's negotiated
         * rate into it would be cloaking — a price in the structured data that
         * no crawler, and no other shopper, can ever be charged.
         *
         * Showing an authenticated customer an ADDITIONAL, labelled line is
         * personalisation, which the volume ladder already does in this same
         * section. Replacing the marked-up price is not. The distinction is the
         * whole reason this renders into #volume-pricing and nowhere else.
         *
         * Every figure is the server's. Nothing here computes a price, a saving
         * or a percent.
         */
        renderContractPrice() {
            const section = document.getElementById('volume-pricing');
            if (!section) return;
            const existing = section.querySelector('.volume-pricing__contract');
            const c = this._contractPrice;

            if (!c) { if (existing) existing.remove(); return; }

            const who = c.companyName ? ` — ${Security.escapeHtml(c.companyName)}` : '';
            // `savings_amount` / `savings_percent` are sent as 0 when there is
            // nothing to report, and absent when the server did not compute
            // them. Neither is a reason to print "saves $0.00".
            const saved = (c.savingsAmount != null && c.savingsAmount > 0)
                ? ` · saves ${Security.escapeHtml(formatPrice(c.savingsAmount))}${
                    c.savingsPercent != null && c.savingsPercent > 0
                        ? ` (${Security.escapeHtml(Business.formatPercent(c.savingsPercent))})` : ''}`
                : '';
            // price_source says which of contract / volume / list actually
            // applied at quantity 1. A contract price does NOT always win — the
            // account pays min(contract, ladder, list) — so when a rung beat it
            // we say the agreed price exists rather than claiming it is charged.
            const applies = c.priceSource !== 'volume';
            const html = applies
                ? `<p class="volume-pricing__contract"><strong>Your price ${Security.escapeHtml(formatPrice(c.yourPrice))}</strong>${who}${saved}</p>`
                : `<p class="volume-pricing__contract volume-pricing__contract--beaten"><strong>Your agreed price is ${Security.escapeHtml(formatPrice(c.contractPrice))}</strong>${who} — buying this many is cheaper still.</p>`;

            section.hidden = false;
            if (existing) existing.outerHTML = html;
            else section.insertAdjacentHTML('afterbegin', html);
        },

        syncVolumePricing() {
            const ladder = this._volumeLadder;
            const section = document.getElementById('volume-pricing');
            const stickyPrice = document.getElementById('sticky-atc-price');
            if (!ladder || !section || typeof Business === 'undefined') { this.syncSale(); return; }

            const qtyInput = document.getElementById('qty-input');
            const qty = Math.max(1, parseInt(qtyInput && qtyInput.value, 10) || 1);
            const rung = Business.offerAtQuantity(ladder, qty);

            section.querySelectorAll('.volume-pricing__chip').forEach(chip => {
                const at = Number(chip.getAttribute('data-qty'));
                const isActive = !!rung && at === rung.minQuantity;
                chip.classList.toggle('volume-pricing__chip--active', isActive);
                if (isActive) chip.setAttribute('aria-current', 'true');
                else chip.removeAttribute('aria-current');
            });

            const status = document.getElementById('volume-pricing-status');
            if (status) {
                const next = Business.nextBreak(ladder, qty);
                const parts = [];
                if (rung) {
                    parts.push(
                        `At ${qty} you pay ${formatPrice(rung.businessPrice)} each — ` +
                        `saving ${formatPrice(Business.lineSavings(ladder, qty))}.`
                    );
                } else if (ladder.contractPrice != null) {
                    // Below the entry rung, a contract customer pays their
                    // agreed price — not "the standard" one, which is a
                    // different number and not what this add-to-cart charges.
                    parts.push(`At ${qty} you pay your agreed ${formatPrice(ladder.basePrice)} each.`);
                } else {
                    parts.push(`At ${qty} you pay the standard ${formatPrice(ladder.retailPrice)} each.`);
                }
                if (next && next.quantityAtBreak <= this._qtyMax()) {
                    const units = next.unitsAway === 1 ? '1 more' : `${next.unitsAway} more`;
                    parts.push(`Add ${units} → ${formatPrice(next.rung.businessPrice)} each.`);
                }
                status.textContent = parts.join(' ');
            }

            // The sticky mobile buy-bar mirrors #product-price, which stays at
            // public retail for the microdata. Under v2 the price it should show
            // is a function of the quantity in the box, so it is driven from the
            // ladder rather than locked once: a rung applies -> that rung's unit
            // price; below the entry rung -> retail, because that is genuinely
            // what this add-to-cart will charge. The lock flag still keeps the
            // generic #product-price mirror from stomping the value.
            if (stickyPrice) {
                // basePrice is retailPrice unless a contract price applies, in
                // which case it is what this add-to-cart will actually charge.
                // Showing retail there would advertise a price this customer
                // will not be asked for.
                stickyPrice.textContent = formatPrice(rung ? rung.businessPrice : ladder.basePrice);
                stickyPrice.dataset.businessLocked = '1';
            }

            // The big price follows the quantity too (owner, 6 Dec 2026: at
            // qty 2 it read $170.49 beside an active "2+ $167.08" chip, which
            // looks like the discount is not applied). TEXT only — the
            // `content` attribute keeps public qty-1 retail, which is what a
            // crawler (always qty 1) sees in both places.
            const priceEl = document.getElementById('product-price');
            if (priceEl && priceEl.textContent) {
                const unit = rung ? rung.businessPrice : ladder.basePrice;
                priceEl.textContent = formatPrice(unit);
                const exGstEl = document.getElementById('product-exgst');
                if (exGstEl && typeof decorateExGst === 'function') {
                    exGstEl.setAttribute('data-exgst', String(unit));
                    decorateExGst(exGstEl.parentElement);
                }
            }
            this.syncSale();
        },

        /** The normal unit price for `n` units: bulk, agreed or retail. */
        _normalUnitAt(n) {
            const ladder = this._volumeLadder;
            if (ladder && typeof Business !== 'undefined') {
                const rung = Business.offerAtQuantity(ladder, n);
                return rung ? rung.businessPrice : ladder.basePrice;
            }
            const agreed = this._contractPrice && this._contractPrice.yourPrice;
            return agreed > 0 ? agreed : this._unitPrice;
        },

        /** How the quantity in the box divides during a limited-unit sale, or null. */
        _saleSplit() {
            const qtyInput = document.getElementById('qty-input');
            const qty = Math.max(1, parseInt(qtyInput && qtyInput.value, 10) || 1);
            return SaleOffer.split(SaleOffer.read(this.product), qty, n => this._normalUnitAt(n));
        },

        /**
         * Limited-unit sale (ERR-427): "Sale: $5.00 each for the first 3. After
         * that $10.00 each." Runs last in syncVolumePricing, so it has the final
         * say on the visible price. The `content` attribute stays retail, as for
         * the ladder. The bulk chips hide while the sale applies: their unit
         * prices are for normal units only.
         */
        syncSale() {
            const offer = SaleOffer.read(this.product);
            const priceEl = document.getElementById('product-price');
            const line = document.getElementById('product-sale-line');
            const was = document.getElementById('product-price-was');
            if (!offer || !priceEl || !line || !was) return;

            const split = this._saleSplit();
            const section = document.getElementById('volume-pricing');
            if (section && section.childElementCount) section.hidden = !!split;
            const breakLine = document.getElementById('product-break-line');
            if (breakLine) breakLine.hidden = !!split;
            const allOnSale = !!split && split.normalUnits === 0;
            was.hidden = !allOnSale;
            line.hidden = !split;
            const sticky = document.getElementById('sticky-atc-price');
            const show = split && !allOnSale ? split.normalUnit : allOnSale ? offer.price
                : this._normalUnitAt(Math.max(1, parseInt((document.getElementById('qty-input') || {}).value, 10) || 1));
            priceEl.textContent = formatPrice(show);
            if (sticky) { sticky.textContent = formatPrice(show); sticky.dataset.businessLocked = '1'; }
            const exGstEl = document.getElementById('product-exgst');
            if (exGstEl && typeof decorateExGst === 'function') {
                exGstEl.setAttribute('data-exgst', String(show));
                decorateExGst(exGstEl.parentElement);
            }
            if (!split) return;
            was.textContent = formatPrice(split.normalUnit);
            line.textContent = allOnSale
                ? `Sale: ${formatPrice(offer.price)} each for the first ${offer.remaining}. After that ${formatPrice(split.normalUnit)} each.`
                : `You get ${split.saleUnits} at ${formatPrice(offer.price)} each and ${split.normalUnits} at ${formatPrice(split.normalUnit)} each.`;
        },

        /**
         * ERR-301 (ad-clicks-to-orders handoff, 2026-10-02 §2 + §6): the fit
         * reassurance, ONE line directly under Add to Cart, then a plain
         * "See our reviews on Google" link. The backend's `how_to_check`
         * ("Search your printer model…") is NOT rendered: owner removed it from
         * every PDP, 12 Oct 2026.
         *
         * Every word comes from the product response: `label` from
         * trust_signals.compatibility_promise (the return
         * days are the backend's setting — never hard-code them), the reviews
         * URL from trust_signals.organization via TrustStats.googleReviewsUrl,
         * which refuses anything that is not an https Google URL. No stars, no
         * count, and never "guaranteed fit" / "fits your printer" (inv 13 — the
         * compatibility data has known errors).
         *
         * Hidden when the response carries none of the three.
         */
        renderPromise(info) {
            const el = document.getElementById('product-promise');
            if (!el) return;
            const ts = (info && info.trust_signals) || {};
            const promise = ts.compatibility_promise || {};
            const label = typeof promise.label === 'string' ? promise.label.trim() : '';
            const reviewsUrl = (typeof TrustStats !== 'undefined' && typeof TrustStats.googleReviewsUrl === 'function')
                ? TrustStats.googleReviewsUrl(ts.organization)
                : null;
            let html = '';
            if (label) html += `<p class="product-promise__label">${Security.escapeHtml(label)}</p>`;
            if (reviewsUrl) {
                html += `<a class="product-promise__reviews" href="${Security.escapeAttr(reviewsUrl)}" target="_blank" rel="noopener">See our reviews on Google</a>`;
            }
            el.innerHTML = html;
            el.hidden = !html;
        },

        /**
         * "Our compatible version" on a GENUINE PDP (FE master checklist item
         * 16, owner 6 Oct): 101 paid visits landed on genuine pages in 60 days
         * and bought nothing, and the page never showed the compatible we sell.
         * `compatible_alternatives` (GET /api/products/:sku) is up to 3 rows,
         * same capacity first; ABSENT on compatible rows and on genuine rows
         * with no match ⇒ the section stays hidden (a correct empty state, not
         * a failure). Mounted UNDER Add and the fit line, never above it.
         *
         * Wording (invariant 13): prices and page yields only. No "save", no
         * percentages, no "same quality" / "as good as genuine", no OEM logo —
         * the card shows the compatible's own tile image, never BrandSource.tile.
         */
        renderCompatibleAlternatives(info) {
            const el = document.getElementById('compatible-alternatives');
            if (!el) return;
            const html = this.compatibleAlternativesHtml(info);
            el.innerHTML = html;
            el.hidden = !html;
            if (html && el.dataset.compatBound !== '1') {
                el.dataset.compatBound = '1';
                el.addEventListener('click', (e) => {
                    const btn = e.target.closest && e.target.closest('[data-compat-add]');
                    if (btn && el.contains(btn)) this.addCompatibleAlternative(btn);
                });
            }
        },

        /** PURE: the section's markup, or '' when there is nothing to show. */
        compatibleAlternativesHtml(info) {
            if (!info || info.source !== 'genuine' || !Array.isArray(info.compatible_alternatives)) return '';
            const rows = info.compatible_alternatives.filter((a) => a && typeof a === 'object'
                && typeof a.sku === 'string' && a.sku && typeof a.slug === 'string' && a.slug
                && Number.isFinite(Number(a.retail_price)) && Number(a.retail_price) > 0).slice(0, 3);
            if (!rows.length) return '';
            const cards = rows.map((a) => {
                const href = `/products/${encodeURIComponent(a.slug)}/${encodeURIComponent(a.sku)}`;
                // ERR-359 — no `display_name` on alternatives yet (outbox 10-18 §3); clean() falls back.
                const name = (typeof ProductName !== 'undefined' ? ProductName.clean(a) : a.name) || a.sku;
                const imgSrc = a.image_url
                    ? Security.sanitizeUrl(typeof storageUrl === 'function' ? storageUrl(a.image_url) : a.image_url)
                    : null;
                const img = imgSrc && imgSrc !== '#'
                    ? `<img class="compat-alt__thumb" src="${Security.escapeAttr(imgSrc)}" alt="" loading="lazy" width="56" height="56">`
                    : '';
                const yieldText = this.pageYieldText(a.page_yield);
                const capacity = a.same_capacity === false ? this.capacityLabel(a.yield_tier, info.yield_tier) : '';
                const cost = this.costPer1000Text(a.retail_price, a.page_yield);
                const facts = [yieldText, capacity, cost].filter(Boolean)
                    .map((t) => `<span class="compat-alt__fact">${Security.escapeHtml(t)}</span>`).join('');
                const action = a.in_stock === false
                    ? `<span class="compat-alt__oos">Out of stock</span>`
                    : `<button type="button" class="btn btn--secondary compat-alt__add" data-compat-add${typeof a.id === 'string' && a.id ? ` data-id="${Security.escapeAttr(a.id)}"` : ''} data-sku="${Security.escapeAttr(a.sku)}" data-slug="${Security.escapeAttr(a.slug)}" data-name="${Security.escapeAttr(name)}" data-price="${Security.escapeAttr(String(Number(a.retail_price)))}" data-image="${Security.escapeAttr(imgSrc && imgSrc !== '#' ? imgSrc : '')}" aria-label="Add ${Security.escapeAttr(name)} to cart" data-suggest-surface="oos_alternative" data-track="cta_click" data-track-cta="compatible_alternative_add" data-track-location="product_page">Add</button>`;
                return `<li class="compat-alt__item" data-sku="${Security.escapeAttr(a.sku)}">`
                    + img
                    + `<span class="compat-alt__copy">`
                    +     `<span class="compat-alt__name">${Security.escapeHtml(name)}</span>`
                    +     `<span class="compat-alt__price">${Security.escapeHtml(formatPrice(Number(a.retail_price)))}</span>`
                    +     (facts ? `<span class="compat-alt__facts">${facts}</span>` : '')
                    + `</span>`
                    + `<span class="compat-alt__actions">`
                    +     `<a class="compat-alt__view" href="${Security.escapeAttr(href)}" data-suggest-surface="oos_alternative" data-sku="${Security.escapeAttr(a.sku)}" data-track="cta_click" data-track-cta="compatible_alternative_view" data-track-location="product_page">View</a>`
                    +     action
                    + `</span>`
                    + `</li>`;
            }).join('');
            const heading = rows.length > 1 ? 'Our compatible versions' : 'Our compatible version';
            const ownCost = this.costPer1000Text(info.retail_price, info.page_yield || info.pageYield);
            return `<h2 class="compat-alt__heading" id="compat-alt-heading">${heading}</h2>`
                + (ownCost ? `<p class="compat-alt__facts">This genuine product: ${Security.escapeHtml(ownCost)}</p>` : '')
                + `<ul class="compat-alt__list">${cards}</ul>`;
        },

        /**
         * PURE: "$4.10 per 1,000 pages", or '' unless `pageYield` is a plain
         * page count (3000, "1,000", "Up to 550"). ml, metres, per-roll and
         * ranges give nothing: a figure is never estimated.
         */
        costPer1000Text(price, pageYield) {
            const t = String(pageYield ?? '').trim().replace(/^up\s+to\s+/i, '');
            const p = Number(price);
            if (!/^\d[\d,]*$/.test(t) || !this.plausibleYield(t) || !(p > 0)) return '';
            return `${formatPrice(p / this.plausibleYield(t) * 1000)} per 1,000 pages`;
        },

        /** PURE: the progress line under Add; '' when the threshold or a figure is unknown. */
        freeShipProgressText(threshold, subtotal, lineTotal) {
            if (!(threshold > 0) || !(subtotal >= 0) || !(lineTotal > 0)) return '';
            const gap = Math.round(threshold * 100) - Math.round((subtotal + lineTotal) * 100);
            return gap > 0 ? `Add ${formatPrice(gap / 100)} more for free shipping` : 'This order ships free';
        },

        /**
         * Cart subtotal + this item at the quantity in the box. The threshold is
         * the cart summary's, else value-props'; a cart with lines but no server
         * summary has an unknown subtotal, so the line hides. Called on quantity
         * change and by Cart on every repaint.
         */
        syncFreeShip() {
            const el = document.getElementById('product-free-ship-progress');
            if (!el) return;
            const cart = typeof Cart !== 'undefined' ? Cart : null;
            const qtyInput = document.getElementById('qty-input');
            let text = '';
            if (cart && !cart.loading && this.product && qtyInput && document.getElementById('add-to-cart-btn')) {
                const s = cart.serverSummary;
                const threshold = Number(s && s.free_shipping_threshold) || this._freeShipThreshold;
                const subtotal = s && s.subtotal != null ? Number(s.subtotal) : (cart.items.length ? NaN : 0);
                const qty = Math.max(1, parseInt(qtyInput.value, 10) || 1);
                const split = this._saleSplit();
                const lineTotal = split
                    ? SaleOffer.read(this.product).price * split.saleUnits + split.normalUnit * split.normalUnits
                    : this._normalUnitAt(qty) * qty;
                text = this.freeShipProgressText(threshold, subtotal, lineTotal);
            }
            el.textContent = text;
            el.hidden = !text;
        },

        /** PURE: "1,000 pages" from `page_yield` (a string such as "1,000", or a number); '' when absent. */
        pageYieldText(pageYield) {
            if (typeof pageYield === 'number') {
                return Number.isFinite(pageYield) && pageYield > 0 ? `${pageYield.toLocaleString('en-NZ')} pages` : '';
            }
            const t = typeof pageYield === 'string' ? pageYield.trim() : '';
            if (/^\d[\d,]*$/.test(t) && Number(t.replace(/,/g, '')) > 0) return `${t} pages`;
            // Item 16 (ERR-371): compatible_alternatives[].page_yield arrives as
            // "Up to 550" — shown as "Up to 550 pages". Any other free text is
            // still refused (never a number we cannot stand behind).
            const upTo = /^up to (\d[\d,]*)$/i.exec(t);
            return upTo && Number(upTo[1].replace(/,/g, '')) > 0 ? `Up to ${upTo[1]} pages` : '';
        },

        /**
         * PURE: the capacity line when `same_capacity` is false — "XL — higher
         * capacity" (owner: a dearer higher-capacity cartridge is still worth
         * offering). Higher/lower is claimed only when BOTH tiers are known;
         * otherwise the tier alone ("XL capacity"), never a guessed direction.
         */
        capacityLabel(altTier, genuineTier) {
            const RANK = { STD: 1, XL: 2, XXL: 3, XXXL: 4 };
            const a = typeof altTier === 'string' ? altTier.trim().toUpperCase() : '';
            const g = typeof genuineTier === 'string' ? genuineTier.trim().toUpperCase() : '';
            if (!a) return '';
            const label = a === 'STD' ? 'Standard' : a;
            if (RANK[a] && RANK[g] && RANK[a] > RANK[g]) return `${label} \u2014 higher capacity`;
            if (RANK[a] && RANK[g] && RANK[a] < RANK[g]) return `${label} \u2014 lower capacity`;
            return `${label} capacity`;
        },

        /**
         * Add one alternative. Since the backend's 7 Oct reply (ERR-313) each
         * row carries the product `id`, so the line goes straight to
         * Cart.addItem from the button's own data — no lookup on the click.
         * A row WITHOUT `id` (GET /api/products/:sku is edge-cached for up to
         * 5 minutes, so a pre-deploy copy can still arrive) is resolved by SKU
         * first, the same lookup the /cart?add= deep link uses. A miss is said
         * OUT LOUD, never a silent dead button.
         *
         * The row has no `stock_quantity`. The id path therefore adds the line
         * with stock ABSENT (unknown, never 0 — addItem keeps it only when
         * finite) and addItem's own loadFromServer() fills it from the server
         * cart's `product.stock_quantity`, which is where every later cap reads
         * it (maxQuantityFor). Quantity 1 cannot exceed stock on an in-stock row.
         */
        async addCompatibleAlternative(btn) {
            if (!btn || btn.disabled) return;
            const sku = btn.dataset.sku;
            btn.disabled = true;
            btn.textContent = 'Adding\u2026';
            const reset = (text) => { btn.textContent = text; setTimeout(() => { btn.textContent = 'Add'; btn.disabled = false; }, text === 'Add' ? 0 : 1500); };
            try {
                const id = btn.dataset.id;
                if (id && typeof Cart !== 'undefined') {
                    const result = await Cart.addItem({
                        id,
                        name: btn.dataset.name || sku,
                        price: Number(btn.dataset.price) || 0,
                        sku,
                        image: btn.dataset.image || '',
                        quantity: 1,
                        product_source: 'compatible',
                        slug: btn.dataset.slug || ''
                    });
                    reset(result && result.ok === false ? 'Add' : 'Added!');
                    return;
                }
                const res = (typeof API !== 'undefined') ? await API.getProduct(sku) : null;
                const d = res && res.ok && res.data ? res.data : null;
                if (!d || !d.id || typeof Cart === 'undefined') {
                    if (typeof showToast === 'function') showToast('Couldn\u2019t add this item. Open its page to add it.', 'error');
                    reset('Add');
                    return;
                }
                const result = await Cart.addItem({
                    id: d.id,
                    name: d.name || btn.dataset.name || sku,
                    price: Number(d.retail_price) || Number(btn.dataset.price) || 0,
                    sku: d.sku || sku,
                    image: d.image_url || btn.dataset.image || '',
                    brand: (d.brand && typeof d.brand === 'object') ? (d.brand.name || '') : (d.brand || ''),
                    quantity: 1,
                    product_source: d.source || 'compatible',
                    product_type: d.product_type || null,
                    slug: d.slug || '',
                    stock_quantity: d.stock_quantity
                });
                // A refusal is rolled back and toasted by addItem itself.
                reset(result && result.ok === false ? 'Add' : 'Added!');
            } catch (err) {
                if (typeof DebugLog !== 'undefined') DebugLog.warn('compatible alternative add failed:', err);
                if (typeof showToast === 'function') showToast('Couldn\u2019t add this item. Open its page to add it.', 'error');
                reset('Add');
            }
        },

        /**
         * Programme facts (conversion handoff §4.2): the free-shipping
         * threshold, in its own line directly under Add (#product-free-ship,
         * owner 13 Oct 2026, ERR-330), and the phone number with the founding
         * year (older buyers call before they buy — §8.2).
         *
         * Points come ONLY from this product's `reward_points` (CRO handoff
         * 2026-10-04); the free-shipping line ONLY from /api/site/value-props;
         * phone + founded year ONLY from this product's trust_signals. Each line
         * is omitted when its source is missing — never a default number.
         */
        async renderValueLines(info) {
            const el = document.getElementById('product-value-lines');
            if (!el) return;
            const contact = info && info.trust_signals && info.trust_signals.contact;
            const org = info && info.trust_signals && info.trust_signals.organization;
            const vp = (typeof ValueProps !== 'undefined') ? await ValueProps.load() : { ok: false, error: 'ValueProps missing' };
            const ship = vp.ok ? ValueProps.freeShipping(vp.data) : null;
            el.dataset.valueProps = vp.ok ? 'ok' : 'unavailable';
            this._freeShipThreshold = ship ? ship.threshold : null;

            const lines = [];
            // Points are printed only when the PRODUCT carries `reward_points`
            // (CRO handoff 2026-10-04: absent = programme off for this
            // product). value-props no longer decides it — its site-wide rate
            // cannot see a per-product multiplier. The line itself lives in the
            // PRICE row (#product-points-line, FE master checklist item 6):
            // this block sits below Add on desktop (pages.css, ERR-293).
            this._rewardPoints = this.validRewardPoints(info && info.reward_points);
            const shipEl = document.getElementById('product-free-ship');
            if (shipEl) {
                const headline = ship && typeof ship.headline === 'string' ? ship.headline.trim() : '';
                shipEl.innerHTML = headline
                    ? '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="1" y="3" width="15" height="13"/><polygon points="16 8 20 8 23 11 23 16 16 16 16 8"/><circle cx="5.5" cy="18.5" r="2.5"/><circle cx="18.5" cy="18.5" r="2.5"/></svg>'
                        + `<span>${Security.escapeHtml(headline)}</span>`
                    : '';
                shipEl.hidden = !headline;
            }
            const phone = contact && typeof contact.phone_display === 'string' ? contact.phone_display.trim() : '';
            const tel = contact && typeof contact.phone_tel_href === 'string' ? contact.phone_tel_href.replace(/[^+\d]/g, '') : '';
            if (phone && tel) {
                const year = org && Number.isInteger(org.founded_year) ? org.founded_year : null;
                lines.push(`<p class="product-value-lines__call">Questions? Call <a href="tel:${Security.escapeAttr(tel)}">${Security.escapeHtml(phone)}</a>`
                    + (year ? ` · NZ company since ${year}` : '') + `</p>`);
            }
            // Business fleet block: every sentence comes from value-props
            // `business_fleet` (headline/detail); only the link label is ours.
            const bf = vp.ok && vp.data ? vp.data.business_fleet : null;
            const bfDetail = bf && typeof bf.detail === 'string' ? bf.detail.trim() : '';
            if (bfDetail) {
                const bfHead = typeof bf.headline === 'string' ? bf.headline.trim() : '';
                const bfPath = typeof bf.cta_path === 'string' && /^\/(?!\/)/.test(bf.cta_path) ? bf.cta_path : '/business';
                lines.push('<div class="product-value-lines__fleet">'
                    + (bfHead ? `<p><strong>${Security.escapeHtml(bfHead)}</strong></p>` : '')
                    + `<p>${Security.escapeHtml(bfDetail)}</p>`
                    + `<p><a href="${Security.escapeAttr(bfPath)}">Set up a business account</a></p></div>`);
            }
            el.innerHTML = lines.join('');
            el.hidden = lines.length === 0;
            this.syncPointsLine();
        },

        /**
         * `reward_points` from GET /api/products/:sku (CRO handoff
         * 2026-10-04): `{ points, points_per_dollar, multiplier,
         * redemption_rate }` for ONE unit. Returns the object only when every
         * field is a usable number — a half-formed block would print a wrong
         * figure, so it is treated as absent (no line), never patched.
         */
        validRewardPoints(rp) {
            if (!rp || typeof rp !== 'object') return null;
            const points = Number(rp.points);
            const ppd = Number(rp.points_per_dollar);
            const mult = Number(rp.multiplier);
            const rate = Number(rp.redemption_rate);
            if (!Number.isInteger(points) || points < 0 || !(ppd > 0) || !(mult > 0) || !(rate > 0)) return null;
            return { points, pointsPerDollar: ppd, multiplier: mult, redemptionRate: rate };
        },

        /**
         * Points for `qty` units at `unitPrice`, by the BACKEND's formula
         * (handoff §3): floor(unit_price × qty) × points_per_dollar ×
         * multiplier. The floor is on DOLLARS, then multiplied — not
         * floor(cents × rate / 100), which disagrees with the server whenever
         * points_per_dollar > 1. Money is summed in integer cents so float
         * noise cannot drop a dollar. At qty 1 and the retail price the
         * server's own `points` is returned verbatim — we never second-guess
         * the figure we were given.
         * @returns {{points:number, value:number}|null}  value = $ off
         */
        rewardPointsFor(rp, unitPrice, qty, retailPrice) {
            if (!rp) return null;
            const n = Math.max(1, Math.floor(Number(qty)) || 1);
            const unitCents = Math.round(Number(unitPrice) * 100);
            if (!(unitCents > 0)) return null;
            const isServerFigure = n === 1 && unitCents === Math.round(Number(retailPrice) * 100);
            const points = isServerFigure
                ? rp.points
                : Math.floor((unitCents * n) / 100) * rp.pointsPerDollar * rp.multiplier;
            if (!(points >= 1)) return null;
            // redemption_rate = points per $1 off; value rounded DOWN to the cent.
            const value = Math.floor((points * 100) / rp.redemptionRate) / 100;
            return { points, value };
        },

        /**
         * "Earn N points ($X) on this order" for the quantity in the box, at
         * the unit price this add-to-cart will charge: the ladder rung when
         * one applies, else retail. Figures from `reward_points` only.
         */
        /**
         * "3+ $59.28 each · See all prices" beside the price (checklist item 26a,
         * ERR-371). The figures are the ladder's FIRST rung — the server's
         * `quantity_breaks[0]` as normalised by Business (min quantity and
         * business_price); nothing is calculated here. Never "on all orders",
         * and it never applies to one unit (the label says 3+). Only 4.5% of ad
         * order lines reached 3+ and the desktop PDP showed this price only at
         * y 856, below the fold. "See all prices" jumps to the ladder.
         *
         * Replaces the "3+ from $X each" line ERR-318 removed (owner, 24 Oct
         * 2026: re-add it on the price row).
         */
        syncBreakLine(ladder) {
            // WHERE: at the end of the Availability row, directly under the
            // price. The price row itself is full at 1280–1366px (price, Incl.
            // GST, reward points): the line wrapped there and pushed Add down
            // 26px — under the consent bar on CTN2030BK at 1280x551 (measured).
            // The Availability row ("✓ In Stock") has ~300px free, so this
            // costs no height. The stock renderer rewrites #product-stock's
            // innerHTML, so the span is (re)attached here, idempotently.
            const stock = document.getElementById('product-stock');
            if (!stock) return;
            let el = document.getElementById('product-break-line');
            const entry = ladder && ladder.entry;
            if (!entry || !Number.isFinite(entry.businessPrice) || !Number.isFinite(entry.minQuantity)
                || typeof Business === 'undefined') {
                if (el) el.remove();
                return;
            }
            if (!el || el.parentElement !== stock) {
                if (el) el.remove();
                el = document.createElement('span');
                el.id = 'product-break-line';
                el.className = 'product-info__break';
                el.dataset.testid = 'product-break';
                stock.appendChild(el);
            }
            el.innerHTML = `${Security.escapeHtml(Business.breakLabel(entry))} ${Security.escapeHtml(formatPrice(entry.businessPrice))} each`
                + ` · <a class="product-info__break-link" href="#volume-pricing">See all prices</a>`;
        },

        syncPointsLine() {
            const line = document.getElementById('product-points-line');
            if (!line) return;
            // The span is static markup now (price row, item 6), so it outlives
            // a render: a product without `reward_points` must clear it.
            if (!this._rewardPoints) { line.hidden = true; line.textContent = ''; return; }
            const qtyInput = document.getElementById('qty-input');
            const qty = Math.max(1, parseInt(qtyInput && qtyInput.value, 10) || 1);
            const ladder = this._volumeLadder;
            const rung = ladder && typeof Business !== 'undefined' ? Business.offerAtQuantity(ladder, qty) : null;
            // Points follow what is paid, so a sale lowers them.
            const split = this._saleSplit();
            const unit = split
                ? (SaleOffer.read(this.product).price * split.saleUnits + split.normalUnit * split.normalUnits) / qty
                : rung ? rung.businessPrice : this._unitPrice;
            const earn = this.rewardPointsFor(this._rewardPoints, unit, qty, this._unitPrice);
            if (!earn) { line.hidden = true; line.textContent = ''; return; }
            // "Earn N reward points": the FE master checklist's own words
            // (item 6). No "on this order" since the line moved into the
            // price row: at 1280px the row is 442px wide and the longer
            // sentence (292px) wrapped under the price, pushing Add down 24px.
            line.textContent = `Earn ${earn.points.toLocaleString('en-NZ')} reward points (${formatPrice(earn.value)})`;
            line.hidden = false;
        },

        /**
         * Value-pack upsell (IA reorg Jul 2026). The backend's product payload
         * carries `pack_suggestion` — the multipack of the SKU being viewed —
         * with sku/slug/name/retail_price/image_url/individual_total/
         * savings_amount(/savings_percent). Fail-soft: the #pack-upsell
         * container ships hidden and stays hidden unless the suggestion is
         * complete and sane. Savings render as DOLLARS ONLY — packs never show
         * a percent (value-pack convention, May 2026).
         */
        renderPackSuggestion(info) {
            const el = document.getElementById('pack-upsell');
            if (!el) return;
            const ps = info && info.pack_suggestion;
            const price = ps ? parseFloat(ps.retail_price) : NaN;
            const savings = ps ? parseFloat(ps.savings_amount) : NaN;
            if (!ps || typeof ps !== 'object' || !ps.sku || !ps.slug
                || !Number.isFinite(price) || price <= 0
                || !Number.isFinite(savings) || savings <= 0) {
                el.hidden = true;
                return;
            }
            const href = `/products/${encodeURIComponent(ps.slug)}/${encodeURIComponent(ps.sku)}`;
            const individualTotal = parseFloat(ps.individual_total);
            const compareHtml = (Number.isFinite(individualTotal) && individualTotal > price)
                ? ` <s class="pack-upsell__compare">${Security.escapeHtml(formatPrice(individualTotal))}</s>`
                : '';
            const imgSrc = ps.image_url
                ? Security.sanitizeUrl(typeof storageUrl === 'function' ? storageUrl(ps.image_url) : ps.image_url)
                : null;
            const imgHtml = imgSrc && imgSrc !== '#'
                ? `<img class="pack-upsell__thumb" src="${Security.escapeAttr(imgSrc)}" alt="" width="56" height="56" loading="lazy" decoding="async">`
                : '';
            // "…vs buying the 4 separately" only with a real count from the
            // backend (`cartridge_count`, corrected 2026-09-23 along with
            // individual_total — conversion handoff §5). No count ⇒ the generic
            // wording, never a guessed number.
            const count = parseInt(ps.cartridge_count, 10);
            const vs = Number.isFinite(count) && count > 1
                ? `vs buying the ${count} separately`
                : 'vs buying them separately';
            el.innerHTML =
                `<div class="pack-upsell__eyebrow">Buy the full set</div>`
                + `<a href="${Security.escapeAttr(href)}" class="pack-upsell__body" data-track="cta_click" data-track-cta="pack_upsell" data-track-location="product_page">`
                +     imgHtml
                +     `<span class="pack-upsell__copy">`
                +         `<span class="pack-upsell__name">${Security.escapeHtml((typeof ProductName !== 'undefined' ? ProductName.clean(ps) : ps.name) || ps.sku)}</span>`
                +         `<span class="pack-upsell__price">${Security.escapeHtml(formatPrice(price))}${compareHtml}</span>`
                +         `<span class="pack-upsell__savings">Saves ${Security.escapeHtml(formatPrice(savings))} ${vs}</span>`
                +     `</span>`
                +     `<span class="pack-upsell__arrow" aria-hidden="true">›</span>`
                + `</a>`;
            el.hidden = false;
        },

        /**
         * Pack-vs-singles savings (traffic-conversion-jul2026 §3).
         *
         * Backend field `pack_savings_vs_singles`, present ONLY on packs and
         * ONLY when the pack actually beats buying the constituent singles:
         *
         *   { individual_total, pack_price, savings_amount, savings_percent,
         *     cartridge_count, savings_per_cartridge }
         *
         * This is the mirror image of renderPackSuggestion() above: that one
         * runs on a SINGLE and points at the pack; this one runs on the PACK and
         * proves the pack was the right call. They can never both fire.
         *
         * DOLLARS ONLY. The payload carries `savings_percent` and the backend
         * handoff's example copy used it — we deliberately drop it. Every
         * pack-savings surface on this site suppresses the percent
         * (value-pack-savings-no-percent.test.js pins products.js, shop-page.js
         * and the PDP price line), because the "Value Pack" ribbon already
         * broadcasts the bulk discount and a second percent on the same screen
         * reads as duplicate copy. A new surface that showed it would be the
         * only one — inconsistency is worse than a missing number.
         */
        renderPackSavingsVsSingles(info) {
            const el = document.getElementById('product-pack-savings');
            if (!el) return;
            const ps = info && info.pack_savings_vs_singles;
            const savings = ps ? parseFloat(ps.savings_amount) : NaN;
            const count = ps ? parseInt(ps.cartridge_count, 10) : NaN;
            if (!ps || typeof ps !== 'object'
                || !Number.isFinite(savings) || savings <= 0
                || !Number.isFinite(count) || count <= 1) {
                el.hidden = true;
                el.innerHTML = '';
                return;
            }
            // "…all 3 individually" only reads correctly with a real count; the
            // guard above guarantees one, so no generic fallback is needed.
            let html = `<span class="product-info__pack-savings-headline">`
                + `Save ${Security.escapeHtml(formatPrice(savings))} vs buying all ${count} individually`
                + `</span>`;
            const perCartridge = parseFloat(ps.savings_per_cartridge);
            if (Number.isFinite(perCartridge) && perCartridge > 0) {
                html += `<span class="product-info__pack-savings-sub">`
                    + `${Security.escapeHtml(formatPrice(perCartridge))} per cartridge`
                    + `</span>`;
            }
            el.innerHTML = html;
            el.hidden = false;
        },

        /**
         * Out-of-stock social proof (traffic-conversion-jul2026 §3).
         *
         * Backend field `waitlist_count` — an integer present only when the
         * product is out of stock AND at least 5 people are waiting.
         *
         * PROOF ONLY. The handoff asked for this "next to the notify-me /
         * waitlist CTA", but there is no such CTA and reinstating one would
         * reverse a deliberate decision: contact-button-may2026.md retired the
         * waitlist UI sitewide so every OOS product has exactly ONE call to
         * action, "Contact us" → /contact. The waitlist API wrappers in api.js
         * stay mounted and stay uncalled. This line sits ABOVE that button and
         * tells the shopper the demand is real; the button still does the work.
         */
        renderWaitlistProof(info) {
            const el = document.getElementById('product-waitlist-proof');
            if (!el) return;
            const raw = info && info.waitlist_count;
            const count = typeof raw === 'number' ? raw : parseInt(raw, 10);
            // Backend gates at >= 5; we re-check > 0 so a future loosening (or a
            // stray 0) can never paint "0 people are waiting".
            if (!Number.isFinite(count) || count <= 0) {
                el.hidden = true;
                el.textContent = '';
                return;
            }
            el.textContent = count === 1
                ? '1 person is waiting for this to come back'
                : `${count} people are waiting for this to come back`;
            el.hidden = false;
        },

        /**
         * Printer-scoped recent-purchase proof (traffic-conversion-jul2026 §3).
         *
         * Backend field `bought_for_this_printer`, returned only when the PDP
         * was requested with ?printer_slug=, the product actually fits that
         * printer, and at least 10 were bought in the window:
         *
         *   { count: 14, printer_name: "Brother MFC-J5330DW", window_days: 90 }
         *
         * `printer_name` is backend-supplied but rendered as untrusted text.
         */
        renderPrinterPurchaseProof(info) {
            const el = document.getElementById('product-printer-proof');
            if (!el) return;
            const bp = info && info.bought_for_this_printer;
            const count = bp ? parseInt(bp.count, 10) : NaN;
            const windowDays = bp ? parseInt(bp.window_days, 10) : NaN;
            if (!bp || typeof bp !== 'object' || !Number.isFinite(count) || count <= 0) {
                el.hidden = true;
                el.textContent = '';
                return;
            }
            const days = Number.isFinite(windowDays) && windowDays > 0 ? windowDays : 90;
            const printerName = typeof bp.printer_name === 'string' ? bp.printer_name.trim() : '';
            el.textContent = printerName
                ? `${count} bought in the last ${days} days for the ${printerName}`
                : `${count} bought in the last ${days} days`;
            el.hidden = false;
        },

        /**
         * Returns-policy URL is operator-controlled (env-driven backend field),
         * but we treat it as untrusted on the client. Allow only same-origin
         * relative paths or the canonical https://www.inkcartridges.co.nz host.
         * Anything else (javascript:, data:, foreign hosts) collapses to the
         * spec default so a misconfigured env var cannot punch a hole in the
         * PDP. Mirrors the discipline of Security.sanitizeUrl used on images.
         */
        _safeReturnsUrl(raw, fallback) {
            try {
                if (raw.startsWith('/')) return raw;
                const u = new URL(raw);
                if (u.protocol !== 'https:' && u.protocol !== 'http:') return fallback;
                if (u.host === 'www.inkcartridges.co.nz' || u.host === 'inkcartridges.co.nz') {
                    return u.pathname + u.search + u.hash;
                }
                return fallback;
            } catch (_) {
                return fallback;
            }
        },

        // renderCompatPreview / renderCompatibilityTab were DELETED (ERR-135).
        // Both were unreachable: renderCompatibilityTab had no caller, and every
        // element the pair wrote to — #compat-preview, #compat-preview-list,
        // #compat-preview-more, #compatible-printers-list, #tab-btn-compatibility
        // — exists in zero HTML files. They were found during the wrong-family
        // audit and removed rather than left to imply the PDP has a
        // compatibility tab that it does not have.

        /**
         * Ink type paragraph for compatible ink (owner, 21 Dec 2026). The owner
         * sets `ink_type` (pigment | dye) per product in admin; null or any
         * other value renders nothing (genuine rows, rows not set yet, a
         * backend without the column). Static copy only. Inserted after
         * .product-info__header (a direct .product-info child) so CSS order 1
         * puts it below Add, like #chip-notice. LC436 pigment rows get the
         * owner's exact LC436P wording (email of 25 Dec 2026, replaces the 21 Dec
         * text); other pigment rows get the same text without the range name.
         * The ink volume line of that email is the ink_volume_ml spec pill.
         */
        renderInkType(info) {
            if (!info || info.source !== 'compatible' || document.getElementById('ink-type')) return;
            let title, text;
            if (info.ink_type === 'pigment') {
                const isLc436 = /LC436/i.test(`${info.sku || ''} ${info.name || ''}`);
                title = 'Ink type: Pigment-based';
                text = `
                    <p>${isLc436 ? 'The pigmented LC436P ink range' : 'Pigment ink'} can be advantageous when prints need to last or withstand handling. Compared with dye ink, it generally offers:</p>
                    <ul>
                        <li>Better resistance to water and smudging.</li>
                        <li>Better resistance to fading from light.</li>
                    </ul>
                    <p><strong>NB:</strong> ${isLc436
                        ? 'Don\'t mix the LC436P pigment inks with the standard more common LC436 dye ink range'
                        : 'Don\'t mix pigment inks with dye inks'} as mixing ink types can cause poor results or loss of pigment suspension causing printhead problems.</p>`;
            } else if (info.ink_type === 'dye') {
                title = 'Ink type: Dye-based';
                text = '<p>This is a dye-based ink. Dye-based ink gives bright, vivid colours and smooth photo prints. Prints can fade sooner in direct sunlight and can smudge if they get wet, so keep important prints away from light and moisture.</p>';
            } else {
                return;
            }
            const anchor = document.querySelector('.product-info__header');
            if (!anchor) return;
            anchor.insertAdjacentHTML('afterend', `
                <div class="ink-type" id="ink-type">
                    <p class="ink-type__title">${title}</p>
                    ${text}
                </div>`);
        },

        renderRibbonDescription(info) {
            if (!info.description_html) return;
            const productLabel = Security.escapeHtml(info.displayName || info.name || 'This Product');
            const html = `
                <div class="ribbon-description ribbon-description--inline" id="ribbon-description">
                    <div class="ribbon-description__content">${Security.sanitizeHtml(info.description_html)}</div>
                </div>`;
            const skuEl = document.getElementById('product-sku');
            if (skuEl) {
                skuEl.insertAdjacentHTML('afterend', html);
            }
        },

        /**
         * Build a printer-hub deep link — marketing-audit-may-2026.md §2.
         *
         * The canonical printer hub is `/shop?brand=<brand_slug>&printer_slug=
         * <slug>`. Both halves now arrive on the API (`compatible_printers[]`
         * entries carry `slug` + `brand_slug`; `compatible_printers_grouped`
         * carries `brand_slug` + per-model `slug`), so the storefront no
         * longer has to guess them from the display name.
         *
         * When a usable slug pair is missing (legacy row), we degrade to a
         * `/shop?q=<name>` search so the link still resolves to something
         * sensible rather than 404-ing.
         */
        _printerHubHref(entry) {
            if (!entry) return '/shop';
            const brandSlug = entry.brand_slug
                || (entry.brand ? String(entry.brand).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') : '');
            const name = entry.full_name || entry.name
                || (entry.brand && entry.model_name ? `${entry.brand} ${entry.model_name}` : entry.model_name)
                || '';
            if (brandSlug && entry.slug) {
                return `/shop?brand=${encodeURIComponent(brandSlug)}&printer_slug=${encodeURIComponent(entry.slug)}`;
            }
            return `/shop?q=${encodeURIComponent(name || brandSlug)}`;
        },

        /**
         * Fast path — render the backend's `compatible_printers_grouped`
         * (marketing-audit-may-2026.md §1.4). Collapses a 40-line printer
         * dump into one "Fits <Brand> — model, model, model + N more" row
         * per brand, brand-sorted descending by `total`, each of the first
         * three models deep-linked to its printer hub.
         *
         * @returns {boolean} true when it rendered (caller then skips the
         *   flat-list and Supabase fallbacks).
         */
        _renderGroupedPrinterCompat(info) {
            // Ribbons keep their own `/ribbons?printer_model=` routing — the
            // grouped contract is an ink/toner printer-hub feature.
            if (info.category === 'ribbon') return false;
            const groups = Array.isArray(info.compatible_printers_grouped)
                ? info.compatible_printers_grouped.filter(g => g && g.brand)
                : [];
            if (!groups.length) return false;

            const rows = groups.map(group => {
                const models = Array.isArray(group.top_models) ? group.top_models.filter(m => m && (m.display_name || m.full_name)) : [];
                const linked = models.map(m => {
                    const href = this._printerHubHref({ slug: m.slug, brand_slug: group.brand_slug, brand: group.brand, full_name: m.full_name });
                    // The row already says "Fits <brand>", so each model drops the
                    // brand: "Fits Brother HL-L2300D", never "Fits Brother Brother
                    // HL L2300D" (backend re-check 2026-09-28 §5 #9, ERR-294).
                    // The backend's display_name first (BF-093, ERR-299).
                    const shown = m.display_name || m.full_name;
                    const cleaned = (typeof ProductName !== 'undefined' && ProductName.compatModel)
                        ? (ProductName.compatModel(shown, group.brand) || shown)
                        : shown;
                    const label = (typeof PrinterName !== 'undefined')
                        ? PrinterName.withoutBrand(cleaned, group.brand)
                        : cleaned;
                    return `<a href="${Security.escapeAttr(href)}" class="printer-link">${Security.escapeHtml(label)}</a>`;
                }).join(', ');
                const total = Number(group.total) || models.length;
                const remaining = total - models.length;
                // "+ N more" is plain text by design (audit §1.4 renders it as
                // such): the three linked models already give crawlable hub
                // links; an unanchored count avoids implying a dead link.
                const more = remaining > 0
                    ? ` <span class="compat-group__more">+${remaining} more</span>`
                    : '';
                return `<li class="compat-group">
                    <span class="compat-group__brand">Fits ${Security.escapeHtml(group.brand)}</span>
                    <span class="compat-group__models">${linked || Security.escapeHtml(group.brand + ' printers')}</span>${more}
                </li>`;
            }).join('');

            return this._mountCompat(`
                <div class="product-printers-banner product-printers-banner--grouped" data-testid="compat-grouped">
                    <strong class="product-printers-banner__label">For use in your printer</strong>
                    <ul class="compat-groups">${rows}</ul>
                </div>`);
        },

        /**
         * PURE: "up to 3,000 pages" from a `page_yield` value ("3000", "3,000",
         * "up to 550", "250 ISO/IEC 24711", 1600); '' when it carries no
         * plausible leading count ("2 x 500 A4", "", null). Never invents one.
         */
        yieldPhrase(raw) {
            if (raw == null) return '';
            const m = String(raw).trim().replace(/^up\s+to\s+/i, '').match(/^\d[\d,]*/);
            const n = m ? this.plausibleYield(m[0]) : null;
            return n ? `up to ${n.toLocaleString('en-NZ')} pages` : '';
        },

        /** PURE: the printed code, without our genuine/compatible SKU marker (GLC432XLBK → LC432XLBK). */
        displaySku(sku, source) {
            const s = String(sku || '').toUpperCase();
            const marker = source === 'genuine' ? 'G' : source === 'compatible' ? 'C' : '';
            return marker && s.startsWith(marker) && s.length > 1 ? s.slice(1) : s;
        },

        /**
         * PURE: one line per cartridge in the box — `[{ qty, color, code, yieldText }]`.
         * A single is itself (yield = backend `page_yield_pages`, else the text
         * `page_yield`). A pack is the backend's box list (ERR-360): each row's
         * own `quantity` and integer `page_yield` (null = no published yield).
         * [] when the backend says the list is not the full contents
         * (`contents_known: false`) — never guessed from the colour code.
         */
        packContentsLines(info, contents) {
            if (!info) return [];
            if (!info.pack_type || info.pack_type === 'single') {
                if (!info.color) return [];
                const pages = Number.isInteger(info.page_yield_pages) ? info.page_yield_pages : info.pageYield;
                return [{ qty: 1, color: String(info.color), code: this.displaySku(info.sku, info.source), yieldText: this.yieldPhrase(pages) }];
            }
            if (!contents || contents.contents_known !== true) return [];
            const rows = Array.isArray(contents.constituents) ? contents.constituents.filter(c => c && c.sku) : [];
            return rows.map(c => ({
                qty: Number.isInteger(c.quantity) && c.quantity > 0 ? c.quantity : 1,
                color: String(c.color || ''),
                code: this.displaySku(c.sku, info.source),
                yieldText: this.yieldPhrase(c.page_yield),
            }));
        },

        /** PURE: the block's HTML; '' for no lines. */
        packContentsHtml(info, lines) {
            if (!lines.length) return '';
            const esc = s => Security.escapeHtml(String(s));
            const items = lines.map(l => {
                const label = `${l.qty} x ${l.color ? `${l.color} ` : ''}(${l.code})`;
                return l.yieldText
                    ? `<li><strong>${esc(label)}:</strong> ${esc(l.yieldText)}</li>`
                    : `<li><strong>${esc(label)}</strong></li>`;
            }).join('');
            const count = lines.reduce((sum, l) => sum + l.qty, 0);
            const noun = count > 1 ? 'cartridges' : 'cartridge';
            const brand = info.brandName && info.brandName !== 'Unknown' ? info.brandName : '';
            const code = Array.isArray(info.series_codes) && info.series_codes[0] ? info.series_codes[0] : '';
            let note = '';
            if (info.source === 'genuine') {
                note = `Genuine ${brand ? `${brand} ` : ''}${noun}.`;
            } else if (info.source === 'compatible') {
                note = `Compatible ${noun}, made to replace ${brand ? `genuine ${brand}${code ? ` ${code}` : ''}` : 'the genuine original'}.`;
            }
            return `<h2 class="pack-contents__title">Pack contents &amp; page yields</h2>`
                + `<ul class="pack-contents__list">${items}</ul>`
                + (note ? `<p class="pack-contents__note">${esc(note)}</p>` : '');
        },

        /**
         * "Pack contents & page yields" under the printer list. ONE writer of
         * #product-contents-slot. Fail-soft but LOUD: `data-pack-contents` is
         * ok | partial (a line has no published yield) | absent (backend
         * `contents_known: false`, e.g. GPG645VPVP) | error (fetch failed).
         */
        async renderPackContents(info) {
            const slot = document.getElementById('product-contents-slot');
            if (!slot) return;
            const token = this._packContentsToken = {};
            const paint = (state, html) => {
                if (token !== this._packContentsToken) return;
                slot.dataset.packContents = state;
                slot.innerHTML = html;
                slot.hidden = !html;
            };
            paint('absent', '');
            if (!info || info.category === 'ribbon') return;

            let contents = null;
            if (info.pack_type && info.pack_type !== 'single') {
                try {
                    const res = await API.getProductConstituents(info.sku);
                    contents = (res && res.ok && res.data && Array.isArray(res.data.constituents)) ? res.data : null;
                } catch (_) { /* contents stays null */ }
                if (!contents) return paint('error', '');
            }
            const lines = this.packContentsLines(info, contents);
            if (!lines.length) return paint('absent', '');
            paint(lines.every(l => l.yieldText) ? 'ok' : 'partial', this.packContentsHtml(info, lines));
        },

        /**
         * Put the "For use in" banner at the top of the gallery column, above
         * the image (#product-compat-slot; owner, 12 Oct 2026). Phones show it
         * below the buy box via CSS order (pages.css), so Add stays high there.
         * @returns {boolean} true when the slot exists and was filled.
         */
        _mountCompat(html) {
            const slot = document.getElementById('product-compat-slot');
            if (!slot) return false;
            slot.innerHTML = html;
            return true;
        },

        /**
         * Fast path — render the flat `compatible_printers[]` array now that
         * each entry carries `slug` + `brand_slug` (marketing-audit-may-2026.md
         * §2). Skips the Supabase round-trip and the name-derived slug guess.
         *
         * @returns {boolean} true when it rendered.
         */
        _renderFlatPrinterCompat(info) {
            if (info.category === 'ribbon') return false;
            const printers = Array.isArray(info.compatible_printers)
                ? info.compatible_printers.filter(p => p && (p.full_name || p.model_name || p.name))
                : [];
            // Only take this path when at least one entry carries the new
            // slug data — otherwise the Supabase fallback (which also fans
            // out to sibling SKUs) gives a better result.
            if (!printers.length || !printers.some(p => p.slug)) return false;

            const links = printers.map(p => {
                let label = p.display_name || p.full_name || p.name
                    || (p.brand && p.model_name ? `${p.brand} ${p.model_name}` : p.model_name) || '';
                if (typeof ProductName !== 'undefined' && ProductName.compatModel) {
                    label = ProductName.compatModel(label, p.brand) || label;
                }
                const href = this._printerHubHref(p);
                return `<a href="${Security.escapeAttr(href)}" class="printer-link">${Security.escapeHtml(label)}</a>`;
            }).join(', ');

            return this._mountCompat(`
                <div class="product-printers-banner" data-testid="compat-flat">
                    <strong>For Use In:</strong>
                    <span>${links}</span>
                </div>`);
        },

        /**
         * Fetch the "FOR USE IN" list, and record WHICH of three things happened.
         *
         * ERR-243. This replaced a direct PostgREST read of
         * `products.compatible_devices_html` with the page's anon key. That read
         * answered `null` for a product with no list and `null` for a read that
         * failed, and the renderer could not tell them apart — on a ribbon PDP,
         * which shows NOTHING without this copy (ERR-086), both painted an
         * identical blank page. That is ERR-193's shape exactly: a failed read
         * printing the empty-shelf copy, on 63 pages, for 44 hours, silently.
         *
         * So the three outcomes are kept distinct and the state is recorded:
         *
         *   'ok'          the endpoint returned a list        → render it
         *   'none'        the endpoint returned null          → there IS no list
         *   'unavailable' 429 / 5xx / network / bad envelope  → WE DO NOT KNOW
         *
         * 'unavailable' is not 'none'. Absence-as-zero is the family behind
         * ERR-063/068/073/075/076/149/150 and it is refused here.
         *
         * The state is mirrored onto <html data-for-use-in> because there is no
         * other alarm available: raw `console.*` is banned (ERR-214) and
         * `DebugLog` is a no-op off localhost (ERR-193), so in production the
         * attribute IS the signal, and `npm run probe:for-use-in` is what reads
         * it. One retry first — the 40/min limiter is the likeliest cause and it
         * clears in under a minute.
         */
        async _fetchForUseIn(sku) {
            const set = (state, html) => {
                this._forUseIn = { state, html: html || null };
                try { document.documentElement.setAttribute('data-for-use-in', state); } catch (_) { /* no DOM */ }
                return this._forUseIn;
            };

            const ask = async () => {
                // API.request() THROWS on network failure rather than answering a
                // falsy envelope (ERR-216: the same assumption made a fallback
                // dead code), so the try/catch is load-bearing, not decorative.
                try {
                    const resp = await API.getForUseIn(sku);
                    // A 404 is an ANSWER about this SKU, not a transient failure:
                    // asking again cannot change it (backend re-check 2026-09-28
                    // §5a-b saw every redirected PDP ask twice). API.request()
                    // resolves a 404 as { ok:false, code:'NOT_FOUND' }.
                    if (resp && resp.ok === false && resp.code === 'NOT_FOUND') return { failed: true, final: true };
                    if (!resp || resp.ok !== true || !resp.data) return { failed: true };
                    // hasOwnProperty, not `?? null`: ABSENT and null are different
                    // answers and only one of them means "no list" (ERR-199).
                    if (!Object.prototype.hasOwnProperty.call(resp.data, 'for_use_in_html')) return { failed: true };
                    return { failed: false, html: resp.data.for_use_in_html };
                } catch (_) {
                    return { failed: true };
                }
            };

            // One retry, for the transient failures only (the 40/min limiter, a
            // 5xx, the network) — never for a 404 (ERR-294).
            let out = await ask();
            if (out.failed && !out.final) out = await ask();

            if (out.failed) {
                if (typeof DebugLog !== 'undefined' && DebugLog.warn) {
                    DebugLog.warn('for-use-in unavailable after retry', { sku });
                }
                return set('unavailable', null);
            }
            const html = typeof out.html === 'string' && out.html.trim() ? out.html : null;
            return set(html ? 'ok' : 'none', html);
        },

        async renderCompatiblePrinters(info) {
            // ERR-368 — a receipt roll has no printer links
            // (`compatible_printers: []`); neither the "For use in" list nor the
            // Supabase fallback lookup applies, so the slot stays empty.
            if (info && info.isRoll) { this._mountCompat(''); return; }
            // The admin-authored machine list, from /api/products/:sku/for-use-in
            // (ERR-243). Since 2026-09-28 the gallery no longer waits for it, so
            // the first call here usually arrives BEFORE the answer: await the
            // load's promise, then read `_forUseIn` — which the retry button
            // below also refreshes, so the value, not the promise, is the truth.
            // The `|| {}` covers a renderer called on a path that did not load.
            if (this._forUseInPromise) await this._forUseInPromise;
            const forUseIn = this._forUseIn || {};

            if (forUseIn.state === 'ok' && forUseIn.html) {
                const html = `
                    <div class="product-compat-devices" data-for-use-in-state="ok">
                        <h2 class="product-compat-devices__title">FOR USE IN:</h2>
                        <div class="product-compat-devices__content">${forUseIn.html}</div>
                    </div>`;
                // Under the image, in the gallery column (owner, 22 Nov 2026):
                // it was a full-width section below the product block, which
                // left a tall blank under a ribbon's short photo.
                this._mountCompat(html);
                return;
            }

            // COULD NOT ASK — and for a ribbon this block is the page's substance,
            // so say so rather than painting a blank that reads as "fits nothing".
            // Non-ribbons fall through to the compatibility fallbacks below and
            // lose nothing, so they get no notice.
            if (forUseIn.state === 'unavailable' && info.category === 'ribbon') {
                const html = `
                    <div class="product-compat-devices" data-for-use-in-state="unavailable">
                        <h2 class="product-compat-devices__title">FOR USE IN:</h2>
                        <div class="product-compat-devices__content">
                            <p>We couldn't load the machine list for this ribbon just now.</p>
                            <button type="button" class="btn btn--secondary" id="for-use-in-retry">Try again</button>
                        </div>
                    </div>`;
                if (this._mountCompat(html)) {
                    const retry = document.getElementById('for-use-in-retry');
                    if (retry) {
                        retry.addEventListener('click', async () => {
                            retry.disabled = true;
                            retry.textContent = 'Loading…';
                            await this._fetchForUseIn(info.sku);
                            await this.renderCompatiblePrinters(info);
                        });
                    }
                }
                return;
            }

            // Ribbons are OWNER-MANUAL (ribbon-manual directive, ERR-086): the
            // "FOR USE IN" block is only ever the admin-written
            // list from /api/products/:sku/for-use-in (ERR-243), handled above.
            // With no such copy — state 'none', meaning the endpoint ANSWERED and
            // said there is no list — we show NOTHING;
            // never auto-derive a compatible-printer list from the backend
            // product_compatibility join (that fallback runs below for
            // non-ribbons only). Search still indexes ribbon compatibility
            // server-side; this only governs what the PAGE displays.
            // Never carry the previous product's list (ribbons included: their
            // list now lives in the same slot).
            this._mountCompat('');
            if (info.category === 'ribbon') return;

            // Fast path 1 — backend grouped compatibility (audit §1.4).
            if (this._renderGroupedPrinterCompat(info)) return;
            // Fast path 2 — flat compatible_printers[] with slug/brand_slug (§2).
            if (this._renderFlatPrinterCompat(info)) return;

            // Fallback — legacy responses carrying neither field: resolve THIS
            // product's own printer list from Supabase.
            //
            // NEVER A SIBLING'S LIST (ERR-135). Until Jul 2026, an empty result
            // here triggered a fan-out that picked a "sibling" with
            // `ilike('name', '%<code>%')` and printed THAT product's printers as
            // this one's "For Use In". The substring match crossed families —
            // `%LC37%` returns `CIB3757CMY` — so the banner could tell a
            // customer their cartridge fits a printer it has no compatibility
            // row for. That is the same defect that sold someone the wrong
            // cartridge, one surface over.
            //
            // Borrowed compatibility is never safe, and an absent list must not
            // be filled in with an inferred one: when this product has no
            // printers of its own, render NOTHING.
            try {
                const printers = await this._fetchPrinters(info.sku);

                if (printers.length === 0) return;

                const isRibbon = info.category === 'ribbon';
                const printerLinks = printers.map(p => {
                    const slug = (p.name || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
                    const href = isRibbon
                        ? `/ribbons?printer_model=${encodeURIComponent(p.name)}`
                        : `/shop?q=${encodeURIComponent(slug)}`;
                    return `<a href="${href}" class="printer-link">${Security.escapeHtml(p.name)}</a>`;
                }).join(', ');

                this._mountCompat(`
                    <div class="product-printers-banner">
                        <strong>For Use In:</strong>
                        <span>${printerLinks}</span>
                    </div>`);
            } catch (error) {
                // Silently fail — compatible printers are optional
            }
        },

        /**
         * Fetch compatible printer names for a given SKU via Supabase
         */
        async _fetchPrinters(sku) {
            try {
                // Legacy-response path only: the SDK is no longer on the PDP
                // by default (mobile-speed fix 4), so start it on demand.
                const sb = (typeof Auth !== 'undefined')
                    ? (Auth.supabase || (typeof Auth.ensureClient === 'function' ? await Auth.ensureClient() : null))
                    : null;
                if (!sb) return [];

                const { data: product } = await sb
                    .from('products')
                    .select('id')
                    .eq('sku', sku)
                    .single();
                if (!product) return [];

                const { data: compat } = await sb
                    .from('product_compatibility')
                    .select('printer_models(model_name, full_name, brands(name))')
                    .eq('product_id', product.id);
                if (!compat || compat.length === 0) return [];

                return compat.map(c => {
                    const pm = c.printer_models;
                    if (!pm) return null;
                    const brand = pm.brands?.name || '';
                    const name = pm.full_name || (brand && pm.model_name ? `${brand} ${pm.model_name}` : pm.model_name) || '';
                    return { name, brand };
                }).filter(p => p && p.name).sort((a, b) => a.name.localeCompare(b.name));
            } catch (e) {
                return [];
            }
        },

        async renderCompatibleDevices(info) {
            try {
                // Ribbon API returns compatible_printers: [{id, model_name, full_name, brand}]
                let devices = info.compatible_printers || info.compatible_devices;
                if (!devices || !devices.length) {
                    const res = await API.getRibbon(info.sku);
                    if (res.ok && res.data) {
                        devices = res.data.compatible_printers || res.data.compatible_devices;
                    }
                }
                if (!devices || !devices.length) return;

                const deviceLinks = devices.map(d => {
                    const modelKey = d.model_name || d.model || d.device_model || '';
                    const deviceBrand = d.brand || d.device_brand || '';
                    let raw = d.full_name || (deviceBrand && modelKey ? `${deviceBrand} ${modelKey}` : (deviceBrand || modelKey));
                    if (typeof ProductName !== 'undefined' && ProductName.compatModel) {
                        raw = ProductName.compatModel(raw, deviceBrand) || raw;
                    }
                    if (!raw || !modelKey) return null;
                    const label = Security.escapeHtml(raw);
                    return `<a href="/ribbons?printer_model=${encodeURIComponent(modelKey)}" class="printer-link">${label}</a>`;
                }).filter(Boolean);

                if (!deviceLinks.length) return;

                const html = `
                    <div class="product-printers-wrap">
                        <div class="container">
                            <div class="product-printers-banner">
                                <strong>For Use In:</strong>
                                <span>${deviceLinks.join(', ')}</span>
                            </div>
                        </div>
                    </div>
                `;

                // For ribbons: place before the closing main tag
                const mainEl = document.querySelector('main');
                if (mainEl) mainEl.insertAdjacentHTML('beforeend', html);
            } catch (e) {
                // Compatible devices are optional
            }
        },

        // _sortByColor was removed in the May 2026 catalog overhaul. Every
        // product-list endpoint now applies sortByCatalogOrder server-side
        // (see api-changes-may2026.md §1) — the client cannot replicate the
        // (accessoryTier, yieldTier, seriesBase, colorOrder, packRank, name)
        // hierarchy without shipping the same regex set as the backend, so
        // any client resort here is by definition wrong. Render in API order.

        /**
         * Item 32 fix 3 (backend reply 2026-10-25): the related-products block
         * (a /api/shop listing plus up to a dozen card images) shared a phone's
         * bandwidth with the hero image. It now starts when the block comes
         * within 600px of the viewport OR the hero image has loaded, whichever
         * is first — once. No IntersectionObserver (old Safari) ⇒ start now.
         * The section is `hidden` (no box) until it renders, so a zero-height
         * sentinel just before it is what gets observed.
         */
        _startRelatedWhenNeeded(info) {
            let started = false;
            let io = null;
            const start = () => {
                if (started) return;
                started = true;
                if (io) io.disconnect();
                this.renderRelatedProducts(info);
            };
            const section = document.getElementById('related-products');
            if (!section || typeof IntersectionObserver !== 'function') { start(); return; }
            let sentinel = document.getElementById('related-products-sentinel');
            if (!sentinel) {
                sentinel = document.createElement('div');
                sentinel.id = 'related-products-sentinel';
                sentinel.setAttribute('aria-hidden', 'true');
                section.parentNode.insertBefore(sentinel, section);
            }
            io = new IntersectionObserver((entries) => {
                if (entries.some((e) => e.isIntersecting)) start();
            }, { rootMargin: '600px 0px' });
            io.observe(sentinel);
            const hero = document.querySelector('#product-image img');
            if (!hero || (hero.complete && hero.naturalWidth > 0)) { start(); return; }
            hero.addEventListener('load', start, { once: true });
            hero.addEventListener('error', start, { once: true });
        },

        async renderRelatedProducts(info) {
            try {
                const section = document.getElementById('related-products');
                if (!section) return;

                let related = [];
                const seenSkus = new Set([info.sku]);
                // "The family fetch FAILED" and "this product genuinely has no
                // siblings" used to be the same thing on screen: both ended at
                // `related.length === 0` → return → section hidden. They are not
                // the same thing. 767 of 3,801 non-ribbon PDPs legitimately have
                // no sibling (mono toners, drums, label tapes) and SHOULD hide
                // silently; a 429/5xx/offline must say so and offer a retry.
                // Proven live: 16× HTTP 429 on the 786XL PDP deleted the whole
                // section with no trace. Fail-soft has to be loud. ERR-132.
                let fetchFailed = false;

                const addProducts = (products) => {
                    for (const p of products) {
                        if (seenSkus.has(p.sku)) {
                            // Merge image_url into existing entry if the new source has one
                            if (p.image_url) {
                                const existing = related.find(r => r.sku === p.sku);
                                if (existing && !existing.image_url) {
                                    existing.image_url = p.image_url;
                                }
                            }
                        } else {
                            seenSkus.add(p.sku);
                            related.push(p);
                        }
                    }
                };

                // For ribbons: related products are OWNER-CURATED ONLY — exactly the
                // `related_product_skus` hand-picked in the admin drawer's For Use In
                // tab, in the saved order. Ribbons are deliberately NOT auto-filled by
                // the backend (no shared-code family fetch): the ERR-082 code-family
                // union was retired 2026-07-16 per owner decision so a ribbon shows
                // only what the owner picked (ERR-085).
                //
                // GET /api/ribbons/:sku now resolves that list itself as
                // `related_products` (BF-092, ERR-299): saved order, active + public
                // rows only, a bare code tries its C-/G- forms after the exact SKU
                // (the ERR-084 rule, now server-side), duplicates and the ribbon
                // itself dropped. Measured 2026-09-29: 307.11 → C141LOT, C143LOT.
                // So the PDP makes NO Supabase read for it any more.
                //   null   → the server's lookup FAILED: say so (the error pane)
                //   []     → nothing curated / nothing resolvable: bare heading
                //   absent → an older backend, or the product-endpoint fallback
                //            path: unmeasured, so also the error pane, and LOUD
                if (info.category === 'ribbon') {
                    const curated = ribbonRelatedCards(info);
                    addProducts(curated.cards);
                    if (curated.failed) {
                        fetchFailed = true;
                        DebugLog.warn(`Curated related products for ${info.sku}: related_products is `
                            + `${info.related_products === null ? 'null (server lookup failed)' : 'absent'} — rail shows the error pane.`);
                    }
                } else if (info.isRoll) {
                    // ERR-368 — rolls have no series code to build a family from.
                    // The backend's product page lists "Related Okin Products":
                    // the six cheapest other rolls (measured on CTR80X80P5,
                    // 2026-10-24). Same rule here, from the same category read
                    // the /shop listing makes, so humans see what crawlers see.
                    const res = await API.getProducts({ category: 'receipt', limit: 100 });
                    const rows = res && res.ok
                        ? (Array.isArray(res.data) ? res.data : (Array.isArray(res.data?.products) ? res.data.products : null))
                        : null;
                    if (!rows) {
                        fetchFailed = true;
                    } else {
                        const price = (p) => (Number.isFinite(Number(p.retail_price)) ? Number(p.retail_price) : Infinity);
                        addProducts(rows.filter((p) => p.sku !== info.sku)
                            .sort((a, b) => price(a) - price(b)).slice(0, 6));
                    }
                } else {
                    // Non-ribbon: mirror the brand+code shop page exactly.
                    // Use backend's own series list as the source of truth for the code,
                    // matching by substring against the product's name/MPN/SKU.
                    const brandSlug = info.brand?.slug || (info.brandName || '').toLowerCase();
                    const apiCategoryMap = { ink: 'ink', toner: 'toner', drum: 'drums', label_tape: 'label', ribbon: 'ribbons' };
                    const apiCategory = apiCategoryMap[info.category] || null;
                    if (brandSlug && apiCategory) {
                        // Prefer the backend-authoritative code (trusts info.series_codes,
                        // otherwise brand-regex with word boundaries). Only fall back to
                        // matching the brand's series list when that returns nothing — and
                        // then use a WHOLE-TOKEN test, never a bare substring, so a short
                        // series code (e.g. "45") can't match inside a model number
                        // (e.g. "C9452A") and divert Related Products to the wrong family.
                        //
                        // The test itself is CompatSource.textHasCodeToken (utils.js) —
                        // one implementation, shared with shop-page (ERR-135). The
                        // local regex this replaced had the boundary rule but not the
                        // yield-prose rule, so a short numeric series code still
                        // matched its own page count: "(9,200 pages)" satisfies
                        // `[^A-Z0-9]200[^A-Z0-9]` and picked the wrong family.
                        let code = this.extractProductCode(info);
                        if (!code) {
                            const seriesRes = await API.getShopData({ brand: brandSlug, category: apiCategory });
                            const seriesList = seriesRes?.data?.series || [];
                            const haystack = [(info.name || ''), (info.manufacturer_part_number || ''), (info.sku || '')]
                                .join(' ');
                            const cs = (typeof window !== 'undefined' && window.CompatSource) || null;
                            code = seriesList
                                .map(s => s.code)
                                .filter(Boolean)
                                .filter(c => cs ? cs.textHasCodeToken(haystack, c) : false)
                                .sort((a, b) => b.length - a.length)[0];
                        }
                        // Try every code the product actually carries, in backend
                        // order, and stop at the first that yields a sibling.
                        // `series_codes[0]` is first, so the common case sends the
                        // identical URL it always did (edge-cache entry preserved)
                        // and makes exactly ONE request — 2,931 of 3,801 non-ribbon
                        // PDPs resolve on the first candidate. The extra requests
                        // only happen for the rare product whose first code is a
                        // dead end. ERR-134.
                        const codeCandidates = familyCodeCandidates(info.series_codes, code);
                        for (const candidate of codeCandidates) {
                            const res = await API.getShopData({ brand: brandSlug, category: apiCategory, code: candidate, limit: 200 });
                            if (!res.ok || !res.data?.products) {
                                // Unhealthy response — api.js already retried the
                                // retryable cases, so reaching here means the read
                                // genuinely failed. Record it and STOP: hammering
                                // the next candidate against a backend that is
                                // down just multiplies the failures, and rendering
                                // "no related products" here would be a lie.
                                fetchFailed = true;
                                break;
                            }
                            addProducts(res.data.products.filter(p => p.sku !== info.sku));
                            if (related.length) break;
                        }
                    }
                }

                // For non-ribbons with nothing to show, the two cases part ways:
                //   fetch succeeded, no siblings → hide silently. Correct, and
                //     the common case: 767 of 3,801 non-ribbon PDPs are genuine
                //     singletons (mono toners, drums, label tapes).
                //   fetch FAILED → say so and offer a retry. Hiding here would
                //     claim "this product has no relatives", which we don't know.
                // A FAILED lookup is not an empty result — and that is true for
                // ribbons too (ERR-170). Ribbons were excluded from this branch
                // entirely, so when the curated query errored the rail fell through
                // and rendered its empty state, which reads as "the owner curated
                // nothing" — a claim we have no basis for. Checked BEFORE the
                // category test so the error pane is reachable from both paths.
                if (related.length === 0 && fetchFailed) {
                    this._renderRelatedError(section, info);
                    return;
                }
                if (related.length === 0 && info.category !== 'ribbon') {
                    return;
                }

                // Fill in missing image_url by fetching individual products
                const missingImages = related.filter(p => !p.image_url);
                if (missingImages.length > 0) {
                    const lookups = missingImages.map(p =>
                        API.getProduct(p.sku).then(resp => {
                            if (resp.ok && resp.data?.image_url) {
                                p.image_url = resp.data.image_url;
                            }
                        }).catch(() => {})
                    );
                    await Promise.all(lookups);
                }

                // Trust `product.source` — the canonical backend field. The May
                // 2026 catalog overhaul changed the compatible-name format to
                // `Compatible <Type> Cartridge Replacement for <Brand> <Codes>
                // <Color>`, which means a name-based fallback (`startsWith
                // ('compatible')`) would still pass for compatibles but is
                // explicitly deprecated by the backend team — they want one
                // source of truth, the `source` field. If a row arrives without
                // it, fall through to the current product's source as a tie-
                // breaker rather than parsing the name.
                // Never invent a source. A related row with no `source` inherits
                // the CURRENT product's source as a documented same-context tie-
                // breaker, but we do NOT fall back to a hardcoded 'genuine' — that
                // would badge unknown items GENUINE (a false claim). MC audit.
                const inferSource = (p) => p.source || info.source;
                // When the current product's own source is unknown, the whole
                // genuine/compatible split is guesswork — suppress the source
                // badges on related products rather than assert one.
                const sourceKnown = info.source === 'genuine' || info.source === 'compatible';

                const isCompatible = info.source === 'compatible';
                // Apply the (familyKey → yieldTier → colorTier) override per
                // source group so PDP related products render in the same
                // K→C→M→Y per-code rows the shop grid uses.
                // Spec: readfirst/code-yield-grouping-may2026.md
                const sortByCodeThenColor = (arr) => {
                    // Rolls keep their price order (ERR-368): they have no code
                    // family for byCodeThenColor to group by.
                    const out = info.isRoll ? arr : (typeof ProductSort !== 'undefined' && ProductSort.byCodeThenColor)
                        ? ProductSort.byCodeThenColor(arr)
                        : arr;
                    // Two rows a shopper cannot tell apart get their SKU printed
                    // on the card (ERR-195). Marks only — never filters.
                    if (typeof ProductIdentity !== 'undefined') ProductIdentity.markLookalikes(out);
                    return out;
                };
                const compatibles = sortByCodeThenColor(related.filter(p => inferSource(p) === 'compatible'));
                const genuines    = sortByCodeThenColor(related.filter(p => inferSource(p) !== 'compatible'));

                const firstGroup  = isCompatible ? compatibles : genuines;
                const secondGroup = isCompatible ? genuines    : compatibles;
                const firstLabel  = isCompatible ? 'compatible' : 'genuine';
                const secondLabel = isCompatible ? 'genuine'    : 'compatible';

                // Which grid a related product belongs in. The `drum` bucket was
                // added Aug 2026 (ERR-165): before it, everything that was not a
                // ribbon or a toner fell through to 'ink', so a drum unit, a
                // fuser kit, a waste-toner bottle and a maintenance box were all
                // filed under a heading that read "<Brand> Ink Cartridges". That
                // is a false statement about the product, on the product's own
                // page, in a heading — and it applied to the entire ~280-product
                // drums family, not just the four new maintenance boxes.
                const DRUM_TYPES = ['drum_unit', 'waste_toner', 'maintenance_box', 'belt_unit', 'fuser_kit', 'fax_film', 'fax_film_refill'];
                const inferProductType = (p) => {
                    const pt = (p.product_type || '').toLowerCase();
                    if (pt.includes('ribbon') || pt === 'correction_tape') return 'ribbon';
                    if (pt === 'receipt_roll') return 'roll';
                    if (pt === 'toner_cartridge') return 'toner';
                    if (pt === 'ink_cartridge' || pt === 'ink_bottle') return 'ink';
                    if (DRUM_TYPES.includes(pt)) return 'drum';
                    const n = (p.name || '').toLowerCase();
                    if (n.includes('ribbon') || n.includes('correction tape')) return 'ribbon';
                    // Name-led fallback for rows with no product_type. "Drum",
                    // "maintenance box/tank/cart", "waste toner", "fuser" and
                    // "transfer belt" are all self-describing.
                    if (/\b(drum|maintenance\s+(?:box|tank|cart)|waste\s+toner|fuser|transfer\s+belt)\b/.test(n)) return 'drum';
                    return n.includes('toner') ? 'toner' : 'ink';
                };

                const buildSection = (products, type) => {
                    if (!products.length) return '';
                    const badge = !sourceKnown ? ''
                        : type === 'compatible'
                            ? '<span class="badge badge-compatible">COMPATIBLE</span>'
                            : '<span class="badge badge-genuine">GENUINE</span>';
                    const brandName = Security.escapeHtml((info.brandName || '').trim());

                    const ribbons = products.filter(p => inferProductType(p) === 'ribbon');
                    const inks    = products.filter(p => inferProductType(p) === 'ink');
                    const toners  = products.filter(p => inferProductType(p) === 'toner');
                    const drums   = products.filter(p => inferProductType(p) === 'drum');
                    const rolls   = products.filter(p => inferProductType(p) === 'roll');

                    const buildTypeGrid = (items, productType) => {
                        if (!items.length) return '';
                        // "Drums & Supplies" is the /shop category name for this
                        // family (shop-page.js categories[]) — the customer has
                        // already seen those exact words on the tile they
                        // browsed through.
                        const label = productType === 'ribbon' ? 'Ribbons' :
                                     productType === 'roll' ? 'Receipt Rolls' :
                                     productType === 'toner' ? 'Toner Cartridges' :
                                     productType === 'drum' ? 'Drums & Supplies' : 'Ink Cartridges';
                        const heading = `${brandName} ${label}`.trim();

                        // Splice row-breaks between (familyKey, yieldTier)
                        // groups so each yield-code starts on its own row.
                        // Spec: readfirst/code-yield-grouping-may2026.md
                        // Two rows a shopper cannot tell apart get their SKU printed on the
                        // card (ERR-195). Runs on the SORTED list so a group is always
                        // adjacent, and marks only — it never filters or reorders.
                        if (typeof ProductIdentity !== 'undefined') ProductIdentity.markLookalikes(items);
                        const breaks = (productType !== 'roll' && typeof ProductSort !== 'undefined' && ProductSort.rowBreakIndices)
                            ? new Set(ProductSort.rowBreakIndices(items))
                            : new Set();
                        const ROW_BREAK = '<div class="products-row__break" aria-hidden="true"></div>';
                        const cardsHtml = items.map((p, i) => {
                            const card = Products.renderCard(p);
                            return breaks.has(i) ? ROW_BREAK + card : card;
                        }).join('');
                        const grids = `<div class="related-products__grid product-grid">${cardsHtml}</div>`;

                        return `
                            <div class="related-products__type-group">
                                <h3 class="related-products__group-heading">${[badge, heading].filter(Boolean).join(' ')}</h3>
                                ${grids}
                            </div>
                        `;
                    };

                    return `
                        <div class="related-products__group">
                            ${buildTypeGrid(ribbons, 'ribbon')}
                            ${buildTypeGrid(inks, 'ink')}
                            ${buildTypeGrid(toners, 'toner')}
                            ${buildTypeGrid(drums, 'drum')}
                            ${buildTypeGrid(rolls, 'roll')}
                        </div>
                    `;
                };

                const productLabel = Security.escapeHtml(info.displayName || info.name || info.sku);
                const container = section.querySelector('.container');

                if (info.category === 'ribbon') {
                    // Ribbons: render into right column of two-column layout.
                    // `related` for ribbons is either the manually-curated
                    // related_product_skus (preserved in user-supplied order)
                    // or /api/shop output (server-sorted). Either way, render
                    // in source order — no client resort.
                    const brandName = Security.escapeHtml((info.brandName || '').trim());
                    const heading = `${brandName} Ribbons`.trim();
                    const sorted = related;
                    const rightCol = document.getElementById('ribbon-col-right');

                    let relatedHtml = '';
                    if (sorted.length === 0) {
                        relatedHtml = `<div class="related-products"><h2 class="ribbon-section__title">Products related to ${Security.escapeHtml(info.sku)}</h2></div>`;
                    } else {
                        // Two rows a shopper cannot tell apart get their SKU printed on the
                        // card (ERR-195). Runs on the SORTED list so a group is always
                        // adjacent, and marks only — it never filters or reorders.
                        if (typeof ProductIdentity !== 'undefined') ProductIdentity.markLookalikes(sorted);
                        const grids = `<div class="related-products__grid product-grid">${sorted.map(p => Products.renderCard(p)).join('')}</div>`;
                        relatedHtml = `
                            <div class="related-products">
                                <h2 class="ribbon-section__title">Products related to ${Security.escapeHtml(info.sku)}</h2>
                                <div class="related-products__group">
                                    <div class="related-products__type-group">
                                        <h3 class="related-products__group-heading">${heading}</h3>
                                        ${grids}
                                    </div>
                                </div>
                            </div>
                        `;
                    }

                    if (rightCol) {
                        rightCol.insertAdjacentHTML('beforeend', relatedHtml);
                        document.getElementById('ribbon-detail-columns').hidden = false;
                        // Bind events on the right column's grids
                        rightCol.querySelectorAll('.related-products__grid').forEach(grid => {
                            Products.bindImageFallbacks(grid);
                            Products.bindAddToCartEvents(grid);
                        });
                        return; // Skip the default section rendering
                    }
                } else {
                    container.innerHTML = `
                        <p class="related-products__title">Related Products</p>
                        ${buildSection(firstGroup, firstLabel)}
                        ${buildSection(secondGroup, secondLabel)}
                    `;
                }

                container.querySelectorAll('.related-products__grid').forEach(grid => {
                    Products.bindImageFallbacks(grid);
                    Products.bindAddToCartEvents(grid);
                });

                section.hidden = false;
            } catch (e) {
                // Related products are optional — but "optional" means the page
                // survives without them, NOT that a failure leaves no trace.
                // This catch used to be empty, so any throw in here produced a
                // silently missing section and nothing to debug from. ERR-134.
                DebugLog.warn('[ProductPage.renderRelatedProducts] failed:', e);
                try {
                    this._renderRelatedError(document.getElementById('related-products'), info);
                } catch (_) { /* the error state itself must never throw */ }
            }
        },

        /**
         * Recoverable error state for Related Products.
         *
         * Mirrors the shop page's transient-failure pane (shop-page.js
         * `showError`): api.js has already retried the retryable 5xx/network
         * cases on idempotent GETs, so reaching here means the read genuinely
         * failed — a rate limit, a cold Render dyno, or an offline tab. Show
         * that plainly with a Retry rather than rendering an absence that reads
         * as "this product has no related items". ERR-134.
         */
        _renderRelatedError(section, info) {
            if (!section) return;
            const container = section.querySelector('.container');
            if (!container) return;
            // Reuses the shop page's `.drilldown-error` component verbatim
            // (markup + classes) so the two transient-failure panes are the
            // same object to a shopper and no new CSS is introduced.
            container.innerHTML = `
                <p class="related-products__title">Related Products</p>
                <div class="drilldown-error" role="alert" aria-live="polite">
                    <svg width="64" height="64" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true">
                        <path d="M21 12a9 9 0 1 1-3.5-7.1"/><path d="M21 4v6h-6"/>
                    </svg>
                    <h3>We couldn't load related products</h3>
                    <p>The server may be warming up. Please try again.</p>
                    <button type="button" class="drilldown-error__btn" data-related-retry>
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
                            <polyline points="23 4 23 10 17 10"/><polyline points="1 20 1 14 7 14"/>
                            <path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10"/><path d="M20.49 15a9 9 0 0 1-14.85 3.36L1 14"/>
                        </svg>
                        Try again
                    </button>
                </div>
            `;
            const retry = container.querySelector('[data-related-retry]');
            if (retry) {
                retry.addEventListener('click', () => {
                    container.innerHTML = '';
                    section.hidden = true;
                    this.renderRelatedProducts(info);
                }, { once: true });
            }
            section.hidden = false;
        },

        _extractProductCode(modelNumber) {
            if (!modelNumber) return null;
            // Strip trailing color codes (BK, CL, BL, MG, YL, C, M, Y, B) then extract alphanumeric code
            const stripped = modelNumber.replace(/(BK|CL|BL|MG|YL|[CMYB])$/i, '');
            const match = /^([A-Z0-9]+-?[A-Z0-9]*?\d+)/i.exec(stripped);
            return match ? match[1] : null;
        },

        setupEventListeners(info) {
            // Quantity controls
            const qtyInput = document.getElementById('qty-input');
            // The product's stock, capped at the cart's own limit (FE master
            // checklist item 17): the box never offers a quantity the cart
            // would refuse. Unknown stock ⇒ the cart's cap. Same rule as the
            // cart line (Cart.maxQuantityFor).
            const maxQty = (typeof Cart !== 'undefined' && typeof Cart.maxQuantityFor === 'function')
                ? Cart.maxQuantityFor({ stock_quantity: SaleOffer.stockOf(this.product) })
                : 99;
            qtyInput.max = maxQty;
            const qtyIncreaseBtn = document.getElementById('qty-increase');
            qtyIncreaseBtn.disabled = (parseInt(qtyInput.value, 10) || 1) >= maxQty;
            // Business volume pricing is a function of THIS number, so every
            // path that moves it repaints the ladder. One call site each rather
            // than a single listener, because the decrease/increase buttons set
            // .value directly and never fire a `change` event.
            const onQtyChanged = () => { this.syncVolumePricing(); this.syncPointsLine(); this.syncFreeShip(); };
            document.getElementById('qty-decrease').addEventListener('click', () => {
                if (qtyInput.value > 1) qtyInput.value = parseInt(qtyInput.value) - 1;
                qtyIncreaseBtn.disabled = false;
                onQtyChanged();
            });
            qtyIncreaseBtn.addEventListener('click', () => {
                const next = parseInt(qtyInput.value) + 1;
                if (next <= maxQty) {
                    qtyInput.value = next;
                    if (next >= maxQty) qtyIncreaseBtn.disabled = true;
                }
                onQtyChanged();
            });
            qtyInput.addEventListener('change', () => {
                let val = parseInt(qtyInput.value);
                if (isNaN(val) || val < 1) val = 1;
                if (val > maxQty) val = maxQty;
                qtyInput.value = val;
                qtyIncreaseBtn.disabled = val >= maxQty;
                onQtyChanged();
            });

            // Add to cart using Cart.addItem (server-first for authenticated users).
            // The confirmation (View cart + Checkout) is the cart drawer, opened
            // by Cart.addItem's `cart:item-added` (js/cart-drawer.js, ERR-316).

            const addToCartBtn = document.getElementById('add-to-cart-btn');
            if (addToCartBtn) addToCartBtn.addEventListener('click', async () => {
                const btn = document.getElementById('add-to-cart-btn');
                const qty = parseInt(qtyInput.value) || 1;

                btn.disabled = true;
                btn.textContent = 'Adding...';

                try {
                    const result = await Cart.addItem({
                        id: info.id,
                        name: info.name,
                        price: info.retail_price || 0,
                        sku: info.sku || '',
                        image: info.image_url || '',
                        brand: info.brandName || '',
                        quantity: qty,
                        // The raw source: the view model nulls it on a receipt
                        // roll (ERR-368) but the cart line keeps its data shape.
                        product_source: this.product.source || info.source || null,
                        // Item 17: lets the cart cap this line before the
                        // server has described it.
                        stock_quantity: SaleOffer.stockOf(this.product),
                        // Read by the GA4 add_to_cart twin for `item_category`
                        // and by nothing else (ERR-256). The PDP is the only
                        // add-to-cart surface that knows the authoritative
                        // product_type, and Cart.addItem's line whitelist does
                        // not include it, so this is passed THROUGH and never
                        // persisted - no cart key, journal or storage shape
                        // changes. Absent on the other surfaces means the
                        // dimension is omitted there, never guessed.
                        product_type: info.product_type || null,
                        // The printer the shopper is actually shopping for
                        // (data-tracking-capture aug2026 §1.2). Already read from
                        // ?printer_slug= at :120 for the "bought for this printer"
                        // proof line — this carries the same known value into the
                        // cart and on to the order, instead of dropping it here.
                        printer_slug: this._printerSlug || null
                    });
                    // A server refusal (e.g. "Only 8 in stock, and 8 are
                    // already in your cart.") is rolled back and toasted by
                    // addItem; the button must not then claim "Added!".
                    if (result && result.ok === false) {
                        btn.textContent = 'Add to Cart';
                        btn.disabled = false;
                        return;
                    }
                    btn.textContent = 'Added!';
                    setTimeout(() => {
                        btn.textContent = 'Add to Cart';
                        btn.disabled = false;
                    }, 1500);
                } catch (error) {
                    btn.textContent = 'Error';
                    setTimeout(() => {
                        btn.textContent = 'Add to Cart';
                        btn.disabled = false;
                    }, 1500);
                }
            });

            // Favourite button setup
            const favBtn = document.getElementById('favourite-btn');
            if (favBtn && typeof Favourites !== 'undefined') {
                // Set data attributes
                favBtn.dataset.productId = info.id;
                favBtn.dataset.productSku = info.sku || '';
                favBtn.dataset.productName = info.displayName || info.name;
                favBtn.dataset.productPrice = info.retail_price || 0;
                favBtn.dataset.productImage = info.image_url || '';
                favBtn.dataset.productBrand = info.brandName || '';
                favBtn.dataset.productColor = info.color || '';

                // Set initial state
                const isFav = Favourites.isFavourite(info.id);
                Favourites.updateButtonState(favBtn, isFav);
            }

        },

        // Generate SEO-friendly meta description
        generateMetaDescription(info) {
            const parts = [];

            // Product type — key the genuine/compatible word off the trusted
            // `source` field, NOT `isCompatible` (which is force-false for
            // ribbons, so a compatible ribbon would otherwise be described as
            // "Genuine …" — a false claim in indexed metadata). Universal /
            // unknown-source items get no genuine/compatible qualifier at all.
            if (info.source === 'genuine') {
                parts.push(`Genuine ${info.brandName}`);
            } else if (info.source === 'compatible') {
                parts.push(`Compatible ${info.brandName}`);
            } else {
                parts.push(info.brandName);
            }

            // Category
            const categoryNames = {
                'toner': 'toner cartridge',
                'ink': 'ink cartridge',
                'drum': 'drum unit',
                'ribbon': 'printer ribbon'
            };
            parts.push(categoryNames[info.category] || 'printing supply');

            // Color if available
            if (info.color) {
                parts.push(`- ${info.color}`);
            }

            // Page yield — only when it passes the plausibility guard, so the
            // meta description can't advertise an implausible "3 page yield".
            const metaYield = this.plausibleYield(info.pageYield);
            if (metaYield) {
                parts.push(`- ${metaYield.toLocaleString()} page yield`);
            }

            // Price
            const price = parseFloat(info.retail_price || 0);
            parts.push(`- $${price.toFixed(2)} NZD`);

            // Call to action — factual benefits only (Google Ads compliance,
            // May 2026): no "guarantee"/"hurry"/"risk-free" superlatives.
            parts.push('- Free NZ shipping over $100. Tracked NZ-wide delivery. 30-day returns under the Consumer Guarantees Act 1993.');

            return parts.join(' ');
        },

        // NOTE: `_googleProductType` and `updateProductSchema` were removed in
        // the May 2026 marketing audit (marketing-audit-may-2026.md §4). They
        // built and injected a client-side Product JSON-LD blob; the backend
        // prerender layer is now the single source of product structured data,
        // so a client-side copy only risked duplicate Product nodes. Recover
        // from git history if ever needed — but do not re-introduce
        // client-side Product / BreadcrumbList / FAQPage JSON-LD emission.


        // ── Reviews ──────────────────────────────────────────

        _renderStars(rating, size = 16) {
            const full = Math.round(rating);
            return Array.from({ length: 5 }, (_, i) =>
                `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="${i < full ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>`
            ).join('');
        },

        // Aggregate rating badge in the buy-box header. Only shows once at least
        // one rating exists (avg && review_count > 0) — the same gate the
        // product cards use (products.js) so nothing renders a bare "0 reviews".
        // Clicking scrolls to the reviews section, which loadReviews() unhides.
        renderRatingBadge(info) {
            const el = document.getElementById('product-rating-badge');
            if (!el) return;
            const avg = parseFloat(info.average_rating);
            const count = parseInt(info.review_count, 10);
            if (!avg || !(count > 0)) {
                el.hidden = true;
                return;
            }
            el.innerHTML =
                `<span class="product-info__rating-stars" aria-hidden="true">${this._renderStars(avg, 16)}</span>` +
                `<span class="product-info__rating-value">${avg.toFixed(1)}</span>` +
                `<span class="product-info__rating-count">${count} review${count !== 1 ? 's' : ''}</span>`;
            el.setAttribute('aria-label', `Rated ${avg.toFixed(1)} out of 5 from ${count} review${count !== 1 ? 's' : ''} — read reviews`);
            el.hidden = false;
        },

        // Returns the signed-in user's own review for `productId`, or null if
        // they have none. Fail-soft: any read problem returns null so the caller
        // falls back to showing the form (the submit path still guards against a
        // 409 with a friendly message) — an error must never masquerade as a
        // confirmed rating, and a confirmed rating must never be missed.
        async _getUserReviewForProduct(productId) {
            if (!productId) return null;
            try {
                const resp = await API.getUserReviews();
                // Tolerate both the documented bare-array body and an
                // envelope-wrapped { data: [...] } / { data: { reviews: [...] } }.
                const list = Array.isArray(resp) ? resp
                    : (resp && Array.isArray(resp.data)) ? resp.data
                    : (resp && resp.data && Array.isArray(resp.data.reviews)) ? resp.data.reviews
                    : (resp && Array.isArray(resp.reviews)) ? resp.reviews
                    : null;
                if (!list) return null;
                return list.find(r => r && String(r.product_id) === String(productId)) || null;
            } catch (_) {
                return null;
            }
        },

        // Read-only "you already rated this" panel shown in place of the write-a-
        // review form (§1.3). Includes any written title/body, and flags a
        // not-yet-approved review as pending so the customer isn't confused when
        // it's absent from the public list.
        renderAlreadyRated(formWrap, review) {
            const rating = parseInt(review.rating, 10) || 0;
            const isApproved = (review.status || 'approved') === 'approved';
            const title = review.title ? `<h4 class="review-already__review-title">${Security.escapeHtml(review.title)}</h4>` : '';
            const body = review.body ? `<p class="review-already__review-body">${Security.escapeHtml(review.body)}</p>` : '';
            const pending = isApproved ? '' : '<p class="review-already__pending">Your review is awaiting approval and will appear here once published.</p>';
            formWrap.innerHTML = `
                <div class="review-already">
                    <h3 class="product-reviews__form-title">Your rating</h3>
                    <div class="review-already__stars" aria-label="You rated this ${rating} out of 5">${this._renderStars(rating, 22)}</div>
                    <p class="review-already__thanks">You rated this ${rating}★ — thanks for your feedback!</p>
                    ${title}
                    ${body}
                    ${pending}
                </div>
            `;
            formWrap.hidden = false;
        },

        /**
         * { avg, count } from GET /api/products/:id/reviews/summary, or null when
         * there is nothing to show (handoff 2 Nov, item 63, ERR-377). The endpoint
         * sends `average_rating` / `review_count` (aliases `avg_rating` / `count`),
         * the same average the rating link at the top reads. It never sent
         * `average`, so the old read printed "NaN based on 1 review".
         */
        _reviewSummaryStats(summary) {
            if (!summary) return null;
            const avg = parseFloat(summary.average_rating ?? summary.avg_rating);
            const count = parseInt(summary.review_count ?? summary.count, 10);
            if (!(avg > 0) || !(count > 0)) return null;
            return { avg, count };
        },

        async loadReviews() {
            const info = this.product;
            if (!info || !info.id) return;

            const section = document.getElementById('product-reviews');
            if (!section) return;

            try {
                // Fetch reviews and summary in parallel
                const [reviewsResp, summaryResp] = await Promise.all([
                    API.getProductReviews(info.id),
                    API.getProductReviewSummary(info.id)
                ]);

                const reviews = (reviewsResp.ok && reviewsResp.data?.reviews) ? reviewsResp.data.reviews : [];
                const summary = (summaryResp.ok && summaryResp.data) ? summaryResp.data : null;
                const stats = this._reviewSummaryStats(summary);

                // Render summary with distribution bars
                const summaryEl = document.getElementById('reviews-summary');
                if (stats) {
                    const dist = summary.distribution || {};
                    const maxCount = Math.max(dist['5'] || 0, dist['4'] || 0, dist['3'] || 0, dist['2'] || 0, dist['1'] || 0, 1);
                    const distBars = [5, 4, 3, 2, 1].map(star => {
                        const count = dist[String(star)] || 0;
                        const pct = Math.round((count / maxCount) * 100);
                        return `<div class="reviews-dist__row">
                            <span class="reviews-dist__label">${star}★</span>
                            <div class="reviews-dist__bar"><div class="reviews-dist__fill" style="width:${pct}%"></div></div>
                            <span class="reviews-dist__count">${count}</span>
                        </div>`;
                    }).join('');

                    summaryEl.innerHTML = `
                        <div class="reviews-summary__overview">
                            <div class="reviews-summary__stars">${this._renderStars(stats.avg, 20)}</div>
                            <span class="reviews-summary__avg">${stats.avg.toFixed(1)}</span>
                            <span class="reviews-summary__count">based on ${stats.count} review${stats.count !== 1 ? 's' : ''}</span>
                        </div>
                        <div class="reviews-dist">${distBars}</div>
                    `;
                } else if (summaryEl) {
                    summaryEl.innerHTML = '';
                }

                // Render review list
                const listEl = document.getElementById('reviews-list');
                if (reviews.length > 0) {
                    listEl.innerHTML = reviews.map(r => {
                        const date = r.created_at ? new Date(r.created_at).toLocaleDateString('en-NZ', { year: 'numeric', month: 'short', day: 'numeric' }) : '';
                        const author = r.user_name || r.author_name || 'Customer';
                        return `
                            <div class="product-review-card">
                                <div class="product-review-card__stars">${this._renderStars(r.rating)}</div>
                                <h4 class="product-review-card__title">${Security.escapeHtml(r.title || '')}</h4>
                                <p class="product-review-card__body">${Security.escapeHtml(r.body || '')}</p>
                                <div class="product-review-card__meta">
                                    <span class="product-review-card__author">${Security.escapeHtml(author)}</span>
                                    ${date ? `<span class="product-review-card__date">${Security.escapeHtml(date)}</span>` : ''}
                                </div>
                            </div>
                        `;
                    }).join('');
                } else {
                    listEl.innerHTML = '<p class="product-reviews__empty">No reviews yet. Be the first to share your experience!</p>';
                }

                // Show section if there are reviews OR user is logged in (can write one)
                const isLoggedIn = typeof Auth !== 'undefined' && Auth.user;
                if (reviews.length > 0 || isLoggedIn) {
                    section.hidden = false;
                }

                // Show review form for logged-in users
                this.setupReviewForm(info);

                // Handle ?review=true query param
                const params = new URLSearchParams(window.location.search);
                if (params.get('review') === 'true') {
                    section.hidden = false;
                    // Small delay to ensure DOM is settled after render
                    requestAnimationFrame(() => {
                        const formWrap = document.getElementById('review-form-wrap');
                        if (formWrap && !formWrap.hidden) {
                            formWrap.scrollIntoView({ behavior: 'smooth', block: 'center' });
                        } else {
                            section.scrollIntoView({ behavior: 'smooth', block: 'start' });
                        }
                    });
                }

            } catch (e) {
                // Reviews are non-critical
            }

            // §1.1 — welcome a customer back from a one-click email rating.
            // The backend records the rating then 302-redirects here with
            // ?rated=N (N = 1–5). Thank them, reveal the reviews, and scroll
            // to them. setupReviewForm() has already swapped the write-a-review
            // form for the "You rated this N★" acknowledgement (§1.3), so we
            // don't dangle a comment prompt the backend can't accept.
            // OUTSIDE the try above: the rating is already saved by the time the
            // shopper lands here, so a failed reviews fetch must not swallow the
            // thank-you (ERR-300; Chrome now completes this redirect, handoff §2.3).
            this.handleRatedParam(new URLSearchParams(window.location.search), section);
        },

        // Reads ?rated=N (1–5) and welcomes the customer back after a one-click
        // rating. Idempotent: the param is stripped from the address bar so a
        // refresh or a Back navigation doesn't re-toast, and so the canonical-URL
        // rewrite (which preserves the query string) doesn't carry it forward.
        handleRatedParam(params, section) {
            const rated = parseInt(params.get('rated'), 10);
            if (!(rated >= 1 && rated <= 5)) return;

            if (typeof showToast === 'function') {
                showToast(`Thanks for your ${rated}-star rating!`, 'success', 6000);
            }
            if (section) {
                section.hidden = false;
                requestAnimationFrame(() => {
                    section.scrollIntoView({ behavior: 'smooth', block: 'start' });
                });
            }

            // Drop only the `rated` param; keep everything else intact.
            try {
                const url = new URL(window.location.href);
                url.searchParams.delete('rated');
                window.history.replaceState({}, '', url.pathname + url.search + url.hash);
            } catch (_) { /* replaceState is best-effort */ }
        },

        async setupReviewForm(info) {
            const formWrap = document.getElementById('review-form-wrap');
            const form = document.getElementById('review-form');
            if (!formWrap || !form) return;

            const isLoggedIn = typeof Auth !== 'undefined' && Auth.user;
            if (!isLoggedIn) return;

            // §1.3 — never surface a 409. A one-click star rating from the email
            // creates a reviews row, so a subsequent POST /api/reviews for the
            // same product returns 409 "already reviewed". Before offering the
            // write-a-review form, check the signed-in user's own reviews; if one
            // exists (one-click OR written), show a read-only acknowledgement
            // instead of the form. One-click ratings are APPROVED with no text and
            // PUT /api/reviews/:id edits only PENDING rows, so there is nothing to
            // "add a comment" to — treating the product as already rated is the
            // honest behaviour, not a limitation we paper over with a doomed form.
            const existing = await this._getUserReviewForProduct(info.id);
            if (existing) {
                this.renderAlreadyRated(formWrap, existing);
                return;
            }

            formWrap.hidden = false;
            let selectedRating = 0;

            // Star selection
            const starBtns = form.querySelectorAll('#review-stars button[data-rating]');
            const updateStarDisplay = (rating) => {
                starBtns.forEach(btn => {
                    const val = parseInt(btn.dataset.rating);
                    const svg = btn.querySelector('svg');
                    svg.setAttribute('fill', val <= rating ? 'currentColor' : 'none');
                });
            };

            starBtns.forEach(btn => {
                btn.addEventListener('click', () => {
                    selectedRating = parseInt(btn.dataset.rating);
                    updateStarDisplay(selectedRating);
                });
                btn.addEventListener('mouseenter', () => {
                    updateStarDisplay(parseInt(btn.dataset.rating));
                });
            });

            const starsWrap = document.getElementById('review-stars');
            starsWrap.addEventListener('mouseleave', () => {
                updateStarDisplay(selectedRating);
            });

            // Form submission
            form.addEventListener('submit', async (e) => {
                e.preventDefault();
                const statusEl = document.getElementById('review-form-status');
                const submitBtn = document.getElementById('review-submit-btn');

                if (selectedRating === 0) {
                    statusEl.textContent = 'Please select a rating.';
                    statusEl.className = 'review-form__status review-form__status--error';
                    return;
                }

                const title = form.querySelector('#review-title').value.trim();
                const body = form.querySelector('#review-body').value.trim();

                submitBtn.disabled = true;
                submitBtn.textContent = 'Submitting...';
                statusEl.textContent = '';

                try {
                    const resp = await API.createReview({
                        product_id: info.id,
                        rating: selectedRating,
                        title,
                        body
                    });

                    if (resp.ok) {
                        statusEl.textContent = 'Thank you! Your review has been submitted and will appear after approval.';
                        statusEl.className = 'review-form__status review-form__status--success';
                        form.reset();
                        selectedRating = 0;
                        updateStarDisplay(0);
                        submitBtn.textContent = 'Submitted';
                    } else {
                        const msg = resp.error?.message || resp.data?.message || 'Could not submit review. You may need to have purchased this product.';
                        statusEl.textContent = msg;
                        statusEl.className = 'review-form__status review-form__status--error';
                        submitBtn.disabled = false;
                        submitBtn.textContent = 'Submit Review';
                    }
                } catch (err) {
                    statusEl.textContent = 'Something went wrong. Please try again.';
                    statusEl.className = 'review-form__status review-form__status--error';
                    submitBtn.disabled = false;
                    submitBtn.textContent = 'Submit Review';
                }
            });
        },

        // ── FAQ Accordion ─────────────────────────────────────
        renderFaqAccordion() {
            const faqSection = document.getElementById('product-faq');
            if (!faqSection) return;
            const schema = this._faqSchema;
            if (!schema || !schema.mainEntity || !schema.mainEntity.length) return;

            const items = schema.mainEntity.map(q => `
                <details class="faq-accordion__item">
                    <summary class="faq-accordion__question">${Security.escapeHtml(q.name)}</summary>
                    <div class="faq-accordion__answer">${Security.escapeHtml(q.acceptedAnswer?.text || '')}</div>
                </details>
            `).join('');

            faqSection.innerHTML = `
                <div class="container">
                    <h2 class="faq-accordion__title">Frequently Asked Questions</h2>
                    <div class="faq-accordion">${items}</div>
                </div>
            `;
            faqSection.hidden = false;
        },

        // ── Bought Together ──────────────────────────────────
        async renderBoughtTogether(info) {
            if (!info || !info.sku) return;
            try {
                const resp = await API.getBoughtTogether(info.sku);
                if (!resp.ok || !resp.data || !resp.data.length) return;

                const section = document.getElementById('bought-together');
                if (!section) return;

                const grid = section.querySelector('.bought-together__grid');
                if (grid) {
                    grid.innerHTML = Products.renderCards(resp.data.slice(0, 4));
                    Products.attachCardListeners(grid);
                }
                section.hidden = false;
            } catch {
                // Non-critical
            }
        },

        async resolveSkuFromSlug(slug) {
            if (!slug) return null;
            const base = (typeof Config !== 'undefined' && Config.API_URL) ? Config.API_URL : '';

            // Primary: /api/products/by-slug/<slug>. Returns 302 → /api/products/<sku>,
            // which fetch follows by default. For healthy SKUs that's a single
            // round-trip. For the Epson Genuine 200 family the chained
            // /api/products/<sku> 500s, breaking the read of res.ok — that's
            // what the search-smart fallback below catches.
            // FAIL-SOFT, BUT NOT SILENT (ERR-277). Both the non-ok status and
            // the throw used to fall through to search-smart with no signal at
            // all, so a resolver that is down for EVERY slug looks exactly like
            // a resolver that is healthy: the page still renders, one round-trip
            // slower, off the fallback. Measured 2026-09-20,
            // /api/products/by-slug/ was 500ing for every slug including
            // known-good live ones — with a nonexistent slug ALSO 500ing rather
            // than 404ing, so there was no shape to distinguish outage from
            // miss. Nobody noticed, because nothing said anything.
            // Partial-ness belongs in the log, not just in the return value.
            try {
                // Public catalog read, and genuinely edge-cached (verified MISS->HIT).
                // credentials stated explicitly rather than left to the default (ERR-124).
                const res = await fetch(`${base}/api/products/by-slug/${encodeURIComponent(slug)}`, { credentials: 'omit' });
                if (res.ok) {
                    const json = await res.json();
                    if (json && json.ok && json.data && json.data.sku) return json.data.sku;
                    DebugLog.error(`[resolveSkuFromSlug] /api/products/by-slug/${slug} returned 200 with no sku — falling back to search-smart`);
                } else {
                    // A 5xx here is an outage, not a missing product: a slug the
                    // catalogue does not have should 404. Say which it was.
                    DebugLog.error(`[resolveSkuFromSlug] /api/products/by-slug/${slug} -> HTTP ${res.status}`
                        + `${res.status >= 500 ? ' (resolver OUTAGE — the search-smart fallback is carrying this page)' : ''}`);
                }
            } catch (err) {
                DebugLog.error(`[resolveSkuFromSlug] /api/products/by-slug/${slug} threw (${(err && err.message) || err}) — falling back to search-smart`);
            }

            // Fallback: search-smart with the slug-as-query, then exact-match
            // on `slug` to avoid surfacing a near-neighbor. Same fallback shape
            // as API.getProduct uses when the singular endpoint 500s — keeps
            // the slug-only URL path working when /api/products/<sku> is broken.
            try {
                const q = String(slug).replace(/-/g, ' ').trim();
                // Public search read — cookies explicitly omitted (ERR-124).
                // No ?sid=/?vid= here on purpose: the query is a de-slugged URL
                // segment, not something a customer typed. See the matching
                // comment in API.getProduct's fallback (js/api.js).
                const res2 = await fetch(`${base}/api/search/smart?q=${encodeURIComponent(q)}&limit=20`, { credentials: 'omit' });
                if (res2.ok) {
                    const json = await res2.json();
                    const products = (json && json.ok && json.data && Array.isArray(json.data.products))
                        ? json.data.products : [];
                    const match = products.find(p => p && p.slug === slug);
                    if (match && match.sku) return match.sku;
                }
            } catch (err) {
                DebugLog.error(`[resolveSkuFromSlug] search-smart fallback threw for slug ${slug} (${(err && err.message) || err})`);
            }
            // BOTH paths are now exhausted. The caller redirects to /shop?q=…,
            // which looks to the customer like a search they never ran — so this
            // is the loudest line in the function, not a quiet `return null`.
            DebugLog.error(`[resolveSkuFromSlug] could not resolve slug ${slug} by EITHER path — the PDP will bounce to /shop`);
            return null;
        },

        _isTestProduct(product) {
            const sku = (product.sku || '').toUpperCase();
            return sku.startsWith('TEST-') || product.admin_only === true;
        },


        /**
         * Patch 0019 (ERR-408): a product the API answers 404 for must not keep
         * the shell's "Product" title, `index, follow` and an empty canonical
         * (`/products/x/NOPE` did). Bots get a real 404 + noindex from
         * middleware; this is the same answer for a crawler that runs JS.
         * NOT called for a 5xx/network failure — a hiccup is not a removal.
         */
        markNotFound() {
            try {
                document.title = 'Product not found | InkCartridges.co.nz';
                let robots = document.querySelector('meta[name="robots"]');
                if (!robots) {
                    robots = document.createElement('meta');
                    robots.setAttribute('name', 'robots');
                    document.head.appendChild(robots);
                }
                robots.setAttribute('content', 'noindex, follow');
                document.querySelectorAll('link[rel="canonical"], link[rel="alternate"][hreflang]').forEach((el) => el.remove());
            } catch (_) { /* head tags never block the error state */ }
        },

        showError(message) {
            // bfcache-restore-may2026.md: skip DOM mutation while the
            // page is unloading. Otherwise an in-flight /api/products
            // fetch that rejects mid-navigation would paint a sticky
            // "Product not found" state that bfcache then snapshots,
            // showing a phantom-broken product page when the user
            // presses Back. The pageshow/persisted handler refetches.
            if (this._unloading) return;
            // Defense-in-depth: even if a caller forgets to unwrap the
            // backend's `{ code, message }` error envelope, never paint
            // "[object Object]" — coerce via API.extractErrorMessage.
            const safeMessage = (typeof API !== 'undefined' && API.extractErrorMessage)
                ? API.extractErrorMessage(message, 'Product not found')
                : (typeof message === 'string' ? message : 'Product not found');
            // Item 33 (ERR-369): the "Try Again" state is reported like the shop's.
            if (typeof ClientBeacon !== 'undefined') ClientBeacon.error('pdp');
            // An error state has no rows to wait for: never leave the buy box hidden.
            const box = document.querySelector('.product-info');
            if (box) box.setAttribute('data-ready', '');
            // Update title
            document.getElementById('product-title').textContent = safeMessage;
            document.getElementById('product-sku').textContent = '';
            document.getElementById('product-price').textContent = '';

            // Hide unnecessary sections
            document.querySelector('.product-info__gst').hidden = true;
            document.getElementById('product-stock').hidden = true;
            document.querySelector('.product-info__actions').hidden = true;
            // Hide the Delivery + Returns half of the buy-box on error — its
            // labels would otherwise float under an empty price. ERR-301 moved
            // those rows into #product-terms; hide it (and the fit promise) whole.
            const termsBlock = document.getElementById('product-terms');
            if (termsBlock) termsBlock.hidden = true;
            const promiseBlock = document.getElementById('product-promise');
            if (promiseBlock) promiseBlock.hidden = true;
            // Show error state in image area with retry button
            const imageEl = document.getElementById('product-image');
            imageEl.innerHTML = `
                <div class="product-error">
                    <svg width="64" height="64" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">
                        <circle cx="12" cy="12" r="10"/>
                        <line x1="12" y1="8" x2="12" y2="12"/>
                        <line x1="12" y1="16" x2="12.01" y2="16"/>
                    </svg>
                    <p>${Security.escapeHtml(safeMessage)}</p>
                    <button class="btn btn--secondary" data-action="reload">Try Again</button>
                    <a href="/shop" class="btn btn--outline">Browse All Products</a>
                </div>
            `;

            // Bind retry button handler
            imageEl.querySelector('[data-action="reload"]')?.addEventListener('click', () => {
                location.reload();
            });

            // Update breadcrumb
            document.getElementById('breadcrumb-product').textContent = 'Error';
        }
    };

    // ============================================
    // HOVER-TO-MAGNIFY (cursor-follow inner zoom)
    // ============================================
    // Scales the main product photo inside its existing box and pans the
    // enlarged image toward the cursor. The gallery box already sets
    // `overflow: hidden` (css/pages.css), so the zoomed image is clipped to
    // the frame — no layout change needed. Desktop hover only.
    const ZOOM_SCALE = 2.2;
    function initProductImageZoom(container) {
        if (!container) return;
        // No true hover on touch/coarse pointers — skip entirely.
        if (typeof window.matchMedia === 'function' &&
            !window.matchMedia('(hover: hover) and (pointer: fine)').matches) return;

        const img = container.querySelector('img[data-fallback]');
        if (!img) return; // only real photos are zoomable, never fallbacks

        container.classList.add('product-gallery__main--zoomable');

        const swapToHighRes = () => {
            if (img.dataset.zoomed || !img.dataset.zoomSrc) return;
            img.dataset.zoomed = '1';
            const hi = new Image();
            hi.onload = () => {
                // Only swap once the crisp source is decoded, so there is no
                // flash of a broken/blank image mid-hover.
                img.removeAttribute('srcset');
                img.src = img.dataset.zoomSrc;
            };
            hi.src = img.dataset.zoomSrc;
        };

        container.addEventListener('mouseenter', swapToHighRes);
        container.addEventListener('mousemove', (e) => {
            // Bail if the image errored out to a fallback after init.
            if (!container.classList.contains('product-gallery__main--zoomable')) return;
            const rect = container.getBoundingClientRect();
            if (!rect.width || !rect.height) return;
            const x = ((e.clientX - rect.left) / rect.width) * 100;
            const y = ((e.clientY - rect.top) / rect.height) * 100;
            img.style.transformOrigin = `${x}% ${y}%`;
            img.style.transform = `scale(${ZOOM_SCALE})`;
        });
        container.addEventListener('mouseleave', () => {
            img.style.transform = '';
            img.style.transformOrigin = '';
        });
    }

    // ============================================
    // CLICK-TO-ENLARGE (native <dialog> lightbox)
    // ============================================
    // Owner, 15 Oct 2026: the photo is smaller now, so clicking (or tapping)
    // it opens it large. Unlike the hover zoom this runs on touch too. The
    // image error handler removes `data-enlarge`, so a fallback tile is never
    // enlarged. Esc closes natively; so do a backdrop click and the × button.
    function initProductImageLightbox(container) {
        if (!container || typeof HTMLDialogElement === 'undefined') return;
        if (!container.querySelector('img[data-fallback]')) return; // only real photos, never fallbacks

        container.setAttribute('data-enlarge', '');
        container.setAttribute('role', 'button');
        container.setAttribute('tabindex', '0');
        container.setAttribute('aria-label', 'Enlarge image');

        const open = () => {
            // Read the image at click time: a re-render (bfcache restore)
            // replaces it, while the listeners below are bound only once.
            const img = container.querySelector('img');
            if (!img || !container.hasAttribute('data-enlarge')) return;
            let dlg = document.getElementById('pdp-lightbox');
            if (!dlg) {
                dlg = document.createElement('dialog');
                dlg.id = 'pdp-lightbox';
                dlg.className = 'pdp-lightbox';
                dlg.innerHTML = '<button type="button" class="pdp-lightbox__close" aria-label="Close">&times;</button><img alt="">';
                // Any click closes: the ×, the image, or the backdrop (a
                // backdrop click targets the <dialog> itself).
                dlg.addEventListener('click', () => dlg.close());
                document.body.appendChild(dlg);
            }
            const big = dlg.querySelector('img');
            big.src = img.dataset.zoomSrc || img.currentSrc || img.src;
            big.alt = img.alt;
            if (!dlg.open) dlg.showModal();
        };
        if (container.dataset.enlargeBound) return;
        container.dataset.enlargeBound = '1';
        container.addEventListener('click', open);
        container.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); }
        });
    }

    // Initialize when DOM is ready
    document.addEventListener('DOMContentLoaded', () => ProductPage.init());

    // BFCACHE / NAVIGATION-AWAY GUARDS (bfcache-restore-may2026.md)
    // Suppress error painting while unloading and re-init when the
    // browser restores us from the back/forward cache (DOMContentLoaded
    // does NOT fire on bfcache restore, so a half-loaded or errored
    // snapshot would otherwise stick on the next Back press).
    window.addEventListener('pagehide', () => { ProductPage._unloading = true; });
    window.addEventListener('pageshow', (e) => {
        ProductPage._unloading = false;
        if (!e.persisted) return;
        ProductPage.init();
    });

    // Sticky mobile Add-to-Cart bar
    document.addEventListener('DOMContentLoaded', () => {
        const actionsContainer = document.querySelector('.product-info__actions');
        const stickyBar = document.getElementById('sticky-atc');
        const stickyBtn = document.getElementById('sticky-atc-btn');
        const stickyPrice = document.getElementById('sticky-atc-price');
        if (!actionsContainer || !stickyBar) return;

        /* THE HANDOVER, AND WHY IT IS NOT `isIntersecting` (ERR-280)
           ----------------------------------------------------------------
           This bar exists for one reason: to guarantee a tappable Add to Cart
           whenever the real one is not reachable. So the question it must
           answer is "is the real CTA reachable", and until 2026-09-22 it
           answered a different one — `isIntersecting` of `.product-info__actions`
           at `threshold: 0`, with no rootMargin. That was wrong twice over, and
           a first-time guest on a phone had scroll positions with NOTHING
           TAPPABLE AT ALL:

           1. NO OCCLUSION TERM. `.consent-banner` is `position: fixed;
              bottom: 0` at --z-popover (600) over this bar's --z-sticky (200),
              and on a phone it is ~148px tall. The viewport's bottom 148px is
              therefore not visible in any sense a thumb cares about — but an
              IntersectionObserver with the default root counts it. So the bar
              stood down and handed over to a button underneath the banner.
              ERR-238 lifts the BAR clear of the banner (components.css); this
              is the other half — keeping the bar from RETIRING into it.

           2. THE WRONG ELEMENT. It watched the CONTAINER, not the button,
              because `#add-to-cart-btn` is replaced via outerHTML for
              out-of-stock and contact-us products (see the stock-status block
              above) and a stale reference would observe a detached node. But on
              mobile `.product-info__actions` is a two-row grid — quantity
              stepper, then Add to Cart (pages.css, mobile-parity-may2026 S2.1)
              — so the container's top edge enters the viewport ~56px before the
              button does. At `threshold: 0` a single pixel of the stepper was
              enough to retire the bar while the button was still under the
              banner, or still below the fold entirely.

           Both are fixed by asking the right question of the right element:
           the CTA is handed back to only when it is FULLY inside the part of
           the viewport nothing is covering. `.product-info__add-to-cart` is the
           one class carried by both spellings of the control — the button in
           html/product/index.html and the contact-us anchor that replaces it —
           so re-resolving it each time removes the reason to watch the parent.

           Measured before and after with `npm run probe:mobile-cta` §6, which
           sweeps every 40px of scroll and asks whether ANY control is tappable.
           A per-control check cannot see this: in the dead zone the sticky bar
           is correctly hidden and the main button is correctly rendered, and
           both of those defensible states are true at the same moment. */

        const setVisible = (visible) => {
            stickyBar.classList.toggle('is-visible', visible);
            stickyBar.setAttribute('aria-hidden', visible ? 'false' : 'true');
            // `inert` with it: aria-hidden alone left the bar's button in the
            // tab order while the bar was off screen (Lighthouse a11y, spec fix 6).
            stickyBar.inert = !visible;
        };

        /* THE UNOCCLUDED REGION HAS TWO EDGES, NOT ONE.
           The consent banner owns a band at the BOTTOM; `.site-header` is
           `position: sticky; top: 0` below 1100px (layout.css) at the same
           --z-sticky (200) this bar uses, and owns a band at the TOP. Both were
           found by `probe:mobile-cta` §6 rather than reasoned about: the first
           run after the bottom inset landed still reported a dead window at
           scrollY 1200, with #add-to-cart-btn at y 33-81 and
           `elementFromPoint` at its centre returning `div.logo-block`. A model
           of occlusion with one edge in it is a model that will be wrong again
           at the other end.

           Measured from the rendered box every time rather than read from
           --consent-banner-height or --header-h: the property is the value
           consent-banner.js RESERVED, and the two disagree for the frame
           between the bar re-wrapping and its ResizeObserver firing. --header-h
           (base.css) is a 56px design target the header does not actually hold
           — js/landing.js:48 already had to measure the header for the same
           reason. Each edge counts only the part of the layer that is really
           over the viewport, so a banner mid-transition (translateY, 0.25s)
           contributes what it covers and not its full height. */
        const coveredBy = (el, fromTop) => {
            if (!el) return 0;
            const cs = getComputedStyle(el);
            if (cs.position !== 'fixed' && cs.position !== 'sticky') return 0;
            if (cs.display === 'none' || cs.visibility === 'hidden') return 0;
            const r = el.getBoundingClientRect();
            if (r.height <= 0) return 0;
            // Only a layer actually pinned to that edge occludes it. A sticky
            // header that has scrolled away with the page is just content.
            const covered = fromTop
                ? Math.min(r.bottom, window.innerHeight) - Math.max(r.top, 0)
                : Math.min(r.bottom, window.innerHeight) - Math.max(r.top, 0);
            if (covered <= 0) return 0;
            if (fromTop && r.top > 1) return 0;
            if (!fromTop && r.bottom < window.innerHeight - 1) return 0;
            return Math.ceil(covered);
        };
        const occludedTopPx = () => coveredBy(document.querySelector('.site-header'), true);
        const occludedBottomPx = () => coveredBy(document.getElementById('consent-banner'), false);

        let ctaObserver = null;
        let observedCta = null;
        let observedTop = -1;
        let observedBottom = -1;

        const sync = () => {
            const cta = actionsContainer.hidden
                ? null
                : actionsContainer.querySelector('.product-info__add-to-cart');
            const top = cta ? occludedTopPx() : 0;
            const bottom = cta ? occludedBottomPx() : 0;
            // Rebuild only on a real change: rootMargin is fixed at construction,
            // so a changed band needs a new observer, and nothing else does.
            if (cta === observedCta && top === observedTop && bottom === observedBottom) return;
            observedCta = cta;
            observedTop = top;
            observedBottom = bottom;
            if (ctaObserver) ctaObserver.disconnect();

            /* No CTA at all — renderError() hides .product-info__actions, and a
               zero-box target would leave the bar up over a dead page offering
               to add a product that did not load. */
            if (!cta) { ctaObserver = null; setVisible(false); return; }

            ctaObserver = new IntersectionObserver(([entry]) => {
                // ratio 1 against the shrunk root == fully clear of both bands.
                // Anything less and the bar stays up. The CTA is ~48px and the
                // shrunk root is never under ~300px on a phone, so ratio 1 is
                // always reachable; a CTA taller than the root would keep the
                // bar up forever, which is the safe direction to fail in.
                setVisible(entry.intersectionRatio < 1);
            }, {
                rootMargin: `-${observedTop}px 0px -${observedBottom}px 0px`,
                threshold: [0, 1],
            });
            ctaObserver.observe(cta);
        };

        sync();

        // The outerHTML swap for out-of-stock / contact-us products replaces the
        // node this observes. Without this the observer would be watching a
        // detached element on every such product — a guard that cannot fire.
        new MutationObserver(sync).observe(actionsContainer, { childList: true, subtree: true });

        /* consent-banner.js publishes `has-consent-banner` and
           `--consent-banner-height` on <body>, and releaseSpace() removes both
           on a decision. Watching body's class and style therefore catches the
           banner mounting, re-wrapping on rotation, and being dismissed, in one
           observer — and needs no coupling to that module's `consent:change`
           event, which fires only on an explicit decision and not on a re-wrap. */
        new MutationObserver(sync).observe(document.body, {
            attributes: true,
            attributeFilter: ['class', 'style'],
        });

        /* The header is not a constant either: main.js#initStickyHeader adds
           .site-header--scrolled past 80px, which hides .header-lead and the
           tagline and takes ~44px off the band it occupies (layout.css, the
           ERR-101 height-delta invariant). Watching its class keeps the top
           inset honest through that collapse in both directions. */
        const siteHeader = document.querySelector('.site-header');
        if (siteHeader) {
            new MutationObserver(sync).observe(siteHeader, {
                attributes: true,
                attributeFilter: ['class', 'style'],
            });
        }

        /* A sticky header's height also changes with nothing but a resize, and
           neither MutationObserver above can see that. Cheap and bounded: sync()
           returns immediately unless a measurement actually moved. */
        window.addEventListener('resize', sync);

        // Mirror price from product info.
        //
        // EXCEPT when a business account owns this bar: syncVolumePricing()
        // sets data-business-locked and writes the price this add-to-cart will
        // ACTUALLY charge at the quantity currently in the box — the applicable
        // rung's unit price, or retail when the quantity is below the entry
        // rung. #product-price must keep showing PUBLIC retail because it
        // carries the itemprop="price" microdata that feeds Merchant Center, so
        // without this lock the mirror would stomp the ladder-driven value the
        // moment anything re-rendered the price. (ERR-110, ERR-139)
        const priceEl = document.getElementById('product-price');
        if (priceEl && stickyPrice) {
            const mirror = () => {
                if (stickyPrice.dataset.businessLocked === '1') return;
                stickyPrice.textContent = priceEl.textContent;
            };
            new MutationObserver(mirror).observe(priceEl, { childList: true, characterData: true, subtree: true });
            mirror();
        }

        // Trigger same click as main Add to Cart (re-query to avoid stale reference)
        if (stickyBtn) {
            stickyBtn.addEventListener('click', () => {
                const currentBtn = document.getElementById('add-to-cart-btn');
                if (currentBtn) currentBtn.click();
            });
        }
    });
