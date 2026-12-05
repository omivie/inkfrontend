/**
 * ACCOUNT.JS
 * ==========
 * Account page functionality for InkCartridges.co.nz
 * Handles loading user data, orders, addresses, and printers from API
 */

const AccountPage = {
    initialized: false,

    /**
     * The order-confirmation email's "Set up scheduled reorder" link ends, after
     * a backend confirm page and the shopper's POST, at
     * `/account?subscription=<outcome>` (handoff Oct 2026 §2.2). Nothing read the
     * param before ERR-300, so a shopper who set one up landed on a page that
     * said nothing about it. ONLY these four values are ever acted on or carried
     * through the login redirect; anything else is ignored, never reflected.
     */
    SUBSCRIPTION_OUTCOMES: {
        // Item 40 §3 (ERR-372): "scheduled reorder" read as if an order would be
        // placed. These are reminders; nothing is ordered or charged.
        created:     { type: 'success', text: 'Your reorder reminder is set up. We\'ll email you every 60 days. Nothing is ordered or charged until you check out.' },
        exists:      { type: 'success', text: 'You already have a reorder reminder for this order.' },
        unavailable: { type: 'warning', text: 'Reorder reminders aren\'t available for this order. Contact us and we\'ll help.' },
        error:       { type: 'error',   text: 'We couldn\'t set up your reorder reminder. Please try the link in your email again, or contact us.' },
    },

    /** The `subscription` param if it is one of the four outcomes, else null. */
    subscriptionOutcome() {
        const v = new URLSearchParams(window.location.search).get('subscription');
        return Object.prototype.hasOwnProperty.call(this.SUBSCRIPTION_OUTCOMES, v) ? v : null;
    },

    /** Tell the shopper what happened, then drop the param so a refresh doesn't repeat it. */
    handleSubscriptionParam() {
        const outcome = this.subscriptionOutcome();
        if (!outcome) return;
        const { type, text } = this.SUBSCRIPTION_OUTCOMES[outcome];
        if (typeof showToast === 'function') showToast(text, type, 10000);
        else this.showToast(text, type === 'error' ? 'error' : 'info');
        try {
            const url = new URL(window.location.href);
            url.searchParams.delete('subscription');
            window.history.replaceState({}, '', url.pathname + url.search + url.hash);
        } catch (_) { /* replaceState is best-effort */ }
    },

    /**
     * Initialize account page
     */
    async init() {
        if (this.initialized) return;
        this.initialized = true;

        // Wait for Auth to initialize
        await this.waitForAuth();

        // Check authentication - redirect to login if not authenticated
        if (!Auth.isAuthenticated()) {
            // Signup intent passthrough. The guest-invoice email's
            // "Sign up & claim your points" CTA points at /account; without this
            // the visitor lands on the SIGN IN tab, which is the wrong ask for
            // someone who has no account. `?intent=signup` opens the register tab
            // instead — the same `tab=register` param the retired rewards-nudge.js
            // uses, so both entry points converge (BF-011 asks the backend to
            // append it to the email link).
            //
            // Strict equality, and the value is never reflected into the URL:
            // this must not become an open redirect or a reflection sink.
            const intent = new URLSearchParams(window.location.search).get('intent');
            const tab = intent === 'signup' ? '&tab=register' : '';
            // The page's own query now survives the sign-in round trip whole
            // (patches 0017 + 0028, ERR-408): order detail needs its ?id=, and a
            // scheduled-reorder ?subscription= outcome (ERR-300) rides along.
            // It is this page's own URL, same origin; the login page passes it
            // through Security.safeRedirect, and handleSubscriptionParam still
            // shows only allowlisted outcomes.
            window.location.href = Auth.loginUrl(null, tab);
            return;
        }

        // Hard-block unverified email users — redirects to verify-email page
        const verified = await Auth.requireVerifiedEmail();
        if (!verified) return;

        // Reveal account page content (hidden by CSS until auth confirmed)
        const accountEl = document.querySelector('.account-page');
        if (accountEl) accountEl.classList.add('auth-ready');

        // Load user info into sidebar (for all account pages)
        this.loadUserInfo();

        this.handleSubscriptionParam();

        // Mobile pill-bar nav (<=1024px, ERR-099): the account nav is one
        // horizontally scrollable row — bring the current page's pill into
        // view so the active state is never hidden off-screen.
        // block:'nearest' guarantees no vertical scroll jump.
        try {
            if (window.matchMedia('(max-width: 1024px)').matches) {
                const activePill = document.querySelector('.account-nav__item--active');
                if (activePill && activePill.scrollIntoView) {
                    activePill.scrollIntoView({ block: 'nearest', inline: 'center' });
                }
                // Scroll affordance: tappable chevrons + edge fades so it's
                // obvious the row scrolls (ERR-100).
                this.initAccountNavScroll();
            }
        } catch (_) { /* non-fatal — nav still works without the auto-scroll */ }

        // Admin access is surfaced by the global header shortcut
        // (main.js#initAdminHeaderLink), reachable from every page — see
        // project_admin_header_link_may2026.

        // Load data based on current page
        const path = window.location.pathname;

        if (path.includes('/account/orders')) {
            await this.loadOrders();
        } else if (path.includes('/account/addresses')) {
            await this.loadAddresses();
            this.setupAddressModalHandlers();
        } else if (path.includes('/account/printers')) {
            await this.loadPrinters();
            this.setupPrinterModalHandlers();
            await this.handleAddParam();
        } else if (path.includes('/account/personal-details')) {
            // Personal details page — handled by its own inline script
        } else if (path.includes('/account/reviews')) {
            // My Reviews page — handled by its own controller
            // (account-reviews-page.js). Skip loadDashboard() so its
            // dashboard-only API calls don't fire here.
        } else if (path.includes('/account')) {
            await this.loadDashboard();
        }
    },

    // Printer finder state (series grouping is server-side as of May 2026 —
    // see /api/printers/by-brand/<brand>?grouped=true&exclude_non_ink=true).
    printerFinderState: {
        selectedBrand: null,
        selectedSeries: null,
        selectedModel: null,
        seriesData: [],
        modelsData: [],
        printerCache: {}
    },

    /**
     * Setup printer section handlers (inline ink-finder style)
     */
    setupPrinterModalHandlers() {
        const section = document.getElementById('add-printer-section');
        if (section) {
            const cancelBtn = document.getElementById('printer-cancel-btn');
            const saveBtn = document.getElementById('printer-save-btn');
            const closeBtn = document.getElementById('printer-modal-close-btn');
            const backdrop = section.querySelector('.printer-modal__backdrop');

            if (cancelBtn) cancelBtn.addEventListener('click', () => this.hideAddPrinterSection());
            if (saveBtn) saveBtn.addEventListener('click', () => this.savePrinter());
            if (closeBtn) closeBtn.addEventListener('click', () => this.hideAddPrinterSection());
            if (backdrop) backdrop.addEventListener('click', () => this.hideAddPrinterSection());

            // Setup brand button clicks
            const brandButtons = document.querySelectorAll('#printer-brands .ink-finder__brand-btn');
            brandButtons.forEach(btn => {
                btn.addEventListener('click', () => this.selectPrinterBrand(btn.dataset.brand));
            });

            // Setup series dropdown
            const seriesTrigger = document.getElementById('printer-series-trigger');
            const seriesDropdown = document.getElementById('printer-series-dropdown');
            if (seriesTrigger) {
                seriesTrigger.addEventListener('click', (e) => {
                    e.stopPropagation();
                    if (!seriesTrigger.disabled) {
                        this.toggleDropdown(seriesTrigger, seriesDropdown);
                    }
                });
            }
            if (seriesDropdown) {
                seriesDropdown.addEventListener('click', (e) => {
                    const option = e.target.closest('.custom-select__option');
                    if (option) {
                        this.selectPrinterSeries(option.dataset.value, option.textContent);
                    }
                });
            }

            // Setup model dropdown
            const modelTrigger = document.getElementById('printer-model-trigger');
            const modelDropdown = document.getElementById('printer-model-dropdown');
            if (modelTrigger) {
                modelTrigger.addEventListener('click', (e) => {
                    e.stopPropagation();
                    if (!modelTrigger.disabled) {
                        this.toggleDropdown(modelTrigger, modelDropdown);
                    }
                });
            }
            if (modelDropdown) {
                modelDropdown.addEventListener('click', (e) => {
                    const option = e.target.closest('.custom-select__option');
                    if (option) {
                        this.selectPrinterModel(option.dataset.value, option.textContent, option.dataset.fullName);
                    }
                });
            }

            // Close dropdowns when clicking outside
            document.addEventListener('click', (e) => {
                if (!e.target.closest('.custom-select')) {
                    this.closeAllDropdowns();
                }
            });
        }

        // Delete printer modal
        const deleteModal = document.getElementById('delete-printer-modal');
        if (deleteModal) {
            const cancelBtn = document.getElementById('delete-printer-cancel-btn');
            const confirmBtn = document.getElementById('delete-printer-confirm-btn');
            const backdrop = deleteModal.querySelector('.modal__backdrop');

            if (cancelBtn) cancelBtn.addEventListener('click', () => this.closeDeletePrinterModal());
            if (backdrop) backdrop.addEventListener('click', () => this.closeDeletePrinterModal());
            if (confirmBtn) confirmBtn.addEventListener('click', () => this.deletePrinter());
        }

        // Escape key to close modals and dropdowns
        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') {
                const addSection = document.getElementById('add-printer-section');
                if (addSection && !addSection.hidden) this.hideAddPrinterSection();
                if (deleteModal && !deleteModal.hidden) this.closeDeletePrinterModal();
                this.closeAllDropdowns();
            }
        });

        // Add printer buttons
        const addBtn = document.getElementById('add-printer-btn');
        const addEmptyBtn = document.getElementById('add-printer-empty-btn');
        if (addBtn) addBtn.addEventListener('click', () => this.showAddPrinterSection());
        if (addEmptyBtn) addEmptyBtn.addEventListener('click', () => this.showAddPrinterSection());
    },

    /**
     * Toggle dropdown open/close
     */
    toggleDropdown(trigger, dropdown) {
        const isOpen = trigger.getAttribute('aria-expanded') === 'true';
        if (isOpen) {
            trigger.setAttribute('aria-expanded', 'false');
            trigger.parentElement.classList.remove('custom-select--open');
        } else {
            this.closeAllDropdowns();
            trigger.setAttribute('aria-expanded', 'true');
            trigger.parentElement.classList.add('custom-select--open');

            // Scroll the parent step into center of modal
            const step = trigger.closest('.ink-finder__step');
            if (step) {
                const stepIndex = [...step.parentElement.children].indexOf(step);
                this.scrollPrinterStepIntoView(stepIndex + 1);
            }
        }
    },

    /**
     * Close all dropdowns
     */
    closeAllDropdowns() {
        const seriesTrigger = document.getElementById('printer-series-trigger');
        const modelTrigger = document.getElementById('printer-model-trigger');

        if (seriesTrigger) {
            seriesTrigger.setAttribute('aria-expanded', 'false');
            seriesTrigger.parentElement?.classList.remove('custom-select--open');
        }
        if (modelTrigger) {
            modelTrigger.setAttribute('aria-expanded', 'false');
            modelTrigger.parentElement?.classList.remove('custom-select--open');
        }
    },

    /**
     * Select printer brand
     */
    async selectPrinterBrand(brand) {
        const state = this.printerFinderState;
        state.selectedBrand = brand;
        state.selectedSeries = null;
        state.selectedModel = null;

        // Update brand button states
        document.querySelectorAll('#printer-brands .ink-finder__brand-btn').forEach(btn => {
            btn.classList.toggle('ink-finder__brand-btn--selected', btn.dataset.brand === brand);
        });

        // Update step states
        this.updatePrinterFinderSteps();

        // Show loading state
        const seriesTrigger = document.getElementById('printer-series-trigger');
        const modelTrigger = document.getElementById('printer-model-trigger');
        seriesTrigger.querySelector('.custom-select__value').textContent = 'Loading series...';
        seriesTrigger.disabled = true;
        modelTrigger.querySelector('.custom-select__value').textContent = '← Select series';
        modelTrigger.disabled = true;
        document.getElementById('printer-save-btn').disabled = true;

        // Hide action row when changing brand
        const actionRow = document.getElementById('printer-action-row');
        if (actionRow) actionRow.hidden = true;

        // Load printers for this brand
        const series = await this.loadPrintersForBrand(brand);
        state.seriesData = series;

        if (series.length === 0) {
            seriesTrigger.querySelector('.custom-select__value').textContent = 'No printers found';
            return;
        }

        // Populate series dropdown
        this.populateDropdown('printer-series-dropdown', series, true);
        seriesTrigger.querySelector('.custom-select__value').textContent = 'Select Series';
        seriesTrigger.disabled = false;

        this.updatePrinterFinderSteps();
        this.scrollPrinterStepIntoView(2);
    },

    /**
     * Load printers for a brand. The backend returns the dropdown shape
     * directly (series_groups[] with embedded models[]) — see api.js
     * getPrintersByBrand for the full contract. We just rename fields to what
     * the existing renderer expects.
     *
     * History: pre-May-2026 the frontend pulled a flat printer list and ran
     * its own ~600-line series taxonomy + ink/toner classifier (printer-data.js
     * SERIES_PATTERNS, getSeriesForModel, isInkToner, groupPrintersBySeries).
     * That whole pipeline is now server-side.
     */
    async loadPrintersForBrand(brand) {
        const state = this.printerFinderState;
        if (state.printerCache[brand]) {
            return state.printerCache[brand];
        }

        let groups = [];
        try {
            const response = await API.getPrintersByBrand(brand);
            if (response && response.ok && response.data) {
                groups = response.data.series_groups || [];
            }
        } catch (error) {
            // API failed — fall through to static fallback below.
        }

        if (groups.length > 0) {
            const series = groups.map(g => ({
                id: g.id,
                name: g.name,
                models: (g.models || []).map(m => ({
                    id: m.slug,
                    name: m.model_name,
                    fullName: m.full_name,
                    slug: m.slug,
                    printerId: m.id
                }))
            }));
            state.printerCache[brand] = series;
            return series;
        }

        // Offline fallback: small hand-curated static set. Only fires when
        // the API itself is down.
        const series = this.groupStaticPrinters(this.getStaticPrintersForBrand(brand));
        state.printerCache[brand] = series;
        return series;
    },

    /**
     * Group flat static printers into series_groups shape (offline fallback only).
     */
    groupStaticPrinters(printers) {
        const map = new Map();
        printers.forEach(p => {
            if (!map.has(p.seriesId)) {
                map.set(p.seriesId, { id: p.seriesId, name: p.seriesName, models: [] });
            }
            map.get(p.seriesId).models.push({
                id: p.id,
                name: p.name,
                fullName: p.fullName,
                slug: p.id
            });
        });
        return Array.from(map.values()).sort((a, b) => a.name.localeCompare(b.name));
    },


    /**
     * Static printer data fallback
     *
     * INTENTIONAL FALLBACK: This static data is used when the /api/printers endpoint
     * is unavailable. Once the backend printers API is implemented, this data will
     * only be used as a fallback for offline/error scenarios. The primary source
     * of printer data should always be the server API.
     *
     * This matches the fallback data in ink-finder.js for consistency.
     */
    getStaticPrintersForBrand(brand) {
        const staticData = {
            brother: [
                // DCP Series
                { id: 'dcp-150c', name: 'DCP-150C', fullName: 'Brother DCP-150C', seriesId: 'dcp', seriesName: 'DCP Series (Digital Copier)' },
                { id: 'dcp-330c', name: 'DCP-330C', fullName: 'Brother DCP-330C', seriesId: 'dcp', seriesName: 'DCP Series (Digital Copier)' },
                { id: 'dcp-350c', name: 'DCP-350C', fullName: 'Brother DCP-350C', seriesId: 'dcp', seriesName: 'DCP Series (Digital Copier)' },
                { id: 'dcp-540cn', name: 'DCP-540CN', fullName: 'Brother DCP-540CN', seriesId: 'dcp', seriesName: 'DCP Series (Digital Copier)' },
                { id: 'dcp-560cn', name: 'DCP-560CN', fullName: 'Brother DCP-560CN', seriesId: 'dcp', seriesName: 'DCP Series (Digital Copier)' },
                { id: 'dcp-750cw', name: 'DCP-750CW', fullName: 'Brother DCP-750CW', seriesId: 'dcp', seriesName: 'DCP Series (Digital Copier)' },
                { id: 'dcp-770cw', name: 'DCP-770CW', fullName: 'Brother DCP-770CW', seriesId: 'dcp', seriesName: 'DCP Series (Digital Copier)' },
                { id: 'dcp-j125', name: 'DCP-J125', fullName: 'Brother DCP-J125', seriesId: 'dcp', seriesName: 'DCP Series (Digital Copier)' },
                { id: 'dcp-j140w', name: 'DCP-J140W', fullName: 'Brother DCP-J140W', seriesId: 'dcp', seriesName: 'DCP Series (Digital Copier)' },
                { id: 'dcp-j315w', name: 'DCP-J315W', fullName: 'Brother DCP-J315W', seriesId: 'dcp', seriesName: 'DCP Series (Digital Copier)' },
                { id: 'dcp-j515w', name: 'DCP-J515W', fullName: 'Brother DCP-J515W', seriesId: 'dcp', seriesName: 'DCP Series (Digital Copier)' },
                { id: 'dcp-j715w', name: 'DCP-J715W', fullName: 'Brother DCP-J715W', seriesId: 'dcp', seriesName: 'DCP Series (Digital Copier)' },
                // MFC Series
                { id: 'mfc-230c', name: 'MFC-230C', fullName: 'Brother MFC-230C', seriesId: 'mfc', seriesName: 'MFC Series (Multi-Function)' },
                { id: 'mfc-240c', name: 'MFC-240C', fullName: 'Brother MFC-240C', seriesId: 'mfc', seriesName: 'MFC Series (Multi-Function)' },
                { id: 'mfc-260c', name: 'MFC-260C', fullName: 'Brother MFC-260C', seriesId: 'mfc', seriesName: 'MFC Series (Multi-Function)' },
                { id: 'mfc-440cn', name: 'MFC-440CN', fullName: 'Brother MFC-440CN', seriesId: 'mfc', seriesName: 'MFC Series (Multi-Function)' },
                { id: 'mfc-465cn', name: 'MFC-465CN', fullName: 'Brother MFC-465CN', seriesId: 'mfc', seriesName: 'MFC Series (Multi-Function)' },
                { id: 'mfc-5460cn', name: 'MFC-5460CN', fullName: 'Brother MFC-5460CN', seriesId: 'mfc', seriesName: 'MFC Series (Multi-Function)' },
                { id: 'mfc-5860cn', name: 'MFC-5860CN', fullName: 'Brother MFC-5860CN', seriesId: 'mfc', seriesName: 'MFC Series (Multi-Function)' },
                { id: 'mfc-665cw', name: 'MFC-665CW', fullName: 'Brother MFC-665CW', seriesId: 'mfc', seriesName: 'MFC Series (Multi-Function)' },
                { id: 'mfc-685cw', name: 'MFC-685CW', fullName: 'Brother MFC-685CW', seriesId: 'mfc', seriesName: 'MFC Series (Multi-Function)' },
                { id: 'mfc-845cw', name: 'MFC-845CW', fullName: 'Brother MFC-845CW', seriesId: 'mfc', seriesName: 'MFC Series (Multi-Function)' },
                { id: 'mfc-885cw', name: 'MFC-885CW', fullName: 'Brother MFC-885CW', seriesId: 'mfc', seriesName: 'MFC Series (Multi-Function)' },
                { id: 'mfc-j220', name: 'MFC-J220', fullName: 'Brother MFC-J220', seriesId: 'mfc', seriesName: 'MFC Series (Multi-Function)' },
                { id: 'mfc-j265w', name: 'MFC-J265W', fullName: 'Brother MFC-J265W', seriesId: 'mfc', seriesName: 'MFC Series (Multi-Function)' },
                { id: 'mfc-j410', name: 'MFC-J410', fullName: 'Brother MFC-J410', seriesId: 'mfc', seriesName: 'MFC Series (Multi-Function)' },
                { id: 'mfc-j415w', name: 'MFC-J415W', fullName: 'Brother MFC-J415W', seriesId: 'mfc', seriesName: 'MFC Series (Multi-Function)' },
                { id: 'mfc-j615w', name: 'MFC-J615W', fullName: 'Brother MFC-J615W', seriesId: 'mfc', seriesName: 'MFC Series (Multi-Function)' },
                // HL Series
                { id: 'hl-2140', name: 'HL-2140', fullName: 'Brother HL-2140', seriesId: 'hl', seriesName: 'HL Series (Laser Printer)' },
                { id: 'hl-2170w', name: 'HL-2170W', fullName: 'Brother HL-2170W', seriesId: 'hl', seriesName: 'HL Series (Laser Printer)' },
                { id: 'hl-2240', name: 'HL-2240', fullName: 'Brother HL-2240', seriesId: 'hl', seriesName: 'HL Series (Laser Printer)' },
                { id: 'hl-2240d', name: 'HL-2240D', fullName: 'Brother HL-2240D', seriesId: 'hl', seriesName: 'HL Series (Laser Printer)' },
                { id: 'hl-2270dw', name: 'HL-2270DW', fullName: 'Brother HL-2270DW', seriesId: 'hl', seriesName: 'HL Series (Laser Printer)' },
                { id: 'hl-3040cn', name: 'HL-3040CN', fullName: 'Brother HL-3040CN', seriesId: 'hl', seriesName: 'HL Series (Laser Printer)' },
                { id: 'hl-3070cw', name: 'HL-3070CW', fullName: 'Brother HL-3070CW', seriesId: 'hl', seriesName: 'HL Series (Laser Printer)' },
                { id: 'hl-4040cn', name: 'HL-4040CN', fullName: 'Brother HL-4040CN', seriesId: 'hl', seriesName: 'HL Series (Laser Printer)' },
                { id: 'hl-4070cdw', name: 'HL-4070CDW', fullName: 'Brother HL-4070CDW', seriesId: 'hl', seriesName: 'HL Series (Laser Printer)' }
            ],
            canon: [
                // PIXMA Series
                { id: 'pixma-ip4850', name: 'PIXMA iP4850', fullName: 'Canon PIXMA iP4850', seriesId: 'pixma', seriesName: 'PIXMA Series' },
                { id: 'pixma-ip4950', name: 'PIXMA iP4950', fullName: 'Canon PIXMA iP4950', seriesId: 'pixma', seriesName: 'PIXMA Series' },
                { id: 'pixma-mg5150', name: 'PIXMA MG5150', fullName: 'Canon PIXMA MG5150', seriesId: 'pixma', seriesName: 'PIXMA Series' },
                { id: 'pixma-mg5250', name: 'PIXMA MG5250', fullName: 'Canon PIXMA MG5250', seriesId: 'pixma', seriesName: 'PIXMA Series' },
                { id: 'pixma-mg5350', name: 'PIXMA MG5350', fullName: 'Canon PIXMA MG5350', seriesId: 'pixma', seriesName: 'PIXMA Series' },
                { id: 'pixma-mg6150', name: 'PIXMA MG6150', fullName: 'Canon PIXMA MG6150', seriesId: 'pixma', seriesName: 'PIXMA Series' },
                { id: 'pixma-mg6250', name: 'PIXMA MG6250', fullName: 'Canon PIXMA MG6250', seriesId: 'pixma', seriesName: 'PIXMA Series' },
                { id: 'pixma-mg8150', name: 'PIXMA MG8150', fullName: 'Canon PIXMA MG8150', seriesId: 'pixma', seriesName: 'PIXMA Series' },
                { id: 'pixma-mx885', name: 'PIXMA MX885', fullName: 'Canon PIXMA MX885', seriesId: 'pixma', seriesName: 'PIXMA Series' },
                { id: 'pixma-mx895', name: 'PIXMA MX895', fullName: 'Canon PIXMA MX895', seriesId: 'pixma', seriesName: 'PIXMA Series' },
                // MAXIFY Series
                { id: 'maxify-mb2050', name: 'MAXIFY MB2050', fullName: 'Canon MAXIFY MB2050', seriesId: 'maxify', seriesName: 'MAXIFY Series' },
                { id: 'maxify-mb2350', name: 'MAXIFY MB2350', fullName: 'Canon MAXIFY MB2350', seriesId: 'maxify', seriesName: 'MAXIFY Series' },
                { id: 'maxify-mb5050', name: 'MAXIFY MB5050', fullName: 'Canon MAXIFY MB5050', seriesId: 'maxify', seriesName: 'MAXIFY Series' },
                { id: 'maxify-mb5350', name: 'MAXIFY MB5350', fullName: 'Canon MAXIFY MB5350', seriesId: 'maxify', seriesName: 'MAXIFY Series' }
            ],
            epson: [
                // XP Series
                { id: 'xp-200', name: 'XP-200', fullName: 'Epson XP-200', seriesId: 'xp', seriesName: 'XP Series' },
                { id: 'xp-300', name: 'XP-300', fullName: 'Epson XP-300', seriesId: 'xp', seriesName: 'XP Series' },
                { id: 'xp-310', name: 'XP-310', fullName: 'Epson XP-310', seriesId: 'xp', seriesName: 'XP Series' },
                { id: 'xp-400', name: 'XP-400', fullName: 'Epson XP-400', seriesId: 'xp', seriesName: 'XP Series' },
                { id: 'xp-410', name: 'XP-410', fullName: 'Epson XP-410', seriesId: 'xp', seriesName: 'XP Series' },
                { id: 'xp-600', name: 'XP-600', fullName: 'Epson XP-600', seriesId: 'xp', seriesName: 'XP Series' },
                { id: 'xp-610', name: 'XP-610', fullName: 'Epson XP-610', seriesId: 'xp', seriesName: 'XP Series' },
                { id: 'xp-800', name: 'XP-800', fullName: 'Epson XP-800', seriesId: 'xp', seriesName: 'XP Series' },
                { id: 'xp-810', name: 'XP-810', fullName: 'Epson XP-810', seriesId: 'xp', seriesName: 'XP Series' },
                // WorkForce Series
                { id: 'wf-2520', name: 'WF-2520', fullName: 'Epson WF-2520', seriesId: 'wf', seriesName: 'WorkForce Series' },
                { id: 'wf-2530', name: 'WF-2530', fullName: 'Epson WF-2530', seriesId: 'wf', seriesName: 'WorkForce Series' },
                { id: 'wf-2540', name: 'WF-2540', fullName: 'Epson WF-2540', seriesId: 'wf', seriesName: 'WorkForce Series' },
                { id: 'wf-3520', name: 'WF-3520', fullName: 'Epson WF-3520', seriesId: 'wf', seriesName: 'WorkForce Series' },
                { id: 'wf-3540', name: 'WF-3540', fullName: 'Epson WF-3540', seriesId: 'wf', seriesName: 'WorkForce Series' },
                { id: 'wf-7510', name: 'WF-7510', fullName: 'Epson WF-7510', seriesId: 'wf', seriesName: 'WorkForce Series' },
                { id: 'wf-7520', name: 'WF-7520', fullName: 'Epson WF-7520', seriesId: 'wf', seriesName: 'WorkForce Series' }
            ],
            hp: [
                // DeskJet Series
                { id: 'deskjet-1000', name: 'DeskJet 1000', fullName: 'HP DeskJet 1000', seriesId: 'deskjet', seriesName: 'DeskJet Series' },
                { id: 'deskjet-2050', name: 'DeskJet 2050', fullName: 'HP DeskJet 2050', seriesId: 'deskjet', seriesName: 'DeskJet Series' },
                { id: 'deskjet-3050', name: 'DeskJet 3050', fullName: 'HP DeskJet 3050', seriesId: 'deskjet', seriesName: 'DeskJet Series' },
                { id: 'deskjet-3520', name: 'DeskJet 3520', fullName: 'HP DeskJet 3520', seriesId: 'deskjet', seriesName: 'DeskJet Series' },
                // ENVY Series
                { id: 'envy-4500', name: 'ENVY 4500', fullName: 'HP ENVY 4500', seriesId: 'envy', seriesName: 'ENVY Series' },
                { id: 'envy-5530', name: 'ENVY 5530', fullName: 'HP ENVY 5530', seriesId: 'envy', seriesName: 'ENVY Series' },
                { id: 'envy-5540', name: 'ENVY 5540', fullName: 'HP ENVY 5540', seriesId: 'envy', seriesName: 'ENVY Series' },
                { id: 'envy-7640', name: 'ENVY 7640', fullName: 'HP ENVY 7640', seriesId: 'envy', seriesName: 'ENVY Series' },
                // OfficeJet Series
                { id: 'officejet-4630', name: 'OfficeJet 4630', fullName: 'HP OfficeJet 4630', seriesId: 'officejet', seriesName: 'OfficeJet Series' },
                { id: 'officejet-6600', name: 'OfficeJet 6600', fullName: 'HP OfficeJet 6600', seriesId: 'officejet', seriesName: 'OfficeJet Series' },
                { id: 'officejet-8600', name: 'OfficeJet 8600', fullName: 'HP OfficeJet 8600', seriesId: 'officejet', seriesName: 'OfficeJet Series' },
                // LaserJet Series
                { id: 'laserjet-p1102', name: 'LaserJet P1102', fullName: 'HP LaserJet P1102', seriesId: 'laserjet', seriesName: 'LaserJet Series' },
                { id: 'laserjet-p2035', name: 'LaserJet P2035', fullName: 'HP LaserJet P2035', seriesId: 'laserjet', seriesName: 'LaserJet Series' },
                { id: 'laserjet-pro-m1212nf', name: 'LaserJet Pro M1212nf', fullName: 'HP LaserJet Pro M1212nf', seriesId: 'laserjet', seriesName: 'LaserJet Series' }
            ],
            samsung: [
                // Xpress Series
                { id: 'xpress-m2020', name: 'Xpress M2020', fullName: 'Samsung Xpress M2020', seriesId: 'xpress', seriesName: 'Xpress Series' },
                { id: 'xpress-m2070', name: 'Xpress M2070', fullName: 'Samsung Xpress M2070', seriesId: 'xpress', seriesName: 'Xpress Series' },
                { id: 'xpress-c460fw', name: 'Xpress C460FW', fullName: 'Samsung Xpress C460FW', seriesId: 'xpress', seriesName: 'Xpress Series' },
                // CLP Series
                { id: 'clp-365', name: 'CLP-365', fullName: 'Samsung CLP-365', seriesId: 'clp', seriesName: 'CLP Series' },
                { id: 'clp-415n', name: 'CLP-415N', fullName: 'Samsung CLP-415N', seriesId: 'clp', seriesName: 'CLP Series' },
                // CLX Series
                { id: 'clx-3305', name: 'CLX-3305', fullName: 'Samsung CLX-3305', seriesId: 'clx', seriesName: 'CLX Series' },
                { id: 'clx-4195fn', name: 'CLX-4195FN', fullName: 'Samsung CLX-4195FN', seriesId: 'clx', seriesName: 'CLX Series' },
                // ML Series
                { id: 'ml-2165', name: 'ML-2165', fullName: 'Samsung ML-2165', seriesId: 'ml', seriesName: 'ML Series' },
                { id: 'ml-2955nd', name: 'ML-2955ND', fullName: 'Samsung ML-2955ND', seriesId: 'ml', seriesName: 'ML Series' }
            ],
            lexmark: [
                // CX Series
                { id: 'cx310dn', name: 'CX310dn', fullName: 'Lexmark CX310dn', seriesId: 'cx', seriesName: 'CX Series (Color MFP)' },
                { id: 'cx410de', name: 'CX410de', fullName: 'Lexmark CX410de', seriesId: 'cx', seriesName: 'CX Series (Color MFP)' },
                { id: 'cx510de', name: 'CX510de', fullName: 'Lexmark CX510de', seriesId: 'cx', seriesName: 'CX Series (Color MFP)' },
                // CS Series
                { id: 'cs310dn', name: 'CS310dn', fullName: 'Lexmark CS310dn', seriesId: 'cs', seriesName: 'CS Series (Color Laser)' },
                { id: 'cs410dn', name: 'CS410dn', fullName: 'Lexmark CS410dn', seriesId: 'cs', seriesName: 'CS Series (Color Laser)' },
                { id: 'cs510de', name: 'CS510de', fullName: 'Lexmark CS510de', seriesId: 'cs', seriesName: 'CS Series (Color Laser)' },
                // MX Series
                { id: 'mx310dn', name: 'MX310dn', fullName: 'Lexmark MX310dn', seriesId: 'mx', seriesName: 'MX Series (Mono MFP)' },
                { id: 'mx410de', name: 'MX410de', fullName: 'Lexmark MX410de', seriesId: 'mx', seriesName: 'MX Series (Mono MFP)' },
                { id: 'mx510de', name: 'MX510de', fullName: 'Lexmark MX510de', seriesId: 'mx', seriesName: 'MX Series (Mono MFP)' },
                // MS Series
                { id: 'ms310dn', name: 'MS310dn', fullName: 'Lexmark MS310dn', seriesId: 'ms', seriesName: 'MS Series (Mono Laser)' },
                { id: 'ms410dn', name: 'MS410dn', fullName: 'Lexmark MS410dn', seriesId: 'ms', seriesName: 'MS Series (Mono Laser)' },
                { id: 'ms510dn', name: 'MS510dn', fullName: 'Lexmark MS510dn', seriesId: 'ms', seriesName: 'MS Series (Mono Laser)' }
            ],
            oki: [
                // C Series
                { id: 'c332dn', name: 'C332dn', fullName: 'OKI C332dn', seriesId: 'c', seriesName: 'C Series (Color)' },
                { id: 'c532dn', name: 'C532dn', fullName: 'OKI C532dn', seriesId: 'c', seriesName: 'C Series (Color)' },
                { id: 'c612dn', name: 'C612dn', fullName: 'OKI C612dn', seriesId: 'c', seriesName: 'C Series (Color)' },
                // MC Series
                { id: 'mc363dn', name: 'MC363dn', fullName: 'OKI MC363dn', seriesId: 'mc', seriesName: 'MC Series (Color MFP)' },
                { id: 'mc563dn', name: 'MC563dn', fullName: 'OKI MC563dn', seriesId: 'mc', seriesName: 'MC Series (Color MFP)' },
                // B Series
                { id: 'b432dn', name: 'B432dn', fullName: 'OKI B432dn', seriesId: 'b', seriesName: 'B Series (Mono)' },
                { id: 'b512dn', name: 'B512dn', fullName: 'OKI B512dn', seriesId: 'b', seriesName: 'B Series (Mono)' },
                // MB Series
                { id: 'mb472dnw', name: 'MB472dnw', fullName: 'OKI MB472dnw', seriesId: 'mb', seriesName: 'MB Series (Mono MFP)' },
                { id: 'mb492dn', name: 'MB492dn', fullName: 'OKI MB492dn', seriesId: 'mb', seriesName: 'MB Series (Mono MFP)' }
            ],
            'fuji-xerox': [
                // DocuPrint Series
                { id: 'docuprint-cp305d', name: 'DocuPrint CP305d', fullName: 'Fuji Xerox DocuPrint CP305d', seriesId: 'docuprint', seriesName: 'DocuPrint Series' },
                { id: 'docuprint-cm305df', name: 'DocuPrint CM305df', fullName: 'Fuji Xerox DocuPrint CM305df', seriesId: 'docuprint', seriesName: 'DocuPrint Series' },
                { id: 'docuprint-p355d', name: 'DocuPrint P355d', fullName: 'Fuji Xerox DocuPrint P355d', seriesId: 'docuprint', seriesName: 'DocuPrint Series' },
                { id: 'docuprint-m355df', name: 'DocuPrint M355df', fullName: 'Fuji Xerox DocuPrint M355df', seriesId: 'docuprint', seriesName: 'DocuPrint Series' },
                { id: 'docuprint-cp405d', name: 'DocuPrint CP405d', fullName: 'Fuji Xerox DocuPrint CP405d', seriesId: 'docuprint', seriesName: 'DocuPrint Series' },
                { id: 'docuprint-cm405df', name: 'DocuPrint CM405df', fullName: 'Fuji Xerox DocuPrint CM405df', seriesId: 'docuprint', seriesName: 'DocuPrint Series' },
                // DocuCentre Series
                { id: 'docucentre-sc2020', name: 'DocuCentre SC2020', fullName: 'Fuji Xerox DocuCentre SC2020', seriesId: 'docucentre', seriesName: 'DocuCentre Series' }
            ],
            kyocera: [
                // ECOSYS Series
                { id: 'ecosys-p2235dn', name: 'ECOSYS P2235dn', fullName: 'Kyocera ECOSYS P2235dn', seriesId: 'ecosys', seriesName: 'ECOSYS Series' },
                { id: 'ecosys-p5021cdn', name: 'ECOSYS P5021cdn', fullName: 'Kyocera ECOSYS P5021cdn', seriesId: 'ecosys', seriesName: 'ECOSYS Series' },
                { id: 'ecosys-m2040dn', name: 'ECOSYS M2040dn', fullName: 'Kyocera ECOSYS M2040dn', seriesId: 'ecosys', seriesName: 'ECOSYS Series' },
                { id: 'ecosys-m5521cdn', name: 'ECOSYS M5521cdn', fullName: 'Kyocera ECOSYS M5521cdn', seriesId: 'ecosys', seriesName: 'ECOSYS Series' },
                // TASKalfa Series
                { id: 'taskalfa-2552ci', name: 'TASKalfa 2552ci', fullName: 'Kyocera TASKalfa 2552ci', seriesId: 'taskalfa', seriesName: 'TASKalfa Series' },
                { id: 'taskalfa-3252ci', name: 'TASKalfa 3252ci', fullName: 'Kyocera TASKalfa 3252ci', seriesId: 'taskalfa', seriesName: 'TASKalfa Series' },
                // FS Series
                { id: 'fs-1041', name: 'FS-1041', fullName: 'Kyocera FS-1041', seriesId: 'fs', seriesName: 'FS Series' },
                { id: 'fs-1061dn', name: 'FS-1061DN', fullName: 'Kyocera FS-1061DN', seriesId: 'fs', seriesName: 'FS Series' }
            ]
        };
        return staticData[brand] || [];
    },

    /**
     * Populate dropdown with options
     */
    populateDropdown(dropdownId, options, isSeries = false) {
        const dropdown = document.getElementById(dropdownId);
        if (!dropdown) return;

        dropdown.innerHTML = '';

        if (options.length === 0) {
            const empty = document.createElement('li');
            empty.className = 'custom-select__empty';
            empty.textContent = 'No options available';
            dropdown.appendChild(empty);
            return;
        }

        const cols = 3;
        const rowsPerPage = 6;
        const itemsPerPage = cols * rowsPerPage;

        options.forEach((option, i) => {
            const li = document.createElement('li');
            li.className = 'custom-select__option';
            li.setAttribute('data-value', option.id);
            li.setAttribute('data-full-name', option.fullName || option.name || '');

            const isOtherModels = option.id === 'other' || (option.name && option.name.toLowerCase().includes('other'));

            if (isOtherModels) {
                li.style.order = 99999;
            } else {
                const page = Math.floor(i / itemsPerPage);
                const indexInPage = i % itemsPerPage;
                const visualCol = Math.floor(indexInPage / rowsPerPage);
                const visualRow = indexInPage % rowsPerPage;
                const order = (page * rowsPerPage + visualRow) * cols + visualCol;
                li.style.order = order;
            }

            if (isSeries && option.models) {
                li.textContent = `${option.name} (${option.models.length} models)`;
            } else {
                li.textContent = option.name;
                if (!isSeries) {
                    li.setAttribute('data-slug', option.slug || option.id);
                }
            }

            dropdown.appendChild(li);
        });
    },

    /**
     * Select printer series
     */
    selectPrinterSeries(seriesId, label) {
        const state = this.printerFinderState;
        state.selectedSeries = seriesId;
        state.selectedModel = null;

        // Find the selected series
        const series = state.seriesData.find(s => s.id === seriesId);
        if (!series) return;

        state.modelsData = series.models;

        // Update series dropdown display
        const seriesTrigger = document.getElementById('printer-series-trigger');
        seriesTrigger.querySelector('.custom-select__value').textContent = label;
        this.closeAllDropdowns();

        // Mark option as selected
        document.querySelectorAll('#printer-series-dropdown .custom-select__option').forEach(opt => {
            opt.classList.toggle('custom-select__option--selected', opt.dataset.value === seriesId);
        });

        // Populate model dropdown
        this.populateDropdown('printer-model-dropdown', state.modelsData, false);
        const modelTrigger = document.getElementById('printer-model-trigger');
        modelTrigger.querySelector('.custom-select__value').textContent = 'Select Model';
        modelTrigger.disabled = false;
        document.getElementById('printer-save-btn').disabled = true;

        // Hide action row when changing series
        const actionRow = document.getElementById('printer-action-row');
        if (actionRow) actionRow.hidden = true;

        this.updatePrinterFinderSteps();
        this.scrollPrinterStepIntoView(3);
    },

    /**
     * Select printer model
     */
    selectPrinterModel(modelId, label, fullName) {
        const state = this.printerFinderState;
        state.selectedModel = modelId;

        // Find the model data
        const model = state.modelsData.find(m => m.id === modelId);

        // Update model dropdown display
        const modelTrigger = document.getElementById('printer-model-trigger');
        modelTrigger.querySelector('.custom-select__value').textContent = label;
        this.closeAllDropdowns();

        // Mark option as selected
        document.querySelectorAll('#printer-model-dropdown .custom-select__option').forEach(opt => {
            opt.classList.toggle('custom-select__option--selected', opt.dataset.value === modelId);
        });

        // Set hidden form values
        document.getElementById('printer-model').value = label;
        document.getElementById('printer-brand').value = PrinterData.BRAND_NAMES[state.selectedBrand] || state.selectedBrand;
        document.getElementById('printer-slug').value = model?.slug || modelId;
        document.getElementById('printer-full-name').value = fullName || model?.fullName || label;
        document.getElementById('printer-printer-id').value = model?.printerId || '';

        // Show action row (nickname + save/cancel buttons) inline
        const actionRow = document.getElementById('printer-action-row');
        if (actionRow) {
            actionRow.hidden = false;
            actionRow.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }

        // Enable save button
        document.getElementById('printer-save-btn').disabled = false;

        this.updatePrinterFinderSteps();
    },

    /**
     * Update printer finder step states
     */
    updatePrinterFinderSteps() {
        const state = this.printerFinderState;
        const steps = document.querySelectorAll('#printer-finder-steps .ink-finder__step');

        steps.forEach((step, index) => {
            const stepNum = index + 1;
            step.classList.remove('ink-finder__step--active', 'ink-finder__step--completed', 'ink-finder__step--disabled');

            if (stepNum === 1) {
                step.classList.add('ink-finder__step--active');
                if (state.selectedBrand) step.classList.add('ink-finder__step--completed');
            } else if (stepNum === 2) {
                if (state.selectedBrand) {
                    step.classList.add('ink-finder__step--active');
                    if (state.selectedSeries) step.classList.add('ink-finder__step--completed');
                } else {
                    step.classList.add('ink-finder__step--disabled');
                }
            } else if (stepNum === 3) {
                if (state.selectedSeries) {
                    step.classList.add('ink-finder__step--active');
                    if (state.selectedModel) step.classList.add('ink-finder__step--completed');
                } else {
                    step.classList.add('ink-finder__step--disabled');
                }
            }
        });
    },

    /**
     * Scroll a printer modal step into the center of the modal viewport
     */
    scrollPrinterStepIntoView(stepNumber) {
        const steps = document.querySelectorAll('#printer-finder-steps .ink-finder__step');
        const step = steps[stepNumber - 1];
        if (!step) return;

        const container = document.querySelector('.printer-modal__container');
        if (!container) return;

        // Small delay to let DOM update (e.g. dropdown rendering)
        requestAnimationFrame(() => {
            const containerRect = container.getBoundingClientRect();
            const stepRect = step.getBoundingClientRect();
            const stepTopInContainer = stepRect.top - containerRect.top + container.scrollTop;
            const centeredScroll = stepTopInContainer - (container.clientHeight / 2) + (stepRect.height / 2);

            container.scrollTo({
                top: Math.max(0, centeredScroll),
                behavior: 'smooth'
            });
        });
    },

    /**
     * Setup address modal handlers
     */
    setupAddressModalHandlers() {
        // Address modal
        const addressModal = document.getElementById('address-modal');
        if (addressModal) {
            const closeBtn = addressModal.querySelector('.modal__close');
            const cancelBtn = document.getElementById('address-cancel-btn');
            const saveBtn = document.getElementById('address-save-btn');
            const backdrop = addressModal.querySelector('.modal__backdrop');

            if (closeBtn) closeBtn.addEventListener('click', () => this.closeAddressModal());
            if (cancelBtn) cancelBtn.addEventListener('click', () => this.closeAddressModal());
            if (backdrop) backdrop.addEventListener('click', () => this.closeAddressModal());
            if (saveBtn) saveBtn.addEventListener('click', () => this.saveAddress());

            // NZ address autocomplete on Street Address (shared module,
            // js/address-autocomplete.js — same engine as checkout, ERR-096).
            // Modal markup is static in addresses.html and this setup runs
            // once per page load, so attaching here is safe; edit-mode prefill
            // assigns .value directly and never fires input events.
            if (typeof AddressAutocomplete !== 'undefined') {
                AddressAutocomplete.attach('address-line1', {
                    line1: 'address-line1',
                    line2: 'address-line2',
                    city: 'address-city',
                    region: 'address-region',
                    postcode: 'address-postcode'
                }, { onApply: () => this._applyAddressRuralHint() });
            }

            // Delivery area (ERR-235). Same one rule as checkout — DeliveryArea
            // in utils.js. A `change` on a radio only ever comes from a person,
            // so it is the honest place to stop auto-selecting over them.
            document.querySelectorAll('#address-delivery-type input[name="delivery_type"]').forEach(input => {
                input.addEventListener('change', () => {
                    this._addressDeliveryUserChosen = true;
                    this._setAddressDeliveryNotice('');
                });
            });
            ['address-line1', 'address-line2', 'address-city'].forEach(id => {
                const el = document.getElementById(id);
                if (el) el.addEventListener('change', () => this._applyAddressRuralHint());
            });
        }

        // Delete modal
        const deleteModal = document.getElementById('delete-modal');
        if (deleteModal) {
            const cancelBtn = document.getElementById('delete-cancel-btn');
            const confirmBtn = document.getElementById('delete-confirm-btn');
            const backdrop = deleteModal.querySelector('.modal__backdrop');

            if (cancelBtn) cancelBtn.addEventListener('click', () => this.closeDeleteModal());
            if (backdrop) backdrop.addEventListener('click', () => this.closeDeleteModal());
            if (confirmBtn) confirmBtn.addEventListener('click', () => this.deleteAddress());
        }

        // Escape key to close modals
        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') {
                if (addressModal && !addressModal.hidden) this.closeAddressModal();
                if (deleteModal && !deleteModal.hidden) this.closeDeleteModal();
            }
        });
    },

    /**
     * Wait for Auth to be initialized
     * Also handles OAuth callback - waits for Supabase to process hash tokens
     */
    async waitForAuth() {
        // Wait for Auth.init() to fully complete (including getSession())
        // Auth.readyPromise resolves only after session is populated — not just after createClient()
        if (typeof Auth !== 'undefined' && Auth.readyPromise) {
            await Auth.readyPromise;
        }

        // Handle OAuth callback hash (access_token in URL fragment)
        const hash = window.location.hash;
        const hasOAuthCallback = hash && (hash.includes('access_token') || hash.includes('error'));
        if (hasOAuthCallback && typeof Auth !== 'undefined' && Auth.supabase) {
            try {
                const { data: { session }, error } = await Auth.supabase.auth.getSession();
                if (error) DebugLog.error('OAuth callback error:', error);
                Auth.session = session;
                Auth.user = session?.user ?? null;
                if (session && window.history.replaceState) {
                    window.history.replaceState(null, '', window.location.pathname + window.location.search);
                }
            } catch (e) {
                DebugLog.error('Error processing OAuth callback:', e);
            }
        }
    },

    /**
     * Get current user
     */
    getCurrentUser() {
        return Auth.getUser();
    },

    async loadDashboard() {
        // Retro loyalty claim: check for a stash written by auth.js BEFORE the
        // redirect landed here...
        this.renderRetroClaimBanner();
        // ...and again once this page's own sync answers, because login-page.js
        // navigates away on SIGNED_IN and can cancel auth.js's sync mid-flight.
        // Safe to call twice — takeRetroClaim() is delete-on-read.
        this.syncProfileToBackend().then(() => this.renderRetroClaimBanner());
        // Load lifetime savings (non-blocking)
        this.loadSavingsBanner();
        // Load loyalty points balance for the dashboard card (non-blocking)
        this.loadLoyaltyBalance();
        // Business-account status (non-blocking; hidden for retail users).
        // No tier is fetched or shown — v2 retired them (ERR-139).
        this.loadBusinessStatus();
        // Reorder reminders (item 40, ERR-372; non-blocking, loud on failure).
        if (typeof ReorderReminders !== 'undefined') ReorderReminders.mountAccount().catch(() => {});
    },

    /**
     * Show the business-account panel on the dashboard.
     *
     * business-account-pricing v2 (Jul 2026). Retail customers and guests never
     * see this — the panel ships hidden and only unhides for an active business
     * account.
     *
     * There is no pricing tier to name any more: volume pricing replaced the
     * flat bronze/silver/gold tiers and `pricing_tier` is gone from the API. The
     * panel names the COMPANY instead, and surfaces the account terms the status
     * endpoint has always sent and v1 threw away — Net 30 and the credit limit.
     *
     * No percentage appears here on purpose. Every rung's % is a ceiling the
     * loss floor can reduce, and the rate varies by price band and quantity, so
     * any single number on this panel would contradict some product page.
     *
     * An ABSENT credit limit is not a $0 credit limit (ERR-063/068): the chip
     * stays hidden unless the API actually reported a figure.
     *
     * Silent no-op if the element isn't present or the call fails.
     */
    async loadBusinessStatus() {
        const panel = document.getElementById('dash-business-panel');
        if (!panel || typeof Business === 'undefined') return;
        try {
            const status = await Business.getStatus();
            if (!status.active) return;

            const companyEl = document.getElementById('dash-business-company');
            if (companyEl) companyEl.textContent = status.companyName || 'Active';

            const net30El = document.getElementById('dash-business-net30');
            if (net30El && status.net30Approved) {
                net30El.textContent = 'Net 30 approved';
                net30El.hidden = false;
            }

            const creditEl = document.getElementById('dash-business-credit');
            if (creditEl && status.creditLimit != null && status.creditLimit > 0) {
                const remaining = status.creditRemaining != null
                    ? ` · ${formatPrice(status.creditRemaining)} available`
                    : '';
                creditEl.textContent = `${formatPrice(status.creditLimit)} credit limit${remaining}`;
                creditEl.hidden = false;
            }

            panel.hidden = false;
        } catch (e) {
            DebugLog.warn('[Account] business status unavailable:', e && e.message);
        }
    },

    /**
     * Show the live loyalty points balance on the dashboard loyalty card.
     * loyalty-points-jun2026 — economic values are server-driven; only the
     * 100pts=$1 default rate is a display fallback. Silent no-op if the element
     * isn't present or the call fails (mirrors loadSavingsBanner).
     */
    async loadLoyaltyBalance() {
        const el = document.getElementById('dash-loyalty-balance');
        if (!el) return;
        try {
            const res = await API.getLoyalty({ page: 1, limit: 1 });
            if (!res || res.ok === false || !res.data) return;
            const lo = res.data;
            const balance = Number(lo.points_balance ?? 0);
            if (!isFinite(balance) || balance <= 0) return;
            const rate = lo.redemption_rate || 100;
            const money = (typeof formatPrice === 'function') ? formatPrice(balance / rate) : ('$' + (balance / rate).toFixed(2));
            el.textContent = `${balance.toLocaleString('en-NZ')} pts · ${money}`;
            el.hidden = false;
        } catch { /* silent */ }
    },

    /**
     * Populate the dashboard savings banner from GET /api/user/savings.
     * Silent no-op if the element isn't on the current page or the call fails.
     */
    async loadSavingsBanner() {
        const banner = document.getElementById('account-savings-banner');
        if (!banner) return;
        try {
            const res = await API.getUserSavings();
            if (!res?.ok || !res.data) return;
            const d = res.data;
            const total = Number(d.total_savings ?? d.lifetime_savings ?? d.savings ?? 0);
            if (!isFinite(total) || total <= 0) return;
            const valueEl = document.getElementById('account-savings-value');
            const subEl = document.getElementById('account-savings-sub');
            if (valueEl) valueEl.textContent = (typeof formatPrice === 'function') ? formatPrice(total) : ('$' + total.toFixed(2));
            if (subEl) {
                const orders = d.order_count ?? d.orders ?? null;
                const pct = d.savings_percent ?? d.percent_saved ?? null;
                const parts = [];
                if (orders) parts.push(`${orders} order${orders === 1 ? '' : 's'}`);
                if (pct) parts.push(`${Number(pct).toFixed(0)}% off vs genuine`);
                subEl.textContent = parts.join(' • ');
            }
            banner.hidden = false;
        } catch { /* silent */ }
    },

    /**
     * Sync user profile to backend database
     * Creates or updates the user profile record
     */
    async syncProfileToBackend() {
        const user = this.getCurrentUser();
        if (!user) return;

        try {
            // Not redundant with auth.js: login-page.js navigates away on
            // SIGNED_IN, which can kill auth.js's in-flight sync, so this is
            // often the call that returns the retro block. Auth.syncAccount
            // skips once a sync has succeeded (ERR-322: 5/15min/IP limiter).
            if (typeof Auth !== 'undefined' && Auth.syncAccount) await Auth.syncAccount();
        } catch (error) {
            // Non-critical - auth.js onAuthStateChange also calls accountSync
        }
    },

    /**
     * Announce a retroactive loyalty claim on the dashboard.
     *
     * When a guest signs up with an email that already has guest orders, the
     * backend claims those orders and awards their points during
     * POST /api/account/sync. Their balance and order history are non-zero the
     * instant they arrive — this is the only thing that explains why.
     *
     * FAIL-SOFT AND SILENT: renders nothing at all unless the backend actually
     * reported a claim. It never infers one. Absence is not zero and it is not
     * an event either.
     */
    renderRetroClaimBanner() {
        const banner = document.getElementById('account-retro-banner');
        if (!banner || typeof Auth === 'undefined' || !Auth.takeRetroClaim) return;

        const claim = Auth.takeRetroClaim();
        if (!claim) return;   // nothing reported — render NOTHING

        const esc = typeof Security !== 'undefined' ? Security.escapeHtml : (s) => s;
        const orders = Number(claim.orders);
        const points = Number(claim.points);
        const orderWord = orders === 1 ? 'order' : 'orders';

        const titleEl = document.getElementById('account-retro-title');
        const bodyEl = document.getElementById('account-retro-body');
        if (titleEl) {
            titleEl.textContent = `${points.toLocaleString('en-NZ')} points added to your account`;
        }
        if (bodyEl) {
            bodyEl.innerHTML =
                `We matched ${esc(String(orders.toLocaleString('en-NZ')))} previous ${orderWord} to your new account ` +
                `and credited the points you earned on ${orders === 1 ? 'it' : 'them'}. ` +
                `<a href="/account/loyalty">View your points</a>.`;
        }
        banner.hidden = false;

        const dismiss = document.getElementById('account-retro-dismiss');
        if (dismiss && dismiss.dataset.bound !== '1') {
            dismiss.dataset.bound = '1';
            dismiss.addEventListener('click', () => { banner.hidden = true; });
        }
    },



    /**
     * Mobile account nav (<=1024px): the pill row scrolls horizontally, but a
     * flush-cut last pill doesn't read as scrollable. Inject tappable chevron
     * buttons + drive the edge-fade state classes so it's obvious there's more
     * (ERR-100). Idempotent; no-op if the nav isn't present. CSS in pages.css
     * ("ACCOUNT NAV — mobile pill bar") gates every visual on <=1024px, so on
     * desktop the injected buttons simply never render.
     */
    initAccountNavScroll() {
        const nav = document.querySelector('.account-nav');
        const list = nav && nav.querySelector('.account-nav__list');
        if (!nav || !list || nav.dataset.scrollWired) return;
        nav.dataset.scrollWired = 'true';

        const CHEVRON = (dir) => '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" '
            + 'stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'
            + (dir === 'prev' ? '<polyline points="15 18 9 12 15 6"/>' : '<polyline points="9 18 15 12 9 6"/>')
            + '</svg>';

        const makeBtn = (dir, label) => {
            const b = document.createElement('button');
            b.type = 'button';
            b.className = 'account-nav__scroll account-nav__scroll--' + dir;
            b.setAttribute('aria-label', label);
            b.innerHTML = CHEVRON(dir);
            b.addEventListener('click', () => {
                const delta = Math.round(list.clientWidth * 0.7);
                list.scrollBy({ left: dir === 'prev' ? -delta : delta, behavior: 'smooth' });
            });
            return b;
        };

        nav.appendChild(makeBtn('prev', 'Scroll navigation left'));
        nav.appendChild(makeBtn('next', 'Scroll navigation right'));

        let ticking = false;
        const update = () => {
            ticking = false;
            const max = list.scrollWidth - list.clientWidth;
            nav.classList.toggle('has-overflow-left', list.scrollLeft > 4);
            nav.classList.toggle('has-overflow-right', list.scrollLeft < max - 4);
        };
        const schedule = () => {
            if (ticking) return;
            ticking = true;
            window.requestAnimationFrame(update);
        };

        list.addEventListener('scroll', schedule, { passive: true });
        window.addEventListener('resize', schedule);
        update();
        // Re-check once layout has settled (fonts/icons can shift widths).
        window.requestAnimationFrame(update);
    },

    /**
     * Load user info into sidebar and welcome message
     */
    loadUserInfo() {
        const user = this.getCurrentUser();
        if (!user) return;

        const displayName = user.user_metadata?.full_name ||
            user.email?.split('@')[0] ||
            'User';
        const email = user.email || '';

        // Update sidebar
        const nameEl = document.getElementById('user-name');
        const emailEl = document.getElementById('user-email');
        const welcomeEl = document.getElementById('welcome-name');

        if (nameEl) nameEl.textContent = displayName;
        if (emailEl) emailEl.textContent = email;
        if (welcomeEl) welcomeEl.textContent = `, ${displayName}`;

        // Wire up logout — the dashboard uses a static modal in its HTML;
        // all other account pages get a dynamically injected confirmation modal
        const logoutLink = document.querySelector('.logout-link');
        if (logoutLink && !document.getElementById('logout-modal')) {
            // Inject modal HTML
            const modalEl = document.createElement('div');
            modalEl.id = 'logout-modal';
            modalEl.className = 'modal';
            modalEl.hidden = true;
            modalEl.innerHTML = `
                <div class="modal__backdrop"></div>
                <div class="modal__content">
                    <div class="modal__icon">
                        <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
                            <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/>
                            <polyline points="16 17 21 12 16 7"/>
                            <line x1="21" y1="12" x2="9" y2="12"/>
                        </svg>
                    </div>
                    <h2 class="modal__title">Sign Out?</h2>
                    <p class="modal__text">Are you sure you want to sign out of your account?</p>
                    <div class="modal__actions">
                        <button type="button" class="btn btn--secondary" id="logout-cancel">Cancel</button>
                        <button type="button" class="btn btn--primary" id="logout-confirm">Yes, Sign Out</button>
                    </div>
                </div>`;
            document.body.appendChild(modalEl);

            const closeModal = () => {
                modalEl.hidden = true;
                document.body.style.overflow = '';
            };

            logoutLink.addEventListener('click', (e) => {
                e.preventDefault();
                modalEl.hidden = false;
                document.body.style.overflow = 'hidden';
            });

            document.getElementById('logout-cancel').addEventListener('click', closeModal);
            modalEl.querySelector('.modal__backdrop').addEventListener('click', closeModal);

            document.getElementById('logout-confirm').addEventListener('click', async () => {
                const confirmBtn = document.getElementById('logout-confirm');
                confirmBtn.disabled = true;
                confirmBtn.textContent = 'Signing out...';
                if (typeof Auth !== 'undefined') await Auth.signOut();
                window.location.href = '/';
            });

            document.addEventListener('keydown', (e) => {
                if (e.key === 'Escape' && !modalEl.hidden) closeModal();
            });
        }
    },

    /**
     * Failed fetch is not an empty list: show an alert with Retry in place of
     * the empty state. Callers RETURN right after, before any empty renderer.
     */
    showLoadError(emptyState, what, retry) {
        emptyState.hidden = true;
        let box = emptyState.previousElementSibling;
        if (!box || !box.classList.contains('account-load-error')) {
            box = document.createElement('div');
            box.className = 'account-empty account-load-error';
            box.setAttribute('role', 'alert');
            emptyState.parentNode.insertBefore(box, emptyState);
        }
        box.hidden = false;
        box.innerHTML = `<p>We couldn't load your ${what}. Check your connection and try again.</p>` +
            '<button type="button" class="btn btn--primary account-load-error__retry">Retry</button>';
        box.querySelector('button').addEventListener('click', () => { box.hidden = true; retry(); });
    },

    clearLoadError(emptyState) {
        const box = emptyState.previousElementSibling;
        if (box && box.classList.contains('account-load-error')) box.hidden = true;
    },

    /**
     * Load recent orders for dashboard (from API + local storage fallback)
     */
    async loadRecentOrders() {
        const tableWrapper = document.getElementById('orders-table-wrapper');
        const tableBody = document.getElementById('orders-table-body');
        const emptyState = document.getElementById('orders-empty');

        if (!tableBody || !emptyState) return;

        let allOrders = [];

        // Try to load from API first
        try {
            const response = await API.getOrders({ limit: 3 });
            if (!response.ok) throw new Error('orders request failed');
            const apiOrders = response.data?.orders || (Array.isArray(response.data) ? response.data : []);
            if (response.ok && apiOrders.length > 0) {
                allOrders = apiOrders;
            }
        } catch (error) {
            DebugLog.error('Failed to load orders from API:', error);
            if (tableWrapper) tableWrapper.hidden = true;
            this.showLoadError(emptyState, 'orders', () => this.loadRecentOrders());
            return;
        }
        this.clearLoadError(emptyState);

        // Sort by date and take top 3
        allOrders.sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
        allOrders = allOrders.slice(0, 3);

        if (allOrders.length > 0) {
            tableBody.innerHTML = allOrders.map(order => this.renderOrderRow(order)).join('');
            if (tableWrapper) tableWrapper.hidden = false;
            emptyState.hidden = true;
        } else {
            if (tableWrapper) tableWrapper.hidden = true;
            emptyState.hidden = false;
        }
    },

    /**
     * Render a single order row
     */
    renderOrderRow(order) {
        const date = new Date(order.created_at).toLocaleDateString('en-NZ', {
            day: 'numeric',
            month: 'short',
            year: 'numeric'
        });

        const statusClass = this.getStatusClass(order.status);
        const statusText = this.formatStatus(order.status);
        const total = formatPrice(order.total);

        return `
            <tr class="orders-table__row">
                <td data-label="Order #">
                    <a href="/account/order-detail?id=${Security.escapeAttr(order.order_number)}">#${Security.escapeHtml(order.order_number)}</a>
                </td>
                <td data-label="Date">${Security.escapeHtml(date)}</td>
                <td data-label="Status">
                    <span class="order-status order-status--${Security.escapeAttr(statusClass)}">${Security.escapeHtml(statusText)}</span>
                </td>
                <td data-label="Total">${total}</td>
                <td class="orders-table__actions">
                    <a href="/account/order-detail?id=${Security.escapeAttr(order.order_number)}" class="btn btn--small btn--text">View</a>
                    <button type="button" class="btn btn--small btn--secondary" data-buy-again="${Security.escapeAttr(order.order_number)}">Buy again</button>
                </td>
            </tr>
        `;
    },

    /**
     * Get CSS class for order status
     */
    getStatusClass(status) {
        const statusMap = {
            'pending': 'pending',
            'confirmed': 'processing',
            'paid': 'processing',
            'processing': 'processing',
            'shipped': 'shipped',
            'delivered': 'delivered',
            'completed': 'delivered',
            'cancelled': 'cancelled',
            // A full Stripe refund now moves a shipped order to `refunded`
            // (backend 26 Oct, ERR-376): an ended order, never "pending".
            'refunded': 'cancelled',
            'test_completed': 'processing'
        };
        return statusMap[status?.toLowerCase()] || 'pending';
    },

    /**
     * Format order status for display
     */
    formatStatus(status) {
        if (!status) return 'Pending';
        const statusMap = {
            'pending': 'Pending',
            'confirmed': 'Confirmed',
            'paid': 'Paid',
            'processing': 'Processing',
            'shipped': 'Shipped',
            'delivered': 'Delivered',
            'completed': 'Completed',
            'cancelled': 'Cancelled',
            'refunded': 'Refunded',
            'test_completed': 'Test Order'
        };
        return statusMap[status.toLowerCase()] || status.charAt(0).toUpperCase() + status.slice(1).replace(/_/g, ' ');
    },

    /**
     * Load default address for dashboard
     */
    async loadDefaultAddress() {
        const addressCard = document.getElementById('default-address');
        const addressContent = document.getElementById('default-address-content');
        const emptyState = document.getElementById('address-empty');

        if (!addressContent || !emptyState) return;

        try {
            const response = await API.getAddresses();
            if (!response.ok) throw new Error('addresses request failed');
            this.clearLoadError(emptyState);

            const addresses = Array.isArray(response.data) ? response.data : (response.data?.addresses || []);
            if (response.ok && addresses.length > 0) {
                // Find default address or use first one
                const defaultAddress = addresses.find(a => a.is_default) || addresses[0];
                addressContent.innerHTML = this.formatAddress(defaultAddress);
                if (addressCard) addressCard.hidden = false;
                emptyState.hidden = true;
            } else {
                if (addressCard) addressCard.hidden = true;
                emptyState.hidden = false;
            }
        } catch (error) {
            DebugLog.error('Failed to load addresses:', error);
            if (addressCard) addressCard.hidden = true;
            this.showLoadError(emptyState, 'address', () => this.loadDefaultAddress());
        }
    },

    /**
     * Format address for display
     */
    formatAddress(address) {
        const parts = [
            `<strong>${Security.escapeHtml(address.recipient_name || '')}</strong>`,
            Security.escapeHtml(address.address_line1 || ''),
            Security.escapeHtml(address.address_line2 || ''),
            Security.escapeHtml(address.city || ''),
            Security.escapeHtml(`${address.region || ''} ${address.postal_code || ''}`.trim()),
            Security.escapeHtml(address.country || 'NZ')
        ].filter(Boolean);

        return parts.join('<br>');
    },

    /**
     * Load saved printers for dashboard
     */
    async loadSavedPrinters() {
        const printersPreview = document.getElementById('printers-preview');
        const emptyState = document.getElementById('printers-empty');

        if (!emptyState) return;

        try {
            // Load from API (server-first)
            let printers = [];
            const response = await API.getUserPrinters();
            if (!response.ok) throw new Error('printers request failed');
            this.clearLoadError(emptyState);
            if (response.ok && response.data) {
                printers = Array.isArray(response.data) ? response.data : (response.data.printers || []);
            }

            printers = await this.enrichPrintersData(printers);

            if (printers.length > 0) {
                const displayPrinters = printers.slice(0, 2); // Show max 2 on dashboard
                if (printersPreview) {
                    printersPreview.innerHTML = displayPrinters.map(p => this.renderPrinterCard(p)).join('');
                    printersPreview.hidden = false;
                }
                emptyState.hidden = true;
            } else {
                if (printersPreview) printersPreview.hidden = true;
                emptyState.hidden = false;
            }
        } catch (error) {
            DebugLog.error('Failed to load printers:', error);
            if (printersPreview) printersPreview.hidden = true;
            this.showLoadError(emptyState, 'printers', () => this.loadSavedPrinters());
        }
    },

    /**
     * Normalise nested model data if backend returns it nested under
     * `printer.printer_models` or `printer.printer`. The 2026-05-03 search
     * audit (readfirst/SEARCH_AUDIT.md) deleted the second pass that did a
     * direct `supabaseClient.from('printer_models')` lookup for records that
     * had only `printer_id` and no nested data — the `supabaseClient` global
     * referenced there was never defined, so the lookup was throwing a
     * silent ReferenceError that the catch swallowed (i.e. the lookup never
     * worked in production). Backend should join `printer_models` in the
     * saved-printers response if it isn't already.
     */
    async enrichPrintersData(printers) {
        if (!printers.length) return printers;
        return printers.map(p => {
            const nested = p.printer_models || p.printer || null;
            const lifted = nested && typeof nested === 'object'
                ? {
                    ...p,
                    full_name: p.full_name || nested.full_name,
                    model_name: p.model_name || nested.model_name,
                    slug: p.slug || nested.slug,
                    // brand_slug + brand_name lifted from nested join so
                    // buildPrinterUrl can always emit the canonical
                    // /shop?brand=&printer_slug= form for saved printers.
                    brand_slug: p.brand_slug || nested.brand_slug
                        || (nested.brand && typeof nested.brand === 'object' ? nested.brand.slug : null),
                    brand: p.brand || nested.brand_name
                        || (typeof nested.brand === 'string' ? nested.brand : null)
                        || (nested.brand && typeof nested.brand === 'object' ? nested.brand.name : null),
                }
                : p;
            return lifted;
        });
    },

    /**
     * Render printer card for dashboard
     */
    renderPrinterCard(printer) {
        const model = printer.full_name || printer.model_name || printer.model || printer.name || 'Unknown Printer';
        const nickname = printer.nickname || printer.location || '';
        const slug = printer.slug || printer.printer_slug || '';

        // Canonical printer URL per docs/storefront/search-dropdown-routing.md:
        // /shop?brand=<brand_slug>&printer_slug=<slug>. Saved-printer payloads
        // may not include brand_slug — fall back to unbranded printer_slug
        // (still preferable to legacy ?printer=, which the bot prerender
        // middleware now also accepts but new emissions should not use).
        const searchUrl = slug
            ? ((typeof buildPrinterUrl === 'function')
                ? buildPrinterUrl(printer, { allowUnbranded: true })
                : `/shop?printer_slug=${encodeURIComponent(slug)}`)
            : model !== 'Unknown Printer'
                ? `/shop?printer_model=${encodeURIComponent(model)}`
                : '/shop';

        return `
            <div class="printer-card-preview">
                <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
                    <path d="M6 9V2h12v7"/>
                    <path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/>
                    <rect x="6" y="14" width="12" height="8"/>
                </svg>
                <div class="printer-card-preview__details">
                    <span class="printer-card-preview__name">${Security.escapeHtml(model)}</span>
                    <span class="printer-card-preview__meta">${Security.escapeHtml(nickname || brand)}</span>
                </div>
                <a href="${Security.escapeAttr(searchUrl)}" class="btn btn--small btn--secondary">Find Ink</a>
            </div>
        `;
    },

    /**
     * Load full orders list (from API + local storage fallback)
     */
    async loadOrders() {
        const tableWrapper = document.getElementById('orders-table-wrapper');
        const tableBody = document.getElementById('orders-table-body');
        const emptyState = document.getElementById('orders-empty');

        if (!tableBody || !emptyState) return;

        let allOrders = [];

        // Try to load from API first
        try {
            const response = await API.getOrders({ limit: 50 });
            if (!response.ok) throw new Error('orders request failed');
            const apiOrders = response.data?.orders || (Array.isArray(response.data) ? response.data : []);
            if (response.ok && apiOrders.length > 0) {
                allOrders = apiOrders;
            }
        } catch (error) {
            DebugLog.error('Failed to load orders from API:', error);
            if (tableWrapper) tableWrapper.hidden = true;
            this.showLoadError(emptyState, 'orders', () => this.loadOrders());
            return;
        }
        this.clearLoadError(emptyState);

        // Sort by date (newest first)
        allOrders.sort((a, b) => new Date(b.created_at) - new Date(a.created_at));

        if (allOrders.length > 0) {
            tableBody.innerHTML = allOrders.map(order => this.renderOrderRow(order)).join('');
            if (tableWrapper) tableWrapper.hidden = false;
            emptyState.hidden = true;
        } else {
            if (tableWrapper) tableWrapper.hidden = true;
            emptyState.hidden = false;
        }
    },

    /**
     * Load all addresses
     */
    async loadAddresses() {
        const grid = document.getElementById('addresses-grid');
        const emptyState = document.getElementById('addresses-empty');
        const addBtn = document.querySelector('.account-content__header .btn--primary');

        if (!grid || !emptyState) return;

        try {
            const response = await API.getAddresses();
            if (!response.ok) throw new Error('addresses request failed');
            this.clearLoadError(emptyState);
            this.addresses = Array.isArray(response.data) ? response.data : (response.data?.addresses || []);

            if (response.ok && this.addresses.length > 0) {
                // Sort so default address is first
                const sortedAddresses = [...this.addresses].sort((a, b) => {
                    if (a.is_default) return -1;
                    if (b.is_default) return 1;
                    return 0;
                });

                grid.innerHTML = sortedAddresses.map(address => this.renderAddressCard(address)).join('');
                grid.hidden = false;
                emptyState.hidden = true;

                // Add click handlers for actions
                this.setupAddressActionHandlers(grid);
            } else {
                grid.hidden = true;
                emptyState.hidden = false;
            }
        } catch (error) {
            DebugLog.error('Failed to load addresses:', error);
            grid.hidden = true;
            this.showLoadError(emptyState, 'addresses', () => this.loadAddresses());
        }

        // Setup add new address button
        if (addBtn) {
            addBtn.addEventListener('click', () => this.openAddressModal());
        }
        const emptyAddBtn = document.getElementById('add-address-empty-btn');
        if (emptyAddBtn) {
            emptyAddBtn.addEventListener('click', () => this.openAddressModal());
        }
    },

    /**
     * Setup address action handlers
     */
    setupAddressActionHandlers(grid) {
        grid.querySelectorAll('[data-action]').forEach(btn => {
            btn.addEventListener('click', async (e) => {
                const action = btn.dataset.action;
                const id = btn.dataset.id;

                if (action === 'set-default') {
                    await this.setDefaultAddress(id);
                } else if (action === 'edit') {
                    this.openAddressModal(id);
                } else if (action === 'delete') {
                    this.confirmDeleteAddress(id);
                }
            });
        });
    },

    /**
     * Set address as default
     */
    async setDefaultAddress(addressId) {
        const btn = document.querySelector(`[data-action="set-default"][data-id="${addressId}"]`);
        if (btn) {
            btn.disabled = true;
            btn.innerHTML = '<span>Setting...</span>';
        }

        try {
            const address = this.addresses.find(a => a.id === addressId);
            if (address) {
                const updateData = {
                    recipient_name: address.recipient_name,
                    address_line1: address.address_line1,
                    city: address.city,
                    region: address.region,
                    postal_code: address.postal_code,
                    country: address.country || 'NZ',
                    is_default: true
                };
                if (address.address_line2) updateData.address_line2 = address.address_line2;
                if (address.phone) updateData.phone = address.phone;

                this._assertOk(await API.updateAddress(addressId, updateData));
                await this.loadAddresses();
            }
        } catch (error) {
            DebugLog.error('Failed to set default address:', error);
            this.showToast('Failed to set default address', 'error');
            if (btn) {
                btn.disabled = false;
                btn.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z"/></svg> Set Default`;
            }
        }
    },

    /**
     * Open address modal (add or edit)
     */
    /**
     * Read the delivery area off the address the customer is typing.
     *
     * Until ERR-235 this form had NO delivery-area control at all, while
     * saveAddress() read `input[name="delivery_type"]:checked` and fell through
     * to `|| 'urban'` on every single save — so every address in every account
     * was stored as urban whatever the truth was, and checkout refused to trust
     * the value precisely because it was known to be fiction. The control exists
     * now; this keeps it honest without making the customer think about it.
     *
     * Upgrades only, never over a person, and never silently — the same three
     * rules the checkout copy follows.
     */
    _applyAddressRuralHint() {
        if (this._addressDeliveryUserChosen) return;
        if (typeof DeliveryArea === 'undefined') return;

        const text = ['address-line1', 'address-line2', 'address-city']
            .map(id => document.getElementById(id)?.value || '')
            .join(' ')
            .trim();
        const match = text ? DeliveryArea.RURAL_RE.exec(text) : null;
        const want = match ? DeliveryArea.RURAL : DeliveryArea.URBAN;

        // Only ever withdraw a choice WE made.
        if (!match && !this._addressDeliveryAuto) return;

        const target = document.querySelector(`#address-delivery-type input[name="delivery_type"][value="${want}"]`);
        if (!target || target.checked) return;
        target.checked = true;
        this._addressDeliveryAuto = !!match;
        this._setAddressDeliveryNotice(match
            ? `We read "${match[0]}" in this address and set it to Rural delivery, which costs more than Urban.`
            : '');
    },

    _setAddressDeliveryNotice(text) {
        const el = document.getElementById('address-delivery-notice');
        if (!el) return;
        if (!el.dataset.defaultText) el.dataset.defaultText = el.textContent;
        el.textContent = text || el.dataset.defaultText;
    },

    openAddressModal(addressId = null) {
        const modal = document.getElementById('address-modal');
        if (!modal) return;

        const title = document.getElementById('address-modal-title');
        const form = document.getElementById('address-form');
        const saveBtn = document.getElementById('address-save-btn');

        // Reset any leftover state from a previous save attempt (error text,
        // rate-limit cooldown, disabled button) so the modal opens clean.
        this._clearAddressCooldown();
        saveBtn.disabled = false;
        const errorEl = document.getElementById('address-form-error');
        if (errorEl) {
            errorEl.hidden = true;
            errorEl.textContent = '';
        }

        if (addressId) {
            // Edit mode
            const address = this.addresses.find(a => a.id === addressId);
            if (address) {
                title.textContent = 'Edit Address';
                saveBtn.textContent = 'Update Address';
                this.editingAddressId = addressId;

                // Split recipient name
                const nameParts = (address.recipient_name || '').split(' ');
                document.getElementById('address-first-name').value = nameParts[0] || '';
                document.getElementById('address-last-name').value = nameParts.slice(1).join(' ') || '';
                document.getElementById('address-line1').value = address.address_line1 || '';
                document.getElementById('address-line2').value = address.address_line2 || '';
                document.getElementById('address-city').value = address.city || '';
                document.getElementById('address-region').value = address.region || '';
                document.getElementById('address-postcode').value = address.postal_code || '';
                document.getElementById('address-phone').value = address.phone || '';
                document.getElementById('address-default').checked = address.is_default || false;
                // Scoped to the modal. Before ERR-235 this queried the whole
                // document for a group that existed nowhere on this page, so it
                // matched nothing and quietly did nothing.
                const deliveryType = address.delivery_type || 'urban';
                const deliveryRadio = document.querySelector(`#address-delivery-type input[name="delivery_type"][value="${deliveryType}"]`);
                if (deliveryRadio) deliveryRadio.checked = true;
            }
        } else {
            // Add mode
            title.textContent = 'Add New Address';
            saveBtn.textContent = 'Save Address';
            this.editingAddressId = null;
            form.reset();
        }

        // Fresh modal, fresh delivery-area state: nothing has been chosen by
        // hand yet, and nothing has been chosen automatically either.
        this._addressDeliveryUserChosen = false;
        this._addressDeliveryAuto = false;
        this._setAddressDeliveryNotice('');
        if (!addressId) this._applyAddressRuralHint();

        modal.hidden = false;
        document.body.style.overflow = 'hidden';
    },

    /**
     * Close address modal
     */
    closeAddressModal() {
        const modal = document.getElementById('address-modal');
        if (modal) {
            modal.hidden = true;
            document.body.style.overflow = '';
            this.editingAddressId = null;
            // Stop a running rate-limit countdown — it paints into the (now
            // hidden) error area and holds the save button disabled.
            this._clearAddressCooldown();
        }
    },

    /**
     * Convert a resolved `{ ok: false }` API envelope into a thrown Error so a
     * mutation's catch-branch UI actually fires. api.js RETURNS (does not
     * throw) error envelopes for most failure codes — awaiting a mutation
     * without checking `res.ok` read failures as success and toasted "Address
     * added" on a failed save (ERR-096).
     */
    _assertOk(res) {
        if (res && res.ok === false) {
            const mapped = API.mapError(res);
            const err = new Error(mapped.message);
            err.code = mapped.code;
            if (mapped.retry_after) err.retryAfter = mapped.retry_after;
            if (res.request_id) err.request_id = res.request_id;
            throw err;
        }
        return res;
    },

    /**
     * Disable the address save button for `seconds` with a live countdown in
     * the form error area, then restore. RATE_LIMITED means the whole IP is
     * throttled — an immediately re-enabled button would invite a retry that
     * is guaranteed to fail with the same opaque message (ERR-096).
     */
    _startAddressSaveCooldown(saveBtn, errorEl, seconds, idleLabel) {
        let remaining = Math.max(1, Math.round(seconds || 30));
        this._clearAddressCooldown();
        const paint = () => {
            errorEl.textContent = `Too many requests — you can try again in ${remaining}s.`;
            errorEl.hidden = false;
        };
        saveBtn.disabled = true;
        saveBtn.textContent = idleLabel;
        paint();
        this._addressCooldownTimer = setInterval(() => {
            remaining -= 1;
            if (remaining <= 0) {
                this._clearAddressCooldown();
                errorEl.textContent = 'You can try saving again now.';
                saveBtn.disabled = false;
                return;
            }
            paint();
        }, 1000);
    },

    _clearAddressCooldown() {
        if (this._addressCooldownTimer) {
            clearInterval(this._addressCooldownTimer);
            this._addressCooldownTimer = null;
        }
    },

    /**
     * Save address
     */
    async saveAddress() {
        const errorEl = document.getElementById('address-form-error');
        const saveBtn = document.getElementById('address-save-btn');

        // closeAddressModal() nulls editingAddressId — capture the mode up
        // front so the toast and button label stay truthful (previously edits
        // always toasted "Address added").
        const wasEditing = !!this.editingAddressId;
        const idleLabel = wasEditing ? 'Update Address' : 'Save Address';

        // Get form values
        const firstName = document.getElementById('address-first-name').value.trim();
        const lastName = document.getElementById('address-last-name').value.trim();
        const line1 = document.getElementById('address-line1').value.trim();
        const city = document.getElementById('address-city').value.trim();
        const region = document.getElementById('address-region').value;
        const postcode = document.getElementById('address-postcode').value.trim();

        // Validate
        if (!firstName || !lastName || !line1 || !city || !region || !postcode) {
            errorEl.textContent = 'Please fill in all required fields.';
            errorEl.hidden = false;
            return;
        }

        if (!/^[0-9]{4}$/.test(postcode)) {
            errorEl.textContent = 'Please enter a valid 4-digit postcode.';
            errorEl.hidden = false;
            return;
        }

        errorEl.hidden = true;
        saveBtn.disabled = true;
        saveBtn.textContent = wasEditing ? 'Updating...' : 'Saving...';

        // If this is the first address being added, make it default automatically
        const isFirstAddress = !wasEditing && (!this.addresses || this.addresses.length === 0);
        const shouldBeDefault = isFirstAddress || document.getElementById('address-default').checked;

        // Scoped to the modal, and it finally reads a control that exists: this
        // line used to fall through to 'urban' on every save (ERR-235).
        //
        // THIS `|| 'urban'` STAYS, and that is not an oversight. The order-create
        // payload dropped its own (payment-page.js, ERR-247) because the backend
        // removed its Joi default so that "we did not ask" could be told from
        // "they said urban". That argument does not reach here: an address is a
        // preference the customer manages in a modal that always asks — the urban
        // radio carries `checked` in addresses.html and `form.reset()` restores
        // it — so there is no silence for this fallback to mistranslate. The
        // consumer already handles a null anyway (checkout-page.js guards
        // `if (address.delivery_type)` before preselecting). Changing it would be
        // a behaviour change on a table the backend did not change, not cleanup.
        const deliveryType = document.querySelector('#address-delivery-type input[name="delivery_type"]:checked')?.value || 'urban';

        const addressData = {
            recipient_name: `${firstName} ${lastName}`.trim(),
            address_line1: line1,
            city: city,
            region: region,
            postal_code: postcode,
            country: 'NZ',
            is_default: shouldBeDefault,
            delivery_type: deliveryType
        };

        const line2 = document.getElementById('address-line2').value.trim();
        const phone = document.getElementById('address-phone').value.trim();
        if (line2) addressData.address_line2 = line2;
        if (phone) addressData.phone = phone;

        try {
            this._assertOk(wasEditing
                ? await API.updateAddress(this.editingAddressId, addressData)
                : await API.addAddress(addressData));
            this.closeAddressModal();
            await this.loadAddresses();
            this.showToast(wasEditing ? 'Address updated' : 'Address added', 'success');
            saveBtn.disabled = false;
            saveBtn.textContent = idleLabel;
        } catch (error) {
            DebugLog.error('Failed to save address:', error);
            // Modal stays open on every failure path — the user's input is
            // preserved and the error is visible where they're looking.
            if (error && error.code === 'RATE_LIMITED') {
                this._startAddressSaveCooldown(saveBtn, errorEl, error.retryAfter, idleLabel);
            } else {
                errorEl.textContent = error.message || 'Failed to save address.';
                errorEl.hidden = false;
                saveBtn.disabled = false;
                saveBtn.textContent = idleLabel;
            }
        }
    },

    /**
     * Confirm delete address
     */
    confirmDeleteAddress(addressId) {
        this.deletingAddressId = addressId;
        const modal = document.getElementById('delete-modal');
        if (modal) {
            modal.hidden = false;
            document.body.style.overflow = 'hidden';
        }
    },

    /**
     * Delete address
     */
    async deleteAddress() {
        if (!this.deletingAddressId) return;

        const btn = document.getElementById('delete-confirm-btn');
        if (btn) {
            btn.disabled = true;
            btn.textContent = 'Deleting...';
        }

        try {
            this._assertOk(await API.deleteAddress(this.deletingAddressId));
            this.closeDeleteModal();
            await this.loadAddresses();
            this.showToast('Address deleted', 'success');
        } catch (error) {
            DebugLog.error('Failed to delete address:', error);
            this.showToast('Failed to delete address', 'error');
        } finally {
            if (btn) {
                btn.disabled = false;
                btn.textContent = 'Delete';
            }
        }
    },

    /**
     * Close delete modal
     */
    closeDeleteModal() {
        const modal = document.getElementById('delete-modal');
        if (modal) {
            modal.hidden = true;
            document.body.style.overflow = '';
            this.deletingAddressId = null;
        }
    },

    /**
     * Show toast notification
     */
    showToast(message, type = 'info') {
        const existing = document.querySelector('.toast-message');
        if (existing) existing.remove();

        const toast = document.createElement('div');
        toast.className = `toast-message toast-message--${type}`;
        toast.textContent = message;
        toast.style.cssText = `
            position: fixed;
            bottom: 20px;
            right: 20px;
            padding: 12px 24px;
            background: ${type === 'error' ? '#dc2626' : '#10b981'};
            color: white;
            border-radius: 8px;
            box-shadow: 0 4px 12px rgba(0,0,0,0.15);
            z-index: 10000;
        `;
        document.body.appendChild(toast);
        setTimeout(() => toast.remove(), 4000);
    },

    /**
     * Render address card
     */
    renderAddressCard(address) {
        const isDefault = address.is_default;
        const name = Security.escapeHtml(address.recipient_name || '');
        const line1 = Security.escapeHtml(address.address_line1 || '');
        const line2 = address.address_line2 ? `${Security.escapeHtml(address.address_line2)}<br>` : '';
        const cityRegion = Security.escapeHtml(`${address.city || ''}, ${address.region || ''} ${address.postal_code || ''}`);
        const phone = address.phone || '';
        const escapedId = Security.escapeAttr(address.id);

        return `
            <div class="address-card ${isDefault ? 'address-card--default' : ''}" data-id="${escapedId}">
                <div class="address-card__header">
                    <div class="address-card__icon">
                        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                            <path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"/>
                            <circle cx="12" cy="10" r="3"/>
                        </svg>
                    </div>
                    ${isDefault ? `
                        <span class="address-card__badge">
                            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                                <polyline points="20 6 9 17 4 12"/>
                            </svg>
                            Default
                        </span>
                    ` : ''}
                </div>
                <div class="address-card__body">
                    <p class="address-card__name">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                            <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/>
                            <circle cx="12" cy="7" r="4"/>
                        </svg>
                        ${name}
                    </p>
                    <p class="address-card__address">
                        ${line1}<br>
                        ${line2}${cityRegion}
                    </p>
                    ${address.delivery_type === 'rural' ? '<p class="address-card__delivery">Rural delivery</p>' : ''}
                    ${phone ? `
                        <p class="address-card__phone">
                            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                                <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.127.96.361 1.903.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.907.339 1.85.573 2.81.7A2 2 0 0 1 22 16.92z"/>
                            </svg>
                            ${Security.escapeHtml(phone)}
                        </p>
                    ` : ''}
                </div>
                <div class="address-card__actions">
                    ${!isDefault ? `
                        <button type="button" class="address-card__btn address-card__btn--default" data-action="set-default" data-id="${escapedId}">
                            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                                <path d="M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z"/>
                            </svg>
                            Set Default
                        </button>
                    ` : ''}
                    <button type="button" class="address-card__btn address-card__btn--edit" data-action="edit" data-id="${escapedId}">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                            <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/>
                            <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/>
                        </svg>
                        Edit
                    </button>
                    <button type="button" class="address-card__btn address-card__btn--delete" data-action="delete" data-id="${escapedId}" title="Delete address">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                            <polyline points="3 6 5 6 21 6"/>
                            <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>
                        </svg>
                    </button>
                </div>
            </div>
        `;
    },

    /**
     * Load all printers from API
     */
    async loadPrinters() {
        const grid = document.getElementById('printers-grid');
        const emptyState = document.getElementById('printers-empty');

        if (!grid || !emptyState) return;

        try {
            // Load from API (server-first)
            let printers = [];
            const response = await API.getUserPrinters();
            if (!response.ok) throw new Error('printers request failed');
            this.clearLoadError(emptyState);
            if (response.ok && response.data) {
                printers = Array.isArray(response.data) ? response.data : (response.data.printers || []);
            }

            printers = await this.enrichPrintersData(printers);
            this.printers = printers;

            if (printers.length > 0) {
                grid.innerHTML = printers.map(p => this.renderPrinterCardLarge(p)).join('');
                grid.hidden = false;
                emptyState.hidden = true;
                this.setupPrinterActionHandlers(grid);
            } else {
                grid.hidden = true;
                emptyState.hidden = false;
            }
        } catch (error) {
            DebugLog.error('Failed to load printers:', error);
            grid.hidden = true;
            this.showLoadError(emptyState, 'printers', () => this.loadPrinters());
            return;
        }
    },

    /**
     * Setup printer action handlers
     */
    setupPrinterActionHandlers(grid) {
        grid.querySelectorAll('[data-action]').forEach(btn => {
            btn.addEventListener('click', (e) => {
                const action = btn.dataset.action;
                const id = btn.dataset.id;

                if (action === 'save-fleet') {
                    this.saveFleetFields(btn);
                } else if (action === 'edit') {
                    this.showAddPrinterSection(id);
                } else if (action === 'delete') {
                    this.confirmDeletePrinter(id);
                }
            });
        });
    },

    /** PUT unit_count / monthly_pages for one saved printer (monthly_pages '' -> null clears it). */
    async saveFleetFields(btn) {
        const box = btn.closest('.printer-card__fleet');
        const count = Number(box.querySelector('[data-field="unit_count"]').value);
        const rawPages = box.querySelector('[data-field="monthly_pages"]').value.trim();
        const pages = rawPages === '' ? null : Number(rawPages);
        if (!Number.isInteger(count) || count < 1 || count > 9999) {
            this.showToast('Enter a whole number from 1 to 9999', 'error');
            return;
        }
        if (pages !== null && (!Number.isInteger(pages) || pages < 1 || pages > 5000000)) {
            this.showToast('Pages per month must be a whole number from 1 to 5,000,000', 'error');
            return;
        }
        btn.disabled = true;
        try {
            this._assertOk(await API.updateUserPrinter(btn.dataset.id, { unit_count: count, monthly_pages: pages }));
            this.showToast('Printer updated', 'success');
        } catch (error) {
            DebugLog.error('Failed to update printer fleet fields:', error);
            this.showToast(error.message || 'Failed to update printer', 'error');
        } finally {
            btn.disabled = false;
        }
    },

    /**
     * ?add=<printer slug> (from a printer page): after the visitor confirms, add
     * that printer once; the param is dropped either way. Signed-out visitors never get here: init() redirects to sign-in
     * with the page query intact (Auth.loginUrl).
     */
    async handleAddParam() {
        const url = new URL(window.location.href);
        const slug = url.searchParams.get('add');
        if (slug === null) return;
        url.searchParams.delete('add');
        try { window.history.replaceState({}, '', url.pathname + url.search + url.hash); } catch (_) { /* best-effort */ }
        if (!/^[a-z0-9][a-z0-9._-]{0,150}$/i.test(slug)) return;
        // A link must not change the account by itself: the visitor confirms the add.
        if (!window.confirm('Add this printer to your printers?')) return;
        try {
            this._assertOk(await API.addUserPrinter({ slug }));
            await this.loadPrinters();
            this.showToast('Printer added', 'success');
        } catch (error) {
            DebugLog.error('Failed to add printer from link:', error);
            this.showToast(error.message || 'Could not add this printer', 'error');
        }
    },

    /**
     * Render large printer card for printers page
     */
    renderPrinterCardLarge(printer) {
        const model = printer.full_name || printer.model_name || printer.model || printer.name || 'Unknown Printer';
        const brand = printer.brand || '';
        const nickname = printer.nickname || printer.location || '';
        const slug = printer.slug || printer.printer_slug || '';

        // Canonical printer URL per docs/storefront/search-dropdown-routing.md.
        const searchUrl = slug
            ? ((typeof buildPrinterUrl === 'function')
                ? buildPrinterUrl(printer, { allowUnbranded: true })
                : `/shop?printer_slug=${encodeURIComponent(slug)}`)
            : model !== 'Unknown Printer'
                ? `/shop?printer_model=${encodeURIComponent(model)}`
                : '/shop';

        const escapedId = Security.escapeAttr(printer.id);

        return `
            <div class="printer-card" data-id="${escapedId}">
                <div class="printer-card__image">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor">
                        <path d="M6 9V2h12v7"/>
                        <path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/>
                        <rect x="6" y="14" width="12" height="8"/>
                        <circle cx="18" cy="12" r="1" fill="currentColor"/>
                    </svg>
                    ${nickname ? `
                        <p class="printer-card__nickname">
                            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                                <path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z"/>
                                <line x1="4" y1="22" x2="4" y2="15"/>
                            </svg>
                            ${Security.escapeHtml(nickname)}
                        </p>
                    ` : ''}
                </div>
                <div class="printer-card__body">
                    ${brand ? `<span class="printer-card__brand">${Security.escapeHtml(brand)}</span>` : ''}
                    <h3 class="printer-card__model">${Security.escapeHtml(model)}</h3>
                </div>
                <div class="printer-card__fleet" data-fleet-for="${escapedId}">
                    <label>How many of this printer?
                        <input type="number" class="form-input" data-field="unit_count" min="1" max="9999" step="1" value="${Security.escapeAttr(Number.isInteger(printer.unit_count) ? printer.unit_count : 1)}">
                    </label>
                    <label>Pages per month (optional)
                        <input type="number" class="form-input" data-field="monthly_pages" min="1" max="5000000" step="1" value="${Security.escapeAttr(Number.isInteger(printer.monthly_pages) ? printer.monthly_pages : '')}">
                    </label>
                    <button type="button" class="printer-card__btn" data-action="save-fleet" data-id="${escapedId}">Save</button>
                </div>
                <div class="printer-card__actions">
                    <a href="${Security.escapeAttr(searchUrl)}" class="printer-card__btn printer-card__btn--find">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                            <circle cx="9" cy="21" r="1"/>
                            <circle cx="20" cy="21" r="1"/>
                            <path d="M1 1h4l2.68 13.39a2 2 0 0 0 2 1.61h9.72a2 2 0 0 0 2-1.61L23 6H6"/>
                        </svg>
                        Compatible Products
                    </a>
                    <button type="button" class="printer-card__btn printer-card__btn--edit" data-action="edit" data-id="${escapedId}">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                            <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/>
                            <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/>
                        </svg>
                    </button>
                    <button type="button" class="printer-card__btn printer-card__btn--delete" data-action="delete" data-id="${escapedId}">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                            <polyline points="3 6 5 6 21 6"/>
                            <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>
                        </svg>
                    </button>
                </div>
            </div>
        `;
    },

    /**
     * Reset the printer finder to its initial state
     */
    resetPrinterFinder() {
        // Reset state
        this.printerFinderState.selectedBrand = null;
        this.printerFinderState.selectedSeries = null;
        this.printerFinderState.selectedModel = null;

        // Clear form values
        document.getElementById('printer-model').value = '';
        document.getElementById('printer-brand').value = '';
        document.getElementById('printer-slug').value = '';
        document.getElementById('printer-full-name').value = '';
        document.getElementById('printer-nickname').value = '';

        // Reset brand buttons
        document.querySelectorAll('#printer-brands .ink-finder__brand-btn').forEach(btn => {
            btn.classList.remove('ink-finder__brand-btn--selected');
        });

        // Reset dropdowns
        const seriesTrigger = document.getElementById('printer-series-trigger');
        const modelTrigger = document.getElementById('printer-model-trigger');
        seriesTrigger.querySelector('.custom-select__value').textContent = 'Choose a series...';
        seriesTrigger.disabled = true;
        modelTrigger.querySelector('.custom-select__value').textContent = 'Choose a model...';
        modelTrigger.disabled = true;

        // Hide action row, disable save
        const actionRow = document.getElementById('printer-action-row');
        if (actionRow) actionRow.hidden = true;
        document.getElementById('printer-save-btn').disabled = true;

        // Show steps
        const steps = document.getElementById('printer-finder-steps');
        if (steps) steps.hidden = false;

        this.updatePrinterFinderSteps();
    },

    /**
     * Show the inline add-printer section
     */
    showAddPrinterSection(printerId = null) {
        const section = document.getElementById('add-printer-section');
        if (!section) return;

        const title = document.getElementById('printer-section-title');
        const form = document.getElementById('printer-form');
        const saveBtn = document.getElementById('printer-save-btn');

        this.resetPrinterFinder();

        if (printerId) {
            // Edit mode — only show nickname field
            const printer = this.printers?.find(p => p.id === printerId);
            if (printer) {
                title.textContent = 'Edit Printer';
                saveBtn.textContent = 'Update Printer';
                this.editingPrinterId = printerId;

                // Pre-fill hidden fields
                const fullName = printer.full_name || printer.fullName || `${printer.brand || ''} ${printer.model || printer.name || ''}`.trim();
                document.getElementById('printer-model').value = printer.model || printer.name || '';
                document.getElementById('printer-brand').value = printer.brand || '';
                document.getElementById('printer-slug').value = printer.slug || printer.printer_slug || '';
                document.getElementById('printer-full-name').value = fullName;
                document.getElementById('printer-nickname').value = printer.nickname || printer.location || '';

                // Hide steps, show action row with nickname pre-filled
                const steps = document.getElementById('printer-finder-steps');
                if (steps) steps.hidden = true;

                const actionRow = document.getElementById('printer-action-row');
                if (actionRow) actionRow.hidden = false;

                saveBtn.disabled = false;
            }
        } else {
            // Add mode
            title.textContent = 'Save a Printer';
            saveBtn.textContent = 'Save Printer';
            this.editingPrinterId = null;
            form.reset();
        }

        this.updatePrinterFinderSteps();
        section.hidden = false;
        document.body.style.overflow = 'hidden';
    },

    /**
     * Hide the inline add-printer section
     */
    hideAddPrinterSection() {
        const section = document.getElementById('add-printer-section');
        if (section) {
            section.hidden = true;
            document.body.style.overflow = '';
            this.editingPrinterId = null;
            this.closeAllDropdowns();
            this.resetPrinterFinder();
        }
    },

    /**
     * Save printer to API
     */
    async savePrinter() {
        const errorEl = document.getElementById('printer-form-error');
        const saveBtn = document.getElementById('printer-save-btn');

        const model = document.getElementById('printer-model').value.trim();
        const brand = document.getElementById('printer-brand').value.trim();
        const slug = document.getElementById('printer-slug').value.trim();
        const fullName = document.getElementById('printer-full-name').value.trim();
        const nickname = document.getElementById('printer-nickname').value.trim();

        // Validate
        if (!model) {
            errorEl.textContent = 'Please select a printer model.';
            errorEl.hidden = false;
            return;
        }

        errorEl.hidden = true;
        saveBtn.disabled = true;
        // hideAddPrinterSection() nulls editingPrinterId — capture the mode up
        // front so the toast and button label stay truthful (same ERR-096
        // pattern as the address modal).
        const wasEditing = !!this.editingPrinterId;
        saveBtn.textContent = wasEditing ? 'Updating...' : 'Saving...';

        try {
            // Server-first: use API
            if (this.editingPrinterId) {
                this._assertOk(await API.updateUserPrinter(this.editingPrinterId, { nickname: nickname || null }));
            } else {
                const printerId = document.getElementById('printer-printer-id').value;
                if (!printerId) {
                    errorEl.textContent = 'Could not find this printer in our system.';
                    errorEl.hidden = false;
                    saveBtn.disabled = false;
                    saveBtn.textContent = 'Save Printer';
                    return;
                }
                this._assertOk(await API.addUserPrinter({ printer_id: printerId }));
            }

            this.hideAddPrinterSection();
            await this.loadPrinters();
            this.showToast(wasEditing ? 'Printer updated' : 'Printer added', 'success');
        } catch (error) {
            DebugLog.error('Failed to save printer:', error);
            errorEl.textContent = error.message || 'Failed to save printer.';
            errorEl.hidden = false;
        } finally {
            saveBtn.disabled = false;
            saveBtn.textContent = wasEditing ? 'Update Printer' : 'Save Printer';
        }
    },

    /**
     * Confirm delete printer
     */
    confirmDeletePrinter(printerId) {
        this.deletingPrinterId = printerId;
        const modal = document.getElementById('delete-printer-modal');
        if (modal) {
            modal.hidden = false;
            document.body.style.overflow = 'hidden';
        }
    },

    /**
     * Delete printer via API
     */
    async deletePrinter() {
        if (!this.deletingPrinterId) return;

        const btn = document.getElementById('delete-printer-confirm-btn');
        if (btn) {
            btn.disabled = true;
            btn.textContent = 'Removing...';
        }

        try {
            // Server-first: use API
            this._assertOk(await API.deleteUserPrinter(this.deletingPrinterId));

            this.closeDeletePrinterModal();
            await this.loadPrinters();
            this.showToast('Printer removed', 'success');
        } catch (error) {
            DebugLog.error('Failed to delete printer:', error);
            this.showToast('Failed to remove printer', 'error');
        } finally {
            if (btn) {
                btn.disabled = false;
                btn.textContent = 'Remove';
            }
        }
    },

    /**
     * Close delete printer modal
     */
    closeDeletePrinterModal() {
        const modal = document.getElementById('delete-printer-modal');
        if (modal) {
            modal.hidden = true;
            document.body.style.overflow = '';
            this.deletingPrinterId = null;
        }
    }
};

/**
 * BUY AGAIN (ERR-296, turnaround doc #18). There is no authed one-call reorder
 * endpoint (/api/reorder/load/:orderId needs the signed `t` only emails carry),
 * so the order's lines go through the SAME path the guest reorder emails use:
 * /cart?add=SKU:QTY,… (CartDeepLink). That is where unknown/inactive SKUs,
 * the 12-line cap and the 1–20 qty clamp are handled and REPORTED on /cart —
 * one reorder path, not two that drift.
 */
const BuyAgain = {
    /** Pure. Order lines → { href, lines, missingSku }. href null = nothing to add. */
    hrefFor(items) {
        const tokens = [];
        let missingSku = 0;
        (Array.isArray(items) ? items : []).forEach((item) => {
            if (!item) return;
            const sku = (item.product && item.product.sku) || item.product_sku || item.sku || '';
            const qty = Math.max(1, Math.floor(Number(item.quantity)) || 1);
            if (typeof sku !== 'string' || !sku.trim()) { missingSku++; return; }
            tokens.push(`${sku.trim()}:${qty}`);
        });
        return {
            href: tokens.length ? `/cart?add=${encodeURIComponent(tokens.join(','))}` : null,
            lines: tokens.length,
            missingSku,
        };
    },

    /** Fetch the order, then hand its lines to /cart. Loud on every failure. */
    async go(orderNumber, btn) {
        const toast = (msg, type) => (typeof showToast === 'function' ? showToast(msg, type) : DebugLog.warn(msg));
        if (btn) { btn.disabled = true; btn.dataset.label = btn.textContent; btn.textContent = 'Loading…'; }
        try {
            const resp = await API.getOrder(orderNumber);
            const order = resp && resp.ok ? resp.data : null;
            const items = order ? (order.items || order.order_items) : null;
            if (!Array.isArray(items)) throw new Error('order unreadable');
            const plan = this.hrefFor(items);
            if (!plan.href) {
                toast('We could not find the products from that order. Please search for them instead.', 'error');
                return;
            }
            if (plan.missingSku) DebugLog.warn(`[BuyAgain] order ${orderNumber}: ${plan.missingSku} line(s) had no SKU and were not added`);
            window.location.href = plan.href;
        } catch (_) {
            toast('We could not load that order just now. Please try again.', 'error');
        } finally {
            if (btn && btn.isConnected) { btn.disabled = false; btn.textContent = btn.dataset.label || 'Buy again'; }
        }
    },
};

// One delegated handler for every Buy again button (orders table, dashboard
// recent orders, order detail) — rows are re-rendered, listeners would not be.
document.addEventListener('click', (e) => {
    const btn = e.target.closest && e.target.closest('[data-buy-again]');
    if (!btn || btn.disabled) return;
    e.preventDefault();
    BuyAgain.go(btn.getAttribute('data-buy-again'), btn);
});

// Initialize when DOM is ready
document.addEventListener('DOMContentLoaded', () => {
    // Small delay to ensure Auth is initialized first
    setTimeout(() => AccountPage.init(), 200);
});

// Make available globally
window.AccountPage = AccountPage;
window.BuyAgain = BuyAgain;
