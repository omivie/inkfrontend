/**
 * UTILS.JS
 * ========
 * Utility functions for InkCartridges.co.nz
 *
 * This file contains reusable helper functions used across the site.
 * These are framework-agnostic vanilla JavaScript utilities.
 *
 * Contents:
 * - DOM utilities
 * - Storage utilities
 * - Debounce utility
 */

'use strict';

/**
 * DOM UTILITIES
 * =============
 */

/**
 * Shorthand for querySelector
 * @param {string} selector - CSS selector
 * @param {Element} context - Optional context element
 * @returns {Element|null}
 */
function $(selector, context = document) {
    return context.querySelector(selector);
}

/**
 * Shorthand for querySelectorAll
 * @param {string} selector - CSS selector
 * @param {Element} context - Optional context element
 * @returns {NodeList}
 */
function $$(selector, context = document) {
    return context.querySelectorAll(selector);
}

/**
 * Add event listener to single or multiple elements
 * @param {Element|NodeList|string} target - Element, NodeList, or selector
 * @param {string} event - Event type
 * @param {Function} callback - Event handler
 */
function on(target, event, callback) {
    if (typeof target === 'string') {
        target = $$(target);
    }
    if (target instanceof NodeList) {
        target.forEach(el => el.addEventListener(event, callback));
    } else if (target) {
        target.addEventListener(event, callback);
    }
}


/**
 * STORAGE UTILITIES
 * =================
 */

/**
 * Get item from localStorage with JSON parsing
 * @param {string} key - Storage key
 * @param {*} defaultValue - Default value if not found
 * @returns {*}
 */
function getStorage(key, defaultValue = null) {
    try {
        const item = localStorage.getItem(key);
        return item ? JSON.parse(item) : defaultValue;
    } catch (e) {
        DebugLog.error('Error reading from localStorage:', e);
        return defaultValue;
    }
}

/**
 * Set item in localStorage with JSON stringification
 * @param {string} key - Storage key
 * @param {*} value - Value to store
 */
function setStorage(key, value) {
    try {
        localStorage.setItem(key, JSON.stringify(value));
    } catch (e) {
        DebugLog.error('Error writing to localStorage:', e);
    }
}


/**
 * COLOR UTILITIES
 * ===============
 * Shared color mapping for product display (ink/toner colors)
 */

/**
 * Color map for product colors
 * Maps color names to CSS color values or gradients
 */
const ProductColors = {
    map: {
        'black': '#1a1a1a',
        'cyan': '#00bcd4',
        'magenta': '#e91e63',
        'yellow': '#ffeb3b',
        'red': '#f44336',
        'blue': '#2196f3',
        'green': '#4caf50',
        'photo black': '#000000',
        'matte black': '#2d2d2d',
        'light cyan': '#80deea',
        'light magenta': '#f48fb1',
        'gray': '#9e9e9e',
        'grey': '#9e9e9e',
        'light gray': '#bdbdbd',
        'light grey': '#bdbdbd',
        // Specialty singles present in production (Aug 2026 census of all
        // 3,969 live products). Before this block these painted NOTHING —
        // getStyle returned the caller's fallback, so a compatible row with
        // no image showed a blank/grey tile instead of its colour. Every
        // value here is a real stored products.color string; keep this map,
        // OPTIONS and COLOR_RANK in step (pinned by the colour-vocabulary
        // tests and by `npm run audit:colours`).
        'photo cyan': '#4dd0e1',
        'photo magenta': '#f06292',
        'vivid magenta': '#d81b60',
        'vivid light magenta': '#f8bbd0',
        'light black': '#424242',
        'photo grey': '#757575',
        'photo gray': '#757575',
        'photo blue': '#5c6bc0',
        'photo': '#616161',
        'violet': '#7c4dff',
        'purple': '#9c27b0',
        'orange': '#ff9800',
        'chromatic red': '#d32f2f',
        'white': '#ffffff',
        // Finishes, not inks — a coating that adds gloss/chroma rather than
        // colour. A neutral near-white reads as "clear coat" instead of
        // implying a hue the cartridge does not print. These rely on the
        // 1px border on .product-card__color-block / .product-gallery__color-block
        // to stay visible against a white card.
        'clear': '#eceff1',
        'chroma optimizer': '#eceff1',
        'gloss enhancer': '#eceff1',
        'gloss optimiser': '#eceff1',
        'gloss optimizer': '#eceff1',
        // Dual-chamber / dual-label SINGLES — one cartridge, two inks. Two
        // stripes, same explicit-stop syntax as the pack gradients below.
        'black/red': 'linear-gradient(to right, #1a1a1a 0%, #1a1a1a 50%, #f44336 50%, #f44336 100%)',
        'blue/green': 'linear-gradient(to right, #2196f3 0%, #2196f3 50%, #4caf50 50%, #4caf50 100%)',
        'magenta/yellow': 'linear-gradient(to right, #e91e63 0%, #e91e63 50%, #ffeb3b 50%, #ffeb3b 100%)',
        // Multi-color packs - vertical stripes
        'cmy': 'linear-gradient(to right, #00bcd4 0%, #00bcd4 33.33%, #e91e63 33.33%, #e91e63 66.66%, #ffeb3b 66.66%, #ffeb3b 100%)',
        'bcmy': 'linear-gradient(to right, #1a1a1a 0%, #1a1a1a 25%, #00bcd4 25%, #00bcd4 50%, #e91e63 50%, #e91e63 75%, #ffeb3b 75%, #ffeb3b 100%)',
        'kcmy': 'linear-gradient(to right, #1a1a1a 0%, #1a1a1a 25%, #00bcd4 25%, #00bcd4 50%, #e91e63 50%, #e91e63 75%, #ffeb3b 75%, #ffeb3b 100%)',
        'cmyk': 'linear-gradient(to right, #00bcd4 0%, #00bcd4 25%, #e91e63 25%, #e91e63 50%, #ffeb3b 50%, #ffeb3b 75%, #1a1a1a 75%, #1a1a1a 100%)',
        'tri-color': 'linear-gradient(to right, #00bcd4 0%, #00bcd4 33.33%, #e91e63 33.33%, #e91e63 66.66%, #ffeb3b 66.66%, #ffeb3b 100%)',
        '4-pack': 'linear-gradient(to right, #1a1a1a 0%, #1a1a1a 25%, #00bcd4 25%, #00bcd4 50%, #e91e63 50%, #e91e63 75%, #ffeb3b 75%, #ffeb3b 100%)',
        '4 pack': 'linear-gradient(to right, #1a1a1a 0%, #1a1a1a 25%, #00bcd4 25%, #00bcd4 50%, #e91e63 50%, #e91e63 75%, #ffeb3b 75%, #ffeb3b 100%)',
        'tri-colour': 'linear-gradient(to right, #00bcd4 0%, #00bcd4 33.33%, #e91e63 33.33%, #e91e63 66.66%, #ffeb3b 66.66%, #ffeb3b 100%)',
        // Unhyphenated spellings — COLOR_RANK ranks these, so the map must be
        // able to paint them or a row sorts correctly and renders blank.
        'tricolour': 'linear-gradient(to right, #00bcd4 0%, #00bcd4 33.33%, #e91e63 33.33%, #e91e63 66.66%, #ffeb3b 66.66%, #ffeb3b 100%)',
        'tricolor': 'linear-gradient(to right, #00bcd4 0%, #00bcd4 33.33%, #e91e63 33.33%, #e91e63 66.66%, #ffeb3b 66.66%, #ffeb3b 100%)',
        'black and red': 'linear-gradient(to right, #1a1a1a 0%, #1a1a1a 50%, #f44336 50%, #f44336 100%)',
        'color': 'linear-gradient(to right, #00bcd4 0%, #00bcd4 33.33%, #e91e63 33.33%, #e91e63 66.66%, #ffeb3b 66.66%, #ffeb3b 100%)',
        'colour': 'linear-gradient(to right, #00bcd4 0%, #00bcd4 33.33%, #e91e63 33.33%, #e91e63 66.66%, #ffeb3b 66.66%, #ffeb3b 100%)',
        // Pack labels that name no colour at all. Stored on real rows
        // ("Value Pack" ×20 live), so they need a swatch or the tile is blank.
        // Black + colour set → the same K/C/M/Y stripe as 'kcmy'.
        'black/colour': 'linear-gradient(to right, #1a1a1a 0%, #1a1a1a 25%, #00bcd4 25%, #00bcd4 50%, #e91e63 50%, #e91e63 75%, #ffeb3b 75%, #ffeb3b 100%)',
        'value pack': 'linear-gradient(to right, #1a1a1a 0%, #1a1a1a 25%, #00bcd4 25%, #00bcd4 50%, #e91e63 50%, #e91e63 75%, #ffeb3b 75%, #ffeb3b 100%)',
        'multipack': 'linear-gradient(to right, #1a1a1a 0%, #1a1a1a 25%, #00bcd4 25%, #00bcd4 50%, #e91e63 50%, #e91e63 75%, #ffeb3b 75%, #ffeb3b 100%)'
    },

    /**
     * Get CSS style string for a color
     * @param {string} colorName - Color name to look up
     * @param {string} fallback - Fallback style if color not found (default: null)
     * @returns {string|null} CSS style string or null/fallback
     */
    getStyle(colorName, fallback = null) {
        const normalizedColor = (colorName || '').toLowerCase().trim();
        const colorValue = this.map[normalizedColor];

        if (colorValue) {
            if (colorValue.includes('gradient')) {
                return `background: ${colorValue};`;
            }
            return `background-color: ${colorValue};`;
        }

        return fallback;
    },

    /**
     * Get CSS style string from a color_hex array (from backend API).
     * Single hex → background-color; multiple → striped gradient.
     * @param {string[]} hexArray - Array of hex strings e.g. ["#1a1a1a"] or ["#00bcd4","#e91e63"]
     * @returns {string|null}
     */
    getStyleFromHex(hexArray) {
        if (!hexArray || !Array.isArray(hexArray) || hexArray.length === 0) return null;
        if (hexArray.length === 1) return `background-color: ${hexArray[0]};`;
        const step = 100 / hexArray.length;
        const stops = hexArray.flatMap((hex, i) => [
            `${hex} ${(i * step).toFixed(2)}%`,
            `${hex} ${((i + 1) * step).toFixed(2)}%`
        ]);
        return `background: linear-gradient(to right, ${stops.join(', ')});`;
    },

    /**
     * True when a product's image_url is one of the legacy placeholder
     * "color-swatch-vN" images we hand-uploaded per SKU folder before
     * canonical color was authoritative. These images don't update when
     * an admin changes `products.color`, so a tri-colour cartridge whose
     * folder still hosts a red swatch reads as red on the storefront —
     * the bug captured in this comment block. Detecting them lets the
     * card renderers fall through to a `getProductStyle` swatch rendered
     * from the canonical color, so admin edits flow visually without a
     * fresh image upload.
     *
     * The extension is matched loosely (png/jpg/jpeg/webp). The May 2026
     * storage migration converted 2050 product images from PNG/JPG to
     * WebP (marketing-audit-may-2026.md §3), so a swatch the DB once
     * pointed at as `color-swatch-v4.png` may now end `.webp`. The
     * `color-swatch` filename stem — never the extension — is the real
     * discriminator: genuine product photos are `<sku>-<timestamp>.webp`
     * and never contain the `color-swatch` segment, so widening the
     * extension cannot misfire on a real photo.
     *
     * May 2026 — `compatible-tile` rename. The backend re-stemmed every
     * active compatible product's per-SKU image from
     * `color-swatch-vN.{webp,png}` to `compatible-tile-v1.png`. The new
     * tiles bake a "COMPATIBLE" label into the artwork and ARE meant to
     * render, so `compatible-tile-*` deliberately does NOT match this
     * regex. Two hard rules follow, both pinned by stale-color-swatch.test.js:
     *   1. Never reintroduce the `color-swatch` stem when bumping the
     *      placeholder version — a `color-swatch-v5` path would silently
     *      re-hide the baked-in label by re-triggering the stale fallback.
     *   2. Never give a real, intended-to-render image a stem this regex
     *      matches.
     * The regex now only catches dead legacy URLs still cached in
     * pre-rendered / Google-indexed HTML; it is retained as a zero-cost
     * guard (it cannot misfire on a real photo, and still protects any
     * not-yet-migrated row) until those caches age out. Once nothing
     * references the legacy paths it may be removed outright.
     */
    isPlaceholderSwatchImage(url) {
        if (!url || typeof url !== 'string') return false;
        return /\/color-swatch(?:-v\d+)?\.(?:png|jpe?g|webp)(?:\?.*)?$/i.test(url);
    },

    /**
     * Get CSS style string for any product/item object.
     * Priority: color_hex array > color name > detectFromName fallback.
     * @param {Object} obj - Product or cart item with optional color_hex, color, name fields
     * @param {string} fallback - Fallback style if no color found
     * @returns {string|null}
     */
    getProductStyle(obj, fallback = null) {
        let ch = obj && obj.color_hex;
        if (typeof ch === 'string') {
            try { ch = JSON.parse(ch); } catch { ch = null; }
        }
        if (Array.isArray(ch) && ch.length > 0) {
            return this.getStyleFromHex(ch);
        }
        const colorName = obj && (obj.color || this.detectFromName(obj.name));
        if (colorName) return this.getStyle(colorName, fallback);
        return fallback;
    },

    /**
     * Detect color from product name
     * @param {string} name - Product name
     * @returns {string|null} Detected color name or null
     */
    detectFromName(name) {
        const lowerName = (name || '').toLowerCase();

        // Check for multi-packs first
        if (lowerName.includes('4-pack') || lowerName.includes('4 pack') || lowerName.includes('4pack')) {
            return '4-pack';
        }
        if (lowerName.includes('value pack') || lowerName.includes('combo pack')) {
            return 'kcmy';
        }
        if (lowerName.includes('tri-color') || lowerName.includes('tri-colour') || lowerName.includes('tricolor')) {
            return 'tri-color';
        }

        // Check for individual colors (order matters - check compound names first)
        const colorWords = [
            'photo black', 'matte black',
            'light cyan', 'light magenta',
            'photo cyan', 'photo magenta',
            'light gray', 'light grey',
            'black', 'cyan', 'magenta',
            'yellow', 'red', 'blue', 'green', 'gray', 'grey'
        ];
        for (const color of colorWords) {
            if (lowerName.includes(color)) {
                return color;
            }
        }

        return null;
    },

    // Canonical color options for admin product editing.
    // Values match the PascalCase strings the backend stores in `products.color`.
    // ALPHABETICAL BY LABEL — that is what the admin dropdown renders, and it is
    // the ONLY order any caller gets, because the sort is applied to the list
    // itself (see the .sort() below the literal).
    //
    // It used to be grouped semantically (K → C → M → Y → packs → specialty) to
    // mirror ProductSort.COLOR_ORDER. That grouping only helps someone who
    // already knows the taxonomy: with 43 entries, finding "Violet" meant
    // scanning the whole list, and there is no reason an editor should have to
    // learn a rank order to pick a colour. Changed on the owner's instruction,
    // Aug 2026.
    //
    // **The storefront sort is unaffected.** `ProductSort.COLOR_ORDER` is
    // derived from COLOR_RANK, not from this list, so K→C→M→Y→specialty→packs
    // still governs the shop grid, PDP related rails and product cards. The
    // only other reader, `scripts/audit-colour-vocabulary.mjs`, tests
    // membership and never order.
    //
    // THE LITERAL BELOW STAYS GROUPED BY FAMILY on purpose — it is where the
    // vocabulary is documented (which blacks exist, which entries are finishes
    // rather than inks, which are dual-chamber singles). Read it for the
    // taxonomy; the sort decides what an editor sees.
    //
    // Single source of truth — admin dropdowns and the dropdown contract test
    // both bind to this list. Extending it requires no admin/UI change, and a
    // new entry lands in the right alphabetical place on its own.
    //
    // Tri-Colour vs CMY: 'CMY' is a 3-Pack of three *separate* cartridges
    // (rank 20 in ProductSort). 'Tri-Colour' is a SINGLE cartridge that
    // holds all three inks in one body (HP 22, HP 67 Tri-Colour, Canon
    // CL-541, etc.) and sits at rank 11 alongside other specialty singles.
    // The two are deliberately distinct dropdown entries — they have
    // different prices, different print yields, and different fitments.
    //
    // 'Colour' / 'Color' are DELIBERATELY ABSENT (Aug 2026, ERR-141). They
    // remain in `map` and COLOR_RANK so the rows still stored that way keep
    // rendering and sorting correctly — but offering them here is exactly how
    // 13 tri-colour singles came to be labelled with a value that says
    // nothing about how many cartridges you get. An unlisted stored value
    // renders as "Colour (legacy)" in the admin drawer, which is the nudge an
    // editor should get. `npm run audit:colours` reports the stragglers.
    OPTIONS: [
        { value: 'Black',         label: 'Black' },
        { value: 'Photo Black',   label: 'Photo Black' },
        { value: 'Matte Black',   label: 'Matte Black' },
        { value: 'Cyan',          label: 'Cyan' },
        { value: 'Photo Cyan',    label: 'Photo Cyan' },
        { value: 'Light Cyan',    label: 'Light Cyan' },
        { value: 'Magenta',       label: 'Magenta' },
        { value: 'Photo Magenta', label: 'Photo Magenta' },
        { value: 'Light Magenta', label: 'Light Magenta' },
        { value: 'Yellow',        label: 'Yellow' },
        { value: 'CMY',           label: 'CMY (3-Pack — three separate cartridges)' },
        { value: 'KCMY',          label: 'KCMY (4-Pack — four separate cartridges)' },
        { value: 'CMYK',          label: 'CMYK (4-Pack — four separate cartridges)' },
        { value: 'Tri-Colour',    label: 'Tri-Colour (single cartridge with C/M/Y)' },
        { value: 'Photo',         label: 'Photo' },
        { value: 'Red',           label: 'Red' },
        { value: 'Chromatic Red', label: 'Chromatic Red' },
        { value: 'Blue',          label: 'Blue' },
        { value: 'Photo Blue',    label: 'Photo Blue' },
        { value: 'Green',         label: 'Green' },
        { value: 'Orange',        label: 'Orange' },
        { value: 'Violet',        label: 'Violet' },
        { value: 'Purple',        label: 'Purple' },
        { value: 'Vivid Magenta', label: 'Vivid Magenta' },
        { value: 'Vivid Light Magenta', label: 'Vivid Light Magenta' },
        { value: 'Light Black',   label: 'Light Black' },
        // British spelling is what production actually stores (33 rows as of
        // Aug 2026); the US spellings are kept so existing rows and the
        // pinned dropdown ordering stay valid, but labelled so an editor
        // never picks them by accident.
        { value: 'Grey',          label: 'Grey' },
        { value: 'Light Grey',    label: 'Light Grey' },
        { value: 'Photo Grey',    label: 'Photo Grey' },
        { value: 'Gray',          label: 'Gray (US spelling — prefer Grey)' },
        { value: 'Light Gray',    label: 'Light Gray (US spelling — prefer Light Grey)' },
        { value: 'White',         label: 'White' },
        // Finishes — coatings, not inks.
        { value: 'Clear',         label: 'Clear' },
        { value: 'Chroma Optimizer', label: 'Chroma Optimizer (finish, not an ink)' },
        { value: 'Gloss Enhancer',   label: 'Gloss Enhancer (finish, not an ink)' },
        { value: 'Gloss Optimiser',  label: 'Gloss Optimiser (finish, not an ink)' },
        // Dual-chamber / dual-label SINGLES — one cartridge, two inks.
        { value: 'Black/Red',     label: 'Black/Red' },
        { value: 'Blue/Green',    label: 'Blue/Green' },
        { value: 'Magenta/Yellow', label: 'Magenta/Yellow' },
        { value: 'Black/Colour',  label: 'Black/Colour (black + tri-colour set)' },
        { value: 'Value Pack',    label: 'Value Pack' },
        { value: 'Multipack',     label: 'Multipack' }
    // Sorted by the LABEL, because the label is what the editor reads — so
    // "CMY (3-Pack …)" files under C, not under whatever its value spells.
    //
    // Deliberately NOT localeCompare. With options its result depends on the
    // runtime's ICU data, so the same list can order differently under a
    // small-icu Node build or another browser locale — and a dropdown whose
    // order depends on where the code runs is not a sorted dropdown. An
    // uppercase code-unit comparison is total, stable and identical everywhere,
    // which also lets the contract test mirror it exactly.
    ].sort((a, b) => {
        const A = a.label.toUpperCase();
        const B = b.label.toUpperCase();
        return A < B ? -1 : A > B ? 1 : 0;
    }),

    // Multi-cartridge pack colors — the values the admin "Packs" filter matches.
    // Every entry MUST also exist in OPTIONS above (contract-tested): a value
    // that doesn't exactly match a stored products.color string silently
    // matches ZERO rows (the ERR-075 drum/paper failure mode).
    // 'Tri-Colour' is deliberately NOT here — it's ONE cartridge (see note above).
    //
    // 'CMYK' and 'Black/Colour' added Aug 2026 (ERR-141): all 5 live rows
    // carrying them are pack_type='value_pack' 4-packs (G702XLCMYK, G288CMYK,
    // G3YP09AACMYK, G932XLCMYK, G60BKCLRVP), so the admin Packs filter was
    // showing them as singles. ERR-075 cuts both ways — a pack colour MISSING
    // from this list hides real packs just as surely as a bogus value shows none.
    PACK_VALUES: ['CMY', 'KCMY', 'CMYK', 'Black/Colour', 'Value Pack', 'Multipack'],

    // Value-pack card ribbon label, from the stored colour code (owner,
    // 2026-10-15 — matches the pack names): CMY → "CMY-Pack", KCMY/CMYK/BCMY
    // → "KCMY-Pack" (B and K are the same black). Never from the name — a
    // "5-Pack" of KCMY plus a spare black is still a KCMY pack. Any other
    // colour ('Value Pack', 'Black/Colour', missing) says "Value pack".
    packLabel(product) {
        const code = String((product && product.color) || '').trim().toUpperCase();
        if (/^[BKCMY]+$/.test(code)) {
            const set = new Set(code.replace(/B/g, 'K'));
            const label = set.size === 4 ? 'KCMY' : (set.size === 3 && !set.has('K') ? 'CMY' : '');
            // U+2011 non-breaking hyphen: a plain one broke the label across
            // lines on the 96px phone thumbnail.
            if (label) return `${label}\u2011Pack`;
        }
        return 'Value pack';
    }
};

// Make ProductColors available globally (browser-only; Node test runs skip this).
if (typeof window !== 'undefined') window.ProductColors = ProductColors;


/**
 * TIMING UTILITIES
 * ================
 */

/**
 * Debounce function - delays execution until after wait period
 * @param {Function} func - Function to debounce
 * @param {number} wait - Wait time in milliseconds
 * @returns {Function}
 */
function debounce(func, wait = 300) {
    let timeout;
    return function executedFunction(...args) {
        const later = () => {
            clearTimeout(timeout);
            func(...args);
        };
        clearTimeout(timeout);
        timeout = setTimeout(later, wait);
    };
}


/**
 * URL BUILDERS
 * ============
 */

/**
 * Slugify a brand display name (e.g. "Fuji Xerox" → "fuji-xerox", "HP" → "hp").
 * Used by buildPrinterUrl to recover brand_slug when the payload only carries
 * a display-name string (saved-printer rows, trending-printer fallbacks).
 */
function slugifyBrand(value) {
    if (value == null) return '';
    return String(value)
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '');
}

if (typeof window !== 'undefined') {
    window.slugifyBrand = slugifyBrand;
}

/**
 * Build the canonical printer-page URL.
 *
 * Spec contract (docs: search-dropdown-routing.md, May 2026 + brand-canonical
 * audit, May-2026): `/shop?brand=<brand_slug>&printer_slug=<slug>` — ALWAYS
 * with brand. The bot-prerender middleware only rewrites to the SEO
 * prerender API when BOTH params are present. Anything else (e.g. legacy
 * `?printer=<slug>` or bare `?printer_slug=<slug>`) gets the empty SPA shell
 * from Googlebot, breaks the sitemap canonical, and creates duplicate-content
 * for the printer page.
 *
 * Brand-slug resolution ladder (any source is acceptable):
 *   1. printer.brand_slug              ← canonical /api responses
 *   2. printer.brand.slug              ← nested search-printers shape
 *   3. printer.printer_models.brand_slug  ← saved-printer join shape
 *   4. slugifyBrand(printer.brand_name) ← display-name fallback
 *   5. slugifyBrand(printer.brand) when typeof brand === 'string'
 *
 * Only when ALL five fail does `allowUnbranded` come into play. The unbranded
 * form is permitted only for user-click affordances behind auth (e.g. saved-
 * printer CTA on /account/printers, which is not in the search index) or
 * <button>-driven navigation (trending chips). Public, indexable <a> tags
 * MUST resolve to the branded form or hide the affordance.
 *
 * @param {Object|null} printer
 *   Printer-shaped object. Accepts any combination of:
 *     { slug, printer_slug, brand_slug, brand, brand_name, printer_models }
 *   where `brand` may be `{ slug }`, `{ name }`, or a display-name string.
 * @param {{ allowUnbranded?: boolean }} [opts]
 * @returns {string|null} Canonical URL or null when required fields are missing.
 */
/**
 * PrinterSlug — the ONE place that knows two printer URLs are the same printer.
 * ===========================================================================
 *
 * ERR-242. `printer_models` holds some physical printers under more than one
 * row, because the supplier feeds spell them differently. Each row used to
 * carry only its own slice of the cartridges, so one URL looked healthy and its
 * twin looked like an unsupported printer. The backend then unioned the link
 * sets — and THAT is what created the SEO problem: `sitemap-printers.xml`
 * selects on `product_compatibility!inner`, so the previously-empty twin used
 * to be excluded automatically. Now it has links, so it qualifies, and both
 * spellings are submitted to Google as separate pages with identical content.
 *
 * MEASURED, not read off a hand-off — the hand-off (`duplicate-printer-urls-FE-
 * handoff-sep2026.md`) was never delivered and the checklist that cited it said
 * 21 pairs. Derived instead from the live sitemap (4,088 URLs) on 2026-09-09:
 * FIFTEEN pairs, each verified against /api/products/printer/:slug as two
 * distinct printer_models rows returning IDENTICAL product sets.
 *
 * THE MATCHING RULE IS NARROW ON PURPOSE: same brand, and the slugs are equal
 * after stripping every non-alphanumeric character. Nothing fuzzier is safe.
 * Edit distance was tried and produced 17,686 "pairs" — `brother-dcp-130c` and
 * `brother-dcp-135c` are one character apart and are DIFFERENT PRINTERS. A
 * canonical between those two would actively destroy a working page. So the map
 * below is explicit and hand-checked, never computed at runtime.
 *
 * WINNER = the manufacturer's own spelling. That was the site owner's call, and
 * it is the SEO decision the backend explicitly left to us ("merging changes
 * URLs, which is an SEO decision rather than a data one, and it is yours").
 * `oki-ml182` is the one pair with independent corroboration: it is the only
 * twin the site's own printer picker lists. The two Fuji Xerox names were
 * checked against FUJIFILM's own support site, which spells them "DocuPrint
 * C1190 FS" and "DocuPrint CM505 da" — with the space.
 *
 * ONE COPY. ERR-187/192: a hardcoded brand array reached six copies in this
 * repo, one of them in CSS, and relocating a rule instead of sharing it left a
 * stale duplicate 2,400 lines down the same file. `tests/printer-slug-canonical-
 * sep2026.test.js` fails if a second copy of this table appears anywhere.
 *
 * THIS IS ONLY HALF THE FIX, and the half we own. Googlebot does not read the
 * SPA on these URLs: `middleware.js` prerenders them to the backend, and the
 * backend writes that page's <link rel="canonical"> — measured self-referential
 * on both twins. What this module buys is the other real signal: every INTERNAL
 * link the site emits now points at the winner. The prerender canonical and the
 * sitemap are the backend's, and are asked for in
 * printer-canonicals-backend-brief-sep2026.md.
 *
 * Accepting a loser slug keeps working, deliberately: both rows return the same
 * products, so this changes which URL we ADVERTISE, never what a visitor who
 * lands on one is shown.
 */
const PrinterSlug = {
    /** loser slug → winner slug. Lower-case both sides. */
    DUPLICATES: {
        // Brother HL-L3230CDW — "HLL-3230" is a feed typo.
        'brother-hll-3230cdw': 'brother-hl-l3230cdw',
        // Epson EcoTank — one word; "EC OTANK" is a mis-split.
        'epson-ec-otank-et-2850': 'epson-ecotank-et-2850',
        // Fuji Xerox ApeosPort — the `---` is a slug artefact of " - ".
        'fuji-xerox-apeosport---vii-c3321': 'fuji-xerox-apeosport-vii-c3321',
        'fuji-xerox-apeosport---vii-c4421': 'fuji-xerox-apeosport-vii-c4421',
        // Fuji Xerox DocuPrint C1190 FS / CM505 da — manufacturer uses the space.
        'fuji-xerox-docuprint-c1190fs': 'fuji-xerox-docuprint-c1190-fs',
        'fuji-xerox-docuprint-cm505da': 'fuji-xerox-docuprint-cm505-da',
        // HP LaserJet — one word.
        'hp-laser-jet-enterprise-m651': 'hp-laserjet-enterprise-m651',
        // HP Smart Tank — two words.
        'hp-smarttank-300': 'hp-smart-tank-300',
        'hp-smarttank-400': 'hp-smart-tank-400',
        'hp-smarttank-6000': 'hp-smart-tank-6000',
        'hp-smarttank-7000': 'hp-smart-tank-7000',
        'hp-smarttank-7300': 'hp-smart-tank-7300',
        'hp-smarttank-7600': 'hp-smart-tank-7600',
        // OKI MC362dn / ML182 — no space in the manufacturer's name.
        'oki-mc-362dn': 'oki-mc362dn',
        'oki-ml-182': 'oki-ml182',
        // ── THE 16TH PAIR WAS RETIRED, NOT RENAMED (ERR-249 addendum, 2026-09-20) ──
        //
        // `printronix-103.23.` → `printronix-103.23` used to sit here. It is gone
        // because the backend WITHDREW the request to add it: neither row was a
        // printer, so there was never a duplicate and there is no winner to
        // canonicalise to.
        //
        // Printronix builds line-matrix and dot-matrix industrial printers, which
        // take RIBBONS. `103.23` is the part number of Printronix's own ribbon —
        // it sits in our catalogue as "Printronix Compatible 103.23 FN Black
        // Printer Ribbon" — and both rows held nothing but 8 Epson 103 EcoTank INK
        // products, which had arrived by a BARE-NUMBER COLLISION: the cartridge's
        // `103` matched a printer row whose name IS the ribbon's part number.
        //
        // ⚠️ THE CHECK THAT PROVED THEY WERE TWINS WAS TRUE AND BESIDE THE POINT.
        // Identical compat-link counts on both sides is what we and the backend
        // both used as the twin test. They were twins because they were both wrong
        // in the SAME WAY. Three more rows of that shape confirmed the diagnosis —
        // `printronix-$100works` and `printronix-30-day` are supplier marketing
        // prose ("…30-day money back… $100…") parsed into `printer_models` as
        // machines, each carrying the same 8 Epson links.
        //
        // Closed 2026-09-16: 40 compat links suppressed, four junk rows
        // deactivated. `printronix-p300` stays ACTIVE — it is a real machine and
        // now holds only its two real ribbons. Verified live 2026-09-20 from this
        // repo, not taken from the hand-off:
        //
        //   GET /api/products/printer/printronix-103.23   → 404 NOT_FOUND
        //   GET /api/products/printer/printronix-103.23.  → 404 NOT_FOUND
        //   GET /api/products/printer/printronix-30-day   → 404 NOT_FOUND
        //   GET /api/products/printer/printronix-p300     → 200, no Epson ink
        //
        // (They were 400 VALIDATION_FAILED until the backend widened the printer
        // slug gate to admit `.` and `+`. Both codes land in the same place here:
        // shop-page.js's isBadPrinterSlug() treats VALIDATION_FAILED and NOT_FOUND
        // alike, so a visitor to either URL still meets the unsupported-printer
        // state rather than a blank page.)
        //
        // ***THE RULE THAT FOUND IT STAYS, AND IS STILL PINNED.*** Only this
        // INSTANCE is gone. A trailing full stop is still a data-entry artefact,
        // and the next feed row spelled that way must still group — the rule lives
        // in scripts/probe-printer-canonicals.mjs's `strip()` with its own positive
        // control, and tests/printer-slug-canonical-sep2026.test.js §5 asserts both
        // halves: that this pair is absent AND that the rule still merges.
        // Deleting the rule along with the row is the mistake this note exists to
        // prevent.
    },

    /**
     * The slug we advertise for this printer.
     *
     * IDENTITY for anything not in the table — which is 4,058 of the 4,088 live
     * printer URLs. A slug this map has never heard of is not a duplicate; it is
     * just a printer, and it must come back unchanged. Returns the input as-is
     * (not '') for a non-string, so a caller's own null-check still governs.
     */
    canonical(slug) {
        if (typeof slug !== 'string' || !slug) return slug;
        return this.DUPLICATES[slug.toLowerCase()] || slug;
    },

    /** True when `slug` is a spelling we have chosen to stop advertising. */
    isDuplicate(slug) {
        return typeof slug === 'string' && Object.prototype.hasOwnProperty.call(this.DUPLICATES, slug.toLowerCase());
    },
};

if (typeof window !== 'undefined') {
    window.PrinterSlug = PrinterSlug;
}


function buildPrinterUrl(printer, opts) {
    if (!printer || typeof printer !== 'object') return null;
    const rawSlug = printer.slug || printer.printer_slug
        || (printer.printer_models && printer.printer_models.slug)
        || '';
    if (!rawSlug) return null;
    // Every internal link the site emits points at the winning spelling
    // (ERR-242). Identity for the 4,058 slugs that are not duplicates.
    const slug = PrinterSlug.canonical(rawSlug);

    const nested = printer.printer_models || printer.printer || null;
    let brandSlug = printer.brand_slug
        || (printer.brand && typeof printer.brand === 'object' ? printer.brand.slug : null)
        || (nested && nested.brand_slug)
        || (nested && nested.brand && typeof nested.brand === 'object' ? nested.brand.slug : null)
        || '';

    if (!brandSlug) {
        // Display-name fallback. Saved-printer rows ship `brand` as a plain
        // string (e.g. "Brother"); slugify it so we still emit the canonical
        // branded URL.
        const brandName = printer.brand_name
            || (typeof printer.brand === 'string' ? printer.brand : null)
            || (printer.brand && typeof printer.brand === 'object' ? printer.brand.name : null)
            || (nested && nested.brand_name)
            || (nested && typeof nested.brand === 'string' ? nested.brand : null)
            || '';
        if (brandName) brandSlug = slugifyBrand(brandName);
    }

    if (brandSlug) {
        return `/shop?brand=${encodeURIComponent(brandSlug)}&printer_slug=${encodeURIComponent(slug)}`;
    }
    if (opts && opts.allowUnbranded) {
        return `/shop?printer_slug=${encodeURIComponent(slug)}`;
    }
    return null;
}

if (typeof window !== 'undefined') {
    window.buildPrinterUrl = buildPrinterUrl;
}


/**
 * STORAGE URL UTILITY
 * ===================
 */

/**
 * Resolve a Supabase Storage relative path to a full URL.
 * Routes through the backend image optimization API for WebP conversion,
 * resizing, and immutable caching. Falls back to direct Supabase URL
 * if Config.API_URL is not available.
 *
 * @param {string} path - Relative or absolute image path
 * @returns {string} Optimized image URL or placeholder
 */
function storageUrl(path) {
    if (!path) return '/assets/images/placeholder-product.svg';
    if (path.startsWith('/')) return path; // local asset
    // Route through image optimization API (WebP, cached, resized)
    return optimizedImageUrl(path, 400);
}

/**
 * Get the raw (non-optimized) Supabase Storage URL for an image.
 * Use this only when you need the original file (e.g. admin image management).
 *
 * @param {string} path - Relative or absolute image path
 * @returns {string} Direct Supabase Storage URL or placeholder
 */
function storageUrlRaw(path) {
    if (!path) return '/assets/images/placeholder-product.svg';
    if (path.startsWith('http')) return path;
    if (path.startsWith('/')) return path;
    const baseUrl = typeof Config !== 'undefined' ? Config.SUPABASE_URL : '';
    return `${baseUrl}/storage/v1/object/public/public-assets/${path}`;
}

/**
 * Route an image through the backend optimization API.
 * Returns a URL that serves the image as WebP at the requested width,
 * with immutable caching (1 year) and in-memory server cache.
 *
 * @param {string} path  - Relative Supabase path or full URL
 * @param {number} width - Target width in pixels (1-1200, default 400)
 * @param {string} format - "webp", "png", or "jpeg" (default "webp")
 * @returns {string} Optimized image URL via /api/images/optimize
 */
function optimizedImageUrl(path, width = 400, format = 'webp') {
    if (!path) return '/assets/images/placeholder-product.svg';
    if (path.startsWith('/')) return path; // local asset, skip
    const apiUrl = typeof Config !== 'undefined' ? Config.API_URL : '';
    const encoded = encodeURIComponent(path);
    return `${apiUrl}/api/images/optimize?url=${encoded}&w=${width}&format=${format}`;
}

/**
 * Generate an HTML srcset attribute value for responsive images.
 * Uses the backend image optimization API at multiple widths.
 *
 * @param {string} path   - Relative Supabase path or full URL
 * @param {number[]} widths - Array of widths (default [200, 400, 800])
 * @returns {string} srcset value, e.g. "url 200w, url 400w, url 800w"
 */
function imageSrcset(path, widths = [200, 400, 800]) {
    if (!path || path.startsWith('/')) return '';
    return widths
        .map(w => `${optimizedImageUrl(path, w)} ${w}w`)
        .join(', ');
}


/**
 * DEBUG LOGGER
 * ============
 * Conditional logger that only outputs in development (localhost).
 * Prevents information leakage in production.
 */
const DebugLog = {
    _isDev: typeof window !== 'undefined' && (
        window.location.hostname === 'localhost' ||
        window.location.hostname === '127.0.0.1'
    ),
    log(...args) { if (this._isDev) console.log(...args); },
    warn(...args) { if (this._isDev) console.warn(...args); },
    error(...args) { if (this._isDev) console.error(...args); },
    info(...args) { if (this._isDev) console.info(...args); }
};
if (typeof window !== 'undefined') window.DebugLog = DebugLog;


/**
 * ESCAPING SHORTCUTS
 * ==================
 * Safe wrappers around Security.escapeHtml / escapeAttr.
 * Falls back to identity if Security hasn't loaded (shouldn't happen in production).
 */
function esc(s) {
    return typeof Security !== 'undefined' ? Security.escapeHtml(s) : String(s);
}

function escAttr(s) {
    return typeof Security !== 'undefined' ? Security.escapeAttr(s) : String(s);
}


/**
 * Stub — admin role is no longer cached client-side (sessionStorage is user-controlled).
 * Backend re-verifies on every admin request. Always returns false.
 * @returns {boolean}
 */
function isCachedSuperAdmin() {
    return false;
}


/**
 * PRODUCTSORT
 * ===========
 * Shared catalog-sort contract. Frontend mirror of the backend's
 * `src/utils/productSort.js` so the storefront's secondary sort never
 * disturbs the backend's primary order.
 *
 * Canonical display order (May 2026 — sort-hierarchy-may2026.md):
 *
 *   Within a single (yieldTier, seriesBase) group:
 *
 *     0   Black   (K)              ─┐
 *     1   Cyan    (C)               │ standard singles
 *     2   Magenta (M)               │
 *     3   Yellow  (Y)              ─┘
 *     4   Photo Black   (PB)       ─┐
 *     5   Matte Black   (MB)        │
 *     6   Light Cyan    (LC)        │
 *     6.5 Photo Cyan    (PC)        │
 *     7   Light Magenta (LM)        │
 *     7.5 Photo Magenta (PM)        │ specialty singles
 *     8   Vivid Light Magenta (VLM) │
 *     9   Grey                      │
 *     10  Violet                    │
 *     11  Tri-Colour (single        │
 *         cartridge, e.g. HP 22)    │
 *     12  Red                       │
 *     13  Blue                      │
 *     14  Green                     │
 *     15  Orange                    │
 *     16  White                     │
 *     17  Black/Red (legacy)       ─┘
 *     19  Unknown single
 *     20  CMY 3-Pack               ─┐ packs
 *     21  KCMY 4-Pack / CMYK / BCMY ┘
 *
 * Sort key tuple: (accessoryTier, yieldTier, seriesBase, colorOrder, packRank, name)
 *
 *   - accessoryTier — cartridges (0) before paper/printers/accessories (3).
 *   - yieldTier     — std (0) → XL/HY (1) → XXL/SHY/XLL (2). HY ≡ XL.
 *   - seriesBase    — alphanumeric MPN family with yield + colour suffixes
 *                     stripped (`TN645`, `LC3317`, `BCI6`, `975A`).
 *   - colorOrder    — table above. Pack-name regex first to defend against
 *                     mislabeled feed rows (color="Black" on a KCMY pack).
 *   - packRank      — single (0) < value_pack (1) < multipack (2). Defends
 *                     against the rare colorOrder tie.
 *   - name          — final lexicographic tiebreaker.
 *
 * Why singles always rank below packs: customers shopping a series want to
 * evaluate every individual cartridge first, then decide whether the bundle
 * is worthwhile. The pre-May-2026 frontend collapsed every specialty colour
 * into the parent tier (Photo Black → K, Light Cyan → C), which inverted the
 * intended hierarchy on Epson 46S, Canon CLI42, and any printer with photo /
 * matte / light variants. The new table promotes packs to 20/21, leaving 4-17
 * for specialty singles so std → specialty → packs reads cleanly.
 *
 * Spec: readfirst/sort-hierarchy-may2026.md
 * Pinned by: tests/sort-hierarchy-may2026.test.js,
 *            tests/color-display-order.test.js,
 *            tests/code-yield-grouping-may2026.test.js
 */
const ProductSort = (function() {
    // ─── COLOR_RANK ─────────────────────────────────────────────────────
    //
    // The 22-position rank table. Source of truth for `colorOrder()`.
    //
    // All keys are lowercased canonical color strings or aliases. Float
    // ranks (e.g. 6.5 for Photo Cyan) are deliberate — they let new
    // colours slot between existing ranks without renumbering downstream
    // entries or breaking previously-pinned ordering invariants.
    const COLOR_RANK = Object.freeze({
        // Standard singles (0-3)
        'black': 0,
        'k':     0,
        'cyan':  1,
        'c':     1,
        'magenta': 2,
        'm':       2,
        'yellow':  3,
        'y':       3,

        // Specialty singles (4-17)
        'photo black':         4,
        'pb':                  4,
        'pgbk':                4,   // pigment black, often co-billed with photo black
        'matte black':         5,
        'mb':                  5,
        'mbk':                 5,
        'light black':         5.5,   // K-family, after matte black
        'lbk':                 5.5,
        'light cyan':          6,
        'lc':                  6,
        'photo cyan':          6.5,
        'pc':                  6.5,
        'light magenta':       7,
        'lm':                  7,
        'photo magenta':       7.5,
        'pm':                  7.5,
        'vivid magenta':       7.8,
        'vm':                  7.8,
        'vivid light magenta': 8,
        'vlm':                 8,
        'grey':                9,
        'gray':                9,
        'light grey':          9.3,
        'light gray':          9.3,
        'photo grey':          9.6,
        'photo gray':          9.6,
        'violet':             10,
        'purple':             10.5,
        'tri-colour':         11,
        'tri-color':          11,
        'tricolour':          11,
        'tricolor':           11,
        'colour':             11,   // single tri-colour cartridge label
        'color':              11,
        'red':                12,
        'r':                  12,
        'chromatic red':      12.5,
        'blue':               13,
        'b':                  13,
        'photo blue':         13.5,
        'green':              14,
        'g':                  14,
        'orange':             15,
        'o':                  15,
        'white':              16,
        'w':                  16,
        'black/red':          17,
        'black and red':      17,
        'blue/green':         17.2,   // dual-chamber singles join Black/Red
        'magenta/yellow':     17.4,
        // Finishes (18.x) — coatings, not inks. Last among singles but still
        // below RANK_UNKNOWN_SINGLE (19) so a genuinely unknown colour stays
        // distinguishable from a known finish, and below 20 so colorTier()
        // keeps bucketing them as SPECIALTY rather than as a pack.
        'clear':              18.0,
        'chroma optimizer':   18.2,
        'co':                 18.2,
        'gloss enhancer':     18.4,
        'gloss optimiser':    18.4,
        'gloss optimizer':    18.4,
        'photo':              18.6,   // generic "Photo", ahead of unknown

        // Pack ranks (20-21) — colorOrder values for canonical pack labels.
        // Pack-name regex still wins over these so a "Black" value pack
        // resolves correctly via PACK_NAME_REGEX.
        'cmy':       20,
        '3-pack':    20,
        '3 pack':    20,
        'kcmy':      21,
        'cmyk':      21,
        'bcmy':      21,
        '4-pack':    21,
        '4 pack':    21
    });

    // Unknown single — between specialty (4-17) and packs (20-21). A row
    // whose color string isn't in COLOR_RANK and isn't pack-shaped lands
    // here so it sits below known singles but above packs.
    const RANK_UNKNOWN_SINGLE = 19;

    // Pack-name fallback regex. Some supplier feeds ship value packs with
    // `color = "Black"` (the SKU's "primary" colour). Without this, a
    // "Brother Genuine LC3317 KCMY 4-Pack" with color="Black" would
    // inherit colorOrder=0 and rank ahead of the K single. We detect the
    // pack shape from the name FIRST, so colorOrder=21 even when color=Black.
    //
    // KCMY/CMYK/BCMY/4-pack/4 colour → 21
    // CMY/3-pack/3 colour            → 20
    // Order matters: KCMY pattern checked first because "CMY" is a strict
    // subset of "KCMY". The 4-token branch must short-circuit.
    const PACK_NAME_REGEX_4 = /\b(?:KCMY|CMYK|BCMY)\b|\b4\s*colou?r\b|\b4\s*-?\s*pack\b/i;
    const PACK_NAME_REGEX_3 = /\bCMY\b|\b3\s*colou?r\b|\b3\s*-?\s*pack\b/i;

    // Legacy COLOR_ORDER list — derived from COLOR_RANK keys, sorted by
    // their rank, with aliases deduped. Kept for back-compat with callers
    // that read `ProductSort.COLOR_ORDER` (older code referenced it for
    // membership checks). New code should use `colorOrder(product)`.
    const COLOR_ORDER = (() => {
        const seen = new Set();
        const list = [];
        for (const [name, rank] of Object.entries(COLOR_RANK)) {
            if (rank >= 20) continue;            // packs handled separately
            if (name.length <= 1 && rank === Math.floor(rank)) continue; // skip 1-letter aliases (k, c, m, y, r, b, g, o, w)
            if (seen.has(rank)) continue;
            seen.add(rank);
            list.push(name);
        }
        // Append CMY then KCMY at the end so legacy index-based callers
        // still see packs after singles.
        list.push('cmy', 'kcmy', 'cmyk', 'bcmy', '4-pack', '4 pack');
        return Object.freeze(list);
    })();

    // ─── BUCKET TIERS (legacy 8-tier view) ───────────────────────────────
    //
    // Kept so any caller still reading `ProductSort.TIERS` / `colorTier`
    // gets a coherent answer. Each tier is the broad family the colorOrder
    // rank lives in. Tests assert these specifically.
    const TIER_K = 0;            // Black/PB/MB and any black-derivative single
    const TIER_C = 1;            // Cyan only — strict standard
    const TIER_M = 2;            // Magenta only — strict standard
    const TIER_Y = 3;            // Yellow only — strict standard
    const TIER_CMY = 4;          // CMY 3-pack (and tri-colour single in legacy view)
    const TIER_KCMY = 5;         // KCMY/CMYK/BCMY 4-pack
    const TIER_SPECIALTY = 6;    // LC, LM, PC, PM, VLM, R, B, G, grays, etc.
    const TIER_UNKNOWN = 7;      // truly unknown / unrecognised

    // ─── yield + accessory + source ──────────────────────────────────────

    function yieldTier(product) {
        // The backend `yield_tier` when the row carries it; the FE detector
        // below only when it does not. (Until 2026-09-28 this returned the
        // STRONGER of the two — the history below is why, and why it ended.)
        //
        // The backend `yield_tier` ('STD'|'XL'|'XXL' from detectYieldTier) is
        // now emitted on every product-list endpoint AND, since Jul 2026, on
        // /api/products/:sku. Measured live across the full 3,910-product
        // catalogue: present on 3,910/3,910, and it agrees with the detector
        // below on 3,883. Of the 27 that differ, 11 have a STRONGER backend
        // value (it sees data we can't) — those keep the backend answer.
        //
        // The other 16 are backend STD over a name that plainly says high
        // yield, and the page counts confirm it:
        //   Lexmark 708H  Cyan 3,000pp  vs  708  Cyan 1,000pp   (also 808H)
        //   Lexmark 236H / 333H / C333HY0 packs
        //   Canon CART069H (+HK), CART055H, PG660XLHY
        // The detector already catches all 16 — `\d{2,}h\b` and
        // `CART\d{3,}H` below were written for exactly these. But this
        // function used to return the backend value unconditionally, so the
        // moment the backend started populating the field those 16 silently
        // collapsed into the standard-yield row beside cartridges holding a
        // third of the ink. A regression caused by a field arriving, not by
        // code changing.
        //
        // max() is one-directional and self-disabling: it can only ever RAISE
        // a tier, never lower one, so a correct backend value always survives;
        // and once detectYieldTier learns the trailing-H convention (BF-027)
        // both signals agree and this merge goes inert on its own. The earlier
        // note here said "do not work around here" — that was right while the
        // detector was the only signal and could be wrong on its own; it is
        // the wrong call now that we can cross-check the two and only ever
        // move in the direction both the name and the page count point.
        // ERR-134.
        //
        // BF-027 LANDED 2026-09-21 and the merge is NEARLY inert, not inert
        // (ERR-286). Re-measured 2026-09-25 over all 4,066 active products:
        // the backend sends yield_tier on every row and max() raises it on 3,
        // down from 16 — GPG660XLHYBK (the name says XLHY, 400pp), GC333HY0Y
        // (HY0, 2,500pp) and G288BXLCMY (the SKU says XL, the NAME says "STD"
        // — a data question, raised with the backend). Keep max() until that
        // count is 0; removing a fallback is a behaviour change (ERR-158).
        //
        // IT IS 0 — max() REMOVED 2026-09-28. The backend's 2026-09-25 answer
        // (backend-docs/inbox/fe-replies-round-backend-response-sep2026.md §2 e)
        // taught its detector glued `XLHY` and Lexmark `…H[KCMY]0` (46 rows moved,
        // none lost), and `npm run probe:bundle-response` §6 re-measured the
        // whole catalogue: 0 raised, net of ONE exemption. G288BXLCMY stays STD
        // ON PURPOSE: the supplier's "Epson 288 BXL CMY STD PACK" is a 288XL
        // black plus STANDARD C/M/Y — no single tier is true, and three of its
        // four cartridges are standard. max() read "BXL" and called the pack XL,
        // which is exactly the one thing it is not. So the merge was no longer
        // inert: it had become the only thing CONTRADICTING a deliberate answer.
        // The detector still stands alone for a row with no yield_tier.
        const yt = (product && product.yield_tier || '').toString().toUpperCase();
        const backendTier = yt === 'XXL' ? 2 : yt === 'XL' ? 1 : yt === 'STD' ? 0 : -1;

        // ---- FE detection (mirror of backend detectYieldTier) ----
        // The old fallback only read XL/XXL/HY as whole words, so it silently
        // missed digit-glued high-yield ("200HY", "220HYBK": no \b between 0 and
        // HY) and HP short-series letters ("975X"), merging two model codes onto
        // one row. We now read the name + sku, using `color` as a guard so a
        // trailing colour Y ("220Y" Yellow) is never mistaken for a yield marker.
        const n = (product && product.name || '').toLowerCase();
        const sku = (product && product.sku || '').toUpperCase();
        let detected = 0;
        // XXL / super-high-yield.
        if (n.includes('xxl') || n.includes('super high')
            || /\bxll\b/.test(n) || /\bshy\b/.test(n) || /\d{2,}xxhy/i.test(n)) {
            detected = 2;
        // XL / high-yield, incl. digit-glued HY/EHY ("200HY", "220HYBK"),
        // digit-glued single H ("220H", "CART069H"), and HP short-series X
        // ("975X"). None of these match a bare trailing colour Y.
        } else if (n.includes('xl') || n.includes('high yield') || /\bhy\b/.test(n)
            || /\d{2,}e?hy/i.test(n) || /\d{2,}h\b/i.test(n) || /\b\d{3,}x\b/i.test(n)) {
            detected = 1;
        } else if (/CART\d{3,}H(?=[A-Z]|-|$)/.test(sku) || /\d{2,}E?HY/.test(sku)) {
            detected = 1;
        }
        // NOTE (stopgap limit): HP short-series Y → XXL and Lexmark bare-letter
        // yields (503U/808S) are intentionally NOT detected here — the
        // trailing-Y/letter cases collide with colour/model data the FE can't
        // disambiguate. Those stay at whatever the backend says.
        //
        // The backend's answer when it gave one — in BOTH directions. With no
        // backend field, backendTier is -1 and the detector stands alone
        // exactly as it used to.
        return backendTier >= 0 ? backendTier : detected;
    }

    // accessoryTier: cartridges first (0), drums (1), other consumable units —
    // belt / fuser / transfer / waste / maintenance / paper (2), printers /
    // everything else (3). Mirrors backend `accessoryTier`. Used both as the
    // lead sort key (sortByCatalogOrder) and — since Jun 2026 — as a within-
    // family sub-order so a model's toners and drums never interleave (OKI
    // MC853 listed Black-drum, Black-toner, Cyan-drum, … on the same row).
    //
    // The unit type is read from the NAME first, before the category check:
    // OKI / Brother routinely file a "Drum Unit" / "Fuser Unit" under
    // category 'toner', so a category-led test would wrongly tier them as
    // cartridges (0) and re-interleave them with the real toners.
    function accessoryTier(product) {
        if (!product) return 3;
        // `category` arrives as an object {name,slug} on the live API, not a
        // string — `String({...})` is "[object Object]", which silently broke
        // every cat=== check below (the name regex carried it). Normalise.
        const rawCat = product.category;
        const cat = (rawCat && typeof rawCat === 'object'
            ? (rawCat.slug || rawCat.name || '')
            : (rawCat || '')).toString().toLowerCase();
        const name = (product.name || '').toString().toLowerCase();
        if (/\bdrum\b/.test(name) || /\bdrum\b/.test(cat)) return 1;
        if (/\b(belt|fuser|transfer|waste|maintenance)\b/.test(name)
            || cat === 'paper' || /\bpaper\b/.test(name) || /\bmaintenance\b/.test(cat)) return 2;
        const isInkOrToner = cat === 'ink' || cat === 'toner'
            || /\b(ink|toner)\s+(cartridge|cartridges)\b/.test(name)
            || (/\bcartridge\b/.test(name) && !/\bprinter\b/.test(name));
        if (isInkOrToner) return 0;
        return 3;
    }

    // packRank: single (0) < value_pack (1) < multipack (2). Tiebreaker
    // when colorOrder collapses (e.g. two rows both resolve to 20 because
    // both pack-name-detect as CMY).
    function packRank(product) {
        const t = (product && product.pack_type || '').toString().toLowerCase();
        if (t === 'multipack') return 2;
        if (t === 'value_pack' || t === 'valuepack') return 1;
        return 0;
    }

    // Source-tier (genuine before compatible) is preserved for callers
    // that still rely on it; the backend now bakes this into
    // `accessoryTier` + family ordering, but internal compares keep it
    // available as a stable, documented helper.
    function sourceTier(product) {
        const s = (product && product.source || '').toString().toLowerCase();
        if (s === 'genuine') return 0;
        if (s === 'compatible') return 1;
        return 2;
    }

    // ─── color resolution ────────────────────────────────────────────────

    // Resolve the product's color string. Priority:
    //   1. product.color  (backend's canonical 'Black'/'Cyan'/'CMY'/'KCMY')
    //   2. ProductColors.detectFromName(product.name) — legacy rows missing color
    function resolveColorName(product) {
        if (!product) return '';
        const c = (product.color || '').toString().toLowerCase().trim();
        if (c) return c;
        if (typeof ProductColors !== 'undefined' && product.name) {
            const detected = ProductColors.detectFromName(product.name);
            if (detected) return detected.toLowerCase();
        }
        return '';
    }

    // colorOrder — the spec's primary sort key for a product within its
    // (accessoryTier, yieldTier, seriesBase) group. Pack-name regex wins
    // over the color field so mislabeled feed rows (KCMY pack with
    // color="Black") still sort as packs.
    function colorOrder(product) {
        if (!product) return RANK_UNKNOWN_SINGLE;
        const name = (product.name || '').toString();

        // Step 1 — pack-name regex first. A row whose NAME contains
        // KCMY/CMYK/BCMY/4-pack always ranks 21, regardless of color field.
        if (PACK_NAME_REGEX_4.test(name)) return 21;
        if (PACK_NAME_REGEX_3.test(name)) return 20;

        // Step 2 — pack_type override. A value_pack/multipack with no
        // pack-shape keyword in the name still sorts as a pack. Use the
        // color field to choose between CMY (20) and KCMY (21):
        //   - color in {cmy, color, colour, tri-color, tri-colour} → 20
        //   - everything else (including 'Black' on a misclassified pack) → 21
        const pType = packRank(product);
        if (pType >= 1) {
            const cn = resolveColorName(product);
            if (cn === 'cmy' || cn === 'color' || cn === 'colour'
                || cn === 'tri-color' || cn === 'tri-colour'
                || cn === 'tricolor' || cn === 'tricolour') return 20;
            return 21;
        }

        // Step 3 — color string lookup. Empty / unknown → RANK_UNKNOWN_SINGLE
        // so the row sits between specialty singles (≤17) and packs (≥20).
        const c = resolveColorName(product);
        if (!c) return RANK_UNKNOWN_SINGLE;
        if (Object.prototype.hasOwnProperty.call(COLOR_RANK, c)) {
            return COLOR_RANK[c];
        }
        return RANK_UNKNOWN_SINGLE;
    }

    // colorIndex — legacy alias kept for back-compat. Returns the rank
    // (or 999 for unknown), which preserves the prior semantics of
    // "missing color sorts last" if any caller still reads it.
    function colorIndex(product) {
        const r = colorOrder(product);
        return r === RANK_UNKNOWN_SINGLE ? 999 : r;
    }

    // colorTier — legacy 8-bucket classifier mapping the new rank back to
    // the broad K/C/M/Y/CMY/KCMY/specialty/unknown buckets. Used by older
    // surfaces and pinned tests; new callers should use `colorOrder()`
    // directly. The mapping reflects the *post-May-2026* rule that PB/MB,
    // LC/LM, PC/PM, VLM, grays, R, B, G, O, W, B/R all live in the
    // SPECIALTY bucket — they're singles that sort after Y but before
    // the multi-cartridge packs.
    function colorTier(product) {
        const rank = colorOrder(product);
        if (rank === 0) return TIER_K;
        if (rank === 1) return TIER_C;
        if (rank === 2) return TIER_M;
        if (rank === 3) return TIER_Y;
        if (rank === 20) return TIER_CMY;
        if (rank === 21) return TIER_KCMY;
        if (rank === RANK_UNKNOWN_SINGLE) return TIER_UNKNOWN;
        if (rank >= 4 && rank < 20) return TIER_SPECIALTY;
        return TIER_UNKNOWN;
    }

    // compareByYieldAndColor — within-a-family comparator. Walks the spec's
    // sort tuple from left to right but skips accessoryTier + seriesBase
    // because the caller has already grouped by family. Source tier is the
    // first split (genuine → compatible) so genuine cartridges always lead
    // the row; yield tier (std → HY → XXL) drives the row stack; colorOrder
    // gives K → C → M → Y → specialty → packs; packRank is the final
    // tiebreaker; name is the lexicographic guard.
    function compareByYieldAndColor(a, b) {
        const sa = sourceTier(a);
        const sb = sourceTier(b);
        if (sa !== sb) return sa - sb;
        const ya = yieldTier(a);
        const yb = yieldTier(b);
        if (ya !== yb) return ya - yb;
        const ca = colorOrder(a);
        const cb = colorOrder(b);
        if (ca !== cb) return ca - cb;
        const pa = packRank(a);
        const pb = packRank(b);
        if (pa !== pb) return pa - pb;
        const na = (a && a.name || '').toString();
        const nb = (b && b.name || '').toString();
        return na.localeCompare(nb);
    }

    // Extract a brand + base product code as the family key.
    // Handles real backend SKUs like `G-CAN-CART069HK-TNR-BK`, `GEN-PACK-CAN-CART069-CMY`,
    // `G-DYM-S0720690-LBL-BK`, `G-EPS-S41069-PPR`, etc. — these don't parse cleanly from
    // SKU suffixes, so we extract from the name which always contains the product code.
    //
    // The family key is yield-AGNOSTIC by design: XL/XXL/HY/H markers are stripped
    // so all three of `TN645BK`, `TN645XLBK`, `TN645XXLBK` collapse to `TN645`.
    // `yieldTier(p)` then provides the secondary ordering inside the family — this
    // is what lets `byCodeThenColor` group all yields of one base code together
    // and stack them std → XL → XXL on consecutive rows.
    //
    // e.g. "Canon Genuine CART069HK Toner Cartridge Black"   → B:CANON:CART069
    //      "Canon Genuine CART069 Value Pack CMY 3-Pack"     → B:CANON:CART069
    //      "Canon Genuine CART069H Value Pack KCMY 4-Pack"   → B:CANON:CART069
    //      "Brother Genuine TN645BK Toner Cartridge Black"   → B:BROTHER:TN645
    //      "Brother Genuine TN645XLBK Toner Cartridge Black" → B:BROTHER:TN645
    //      "Brother Genuine TN645XXLBK Toner Cartridge …"    → B:BROTHER:TN645
    function familyKey(product) {
        const name = (product.name || '').toUpperCase();
        const brand = (product.brand?.name || product.brand || '')
            .toString().toUpperCase().replace(/\s+/g, '');

        // PRIORITY 0: trust the backend when it ships a series code. The May
        // 2026 catalog overhaul (api-changes-may2026.md §2) added
        // `series_codes: string[]` to /api/shop responses; same code shipped
        // via the smart/by-printer endpoints in some payloads. Using the
        // backend value collapses families like Brother LC133 / LC139 / LC133
        // XL into one row even when the name regex below would fork them.
        // Prefer the SHORTEST series code so XL/HY tagged variants
        // ("LC139XL") still join the std row ("LC139") rather than starting a
        // new family — yieldTier(p) is what splits them inside the family.
        if (Array.isArray(product.series_codes) && product.series_codes.length) {
            const codes = product.series_codes
                .map(c => (c || '').toString().toUpperCase().replace(/\s+/g, ''))
                .filter(Boolean)
                .sort((a, b) => a.length - b.length || a.localeCompare(b));
            if (codes.length) {
                // Strip the yield suffix from the chosen base so std/XL/XXL all
                // resolve to the same family even if the backend included them
                // as separate codes.
                //
                // ONE YIELD VOCABULARY (Aug 2026). This used to carry its own
                // regex — /^([A-Z]+\d+)(XXL|XL|HY|H)([A-Z]*)$/ — a second,
                // subtly different grammar from SeriesCodes.YIELD_SUFFIX ~500
                // lines below in this same file. `[A-Z]+` required a letter
                // before the digits, so BARE-NUMERIC codes never collapsed:
                // '804XL' stayed '804XL' and '604XL' stayed '604XL' while
                // 'LC133XL' became 'LC133'. That forks HP 804 / Epson 604 rows
                // off their own std siblings whenever a payload carries the XL
                // code — which api.js::_enrichSeriesCodes emits for any product
                // shipped without backend series_codes.
                //
                // DO NOT "fix" this by widening to `[A-Z]*`. Measured over all
                // 1,350 distinct series_codes live on 2026-08-03, that widening
                // collapses ZERO codes correctly and MANGLES THREE — the `H`
                // branch eats a letter out of a bare-numeric body:
                // 34217HR→34217R, 64017HR→64017R, 64080HW→64080W (real Lexmark
                // SKUs). collapseYieldSuffix only strips X{1,3}L and was
                // zero-diff across all 1,350. See ERR-141.
                //
                // Reference SeriesCodes directly, NOT window.SeriesCodes: the
                // latter is undefined under require() and would silently
                // disable this in every unit test. Safe despite the const being
                // declared below — familyKey only ever runs at render/sort
                // time, long after module evaluation (same TDZ reasoning as the
                // CompatSource note further down).
                let base = codes[0];
                base = SeriesCodes.collapseYieldSuffix(base) || base;
                return (brand ? 'B:' + brand + ':' : '') + base;
            }
        }

        // First token shaped like a product code: letters + digits + optional
        // trailing letters. Suffix length up to 8 because real codes carry 5-char
        // tails like `XXLBK` (Brother TN645) and `XLCY`/`XLMG` etc.
        // Matches CART069, CART069HK, CART069H, S0720690, S41069, TN645XXLBK,
        // TN645XLBK, PG-40, etc.
        // Two-pass extraction:
        //   Pass 1 — `LETTERS DIGITS LETTERS?` (Brother TN645, Canon BCI6,
        //            Canon CART069, Epson T0731). LAST match wins so compatible
        //            names like "BCI3 BCI6 Cyan" pick BCI6 (the more specific /
        //            modern code), not BCI3.
        //   Pass 2 — bare-numeric (HP 975A, Epson 802). Only runs when pass 1
        //            finds nothing. FIRST match wins to avoid trailing page
        //            counts: "HP 975A Ink Cartridge Black (450 Pages)" picks
        //            975A, not 450.
        // Both passes use `\d+` so single-digit codes (Canon BCI6, BCI3, …)
        // resolve here instead of falling to the colour-stripped name fallback.
        //
        // PRINTER MODELS ARE NOT CARTRIDGE CODES (ERR-135). A compatible
        // cartridge's name ends with the devices it fits — "…Replacement for
        // Brother DCP-J1050DW MFC-J1010DW" — and because pass 1 is
        // LAST-match-wins, the token it picked was the trailing PRINTER, keying
        // the family to a device instead of a cartridge and silently forking or
        // merging families. Drop printer-shaped tokens before choosing.
        // This only ever runs when the backend shipped no `series_codes`;
        // PRIORITY 0 above already returned for everything else.
        // Reached via the window property, not the bare binding: `CompatSource`
        // is a `const` declared further down this same file, so a bare
        // `typeof CompatSource` would THROW (temporal dead zone) rather than
        // return 'undefined' if this ever ran mid-evaluation.
        const cs = (typeof window !== 'undefined' && window.CompatSource) || null;
        const isPrinterTok = cs ? (t) => cs.isPrinterModelToken(t) : () => false;
        const letterMatches = [...name.matchAll(/\b([A-Z]{1,6})(\d+)([A-Z]{0,8})\b/g)]
            .filter(mm => !isPrinterTok(mm[0]));
        let m;
        if (letterMatches.length > 0) {
            m = letterMatches[letterMatches.length - 1];
        } else {
            const numMatches = [...name.matchAll(/\b()(\d+)([A-Z]{0,8})\b/g)]
                .filter(mm => !isPrinterTok(mm[0]));
            if (numMatches.length > 0) m = numMatches[0];
        }
        let base;
        if (m) {
            const prefix = m[1];
            const digits = m[2];
            let suffix = m[3] || '';
            // Parse from the LEFT: yield prefix (XXL/XL/HY/H) comes first in
            // every real SKU we see, then color suffix. Strip yield by anchoring
            // to the START of the suffix so `XLC` parses as XL+C (correct) and
            // not as X+LC (Light Cyan, wrong). Longest-yield-first beats greedy
            // ambiguity (XXL must beat XL, HY must beat H).
            suffix = suffix.replace(/^(XXL|XL|HY|H)/, '');
            // Now strip color from the right. Multi-letter first so `BK` isn't
            // reduced to `B` (which would survive the single-letter pass).
            // PC = Photo Cyan, PM = Photo Magenta (Canon BCI6PC / BCI6PM).
            // CLR = Tri-Colour single (HP 804XLCLR) — must strip WHOLE here,
            // else the single-letter pass below strips only the trailing `R`
            // and leaves `...CL`, forking the tri-colour off its base family.
            // NOT `CL`: bare `CL` means Clear, a different cartridge.
            suffix = suffix.replace(/(BK|CY|MG|YL|PK|MK|LC|LM|GY|PC|PM|CLR)$/, '');
            suffix = suffix.replace(/(K|C|M|Y|R|G|B)$/, '');
            base = prefix + digits + suffix;
        } else {
            // Fallback: color-stripped, yield-stripped name
            base = name.toLowerCase()
                .replace(/\b(photo black|matte black|light cyan|light magenta|tri[- ]?colou?r|black|cyan|magenta|yellow|red|blue|green|gray|grey|cmyk|kcmy|bcmy|cmy|value pack|\d*[- ]?pack)\b/gi, '')
                .replace(/\b(xxl|xl|high yield|super high yield)\b/gi, '')
                .replace(/\s+/g, ' ')
                .trim();
        }
        return (brand ? 'B:' + brand + ':' : '') + base;
    }

    // seriesBase — alphanumeric MPN family with brand prefix stripped. The
    // spec's `seriesBase` corresponds to the family-key BASE without the
    // `B:BRAND:` prefix. We expose a thin alias for parity with the
    // backend's API; callers that need the brand-scoped key keep using
    // familyKey, which dedupes families across different brands.
    function seriesBase(product) {
        const key = familyKey(product) || '';
        const idx = key.indexOf(':');
        if (idx === -1) return key;
        // strip leading "B:BRAND:" → leave the bare base.
        const second = key.indexOf(':', idx + 1);
        return second === -1 ? key.slice(idx + 1) : key.slice(second + 1);
    }

    // Sort in place: yield tier → color order. Returns the same array.
    function byYieldAndColor(products) {
        return products.sort(compareByYieldAndColor);
    }

    // Stable sort by canonical colorOrder (the May 2026 22-rank table).
    // Returns a NEW array — callers don't have to defensively `[...products]`.
    //
    // Stability matters: products with the same colorOrder keep their
    // incoming relative order, which preserves the backend's
    // `(accessoryTier, yieldTier, seriesBase)` grouping within a rank.
    // The function is the storefront's secondary pass on top of the
    // backend's primary catalog sort.
    //
    // Array.prototype.sort is stable in V8 / SpiderMonkey / JavaScriptCore
    // (TC39 stable-sort guarantee since ES2019), so a single .sort() call
    // by colorOrder is sufficient — no decorate-sort-undecorate needed.
    function byColor(products) {
        if (!Array.isArray(products) || products.length < 2) {
            return Array.isArray(products) ? products.slice() : [];
        }
        return products.slice().sort((a, b) => colorOrder(a) - colorOrder(b));
    }

    // Stable composite sort: family code → yield tier → colorOrder → packRank.
    // Returns a NEW array. This is the May 2026 product-grid contract:
    //
    //   645   K, C, M, Y, [specialty…], CMY, KCMY    ← yield 0 (std)    row 1
    //   645XL K, C, M, Y, [specialty…], CMY, KCMY    ← yield 1 (XL/HY)  row 2
    //   645XXL K, C, M, Y, [specialty…], CMY, KCMY   ← yield 2 (XXL)    row 3
    //
    // Family order: cartridge families first, then drum-only families, then
    // belt/fuser/waste families — ranked by each family's MINIMUM accessoryTier
    // (so OKI MC853, which holds both toners and drums, ranks by its toners = 0
    // and is NOT sunk). Within an accessory tier, the incoming order is
    // preserved (first occurrence wins) so the backend's brand/relevance order
    // still drives which family appears first. This sinks scattered accessory
    // families (e.g. an HP "Fuser Kit 220V" or a Lexmark drum interleaved into a
    // /search merge) below the cartridges; it is a no-op on /shop, where the
    // backend already returns catalog order. Within a family, yield tier is
    // forced ascending (std → HY → XXL), then colorOrder, then packRank.
    //
    // Renderers pair this with `rowBreakIndices` to insert a flex-basis:100%
    // breaker so each (family, yield) group physically starts on a new row.
    //
    // Spec: readfirst/sort-hierarchy-may2026.md, readfirst/code-yield-grouping-may2026.md
    // Pinned by: tests/sort-hierarchy-may2026.test.js, tests/code-yield-grouping-may2026.test.js
    //
    // `opts.preferYield` (ERR-301, ad-clicks-to-orders §5): the yield tier the
    // visitor ASKED for — 1 for /shop?code=288XL, 2 for …XXL. Inside each
    // family that tier ranks first and the others keep their usual order, so
    // the family stays one block and the row breaks still fall on (family,
    // tier). Absent/null ⇒ the unchanged STD → XL → XXL order.
    function byCodeThenColor(products, opts) {
        const preferYield = opts && Number.isInteger(opts.preferYield) ? opts.preferYield : null;
        const yieldRank = (p) => {
            const t = yieldTier(p);
            return preferYield !== null && t === preferYield ? -1 : t;
        };
        if (!Array.isArray(products) || products.length < 2) {
            return Array.isArray(products) ? products.slice() : [];
        }
        // Capture each family's first-appearance index AND its minimum
        // accessoryTier across members. The family sort key is then
        // (familyMinAccessory, firstAppearance): accessory-only families sink
        // below cartridge families, but original order is otherwise preserved.
        const familyOrder = new Map();
        const familyMinAccessory = new Map();
        let nextRank = 0;
        for (const p of products) {
            const fk = familyKey(p);
            if (!familyOrder.has(fk)) {
                familyOrder.set(fk, nextRank++);
            }
            const at = accessoryTier(p);
            const prev = familyMinAccessory.get(fk);
            if (prev === undefined || at < prev) familyMinAccessory.set(fk, at);
        }
        const fRank = (p) => familyOrder.get(familyKey(p));
        const fAccessory = (p) => familyMinAccessory.get(familyKey(p));
        return products.slice().sort((a, b) => {
            const faa = fAccessory(a), fab = fAccessory(b);
            if (faa !== fab) return faa - fab;
            const fa = fRank(a), fb = fRank(b);
            if (fa !== fb) return fa - fb;
            // Within a family, the unit TYPE sub-orders before yield/colour:
            // all toners (0), then all drums (1), then belt/fuser/etc (2) — so
            // a model's drums and toners form distinct blocks instead of
            // interleaving by colour (OKI MC853 black-drum, black-toner, …).
            const aa = accessoryTier(a), ab = accessoryTier(b);
            if (aa !== ab) return aa - ab;
            const ya = yieldRank(a), yb = yieldRank(b);
            if (ya !== yb) return ya - yb;
            const ca = colorOrder(a), cb = colorOrder(b);
            if (ca !== cb) return ca - cb;
            return packRank(a) - packRank(b);
        });
    }

    // sortByCatalogOrder — frontend mirror of the backend's
    // `sortByCatalogOrder(products)`. Applies the full 6-tuple
    // (accessoryTier, yieldTier, seriesBase, colorOrder, packRank, name).
    // Returns a NEW array. Use this when the input list mixes families
    // and/or accessories and the caller wants a complete catalog-order
    // pass — e.g. a search-drilldown response that includes both ink
    // cartridges and an accessory or two.
    //
    // For per-family rendering on the storefront, prefer `byCodeThenColor`
    // which preserves the API's incoming family-appearance order.
    function sortByCatalogOrder(products) {
        if (!Array.isArray(products) || products.length < 2) {
            return Array.isArray(products) ? products.slice() : [];
        }
        return products.slice().sort((a, b) => {
            const aa = accessoryTier(a), ab = accessoryTier(b);
            if (aa !== ab) return aa - ab;
            const ya = yieldTier(a), yb = yieldTier(b);
            if (ya !== yb) return ya - yb;
            const sa = seriesBase(a), sb = seriesBase(b);
            const sCmp = sa.localeCompare(sb);
            if (sCmp !== 0) return sCmp;
            const ca = colorOrder(a), cb = colorOrder(b);
            if (ca !== cb) return ca - cb;
            const pa = packRank(a), pb = packRank(b);
            if (pa !== pb) return pa - pb;
            const na = (a && a.name || '').toString();
            const nb = (b && b.name || '').toString();
            return na.localeCompare(nb);
        });
    }

    // sortByRelevance — frontend mirror of the backend's
    // `sortByRelevance(products, scoreMap)`. Score wins across families;
    // within a family (same seriesBase + yieldTier) the colour/pack
    // hierarchy overrides score so per-row RPC variance can't invert
    // CMY/KCMY ordering. `scoreMap` keys can be sku / product_code / id.
    //
    // Used by /search?q=… payloads (smart endpoint already applies this
    // server-side; the FE pass is a no-op when the BE got it right).
    function sortByRelevance(products, scoreMap) {
        if (!Array.isArray(products) || products.length < 2) {
            return Array.isArray(products) ? products.slice() : [];
        }
        const keyOf = (p) => (p && (p.sku || p.product_code || p.code || p.id));
        const scoreOf = (p) => {
            const k = keyOf(p);
            return (scoreMap && k != null && scoreMap.has(k)) ? scoreMap.get(k) : 0;
        };
        return products.slice().sort((a, b) => {
            // Same family (seriesBase + yieldTier)? colour hierarchy wins.
            const sameFamily = seriesBase(a) === seriesBase(b)
                && yieldTier(a) === yieldTier(b);
            if (sameFamily) {
                const ca = colorOrder(a), cb = colorOrder(b);
                if (ca !== cb) return ca - cb;
                const pa = packRank(a), pb = packRank(b);
                if (pa !== pb) return pa - pb;
            }
            // Different families? Score dominates (descending).
            const ra = scoreOf(a), rb = scoreOf(b);
            if (ra !== rb) return rb - ra;
            // Score-tie fallback: full catalog order.
            const aa = accessoryTier(a), ab = accessoryTier(b);
            if (aa !== ab) return aa - ab;
            const ya = yieldTier(a), yb = yieldTier(b);
            if (ya !== yb) return ya - yb;
            const sa = seriesBase(a), sb = seriesBase(b);
            const sCmp = sa.localeCompare(sb);
            if (sCmp !== 0) return sCmp;
            const ca = colorOrder(a), cb = colorOrder(b);
            if (ca !== cb) return ca - cb;
            return packRank(a) - packRank(b);
        });
    }

    // Indices at which a row break should be inserted, given a list already
    // sorted by `byCodeThenColor`. A boundary fires when (familyKey, yieldTier)
    // changes AND both adjacent groups carry at least `opts.minGroupSize`
    // cards (default 2). The threshold avoids wasting vertical space on
    // boundaries between sparse (1-card) groups — e.g. Canon CL586 with one
    // std card + one XL card flows onto a single row instead of two rows of
    // one. Larger groups (TN645 std/XL/XXL × 6 cards each) still get their
    // break and render as the customer-expected "one row per yield-code".
    // The first item is never a boundary.
    //
    //   input  : [645-K, 645-C, 645-M, 645XL-K, 645XL-C, 645XXL-K]   (group sizes 3, 2, 1)
    //   output : [3]                       ← break before 645XL only
    //                                        (645XL → 645XXL skipped: 1<2)
    //
    // Returns [] for arrays of length < 2.
    function rowBreakIndices(sortedProducts, opts) {
        if (!Array.isArray(sortedProducts) || sortedProducts.length < 2) return [];
        const minGroupSize = (opts && Number.isFinite(opts.minGroupSize))
            ? opts.minGroupSize : 2;

        // Pass 1 — segment the sorted list into [{startIndex, key, size}, …].
        // Each segment is one (familyKey, accessoryTier, yieldTier) tuple, so a
        // family's toner block and drum block break onto separate rows (they
        // share familyKey + yieldTier but differ in accessoryTier).
        const segments = [];
        let prevKey = null;
        for (let i = 0; i < sortedProducts.length; i++) {
            const key = familyKey(sortedProducts[i])
                + '|' + accessoryTier(sortedProducts[i])
                + '|' + yieldTier(sortedProducts[i]);
            if (key !== prevKey) {
                segments.push({ startIndex: i, key, size: 1 });
                prevKey = key;
            } else {
                segments[segments.length - 1].size++;
            }
        }

        // Pass 2 — emit a break index only when both sides of the transition
        // meet the threshold, so lonely groups merge into the previous row.
        const out = [];
        for (let s = 1; s < segments.length; s++) {
            const prev = segments[s - 1];
            const curr = segments[s];
            if (prev.size >= minGroupSize && curr.size >= minGroupSize) {
                out.push(curr.startIndex);
            }
        }
        return out;
    }

    // Group products by family, order families by max member score (descending),
    // and within each family order by yield+color. `scoreMap` is a Map from
    // product id-or-sku → numeric score. Products with no score sort last.
    function groupByFamilyScored(products, scoreMap) {
        const families = new Map();
        for (const p of products) {
            const fkey = familyKey(p);
            if (!families.has(fkey)) families.set(fkey, []);
            families.get(fkey).push(p);
        }
        const keyOf = (p) => (p.sku || p.product_code || p.code || p.id);
        const scoreOf = (p) => {
            const k = keyOf(p);
            return (scoreMap && k != null && scoreMap.has(k)) ? scoreMap.get(k) : 0;
        };
        const familyList = [];
        for (const [, members] of families) {
            members.sort(compareByYieldAndColor);
            const topScore = members.reduce((m, p) => Math.max(m, scoreOf(p)), 0);
            familyList.push({ members, topScore });
        }
        familyList.sort((a, b) => b.topScore - a.topScore);
        const out = [];
        for (const f of familyList) out.push(...f.members);
        return out;
    }

    return {
        COLOR_RANK,
        COLOR_ORDER,
        RANK_UNKNOWN_SINGLE,
        PACK_NAME_REGEX_3,
        PACK_NAME_REGEX_4,
        TIERS: { K: TIER_K, C: TIER_C, M: TIER_M, Y: TIER_Y,
                 CMY: TIER_CMY, KCMY: TIER_KCMY,
                 SPECIALTY: TIER_SPECIALTY, UNKNOWN: TIER_UNKNOWN },
        accessoryTier,
        yieldTier,
        sourceTier,
        seriesBase,
        packRank,
        colorOrder,
        colorIndex,
        colorTier,
        resolveColorName,
        compareByYieldAndColor,
        familyKey,
        byYieldAndColor,
        byColor,
        byCodeThenColor,
        rowBreakIndices,
        groupByFamilyScored,
        sortByCatalogOrder,
        sortByRelevance
    };
})();

// Make ProductSort available globally so non-module callers can use byColor.
if (typeof window !== 'undefined') window.ProductSort = ProductSort;

// ─────────────────────────────────────────────────────────────────────────────
// ProductName — display-title normaliser.
//
// Backend genuine-cartridge / print-head `name` values embed a redundant compact
// code token, e.g.
//   "HP Genuine 70 130mlCY Ink Cartridge 70 130ml Cyan"
//                └─ compact ─┘              └── readable ──┘
// so "70 130ml" shows twice. clean() strips the compact token and re-emits the
// title "colour last" → "HP Genuine 70 130ml Ink Cartridge Cyan".
//
// GUARDED: only rewrites when the compact token genuinely repeats the readable
// half's leading (digit-bearing) code. Non-doubled names are returned verbatim —
// Gloss Enhancer ("…Ink Cartridge Gloss Enhancer"), compatible names
// ("Compatible … for HP 126A …"), Brother paper/labels, and already-clean names.
// This is a PURE DISPLAY helper: it never mutates the stored `name` used for the
// slug, identity, analytics or search-matching. Root cause is backend data —
// see readfirst/product-name-doubling-backend-handoff-jul2026.md.
// ─────────────────────────────────────────────────────────────────────────────
const ProductName = (function () {
    'use strict';

    const TYPE_RE = /\b(Ink Print Head|Ink Cartridge|Toner Cartridge|Print Head|Ink Tank|Toner)\b/i;
    const collapseWs = (s) => s.replace(/\s+/g, ' ').trim();

    // Trailing parentheticals on the readable half — the page-yield suffix
    // ("(600 pages)", "(30,000 pages)") and occasionally an OEM part number
    // before it ("… Colour (7FP20TA) (120 pages)"). One or more groups,
    // anchored to the end.
    const TRAILING_PARENS_RE = /(\s*\([^()]*\))+\s*$/;

    // Pack wording (owner, 2026-10-15): customers read "4-Pack" as four of the
    // same cartridge. 4-colour packs show "KCMY-Pack", 3-colour packs
    // "CMY-Pack"; the count and "Value Pack" words go. A bare "4-Pack" with no
    // colour token is rewritten ONLY when the stored colour code says KCMY/CMY;
    // every other pack (2-Pack, 5-Pack, Black/Colour) stays verbatim because
    // the display cannot know its contents. The backend renamed 826 stored
    // names on 2026-10-15, so this now changes only the owner-pending packs.
    const PACK4_RE = /\b(?:Value\s+Pack\s+)?(?:KCMY|CMYK|BCMY)\s+4\s*-?\s*Pack\b/gi;
    const PACK3_RE = /\b(?:Value\s+Pack\s+)?CMY\s+3\s*-?\s*Pack\b/gi;
    const BARE4_RE = /\b(?:Value\s+Pack\s+)?4\s*-?\s*Pack\b/i;
    const BARE3_RE = /\b(?:Value\s+Pack\s+)?3\s*-?\s*Pack\b/i;

    // A value pack whose colour code is the bare "Value Pack" has unknown
    // contents, and its stored count can be wrong: "HP 67 4-Pack" is black +
    // tri-colour, 2 cartridges (owner, 2026-10-16, ERR-357). No count beats a
    // wrong count, so "N-Pack" becomes "Value Pack". BRIDGE: the backend left
    // these for the owner to name (backend response 2026-10-17).
    const COUNT_PACK_RE = /\b(?:Value\s+Pack\s+)?\d+\s*-?\s*Pack\b/i;

    function packRename(title, product) {
        if (!title) return title;
        let out = title.replace(PACK4_RE, 'KCMY-Pack').replace(PACK3_RE, 'CMY-Pack');
        const code = String((product && product.color) || '').trim().toUpperCase();
        if (/^(KCMY|CMYK|BCMY)$/.test(code)) out = out.replace(BARE4_RE, 'KCMY-Pack');
        else if (code === 'CMY') out = out.replace(BARE3_RE, 'CMY-Pack');
        else if (code === 'VALUE PACK' && product.pack_type === 'value_pack') out = out.replace(COUNT_PACK_RE, 'Value Pack');
        return out;
    }

    // ── Descriptive title = backend `display_name` (ERR-359, 2026-10-18) ───
    // The backend composes the Smart Ink style title (ERR-341) and sends it as
    // `display_name` on every product response:
    //   "Brother LC432XL Compatible Ink Cartridges – 4 Colour Set BK, C, M, Y – High Yield"
    // Shown VERBATIM. A row the backend could not compose carries its stored
    // name instead — or, on /api/products/:sku only, the stored name minus its
    // "<Brand> Genuine" prefix ("74C0ZV0 Drum Unit …", brand lost). Both are a
    // SUFFIX of `name`, which a composed title never is, so a suffix means "not
    // composed" and the row keeps the legacy display (dedouble + packRename: the
    // HP DesignJet doubling and the 46 owner-pending packs, ERR-357).
    // ponytail: delete packRename once the owner names the 46 packs
    // (backend response 2026-10-17, "Pack names" ask 5).
    function composed(p) {
        const dn = p && typeof p.display_name === 'string' ? collapseWs(p.display_name) : '';
        if (!dn) return '';
        const name = collapseWs(String((p && p.name) || ''));
        return name.endsWith(dn) ? '' : dn;
    }

    function legacy(product) {
        return packRename(dedouble(product), product);
    }

    function clean(product) {
        return composed(product) || legacy(product);
    }

    function dedouble(product) {
        const raw = (product && product.name != null ? String(product.name) : '').trim();
        if (!raw) return raw;

        const tm = raw.match(TYPE_RE);
        if (!tm) return raw;                                   // no product-type phrase

        const type = tm[0];
        const before = raw.slice(0, tm.index).trim();          // "HP Genuine 70 130mlCY"
        let after = raw.slice(tm.index + type.length).trim();   // "70 130ml Cyan"
        if (!before || !after) return raw;

        // brandPrefix = "<Brand> Genuine" (or the leading brand word); compact = the rest.
        const gm = before.match(/^(.*?\bGenuine)\b/i);
        const brandPrefix = gm ? gm[1].trim() : (before.split(/\s+/)[0] || '');
        const compact = before.slice(brandPrefix.length).trim();
        if (!compact) return raw;                              // nothing redundant before the type

        // Doubling guard: the readable half must lead with the same digit-bearing
        // code that the compact token starts with (else it isn't a doubled name).
        const leadCode = after.split(/\s+/)[0] || '';
        if (!/\d/.test(leadCode)) return raw;
        if (!compact.toUpperCase().startsWith(leadCode.toUpperCase())) return raw;

        // Peel any trailing parenthetical BEFORE the colour split, then put it
        // back at the very end (Aug 2026, ERR-141). Most genuine names carry a
        // page-yield tail, so without this the colour is never "trailing" and
        // every one of them fell to the type-last fallback below, emitting
        // "Brother Genuine LC133 Black (600 pages) Ink Cartridge" — the type
        // phrase stranded after the page count. Measured over all 3,969 live
        // products: 1,947 titles improve, and every previously-pinned fixture
        // (which carry no parenthetical) is byte-identical.
        let parens = '';
        const pm = after.match(TRAILING_PARENS_RE);
        if (pm) {
            parens = pm[0].trim();
            after = after.slice(0, pm.index).trim();
        }
        if (!after) return raw;   // the readable half was ONLY a parenthetical

        // Split the trailing colour off the readable half so we can re-emit it last.
        const color = (product && product.color ? String(product.color) : '').trim();
        let codeVol = after;
        if (color) {
            const tail = new RegExp('\\s*' + color.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*$', 'i');
            if (tail.test(after)) codeVol = after.replace(tail, '').trim();
        }

        if (color && codeVol && codeVol !== after) {
            return collapseWs(`${brandPrefix} ${codeVol} ${type} ${color} ${parens}`);   // colour last
        }
        // Colour unknown / not trailing → drop only the compact token, keep readable order.
        return collapseWs(`${brandPrefix} ${after} ${type} ${parens}`);
    }

    // ─────────────────────────────────────────────────────────────────────
    // compatModel — sanitise a single printer-compatibility label before it is
    // rendered. Some backend compatibility rows are corrupted, e.g.
    //   "Brother Brother HL-2130"  (doubled brand)
    //   "OKI 5%"                   (ISO yield-coverage token leaked in)
    //   "OKI 100 (3 PAGES"         (page-yield fragment leaked in)
    // Merchant Center reads these as inaccurate product data. This is a PURE
    // DISPLAY guard — it never mutates stored data; the root-cause records are
    // flagged for backend repair by scripts/audit-merchant-center-readiness.mjs.
    // ─────────────────────────────────────────────────────────────────────
    function compatModel(label, brand) {
        let s = (label == null ? '' : String(label)).replace(/\s+/g, ' ').trim();
        if (!s) return '';

        // Drop yield / coverage artifacts: "5%", "(650", "PAGES", "pages)".
        s = s.split(' ').filter(function (tok) {
            if (/^\(?\d+(\.\d+)?%\)?$/.test(tok)) return false;   // pure percentage
            if (/pages?/i.test(tok)) return false;                // page-yield word
            return true;
        }).join(' ');

        // Remove orphaned bracket fragments left behind by a dropped "(N PAGES)".
        s = s.replace(/\(\s*\d*\s*\)?/g, ' ').replace(/[()]/g, ' ');

        // Collapse a leading printer brand that duplicates the group brand.
        var b = (brand == null ? '' : String(brand)).trim();
        if (b) {
            var esc = b.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            s = s.replace(new RegExp('^(' + esc + ')\\s+\\1\\b', 'i'), '$1');
        }

        // Collapse any immediate repeated word ("HP HP", "OKI OKI"), repeatedly.
        var prev;
        do { prev = s; s = s.replace(/\b([A-Za-z][\w&.-]*)\s+\1\b/gi, '$1'); } while (s !== prev);

        return s.replace(/\s+/g, ' ').trim();
    }

    return { clean, legacy, composed, compatModel };
})();
if (typeof window !== 'undefined') window.ProductName = ProductName;

// ─────────────────────────────────────────────────────────────────────────────
// SeriesCodes — yield-suffix collapse for the /shop chip drilldown.
//
// One series, one chip. Yield variants (XL, XXL, XXXL) are the same family at
// a different page count — they MUST share a chip. Without collapsing, the
// /shop?brand=epson&category=ink grid splits "604 / 604XL", "676 / 676XL",
// "212 / 212XL" etc. across separate tiles, doubling the customer's hunt.
//
// Live evidence (2026-05-10):
//   /api/shop?brand=epson&category=ink — backend ships 604, 200, 212, 220,
//   252, 273, 676 with no XL variant; the compat-recovery sidecar in
//   api.js (see catalog-defects-may2026.md §6; retired 2026-10-26) injected
//   '200XL'/'604XL'/etc. chips because compat products in the catalog ship
//   `series_codes: ['604XL']` from the canonical extractor. The backend's own
//   series list can carry the same split, so the collapse on render stays.
//
// Suffixes that ARE yield (collapsed):
//   X{1,3}L   → 200XL → 200, 812XXL → 812, T312XL → T312, LC133XL → LC133.
//
// Suffixes that are NOT yield (preserved):
//   N (Epson regional code, 73N/81N), S (46S), ML (26ML / 80ML), HY/H
//   (Brother high-yield carries an XL alias and ships under that name; never
//   bare H today — re-evaluate when /api/shop adds bare H suffix).
// ─────────────────────────────────────────────────────────────────────────────
const SeriesCodes = (function () {
    'use strict';

    // ^([A-Z]*\d+)(X{1,3}L)$ — anchor whole string so partial codes like
    // "604XLBK" (a SKU body) do NOT match (we only collapse already-extracted
    // canonical codes, never raw SKUs). Letters-then-digits prefix covers
    // 200/604/812 (Epson bare-numeric), T312/T200 (Epson T-series), LC133
    // (Brother LC), PGI645 (Canon PGI), CART069 (Canon toner).
    const YIELD_SUFFIX = /^([A-Z]*\d+)(X{1,3}L)$/;

    function normalize(code) {
        if (code == null) return '';
        return String(code).trim().toUpperCase().replace(/[\s-]/g, '');
    }

    /**
     * Collapse the yield suffix on a single series code.
     *
     * @param {string} code - canonical series code (post-normalizeCode, not raw SKU).
     * @returns {string} collapsed code, or '' on falsy input.
     */
    function collapseYieldSuffix(code) {
        const upper = normalize(code);
        if (!upper) return '';
        return upper.replace(YIELD_SUFFIX, '$1');
    }

    /**
     * Returns true when the code carries a yield suffix that would collapse.
     */
    function hasYieldSuffix(code) {
        const upper = normalize(code);
        return !!upper && YIELD_SUFFIX.test(upper);
    }

    /**
     * Collapse a list of series codes: dedupe + drop yield suffixes.
     *
     * @param {string[]} list
     * @returns {string[]} collapsed unique codes, in first-seen order.
     */
    function collapseList(list) {
        if (!Array.isArray(list)) return [];
        const out = [];
        const seen = new Set();
        for (const c of list) {
            const collapsed = collapseYieldSuffix(c);
            if (!collapsed || seen.has(collapsed)) continue;
            seen.add(collapsed);
            out.push(collapsed);
        }
        return out;
    }

    /**
     * Merge a chip list by collapsed base code. Each input chip is shaped
     * `{ code, count, products?, ... }` (matching what /api/shop ships and
     * what shop-page.js::extractProductCodes builds locally).
     *
     * Output preserves first-seen entry order. Each consolidated chip carries
     * `aliases` — the raw codes that collapsed into it — so the click handler
     * can fan out to every yield variant when filtering by code.
     *
     * Counts sum across collapsed siblings (200 count=16 + 200XL count=4 → 20).
     * Per-chip `products` arrays are concatenated and de-duped by id/sku so
     * the legacy code path (extractProductCodes) keeps drilldown working.
     *
     * @param {Array<{code:string,count?:number,products?:any[]}>} chips
     * @returns {Array<{code:string,count:number,aliases:string[],products?:any[]}>}
     */
    function collapseChipList(chips) {
        if (!Array.isArray(chips)) return [];
        const byBase = new Map();
        const order = [];
        for (const chip of chips) {
            if (!chip || !chip.code) continue;
            const base = collapseYieldSuffix(chip.code);
            if (!base) continue;
            if (!byBase.has(base)) {
                const entry = {
                    code: base,
                    count: 0,
                    aliases: [],
                    _seenAliases: new Set()
                };
                if (Array.isArray(chip.products)) {
                    entry.products = [];
                    entry._seenProducts = new Set();
                }
                byBase.set(base, entry);
                order.push(base);
            }
            const entry = byBase.get(base);
            // Track every raw code that collapsed into this base so click
            // handlers can fan out to each (the backend filters /api/shop?code=X
            // by exact match in series_codes, so we must request 604 AND 604XL
            // to get every product the consolidated chip implies).
            const rawUpper = String(chip.code).trim().toUpperCase().replace(/[\s-]/g, '');
            if (rawUpper && !entry._seenAliases.has(rawUpper)) {
                entry._seenAliases.add(rawUpper);
                entry.aliases.push(rawUpper);
            }
            entry.count += Number(chip.count) || 0;
            if (entry.products && Array.isArray(chip.products)) {
                for (const p of chip.products) {
                    const key = (p && (p.id || p.sku)) || null;
                    if (key == null || entry._seenProducts.has(key)) continue;
                    entry._seenProducts.add(key);
                    entry.products.push(p);
                }
            }
        }
        // Strip private bookkeeping; preserve aliases (used by loadProducts
        // fan-out) and products (legacy path).
        return order.map(base => {
            const e = byBase.get(base);
            const out = { code: e.code, count: e.count, aliases: e.aliases };
            if (e.products) out.products = e.products;
            return out;
        });
    }

    /**
     * Split a merged pair chip into its halves. The backend labels a
     * black+colour pair as one chip ("PG510/CL511") but files each product
     * under its own single code, so callers need both halves to reconcile.
     *
     * @param {string} code
     * @returns {string[]} halves, or [] when the code carries no '/'.
     */
    function pairHalves(code) {
        const upper = normalize(code);
        if (!upper || upper.indexOf('/') === -1) return [];
        return upper.split('/').map(s => s.trim()).filter(Boolean);
    }

    /**
     * Un-truncate a series code the backend's extractor cut short, using the
     * product's SKU as the source of truth.
     *
     * The backend caps Canon's bare-`CL` prefix at two digits, so CL511 and
     * CL513 both land as "CL51" and CL641/CL646 both land as "CL64" — which
     * strands the colour half of every PGxxx/CLxxx pair chip and jams two
     * unrelated series into one tile.
     *
     * Deliberately self-disabling: the SKU code only wins when it *strictly
     * extends* the backend code with extra digits (CL51 → CL511). Once the
     * backend emits CL511 itself the derived code merely equals it, nothing
     * is overridden, and this becomes a no-op. Genuine two-digit codes
     * (CL38, CL41) are never touched because their SKUs yield no longer code.
     *
     * @param {string} sku
     * @param {string} backendCode - the code the backend extracted.
     * @returns {string} the repaired code, or `backendCode` unchanged.
     */
    function trueCodeFromSku(sku, backendCode) {
        const base = normalize(backendCode);
        const skuUpper = normalize(sku);
        if (!base || !skuUpper) return base;

        // Drop the leading genuine/compatible marker (GCL511, CCL513CLR).
        const body = skuUpper.replace(/^[GC]/, '');
        const match = body.match(/^([A-Z]+\d+)/);
        if (!match) return base;

        const derived = match[1];
        if (derived === base || !derived.startsWith(base)) return base;
        // Only extra *digits* count as truncation — a letter tail (a colour or
        // yield marker) is not a longer code.
        return /^\d+$/.test(derived.slice(base.length)) ? derived : base;
    }

    return {
        // Case/whitespace canonicalisation ONLY — no grammar, no rejection.
        //
        // Exported for ERR-216. `series_codes` is backend-canonical and must be
        // taken as given; the only legitimate client-side operation on it is to
        // put two spellings of the same string into the same case. Anything that
        // can return null for a value the backend actually emitted is a second
        // vocabulary, and a second vocabulary drifts (ERR-157, ERR-162).
        normalize,
        collapseYieldSuffix,
        hasYieldSuffix,
        collapseList,
        collapseChipList,
        pairHalves,
        trueCodeFromSku,
        YIELD_SUFFIX_PATTERN: YIELD_SUFFIX
    };
})();

if (typeof window !== 'undefined') window.SeriesCodes = SeriesCodes;

// ---------------------------------------------------------------------------
// SEARCH MATCH — one "did you mean" vocabulary, for every surface (ERR-226)
//
// THE QUESTION THIS MODULE ANSWERS, AND WHY IT HAS EXACTLY ONE HOME
//
// `/api/search/smart` returns `did_you_mean` (and `corrected_from`) alongside
// `products[]`. Sometimes the correction contradicts the results: the customer
// typed something the catalogue literally contains, and the endpoint offered to
// swap it anyway. q=511 became "Lexmark MX 511"; q=lc offered "LC3333KCMY …
// 4-Pack" while the LC3333 cards were already on screen.
//
// The rule for that is: if a returned row LITERALLY contains what was typed,
// the search was honoured — do not claim to have corrected it.
//
// That rule lived as a private function inside shop-page.js, which loads on
// exactly ONE page (html/shop.html). The header typeahead runs `search.js` on
// THIRTY-FOUR pages and had no such rule at all, so on the same response
// envelope the dropdown said "Did you mean LC3333KCMY?" while the results page
// suppressed that exact banner. One rule, two surfaces, two answers (ERR-226).
//
// It lives HERE because `utils.js` is loaded on 41 pages — a strict superset of
// search.js's 34, verified by test. Reaching it through
// `window._searchParityHelpers?.x ? … : fallback` would have run the fallback on
// 33 of 34 pages, which is ERR-167 exactly: when the fallback is the only branch
// that ever runs, the guard IS the bug.
//
// LOAD-ORDER NOTE: in html/shop.html every script is `defer`, so they execute in
// document order and shop-page.js runs BEFORE utils.js. Nothing may reference
// `SearchMatch` at IIFE-evaluation time — only from inside a function, at call
// time. shop-page.js's `window._searchParityHelpers` therefore re-exports these
// through wrappers, never by capturing the reference.
//
// Pinned by tests/search-value-pack-ranking-sep2026.test.js and
// tests/search-results-parity-may2026.test.js.
// ---------------------------------------------------------------------------
const SearchMatch = (function () {
    'use strict';

    // Lowercase + strip every non-alphanumeric char so "CT-351101", "CL511"
    // and "165.11" all compare on their bare token. Pure (no external refs).
    function normalizeForMatch(s) {
        return String(s == null ? '' : s).toLowerCase().replace(/[^a-z0-9]+/g, '');
    }

    // True when `product` literally contains what the user typed — the same
    // notion of "match" the dropdown uses. Single-token queries must appear
    // as a contiguous substring of name+sku; multi-token queries must have
    // every token (length >= 2) present somewhere. This is the gate that
    // separates a genuine typo ("cannon" — no literal hit anywhere in the
    // catalog) from a mis-autocorrected valid query ("511" — hits CL511).
    function productMatchesQuery(product, query) {
        if (!product) return false;
        const q = normalizeForMatch(query);
        if (!q) return false;
        const hay = normalizeForMatch((product.name || '') + ' ' + (product.sku || ''));
        if (!hay) return false;
        if (hay.includes(q)) return true;
        const tokens = String(query == null ? '' : query)
            .toLowerCase().split(/[^a-z0-9]+/).filter(t => t.length >= 2);
        if (tokens.length > 1) return tokens.every(t => hay.includes(t));
        return false;
    }

    // Should a "did you mean" correction be shown at all, given the rows that
    // came back with it?
    //
    // FALSE when any returned row literally matches the raw query — the search
    // was honoured, so a correction banner would contradict what is on screen.
    // TRUE otherwise, including for brand/term suggestions ("Canon" for
    // "cannon"), which name no product and are the case the feature exists for.
    //
    // Deliberately does NOT consider `matched_printer`. That gate is a call-site
    // concern and the two surfaces apply it differently — the dropdown's
    // zero-results branch shows a suggestion even when a printer matched but its
    // URL could not be built. Folding it in here would have silently changed
    // that branch. One question, one function.
    //
    // Measured live 2026-09-07 (both directions — a suppression check that only
    // tests suppression passes for the wrong reason, ERR-181/183):
    //   q=lc     rows match  -> suppressed
    //   q=tn     rows match  -> suppressed
    //   q=cannon no match    -> shown ("Canon")
    //   q=brothr no match    -> shown ("Brother")
    //   q=epsn   no match    -> shown ("Epson")
    function shouldShowCorrection(suggestion, products, query) {
        if (!suggestion) return false;
        // No rows to contradict it (a genuine zero-result search) — show it.
        if (!Array.isArray(products) || !products.length) return true;
        return !products.some(p => productMatchesQuery(p, query));
    }

    return { normalizeForMatch, productMatchesQuery, shouldShowCorrection };
})();

if (typeof window !== 'undefined') window.SearchMatch = SearchMatch;

// ---------------------------------------------------------------------------
// BRAND SOURCE — genuine vs compatible, one vocabulary (ERR-157)
//
// NOT THE SAME THING AS `CompatSource` BELOW. Read this before using either.
//
//   BrandSource  — is this PRODUCT an OEM cartridge or a third-party one?
//                  Answers 'genuine' | 'compatible' | null. Backend field:
//                  `source` on the product row.
//   CompatSource — did this product/printer MATCH come from a trustworthy
//                  place, or did the frontend guess? Answers PROVEN |
//                  UNPROVEN. Backend table: `product_compatibility`.
//
// Two modules whose names both say "source" is a trap, so they live next to
// each other with this note rather than a file apart pretending to be unrelated.
//
// WHY THIS EXISTS
// ---------------
// Six surfaces classified genuine-vs-compatible with five different rules, and
// four of them ended in the same wrong place: `<proven compatible> ? COMPATIBLE
// : GENUINE`. That default is a claim we cannot back. It broke in production.
//
// The May 2026 catalog rename moved the word out of first position — live rows
// read "143ABK Compatible Toner Cartridge for HP 143A …" — so the leading-word
// fallback `/^compatible\b/i` returned false for every compatible cartridge in
// the catalogue, and the cart's binary default then printed **GENUINE** on
// them. It only bit server-loaded rows (the locally-added row carried
// `product_source` from the card), which is to say: it bit every cart, one
// reload after it was filled. The backend shipping `source` on the cart line
// (Aug 2026) is what makes the honest version possible.
//
// order-detail-page.js had the same default reached a worse way — an unanchored
// `(product_name || '').includes('compatible')`, which also says COMPATIBLE for
// a genuine cartridge whose name reads "compatible with DCP-J1050DW".
//
// THE RULE
// --------
//     THE FRONTEND NEVER INFERS BRAND SOURCE FROM A NAME.
//
// The backend pinned the same rule on their side (CLAUDE.md §4.2: every
// cart-items SELECT must keep projecting `source`). Ours is enforced by
// tests/cart-line-source-aug2026.test.js, which greps the whole of js/ for
// name-shaped inference and fails on a new one.
//
// UNKNOWN IS AN ANSWER, AND IT IS NOT "GENUINE"
// ---------------------------------------------
// `of()` returns null rather than picking a side, and `badgeHTML()` renders
// nothing for null. That is what the PDP has always done
// (product-detail-page.js: "we never assert a status we don't know") and what
// Merchant Center and the OEM-warranty claim rules require of us (ERR-063,
// ERR-078). A missing badge is a smaller failure than a false one, in both
// directions: calling a third-party cartridge "GENUINE" is a misrepresentation,
// and calling an OEM cartridge "COMPATIBLE" devalues it.
//
// The colour-tile gate asks a DIFFERENT question and keeps its own default:
// `isCompatible()` is false for unknown, so an unproven row falls through to
// the neutral placeholder rather than a coloured tile (the genuine-no-colour-
// tile invariant, ERR-143). Both defaults point away from an assertion; they
// just point in different directions because the two questions differ.
const BrandSource = (function () {
    const GENUINE = 'genuine';
    const COMPATIBLE = 'compatible';

    // Values the CART writes into a row's `source` slot for its own bookkeeping.
    // `cartItemKey()` builds "<subsystem>:<sku>" composite keys out of this, so
    // the field is a namespace there, NOT a brand source — and a server cart
    // line carries the brand source in the sibling `source` one level up. Any
    // row whose `source` is one of these is telling us which subsystem added it
    // and nothing at all about the manufacturer.
    const CART_NAMESPACE_SENTINELS = ['core', 'cross-sell'];

    function normalise(value) {
        const v = String(value == null ? '' : value).trim().toLowerCase();
        if (v === GENUINE) return GENUINE;
        if (v === COMPATIBLE) return COMPATIBLE;
        return null;
    }

    /**
     * The product's brand source, or null when we cannot prove one.
     *
     * Reads, in order of trustworthiness:
     *   1. `product_source`  — the cart/favourites/checkout stored-row spelling,
     *                          captured at add time from the card's data
     *                          attribute and re-derived on every server reload.
     *   2. `product.source`  — a nested catalog object (an order line, a
     *                          favourite, a cart line handed over whole).
     *   3. `source`          — the catalog spelling, ignoring the cart's own
     *                          namespace sentinels.
     *   4. `is_genuine`      — /suggest's boolean, and ONLY when it really is a
     *                          boolean. `undefined` is not `false`; treating it
     *                          as false is how `is_genuine ? 'genuine' :
     *                          'compatible'` invented a source for rows that
     *                          carried neither field.
     *
     * @param {object|null} row  a product, cart line, favourite or order line
     * @returns {'genuine'|'compatible'|null}
     */
    function of(row) {
        if (!row || typeof row !== 'object') return null;

        const stored = normalise(row.product_source);
        if (stored) return stored;

        // The row's OWN source before its embedded product's (BF-040, backend
        // 2026-09-21 — ERR-286). On an order line `source` is the SALE-TIME
        // snapshot and `product.source` is today's catalogue value: the
        // snapshot stays right if a product is later re-sourced, so it wins,
        // and the product copy is the fallback — the only copy a pre-Sep-2026
        // receipt has (orders placed before Sep 2026 carry a null line source).
        // On every other row the two agree, and a cart line's `source` is the
        // 'core'/'cross-sell' namespace, which the sentinel check skips.
        const raw = row.source;
        if (raw != null && !CART_NAMESPACE_SENTINELS.includes(String(raw).toLowerCase())) {
            const direct = normalise(raw);
            if (direct) return direct;
        }

        const nested = row.product && typeof row.product === 'object'
            ? normalise(row.product.source)
            : null;
        if (nested) return nested;

        if (typeof row.is_genuine === 'boolean') return row.is_genuine ? GENUINE : COMPATIBLE;

        return null;
    }

    /** True only for a PROVEN compatible. Unknown ⇒ false — see the tile note above. */
    function isCompatible(row) {
        return of(row) === COMPATIBLE;
    }

    /**
     * True for a product that is its maker's own item, not a replacement for a
     * printer brand's part — today only POS receipt rolls (ERR-368, backend
     * receipt-rolls handoff 2026-10-23). The API still sends
     * `source: 'compatible'` on them (Augmento is the compatible supplier), so
     * `of()` is deliberately left alone: search keeps partitioning rows by it.
     * What this gates is the CARTRIDGE FRAMING — the source badge, the
     * compatible disclaimer, the colour-block "no photo" tile.
     */
    function isSourceless(row) {
        if (!row || typeof row !== 'object') return false;
        const type = row.product_type || (row.product && row.product.product_type);
        return type === 'receipt_roll';
    }

    /** True only for a PROVEN genuine. Unknown ⇒ false. */
    function isGenuine(row) {
        return of(row) === GENUINE;
    }

    /** True when we can prove either answer — i.e. when a badge may be rendered. */
    function isKnown(row) {
        return of(row) !== null;
    }

    /** 'GENUINE' | 'COMPATIBLE' | null. Null means "render nothing". */
    function label(row) {
        const s = of(row);
        return s ? s.toUpperCase() : null;
    }

    /**
     * The shared `.source-badge` pill, or '' when the source is unknown.
     *
     * Returning '' rather than a placeholder is the point: callers concatenate
     * this straight into a template, so an unknown source costs one empty
     * string and no layout. Every customer-facing genuine/compatible pill goes
     * through here so there is one place to audit the claim.
     *
     * Values are drawn from a closed set ('genuine'/'compatible'), never from
     * caller input, so there is nothing here to escape.
     *
     * @param {object|null} row
     * @param {string} [baseClass='source-badge']
     * @returns {string} HTML, possibly empty
     */
    function badgeHTML(row, baseClass) {
        const s = of(row);
        if (!s) return '';
        const cls = baseClass || 'source-badge';
        return `<span class="${cls} ${cls}--${s}">${s.toUpperCase()}</span>`;
    }

    /**
     * The GENUINE brand tile — what a genuine product shows when it has no
     * photo (ERR-301, ad-visitor-dropoff handoff §2 / ad-clicks-to-orders §8).
     *
     * 552 genuine images were pulled for manual review after September's
     * watermark problem (412 of them in stock, Epson 288 Black and the 288
     * KCMY pack among them), and they come back slowly. Until then a genuine
     * row with `image_url = null` showed the grey "No Image" box, which reads
     * as broken. The handoff said genuine PACKS already had this tile; they
     * did not (G288CMYK measured with the placeholder on 2026-10-02) — so
     * this is new, and it covers singles and packs alike.
     *
     * Rules, each one load-bearing:
     *   - GENUINE ONLY, by `of(row)` — an unknown source returns '' and the
     *     caller keeps its placeholder; NEVER inferred from a name (ERR-157).
     *   - NEUTRAL — text on a plain surface, never a colour swatch: a colour
     *     tile is the visual language of a COMPATIBLE cartridge, and painting
     *     one on a genuine row misrepresents the brand (ERR-143). The colour
     *     appears only as a word.
     *   - Every value is backend data (brand.name, series_codes[0],
     *     yield_tier, color; the SKU as the last resort), escaped through
     *     Security. Without Security loaded it returns '' rather than emit
     *     unescaped text — the caller's placeholder is the safe failure.
     *
     * @param {object|null} row  product / cart / order row
     * @param {{cls?: string, hidden?: boolean}} [opts]  extra class, e.g.
     *        'genuine-tile--sm'; `hidden` ships it behind a real <img> as that
     *        image's load-error fallback (see revealTile)
     * @returns {string} HTML, or '' when the row is not known-genuine
     */
    function tile(row, opts) {
        if (!isGenuine(row)) return '';
        if (typeof Security === 'undefined' || typeof Security.escapeHtml !== 'function') return '';
        const e = (v) => Security.escapeHtml(String(v));
        const p = (row && row.product && typeof row.product === 'object') ? row.product : row;
        const brandRaw = (p.brand && typeof p.brand === 'object') ? p.brand.name
            : (p.brand_name || p.brandName || (typeof p.brand === 'string' ? p.brand : ''));
        const brand = String(brandRaw || '').trim();
        const series = Array.isArray(p.series_codes) && p.series_codes[0] ? String(p.series_codes[0]).trim() : '';
        const tier = String(p.yield_tier || '').toUpperCase();
        const suffix = (tier === 'XL' || tier === 'XXL') && series && !series.toUpperCase().endsWith(tier) ? tier : '';
        const colour = String(p.color || '').trim();
        const code = series ? [series + suffix, colour].filter(Boolean).join(' ') : String(p.sku || '').trim();
        const label = [brand, 'Genuine', code].filter(Boolean).join(' ');
        const cls = opts && opts.cls ? ` ${String(opts.cls).replace(/[^a-z0-9_ -]/gi, '')}` : '';
        return `<div class="genuine-tile${cls}" role="img" aria-label="${Security.escapeAttr(label)}"${opts && opts.hidden ? ' hidden' : ''}>`
            + (brand ? `<span class="genuine-tile__brand">${e(brand)}</span>` : '')
            + `<span class="genuine-tile__label">Genuine</span>`
            + (code ? `<span class="genuine-tile__code">${e(code)}</span>` : '')
            + `</div>`;
    }

    /**
     * Load-error path: a genuine <img> that failed shows the hidden tile
     * rendered right after it (tile(row, {hidden:true})). Returns true when it
     * did, so every image error handler can try this before its placeholder.
     */
    function revealTile(img) {
        const next = img && img.nextElementSibling;
        if (!next || !next.classList || !next.classList.contains('genuine-tile')) return false;
        img.style.display = 'none';
        next.hidden = false;
        return true;
    }

    return {
        GENUINE,
        COMPATIBLE,
        CART_NAMESPACE_SENTINELS,
        of,
        isCompatible,
        isGenuine,
        isSourceless,
        isKnown,
        label,
        badgeHTML,
        tile,
        revealTile
    };
})();

if (typeof window !== 'undefined') window.BrandSource = BrandSource;

// Limited-unit sale (ERR-427): we hold a few units of our own that sell at a
// lower price, and every unit after them sells at the normal price. The backend
// sends `product.sale` only while such a sale runs. This is the ONE reader.
// Do not read `product.sale_price`: ribbon payloads use that key for their
// normal retail price.
const SaleOffer = (function () {
    /** @returns {{price:number, remaining:number, normal:number}|null} */
    function read(product) {
        const s = product && product.sale;
        if (!s || typeof s !== 'object') return null;
        const price = Number(s.price);
        const remaining = Math.floor(Number(s.remaining));
        const normal = Number(s.normal_price != null ? s.normal_price : product.retail_price);
        if (!(price > 0) || !(remaining >= 1) || !(normal > price)) return null;
        // A cached response can outlive the sale.
        if (s.ends_at && !(new Date(s.ends_at).getTime() > Date.now())) return null;
        return { price, remaining, normal };
    }

    /** Units a shopper can buy: supplier stock plus our own. null = unknown. */
    function stockOf(product) {
        const stock = product ? product.stock_quantity : null;
        if (stock == null) return stock;
        const offer = read(product);
        return offer ? Math.max(0, Number(stock)) + offer.remaining : stock;
    }

    /**
     * How `qty` units divide: ours at the sale price, the rest at the normal
     * unit price for that many (`unitAt(n)`: bulk or agreed price, from the
     * backend). null when the shopper pays less without the sale, which is when
     * the backend skips it too. Selection only: the cart total is the backend's.
     */
    function split(offer, qty, unitAt) {
        if (!offer || !(qty >= 1)) return null;
        const saleUnits = Math.min(qty, offer.remaining);
        const normalUnits = qty - saleUnits;
        const normalUnit = Number(unitAt(normalUnits || 1));
        const without = Number(unitAt(qty)) * qty;
        if (!(normalUnit > 0) || !(offer.price * saleUnits + normalUnit * normalUnits < without)) return null;
        return { saleUnits, normalUnits, normalUnit };
    }

    /** "On sale: 3 left at this price", for a card. */
    function leftLabel(offer) { return `On sale: ${offer.remaining} left at this price`; }

    return { read, stockOf, split, leftLabel };
})();
if (typeof window !== 'undefined') window.SaleOffer = SaleOffer;

// ---------------------------------------------------------------------------
// COMPATIBILITY PROVENANCE — one vocabulary (ERR-135)
//
// NOT `BrandSource` ABOVE. This module is about whether a product/printer MATCH
// is trustworthy; `BrandSource` is about whether a PRODUCT is OEM or
// third-party. Neither answers the other's question.
//
// A customer bought a cartridge that didn't fit their printer. The backend
// removed the bad `product_compatibility` rows, but an audit of the frontend
// found it was generating wrong-family "compatible" claims of its own, from
// data that never touched `product_compatibility`:
//
//   • /shop?printer_model=<text> fell through to a BRAND-NAME keyword search
//     and rendered up to 100 results under "Compatible Products for <printer>".
//     Measured: `?search=Brother&limit=100` → 100 products across 71 series
//     families (label tapes, drums, photo paper).
//   • A hardcoded printer→code table then ran `ilike('name', '%<code>%')`.
//     Measured: `%200%` → 141 products, because "(9,200 pages)" contains 200.
//   • The PDP borrowed a sibling's printer list when a product had none of its
//     own, picking the sibling by the same unbounded substring match.
//
// The rule this module exists to enforce, and the reason it is ONE module:
//
//     THE FRONTEND NEVER ASSERTS COMPATIBILITY.
//
// Only `product_compatibility`, reached through the backend, may put a product
// under a "fits your printer" heading. Anything else is a SEARCH RESULT and
// must be labelled as one. This mirrors the older, load-bearing rule that the
// frontend never computes prices.
//
// Every compatibility decision in the storefront routes through here so there
// is a single place to audit. Two independent substring matchers is how the
// first one got away with being wrong for months.
const CompatSource = (function () {
    // The only two answers. There is deliberately no third value for "probably"
    // — an unproven product is UNPROVEN and may not be labelled compatible.
    //
    // PROVEN is earned by exactly three backend surfaces, all of which read
    // `product_compatibility` server-side:
    //   • /api/products/printer/:slug   → data.compatible_products[]
    //   • /api/search/by-printer        → data.products[]
    //   • /api/search/smart             → data.products[] ONLY when the payload
    //                                     also carries a truthy matched_printer
    const PROVEN = 'proven';
    const UNPROVEN = 'unproven';

    // Printer identity, separator-insensitive.
    //
    // `printer_models` is not internally consistent about separators — it holds
    // "Brother DCP J1050DW" (spaces) alongside "Brother DCP-J1260W" (dash) — and
    // customers type a third way again. Every FE lookup that compared raw
    // strings therefore missed: `full_name ilike '%Brother DCP-J1050DW%'`
    // returns nothing for a printer that is right there in the table. Collapse
    // to alphanumerics and the three spellings become one key.
    //
    //   "Brother DCP-J1050DW" ┐
    //   "Brother DCP J1050DW" ├→ "brotherdcpj1050dw"
    //   "brother dcpj1050dw"  ┘
    function printerKey(value) {
        return String(value == null ? '' : value).toLowerCase().replace(/[^a-z0-9]+/g, '');
    }

    // Leading manufacturer word, so a free-text model can be routed to the
    // right brand pool. Kept here rather than duplicated at each call site
    // because the list has to agree with `slugifyBrand` to be useful.
    const BRAND_PREFIX = /^(brother|canon|epson|hewlett[\s-]*packard|hp|samsung|lexmark|oki|fuji[\s-]*xerox|xerox|kyocera|ricoh|dell|sharp|toshiba)\b[\s-]*/i;

    function brandPrefixOf(value) {
        const m = String(value == null ? '' : value).match(BRAND_PREFIX);
        return m ? m[1] : null;
    }

    function stripBrandPrefix(value) {
        return String(value == null ? '' : value).replace(BRAND_PREFIX, '').trim();
    }

    // Printer-model-shaped tokens, which must never be mistaken for cartridge
    // codes. This is the wrong-family bug running in the other direction: when
    // the backend ships an empty `series_codes`, both `familyKey()` here and
    // `_enrichSeriesCodes()` in api.js fall back to scraping a code out of the
    // product NAME — and a compatible cartridge's name ends with the printers
    // it fits ("...Replacement for Brother DCP-J1050DW MFC-J1010DW"). Scraping
    // that yields "DCPJ1050DW" as a cartridge series code, which then forks or
    // merges families keyed on a printer.
    //
    // Two independent signals, either sufficient:
    //   • a known printer-line prefix (DCP, MFC, PIXMA, WorkForce, …)
    //   • a Brother/Canon-style device suffix (DW, CDW, FDW, …), which no
    //     cartridge code in the catalogue carries
    //
    // The prefix must be followed by an optional single letter and then a DIGIT
    // (`DCP-J1050DW` → `DCP` + `J1` ✓, `XP-4100` → `XP` + `4` ✓). Without that
    // lookahead the short entries eat real consumables — `ML` would swallow
    // Samsung's `MLT-D101S` toner, whose prefix is two letters deep before any
    // digit. `L` is spelled separately as `L(?=\d)` because Epson's EcoTank
    // L3110 is a printer, but the shared `[A-Z]?\d` lookahead would let a bare
    // `L` swallow Brother's entire `LC431` ink family (`L` + `C4`).
    //
    // THE ABSENCES ARE THE INTERESTING PART. Every candidate was swept against
    // all 977 distinct `series_codes` in the live catalogue; these were removed
    // because a product we actually sell collides with them:
    //   • ML  — OKI Microline ribbons are NAMED for the printer, so `ML182`,
    //           `ML590` and `ML720` are series codes, not devices.
    //   • IX  — Fuji Xerox toners `IX105` / `IX305` / `IX315` / `IX405`.
    //   • TD  — ribbon codes `TD455X25`, `TD490X29`, `TD4100X149`.
    //   • FS  — collides with OKI/Kyocera consumable spellings.
    //   • MX  — Sharp `MX-23` toner.    • MP — Ricoh `MP 2014H` toner.
    // `DN`/`CDN` are likewise absent from the suffix test: OKI ships a toner
    // whose series code is literally `332DN`.
    //
    // For an ambiguous token, calling a cartridge a printer is the WORSE
    // failure here — it would fork a real family — so ambiguity resolves to
    // "not a printer" and the guard simply declines to fire. Dropping these
    // costs nothing on the incident shapes, which are all `DCP`/`MFC` + `DW`.
    const PRINTER_LINE_PREFIX = /^(?:L(?=\d)|(?:DCP|MFC|HL|FAX|PIXMA|MAXIFY|IMAGECLASS|IMAGERUNNER|LBP|SELPHY|XP|WF|ET|SURECOLOR|WORKFORCE|ECOTANK|EXPRESSION|STYLUS|DESKJET|OFFICEJET|ENVY|LASERJET|PAGEWIDE|PHOTOSMART|SMARTTANK|NEVERSTOP|CLP|CLX|SCX|SL|XPRESS|ECOSYS|TASKALFA|AFICIO|VERSALINK|PHASER|WORKCENTRE|DOCUPRINT|QL|PT|RJ|TS|TR|MG|IP|GX)(?=[A-Z]?\d))/i;
    const DEVICE_SUFFIX = /(?:C?DWF?|FDW|DWE|NW|TN?W)$/i;

    function isPrinterModelToken(token) {
        const t = String(token == null ? '' : token).toUpperCase().replace(/[^A-Z0-9]/g, '');
        if (!t) return false;
        // Both signals require digits — a bare colour or yield word must not trip
        // them, and a device suffix on a letters-only token means nothing.
        if (!/\d/.test(t)) return false;
        if (PRINTER_LINE_PREFIX.test(t)) return true;
        return DEVICE_SUFFIX.test(t);
    }

    // Whole-token code matching. The single implementation.
    //
    // Two correct versions of this already existed (shop-page's queryCodeMatch
    // and the PDP's related-products series filter) and two incorrect ones
    // (`ilike('name','%code%')`, twice). The correct ones both agreed on the two
    // rules that matter, so those rules live here now:
    //
    //   1. BOUNDARIES, never substrings. `LC431` must not match `LC4310`, and
    //      `61XL` must not match `961XL`. Boundaries are tested against the RAW
    //      text — normalising first would collapse "9,200 pages" to "9200pages"
    //      and re-admit it.
    //   2. REJECT YIELD PROSE. A code followed by "page"/"pages" is a page
    //      count, not a code. This one rule is what stops `%200%` from matching
    //      141 products via "(9,200 pages)".
    //
    // A trailing yield marker is still a match, because LC431XL genuinely
    // belongs to the LC431 family.
    const YIELD_ALTERNATION = '(?:XL|XXL|XXHY|EHY|HY|H)?';

    function escapeForRegex(value) {
        return String(value == null ? '' : value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }

    // Anchored: for testing one candidate code against one known code.
    function codeExactRegex(code) {
        return new RegExp('^' + escapeForRegex(code) + YIELD_ALTERNATION + '$', 'i');
    }

    // Bounded: for finding a code inside free text (a product name or SKU).
    // Global, so callers can walk every occurrence and apply rule 2 to each.
    function codeTokenRegex(code) {
        return new RegExp('(^|[^0-9A-Za-z])(' + escapeForRegex(code) + YIELD_ALTERNATION + ')([^0-9A-Za-z]|$)', 'gi');
    }

    // True when `code` appears in `text` as a real code token — boundaries
    // respected, page counts rejected. This is the function that replaces every
    // `ilike('name', '%code%')` the audit found.
    function textHasCodeToken(text, code) {
        const haystack = String(text == null ? '' : text);
        if (!haystack || !code) return false;
        const re = codeTokenRegex(code);
        let m;
        while ((m = re.exec(haystack)) !== null) {
            const afterIdx = m.index + (m[1] ? m[1].length : 0) + m[2].length;
            // Rule 2 — "<code> page(s)" is a yield, not a code.
            if (/^\s*pages?\b/i.test(haystack.slice(afterIdx))) continue;
            return true;
        }
        return false;
    }

    // Does this product belong to `code`'s family? Backend `series_codes` first
    // (authoritative), then a bounded name/SKU scan. Never a substring.
    function productMatchesCode(product, code) {
        if (!product || !code) return false;
        const exact = codeExactRegex(code);
        const codes = Array.isArray(product.series_codes) ? product.series_codes : [];
        for (const c of codes) {
            const nc = String(c == null ? '' : c).replace(/[^0-9A-Za-z]/g, '');
            if (nc && exact.test(nc)) return true;
        }
        for (const field of [product.name, product.sku]) {
            if (textHasCodeToken(field, code)) return true;
        }
        return false;
    }

    return {
        PROVEN,
        UNPROVEN,
        printerKey,
        brandPrefixOf,
        stripBrandPrefix,
        isPrinterModelToken,
        codeExactRegex,
        codeTokenRegex,
        textHasCodeToken,
        productMatchesCode,
        BRAND_PREFIX_PATTERN: BRAND_PREFIX
    };
})();

if (typeof window !== 'undefined') window.CompatSource = CompatSource;

// ---------------------------------------------------------------------------
// Category slug canonicalization (IA reorg, Jul 2026)
//
// The backend's canonical category slugs are: ink, toner, ribbon, drums,
// label, paper (its CATEGORY_TAXONOMY), and its redirect layer 301-normalizes
// everything else. This helper is the FE mirror used at every URL boundary
// (mega-nav links, shop-page URL state, PDP breadcrumbs) so the storefront
// never emits a non-canonical slug.
//
// Returns the canonical slug, or null when the input has no canonical
// equivalent ('cartridge', unknowns) — callers strip the param in that case.
function canonicalizeCategory(raw) {
    if (raw === null || raw === undefined) return null;
    const v = String(raw).trim().toLowerCase();
    const CANONICAL = ['ink', 'toner', 'ribbon', 'drums', 'label', 'paper', 'receipt'];
    if (CANONICAL.includes(v)) return v;
    const ALIASES = {
        consumable: 'drums',     // legacy FE mega-nav param
        drum: 'drums',           // PDP info.category (singular)
        label_tape: 'label',     // legacy FE mega-nav param
        ribbons: 'ribbon',
        'ink-cartridges': 'ink',
        photo_paper: 'paper',    // the paper category's product_type (ERR-368)
        'receipt-rolls': 'receipt', // ERR-368 — the backend's aliases. Its API
        'receipt-roll': 'receipt',  // accepts them too since 2026-10-25; we still
        receipt_roll: 'receipt'     // send the canonical slug (one cache key)
    };
    if (Object.prototype.hasOwnProperty.call(ALIASES, v)) return ALIASES[v];
    return null;
}
if (typeof window !== 'undefined') window.canonicalizeCategory = canonicalizeCategory;

/**
 * TRUST STATS  (traffic-conversion-jul2026 §2)
 * ============================================
 * Sitewide social-proof counts from `GET /api/site/trust` → `data.stats`:
 *
 *     { customers_served, orders_shipped, cartridges_sold,
 *       founded_year, refreshed_at }
 *
 * The counts are FLOORED TO HONEST BANDS server-side, so they render with a
 * trailing "+" ("47+ customers served"). Any count may be `null` — that means
 * "not computed yet", NOT zero, and the slot must be HIDDEN rather than shown
 * as "0+" or "null+". As of 2026-07-28 production returns null for all three
 * (the nightly sweep has never run), so every consumer of this module must
 * look correct in the all-null state — that is the state that ships today.
 *
 * WHY THIS LIVES IN utils.js
 * --------------------------
 * js/seo-meta.js already fetches the same endpoint, but it is loaded on only
 * 3 of 42 HTML pages (index, shop, ribbons). The footer renders on 36. utils.js
 * is loaded on 38, so it is the only existing sitewide home — and adding a new
 * /js/*.js file would need a matching `?v=` token in every page that loads it
 * (tests/asset-cache-tokens.test.js §1/§2). SeoMeta.getTrust() delegates here
 * so the shared pages issue ONE request, not two.
 *
 * Fail-open by design: a dead endpoint must never block or blank a page, so
 * every failure resolves to `{}` and every consumer hides its slot.
 */
const TrustStats = {
    ENDPOINT: '/api/site/trust',
    CACHE_KEY: 'ic_trust_raw_v1',
    TTL_MS: 60 * 60 * 1000,   // 1h — the backend refreshes nightly

    _promise: null,

    _apiUrl() {
        const base = (typeof Config !== 'undefined' && Config.API_URL != null) ? Config.API_URL : '';
        return `${base}${this.ENDPOINT}`;
    },

    _readCache() {
        try {
            const raw = sessionStorage.getItem(this.CACHE_KEY);
            if (!raw) return null;
            const parsed = JSON.parse(raw);
            if (!parsed || (Date.now() - parsed.ts) > this.TTL_MS) return null;
            return parsed.payload;
        } catch { return null; }
    },

    _writeCache(payload) {
        try {
            sessionStorage.setItem(this.CACHE_KEY, JSON.stringify({ ts: Date.now(), payload }));
        } catch { /* private mode / quota — ignore */ }
    },

    /**
     * The whole `data` object from /api/site/trust, session-cached and
     * in-flight-deduped. Resolves to `{}` on any failure (fail-open).
     * @returns {Promise<Object>}
     */
    async raw() {
        const cached = this._readCache();
        if (cached) return cached;
        if (this._promise) return this._promise;
        this._promise = (async () => {
            if (typeof fetch !== 'function') return {};
            try {
                // Public trust-stats read — cookies explicitly omitted (ERR-124).
            const res = await fetch(this._apiUrl(), { headers: { 'Accept': 'application/json' }, credentials: 'omit' });
                if (!res.ok) return {};
                const json = await res.json();
                // Envelope is { ok, data } — but tolerate a bare object.
                const data = (json && typeof json === 'object' && 'data' in json) ? json.data : json;
                const payload = (data && typeof data === 'object') ? data : {};
                this._writeCache(payload);
                return payload;
            } catch {
                return {};
            } finally {
                this._promise = null;
            }
        })();
        return this._promise;
    },

    /**
     * Just the `stats` sub-object, normalised to numbers-or-null. Never throws.
     * @returns {Promise<{customersServed:number|null, ordersShipped:number|null,
     *                    cartridgesSold:number|null, foundedYear:number|null,
     *                    refreshedAt:string|null}>}
     */
    async stats() {
        const data = await this.raw();
        return this.normalize(data && data.stats);
    },

    normalize(stats) {
        const n = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
        const s = (stats && typeof stats === 'object') ? stats : {};
        return {
            customersServed: n(s.customers_served),
            ordersShipped: n(s.orders_shipped),
            cartridgesSold: n(s.cartridges_sold),
            foundedYear: n(s.founded_year),
            refreshedAt: typeof s.refreshed_at === 'string' ? s.refreshed_at : null,
        };
    },

    /**
     * Format a count as an honest band: 47 → "47+". Returns null — never a
     * string — for null / non-finite / <= 0, so callers hide the slot instead
     * of painting "0+" or "null+". Absence is NOT zero.
     * @param {*} value
     * @returns {string|null}
     */
    band(value) {
        if (typeof value !== 'number' || !Number.isFinite(value)) return null;
        const floored = Math.floor(value);
        if (floored <= 0) return null;
        return `${floored.toLocaleString('en-NZ')}+`;
    },

    /**
     * The three social-proof lines, in display order, already banded and with
     * the null slots dropped. Empty array = render nothing at all.
     * @param {Object} stats - output of normalize()
     * @returns {Array<{key:string, value:string, label:string}>}
     */
    lines(stats) {
        const s = stats || {};
        return [
            { key: 'customers', value: this.band(s.customersServed), label: 'customers served' },
            { key: 'orders', value: this.band(s.ordersShipped), label: 'orders shipped' },
            { key: 'cartridges', value: this.band(s.cartridgesSold), label: 'cartridges sold' },
        ].filter(row => row.value !== null);
    },

    /**
     * The "See our reviews on Google" href (ERR-302), from an `organization`
     * object (/api/site/trust, or a product's trust_signals). An href from an
     * API is a trust boundary: only an https URL on a Google host passes, so a
     * bad row can never turn the link into javascript: or an off-site redirect.
     * Anything else ⇒ null ⇒ the caller renders NO link (never a dead one).
     * @param {Object} org
     * @returns {string|null}
     */
    googleReviewsUrl(org) {
        const raw = org && typeof org === 'object' ? org.google_reviews_url : null;
        if (typeof raw !== 'string' || !raw.trim()) return null;
        try {
            const u = new URL(raw.trim());
            const okHost = /^(www\.|maps\.|search\.)?google\.(com|co\.nz)$/.test(u.hostname);
            return u.protocol === 'https:' && okHost && !u.username && !u.password ? u.href : null;
        } catch { return null; }
    },
};
if (typeof window !== 'undefined') window.TrustStats = TrustStats;

/**
 * VALUE PROPS  (conversion handoff 2026-09-23 §4.1)
 * =================================================
 * The programme facts — loyalty, volume pricing, value packs, free shipping —
 * from `GET /api/site/value-props` (public, edge-cached like /api/site/trust).
 *
 * RULE: every number the storefront prints about these programmes comes from
 * here. A hard-coded "$49" and "5%" had to be pulled from our own emails in
 * Sep 2026; the fix for that class is one source, not better literals.
 *
 * FAIL-SOFT, LOUDLY: `load()` resolves `{ ok:false, error }` on any failure
 * and each accessor returns `null`. A consumer that gets `null` renders
 * NOTHING — never a remembered or default number (absence is not a fact:
 * ERR-063/068/150). DebugLog is a no-op in production, so the failure is
 * carried in the return value, where a caller or a test can see it.
 *
 * Programmes with `active: false` read as `null` too: an inactive programme
 * must not be advertised.
 *
 * Copy rules the backend's compliance list enforces (and
 * tests/conversion-fixes-sep2026.test.js re-checks on OUR strings): no
 * "save up to", "lowest", "best", "cheapest"; never print
 * `max_discount_percent` as a promise.
 */
const ValueProps = {
    ENDPOINT: '/api/site/value-props',
    CACHE_KEY: 'ic_value_props_v1',
    TTL_MS: 60 * 60 * 1000,

    _promise: null,
    _last: null,

    _apiUrl() {
        const base = (typeof Config !== 'undefined' && Config.API_URL != null) ? Config.API_URL : '';
        return `${base}${this.ENDPOINT}`;
    },

    /**
     * @returns {Promise<{ok:true, data:Object}|{ok:false, error:string}>}
     */
    async load() {
        try {
            const raw = sessionStorage.getItem(this.CACHE_KEY);
            if (raw) {
                const parsed = JSON.parse(raw);
                if (parsed && (Date.now() - parsed.ts) <= this.TTL_MS && parsed.data) {
                    return (this._last = { ok: true, data: parsed.data });
                }
            }
        } catch { /* private mode / corrupt entry — refetch */ }
        if (this._promise) return this._promise;
        this._promise = (async () => {
            if (typeof fetch !== 'function') return { ok: false, error: 'no fetch' };
            try {
                // Public read: no cookies (ERR-124), no Content-Type (ERR-282 —
                // a bodyless GET must stay CORS-simple).
                const res = await fetch(this._apiUrl(), { headers: { 'Accept': 'application/json' }, credentials: 'omit' });
                if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
                const json = await res.json();
                const data = json && typeof json === 'object' && json.data && typeof json.data === 'object' ? json.data : null;
                if (!data) return { ok: false, error: 'malformed envelope' };
                try { sessionStorage.setItem(this.CACHE_KEY, JSON.stringify({ ts: Date.now(), data })); } catch { /* ignore */ }
                return { ok: true, data };
            } catch (e) {
                return { ok: false, error: (e && e.message) || 'network error' };
            } finally {
                this._promise = null;
            }
        })();
        this._last = await this._promise;
        if (!this._last.ok && typeof DebugLog !== 'undefined') DebugLog.warn('[ValueProps] unavailable:', this._last.error);
        return this._last;
    },

    _section(data, key) {
        const sec = data && data[key];
        return sec && typeof sec === 'object' && sec.active === true ? sec : null;
    },

    /** @returns {{pointsPerDollar:number, pointsPerDollarOff:number, welcomeBonus:number|null, headline:string, detail:string}|null} */
    loyalty(data) {
        const s = this._section(data, 'loyalty');
        if (!s) return null;
        const ppd = Number(s.points_per_dollar);
        const off = Number(s.points_per_dollar_off);
        if (!(ppd > 0) || !(off > 0)) return null;
        const welcome = Number(s.welcome_bonus_points);
        return {
            pointsPerDollar: ppd,
            pointsPerDollarOff: off,
            welcomeBonus: welcome > 0 ? welcome : null,
            headline: typeof s.headline === 'string' ? s.headline : '',
            detail: typeof s.detail === 'string' ? s.detail : '',
        };
    },

    /** @returns {{threshold:number, headline:string, detail:string}|null} */
    freeShipping(data) {
        const s = this._section(data, 'free_shipping');
        if (!s) return null;
        const t = Number(s.threshold);
        if (!(t > 0)) return null;
        return { threshold: t, headline: s.headline || '', detail: s.detail || '' };
    },

    /** @returns {{startsAt:number|null, tiers:Array, headline:string, detail:string}|null} */
    volume(data) {
        const s = this._section(data, 'volume_pricing');
        if (!s) return null;
        return {
            startsAt: Number(s.starts_at_quantity) > 0 ? Number(s.starts_at_quantity) : null,
            tiers: Array.isArray(s.tiers) ? s.tiers.filter((t) => t && typeof t === 'object') : [],
            headline: s.headline || '',
            detail: s.detail || '',
        };
    },

    /**
     * Points a goods total earns, in integer arithmetic on CENTS (never float
     * money): floor(cents × points_per_dollar / 100). Returns null when the
     * input is not a positive amount — "earn 0 points" is not a thing to print.
     * @param {number} goodsTotal  dollars, GST-inclusive goods (no shipping)
     * @param {{pointsPerDollar:number, pointsPerDollarOff:number}} loyalty
     * @returns {{points:number, value:number}|null}
     */
    pointsFor(goodsTotal, loyalty) {
        const cents = Math.round(Number(goodsTotal) * 100);
        if (!loyalty || !(cents > 0)) return null;
        const points = Math.floor((cents * loyalty.pointsPerDollar) / 100);
        if (points < 1) return null;
        // value in dollars, rounded to the cent: points / points_per_dollar_off.
        const value = Math.floor((points * 100) / loyalty.pointsPerDollarOff) / 100;
        return { points, value };
    },
};
/**
 * Fill every `[data-value-prop="<section>.<field>"]` from the live facts, e.g.
 * `data-value-prop="free_shipping.headline"`. The static text in the markup is
 * only what shows before the fetch lands; on failure, or when the programme is
 * inactive, the element — or its `[data-value-prop-scope]` ancestor — is
 * HIDDEN rather than left asserting a number we could not confirm.
 * @returns {Promise<{ok:boolean, bound:number}>}
 */
ValueProps.bindAll = async function (root) {
    const scope = root || (typeof document !== 'undefined' ? document : null);
    if (!scope || typeof scope.querySelectorAll !== 'function') return { ok: false, bound: 0 };
    const els = Array.from(scope.querySelectorAll('[data-value-prop]'));
    if (!els.length) return { ok: true, bound: 0 };
    const res = await this.load();
    let bound = 0;
    els.forEach((el) => {
        const [section, field] = String(el.getAttribute('data-value-prop')).split('.');
        const sec = res.ok ? this._section(res.data, section) : null;
        const value = sec && typeof sec[field] === 'string' && sec[field].trim() ? sec[field].trim() : null;
        const target = (el.closest && el.closest('[data-value-prop-scope]')) || el;
        if (value) { el.textContent = value; target.hidden = false; bound++; }
        else target.hidden = true;
    });
    return { ok: res.ok, bound };
};
/**
 * The site-wide value strip under the header (conversion handoff 2026-09-23
 * §4.2): "Free shipping over $100 · Earn points on every order · Lower prices
 * when you buy more", each linking to its explainer. IN FLOW, one line,
 * dismissible — nothing fixed-position over content.
 *
 * The markup ships VISIBLE and EMPTY, with its height reserved in CSS, so
 * filling it moves nothing (CLS). The items are built from the numeric fields
 * (threshold) or are programme names with no number in them; an inactive
 * programme contributes no item. Read failure or every programme inactive ⇒
 * the strip is removed from view: a strip with no facts says nothing true.
 *
 * Pure `stripItems()` so tests can run the wording without a DOM.
 */
ValueProps.DISMISS_KEY = 'ic_value_strip_dismissed_v1';
ValueProps.stripItems = function (data) {
    const items = [];
    const ship = this.freeShipping(data);
    if (ship) {
        const t = Number.isInteger(ship.threshold) ? `$${ship.threshold}` : `$${ship.threshold.toFixed(2)}`;
        items.push({ text: `Free shipping over ${t}`, href: '/shipping' });
    }
    if (this.loyalty(data)) items.push({ text: 'Earn points on every order', short: 'Earn points', href: '/rewards' });
    if (this.volume(data)) items.push({ text: 'Lower prices when you buy more', href: '/bulk-pricing' });
    return items;
};
ValueProps.renderStrip = async function () {
    if (typeof document === 'undefined') return { ok: false, rendered: 0 };
    const strip = document.getElementById('value-strip');
    const list = document.getElementById('value-strip-list');
    if (!strip || !list) return { ok: true, rendered: 0 };
    // site-guard.js owns the strip while a holiday-closure notice shows.
    if (strip.dataset.holiday) return { ok: true, rendered: 0, holiday: true };
    let dismissed = false;
    try { dismissed = localStorage.getItem(this.DISMISS_KEY) === '1'; } catch { /* storage blocked */ }
    if (dismissed) { strip.hidden = true; return { ok: true, rendered: 0, dismissed: true }; }
    const res = await this.load();
    if (strip.dataset.holiday) return { ok: true, rendered: 0, holiday: true };
    const items = res.ok ? this.stripItems(res.data) : [];
    if (!items.length) {
        // A FAILED read keeps the reserved box, blank: collapsing 32-44px after first paint
        // shifted main-content (CLS 0.131 on mobile /ink-cartridges). Programmes switched off
        // (res.ok) still collapse: that is deliberate and stable.
        if (res.ok) strip.hidden = true;
        else strip.classList.add('value-strip--idle');
        return { ok: res.ok, rendered: 0 };
    }
    strip.classList.remove('value-strip--idle');
    list.innerHTML = items.map((it) =>
        `<li class="value-strip__item${it.wideOnly ? ' value-strip__item--wide' : ''}"><a href="${it.href}">`
        + (it.short
            ? `<span class="value-strip__long">${esc(it.text)}</span><span class="value-strip__short">${esc(it.short)}</span>`
            : esc(it.text))
        + `</a></li>`
    ).join('');
    strip.hidden = false;
    const close = document.getElementById('value-strip-close');
    if (close && !close.dataset.bound) {
        close.dataset.bound = '1';
        close.addEventListener('click', () => {
            strip.hidden = true;
            try { localStorage.setItem(this.DISMISS_KEY, '1'); } catch { /* storage blocked */ }
        });
    }
    return { ok: true, rendered: items.length };
};
if (typeof window !== 'undefined') window.ValueProps = ValueProps;
if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener('DOMContentLoaded', () => {
        ValueProps.bindAll();
        ValueProps.renderStrip();
    });
}

/**
 * PRINTER DISPLAY NAME  (BF-093 + BF-094, backend response 2026-10-06)
 * ====================================================================
 * The catalogue stores many printer names in capitals ("Brother MFC J5930DW");
 * the backend's `printerDisplayName()` cases and hyphenates them ("Brother
 * MFC-J5930DW") and now ships the result as `display_name` on EVERY printer
 * row: /api/products/:sku compatible_printers[] + grouped top_models[],
 * /api/shop and /api/products listing rows' compatible_printers[],
 * /api/printers/search rows, /api/printers/by-brand, and the `printer` object
 * of the printer-hub endpoints (measured 2026-10-06).
 *
 * The FE mirror of that rule (119 calibrated words + the Brother hyphen,
 * ERR-294/299) is DELETED: a mirror drifts the moment the other half moves
 * (ERR-270). A row WITHOUT `display_name` is now a contract break, not a
 * case to paper over — it prints the raw `full_name` and warns once, so the
 * gap shows up in DebugLog instead of hiding behind a near-miss spelling.
 */
const PrinterName = {
    _warned: false,

    /**
     * The name to print for a printer ROW: the backend's `display_name`, else
     * the raw `full_name` (or brand + model_name) with a one-time warning.
     * @param {{display_name?:string, full_name?:string, brand?:string|{name?:string}, model_name?:string}} p
     * @returns {string}
     */
    of(p) {
        if (!p || typeof p !== 'object') return '';
        if (typeof p.display_name === 'string' && p.display_name.trim()) return p.display_name.trim();
        const brand = typeof p.brand === 'string' ? p.brand : (p.brand && p.brand.name) || '';
        const raw = (p.full_name || [brand, p.model_name].filter(Boolean).join(' ') || '').trim();
        if (raw && !this._warned && typeof DebugLog !== 'undefined') {
            this._warned = true;
            DebugLog.warn('[PrinterName] printer row without display_name (BF-094 contract) — printing raw full_name:', raw);
        }
        return raw;
    },

    /**
     * The name with its brand taken off the front, for a row that already
     * prints the brand ("Fits Brother" + "HL-L2300D, MFC-L2740DW"). A name
     * that does not start with the brand is returned whole.
     * Backend re-check 2026-09-28 §5 #9: "Fits Brother Brother HL L2300D".
     * @param {string} name
     * @param {string} brand
     * @returns {string}
     */
    withoutBrand(name, brand) {
        const shown = typeof name === 'string' ? name.trim() : '';
        const b = typeof brand === 'string' ? brand.trim() : '';
        if (!b || shown.length <= b.length) return shown;
        return shown.slice(0, b.length + 1).toLowerCase() === `${b.toLowerCase()} ` ? shown.slice(b.length + 1) : shown;
    },

};
if (typeof window !== 'undefined') window.PrinterName = PrinterName;

/**
 * DISPATCH COUNTDOWN  (traffic-conversion-jul2026 §4)
 * ===================================================
 * "Order within 1h 59m for same-day dispatch", ticking client-side.
 *
 * Seeded from `delivery_estimate.cutoff_remaining_seconds`, which the backend
 * describes as a POINT-IN-TIME value — PDP responses are briefly cached, so it
 * must never be trusted to the exact second. The client clock owns the tick.
 *
 * The seed is converted ONCE into an ABSOLUTE deadline (`Date.now() + s*1000`)
 * and every tick recomputes `deadline - Date.now()`. That matters more than it
 * looks: a decrement-a-counter timer drifts badly when the tab is backgrounded
 * (browsers clamp setInterval to ~1/minute) and is flat wrong after a laptop
 * sleeps or a bfcache restore. Recomputing from an absolute deadline is
 * self-correcting in all three cases — the number is right the instant the
 * user looks at it again.
 *
 * `same_day_eligible === false` (incl. weekends) renders NOTHING; the static
 * "Order before 12pm NZT for same-day dispatch" copy already on the page is the
 * fallback framing, and it stays untouched.
 */
const DispatchCountdown = {
    /**
     * Human form of a remaining duration.
     *   >= 1h  → "1h 59m"   (seconds are noise at that range)
     *   <  1h  → "9m 05s"   (zero-padded so the string does not jitter in width)
     *   <  1m  → "45s"
     * @param {number} totalSeconds
     * @returns {string}
     */
    format(totalSeconds) {
        const s = Math.max(0, Math.floor(Number(totalSeconds) || 0));
        const hours = Math.floor(s / 3600);
        const minutes = Math.floor((s % 3600) / 60);
        const seconds = s % 60;
        if (hours > 0) return `${hours}h ${String(minutes).padStart(2, '0')}m`;
        if (minutes > 0) return `${minutes}m ${String(seconds).padStart(2, '0')}s`;
        return `${seconds}s`;
    },

    /**
     * " (Auckland metro)" when the backend's own promise text scopes same-day
     * dispatch that way, else ''. ONE owner for the rule (ERR-293): the
     * countdown printed "for same-day dispatch" with no qualifier while the
     * delivery row two lines above correctly said "(Auckland metro)" — the
     * promise covers Auckland metro only. The PDP delivery row
     * (`_dispatchClause`) and this countdown (PDP + cart) both call it, so
     * the two lines can no longer disagree. Scoped from the DATA, never
     * assumed: a promise that stops naming a region stops being scoped.
     * @param {Object} deliveryEstimate
     * @returns {string}
     */
    scope(deliveryEstimate) {
        const promise = deliveryEstimate && deliveryEstimate.promise;
        return typeof promise === 'string' && /auckland metro/i.test(promise) ? ' (Auckland metro)' : '';
    },

    /**
     * True when the payload says an order placed right now still makes today's
     * courier. Requires BOTH the flag and a positive seed — a `true` flag with
     * 0 seconds left is an expired cache, not an opportunity.
     * @param {Object} deliveryEstimate
     * @returns {boolean}
     */
    isEligible(deliveryEstimate) {
        const d = deliveryEstimate || {};
        if (d.same_day_eligible !== true) return false;
        const secs = Number(d.cutoff_remaining_seconds);
        return Number.isFinite(secs) && secs > 0;
    },

    /**
     * Mount a live countdown into `el`. Returns a handle with `.stop()`.
     * Calling mount() again on the same element stops the previous timer
     * first (Cart.renderCartSignals re-runs on every mutation — without this
     * the timers would stack and the number would tick multiple times a
     * second).
     *
     * @param {Element} el              - target element (hidden when not eligible)
     * @param {Object}  deliveryEstimate
     * @param {Object} [opts]
     * @param {Function} [opts.setInterval] - injectable for tests
     * @param {Function} [opts.clearInterval]
     * @param {Function} [opts.now]         - injectable clock for tests
     * @returns {{stop: Function}|null}
     */
    mount(el, deliveryEstimate, opts) {
        if (!el) return null;
        const o = opts || {};
        const now = typeof o.now === 'function' ? o.now : () => Date.now();
        const setI = typeof o.setInterval === 'function' ? o.setInterval : ((fn, ms) => setInterval(fn, ms));
        const clearI = typeof o.clearInterval === 'function' ? o.clearInterval : ((id) => clearInterval(id));

        // Always stop whatever was previously mounted here.
        if (el._dispatchTimer) {
            clearI(el._dispatchTimer);
            el._dispatchTimer = null;
        }

        if (!this.isEligible(deliveryEstimate)) {
            el.textContent = '';
            el.hidden = true;
            return null;
        }

        const deadline = now() + (Number(deliveryEstimate.cutoff_remaining_seconds) * 1000);

        const paint = () => {
            const remaining = Math.floor((deadline - now()) / 1000);
            if (remaining <= 0) {
                // Cutoff passed while the page was open — retire silently back
                // to the static framing rather than claiming a dispatch we
                // can no longer honour.
                stop();
                el.textContent = '';
                el.hidden = true;
                return;
            }
            el.textContent = `Order within ${this.format(remaining)} for same-day dispatch${this.scope(deliveryEstimate)}`;
            el.hidden = false;
        };

        const stop = () => {
            if (el._dispatchTimer) {
                clearI(el._dispatchTimer);
                el._dispatchTimer = null;
            }
        };

        paint();
        el._dispatchTimer = setI(paint, 1000);
        return { stop };
    },
};
if (typeof window !== 'undefined') window.DispatchCountdown = DispatchCountdown;

/**
 * COUPON SUGGESTION  (traffic-conversion-jul2026 §5)
 * ==================================================
 * When a coupon fails the API may nudge toward a currently-valid public one:
 *
 *     { code: "SAVE10", label: "10% off", condition: "on orders over $50" }
 *
 * `condition` is optional. Two transports carry it, and callers must read BOTH:
 *   - POST /api/cart/coupon          → HTTP 400 → `error.details.suggestion`
 *   - POST /api/cart/coupon/preview  → HTTP 200 → `data.suggestion`
 *
 * NEVER surface WHY the tried code failed — anti-enumeration is deliberate.
 * The 429 lockout (`COUPON_LOCKED`) intentionally carries no suggestion, and
 * `pick()` refuses to read one out of a rate-limited response even if a future
 * backend accidentally includes it.
 */
const CouponSuggestion = {
    /** Codes whose responses must never yield a suggestion (security lockout). */
    LOCKED_CODES: ['COUPON_LOCKED', 'RATE_LIMITED'],

    /**
     * Pull the suggestion out of whichever shape we were handed: a resolved
     * error envelope, a thrown Error with `.details`, or a 200 preview body.
     * Returns null when absent, malformed, or when the response is a lockout.
     * @param {*} source
     * @returns {{code:string, label:string|null, condition:string|null}|null}
     */
    pick(source) {
        if (!source || typeof source !== 'object') return null;
        const code = source.code;
        if (typeof code === 'string' && this.LOCKED_CODES.includes(code)) return null;

        const candidate =
            (source.details && source.details.suggestion)          // thrown Error / returned envelope
            || (source.error && source.error.details && source.error.details.suggestion) // raw envelope
            || (source.data && source.data.suggestion)             // preview body under `data`
            || source.suggestion                                   // already-unwrapped preview body
            || null;

        if (!candidate || typeof candidate !== 'object') return null;
        const suggestedCode = typeof candidate.code === 'string' ? candidate.code.trim() : '';
        if (!suggestedCode) return null;
        return {
            code: suggestedCode,
            label: typeof candidate.label === 'string' && candidate.label.trim() ? candidate.label.trim() : null,
            condition: typeof candidate.condition === 'string' && candidate.condition.trim() ? candidate.condition.trim() : null,
        };
    },

    /**
     * Plain-text nudge. No reason for the failure, ever.
     *   full  → 'That code didn’t work — try SAVE10 for 10% off on orders over $50.'
     *   no condition → 'That code didn’t work — try SAVE10 for 10% off.'
     *   no label     → 'That code didn’t work — try SAVE10.'
     * @param {Object} suggestion - output of pick()
     * @returns {string|null}
     */
    text(suggestion) {
        if (!suggestion || !suggestion.code) return null;
        let tail = suggestion.code;
        if (suggestion.label) {
            tail += ` for ${suggestion.label}`;
            if (suggestion.condition) tail += ` ${suggestion.condition}`;
        }
        return `That code didn’t work — try ${tail}.`;
    },
};
if (typeof window !== 'undefined') window.CouponSuggestion = CouponSuggestion;

/**
 * ADMIN ACCESS
 * ============
 * ONE vocabulary for the question "may this person use the admin area?", shared
 * by the three surfaces that ask it: `js/admin/auth.js` (the /admin gate),
 * `js/main.js` (the header shortcut) and `js/site-guard.js` (the lockdown
 * bypass). It lives here because utils.js is the only module loaded by all
 * three — the admin SPA reads it off `window`, the two classic scripts read it
 * from the shared global scope.
 *
 * WHY IT EXISTS (ERR-188). The backend was down for 22 minutes on 2026-08-31
 * and the owner could not tell a server outage from having lost their admin
 * rights, because every failure took the same exit: a silent
 * `location.href = '/account'`. Three different causes, one indistinguishable
 * symptom, no message anywhere.
 *
 * So the rule is: **refuse only on an authoritative negative.** A 403, or a 200
 * that grants nothing, is the server answering "no" — that is a refusal. A 502,
 * a timeout, a rate-limit, a 404 on the route itself, or any error we cannot
 * read is a NON-ANSWER, and a non-answer must never be rendered as "you are not
 * an admin". This is the fail-soft-must-be-loud rule applied to authorisation:
 * absence of a yes is not a no.
 *
 * TWO 5xx SHAPES, and missing the second one is what made this subtle.
 * `API.request()` handles a server error in two different ways depending on the
 * body it gets back:
 *   - a NON-JSON 5xx (the Render/Cloudflare HTML gateway page) THROWS, and
 *   - a JSON 5xx envelope RETURNS `{ ok: false, code, status }` without throwing.
 * A caller that only wraps the call in try/catch therefore handles the first and
 * silently mis-reads the second as a refusal. `classify()` takes both — pass the
 * resolved value as `resp`, or the thrown error as `err` — so neither shape can
 * be forgotten at a call site.
 */
const AdminAccess = {
    /**
     * The only recognised roles, mapped to the two privilege levels the UI has.
     * Keys are normalised (lowercased, non-letters stripped), so the backend's
     * `super_admin` and a legacy `superadmin` are the same key by construction
     * rather than by two hand-maintained spellings — which is how admin/auth.js
     * and site-guard.js had drifted to different accept-lists for one endpoint.
     */
    ROLE_MAP: { superadmin: 'owner', owner: 'owner', admin: 'admin' },

    /** Role string → 'owner' | 'admin' | null (unrecognised). */
    normalizeRole(raw) {
        const key = String(raw == null ? '' : raw).toLowerCase().replace(/[^a-z]/g, '');
        return Object.prototype.hasOwnProperty.call(this.ROLE_MAP, key) ? this.ROLE_MAP[key] : null;
    },

    /**
     * Highest role granted by a verify payload, or null.
     *
     * Reads `role` AND `roles[]`. The live response carries both
     * (`{"role":"super_admin","roles":["super_admin"]}`); reading only the
     * scalar would silently drop a future account whose privilege arrives in
     * the array. `owner` wins over `admin` when both appear.
     *
     * `is_admin: true` alone does NOT grant — an unrecognised role is refused,
     * not waved through, because this build cannot know what it permits.
     */
    roleFrom(data) {
        if (!data || typeof data !== 'object') return null;
        const candidates = [];
        if (data.role) candidates.push(data.role);
        if (Array.isArray(data.roles)) candidates.push.apply(candidates, data.roles);
        let best = null;
        for (let i = 0; i < candidates.length; i++) {
            const role = this.normalizeRole(candidates[i]);
            if (role === 'owner') return 'owner';
            if (role === 'admin') best = 'admin';
        }
        return best;
    },

    /**
     * Classify one `API.verifyAdmin()` outcome into exactly one state.
     *
     * Call as `classify(resp)` on resolve, or `classify(null, err)` on throw.
     *
     *   'granted'      — the server said yes; `.role` is 'owner' or 'admin'
     *   'refused'      — the server authoritatively said no (403, or a 200 that
     *                    grants nothing, or a role this build doesn't recognise)
     *   'signed-out'   — 401: the session is gone or expired; re-authenticate
     *   'unreachable'  — NO ANSWER. Never render this as a refusal.
     *   'mfa'          — super_admin must verify (or enrol) TOTP; NOT a refusal
     *
     * @returns {{state:string, role:(string|null), status:number,
     *            requestId:(string|null), message:string}}
     */
    classify(resp, err) {
        const out = (state, extra) => Object.assign(
            { state: state, role: null, status: 0, requestId: null, message: '' },
            extra || {}
        );

        // Thrown: a non-JSON 5xx, a network failure, or an abort. None of these
        // is the server answering the question, so none of them is a refusal.
        if (err) {
            return out('unreachable', {
                status: Number(err.status) || 0,
                requestId: err.request_id || null,
                message: err.message || ''
            });
        }

        if (!resp || typeof resp !== 'object') return out('unreachable');

        const status = Number(resp.status) || 0;
        const code = resp.code || '';
        const requestId = resp.request_id || null;
        const message = typeof resp.error === 'string' ? resp.error : '';

        if (code === 'UNAUTHORIZED' || status === 401) {
            return out('signed-out', { status: status || 401, requestId, message });
        }

        // Non-answers. NOT_FOUND belongs here and not in 'refused': a 404 on
        // /api/admin/verify means the route is missing from the deploy, which
        // is a broken backend, not a statement about this account.
        if (status >= 500 || code === 'INTERNAL_ERROR' || code === 'RATE_LIMITED'
            || code === 'NOT_FOUND' || status === 404) {
            return out('unreachable', { status, requestId, message });
        }

        if (resp.ok === false) {
            // Super-admin MFA (handoff 30 Nov §4): "verify your code", NOT "you are
            // not an admin". Checked before the 403 branch so it can never redirect.
            if (code === 'MFA_REQUIRED' || code === 'MFA_ENROLLMENT_REQUIRED') {
                return out('mfa', { status: status || 403, requestId, message });
            }
            if (code === 'FORBIDDEN' || status === 403) {
                return out('refused', { status: status || 403, requestId, message });
            }
            // An error we can't read. Ambiguity resolves to 'no answer', never
            // to 'no' — the whole point of ERR-188.
            return out('unreachable', { status, requestId, message });
        }

        // The server answered 200. Whatever it granted (or didn't) is final.
        const role = this.roleFrom(resp.data);
        if (!role) return out('refused', { status: status || 200, requestId, message });
        return out('granted', { role, status: status || 200, requestId });
    },

    /** True when the state means "we could not get an answer". */
    isUnreachable(state) { return state === 'unreachable'; }
};
if (typeof window !== 'undefined') window.AdminAccess = AdminAccess;


// ─────────────────────────────────────────────────────────────────────────────
// AdminPreview — may this viewer see admin-only catalogue rows? (ERR-234)
// ═════════════════════════════════════════════════════════════════════════════
//
// An admin-only product must be invisible to shoppers and ordinary to admins.
// The enforcement is the BACKEND's: public catalogue endpoints never return the
// row, so the shared Cloudflare entry can never hold one. This module only
// decides whether to ask the *mirror* routes (/api/admin/catalog/…) instead of
// the public ones — see API._catalogRoute.
//
// WHY IT LIVES IN utils.js. It has to run on every storefront surface, and
// utils.js is on all 41 shells that load api.js — measured, the same set. A new
// <script> would have to be hand-added to 41 files, which is exactly how the
// header search box sat dead on 10 pages for four months (ERR-214). Enrolment
// by hand is a list nobody maintains; sharing a file already everywhere is not.
//
// WHY IT SELF-STARTS. main.js is on only 34 of those 41, so it cannot be the
// trigger. `ensure()` is idempotent and fire-and-forget: the first catalogue
// call starts it and does NOT wait for it. Nobody's first paint is delayed —
// including the admin's, who gets the public grid at today's latency and a
// re-render when 'admin-preview:ready' fires.
//
// FIVE TERMINAL STATES, all distinguishable. 'unknown' routes publicly, so
// every failure mode degrades to exactly what a shopper sees:
//
//   anonymous   no session at all — no request is made
//   granted     admin AND the mirror routes exist
//   refused     signed in, not an admin (an ordinary customer; not an error)
//   unreachable we could not get an answer (ERR-188: never rendered as 'no')
//   unsupported admin, but the mirror routes 404 — the backend brief is unapplied
//
// 'unsupported' is the one that must be LOUD. An absent endpoint reported as
// "there are no admin-only products" is the absence-as-zero defect this project
// keeps re-learning (ERR-063/068/073/075/076/149/150). It is therefore a named
// state, it is surfaced to the admin on screen, and the probe exits 2 on it.
// ─────────────────────────────────────────────────────────────────────────────
const AdminPreview = {
    state: 'unknown',
    role: null,
    detail: null,

    _started: false,
    _retried: false,

    /** The only question the catalogue router asks. Never true while pending. */
    isGranted() { return this.state === 'granted'; },

    /** True when we asked and could not get an answer — NOT the same as "no". */
    isUnreachable() { return this.state === 'unreachable'; },

    /** One human-readable line. Used by the on-screen notice and by tests. */
    explain() {
        switch (this.state) {
            case 'granted': return 'Admin preview on — admin-only products are visible to you.';
            case 'refused': return 'Admin preview off — this account is not an admin.';
            case 'anonymous': return 'Admin preview off — not signed in.';
            case 'unreachable': return 'Admin preview unavailable — could not reach /api/admin/verify. This is not a refusal.';
            case 'unsupported': return 'Admin preview unavailable — /api/admin/catalog/* is absent. The backend brief has not been applied, so admin-only products cannot be shown. This is NOT "there are none".';
            default: return 'Admin preview — not yet determined.';
        }
    },

    /** Idempotent, non-blocking. Safe to call from anywhere, any number of times. */
    ensure() {
        if (this._started) return;
        this._started = true;
        // Deliberately not awaited by any caller.
        this._run().catch(() => this._set('unreachable', { reason: 'threw' }));
    },

    async _run() {
        // No session → no request. Anonymous shoppers, the overwhelming
        // majority, pay nothing at all for this feature.
        //
        // Wait for Auth to restore the stored session first (ERR-317). The
        // first catalogue read fires before Auth.init's getSession() resolves,
        // so a signed-in admin was read as 'anonymous' on EVERY page load and
        // preview never switched on. Capped so a page without Auth.init still
        // reaches a terminal state.
        if (typeof Auth !== 'undefined' && Auth.readyPromise) {
            await Promise.race([Auth.readyPromise, new Promise(r => setTimeout(r, 5000))]);
        }
        const signedIn = typeof Auth !== 'undefined'
            && typeof Auth.isAuthenticated === 'function'
            && Auth.isAuthenticated();
        if (!signedIn) return this._set('anonymous');

        if (typeof API === 'undefined' || typeof API.verifyAdmin !== 'function') {
            return this._set('unreachable', { reason: 'API absent' });
        }

        let resp = null;
        let err = null;
        // API.request() THROWS on network failure (ERR-216) — an unguarded call
        // here would take the catalogue down with it.
        try { resp = await API.verifyAdmin(); } catch (e) { err = e; }

        const outcome = (typeof AdminAccess !== 'undefined')
            ? AdminAccess.classify(resp, err)
            : { state: 'unreachable' };

        if (outcome.state === 'unreachable') {
            // One retry, then stop. ERR-188 forbids reading this as a refusal,
            // and a retry storm helps nobody.
            if (!this._retried) {
                this._retried = true;
                this._set('unreachable', outcome);
                setTimeout(() => { this._started = false; this.ensure(); }, 4000);
                return;
            }
            return this._set('unreachable', outcome);
        }
        if (outcome.state !== 'granted') return this._set(outcome.state, outcome);

        // Verified admin. Now: do the mirror routes actually exist? Until the
        // backend brief lands they do not, and we must say so rather than
        // quietly showing an admin a shopper's catalogue.
        this.role = outcome.role || null;
        let probe = null;
        // /products, NOT /shop: /shop now 400s BAD_REQUEST "Brand is required"
        // without a brand (measured 2026-10-12, public and mirror alike), which
        // landed every admin in 'unreachable' and switched preview off site-wide.
        try { probe = await API.get('/api/admin/catalog/products?limit=1'); } catch (e) { probe = null; }

        if (probe && probe.ok) return this._set('granted', outcome);

        // MEASURED, not assumed: on a 404 API.request() returns
        // `{ ok:false, error, code:'NOT_FOUND' }` and carries NO `status` field
        // at all (api.js:411). A check for `probe.status === 404` would never
        // once have fired — the absent-vs-null trap of ERR-199. Ask the field
        // that is actually there.
        if (probe && probe.code === 'NOT_FOUND') {
            return this._set('unsupported', { code: probe.code });
        }
        // Anything else (401/403/5xx/threw) is "we could not look", never "no".
        return this._set('unreachable', { stage: 'capability', status: probe && probe.status, code: probe && probe.code });
    },

    _set(state, detail) {
        this.state = state;
        this.detail = detail || null;
        try {
            window.dispatchEvent(new CustomEvent('admin-preview:change', {
                detail: { state, role: this.role, explain: this.explain() }
            }));
            if (state === 'granted') {
                window.dispatchEvent(new CustomEvent('admin-preview:ready', {
                    detail: { role: this.role }
                }));
            }
        } catch (_) { /* no window (tests) */ }

        if (state === 'unsupported' || (state === 'unreachable' && this._retried)) {
            if (typeof DebugLog !== 'undefined' && DebugLog.error) DebugLog.error('[AdminPreview]', this.explain());
            this._notify();
        }
        return state;
    },

    /**
     * A one-line notice, shown ONLY to a viewer the server already called an
     * admin. Raw console.* is banned here and DebugLog is a no-op off localhost
     * (ERR-193), so without this the failure would be genuinely silent in
     * production — which is the exact shape of ERR-227 and ERR-230.
     */
    _notify() {
        try {
            if (typeof document === 'undefined' || !document.body) return;
            if (document.getElementById('admin-preview-notice')) return;
            const el = document.createElement('div');
            el.id = 'admin-preview-notice';
            el.setAttribute('role', 'status');
            el.textContent = this.explain();
            // Individual style properties, never cssText/setAttribute('style'),
            // so the CSP's style-src cannot refuse this (ERR-230).
            el.style.position = 'fixed';
            el.style.left = '12px';
            el.style.bottom = '12px';
            el.style.zIndex = '2147483000';
            el.style.maxWidth = 'min(420px, calc(100vw - 24px))';
            el.style.padding = '10px 12px';
            el.style.borderRadius = '8px';
            el.style.background = '#7f1d1d';
            el.style.color = '#fff';
            el.style.font = '500 12px/1.45 system-ui, -apple-system, sans-serif';
            el.style.cursor = 'pointer';
            el.title = 'Click to dismiss';
            el.addEventListener('click', () => el.remove());
            document.body.appendChild(el);
        } catch (_) { /* never let a notice break a page */ }
    }
};
if (typeof window !== 'undefined') window.AdminPreview = AdminPreview;


// ─────────────────────────────────────────────────────────────────────────────
// AdminOnlyRefusal — the backend refusing an admin-only product (ERR-246)
// ═════════════════════════════════════════════════════════════════════════════
//
// ONE VOCABULARY, read in four places: the cart's add path, the pre-checkout
// validation, both order-creation paths, and the checkout discount controls.
// Written once here for the reason CompatSource and BrandSource exist (ERR-135,
// ERR-157): four copies of a switch on a string literal is four chances for one
// of them to go quietly out of date, and the one that rots is always the one
// nobody looks at.
//
// THE TWO CODES ARE RULES, NOT FAILURES. `admin-only-test-product-FE-handoff-
// sep2026.md` §4 commits to:
//
//     403 ADMIN_ONLY_PRODUCT   this product is not for sale to you
//     400 MIXED_TEST_CART      a test product may not share a cart
//
// on POST /api/cart/items, POST /api/cart/validate and POST /api/orders. Neither
// will start working if the shopper tries again, so nothing here may be routed
// into a retry, a "saved locally, will sync" message, or a proceed-anyway.
//
// THE MESSAGE IS THE BACKEND'S WHEN IT SENT ONE. The audience is genuinely
// mixed: the owner testing the buy pipeline, and — per the brief's §5 — anyone
// who has learned the product's UUID, since POST /api/cart/items takes a bare
// product_id. The server knows which of those is asking and we do not, so its
// wording wins; ours is the neutral fallback that confirms nothing.
// ─────────────────────────────────────────────────────────────────────────────
const AdminOnlyRefusal = {
    /** The codes, in one place. `is()` is the only thing that should read them. */
    CODES: ['ADMIN_ONLY_PRODUCT', 'MIXED_TEST_CART'],

    /**
     * Is this the backend refusing an admin-only product?
     *
     * Takes either shape a caller can be holding: the {ok:false, code} envelope
     * api.js returns for these two codes, or a thrown Error carrying `.code`.
     * Both are read so neither channel can go dark — the same two-shape rule as
     * isB2BCouponExcluded() in checkout-page.js, and for the same reason.
     *
     * @param {object|Error|null} source
     * @returns {boolean}
     */
    is(source) {
        if (!source || typeof source !== 'object') return false;
        const code = source.code;
        return typeof code === 'string' && this.CODES.indexOf(code) !== -1;
    },

    /** True only for the mixed-cart rule, which has a different remedy. */
    isMixed(source) {
        return !!source && typeof source === 'object' && source.code === 'MIXED_TEST_CART';
    },

    /**
     * What to show. The backend's own sentence when it sent one, ours otherwise.
     *
     * The fallbacks state the rule and offer the remedy, and neither confirms
     * that a hidden product exists — "isn't available to buy" is true whether
     * the reader is the owner or a stranger holding a guessed UUID.
     *
     * @param {object|Error|null} source
     * @returns {string}
     */
    text(source) {
        const server = (source && typeof source === 'object')
            ? (typeof source.error === 'string' && source.error.trim() ? source.error.trim()
                : (typeof source.message === 'string' && source.message.trim() ? source.message.trim() : ''))
            : '';
        if (server) return server;
        return this.isMixed(source)
            ? 'A test product has to be ordered on its own. Remove the other items from your cart, or remove the test product.'
            : 'That product isn\u2019t available to buy from the shop.';
    },

    /**
     * The line shown beside the coupon and points controls on a cart that is
     * entirely admin-only. LABELLING ONLY — it must never move a number. The
     * frontend does not price carts (cart.js:12) and the browser-side test-cart
     * shipping rule was deleted in ERR-234 precisely because it did.
     */
    DISCOUNT_HINT: 'Discounts don\u2019t apply to a test product \u2014 it\u2019s priced at the card minimum.'
};
if (typeof window !== 'undefined') window.AdminOnlyRefusal = AdminOnlyRefusal;


// ─────────────────────────────────────────────────────────────────────────────
// ProductIdentity — can a shopper tell these two cards apart?
// ═════════════════════════════════════════════════════════════════════════════
//
// THE DEFECT CLASS (ERR-195, and ERR-192/187 before it)
// ----------------------------------------------------
// On 2026-09-01 `/shop?brand=canon&category=ink&code=CI3` rendered two CMY
// 3-pack cards that were byte-identical in title, price, colour and slug:
//
//     CBCI3CMY  $14.99  CMY  BCI3CMY Compatible Ink Cartridge for Canon BCI3 BCI6 CMY 3-Pack
//     CBCI6CMY  $14.99  CMY  BCI3CMY Compatible Ink Cartridge for Canon BCI3 BCI6 CMY 3-Pack
//
// Two real, active, separately-purchasable rows. The shopper was asked to pick
// one with literally no information to pick on. This is not a rendering bug —
// the storefront printed exactly what it was given — but the storefront is
// where the customer meets it, and today the storefront has no answer for it.
//
// WHY THIS DISAMBIGUATES AND NEVER HIDES
// --------------------------------------
// The tempting fix is to collapse the group to one card. Do not. Deciding that
// two database rows are "the same product" is an assertion of identity the
// frontend cannot make and has been burned making before — the same reasoning
// that keeps the FE from asserting compatibility (ERR-135) or inferring a
// product's source from its name (ERR-157). Both rows are live and buyable; the
// one we hid would be the one the customer wanted, and the only symptom would
// be a cartridge nobody can find. So: show the SKU on the affected cards, and
// only on those cards. It is truthful, always present, it is what the product
// URL already carries, and it is what a customer quotes in an email.
//
// THE KEY IS WHAT IS *RENDERED*, NOT WHAT IS STORED
// -------------------------------------------------
// Two rows are look-alikes when the four things a card actually shows all
// match: cleaned display title, price, colour, pack type. The title goes
// through `ProductName.clean` for the same reason — that de-doubler rewrites
// titles for display (ERR-055), so it can *create* a collision that the raw
// `name` column does not have, and a check against raw `name` would miss it.
//
// PURE. No DOM, no clock, no I/O — so tests execute it rather than
// pattern-matching source text, and the live probe (`npm run probe:lookalike`)
// loads this exact function instead of re-implementing the derivation.
// ─────────────────────────────────────────────────────────────────────────────
const ProductIdentity = (function () {
    'use strict';

    const norm = (v) => String(v == null ? '' : v).toLowerCase().replace(/\s+/g, ' ').trim();

    // Price is compared as a number rounded to cents, not as a string: the two
    // list endpoints disagree on shape (`14.99` vs `"14.99"` vs `14.990`) and a
    // string compare would call an identical pair distinct and miss the defect.
    function priceKey(product) {
        const raw = product && (product.retail_price != null ? product.retail_price : product.price);
        const n = Number(raw);
        return Number.isFinite(n) ? n.toFixed(2) : '';
    }

    /**
     * The identity a shopper actually perceives on a product card.
     * @param {object} product
     * @returns {string} the composite key; '' when there is no title to compare
     */
    function cardKey(product) {
        if (!product) return '';
        // legacy, not clean: the descriptive title (ERR-341) must not move
        // look-alike grouping.
        const title = (typeof ProductName !== 'undefined' && ProductName.legacy)
            ? ProductName.legacy(product)
            : (product.name || '');
        const t = norm(title);
        if (!t) return '';                       // no title ⇒ nothing to compare
        return [t, priceKey(product), norm(product.color), norm(product.pack_type)].join(' | ');
    }

    /**
     * Group a rendered list into sets of mutually indistinguishable products.
     *
     * Order-preserving: each group lists its members in the order they appear
     * in `list`, and the groups themselves come in first-appearance order, so
     * the answer does not depend on how the caller sorted.
     *
     * @param {Array<object>} list
     * @returns {Array<Array<object>>} only groups of 2+; [] when all distinct
     */
    function lookalikeGroups(list) {
        if (!Array.isArray(list) || list.length < 2) return [];
        const buckets = new Map();
        for (const product of list) {
            const key = cardKey(product);
            if (!key) continue;
            if (!buckets.has(key)) buckets.set(key, []);
            buckets.get(key).push(product);
        }
        const out = [];
        for (const group of buckets.values()) {
            if (group.length > 1) out.push(group);
        }
        return out;
    }

    /**
     * Tag every member of every look-alike group with the disambiguator the
     * card renderers print.
     *
     * MUTATES ONE FIELD AND NOTHING ELSE. `_lookalikeSku` follows the
     * established FE-only underscore convention (`_freightOwner`,
     * `_statusDegraded`). The array is neither filtered nor reordered — the
     * caller gets back exactly the products it passed in, which is what makes
     * "never hides" a property of the code rather than a promise in a comment.
     *
     * The count comes back in the RETURN VALUE, not a log. `DebugLog` is a
     * no-op anywhere but localhost (ERR-193), so a swallowed warn would be no
     * signal at all; partial-ness belongs where a caller can act on it.
     *
     * @param {Array<object>} list
     * @returns {{groups: number, marked: number, skus: string[]}}
     */
    function markLookalikes(list) {
        const groups = lookalikeGroups(list);
        let marked = 0;
        const skus = [];
        for (const group of groups) {
            for (const product of group) {
                // A row with no SKU cannot be disambiguated by one. Leave it
                // unmarked rather than printing an empty line that says nothing
                // — silence is honest here, a blank label is not.
                const sku = product && product.sku ? String(product.sku).trim() : '';
                if (!sku) continue;
                product._lookalikeSku = sku;
                skus.push(sku);
                marked++;
            }
        }
        return { groups: groups.length, marked, skus };
    }

    return { cardKey, lookalikeGroups, markLookalikes };
})();
if (typeof window !== 'undefined') window.ProductIdentity = ProductIdentity;

// ═════════════════════════════════════════════════════════════════════════════
//
// ORDER NUMBERS ARE OPAQUE STRINGS OF VARIABLE WIDTH (ERR-198)
// ------------------------------------------------------------
// On 2026-09-01 the backend (migration 157) stopped zero-padding the daily
// sequence. Four shapes now coexist in every order list, and all four still
// resolve on every lookup endpoint:
//
//     2026090101              current   10 chars
//     20260901100             current   11 chars, >99 orders in one day
//     20260829000004          interim   14 chars, migrations 069–156
//     ORD-MMQXBRYO-6E93       legacy    pre-2026-05-18
//     ORD-MP7GA80N-C3DD9FA2EC39F1DE
//
// The backend hand-off concluded "no code changes required" because it searched
// for PARSING assumptions — a `\d{14}` regex, a `parseInt`, a length check —
// and the frontend genuinely had none. But the migration did not change how an
// order number parses. It changed the fact that order numbers were FIXED WIDTH,
// and two things rested on that without ever saying so:
//
//   1. NO ORDER NUMBER COULD BE A PREFIX OF ANOTHER. It can now: `2026090110`
//      (order 10) is a strict prefix of `20260901100` (order 100). The admin
//      order search is a substring ILIKE, so one query can return both, and two
//      call sites used to take `rows[0]` — one of them to attach a refund.
//      That is why `pickExact` exists and why nothing may bind to a near-miss.
//
//   2. TRUNCATING FOR DISPLAY WAS SAFE, because the leading 8 characters were a
//      redundant date prefix; `20260829000004`.slice(-8) → `29000004` kept the
//      whole counter. On a 10-character number the same slice eats the century
//      and prints `26090101` — not an order number, not searchable, and it
//      reads like a date. That is why `forDisplay` exists and never truncates.
//
// THE GRAMMAR IS MEASURED, NOT ASSUMED
// ------------------------------------
// Every rule below was read off the live API on 2026-09-01, not copied from the
// hand-off. `GET /api/orders/:orderNumber` validates BEFORE it authenticates,
// so the accepted grammar is observable unauthenticated: 400 = rejected,
// 401 = accepted-then-auth. `npm run probe:order-number` re-runs that sweep and
// fails if this file and the backend ever disagree — a citation is not a
// measurement, and a validator that drifts from the server refuses real orders.
//
//     digits      10–14 inclusive   (9 → 400, 15 → 400)
//     legacy      ORD-{alnum}-{4..16 hex}, UPPERCASE only (ord-… → 400)
//                 hex run: 3 → 400, 4..16 → ok, 17 → 400; lowercase hex → 400
//     whitespace  trimmed by the backend before validating
//     the date prefix is NOT checked: `20261301100` (month 13) is accepted
//
// That last line is the one to remember: a numeric order number is NOT a
// parseable date. Never slice one for a date — take the date from `created_at`
// (`party-search.js:108` does this correctly).
//
// THERE IS DELIBERATELY NO COMPARATOR HERE
// ----------------------------------------
// Sorting order numbers as strings is chronologically correct today and stops
// being correct above 99 orders in a day: '2026090199' > '20260901100' is true,
// but order 99 came first. Order lists sort on `created_at`. A test pins that no
// comparator on `order_number` exists anywhere, so this cannot be "optimised"
// back in later.
//
// PURE. No DOM, no clock, no I/O — tests execute it rather than pattern-matching
// source text, and the live probe loads this exact function instead of
// re-implementing the grammar.
// ─────────────────────────────────────────────────────────────────────────────
const OrderNumber = (function () {
    'use strict';

    /** 10–14 digits. Measured; the backend's own schema is `\d{8}\d{2,6}`. */
    const NUMERIC = /^\d{10,14}$/;

    /**
     * `ORD-{alnum}-{4..16 hex}`, uppercase only. Bounded against the live API:
     * the hex run rejects 3 and 17, accepts every length between; the id run
     * accepts 1 upward; a lowercase hex run is a 400.
     *
     * A NOTE ON HOW THIS WAS MEASURED, because the first attempt got it wrong.
     * Probing with `ORD-MMQXBRYO-6E93X` and `ORD-MMQXBRYO-GGGG` produced 400s
     * that read like a LENGTH rule — "4 or 16 only". They were nothing of the
     * kind: `X` and `G` are not hex digits, so those strings were rejected on
     * characters and the length question was never actually asked. Re-run with
     * hex-only controls the rule is a plain range. A measurement taken with a
     * bad control is not a measurement (ERR-186's lesson, one file over).
     */
    const LEGACY = /^ORD-[A-Z0-9]+-[0-9A-F]{4,16}$/;

    /**
     * The example shown to customers and operators. ONE source, so the copy in
     * `track-order.html`, `account/track-order.html`, `contact.html` and the
     * api.js JSDoc cannot drift back to a fictional shape — a test asserts every
     * example in the tree satisfies `isValid`.
     *
     * Before ERR-198 the tree carried five invented examples, none of which the
     * backend has ever minted: `ORD-ABC123-XYZ`, `ORD-1042`, `INK-78542`,
     * `INK-10432`, `ORD-ABC-1`.
     */
    const EXAMPLE = '2026090101';

    /**
     * What the customer typed, turned into what the backend accepts.
     *
     * Trims, drops a leading `#` (the site prints order numbers as `#2026090101`
     * everywhere, so people paste the hash back), and uppercases. Uppercasing is
     * a pure rescue and never a loss: digits are unaffected, and the backend
     * rejects a lowercased legacy number outright — `ord-mmqxbryo-6e93` is a
     * hard 400 today, measured, so a customer copying one out of an old email in
     * a mail client that lowercased it gets told their order does not exist.
     *
     * @param {*} value
     * @returns {string} '' when there is nothing to normalise
     */
    function normalise(value) {
        if (value == null) return '';
        return String(value).trim().replace(/^#+\s*/, '').trim().toUpperCase();
    }

    /**
     * Does this match a shape the backend will accept?
     *
     * FOR DIAGNOSIS AND COPY — NEVER TO BLOCK A SUBMISSION. The server is the
     * authority on its own grammar; a client gate that drifts from it refuses a
     * real customer holding a real order number, and it fails closed and silent.
     * `track-order-page.js` keeps its presence-only check and surfaces the
     * backend's own VALIDATION_FAILED instead.
     *
     * @param {*} value
     * @returns {boolean}
     */
    function isValid(value) {
        const v = normalise(value);
        return NUMERIC.test(v) || LEGACY.test(v);
    }

    /**
     * Whole-string equality on the normalised forms. Never a prefix, never a
     * substring, never `includes` — that is precisely the confusion this file
     * exists to prevent.
     *
     * @returns {boolean} false when either side is empty
     */
    function equals(a, b) {
        const x = normalise(a);
        return x !== '' && x === normalise(b);
    }

    /**
     * The row that IS the wanted order, or null.
     *
     * The backend's `?search=` is a case-insensitive substring match, so a query
     * for `2026090110` can legitimately return `20260901100` alongside it — or
     * instead of it, first. Callers used to take `rows[0]` and one of them
     * attached a refund to whatever came back. There is no safe guess here: an
     * order the operator did not ask for is worse than an honest miss, so a
     * near-match returns null and the caller must say it found nothing.
     *
     * @param {Array<object>} rows
     * @param {*} wanted
     * @returns {object|null}
     */
    function pickExact(rows, wanted) {
        const w = normalise(wanted);
        if (!w || !Array.isArray(rows)) return null;
        for (const row of rows) {
            if (row && normalise(row.order_number) === w) return row;
        }
        return null;
    }

    /**
     * The order number as a human must see it: WHOLE.
     *
     * Callers must not truncate. A shortened order number cannot be pasted into
     * the order search, cannot be quoted in an email, and — since the sequence
     * is no longer padded — is not even unique. Where space is tight, let CSS
     * ellipsis it: the DOM keeps the full, copyable value and the text content
     * is never a string that no order has.
     *
     * @param {*} value
     * @returns {string}
     */
    function forDisplay(value) {
        return value == null ? '' : String(value).trim();
    }

    /**
     * Which generation minted this. DIAGNOSTICS ONLY — nothing user-facing and
     * nothing that gates behaviour; all four eras are equally valid and equally
     * resolvable.
     *
     * Honest limit: exactly 14 digits is reported as 'interim' because that is
     * what every 14-digit row in the database actually is, but the grammar alone
     * cannot tell it from a hypothetical 6-digit daily sequence. Do not build
     * anything that needs that distinction to be sound.
     *
     * @param {*} value
     * @returns {'daily'|'interim'|'legacy'|'unknown'}
     */
    function era(value) {
        const v = normalise(value);
        if (LEGACY.test(v)) return 'legacy';
        if (/^\d{14}$/.test(v)) return 'interim';
        if (/^\d{10,13}$/.test(v)) return 'daily';
        return 'unknown';
    }

    return { normalise, isValid, equals, pickExact, forDisplay, era, EXAMPLE, NUMERIC, LEGACY };
})();
if (typeof window !== 'undefined') window.OrderNumber = OrderNumber;

/* ─────────────────────────────────────────────────────────────────────────────
 * QtyStepper — the quantity control beside every Add-to-Cart button (ERR-218)
 *
 * Before this, every card in the storefront added exactly one unit and the
 * shopper who wanted four clicked four times, waiting out a POST /api/cart/items
 * AND a full cart re-read between each one. `Cart.addItem` has always honoured
 * `product.quantity` and `API.addToCart` has always POSTed it — five card
 * renderers simply never passed one.
 *
 * THE − AND + NEVER TOUCH THE CART OR THE NETWORK. They move a local number.
 * Only the Add button mutates, once, with the whole quantity. That is strictly
 * fewer requests than clicking Add four times, which matters: the ERR-210 work
 * in cart.js exists because rapid repeat adds race the pricing GET and produce a
 * "we couldn't confirm today's prices" banner against a healthy backend.
 *
 * WHY THIS LIVES IN utils.js, ONCE.
 * There is no shared card renderer. products.js and shop-page.js hold two
 * deliberately duplicated card templates (products.js says so in a comment, and
 * warns that "the divergence always bites on the surface that ships the feature
 * second"), and ribbons-page.js, favourites.js and cart.js's cross-sell modal
 * hold three more. ERR-192 is the same lesson learned the expensive way: a rule
 * was relocated instead of shared and a duplicate copy ended up 2400 lines down
 * the same file. So the stepper is written once here and every surface CALLS it.
 *
 * THE LABEL IS SHORT BECAUSE THE CARD IS 162px WIDE — that is a measurement,
 * not a guess (ERR-189/196: a constant reserving space for text is a
 * measurement someone declined to take). Measured on the live shop grid:
 *
 *     shop card 162.3px → button row 140.3px
 *     "Add to Cart" at 13px/600 Inter = 71.4px of glyphs + 24px padding = 95.4px
 *     a usable [− n +] = 76px
 *     95.4 + 76 + 4px gap = 175.4px needed, 140.3px available
 *
 * To fit "Add to Cart" beside a stepper the stepper gets 41px for three
 * controls. So the visible label is "Add" / "Add 3". The ACCESSIBLE name is not
 * abbreviated — ctaAriaLabel() spells out the quantity and the product, so a
 * screen reader hears "Add 3 × LC3317BK … to cart" while the eye sees "Add 3".
 *
 * DO NOT reuse `.quantity-selector__btn--increase/--decrease` here. Cart.bindEvents
 * delegates on those at the document level and assumes a `.quantity-selector`
 * carrying a cart line's `data-item-key`; a card wearing them drives
 * _debouncedQuantityUpdate(undefined, n).
 */
const QtyStepper = (function () {
    'use strict';

    // The cart is the authority on how many of one line it will hold. Reading it
    // rather than restating it is what stops a card offering a quantity the cart
    // line then refuses — one number, not two.
    const FALLBACK_MAX = 100;

    function ceiling() {
        if (typeof Cart !== 'undefined' && Cart && Number.isFinite(Cart.MAX_QUANTITY)) {
            return Cart.MAX_QUANTITY;
        }
        return FALLBACK_MAX;
    }

    /**
     * The cap for ONE product: its stock, never above ceiling() (FE master
     * checklist item 17 — the same rule as Cart.maxQuantityFor). Unknown
     * stock ⇒ ceiling(); stock 0 ⇒ 1.
     */
    function capFor(stock) {
        const s = stock == null || stock === '' ? NaN : Number(stock);
        if (!Number.isFinite(s) || s < 0) return ceiling();
        return Math.max(1, Math.min(ceiling(), Math.floor(s)));
    }

    /** A painted stepper's own cap (data-max, from markup's `stock`), else ceiling(). */
    function limitOf(stepper) {
        const own = stepper && stepper.dataset ? Number(stepper.dataset.max) : NaN;
        return Number.isFinite(own) && own >= 1 ? Math.min(own, ceiling()) : ceiling();
    }

    function clamp(n, limit) {
        const max = Number.isFinite(limit) ? limit : ceiling();
        const v = Math.floor(Number(n));
        if (!Number.isFinite(v)) return 1;
        return Math.min(max, Math.max(1, v));
    }

    /**
     * The ONLY place the button wording exists. Same discipline as
     * ProductColors and Business.breakLabel: one vocabulary, one function.
     */
    function ctaLabel(qty) {
        const q = clamp(qty);
        return q > 1 ? 'Add ' + q : 'Add';
    }

    /**
     * The unabbreviated name, for assistive tech. The visible label is short
     * because 140px is short; the accessible name has no such constraint and
     * must not inherit the abbreviation.
     */
    function ctaAriaLabel(qty, productName) {
        const q = clamp(qty);
        const name = String(productName || '').trim();
        const what = q > 1 ? q + ' × ' + name : name;
        return name ? 'Add ' + what + ' to cart' : (q > 1 ? 'Add ' + q + ' to cart' : 'Add to cart');
    }

    /**
     * @param {object} [opts]
     * @param {number} [opts.value=1]     starting quantity
     * @param {boolean} [opts.focusable=true]  false ⇒ tabindex="-1" on every
     *        control. The search dropdown sets this: its keyboard model is
     *        aria-activedescendant on the search input, cards are role="option"
     *        and Tab closes the panel, so a focusable control inside a row would
     *        sit outside the model entirely.
     * @param {number|null} [opts.stock]  the product's `stock_quantity`; caps
     *        the stepper at it (item 17). Absent ⇒ the cart's global cap.
     */
    function markup(opts) {
        const o = opts || {};
        const max = o.stock == null ? ceiling() : capFor(o.stock);
        const value = clamp(o.value == null ? 1 : o.value, max);
        const own = max < ceiling() ? ' data-max="' + max + '"' : '';
        const tab = o.focusable === false ? ' tabindex="-1"' : '';
        // type="button" is load-bearing on BOTH buttons: the search dropdown is
        // mounted inside the search <form>, and a bare <button> defaults to
        // type="submit" per HTML5's default-button rule, which hijacks Enter in
        // the search input. Pinned by tests/search-enter-key-may2026.test.js.
        // The disabled state has to be in the MARKUP, not applied afterwards by
        // the first interaction: a freshly painted stepper sits at 1, where −
        // does nothing, and an enabled-looking button that does nothing is the
        // small version of the bug this whole change exists to remove.
        const downOff = value <= 1 ? ' disabled' : '';
        const upOff = value >= max ? ' disabled' : '';
        return '<div class="product-card__qty" data-qty-stepper' + own + '>' +
            '<button type="button" class="product-card__qty-btn" data-step="down"' + tab + downOff +
                ' aria-label="Decrease quantity">−</button>' +
            '<input type="number" class="product-card__qty-input" value="' + value + '"' +
                ' min="1" max="' + max + '" step="1" inputmode="numeric"' + tab +
                ' aria-label="Quantity">' +
            '<button type="button" class="product-card__qty-btn" data-step="up"' + tab + upOff +
                ' aria-label="Increase quantity">+</button>' +
            '</div>';
    }

    function stepperFor(el) {
        if (!el || !el.closest) return null;
        const scope = el.closest('.product-card__buy') ||
                      el.closest('.product-card') ||
                      el.closest('.favourite-item') ||
                      el.closest('.crosssell-modal__item');
        return scope ? scope.querySelector('.product-card__qty') : null;
    }

    /**
     * Quantity for the add-to-cart button `el` belongs to.
     *
     * RETURNS 1 WHEN THERE IS NO STEPPER. A surface that has not been given one
     * keeps behaving exactly as it does today rather than adding zero of
     * something — absence is not zero (ERR-063/068/150).
     */
    function read(el) {
        const stepper = stepperFor(el);
        if (!stepper) return 1;
        const input = stepper.querySelector('.product-card__qty-input');
        return input ? clamp(input.value, limitOf(stepper)) : 1;
    }

    /** Back to 1 after a successful add, and re-label the button that did it. */
    function reset(el) {
        const stepper = stepperFor(el);
        if (!stepper) return;
        const input = stepper.querySelector('.product-card__qty-input');
        if (input) input.value = '1';
        syncButtons(stepper, 1);
        relabel(stepper, 1);
    }

    function syncButtons(stepper, qty) {
        const max = limitOf(stepper);
        const down = stepper.querySelector('[data-step="down"]');
        const up = stepper.querySelector('[data-step="up"]');
        if (down) down.disabled = qty <= 1;
        if (up) up.disabled = qty >= max;
    }

    function ctaFor(stepper) {
        const scope = stepper.closest('.product-card__buy') ||
                      stepper.closest('.product-card') ||
                      stepper.closest('.favourite-item') ||
                      stepper.closest('.crosssell-modal__item');
        if (!scope) return null;
        return scope.querySelector(
            '.product-card__add-btn:not([data-action="contact"]), ' +
            '.product-card__cart-btn:not([data-action="contact"]), ' +
            '.favourite-item__add-cart, .crosssell-modal__add'
        );
    }

    function relabel(stepper, qty) {
        const cta = ctaFor(stepper);
        if (!cta) return;
        // Never fight the transient "Adding…" / "Added!" states an add path owns.
        if (cta.dataset.qsBusy === '1') return;
        const label = cta.querySelector('.product-card__cta-text');
        if (label) label.textContent = ctaLabel(qty);
        else cta.textContent = ctaLabel(qty);
        const name = cta.dataset.productName || cta.dataset.qsName || '';
        cta.setAttribute('aria-label', ctaAriaLabel(qty, name));
    }

    function apply(stepper, qty, onChange) {
        const q = clamp(qty, limitOf(stepper));
        const input = stepper.querySelector('.product-card__qty-input');
        if (input && String(input.value) !== String(q)) input.value = String(q);
        syncButtons(stepper, q);
        relabel(stepper, q);
        if (typeof onChange === 'function') {
            const card = stepper.closest('.product-card, .favourite-item, .crosssell-modal__item');
            try { onChange(q, card); } catch (e) {
                if (typeof DebugLog !== 'undefined') DebugLog.error('QtyStepper onChange failed', e);
            }
        }
        return q;
    }

    /**
     * ONE delegated listener per root, not one per button — a grid repaints
     * constantly and per-button listeners leak with it.
     *
     * Every handler stops the event. The card body is wrapped in
     * <a class="product-card__link">, so an un-stopped click on + navigates to
     * the product page mid-increment.
     *
     * ERR-228 — and "stops the event" has to mean preventDefault(). Navigation
     * is the ANCHOR'S DEFAULT ACTION, and stopPropagation() does not cancel a
     * default action: activation behaviour is not a bubbling listener, it runs
     * after dispatch unless the event was canceled. This handler guarded only
     * the two BUTTONS, so a click on the number box between them was never
     * cancelled and the card navigated to the PDP — measured on the live
     * dropdown AND on the /search grid, which has no blur-guard at all. Guard
     * the ZONE, not the buttons.
     */
    function bind(root, options) {
        const scope = root || document;
        if (!scope || !scope.addEventListener) return;
        if (scope.dataset && scope.dataset.qsBound === '1') return;
        if (scope.dataset) scope.dataset.qsBound = '1';
        const onChange = options && options.onChange;

        scope.addEventListener('click', function (e) {
            const zone = e.target.closest && e.target.closest('[data-qty-stepper]');
            if (!zone || !scope.contains(zone)) return;
            // Cancel BEFORE branching: whichever part of the stepper was hit,
            // the wrapping <a class="product-card__link"> must not navigate.
            e.preventDefault();
            e.stopPropagation();

            const btn = e.target.closest('.product-card__qty-btn');
            if (btn) {
                const stepper = btn.closest('.product-card__qty');
                if (!stepper) return;
                const input = stepper.querySelector('.product-card__qty-input');
                const current = input ? clamp(input.value, limitOf(stepper)) : 1;
                apply(stepper, btn.dataset.step === 'up' ? current + 1 : current - 1, onChange);
                return;
            }

            // Not a button: the number box itself, or the 1px wrapper around
            // it. Place the caret ourselves, because the search dropdown
            // preventDefaults mousedown to hold the panel open (search.js) and
            // that also suppresses focus — the box could be clicked and never
            // typed into. Only when focus is not already there: every other
            // grid focuses natively at mousedown, and re-selecting would throw
            // away the caret the shopper just placed.
            const input = zone.querySelector('.product-card__qty-input');
            if (input && document.activeElement !== input) {
                input.focus();
                // select() is legal on type="number"; setSelectionRange throws.
                try { input.select(); } catch (_) {}
            }
        });

        // A typed value is the bulk buyer's path: 24 is four + clicks away from
        // 20 and twenty-three from 1.
        scope.addEventListener('input', function (e) {
            const input = e.target.closest && e.target.closest('.product-card__qty-input');
            if (!input || !scope.contains(input)) return;
            e.stopPropagation();
            const stepper = input.closest('.product-card__qty');
            if (!stepper) return;
            // Mid-typing an empty box is not a quantity of 1 yet — leave it be
            // and let blur settle it, or the caret jumps while they type.
            if (input.value === '') return;
            apply(stepper, input.value, onChange);
        });

        scope.addEventListener('change', function (e) {
            const input = e.target.closest && e.target.closest('.product-card__qty-input');
            if (!input || !scope.contains(input)) return;
            e.stopPropagation();
            const stepper = input.closest('.product-card__qty');
            if (stepper) apply(stepper, input.value, onChange);
        });

        // Enter inside the quantity box must not submit the search form the
        // dropdown is mounted in, and must not navigate the card's anchor.
        scope.addEventListener('keydown', function (e) {
            const input = e.target.closest && e.target.closest('.product-card__qty-input');
            if (!input || !scope.contains(input)) return;
            if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); input.blur(); }
        });
    }

    /**
     * Wrap an already-rendered CTA in the buy row. Used by the surfaces that
     * build cards as DOM nodes (shop-page, ribbons) rather than HTML strings.
     */
    function attach(cta, opts) {
        if (!cta || !cta.parentNode) return null;
        if (cta.dataset.action === 'contact') return null;
        if (cta.closest('.product-card__buy')) return cta.closest('.product-card__buy');
        const row = document.createElement('div');
        row.className = 'product-card__buy';
        cta.parentNode.insertBefore(row, cta);
        row.insertAdjacentHTML('afterbegin', markup(opts));
        row.appendChild(cta);
        const q = clamp((opts && opts.value) || 1, limitOf(row.querySelector('.product-card__qty')));
        syncButtons(row.querySelector('.product-card__qty'), q);
        relabel(row.querySelector('.product-card__qty'), q);
        return row;
    }

    /** Mark a CTA busy so an in-flight "Adding…" is not overwritten by relabel. */
    function busy(cta, isBusy) {
        if (!cta) return;
        if (isBusy) cta.dataset.qsBusy = '1';
        else delete cta.dataset.qsBusy;
    }

    return {
        ceiling, capFor, clamp, ctaLabel, ctaAriaLabel,
        markup, read, reset, bind, attach, busy,
        _apply: apply
    };
})();
if (typeof window !== 'undefined') window.QtyStepper = QtyStepper;

/**
 * DeliveryArea — the single rule that reads "urban" or "rural" off an address.
 *
 * NZ Rural Delivery addresses carry an "RD <n>" token ("123 Someplace Road,
 * RD 2, Kaiwaka"). Rural freight is roughly double urban — $7 vs $14 in
 * Auckland, $12/$20 and $22/$30 elsewhere (js/shipping.js FEES) — so being
 * wrong costs real money in one direction and a lost sale in the other.
 *
 * A DELIBERATE PORT. The same regex lives in js/admin/utils/invoice-quote.js
 * (deliveryHintFromDraft). That file is an ES module whose suite runs it in a
 * vm sandbox with every `import` line STRIPPED, so it cannot import this one.
 * It is the same trade already taken for Business.formatPercent — see
 * admin-invoice-quote-aug2026.test.js §4, "a 53 KB script tag to import one
 * five-line formatter is the wrong trade". The two copies are held together by
 * a test that extracts both literals and compares them character for
 * character. THAT TEST is what stops them drifting, not this comment.
 *
 * IT ONLY EVER UPGRADES. classify() answers 'rural' or 'urban' to keep parity
 * with the admin helper's contract, but checkout asks looksRural(), which is
 * true ONLY on a positive match. The absence of a rural token is not evidence
 * of an urban address — and urban is already the default, so silence needs no
 * vote. Reading absence as a value is the shape behind ERR-063/068/073/075/
 * 076/149/150.
 */
const DeliveryArea = {
    URBAN: 'urban',
    RURAL: 'rural',

    /* Character-for-character the literal in admin/utils/invoice-quote.js.
       The third alternative is subsumed by the second; it is kept because
       the copies are pinned as EQUAL, and "tidying" one side breaks that. */
    RURAL_RE: /\brd\s*\d\b|\brural\b|\brural\s+delivery\b/i,

    /** True only on a positive rural signal. Never infers urban from silence. */
    looksRural(text) {
        return typeof text === 'string' && this.RURAL_RE.test(text);
    },

    /** 'rural' | 'urban' — parity with deliveryHintFromDraft's contract. */
    classify(text) {
        return this.looksRural(text) ? this.RURAL : this.URBAN;
    },

    /** 'rural' | 'urban' | null. null means "nothing to read", NOT "urban". */
    classifyOrNull(text) {
        if (typeof text !== 'string' || !text.trim()) return null;
        return this.classify(text);
    }
};
if (typeof window !== 'undefined') window.DeliveryArea = DeliveryArea;

/**
 * CLIENT BEACON (checklist 2026-10-22 items 33 + 43, ERR-369)
 * ===========================================================
 * Two first-party beacons the backend reads from `traffic_events`, through the
 * one traffic endpoint TrafficTracker already owns:
 *
 *   client_error  element = "<surface> <METHOD> <path> <status|timeout|network>"
 *                 e.g. "shop-drilldown GET /api/shop?brand=hp&printer_slug=x 429".
 *                 Sent once per distinct element per page when a catalogue read
 *                 shows its error / Retry state. traffic_events held ZERO of
 *                 these ever: 8 human Retry clicks (Safari 15.6 / iOS 15.8)
 *                 since 18 Sep, and nothing recorded which request failed.
 *   grid_ready    element = "grid_ready <ms since navigation start>". Once per
 *                 page load, when a listing grid (or a PDP's main card) shows
 *                 its first product. Tells "left before products appeared"
 *                 from "saw the prices and left".
 *
 * Enum MEASURED 2026-10-24: the endpoint lists `client_error` and `grid_ready`
 * among its accepted event_types (a bogus type 400s and names them; both
 * returned 204). BF-053's pageview|click-only enum is closed.
 *
 * WHICH request failed comes from `API.lastFailure`, written by the ONE fetch
 * layer every catalogue read goes through (api.js `_noteFailure`), so no
 * surface has to thread a status through its own call chain.
 *
 * traffic-tracker.js is injected `defer` by gtag.js, so an early beacon can
 * fire before it exists: those wait in a small queue and flush on its
 * `traffic-tracker:ready` event. Under DNT and on /admin the tracker never
 * loads and the queue simply never flushes — the same opt-outs as pageviews.
 */
const ClientBeacon = {
    ELEMENT_MAX: 512,           // the API's element limit
    FAILURE_MAX_AGE_MS: 30000,  // older than this is not the failure on screen
    _queue: [],
    _sent: new Set(),
    _gridReady: false,

    _send(type, element) {
        const el = String(element).slice(0, this.ELEMENT_MAX);
        const key = type + '\u0000' + el;
        if (this._sent.has(key)) return false;
        this._sent.add(key);
        const tt = (typeof window !== 'undefined') ? window.TrafficTracker : null;
        if (tt && typeof tt.send === 'function') tt.send(type, { element: el });
        else if (this._queue.length < 20) this._queue.push([type, el]);
        return true;
    },

    _flush() {
        const tt = (typeof window !== 'undefined') ? window.TrafficTracker : null;
        if (!tt || typeof tt.send !== 'function') return;
        const q = this._queue.splice(0);
        for (const [type, el] of q) tt.send(type, { element: el });
    },

    /**
     * The failing request as "METHOD path status", or null. Pass a failure
     * `{method, path, status}` explicitly, or let it read `API.lastFailure`
     * (only when recent — a stale one would blame the wrong request).
     */
    describe(failure) {
        let f = failure;
        if (!f && typeof API !== 'undefined' && API && API.lastFailure) {
            const lf = API.lastFailure;
            if (Date.now() - (lf.at || 0) <= this.FAILURE_MAX_AGE_MS) f = lf;
        }
        if (!f || !f.path) return null;
        return `${String(f.method || 'GET').toUpperCase()} ${f.path} ${f.status != null ? f.status : 'unknown'}`;
    },

    /**
     * Report an error state. `surface` names the screen ("shop-drilldown",
     * "search", "pdp", "cart"). With no known request the element still says
     * so ("<surface> unknown"), so a render-side failure is not silent either.
     */
    error(surface, failure) {
        const what = this.describe(failure) || 'unknown';
        return this._send('client_error', `${surface} ${what}`);
    },

    /** First product on screen, once per page load. */
    gridReady() {
        if (this._gridReady) return false;
        this._gridReady = true;
        const ms = (typeof performance !== 'undefined' && performance.now) ? Math.round(performance.now()) : 0;
        return this._send('grid_ready', `grid_ready ${ms}`);
    },
};
if (typeof window !== 'undefined') {
    window.ClientBeacon = ClientBeacon;
    if (typeof window.addEventListener === 'function') {
        window.addEventListener('traffic-tracker:ready', () => ClientBeacon._flush());
    }
}

// Export for module use (if needed in future)
if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
        $, $$, on,
        getStorage, setStorage,
        debounce,
        storageUrl,
        esc, escAttr,
        buildPrinterUrl,
        PrinterSlug,
        ProductColors,
        ProductSort,
        ProductName,
        ProductIdentity,
        SeriesCodes,
        SearchMatch,
        BrandSource,
        SaleOffer,
        CompatSource,
        canonicalizeCategory,
        TrustStats,
        ValueProps,
        PrinterName,
        DispatchCountdown,
        CouponSuggestion,
        AdminAccess,
        AdminOnlyRefusal,
        OrderNumber,
        QtyStepper,
        ClientBeacon,
        DeliveryArea
    };
}
