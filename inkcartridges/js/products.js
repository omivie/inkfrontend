/**
 * PRODUCTS.JS
 * ===========
 * Product loading and rendering for InkCartridges.co.nz
 */

const Products = {
    /**
     * Get color style for a product color (delegates to shared ProductColors utility)
     */
    getColorStyle(colorName) {
        return ProductColors.getStyle(colorName);
    },

    /**
     * Detect color from product name (delegates to shared ProductColors utility)
     */
    detectColorFromName(name) {
        return ProductColors.detectFromName(name);
    },

    /**
     * Get image HTML for a product (with color fallback)
     */
    getProductImageHTML(product, { priority = false } = {}) {
        const colorStyle = ProductColors.getProductStyle(product);
        // Prefer the backend's optimized image fields (mobile-ux-audit-jul2026
        // §3a/§6): `image_thumbnail_url` (200px WebP) and `image_srcset` keep the
        // optimization params server-consistent. Fall back to the hand-built
        // /api/images/optimize URLs when the backend omits them (older rows,
        // /by-printer RPC path). Genuine swatch rows have image_url:null and so
        // emit no thumbnail either way — the color-block branch below handles them.
        const imageUrl = product.image_thumbnail_url
            || (typeof storageUrl === 'function' ? storageUrl(product.image_url) : product.image_url);
        const srcsetVal = product.image_srcset
            || (typeof imageSrcset === 'function' && product.image_url ? imageSrcset(product.image_url) : '');
        const srcsetHtml = srcsetVal ? ` srcset="${Security.escapeAttr(srcsetVal)}" sizes="(max-width: 480px) 200px, (max-width: 768px) 300px, 400px"` : '';
        const loadAttrs = priority ? 'fetchpriority="high" decoding="async"' : 'loading="lazy" decoding="async"';
        // Raw (non-optimized) Supabase URL for the error-fallback retry. `src`
        // and `srcset` both route through /api/images/optimize; when that
        // endpoint transiently fails for a single tile (429, cold-cache
        // timeout, one bad conversion) the optimized URL 4xx/5xx's while the
        // file itself is fine. bindImageFallbacks() retries this raw URL before
        // dropping to the placeholder/color-block. This must mirror the
        // shop-page.js results-grid renderer (shop-page.js:3145) exactly — when
        // only one of the two surfaces carries data-raw-src, the typeahead
        // dropdown shows bare alt text for a tile the /search page renders
        // fine. See search-dropdown-routing.md "Image rendering parity"
        // (2026-05-20) and tests/search-dropdown-image-parity.test.js.
        const rawImageUrl = product.image_url && typeof storageUrlRaw === 'function' ? storageUrlRaw(product.image_url) : product.image_url;
        const rawAttr = rawImageUrl && rawImageUrl !== imageUrl ? ` data-raw-src="${Security.escapeAttr(rawImageUrl)}"` : '';
        // Stale-swatch fallback: when image_url is the per-SKU `color-swatch-vN.png`
        // placeholder we hand-uploaded once per product, prefer rendering a fresh
        // color block from the canonical `color` field. The image was authored
        // for the product's original color and goes stale when admin changes
        // `products.color` (e.g. Red → Tri-Colour) without re-uploading. Pinned
        // by tests/stale-color-swatch.test.js.
        const swatchStale = ProductColors.isPlaceholderSwatchImage(product.image_url) && colorStyle;
        // A colour block stands in for a COMPATIBLE CARTRIDGE photo. A receipt
        // roll is sent as source 'compatible' too, but it is no cartridge: no
        // photo ⇒ the neutral placeholder (ERR-368, CCR76X76P5 ships none).
        const colourTile = product.source === 'compatible'
            && !(typeof BrandSource !== 'undefined' && BrandSource.isSourceless(product));
        if (imageUrl && imageUrl !== '/assets/images/placeholder-product.svg' && !swatchStale) {
            // Has image URL - use it with error fallback (listeners attached after DOM insertion)
            //
            // The colour-block fallback is COMPATIBLE-ONLY (ERR-143). This
            // branch used to gate on `colorStyle` alone, so a GENUINE product
            // with an image shipped a hidden striped tile that
            // bindImageFallbacks reveals the moment the image 404s — and a
            // striped tile is the visual language of a compatible cartridge.
            // The genuine-no-colour-tile invariant was enforced everywhere
            // EXCEPT the image-error path, because every test covered
            // `image_url: null` and none covered "the image failed to load".
            // Genuine rows fall back to the neutral placeholder instead.
            if (colorStyle && colourTile) {
                return `<img src="${Security.escapeAttr(imageUrl)}"
                             alt="${Security.escapeAttr(product.name)}"
                             class="product-card__image"
                             width="200" height="200"
                             ${loadAttrs}${srcsetHtml}
                             data-fallback="color-block"${rawAttr}>
                        <div class="product-card__color-block" style="${colorStyle}; display: none;"></div>`;
            } else {
                // ERR-301: a genuine image that fails to load falls back to the
                // GENUINE tile (hidden sibling), then the placeholder.
                const fallbackTile = typeof BrandSource !== 'undefined' ? BrandSource.tile(product, { hidden: true }) : '';
                return `<img src="${Security.escapeAttr(imageUrl)}"
                             alt="${Security.escapeAttr(product.name)}"
                             class="product-card__image"
                             width="200" height="200"
                             ${loadAttrs}${srcsetHtml}
                             data-fallback="placeholder"${rawAttr}>${fallbackTile}`;
            }
        } else if (colorStyle && colourTile) {
            // Compatible with no image but has color - show color block
            return `<div class="product-card__color-block" style="${colorStyle}"></div>`;
        } else if (colourTile) {
            // Compatible with no known color - default to black
            return `<div class="product-card__color-block" style="background-color: #1a1a1a;"></div>`;
        } else {
            // Genuine with no image: the GENUINE brand tile (ERR-301). The
            // placeholder stays for a row whose source is unknown.
            const tile = typeof BrandSource !== 'undefined' ? BrandSource.tile(product) : '';
            if (tile) return tile;
            return `<img src="/assets/images/placeholder-product.svg"
                         alt="${Security.escapeAttr(product.name)}"
                         class="product-card__image"
                         width="200" height="200"
                         ${loadAttrs}>`;
        }
    },

    /**
     * Render a product card
     * @param {object} product - Product data from API
     * @returns {string} HTML string
     */
    renderCard(product, index) {
        const stockInfo = getStockStatus(product);
        const resolvedImage = typeof storageUrl === 'function' ? storageUrl(product.image_url) : (product.image_url || '');
        // first 4 of the PAGE: skip when an earlier section already took the priority slots
        const priority = typeof index === 'number' && index < 4
            && (typeof document === 'undefined' || typeof document.querySelectorAll !== 'function'
                || document.querySelectorAll('img[fetchpriority="high"]').length === 0);

        // Discount fields: backend now sends original_price + discount_amount +
        // discount_percent on every discounted product. Fall back to compare_price
        // for legacy responses. Never compute the discount client-side when the
        // backend has supplied the canonical numbers.
        const originalPrice = product.original_price != null
            ? product.original_price
            : (product.compare_price && product.compare_price > product.retail_price ? product.compare_price : null);
        const discountAmount = product.discount_amount != null
            ? product.discount_amount
            : (originalPrice && product.retail_price != null ? originalPrice - product.retail_price : null);
        const discountPercent = product.discount_percent != null
            ? product.discount_percent
            : (originalPrice && product.retail_price ? Math.round(((originalPrice - product.retail_price) / originalPrice) * 100) : null);
        const showDiscount = originalPrice && originalPrice > (product.retail_price || 0);
        // Limited-unit sale (ERR-427). data-product-price stays retail: the
        // cart gets the sale price from the server.
        const sale = SaleOffer.read(product);

        // GST trust label below the price. Just the wording — the dollar
        // breakdown was redundant on cards and is pinned out by
        // tests/inc-gst-amount-removed.test.js.

        // Cost-per-page value anchor — marketing-audit-may-2026.md §1.1. The
        // backend ships `cost_per_page_display` (pre-formatted string) on the
        // product-detail endpoint; list endpoints may or may not include it,
        // so the card renders it purely defensively — present → show it under
        // the price; absent → render nothing. Never computed client-side.

        // Prefer backend-supplied canonical_url (absolute). Reduce to a path so
        // router-based navigation stays in-app, falling back to slug/sku — and
        // finally /p/<sku>, which the Vercel rewrite proxies to the backend's
        // 301 handler.
        const cardHref = (() => {
            if (product.canonical_url) {
                try { return new URL(product.canonical_url).pathname; }
                catch (_) { return product.canonical_url; }
            }
            if (product.slug && product.sku) return `/products/${encodeURIComponent(product.slug)}/${encodeURIComponent(product.sku)}`;
            if (product.sku) return `/p/${encodeURIComponent(product.sku)}`;
            if (product.slug) return `/product/${encodeURIComponent(product.slug)}`;
            return '#';
        })();

        // source-chip-removal-may2026.md — the per-card COMPATIBLE/GENUINE
        // chip is retired. Section headings ("Brother Compatible Inkjet
        // Cartridges") + the product name itself ("LC39BK Compatible Ink…"
        // / "Brother Genuine LC39…") already convey source, so the chip was
        // pure redundancy. The chip-stack lives on for compat-match +
        // save-discount badges, which still want the top-left corner.
        const discountBadgeHTML = (showDiscount && (this._isPack(product) ? discountAmount != null : discountPercent))
            ? `<span class="product-card__badge product-card__badge--discount">${this._isPack(product) ? `Save ${formatPrice(discountAmount)}` : `Save ${discountPercent}%`}</span>`
            : '';
        // ERR-133 — "Fits <model>" when /smart surfaced this row via its
        // free-text "for use in" compatibility list (match_reason:
        // "compatibility" + matched_token:"<the machine searched>").
        //
        // Byte-identical to the results-page card in shop-page.js
        // createProductCard, deliberately: this file renders the search
        // DROPDOWN (search.js → /api/search/smart at limit 40), which receives
        // the same compat rows the results grid does. Backend commit 1d43034
        // made those rows additive across every printer-shaped query, so
        // without this the dropdown lists a correction tape for q=AP830 with
        // nothing at all explaining why it is there. ERR-125 is the precedent:
        // these two card renderers are duplicated, not shared, and the
        // divergence always bites on the surface that ships the feature second.
        const compatMatchBadgeHTML = (product.match_reason === 'compatibility' && product.matched_token)
            ? `<span class="product-card__badge product-card__badge--compat-match" title="Compatible with ${Security.escapeAttr(product.matched_token)}">Fits ${Security.escapeHtml(product.matched_token)}</span>`
            : '';
        const chipStackHTML = (discountBadgeHTML || compatMatchBadgeHTML)
            ? `<div class="product-card__chip-stack">${compatMatchBadgeHTML}${discountBadgeHTML}</div>`
            : '';

        // Pack cards read as the better buy, not a dearer single (conversion
        // handoff 2026-09-27 §8.4). Same ribbon + wording as the shop grid
        // (shop-page.js createProductCard) — one vocabulary, both renderers.
        const packRibbonHTML = String(product.pack_type || '').toLowerCase() === 'value_pack'
            ? `<span class="product-card__ribbon product-card__ribbon--value-pack">${Security.escapeHtml(ProductColors.packLabel(product))}</span>`
            : '';
        // ERR-380 — no "Fits <models>" line on cards (owner 11-19: it took room and was cut off).

        // Brand eyebrow — suppressed when the product name already leads with
        // the brand (most DB names do, e.g. "Brother 1030 Compatible…"), so the
        // card doesn't read "Brother / Brother 1030…". Only shown when it adds
        // information the title doesn't already carry.
        const brandName = product.brand?.name || '';
        const nameLeadsWithBrand = brandName
            && (product.name || '').trim().toLowerCase().startsWith(brandName.trim().toLowerCase());
        const brandEyebrowHTML = (brandName && !nameLeadsWithBrand)
            ? `<p class="product-card__brand">${Security.escapeHtml(brandName)}</p>`
            : '';

        // De-double redundant compact code tokens in genuine names (display only;
        // brand-eyebrow detection above still reads the raw name). See ProductName.
        const displayTitle = (typeof ProductName !== 'undefined') ? ProductName.clean(product) : (product.name || '');

        return `
            <article class="product-card" data-product-id="${Security.escapeAttr(product.id)}" data-sku="${Security.escapeAttr(product.sku)}">
                <a href="${Security.escapeAttr(cardHref)}" class="product-card__link">
                    <div class="product-card__image-wrapper">
                        ${this.getProductImageHTML(product, { priority })}
                        ${chipStackHTML}
                        ${packRibbonHTML}
                    </div>
                    <div class="product-card__content">
                        ${brandEyebrowHTML}
                        <h3 class="product-card__title" title="${Security.escapeAttr(displayTitle)}">${Security.escapeHtml(displayTitle)}</h3>
                        ${product._lookalikeSku ? `<p class="product-card__sku">SKU ${Security.escapeHtml(product._lookalikeSku)}</p>` : ''}
                        ${product.average_rating && product.review_count > 0 ? `<div class="product-card__rating">${this._miniStars(Math.round(parseFloat(product.average_rating)))} <span class="product-card__review-count">(${product.review_count})</span></div>` : ''}
                        ${qualifiesForFreeShipping(product) ? '<div class="product-card__info-row"><span class="product-card__free-shipping">Free Shipping</span></div>' : ''}
                        <div class="product-card__footer">
                            <div class="product-card__footer-row">
                                ${product.color ? `<p class="product-card__color">${Security.escapeHtml(product.color)}</p>` : '<span></span>'}
                                <p class="product-card__stock stock-${stockInfo.class}">${Security.escapeHtml(stockInfo.text)}</p>
                            </div>
                            <div class="product-card__footer-row">
                                <div class="product-card__price-block">
                                    <p class="product-card__price">${product.retail_price == null ? 'Price unavailable' : formatPrice(sale ? sale.price : product.retail_price)}</p>
                                    ${sale ? `<span class="product-card__compare-price" aria-label="Normal price ${formatPrice(sale.normal)}">${formatPrice(sale.normal)}</span>`
                                        : showDiscount ? `<span class="product-card__compare-price" aria-label="Was ${formatPrice(originalPrice)}">${formatPrice(originalPrice)}</span>` : ''}
                                    ${sale ? `<span class="product-card__sale-left" data-testid="card-sale-left">${Security.escapeHtml(SaleOffer.leftLabel(sale))}</span>` : ''}
                                    ${product.retail_price != null ? `<p class="product-card__gst">Incl. GST</p>` : ''}
                                    ${product.cost_per_page_display ? `<p class="product-card__cost-per-page" data-testid="cost-per-page">${Security.escapeHtml(String(product.cost_per_page_display))}</p>` : ''}
                                </div>
                                ${(() => {
                                    // contact-button-may2026.md: any OOS product —
                                    // out_of_stock, contact_us, or stock_quantity≤0 —
                                    // renders one primary "Contact us" CTA. The
                                    // waitlist_available field is intentionally
                                    // ignored; the waitlist API stays mounted but
                                    // no UI surface calls it. Spec uses <a href>;
                                    // we render <button> because the card is wrapped
                                    // in a parent <a class="product-card__link"> and
                                    // the HTML5 parser would auto-close it on a
                                    // nested <a>, breaking the layout. The button
                                    // handler in attachCardListeners navigates to
                                    // /contact and stops the outer-link bubble.
                                    // ERR-263: the CTA reads the SAME object the pill
                                    // above it rendered from (stockInfo), so the card
                                    // can no longer say "In Stock" over a "Contact us"
                                    // button. The precedence lives in ONE place,
                                    // getStockStatus() in api.js — do not re-derive it
                                    // from the raw fields here, which is how the two
                                    // surfaces drifted apart in the first place.
                                    const oos = stockInfo.class === 'contact-us';
                                    if (oos) {
                                        return `<button type="button"
                                                class="product-card__add-btn btn btn--primary product-card__contact-btn"
                                                data-action="contact"
                                                aria-label="Contact us about ${Security.escapeAttr(product.name)}">
                                            Contact us
                                        </button>`;
                                    }
                                    const disabled = product.retail_price == null;
                                    // type="button" is load-bearing: SmartSearch mounts the
                                    // autocomplete dropdown INSIDE the search <form>, and a
                                    // bare <button> defaults to type="submit" per HTML5.
                                    // Without this, every in-dropdown card becomes an
                                    // implicit-submit candidate (HTML5 default-button rule)
                                    // and the click handler's preventDefault swallows Enter.
                                    // Pinned by tests/search-enter-key-may2026.test.js.
                                    // ERR-218: the CTA now shares a row with a
                                    // quantity stepper, and the visible label is
                                    // short because the row is 140.3px wide (the
                                    // arithmetic is in components.css). The
                                    // accessible name is NOT abbreviated.
                                    //
                                    // The guard is real, not decorative:
                                    // QtyStepper is a top-level const in utils.js,
                                    // reachable here by bare name exactly as
                                    // ProductSort and Security are. If it is ever
                                    // missing we say so out loud and fall back to
                                    // today's single-unit button rather than
                                    // silently shipping a card that adds nothing.
                                    const hasStepper = typeof QtyStepper !== 'undefined';
                                    if (!hasStepper && typeof DebugLog !== 'undefined') {
                                        DebugLog.error('QtyStepper missing — product cards fall back to single-unit add (ERR-218)');
                                    }
                                    const ctaText = hasStepper ? QtyStepper.ctaLabel(1) : 'Add to Cart';
                                    const ctaAria = hasStepper
                                        ? QtyStepper.ctaAriaLabel(1, product.name)
                                        : `Add ${product.name} to cart`;
                                    const cta = `<button type="button" class="product-card__add-btn btn btn--primary"
                                        ${disabled ? 'disabled' : ''}
                                        data-track="add_to_cart:${Security.escapeAttr(String(product.id))}"
                                        data-product-id="${Security.escapeAttr(product.id)}"
                                        data-product-sku="${Security.escapeAttr(product.sku)}"
                                        data-product-name="${Security.escapeAttr(product.name)}"
                                        data-product-price="${Security.escapeAttr(product.retail_price)}"
                                        data-product-image="${Security.escapeAttr(resolvedImage)}"
                                        data-product-color="${Security.escapeAttr(product.color || this.detectColorFromName(product.name) || '')}"
                                        data-product-source="${Security.escapeAttr(product.source || '')}"
                                        data-product-stock="${Security.escapeAttr(product.stock_quantity != null ? SaleOffer.stockOf(product) : '')}"
                                        aria-label="${Security.escapeAttr(ctaAria)}">
                                    ${Security.escapeHtml(ctaText)}
                                    </button>`;
                                    if (!hasStepper) return cta;
                                    return `<div class="product-card__buy">${QtyStepper.markup({ value: 1, stock: SaleOffer.stockOf(product) })}${cta}</div>`;
                                })()}
                            </div>
                        </div>
                    </div>
                </a>
            </article>
        `;
    },

    /**
     * Render mini star icons for product cards
     */
    // Value-pack and multipack savings render as a dollar amount only — the
    // pack price already advertises a percentage discount via "Value Pack"
    // ribbons, so doubling up "(15%)" reads as redundant copy. Singles still
    // show the percent because that's the conventional shorthand for sale
    // pricing and removing it loses signal.
    _isPack(product) {
        const pt = (product && product.pack_type || '').toString().toLowerCase();
        return pt === 'value_pack' || pt === 'multipack';
    },

    _miniStars(filled) {
        return Array.from({ length: 5 }, (_, i) =>
            `<svg class="product-card__star" width="14" height="14" viewBox="0 0 24 24" fill="${i < filled ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>`
        ).join('');
    },

    /**
     * Attach Add-to-Cart listeners on a container of product cards.
     * Buttons with `data-action="contact"` (out-of-stock CTA per
     * contact-button-may2026.md) navigate to /contact instead of falling
     * through to the wrapping card-link <a> (which points to the PDP).
     */
    /**
     * ERR-218 — this used to be a DEAD BUTTON, and silently so.
     *
     * The body below called `Cart.add(btn.dataset.productId, 1)` behind a
     * `Cart.add` truthiness guard. The Cart module has never had an `add`: it
     * has addItem, updateQuantity, removeItem and clear. So the guard was always
     * false, the branch never ran, and the handler's preventDefault +
     * stopPropagation swallowed the click — including stopping it reaching the
     * document-level delegate in Cart.bindEvents that would otherwise have
     * caught it. A shopper clicked Add to Cart and precisely nothing happened,
     * with nothing logged.
     *
     * It mattered on exactly one surface, which is why it went unnoticed: the
     * /shop zero-results "browse by printer" recovery rail (shop-page.js) binds
     * this and only this. That rail's Add to Cart has never once worked.
     *
     * The same family the memory index already names: if the fallback is the
     * only branch that ever runs, the guard IS the bug (ERR-167). The fix is to
     * have one add path rather than two, so this now forwards. Kept as a named
     * function because callers reference it by name.
     */
    attachCardListeners(container) {
        if (!container) return;
        this.bindAddToCartEvents(container);
    },

    /**
     * Render multiple product cards
     * @param {array} products - Array of products
     * @returns {string} HTML string
     */
    _preloadLCPImage(product) {
        if (!product || !product.image_url) return;
        if (document.querySelector('link[rel="preload"][data-lcp-product]')) return;
        const url = typeof storageUrl === 'function' ? storageUrl(product.image_url) : product.image_url;
        if (!url) return;
        const link = document.createElement('link');
        link.rel = 'preload';
        link.as = 'image';
        link.href = url;
        link.setAttribute('fetchpriority', 'high');
        link.setAttribute('data-lcp-product', '1');
        const srcsetVal = typeof imageSrcset === 'function' ? imageSrcset(product.image_url) : '';
        if (srcsetVal) {
            link.setAttribute('imagesrcset', srcsetVal);
            link.setAttribute('imagesizes', '(max-width: 480px) 200px, (max-width: 768px) 300px, 400px');
        }
        document.head.appendChild(link);
    },

    renderCards(products) {
        if (products && products.length > 0) {
            this._preloadLCPImage(products[0]);
        }
        if (!products || products.length === 0) {
            return `
                <div class="products-empty">
                    <svg class="products-empty__icon" xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">
                        <circle cx="11" cy="11" r="8"></circle>
                        <path d="m21 21-4.35-4.35"></path>
                    </svg>
                    <h3>No products found</h3>
                    <p>Try adjusting your filters or search terms.</p>
                </div>
            `;
        }

        // Apply the (familyKey → yieldTier → colorTier) override and splice
        // a row-break between (familyKey, yieldTier) groups so each yield-
        // code starts on a new row in the wrapping flex/grid container.
        // Spec: readfirst/code-yield-grouping-may2026.md
        const ordered = (typeof ProductSort !== 'undefined' && ProductSort.byCodeThenColor)
            ? ProductSort.byCodeThenColor(products)
            : products;
        // Two rows a shopper cannot tell apart get their SKU printed on the
        // card (ERR-195). Runs on the SORTED list so a group is always
        // adjacent, and marks only — it never filters or reorders.
        if (typeof ProductIdentity !== 'undefined') ProductIdentity.markLookalikes(ordered);

        const breaks = (typeof ProductSort !== 'undefined' && ProductSort.rowBreakIndices)
            ? new Set(ProductSort.rowBreakIndices(ordered))
            : new Set();
        const ROW_BREAK = '<div class="products-row__break" aria-hidden="true"></div>';
        return ordered.map((p, i) => {
            const card = this.renderCard(p, i);
            return breaks.has(i) ? ROW_BREAK + card : card;
        }).join('');
    },

    /**
     * Render pagination
     * @param {object} pagination - Pagination data from API
     * @returns {string} HTML string
     */
    renderPagination(pagination) {
        if (!pagination || pagination.total_pages <= 1) return '';

        let pages = '';
        const current = pagination.page;
        const total = pagination.total_pages;

        // Previous button
        pages += `
            <button class="pagination__btn pagination__btn--prev"
                    ${!pagination.has_prev ? 'disabled' : ''}
                    data-page="${current - 1}">
                <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <polyline points="15 18 9 12 15 6"></polyline>
                </svg>
                Previous
            </button>
        `;

        // Page numbers
        const range = this.getPaginationRange(current, total);
        range.forEach(page => {
            if (page === '...') {
                pages += '<span class="pagination__ellipsis">...</span>';
            } else {
                pages += `
                    <button class="pagination__btn pagination__btn--page ${page === current ? 'active' : ''}"
                            data-page="${page}">
                        ${page}
                    </button>
                `;
            }
        });

        // Next button
        pages += `
            <button class="pagination__btn pagination__btn--next"
                    ${!pagination.has_next ? 'disabled' : ''}
                    data-page="${current + 1}">
                Next
                <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <polyline points="9 18 15 12 9 6"></polyline>
                </svg>
            </button>
        `;

        return `
            <nav class="pagination" aria-label="Product pagination">
                <p class="pagination__info">
                    Showing ${(current - 1) * pagination.limit + 1}-${Math.min(current * pagination.limit, pagination.total)} of ${pagination.total} products
                </p>
                <div class="pagination__controls">
                    ${pages}
                </div>
            </nav>
        `;
    },

    /**
     * Get pagination range
     */
    getPaginationRange(current, total) {
        if (total <= 7) {
            return Array.from({ length: total }, (_, i) => i + 1);
        }

        if (current <= 3) {
            return [1, 2, 3, 4, 5, '...', total];
        }

        if (current >= total - 2) {
            return [1, '...', total - 4, total - 3, total - 2, total - 1, total];
        }

        return [1, '...', current - 1, current, current + 1, '...', total];
    },

    /**
     * Load and render products into a container
     * @param {string} containerId - Container element ID
     * @param {object} filters - Filter parameters
     */
    async loadIntoContainer(containerId, filters = {}) {
        const container = document.getElementById(containerId);
        if (!container) return;

        // Show loading state
        container.innerHTML = `
            <div class="products-loading">
                <div class="spinner"></div>
                <p>Loading products...</p>
            </div>
        `;

        try {
            const response = await API.getProducts(filters);

            if (response.ok && response.data) {
                const { products, pagination } = response.data;

                // Render products
                container.innerHTML = this.renderCards(products);
                this.decorateBusinessPricing(container, products);

                // Render pagination
                const paginationContainer = document.getElementById('pagination');
                if (paginationContainer && pagination) {
                    paginationContainer.innerHTML = this.renderPagination(pagination);
                    this.bindPaginationEvents(paginationContainer, filters);
                }

                // Update results count
                const resultsCount = document.getElementById('results-count');
                if (resultsCount && pagination) {
                    resultsCount.textContent = `Showing ${products.length} of ${pagination.total} products`;
                }

                // Bind image fallbacks and add to cart buttons
                this.bindImageFallbacks(container);
                this.bindAddToCartEvents(container);
            }
        } catch (error) {
            DebugLog.error('Error loading products:', error);
            container.innerHTML = `
                <div class="products-error">
                    <p>Failed to load products. Please try again.</p>
                    <button class="btn btn--secondary" data-action="reload">Retry</button>
                </div>
            `;
            container.querySelector('[data-action="reload"]')?.addEventListener('click', () => location.reload());
        }
    },

    /**
     * Bind pagination click events
     */
    bindPaginationEvents(container, currentFilters) {
        container.querySelectorAll('.pagination__btn[data-page]').forEach(btn => {
            btn.addEventListener('click', () => {
                const page = parseInt(btn.dataset.page);
                if (!isNaN(page)) {
                    this.loadIntoContainer('products-grid', { ...currentFilters, page });
                    // Scroll to top of products
                    document.getElementById('products-grid')?.scrollIntoView({ behavior: 'smooth' });
                }
            });
        });
    },

    /**
     * Bind image error fallback handlers (replaces inline onerror)
     */
    bindImageFallbacks(container) {
        container.querySelectorAll('img[data-fallback]').forEach(img => {
            img.addEventListener('error', function() {
                // Try raw (non-optimized) image URL before falling back to color block/placeholder
                const rawSrc = this.dataset.rawSrc;
                if (rawSrc && this.src !== rawSrc) {
                    this.removeAttribute('srcset');
                    this.src = rawSrc;
                    return; // let it try loading the raw URL
                }
                if (this.dataset.fallback === 'color-block') {
                    this.style.display = 'none';
                    const sibling = this.nextElementSibling;
                    if (sibling) sibling.style.display = 'flex';
                } else if (this.dataset.fallback === 'placeholder') {
                    this.removeAttribute('data-fallback');
                    if (typeof BrandSource !== 'undefined' && BrandSource.revealTile(this)) return;
                    this.src = '/assets/images/placeholder-product.svg';
                }
            });
        });
    },

    /**
     * Bind add-to-cart button events. Contact-mode buttons (OOS CTA per
     * contact-button-may2026.md) navigate to /contact instead of falling
     * through to the wrapping card-link <a>.
     */
    bindAddToCartEvents(container) {
        // ONE delegated stepper listener for the whole grid (ERR-218). The − and
        // + move a local number and touch neither the cart nor the network; only
        // the button below mutates, once, with the whole quantity.
        if (typeof QtyStepper !== 'undefined') {
            QtyStepper.bind(container, {
                onChange: (qty, card) => {
                    if (typeof Business !== 'undefined' && Business.syncCardQuantity) {
                        Business.syncCardQuantity(card, qty);
                    }
                }
            });
        }
        container.querySelectorAll('.product-card__add-btn').forEach(btn => {
            // One listener per button, ever. attachCardListeners now forwards
            // here, so a caller that reaches for both would otherwise add the
            // quantity twice per click — and doubling is the kind of bug a
            // shopper only finds at the checkout total.
            if (btn.dataset.atcBound === '1') return;
            btn.dataset.atcBound = '1';
            if (btn.dataset.action === 'contact') {
                btn.addEventListener('click', (e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    window.location.href = '/contact';
                });
                return;
            }
            btn.addEventListener('click', async (e) => {
                e.preventDefault();
                e.stopPropagation();

                const productId = btn.dataset.productId;
                const productData = {
                    id: productId,
                    sku: btn.dataset.productSku,
                    name: btn.dataset.productName,
                    price: parseFloat(btn.dataset.productPrice),
                    image: btn.dataset.productImage,
                    color: btn.dataset.productColor,
                    // Brand source (genuine/compatible) — feeds the cart's
                    // COMPATIBLE/GENUINE badge. May be empty on legacy cards;
                    // _isCompatible falls back to the leading-word heuristic.
                    product_source: btn.dataset.productSource || null,
                    // Item 17: lets the cart cap the new line at stock before
                    // the server has described it ('' ⇒ unknown).
                    stock_quantity: btn.dataset.productStock !== undefined && btn.dataset.productStock !== '' ? Number(btn.dataset.productStock) : null,
                    // ERR-218. Cart.addItem and API.addToCart have always taken a
                    // quantity; every card simply hard-coded one. read() returns 1
                    // when no stepper is present, so a surface that has not been
                    // given one behaves exactly as it did.
                    quantity: (typeof QtyStepper !== 'undefined') ? QtyStepper.read(btn) : 1
                };

                // Add to cart (server-first for authenticated users)
                if (typeof Cart !== 'undefined') {
                    const result = await Cart.addItem(productData);
                    // A refusal (ok:false) was rolled back and toasted by addItem;
                    // leave the button as it was rather than claim "Added!" (ERR-321).
                    if (result && result.ok === false) return;
                }

                // Show feedback. busy() stops the stepper's relabel from
                // overwriting "Added!" if the shopper keeps tapping + .
                if (typeof QtyStepper !== 'undefined') QtyStepper.busy(btn, true);
                btn.textContent = 'Added!';
                btn.classList.add('btn--success');
                setTimeout(() => {
                    btn.classList.remove('btn--success');
                    if (typeof QtyStepper !== 'undefined') {
                        QtyStepper.busy(btn, false);
                        // Back to 1: the quantity just added is spent, and a card
                        // still reading "Add 10" invites adding ten more.
                        QtyStepper.reset(btn);
                    } else {
                        btn.textContent = 'Add to Cart';
                    }
                }, 1500);
            });
        });
    },

    /**
     * Load featured products for homepage
     * @param {string} containerId - Container element ID
     */
    async loadFeatured(containerId) {
        const container = document.getElementById(containerId);
        if (!container) return;

        try {
            const response = await API.getProducts({ limit: 8 });

            if (response.ok && response.data?.products) {
                // Filter for featured if field exists, otherwise just use first 4
                let products = response.data.products;
                const featured = products.filter(p => p.is_featured);
                products = featured.length >= 4 ? featured.slice(0, 4) : products.slice(0, 4);

                container.innerHTML = products.map(p => this.renderCard(p)).join('');
                this.bindImageFallbacks(container);
                this.bindAddToCartEvents(container);
                this.decorateBusinessPricing(container, products);
            }
        } catch (error) {
            DebugLog.error('Error loading featured products:', error);
        }
    },

    /**
     * Overlay the bulk price onto rendered cards, for every shopper.
     *
     * Pass the products that were just rendered: their `quantity_breaks` are the
     * public ladder, so handing them over means the overlay costs no request at
     * all. Omit them and only a signed-in business account gets decorated, via
     * the legacy authed route.
     *
     * Fire-and-forget on purpose: the retail cards are already painted and
     * correct for everyone, so this only ever adds.
     * @param {Element} container
     * @param {Array<object>} [products]  the payload the cards were rendered from
     */
    decorateBusinessPricing(container, products) {
        if (typeof Business === 'undefined' || !container) return;
        if (products) Business.ingest(products);
        Business.decorateCards(container).catch(e =>
            DebugLog.warn('[Products] bulk pricing overlay failed:', e && e.message));
    },

    /**
     * Load single product detail
     * @param {string} sku - Product SKU
     */
    async loadProductDetail(sku) {
        try {
            const response = await API.getProduct(sku);
            if (response.ok && response.data) {
                return response.data;
            }
            return null;
        } catch (error) {
            DebugLog.error('Error loading product:', error);
            return null;
        }
    }
};

// Make Products available globally
window.Products = Products;
