/**
 * MAIN.JS
 * =======
 * Main JavaScript file for InkCartridges.co.nz
 *
 * This file contains:
 * - Global site initialization
 * - Navigation functionality
 * - Header interactions
 * - Common UI behaviors
 *
 * This is a structural placeholder. Full functionality
 * will be implemented when building pages in PART 3.
 */

'use strict';

/**
 * SITE INITIALIZATION
 * ===================
 */

document.addEventListener('DOMContentLoaded', function() {
    initNavigation();
    initActiveNavLink();
    initAdminHeaderLink();
    initSearch();
    initStickyHeader();
    initCurrentYear();
    initDropdowns();
    initCartBadgeFromStorage();
    captureClickIds();
});

/**
 * Mobile sticky-header compaction (mobile-ux-audit-jul2026 §2a/§8.2).
 *
 * On mobile the whole `.site-header` is `position: sticky` (see layout.css) so
 * the search box and cart stay reachable on long PDPs/listings — the audit's
 * "search a different code" journey. Past a small scroll threshold we add
 * `.site-header--scrolled`, which collapses the tap-to-call contact chip and
 * the logo tagline so the pinned header slims toward `--header-h`. Pure
 * class-toggle; the CSS does the visual work and only inside the mobile
 * breakpoint, so desktop is untouched. Fail-soft when there's no header.
 */
function initStickyHeader() {
    const header = document.querySelector('.site-header');
    if (!header) return;
    // TWO thresholds (hysteresis), NOT one — ERR-101. The scrolled state
    // collapses the header (hides the ~44px contact row, see the
    // .site-header--scrolled block in layout.css), which shrinks the document.
    // At the bottom of a short page scrollY is pinned to maxScroll, so a
    // single threshold caused a flip-flop: cross 80 → collapse → maxScroll
    // drops ~44px → scrollY clamps below 80 → expand → pinned back above 80 →
    // collapse … every frame ("spazzing"). Separate on/off points break it.
    // Invariant: SCROLL_OFF + collapseHeightDelta(~44px) <= SCROLL_ON, so the
    // clamp can never re-cross the boundary that produced it. Keep the gap.
    const SCROLL_ON = 80;
    const SCROLL_OFF = 24;

    // HIDE ON SCROLL-DOWN, SHOW ON SCROLL-UP, below the desktop nav
    // (conversion handoff 2026-09-23 D-P0-4). The pinned header was 180px of a
    // 664px iPhone viewport — the first product card's Add button started at
    // y 881. While the shopper reads DOWN the header gets out of the way; any
    // upward scroll brings it straight back, so search and the cart are never
    // more than a flick away. Never hidden while anything inside it has focus
    // (typing in search) or the hamburger menu is open, and never in the top
    // HIDE_AFTER px. CSS does the motion (layout.css, reduced-motion aware).
    //
    // `site-header--offscreen` is set only AFTER the slide finishes (and
    // cleared only after the slide back finishes). The PDP's sticky-ATC
    // observer re-measures the header's rendered box on every class change;
    // measuring at the START of a slide would read the wrong band and could
    // retire the sticky bar onto a button the header is about to cover again
    // (ERR-280). This class is the "geometry has settled" signal.
    const HIDE_AFTER = 200;
    const DELTA = 8;
    const mq = window.matchMedia ? window.matchMedia('(max-width: 1099.98px)') : null;
    let lastY = window.scrollY;
    const canHide = function() {
        if (mq && !mq.matches) return false;
        if (header.matches(':focus-within')) return false;
        const menu = header.querySelector('.nav-menu');
        if (menu && menu.classList.contains('is-open')) return false;
        return true;
    };
    header.addEventListener('transitionend', function(e) {
        if (e.target !== header || e.propertyName !== 'transform') return;
        header.classList.toggle('site-header--offscreen', header.classList.contains('site-header--hidden'));
    });
    header.addEventListener('focusin', function() { header.classList.remove('site-header--hidden'); });

    let ticking = false;
    const apply = function() {
        ticking = false;
        const y = window.scrollY;
        if (y > SCROLL_ON) header.classList.add('site-header--scrolled');
        else if (y < SCROLL_OFF) header.classList.remove('site-header--scrolled');
        // Between OFF and ON: leave the current state as-is (the dead band).

        if (y > lastY + DELTA && y > HIDE_AFTER && canHide()) {
            header.classList.add('site-header--hidden');
        } else if (y < lastY - DELTA || y <= HIDE_AFTER || !canHide()) {
            header.classList.remove('site-header--hidden');
        }
        if (Math.abs(y - lastY) > DELTA) lastY = y;
    };
    const onScroll = function() {
        if (ticking) return;
        ticking = true;
        window.requestAnimationFrame(apply);
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    apply(); // set initial state (e.g. on a bfcache restore mid-page)
}

/**
 * Light up the nav item that matches the current URL.
 *
 * Each `.nav-menu__link` declares the path prefixes it owns via
 * `data-nav-match` (comma-separated, with "/" matching the home page only).
 * The longest matching prefix wins, so `/products/...` activates Shop rather
 * than the generic `/` home rule. This lives in JS so every page can ship
 * the same byte-identical navbar markup (see project_navbar_parity_may2026).
 */
function initActiveNavLink() {
    const links = document.querySelectorAll('.primary-nav [data-nav-match]');
    if (!links.length) return;
    const path = (window.location.pathname || '/').replace(/\/+$/, '') || '/';

    let best = null;
    let bestLen = -1;
    links.forEach(function(link) {
        const patterns = (link.getAttribute('data-nav-match') || '').split(',');
        patterns.forEach(function(raw) {
            const pat = raw.trim();
            if (!pat) return;
            const matches = (pat === '/')
                ? path === '/'
                : (path === pat || path.startsWith(pat + '/'));
            if (matches && pat.length > bestLen) {
                best = link;
                bestLen = pat.length;
            }
        });
    });
    if (best) best.classList.add('nav-menu__link--active');
}

/**
 * Reveal the header "Admin" shortcut for verified admin accounts only.
 *
 * The Admin link is NO LONGER shipped in static page markup. It used to sit
 * `hidden` in every page's header, but that exposed `href="/admin"` in the
 * public HTML source of every customer-facing page — a Google Merchant Center
 * "site quality" flag. It is now created and inserted into `.header-actions`
 * by this function ONLY after the account is verified as admin, so guests and
 * ordinary customers never receive the element at all (Jul 2026, MC audit).
 *
 * It lands at the FAR RIGHT of the brand row — appended last, past the cart —
 * so the two privileged shortcuts bracket the customer ones: Business Centre
 * first, Admin last. It briefly lived in the left column's `.header-lead`
 * (Aug 2026); that slot now holds the IC brand mark.
 *
 * Security model is unchanged: this is UI sugar, not an access gate. The
 * /admin route re-verifies the role server-side on every visit (middleware +
 * js/admin/auth.js), so a wrongly-shown link grants nothing. The authoritative
 * check here is `API.verifyAdmin()` (GET /api/admin/verify).
 *
 * UX: a per-session sessionStorage hint (`ink_admin_header_hint`, keyed to
 * the user id) makes the link appear instantly on subsequent page loads so
 * an admin doesn't watch it pop in after every navigation. The background
 * verify call always runs and reconciles the hint — so a revoked role, or a
 * stale hint, self-corrects within one page load.
 *
 * Guests and signed-in non-admins trigger no extra network request beyond
 * the single verify call (guests skip even that).
 *
 * TWO SURFACES, one reveal: the header shortcut (>=1100px) and an "Admin
 * Centre" row in the mobile nav drawer (<1100px), because the cluster cannot
 * afford a fifth icon on a phone. See ensureNavItem() below.
 */
function initAdminHeaderLink() {
    if (typeof Auth === 'undefined') return;

    var HINT_KEY = 'ink_admin_header_hint';

    // Lazily build + insert the link the first time it's needed; return the
    // existing node on subsequent calls. Kept out of static markup so the
    // /admin route is never advertised in public page source.
    function ensureLink() {
        ensureNavItem();
        var existing = document.getElementById('header-admin-link');
        if (existing) return existing;
        var actions = document.querySelector('.header-actions');
        if (!actions) return null;
        var a = document.createElement('a');
        a.href = '/admin';
        a.className = 'header-actions__item header-actions__item--admin';
        a.id = 'header-admin-link';
        a.setAttribute('aria-label', 'Admin');
        a.innerHTML = '<span class="header-actions__icon">' +
            '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>' +
            '</span><span>Admin</span>';
        // Owner 11-20 (ERR-382): Admin sits immediately LEFT of the IC mark in
        // the header lead. Pages that ship no mark (checkout/payment/account
        // auth) keep it as the last item of the action cluster.
        var mark = document.querySelector('.header-lead .header-lead__logo');
        if (mark) mark.parentNode.insertBefore(a, mark);
        else actions.appendChild(a);
        return a;
    }

    // MOBILE ENTRY POINT. The header shortcut is desktop-only: below 1100px the
    // action cluster is icon-only and a fifth 48px item does not fit the right
    // grid track, so `.header-actions__item--admin` is `display: none` there
    // (ERR-148). That left an admin on a phone with no route to /admin except
    // typing the URL. The same verified reveal therefore also drops an entry
    // into the mobile nav drawer, a vertical list with room to spare.
    //
    // Exactly ONE of the two shows at any width: the drawer entry hides at
    // >=1100px, where the cluster's shortcut appears and the drawer becomes the
    // horizontal nav row (already at its five-link width limit — the same
    // measurement that set the 1100px gate). Both are injected here, so the
    // pair cannot drift apart or double up.
    function ensureNavItem() {
        if (document.getElementById('nav-admin-item')) return;
        var menu = document.getElementById('nav-menu');
        if (!menu) return;
        var li = document.createElement('li');
        li.id = 'nav-admin-item';
        li.className = 'nav-menu__item nav-menu__item--admin';
        li.innerHTML = '<a href="/admin" class="nav-menu__link">Admin Centre</a>';
        menu.appendChild(li);
    }

    function removeLink() {
        ['header-admin-link', 'nav-admin-item'].forEach(function(id) {
            var el = document.getElementById(id);
            if (el && el.parentNode) el.parentNode.removeChild(el);
        });
    }

    function readHint() {
        try { return sessionStorage.getItem(HINT_KEY); } catch (e) { return null; }
    }
    function writeHint(value) {
        try {
            if (value) sessionStorage.setItem(HINT_KEY, value);
            else sessionStorage.removeItem(HINT_KEY);
        } catch (e) { /* sessionStorage unavailable (private mode) — ignore */ }
    }

    function evaluate() {
        // Wait for the Supabase session to be resolved before deciding.
        var ready = Auth.readyPromise || Promise.resolve();
        ready.then(function() {
            // Guests never see the link and never trigger a verify call.
            if (!Auth.isAuthenticated || !Auth.isAuthenticated()) {
                removeLink();
                writeHint(null);
                return;
            }

            var user = (Auth.getUser && Auth.getUser()) || {};
            var userId = user.id || user.email || '';

            // Instant-show from a verification earlier this session.
            if (userId && readHint() === userId) {
                ensureLink();
            }

            // Authoritative server-side role check.
            if (typeof API === 'undefined' || !API.verifyAdmin) return;
            if (!window.AdminAccess) {
                // Read directly, never behind a `?.` fallback — a guard around a
                // global that isn't there is an off switch (ERR-167). utils.js
                // loads first on every page that has main.js, so this is a broken deploy.
                if (typeof DebugLog !== 'undefined') DebugLog.error('[Admin link] AdminAccess missing — utils.js did not load');
                return;
            }
            API.verifyAdmin().then(function(res) {
                var outcome = window.AdminAccess.classify(res);
                // A NON-ANSWER MUST NOT RETRACT THE LINK (ERR-188). This used to
                // read `res.ok && res.data`, which is false for a JSON 5xx or a
                // 401 envelope too — so a backend hiccup deleted the shortcut and
                // wiped the hint, and the admin watched their own Admin link
                // vanish mid-outage. Only an authoritative answer may change it.
                if (outcome.state === 'unreachable') return;
                if (outcome.state === 'granted') {
                    ensureLink();
                    writeHint(userId || null);
                    return;
                }
                removeLink();
                writeHint(null);
            }).catch(function() {
                // The other 5xx shape: a non-JSON gateway page throws out of
                // API.request(). Same rule — no answer, no change.
            });
        });
    }

    evaluate();

    // Re-evaluate on sign-in / sign-out so the link appears or disappears
    // without a page reload.
    if (typeof Auth.onAuthStateChange === 'function') {
        Auth.onAuthStateChange(function() { evaluate(); });
    }
}

/**
 * Google Ads click ids (item 34, ERR-369). An iPhone click can land with gbraid
 * or wbraid and NO gclid; POST /api/orders takes all three and the backend picks
 * which Google gets. Kept 90 days; a NEW ad click (any id present) REPLACES ALL
 * THREE, or an old gclid beside a new gbraid credits the order to the old click.
 */
var CLICK_ID_KEYS = ['gclid', 'gbraid', 'wbraid'];
var CLICK_ID_TTL_MS = 90 * 24 * 60 * 60 * 1000;

function captureClickIds() {
    try {
        var params = new URLSearchParams(window.location.search);
        var fresh = {};
        var any = false;
        CLICK_ID_KEYS.forEach(function(k) {
            var v = (params.get(k) || '').trim().slice(0, 255);
            if (v) { fresh[k] = v; any = true; }
        });
        if (!any) return;
        CLICK_ID_KEYS.forEach(function(k) {
            if (fresh[k]) localStorage.setItem(k, fresh[k]);
            else localStorage.removeItem(k);
        });
        localStorage.setItem('gclid_expiry', String(Date.now() + CLICK_ID_TTL_MS));
    } catch (_) { /* storage blocked: no attribution, never a broken page */ }
}

/** Stored, unexpired ids, e.g. `{ gclid, gbraid }`; absent ones OMITTED. */
function getClickIds() {
    var out = {};
    try {
        var expiry = localStorage.getItem('gclid_expiry');
        if (expiry && Date.now() > Number(expiry)) {
            CLICK_ID_KEYS.forEach(function(k) { localStorage.removeItem(k); });
            localStorage.removeItem('gclid_expiry');
            return out;
        }
        CLICK_ID_KEYS.forEach(function(k) {
            var v = localStorage.getItem(k);
            if (v) out[k] = v;
        });
    } catch (_) { /* storage blocked */ }
    return out;
}

/** @returns {string|null} the stored gclid if not expired */
function getGclid() {
    return getClickIds().gclid || null;
}

/**
 * Read GA4 client ID from the _ga cookie (format: GA1.1.<client_id>).
 * Sent with checkout requests so backend can attribute orders via GA4 Measurement Protocol.
 * @returns {string|null}
 */
function getGaClientId() {
    var match = document.cookie.match(/_ga=GA\d+\.\d+\.(.+?)(?:;|$)/);
    return match ? match[1] : null;
}

/**
 * Read localStorage cart count immediately to prevent badge showing "0"
 * before Cart.init() completes (which may involve async server calls).
 */
function initCartBadgeFromStorage() {
    try {
        // Fast path: read simple integer count (no JSON parsing)
        const cachedCount = localStorage.getItem('cart_count');
        if (cachedCount) {
            const count = parseInt(cachedCount, 10);
            if (count > 0) {
                updateCartCount(count);
                return;
            }
        }
        // Fallback: parse full cart data
        const stored = localStorage.getItem('inkcartridges_cart');
        if (stored) {
            const data = JSON.parse(stored);
            const items = data.items || data;
            if (Array.isArray(items) && items.length > 0) {
                const count = items.reduce((sum, item) => sum + (item.quantity || 1), 0);
                updateCartCount(count);
            }
        }
    } catch (e) {
        // Silently fail - Cart.init() will set the correct count
    }
}


/**
 * NAVIGATION
 * ==========
 */

// Bound the open mobile drawer to the space between its top edge and the
// viewport bottom so its own overflow-y:auto (layout.css .nav-menu) can scroll
// the lower rows into reach (ERR-103). Measured, not hardcoded: the header's
// height — hence the drawer's top offset — varies across the four responsive
// modes and the scrolled/collapsed state. getBoundingClientRect forces layout,
// so .top is accurate immediately after .is-open flips display to flex.
function setNavMenuBound(navMenu, isOpen) {
    if (isOpen) {
        const top = navMenu.getBoundingClientRect().top;
        navMenu.style.maxHeight = (window.innerHeight - top) + 'px';
    } else {
        navMenu.style.maxHeight = '';
    }
}

function initNavigation() {
    const navToggle = $('.nav-toggle');
    const navMenu = $('#nav-menu');

    if (navToggle && navMenu) {
        navToggle.addEventListener('click', function() {
            const isOpen = navMenu.classList.toggle('is-open');
            navToggle.setAttribute('aria-expanded', isOpen);
            setNavMenuBound(navMenu, isOpen);
        });
    }

    // Close mobile menu when clicking outside
    document.addEventListener('click', function(e) {
        if (navMenu && navMenu.classList.contains('is-open')) {
            if (!e.target.closest('.primary-nav')) {
                navMenu.classList.remove('is-open');
                navToggle.setAttribute('aria-expanded', 'false');
                setNavMenuBound(navMenu, false);
            }
        }
    });

    // Patch 0021 (ERR-408): Escape closes the open mobile menu and hands focus
    // back to the toggle that opened it (WCAG 2.1.2 — no keyboard trap).
    document.addEventListener('keydown', function(e) {
        if (e.key !== 'Escape' || !navMenu || !navMenu.classList.contains('is-open')) return;
        navMenu.classList.remove('is-open');
        if (navToggle) {
            navToggle.setAttribute('aria-expanded', 'false');
            navToggle.focus();
        }
        setNavMenuBound(navMenu, false);
    });

    // Orientation change / resize while open: re-measure so the bound tracks
    // the new viewport height.
    window.addEventListener('resize', function() {
        if (navMenu && navMenu.classList.contains('is-open')) {
            setNavMenuBound(navMenu, true);
        }
    });


    // Handle dropdown navigation for keyboard users
    const dropdownItems = $$('.nav-menu__item--has-dropdown');
    dropdownItems.forEach(function(item) {
        const link = item.querySelector('a');
        const dropdown = item.querySelector('.nav-dropdown');

        link.addEventListener('keydown', function(e) {
            if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                const isExpanded = link.getAttribute('aria-expanded') === 'true';
                link.setAttribute('aria-expanded', !isExpanded);
            }
        });
    });
}


/**
 * MEGA PANELS
 * ===========
 * There is no initMegaPanels() here any more, and there must not be one again.
 *
 * It used to bind a second click handler to .nav-mega-toggle and read
 * `this.getAttribute('data-target')` to find the panel. `data-target` does not
 * appear in any HTML in this repo — grep it — so getElementById(null) returned
 * null and the panel half of the handler did nothing, on every page, since it
 * was written. Its outside-click escape hatch tested for `.mega-panel`, which
 * also matches nothing (the panels are #brands-mega and #ribbons-mega).
 *
 * It looked harmless because the real owner, js/mega-nav.js, is also a plain
 * toggle, so the two agreed on the first click and on the second. They stopped
 * agreeing the moment anyone clicked INSIDE an open panel: mega-nav.js:342
 * correctly leaves it open (`brandsPanel.contains(e.target)`), while this file's
 * document handler set `aria-expanded="false"` on a visibly open menu.
 *
 * That is not cosmetic: assistive tech reads that attribute, and the (since
 * retired) rewards nudge used it to decide whether to suppress itself — the
 * desync let it fire over an open mega menu, one overlay on top of another.
 *
 * mega-nav.js owns these panels: open/close, the aria state, ESC, outside
 * click, and the mobile DOM relocation into .nav-menu so a panel scrolls with
 * the drawer instead of being clipped by it. ERR-238.
 */


/**
 * SEARCH WITH AUTOCOMPLETE
 * ========================
 * Searches for products and printers, shows autocomplete suggestions
 */

let _searchJsPromise = null;

function loadSearchJs() {
    if (typeof SmartSearch !== 'undefined') return Promise.resolve(true);
    const link = document.querySelector('link[rel="prefetch"][href^="/js/search.js"]');
    if (!link) return Promise.resolve(false);
    if (!_searchJsPromise) {
        _searchJsPromise = new Promise(function(resolve) {
            const s = document.createElement('script');
            s.src = link.getAttribute('href');
            s.onload = function() { resolve(typeof SmartSearch !== 'undefined'); };
            s.onerror = function() { _searchJsPromise = null; resolve(false); };
            document.head.appendChild(s);
        });
    }
    return _searchJsPromise;
}

function attachSmartSearch(searchForm, searchInput) {
    let attached = false;
    const attach = function() {
        if (attached) return;
        attached = true;
        SmartSearch.init(searchForm, searchInput);
        // The shopper is already in the box: replay what SmartSearch missed
        // (its focus handler opens the panel; a typed query needs suggestions).
        if (document.activeElement === searchInput) {
            searchInput.dispatchEvent(new Event('focus'));
            if (searchInput.value.trim()) searchInput.dispatchEvent(new Event('input', { bubbles: true }));
        }
    };
    if (typeof SmartSearch !== 'undefined') { attach(); return; }
    const onFirstUse = function() {
        ['focus', 'pointerdown', 'touchstart'].forEach(function(ev) { searchInput.removeEventListener(ev, onFirstUse); });
        loadSearchJs().then(function(ok) {
            if (ok) attach();
            else if (typeof DebugLog !== 'undefined') {
                DebugLog.warn('[search] search.js failed to load — autocomplete disabled, submit-on-Enter still works');
            }
        });
    };
    ['focus', 'pointerdown', 'touchstart'].forEach(function(ev) { searchInput.addEventListener(ev, onFirstUse, { passive: true }); });
}

function initSearch() {
    const searchForms = $$('.search-form');
    if (!searchForms.length) return;

    searchForms.forEach(function(searchForm) {
        const searchInput = searchForm.querySelector('input[type="search"]');
        if (!searchInput) return;

        // Only apply expand/overlay animation for forms inside .primary-nav
        const primaryNav = searchForm.closest('.primary-nav');
        if (primaryNav) {
            const searchWrapper = searchForm.closest('.search-wrapper');
            // Expand the outermost element (wrapper if present, otherwise form itself)
            const expandTarget = searchWrapper || searchForm;

            searchInput.addEventListener('focus', function() {
                expandTarget.classList.add('is-expanded');
                primaryNav.classList.add('search-active');
            });

            document.addEventListener('click', function(e) {
                if (!expandTarget.contains(e.target)) {
                    expandTarget.classList.remove('is-expanded');
                    primaryNav.classList.remove('search-active');
                }
            });

            // Close search overlay on Escape key
            document.addEventListener('keydown', function(e) {
                if (e.key === 'Escape' && primaryNav.classList.contains('search-active')) {
                    expandTarget.classList.remove('is-expanded');
                    primaryNav.classList.remove('search-active');
                    searchInput.blur();
                }
            });
        }

        // Autocomplete is owned by /js/search.js (SmartSearch). Pages carry it
        // as <link rel="prefetch"> (idle priority, never competing with the
        // first screen) and it RUNS the first time a shopper reaches for the
        // box — focus, pointer or touch — so its trending-printers request
        // leaves the first screen too (mobile-speed spec fix 4, backend reply
        // 2026-10-25). The URL, cache token included, is read from that link,
        // so the deploy stamp stays the only writer of ?v= (no token in JS).
        // A page whose own <script> already defined SmartSearch inits at once.
        attachSmartSearch(searchForm, searchInput);

        // Backend /api/search/* requires q.length >= 2 (Joi). Mirror that here so
        // users can't fire a 400 — disable submit until the input has 2+ chars.
        const submitBtn = searchForm.querySelector('button[type="submit"]');
        const MIN_LEN = 2;
        const syncSubmitState = () => {
            if (!submitBtn) return;
            const q = searchInput.value.trim();
            const tooShort = q.length < MIN_LEN;
            submitBtn.disabled = tooShort;
            submitBtn.setAttribute('aria-disabled', tooShort ? 'true' : 'false');
        };
        searchInput.addEventListener('input', syncSubmitState);
        // Defense-in-depth (search-recent-chip-no-submit-jun2026.md): a
        // programmatic `value =` fires no 'input' event, so re-sync on
        // focus/change too — else a stale-disabled submit kills Enter+magnifier.
        searchInput.addEventListener('focus', syncSubmitState);
        searchInput.addEventListener('change', syncSubmitState);
        syncSubmitState();

        // Handle form submission.
        //
        // Spec (search-dropdown-routing.md, "Three-handler invariant"):
        // Search bar Enter / form submit ALWAYS goes to /search?q=<query>.
        // Do NOT branch on matched_printer here — the form has no business
        // reading dropdown state, and branching on it collapses the user's
        // disambiguation choice (e.g. q=200 matches both an Epson 200 ink
        // family AND the trailing digits of "Canon LASER SHOT LBP 5200" —
        // the dropdown surfaces both; Enter must take the user to the
        // generic search-results page so they can still choose).
        //
        // The /search route rewrites to the shop page (vercel.json), which
        // already handles ?q= via shop-page.js's search-results level.
        searchForm.addEventListener('submit', function(e) {
            e.preventDefault();
            const query = searchInput.value.trim();
            if (query.length < MIN_LEN) return;
            window.location.href = `/search?q=${encodeURIComponent(query)}`;
        });
    });
}

/**
 * DROPDOWNS
 * =========
 */

function initDropdowns() {
    // Generic dropdown initialization for select elements, etc.
    const dropdowns = $$('[data-dropdown]');

    dropdowns.forEach(function(dropdown) {
        const trigger = dropdown.querySelector('[data-dropdown-trigger]');
        const content = dropdown.querySelector('[data-dropdown-content]');

        if (trigger && content) {
            trigger.addEventListener('click', function() {
                const isOpen = content.classList.toggle('is-open');
                trigger.setAttribute('aria-expanded', isOpen);
            });
        }
    });
}


/**
 * CURRENT YEAR
 * ============
 * Updates copyright year automatically
 */

function initCurrentYear() {
    const yearElements = $$('#current-year');
    const currentYear = new Date().getFullYear();

    yearElements.forEach(function(el) {
        el.textContent = currentYear;
    });
}


/**
 * CART COUNT
 * ==========
 * Updates cart count badge
 */

function updateCartCount(count) {
    // The real header badge is `<span class="cart-badge" id="cart-count">`. This
    // selected only `.cart-count`, a class that appears in ZERO of the 29 storefront
    // headers — so this loop, and the initCartBadgeFromStorage() cold paint that
    // depends on it, were both complete no-ops and the badge showed its hardcoded
    // HTML value until Cart.init() finished (after up to 3s of waitForAuth).
    // Selector kept in sync with cart.js's own writers. (ERR-136)
    const cartCounts = $$('.cart-count, .cart-badge, #cart-count');

    cartCounts.forEach(function(el) {
        el.textContent = count;
        // The header badge is deliberately aria-hidden (mobile-parity S0.1) — the
        // accessible name lives on the enclosing link, set below. Labelling a hidden
        // node is pointless and risks a duplicate announcement.
        if (el.getAttribute('aria-hidden') !== 'true') {
            el.setAttribute('aria-label', `${count} items in cart`);
        }

        // Show/hide badge based on count
        if (count > 0) {
            el.classList.add('has-items');
            el.hidden = false;
        } else {
            el.classList.remove('has-items');
            el.hidden = true;
        }
    });

    // Keep the header cart link's accessible name in sync with the count
    // (mobile-parity-may2026 S0.1). On mobile the visible "Cart" label is
    // hidden and the badge is aria-hidden, so without this a screen reader
    // hears only "link". The audit acceptance checks aria-label ~= /cart.*\d/i.
    const n = Number(count) || 0;
    $$('a.header-actions__item[href="/cart"]').forEach(function(link) {
        link.setAttribute('aria-label', n > 0
            ? `Cart, ${n} item${n === 1 ? '' : 's'}`
            : 'Cart, empty');
    });

    // Persist count for fast-path on next page load
    try {
        localStorage.setItem('cart_count', count);
    } catch (e) {
        // Storage full or unavailable
    }
}


/**
 * TOAST NOTIFICATIONS
 * ===================
 * Display temporary messages to users
 */

function showToast(message, type = 'info', duration = 3000) {
    // Create toast element
    const toast = document.createElement('div');
    toast.className = `toast toast--${type}`;
    toast.setAttribute('role', 'alert');
    toast.innerHTML = `
        <span class="toast__message">${Security.escapeHtml(message)}</span>
        <button type="button" class="toast__close" aria-label="Close">&times;</button>
    `;

    // Add to page
    let container = $('.toast-container');
    if (!container) {
        container = document.createElement('div');
        container.className = 'toast-container';
        document.body.appendChild(container);
    }
    container.appendChild(toast);

    // Animate in
    requestAnimationFrame(function() {
        toast.classList.add('toast--visible');
    });

    // Close button
    toast.querySelector('.toast__close').addEventListener('click', function() {
        removeToast(toast);
    });

    // Auto remove
    if (duration > 0) {
        setTimeout(function() {
            removeToast(toast);
        }, duration);
    }

    return toast;
}

function removeToast(toast) {
    toast.classList.remove('toast--visible');
    toast.addEventListener('transitionend', function() {
        toast.remove();
    });
}


/**
 * INK FINDER SCROLL TARGET (ERR-137)
 * ==================================
 * The geometry lives in js/landing.js (window.InkFinderScroll) — right next
 * to the IntersectionObserver that pins .site-header, which is what made the
 * old full-viewport centring bury the card title behind ~200px of chrome.
 * landing.js ships on exactly the two pages that have the finder, so this
 * file only needs the delegating hook and a no-landing.js fallback.
 */
function scrollToInkFinder(behavior) {
    if (window.InkFinderScroll) {
        window.InkFinderScroll.scrollTo(behavior || 'smooth');
        return;
    }
    const heading = document.getElementById('ink-finder-heading');
    if (heading) heading.scrollIntoView({ behavior: behavior || 'smooth', block: 'center' });
}


/**
 * SMOOTH SCROLL
 * =============
 * Handle anchor links with smooth scrolling
 */

document.addEventListener('click', function(e) {
    const anchor = e.target.closest('a[href^="#"]');

    if (anchor) {
        const targetId = anchor.getAttribute('href');
        if (targetId === '#') return;

        const target = document.querySelector(targetId);
        if (target) {
            e.preventDefault();

            // For ink-finder, centre the whole wrapper box in the space left
            // under the pinned header (scrollToInkFinder, ERR-137).
            if (targetId === '#ink-finder-heading') {
                scrollToInkFinder('smooth');
            } else {
                target.scrollIntoView({
                    behavior: 'smooth',
                    block: 'start'
                });
            }

            // Update URL without scrolling (skip for ink-finder — keeping
            // the hash would make reloads land scrolled-down on mobile).
            if (targetId !== '#ink-finder-heading') {
                history.pushState(null, null, targetId);
            }
        }
    }
});

// Stale ink-finder hash cleanup — older builds pushed this into the URL.
// Never want a reload to land the user mid-page with the header hidden.
if (window.location.hash === '#ink-finder-heading') {
    history.replaceState(null, '', window.location.pathname + window.location.search);
    window.scrollTo({ top: 0, behavior: 'auto' });
}

// Cross-page deep-link to the ink-finder via ?scroll=ink-finder.
// Used by the "Printer Models" nav link when the user is on another page.
// (A hash would be simpler, but server redirects on clean-URL routes drop
// the fragment in some setups — a query param survives redirects cleanly.)
if (new URLSearchParams(window.location.search).get('scroll') === 'ink-finder') {
    const scrollToFinder = () => {
        scrollToInkFinder('smooth');
        // Strip the param so a later reload still lands at top.
        const params = new URLSearchParams(window.location.search);
        params.delete('scroll');
        const qs = params.toString();
        history.replaceState(null, '', window.location.pathname + (qs ? '?' + qs : ''));
    };
    if (document.readyState === 'complete') {
        setTimeout(scrollToFinder, 50);
    } else {
        window.addEventListener('load', () => setTimeout(scrollToFinder, 50), { once: true });
    }
}

// Opt out of browser scroll restoration — on the home page it leaves the
// viewport scrolled to wherever the user last was, hiding the header.
if ('scrollRestoration' in history) {
    history.scrollRestoration = 'manual';
}
