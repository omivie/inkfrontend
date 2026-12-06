/**
 * Business Centre — /business
 * ===========================
 *
 * The one surface an approved B2B customer gets: what their business account
 * has saved them, what they've spent, what they reorder, and their invoices —
 * so they can look an invoice up here instead of digging through their inbox.
 *
 * THREE GATE STATES, AND THE MIDDLE ONE IS THE POINT
 * --------------------------------------------------
 * Business.getStatus() folds "you are not a business account" and "we could not
 * reach the backend" into the same inactive shape. Telling a paying customer
 * they don't have a business account because a 500 happened is the ERR-139
 * failure exactly: the outage looks identical to a deliberate answer. So this
 * page reads Business._statusDegraded and renders a THIRD state — "couldn't
 * confirm, try again" — which is neither "welcome" nor "you're not eligible".
 * A signed-in user is never redirected away; a redirect makes a shared link
 * look broken and destroys the evidence of what went wrong.
 *
 * EVERY PANEL FAILS ALONE
 * -----------------------
 * Panels load independently via allSettled and each owns an error+Retry pane.
 * One dead endpoint must never blank the page, and a section that couldn't load
 * must never render as an empty state — "no invoices" and "we couldn't fetch
 * your invoices" are different sentences and the user has to get the right one.
 *
 * EACH LOADER OWNS ITS OWN TILES (ERR-141)
 * ----------------------------------------
 * The three headline tiles are fed by TWO endpoints: `saved` and `spend` come
 * from /analytics/series, `outstanding` from /account/summary. They race under
 * allSettled, so a loader that writes a tile it does not own overwrites a good
 * number with "Unavailable just now" whenever it happens to finish second.
 * loadSummary() therefore touches ONLY #stat-outstanding-*, and loadSeries()
 * (via setSeriesTiles) touches ONLY #stat-saved-* and #stat-spend-* — on
 * failure as well as success.
 *
 * MONEY
 * -----
 * Every nullable figure goes through OrderTotals.format(), which renders `—`
 * for null. formatPrice(null) returns '' — an invisible field that reads as
 * "nothing here" rather than "not reported". The headline outstanding balance
 * comes from the summary endpoint and is NEVER summed from the invoice list:
 * that list is paginated, so summing page 1 understates the debt confidently.
 *
 * ERROR CODES ARE FLAT (`res.code`), NOT `res.error.code`
 * ------------------------------------------------------
 * The backend envelope really is `{ok:false, error:{code, message}}`, but
 * js/api.js normalises it — `errorCode = data.error.code ?? data.code` — and
 * hands callers a FLAT `{ok:false, error:<message string>, code:<CODE>}`. On an
 * error envelope `res.error` is a STRING, so `res.error.code` is undefined and
 * every branch keyed off it silently takes the wrong path. Read `.code`.
 * (Pinned by tests/business-centre-aug2026.test.js §7.)
 */
(function () {
    'use strict';

    const esc = (v) => (typeof Security !== 'undefined' && Security.escapeHtml)
        ? Security.escapeHtml(String(v ?? ''))
        : String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

    /** Nullable money. `—` for "not reported", never a confident $0.00. */
    const money = (n) => (typeof OrderTotals !== 'undefined' && OrderTotals.format)
        ? OrderTotals.format(n)
        : (n === null || n === undefined ? '—' : `$${Number(n).toFixed(2)}`);

    const fmtDate = (iso) => {
        if (!iso) return '';
        try {
            return new Date(iso).toLocaleDateString('en-NZ', { year: 'numeric', month: 'short', day: 'numeric' });
        } catch { return ''; }
    };

    /** `null` for anything that isn't a real number. '' and undefined are NOT 0. */
    const num = (v) => (v === null || v === undefined || v === ''
        ? null
        : (Number.isFinite(Number(v)) ? Number(v) : null));

    /** Local calendar date as YYYY-MM-DD, for string-comparing date-only fields. */
    const dateISO = (d) => {
        const p = (n) => String(n).padStart(2, '0');
        return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
    };
    const todayISO = () => dateISO(new Date());

    /**
     * Two nullable figures added. `null` the moment either half is unknown.
     *
     * "Total saved" sits directly beside the two figures it is made of, so a
     * total that quietly treated a missing component as 0 would be visibly wrong
     * to anyone who added the tiles up — and invisibly wrong to everyone else.
     * There is deliberately no `|| 0` anywhere near this (ERR-063 family).
     */
    const sumOrNull = (a, b) => (a === null || b === null ? null : Math.round((a + b) * 100) / 100);

    /** Performance-overview range presets. */
    const RANGE_DAYS = { '6m': 183, '12m': 365, '2y': 730 };

    /**
     * The floor "All" falls back to before we know when the account started.
     *
     * "All" has to ASK for everything explicitly: sending no window looks like
     * the right way to say "no filter", but the endpoint's no-parameter default
     * is *the last 12 months* (brief §1), so an omitted range would quietly make
     * All identical to 12 months while the button claimed otherwise.
     *
     * It cannot just send a very old date either. Probed against production
     * 2026-08-05, the endpoint neither clamps nor errors — `from=2000-01-01`
     * returns **320 monthly buckets**, all but a handful empty, and the chart
     * becomes an unreadable smear. So All really asks for `first_order_at`, and
     * only falls back here when no payload has told us that yet.
     */
    const ALL_TIME_FROM = '2000-01-01';

    /** Buckets a window SHOULD contain, so a short series can announce itself. */
    const expectedBuckets = (from, to, grain) => {
        const a = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(from || ''));
        const b = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(to || ''));
        if (!a || !b) return 0;
        if (grain === 'week') {
            const da = new Date(Number(a[1]), Number(a[2]) - 1, Number(a[3]));
            const db = new Date(Number(b[1]), Number(b[2]) - 1, Number(b[3]));
            return Math.floor((db - da) / 604800000) + 1;
        }
        return (Number(b[1]) - Number(a[1])) * 12 + (Number(b[2]) - Number(a[2])) + 1;
    };

    /**
     * Overdue is DERIVED, exactly as the backend derives it for `?status=overdue`:
     * unpaid AND past the due date. There is no `is_overdue` flag on a row, yet
     * the summary tile counts overdue invoices — so without this the customer is
     * told "1 overdue" and then handed a list where nothing says which one.
     *
     * Compared as YYYY-MM-DD strings on purpose: `due_date` is date-only, and
     * parsing it to a Date makes it UTC midnight, which reads as "yesterday" all
     * morning in NZ and would brand a same-day invoice overdue.
     */
    const isOverdue = (inv) => {
        if (!inv || String(inv.status || '').toLowerCase() !== 'unpaid') return false;
        const due = String(inv.due_date || '');
        if (!/^\d{4}-\d{2}-\d{2}/.test(due)) return false;
        return due.slice(0, 10) < todayISO();
    };

    const $ = (id) => document.getElementById(id);
    const show = (id, on) => { const el = $(id); if (el) el.hidden = !on; };

    const warn = (...a) => {
        if (typeof DebugLog !== 'undefined' && DebugLog && typeof DebugLog.warn === 'function') DebugLog.warn(...a);
    };

    const STATUS_LABEL = { paid: 'Paid', unpaid: 'Unpaid', void: 'Void', draft: 'Draft' };

    /** Invoices tab page size. Anything beyond it is paged in, never dropped. */
    const PAGE_SIZE = 20;

    /**
     * One reorder tile's price line.
     *
     * Three server-supplied fields, no arithmetic:
     *   price        what THIS account pays (contract price, or list)
     *   list_price   what everyone else pays — a "was" only when it is higher
     *   price_source 'contract' | 'list'
     *
     * Quantity is 1 on a reorder tile, so no volume rung applies; the ladder is
     * applied once the item is actually added to the cart. Saying "$X ea" and
     * nothing about rungs is therefore the honest form here — the old tile led
     * with an entry-rung price ("$22.78 ea at 3+") for a button that adds one.
     */
    function reorderPriceHtml(it) {
        const price = Number(it && it.price);
        if (!Number.isFinite(price) || price <= 0) return '— price unavailable';
        const list = Number(it && it.list_price);
        const cheaper = Number.isFinite(list) && list > price + 0.005;
        const was = cheaper ? ` <s class="business-reorder__was">${esc(money(list))}</s>` : '';
        const tag = it && it.price_source === 'contract'
            ? ' <span class="business-reorder__contract">your price</span>' : '';
        return `${esc(money(price))} ea${was}${tag}`;
    }

    const BusinessPage = {

        _tab: 'overview',
        _invoicesLoaded: false,
        _invoicePage: 1,
        _invoiceShown: 0,
        _detailCache: {},

        // ── Performance overview ────────────────────────────────────────────
        // `range` and `grain` are SERVER state — changing either refetches.
        // `mode` and `hidden` are ours alone and redraw from the payload we
        // already have, so a legend click never costs a round trip.
        _perfRange: '12m',
        _perfGrain: 'month',
        _perfMode: 'period',
        _perfHidden: [],
        _perfFrom: '',
        _perfTo: '',
        _perfPayload: null,
        /** Monotonic request token. A slow 6m response must not repaint a 2y view. */
        _seriesSeq: 0,
        /** Once a real figure is on a lifetime tile, no later failure may take it off. */
        _tilesSet: false,
        _resizeTimer: null,

        async init() {
            if (!$('business-main')) return;   // not this page

            await this.waitForAuth();

            this.captureReferral();

            const demo = await this.loadDemo();

            if (typeof Auth === 'undefined' || !Auth.isAuthenticated || !Auth.isAuthenticated()) {
                // A GUEST gets the explainer, not a login wall.
                //
                // This used to redirect to /account/login?redirect=/business.
                // That made the page unreachable for the one audience it most
                // needed to reach: at the time every other B2B surface — PDP
                // ladders, card overlays, cart nudges, the account panel —
                // rendered only for a signed-in APPROVED account, so a
                // prospective business customer had NO way to discover any of
                // it. The footer's "Business & Bulk Pricing" link led straight
                // to a sign-in form that explained nothing.
                //
                // The ladders are public now, so discovery is no longer the
                // argument — but the reasoning holds for what is still gated
                // (invoices, Net 30, credit), and a guest who clicks through
                // still deserves an explanation rather than a login wall.
                //
                // #business-denied says exactly what they need ("this area is
                // for approved business accounts… request a quote") and carries
                // nothing account-specific, so showing it to a guest leaks
                // nothing. Signed-in-but-unapproved users already saw it.
                if (!demo) {
                    show('business-loading', false);
                    show('business-denied', true);
                    this.markGuest();
                    this.renderOpen();
                    this.renderApply('guest');
                    return;
                }
            }

            const retry = $('business-gate-retry');
            if (retry) retry.addEventListener('click', () => { Business.reset(); this.gate(); });

            document.querySelectorAll('[data-retry]').forEach((btn) => {
                btn.addEventListener('click', () => this.reload(btn.getAttribute('data-retry')));
            });
            document.querySelectorAll('[data-tab]').forEach((btn) => {
                btn.addEventListener('click', () => this.setTab(btn.getAttribute('data-tab'), true));
            });
            document.querySelectorAll('[data-tab-link]').forEach((btn) => {
                btn.addEventListener('click', () => this.setTab(btn.getAttribute('data-tab-link'), true));
            });
            ['invoice-filter-status', 'invoice-filter-from', 'invoice-filter-to'].forEach((id) => {
                const el = $(id);
                if (el) el.addEventListener('change', () => this.loadInvoices());
            });
            const clear = $('invoice-filter-clear');
            if (clear) clear.addEventListener('click', () => {
                ['invoice-filter-status', 'invoice-filter-from', 'invoice-filter-to'].forEach((id) => {
                    const el = $(id); if (el) el.value = '';
                });
                this.loadInvoices();
            });
            const more = $('invoices-more');
            if (more) more.addEventListener('click', () => this.loadInvoices(true));

            this.wirePerfControls();

            window.addEventListener('hashchange', () => this.setTab(this.readTab(), false));

            await this.gate();
        },

        // ── Open page + Apply (ERR-297) ─────────────────────────────────────
        //
        // /business used to be a locked door: one paragraph and a /quote button
        // for everyone who was not already approved, because "no application
        // endpoint exists" (tests/legal-pages §7). That premise was wrong: the
        // endpoint is POST-only, so our GET read its 404 as absence. Measured
        // 2026-09-29: GET /api/business/apply 404, POST without a token 401.

        /** Terms are static HTML; the ladder and the contact line are rendered here. */
        renderOpen() {
            if (this._openRendered) return;
            this._openRendered = true;
            this.renderContact();
            this.renderLadder();
        },

        renderContact() {
            const el = $('business-contact');
            const L = typeof LegalConfig !== 'undefined' ? LegalConfig : null;
            if (!el || !L) return;   // the static sentence stays — it is still true
            const who = L.invoice && L.invoice.contactName ? `${esc(L.invoice.contactName)} on ` : '';
            el.innerHTML = `Call ${who}<a href="tel:${esc(L.phoneE164)}">${esc(L.phoneDisplay)}</a>`
                + ` or email <a href="mailto:${esc(L.email)}">${esc(L.email)}</a>.`;
        },

        /**
         * The volume ladder from /api/site/value-props — the same source and the
         * same table as /bulk-pricing, so the two pages cannot disagree. A failed
         * read SAYS so; it never leaves the loading line up or an empty box.
         */
        async renderLadder() {
            const box = $('business-ladder');
            if (!box) return;
            const ready = typeof ValueProps !== 'undefined' && typeof ValuePages !== 'undefined';
            const res = ready ? await ValueProps.load().catch(() => ({ ok: false })) : { ok: false };
            const vol = res && res.ok ? ValueProps.volume(res.data) : null;
            const table = vol ? ValuePages.tiersTableHtml(vol.tiers) : '';
            if (!res || !res.ok || !ready) {
                warn('[BusinessPage] value-props unavailable — ladder not shown');
                if (ready) ValuePages.unavailable(box);
                else box.innerHTML = '<p class="value-page__error">We couldn\'t load the current price breaks just now. Please refresh the page.</p>';
                return;
            }
            if (!vol || !table) {
                // An honest answer, not a failure: the programme is off, or it
                // has no tiers. Say which rather than print an empty table.
                box.innerHTML = '<p class="business-gate__msg">Volume price breaks aren\'t running just now. <a href="/quote">Ask us for a quote</a> on larger orders.</p>';
                return;
            }
            box.innerHTML = (vol.headline ? `<p class="business-gate__msg">${esc(vol.headline)}</p>` : '')
                + table
                + (vol.detail ? `<p class="business-gate__msg">${esc(vol.detail)}</p>` : '');
        },

        /**
         * The Apply panel. `state` is 'guest', 'degraded', or Business.applyState()
         * ({status, canApply} with canApply null when the server did not say).
         *
         *   guest                 sign in / create account, back to #apply
         *   degraded              "couldn't check" — never a guess either way
         *   pending               received, no form (a second POST would 409)
         *   approved              handled by gate() — never reaches here
         *   suspended / closed    talk to us, no form
         *   rejected + canApply   form, "Apply again" → /reapply
         *   canApply true         form → /apply
         *   canApply false        talk to us, no form
         *   canApply null         form (loud warn): the server's 409 decides.
         *                         Hiding the form on a MISSING field would lock
         *                         every prospect out silently. Since BF-095
         *                         (2026-10-06) every status answer carries it, so
         *                         null now means a contract break, not a branch.
         */
        renderApply(state) {
            const box = $('business-apply-state');
            const form = $('business-apply-form');
            if (!box || !form) return;
            const L = typeof LegalConfig !== 'undefined' ? LegalConfig : {};
            const talk = `Please call <a href="tel:${esc(L.phoneE164 || '+64274740115')}">${esc(L.phoneDisplay || '027 474 0115')}</a> or email <a href="mailto:${esc(L.email || 'support@inkcartridges.co.nz')}">${esc(L.email || 'support@inkcartridges.co.nz')}</a>.`;
            const heading = $('business-apply-heading');
            form.hidden = true;
            this._applyEndpoint = null;
            if (heading) heading.textContent = 'Apply for a business account';

            if (state === 'guest') {
                const back = encodeURIComponent('/business#apply');
                box.innerHTML = '<p class="business-gate__msg">Sign in or create a free account first, so your application, orders and invoices sit on one account.</p>'
                    + `<p class="business-apply__actions"><a class="btn btn--primary" data-apply-signin href="/account/login?redirect=${back}">Sign in to apply</a> `
                    + `<a class="btn btn--outline" data-apply-signup href="/account/login?tab=register&amp;redirect=${back}">Create an account</a></p>`;
                return;
            }
            if (state === 'degraded' || !state) {
                if (!state) warn('[BusinessPage] no application status to render — treated as unknown');
                box.innerHTML = '<p class="business-gate__msg">We couldn\'t check whether you already have an application with us. Use <strong>Try again</strong> above, or ' + talk.charAt(0).toLowerCase() + talk.slice(1) + '</p>';
                return;
            }

            const status = state.status;
            const canApply = state.canApply;
            if (status === 'pending') {
                box.innerHTML = `<p class="business-gate__msg"><strong>We have your application.</strong> We'll email you when it has been reviewed. Questions in the meantime? ${talk}</p>`;
                return;
            }
            if (status === 'suspended' || status === 'closed' || canApply === false) {
                box.innerHTML = `<p class="business-gate__msg">Your business account needs a word with us before anything changes online. ${talk}</p>`;
                return;
            }
            if (canApply === null) {
                warn('[BusinessPage] /api/business/status has no can_apply — showing the form; the server decides', status);
            }
            const reapply = status === 'rejected';
            this._applyEndpoint = reapply ? '/api/business/reapply' : '/api/business/apply';
            if (heading) heading.textContent = reapply ? 'Apply again' : 'Apply for a business account';
            box.innerHTML = reapply
                ? '<p class="business-gate__msg">Your last application wasn\'t approved. If something has changed, you can apply again below.</p>'
                : '<p class="business-gate__msg">Tell us about your business.</p>';
            form.hidden = false;
            this.prefillApply(form);
            this.wireApply(form);
            if (location.hash === '#apply') {
                const sec = $('apply');
                if (sec && sec.scrollIntoView) sec.scrollIntoView({ block: 'start' });
            }
        },

        prefillApply(form) {
            const user = typeof Auth !== 'undefined' && Auth.getUser ? Auth.getUser() : null;
            if (!user) return;
            const email = form.elements.namedItem('contact_email');
            if (email && !email.value && user.email) email.value = user.email;
            const name = form.elements.namedItem('contact_name');
            const full = user.user_metadata && user.user_metadata.full_name;
            if (name && !name.value && full) name.value = full;
        },

        wireApply(form) {
            if (form._wired) return;
            form._wired = true;
            form.addEventListener('submit', (e) => { e.preventDefault(); this.submitApply(form); });
        },

        /**
         * Read + check the form. Returns {body, errors}. Pure over the form's
         * values: optional fields that are blank are LEFT OUT (the server
         * validates what it is sent; an empty string is not "no answer").
         */
        readApplyForm(form) {
            const REQUIRED = { company_name: 'Enter your company name.', contact_name: 'Enter your name.', contact_email: 'Enter your email address.' };
            const OPTIONAL = ['nzbn', 'contact_phone', 'estimated_monthly_spend', 'industry', 'business_type', 'ap_email'];
            const SPEND = ['under_500', '500_1000', '1000_2500', '2500_5000', 'over_5000'];
            // The backend's enums (businessApplicationSchema); anything else 400s.
            const INDUSTRY = ['education', 'healthcare', 'government', 'retail', 'technology', 'manufacturing', 'professional_services', 'hospitality', 'office_supplies', 'other'];
            const BUSINESS_TYPE = ['sole_trader', 'partnership', 'llc', 'trust', 'government', 'nonprofit'];
            const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
            const val = (n) => { const el = form.elements.namedItem(n); return el ? String(el.value || '').trim() : ''; };
            const body = {};
            const errors = [];
            for (const [name, msg] of Object.entries(REQUIRED)) {
                const v = val(name);
                if (!v) errors.push({ name, text: msg });
                else body[name] = v;
            }
            for (const name of OPTIONAL) {
                let v = val(name);
                if (!v) continue;
                if (name === 'nzbn') v = v.replace(/\s+/g, '');
                body[name] = v;
            }
            if (body.contact_email && !EMAIL.test(body.contact_email)) errors.push({ name: 'contact_email', text: 'Enter a valid email address.' });
            if (body.ap_email && !EMAIL.test(body.ap_email)) errors.push({ name: 'ap_email', text: 'Enter a valid accounts payable email, or leave it blank.' });
            if (body.nzbn && !/^\d{13}$/.test(body.nzbn)) errors.push({ name: 'nzbn', text: 'An NZBN is 13 digits. Leave it blank if you don\'t have it to hand.' });
            if (body.estimated_monthly_spend && !SPEND.includes(body.estimated_monthly_spend)) errors.push({ name: 'estimated_monthly_spend', text: 'Choose a monthly spend from the list.' });
            if (body.industry && !INDUSTRY.includes(body.industry)) errors.push({ name: 'industry', text: 'Choose an industry from the list.' });
            if (body.business_type && !BUSINESS_TYPE.includes(body.business_type)) errors.push({ name: 'business_type', text: 'Choose a business type from the list.' });
            // Addresses go as objects (invoices print address1/city/postcode); a
            // blank one is left out, a half-filled one is an error.
            for (const [kind, label] of [['billing', 'billing'], ['shipping', 'delivery']]) {
                const a = {};
                for (const k of ['address1', 'address2', 'city', 'region', 'postcode']) { const v = val(`${kind}_${k}`); if (v) a[k] = v; }
                if (Object.keys(a).length === 0) continue;
                if (!a.address1 || !a.city || !a.postcode) errors.push({ name: `${kind}_address1`, text: `Enter the ${label} street address, city and postcode, or leave it all blank.` });
                else body[`${kind}_address`] = a;
            }
            return { body, errors };
        },

        showApplyErrors(form, errors) {
            const summary = $('business-apply-errors');
            form.querySelectorAll('[aria-invalid="true"]').forEach((el) => {
                el.removeAttribute('aria-invalid');
                el.removeAttribute('aria-describedby');
            });
            form.querySelectorAll('.quote-field-error').forEach((el) => el.remove());
            if (!summary) return;
            if (!errors.length) { summary.hidden = true; summary.textContent = ''; return; }
            summary.innerHTML = `<p>${errors.length === 1 ? 'One thing needs fixing:' : 'A few things need fixing:'}</p><ul>`
                + errors.map((e) => `<li><a href="#" data-field="${esc(e.name)}">${esc(e.text)}</a></li>`).join('') + '</ul>';
            for (const e of errors) {
                const input = form.elements.namedItem(e.name);
                if (!input || !input.insertAdjacentElement) continue;
                const id = `business-apply-err-${e.name}`;
                const span = document.createElement('span');
                span.id = id;
                span.className = 'quote-field-error';
                span.textContent = e.text;
                input.insertAdjacentElement('afterend', span);
                input.setAttribute('aria-invalid', 'true');
                input.setAttribute('aria-describedby', id);
            }
            summary.querySelectorAll('a[data-field]').forEach((a) => a.addEventListener('click', (ev) => {
                ev.preventDefault();
                const el = form.elements.namedItem(a.getAttribute('data-field'));
                if (el && el.focus) el.focus();
            }));
            summary.hidden = false;
            summary.setAttribute('tabindex', '-1');
            if (summary.focus) summary.focus();
        },

        async submitApply(form) {
            if (this._applying || !this._applyEndpoint) return;
            const { body, errors } = this.readApplyForm(form);
            this.showApplyErrors(form, errors);
            if (errors.length) return;
            const stateBox = $('business-apply-state');
            if (stateBox) stateBox.querySelectorAll('.business-apply__error').forEach((el) => el.remove());

            const btn = $('business-apply-submit');
            const box = $('business-apply-state');
            this._applying = true;
            if (btn) { btn.disabled = true; btn.textContent = 'Sending…'; }
            let res;
            try {
                res = await API.post(this._applyEndpoint, body);
            } catch (e) {
                // RATE_LIMITED has TWO shapes (ERR-266): resolved, or THROWN with
                // .code. Keep the code either way.
                res = { ok: false, error: e && e.message, code: e && e.code };
            }
            this._applying = false;
            if (btn) { btn.disabled = false; btn.textContent = 'Send application'; }

            if (res && res.ok) {
                form.hidden = true;
                if (box) box.innerHTML = '<p class="business-gate__msg"><strong>Thanks, we have your application.</strong> We\'ll email you when it has been reviewed.</p>';
                Business.reset();
                return;
            }
            if (res && res.code === 'RATE_LIMITED') {
                // /api/business/apply and /reapply allow 5 attempts per 24h.
                // Since BF-095 (backend 2026-10-06) the limiter runs AFTER sign-in
                // and counts per signed-in USER, no longer per IP — colleagues on
                // one office connection no longer share 5. "Try again in a minute"
                // would still be a lie, so give them a person instead.
                const L = typeof LegalConfig !== 'undefined' ? LegalConfig : {};
                if (box) box.querySelectorAll('.business-apply__error').forEach((el) => el.remove());
                if (box) box.insertAdjacentHTML('beforeend', '<p class="business-apply__error" role="alert">We can\'t take another online application from your account today. Your answers are still in the form. '
                    + `Please call <a href="tel:${esc(L.phoneE164 || '+64274740115')}">${esc(L.phoneDisplay || '027 474 0115')}</a> or email <a href="mailto:${esc(L.email || 'support@inkcartridges.co.nz')}">${esc(L.email || 'support@inkcartridges.co.nz')}</a> and we\'ll set the account up with you.</p>`);
                warn('[BusinessPage] application rate-limited', res.retry_after);
                return;
            }
            if (res && res.code === 'VALIDATION_FAILED') {
                const details = Array.isArray(res.details) ? res.details : [];
                const known = details.filter((d) => d && d.field && form.elements.namedItem(d.field))
                    .map((d) => ({ name: d.field, text: String(d.message || 'Check this field.') }));
                this.showApplyErrors(form, known.length ? known : [{ name: 'company_name', text: res.error || 'Please check the form and try again.' }]);
                return;
            }
            // 409 codes (BF-095, backend 2026-10-06), on /apply AND /reapply.
            // Each says outright what the account's state is, so the panel is
            // rendered from the code itself — never from a status re-read that
            // could fail and leave a pending applicant staring at a form.
            if (res && res.code === 'APPLICATION_PENDING') {
                Business.reset();
                this.renderApply({ status: 'pending', canApply: false });
                return;
            }
            if (res && res.code === 'ALREADY_APPROVED') {
                form.hidden = true;
                Business.reset();
                await this.gate();
                return;
            }
            // Any other refusal (a 5xx carries no code): the truth is the
            // server's CURRENT status, so re-read it rather than guess from the
            // error: a pending/approved answer re-renders the right panel, and
            // anything else keeps the form (values intact) with a plain error.
            warn('[BusinessPage] application not accepted:', res && res.code, res && res.error);
            Business.reset();
            let status = null;
            try { status = await Business.getStatus(); } catch (_) { status = null; }
            const apply = Business.applyState ? Business.applyState() : null;
            if (status && status.active) { await this.gate(); return; }
            if (apply && (apply.status === 'pending' || apply.canApply === false)) { this.renderApply(apply); return; }
            if (box) box.querySelectorAll('.business-apply__error').forEach((el) => el.remove());
            if (box) box.insertAdjacentHTML('beforeend', '<p class="business-apply__error" role="alert">We couldn\'t send your application just now. Your answers are still in the form. Please try again in a minute.</p>');
        },

        /**
         * Add the sign-in route to the denied gate, for guests only.
         *
         * The gate serves two different people. A prospective customer needs
         * /quote (already in the markup). An ALREADY-APPROVED customer who is
         * simply signed out needs to be told that signing in is what turns the
         * prices on — they see plain retail everywhere and nothing on the site
         * explains why. Injected rather than shipped in the HTML so a
         * signed-in-but-unapproved user is never offered a sign-in link they
         * have already used.
         */
        markGuest() {
            const gate = $('business-denied');
            if (!gate || gate.querySelector('[data-guest-signin]')) return;
            const p = document.createElement('p');
            p.className = 'business-gate__signin';
            p.innerHTML = 'Already approved? ' +
                '<a data-guest-signin href="/account/login?redirect=/business">Sign in to see your prices.</a>';
            gate.appendChild(p);
        },

        /**
         * DEVELOPMENT ONLY — load js/business-demo.js, which fills this page with
         * generated figures so the populated layout can be reviewed on an account
         * that has no order history yet.
         *
         * The guard is repeated HERE as well as inside that module, and it has to
         * stay that way: this copy means the file is never even requested on a
         * deployed host, so fabricated money figures cannot reach a real customer
         * through a stale cache, a copied URL or a mistake in the module. Both
         * conditions are required — a dev hostname AND an explicit ?demo=1.
         *
         * @returns {Promise<boolean>} whether demo mode is on
         */
        async loadDemo() {
            const local = location.hostname === 'localhost' || location.hostname === '127.0.0.1';
            if (!local) return false;

            let opted = false;
            try {
                const p = new URLSearchParams(location.search).get('demo');
                opted = p === '1' || p === 'true' ||
                    (p !== '0' && p !== 'false' && sessionStorage.getItem('ink_business_demo') === '1');
            } catch { return false; }
            if (!opted) return false;

            if (typeof BusinessDemo === 'undefined') {
                await new Promise((resolve) => {
                    const s = document.createElement('script');
                    s.src = '/js/business-demo.js';
                    s.onload = resolve;
                    s.onerror = () => { warn('[BusinessPage] demo module failed to load'); resolve(); };
                    document.head.appendChild(s);
                });
            }
            return typeof BusinessDemo !== 'undefined' && BusinessDemo.active();
        },

        /** True when the dev-only fixture module is loaded AND armed. */
        demoOn() {
            return typeof BusinessDemo !== 'undefined' && BusinessDemo.active();
        },

        /** No Auth.readyPromise in this codebase — poll Auth.initialized (50ms, 3s cap). */
        waitForAuth() {
            return new Promise((resolve) => {
                if (typeof Auth !== 'undefined' && Auth.initialized) { resolve(); return; }
                let elapsed = 0;
                const t = setInterval(() => {
                    elapsed += 50;
                    if ((typeof Auth !== 'undefined' && Auth.initialized) || elapsed >= 3000) {
                        clearInterval(t); resolve();
                    }
                }, 50);
            });
        },

        /**
         * Decide which of the three states the page is in. See the file header:
         * degraded is deliberately NOT folded into "not a business account".
         */
        async gate() {
            show('business-loading', true);
            show('business-denied', false);
            show('business-unavailable', false);
            show('business-main', false);

            // DEVELOPMENT ONLY. Demo mode owns the gate outright rather than
            // threading a flag through the three real states below — those
            // decide what a customer is told about their own account and are
            // not somewhere to add a branch that can be switched on.
            if (this.demoOn()) {
                show('business-loading', false);
                show('business-main', true);
                BusinessDemo.banner();
                this.renderAccount(BusinessDemo.status());
                this.setTab(this.readTab(), false);
                this.loadOverview();
                return;
            }

            let status;
            try {
                status = await Business.getStatus();
            } catch (e) {
                warn('[BusinessPage] status threw:', e && e.message);
                show('business-loading', false);
                show('business-unavailable', true);
                return;
            }

            show('business-loading', false);

            if (Business._statusDegraded) {
                // A non-answer. Saying "you're not a business account" here would
                // be a confident lie told by an outage. The open page (terms,
                // ladder, contact) is still true for everyone, so it stays; only
                // the Apply panel, which depends on the answer, says it couldn't
                // check (ERR-297).
                show('business-unavailable', true);
                show('business-denied', true);
                this.renderOpen();
                this.renderApply('degraded');
                return;
            }
            if (!status.active) {
                show('business-denied', true);
                this.renderOpen();
                this.renderApply(Business.applyState ? Business.applyState() : null);
                return;
            }

            show('business-main', true);
            this.renderAccount(status);
            this.setTab(this.readTab(), false);
            this.loadOverview();
        },

        renderAccount(status) {
            const name = $('business-company');
            if (name) name.textContent = status.companyName || 'Business Centre';

            const net30 = $('business-net30');
            if (net30 && status.net30Approved) {
                net30.textContent = 'Net 30 approved';
                net30.hidden = false;
            }
            const credit = $('business-credit');
            // creditLimit 0 is a real answer and means "no credit"; null means
            // "not reported" and must not be rendered as a $0 limit.
            if (credit && status.creditLimit !== null && status.creditLimit > 0) {
                const remaining = status.creditRemaining !== null
                    ? ` · ${money(status.creditRemaining)} available`
                    : '';
                credit.textContent = `${money(status.creditLimit)} credit limit${remaining}`;
                credit.hidden = false;
            }
        },

        // ── Tabs ────────────────────────────────────────────────────────────

        readTab() {
            const h = (window.location.hash || '').replace(/^#/, '').split('/')[0];
            return h === 'invoices' ? 'invoices' : 'overview';
        },

        setTab(tab, push) {
            this._tab = tab === 'invoices' ? 'invoices' : 'overview';
            show('panel-overview', this._tab === 'overview');
            show('panel-invoices', this._tab === 'invoices');

            document.querySelectorAll('[data-tab]').forEach((btn) => {
                const on = btn.getAttribute('data-tab') === this._tab;
                btn.classList.toggle('business-tab--active', on);
                btn.setAttribute('aria-selected', on ? 'true' : 'false');
            });

            if (push) {
                const want = this._tab === 'invoices' ? '#invoices' : '#overview';
                if (window.location.hash !== want) history.pushState(null, '', want);
            }

            // Invoices are fetched the first time the tab is opened, not on load.
            if (this._tab === 'invoices' && !this._invoicesLoaded) {
                this._invoicesLoaded = true;
                this.loadInvoices();
            }
        },

        // ── Loading ─────────────────────────────────────────────────────────

        loadOverview() {
            // allSettled, not all: one rejected panel must not cancel the others.
            Promise.allSettled([
                this.loadSummary(),
                this.loadSeries(),
                this.loadTopProducts(),
                this.loadFleet(),
                this.loadRecentInvoices()
            ]);
        },

        // ── Referral capture (no UI) ────────────────────────────────────────

        /** ?ref=<code> -> localStorage ink_b2b_ref (upper-cased). */
        captureReferral() {
            try {
                const ref = new URLSearchParams(window.location.search).get('ref');
                if (ref && /^[A-HJ-NP-Z2-9]{8}$/i.test(ref)) localStorage.setItem('ink_b2b_ref', ref.toUpperCase());
            } catch (_) { /* storage blocked: nothing to capture into */ }
        },

        /**
         * Claim once. 200 or 400 = final, drop the key; 401/429/network = keep it for a later visit.
         * Called ONLY from loadFleet(), i.e. once the account is active: the backend creates the
         * business account row at approval, so a claim at page load or at application time is
         * refused (no account yet) and that refusal would throw the code away.
         */
        async claimReferral() {
            if (this._claiming) return;
            let code = null;
            try { code = localStorage.getItem('ink_b2b_ref'); } catch (_) { return; }
            if (!code) return;
            this._claiming = true;
            const drop = () => { try { localStorage.removeItem('ink_b2b_ref'); } catch (_) { /* ignore */ } };
            try {
                const res = await API.post('/api/business/referral/claim', { code });
                if (res && res.ok) drop();
                else if (res && res.code === 'INVALID_REFERRAL_CODE') drop();
            } catch (e) {
                if (e && (e.status === 400 || e.code === 'INVALID_REFERRAL_CODE')) drop();
            } finally {
                this._claiming = false;
            }
        },

        // ── Printer fleet card ──────────────────────────────────────────────

        async loadFleet() {
            const card = $('fleet-section');
            if (!card || this.demoOn()) return;
            const res = await this.get('/api/business/fleet');
            // B2B_REQUIRED (account not active) or any failure: hide the card.
            if (!res.ok || !res.data) { card.hidden = true; return; }
            const { printers = [], summary = {}, referral = {} } = res.data;
            const list = $('fleet-list');
            list.innerHTML = printers.length
                ? printers.map((p) => {
                    const pr = p.printer || {};
                    const name = p.nickname || pr.full_name || pr.model_name || 'Printer';
                    return `<li>${esc(name)} &times; ${esc(p.unit_count)}</li>`;
                }).join('')
                : '<li>No printers saved yet</li>';
            const total = num(summary.unit_count);
            $('fleet-summary').textContent = total === null ? '' : `Printers: ${num(summary.printer_count) ?? printers.length} (${total} units)`;
            const link = $('fleet-referral-link');
            link.value = referral.link || '';
            $('fleet-referral-count').textContent = `Businesses referred: ${num(referral.referred_count) ?? 0}`;
            link.closest('p').hidden = !referral.link;
            card.hidden = false;
            this.claimReferral();
            if (!this._fleetWired) {
                this._fleetWired = true;
                $('fleet-reorder-btn').addEventListener('click', () => this.fleetReorder());
                $('fleet-referral-copy').addEventListener('click', () => this.copyReferral());
            }
        },

        /** Fills the cart only; never places an order. */
        async fleetReorder() {
            const btn = $('fleet-reorder-btn');
            const out = $('fleet-reorder-result');
            btn.disabled = true;
            try {
                const res = await API.post('/api/business/fleet/reorder', {});
                if (!res || !res.ok) throw new Error('failed');
                const d = res.data || {};
                const added = Array.isArray(d.added) ? d.added.length : 0;
                const skipped = Array.isArray(d.skipped) ? d.skipped.length : 0;
                // Printers the reorder had nothing to add for: say so, never a bare "0 lines added".
                const none = Math.max(0, Math.floor(Number(d.printers_without_supplies)) || 0);
                const why = none ? ` We have no supplies available right now for ${none} of your printers.` : '';
                out.innerHTML = added
                    ? `${esc(added)} line${added === 1 ? '' : 's'} added to your cart` + (skipped ? `, ${esc(skipped)} skipped` : '') + '.' + esc(why) + ' <a href="/cart">View cart</a>'
                    : 'Nothing was added to your cart.' + esc(why || (skipped ? ' Those supplies are out of stock right now.' : ''));
                if (typeof Cart !== 'undefined' && Cart.loadFromServer) { try { Cart.loadFromServer(); } catch (_) { /* header badge only */ } }
            } catch (e) {
                out.textContent = 'We could not add your fleet supplies just now. Please try again.';
            } finally {
                btn.disabled = false;
            }
        },

        async copyReferral() {
            const input = $('fleet-referral-link');
            const btn = $('fleet-referral-copy');
            let ok = false;
            try {
                if (navigator.clipboard && navigator.clipboard.writeText) { await navigator.clipboard.writeText(input.value); ok = true; }
            } catch (_) { /* fall through to select + execCommand */ }
            if (!ok) {
                input.select();
                try { ok = document.execCommand('copy'); } catch (_) { ok = false; }
            }
            btn.textContent = ok ? 'Copied' : 'Press Ctrl+C to copy';
            setTimeout(() => { btn.textContent = 'Copy'; }, 2000);
        },

        reload(what) {
            const map = {
                performance: () => this.loadSeries(),
                topProducts: () => this.loadTopProducts(),
                recentInvoices: () => this.loadRecentInvoices(),
                invoices: () => this.loadInvoices()
            };
            if (map[what]) map[what]();
        },

        /**
         * api.js maps SOME 4xx to {ok:false} envelopes and THROWS the rest, so
         * every call has to handle both shapes or a 400 takes the page down.
         *
         * `code` is FLAT — api.js already unwrapped `error.code` for us. Read the
         * file header before "fixing" this to res.error.code.
         *
         * @returns {Promise<{ok:boolean, data?:object, code?:string}>}
         */
        async get(path, expectArrayAt) {
            // DEVELOPMENT ONLY — localhost + ?demo=1. See loadDemo().
            if (this.demoOn()) return BusinessDemo.get(path, expectArrayAt);
            try {
                const res = await API.get(path);
                if (!res || res.ok === false) {
                    return { ok: false, code: (res && res.code) || 'REQUEST_FAILED' };
                }
                // A response that is missing the collection entirely is MALFORMED,
                // not empty. `[]` means "you have none"; an absent key means we
                // don't know, and rendering that as "none" is absence-as-zero
                // wearing a success envelope (ERR-063/139).
                if (expectArrayAt && !Array.isArray((res.data || {})[expectArrayAt])) {
                    warn('[BusinessPage]', path, `ok envelope without a \`${expectArrayAt}\` array`);
                    return { ok: false, code: 'MALFORMED' };
                }
                return { ok: true, data: res.data };
            } catch (e) {
                warn('[BusinessPage]', path, e && e.message);
                return { ok: false, code: (e && e.code) || 'NETWORK' };
            }
        },

        /**
         * Owns ONLY the outstanding tile. See the file header — writing the
         * saved/spend tiles from here races loadSeries() and replaces real
         * numbers with "Unavailable just now".
         */
        async loadSummary() {
            const res = await this.get('/api/business/account/summary');
            const value = $('stat-outstanding-value');
            const sub = $('stat-outstanding-sub');

            if (!res.ok) {
                // Not zero, not blank — an explicit unknown on the tile we own.
                if (value) value.textContent = '—';
                if (sub) {
                    sub.textContent = 'Unavailable just now';
                    sub.classList.remove('business-stat__sub--alert');
                }
                return;
            }
            const d = res.data || {};
            const balance = num(d.outstanding_balance);
            if (value) value.textContent = money(balance);
            if (!sub) return;

            // The counts are nullable. `Number(x) || 0` used to turn "not
            // reported" into "Nothing outstanding" — a confident claim made out
            // of missing data, and a flat contradiction whenever the balance
            // itself is rendering as `—`.
            const overdue = num(d.overdue_invoice_count);
            const unpaid = num(d.unpaid_invoice_count);
            const alert = overdue !== null && overdue > 0;
            let text;
            if (alert) text = `${overdue} overdue · ${money(num(d.overdue_balance))}`;
            else if (unpaid !== null && unpaid > 0) text = `${unpaid} unpaid`;
            else if (overdue === null && unpaid === null) text = balance === null ? 'Not reported' : '';
            else text = 'Nothing outstanding';

            sub.textContent = text;
            sub.classList.toggle('business-stat__sub--alert', alert);
        },

        /** Owns ONLY the four lifetime savings/spend tiles and the Performance overview. */
        async loadSeries() {
            // A range click fires a new request while the last one may still be in
            // flight. Whoever answers last would otherwise win the chart AND the
            // "showing…" label, so a slow 6m response could repaint a 2y view and
            // then label it 2y. The token makes the newest request the only one
            // allowed to write.
            const req = ++this._seriesSeq;
            show('perf-error', false);

            const res = await this.get(`/api/business/analytics/series${this.seriesQuery()}`);
            if (req !== this._seriesSeq) return;

            if (!res.ok) {
                // Hide the chart frame too: an empty bordered box above an error
                // message reads as a chart that failed to draw rather than one we
                // never had data for.
                this._perfPayload = null;
                show('perf-chart', false);
                show('perf-empty', false);
                show('perf-error', true);
                show('perf-window-totals', false);
                show('savings-caveat', false);
                this.setPerfNotes([]);
                const served = $('perf-served');
                if (served) served.textContent = '';
                this.setSeriesTiles(null);
                return;
            }

            this._perfPayload = res.data || {};
            this.setSeriesTiles({
                totals: this._perfPayload.totals || {},
                coverage: this._perfPayload.coverage || {}
            });
            this.drawPerf();
        },

        /**
         * The four LIFETIME tiles, and nobody else's.
         *
         * `null` means the series call failed — an explicit unknown rather than a
         * stale figure left to look current. But a lifetime figure cannot become
         * unknown because somebody clicked "6 months", so once a real number is on
         * a tile a later failure is not allowed to take it back off; only a
         * success may ever overwrite one.
         */
        setSeriesTiles(payload) {
            const savedEl = $('stat-saved-value');
            const savedSub = $('stat-saved-sub');
            const otherEl = $('stat-other-value');
            const otherSub = $('stat-other-sub');
            const totalEl = $('stat-total-saved-value');
            const totalSub = $('stat-total-saved-sub');
            const spendEl = $('stat-spend-value');
            const spendSub = $('stat-spend-sub');

            if (!payload) {
                if (this._tilesSet) return;
                for (const [el, sub] of [[savedEl, savedSub], [otherEl, otherSub], [totalEl, totalSub], [spendEl, spendSub]]) {
                    if (el) el.textContent = '—';
                    if (sub) sub.textContent = 'Unavailable just now';
                }
                return;
            }
            this._tilesSet = true;

            const totals = payload.totals || {};
            const cov = payload.coverage || {};

            const b2b = num(totals.lifetime_b2b_savings);
            const otherTotal = num(totals.lifetime_other_savings);
            const allSaved = sumOrNull(b2b, otherTotal);

            if (savedEl) savedEl.textContent = money(b2b);
            if (savedSub) {
                // NB: waived shipping is deliberately NOT part of `other_savings`
                // — the backend can't reconstruct it from recorded discounts and
                // leaves it out rather than guessing. Naming it anywhere on this
                // page would claim a saving these figures do not contain.
                savedSub.textContent = (b2b !== null && allSaved !== null && allSaved > 0)
                    ? `${Math.round((b2b / allSaved) * 100)}% of everything you've saved`
                    : '';
            }

            if (otherEl) otherEl.textContent = money(otherTotal);
            if (otherSub) otherSub.textContent = '';

            if (totalEl) totalEl.textContent = money(allSaved);
            if (totalSub) {
                totalSub.textContent = allSaved === null
                    ? "We can't total this while one part isn't reported"
                    : 'Bulk orders plus coupons and loyalty';
            }

            if (spendEl) spendEl.textContent = money(num(totals.lifetime_spend_incl_gst));
            if (spendSub) {
                const counted = num(cov.orders_counted);
                const since = totals.first_order_at ? fmtDate(totals.first_order_at) : '';
                if (counted === null) spendSub.textContent = '';
                else if (counted === 0) spendSub.textContent = 'No orders yet';
                else spendSub.textContent = `${counted} order${counted === 1 ? '' : 's'}${since ? ` since ${since}` : ''} · incl. GST`;
            }
        },

        // ── Performance overview ────────────────────────────────────────────

        wirePerfControls() {
            document.querySelectorAll('[data-perf-range]').forEach((btn) => {
                btn.addEventListener('click', () => {
                    this._perfRange = btn.getAttribute('data-perf-range');
                    this.syncPerfControls();
                    show('perf-custom', this._perfRange === 'custom');
                    // Custom waits for Apply — refetching on every keystroke of a
                    // half-typed date would ask the server for windows nobody chose.
                    if (this._perfRange !== 'custom') this.loadSeries();
                });
            });
            document.querySelectorAll('[data-perf-grain]').forEach((btn) => {
                btn.addEventListener('click', () => {
                    this._perfGrain = btn.getAttribute('data-perf-grain') === 'week' ? 'week' : 'month';
                    this.syncPerfControls();
                    this.loadSeries();
                });
            });
            document.querySelectorAll('[data-perf-mode]').forEach((btn) => {
                btn.addEventListener('click', () => {
                    this._perfMode = btn.getAttribute('data-perf-mode') === 'cumulative' ? 'cumulative' : 'period';
                    this.syncPerfControls();
                    // Mode is ours alone — redraw the payload we already hold.
                    this.drawPerf();
                });
            });
            const apply = $('perf-custom-apply');
            if (apply) apply.addEventListener('click', () => this.applyCustomRange());

            // The SVG's viewBox is the measured width, so a resize needs a redraw
            // rather than a stretch. Debounced: a drag fires this continuously.
            window.addEventListener('resize', () => {
                if (this._resizeTimer) clearTimeout(this._resizeTimer);
                this._resizeTimer = setTimeout(() => this.drawPerf(), 180);
            });
        },

        syncPerfControls() {
            const mark = (attr, value) => {
                document.querySelectorAll(`[${attr}]`).forEach((btn) => {
                    const on = btn.getAttribute(attr) === value;
                    btn.classList.toggle('business-perf__btn--active', on);
                    btn.setAttribute('aria-pressed', on ? 'true' : 'false');
                });
            };
            mark('data-perf-range', this._perfRange);
            mark('data-perf-grain', this._perfGrain);
            mark('data-perf-mode', this._perfMode);
        },

        applyCustomRange() {
            const from = ($('perf-from') || {}).value || '';
            const to = ($('perf-to') || {}).value || '';
            const err = $('perf-range-error');
            const fail = (msg) => {
                if (err) { err.textContent = msg; err.hidden = false; }
            };
            if (!from || !to) { fail('Pick both a start and an end date.'); return; }
            if (from > to) { fail('The start date is after the end date.'); return; }
            if (err) { err.textContent = ''; err.hidden = true; }
            this._perfFrom = from;
            this._perfTo = to;
            this.loadSeries();
        },

        /** The window this page is ASKING for. What it gets back is checked separately. */
        perfWindow() {
            if (this._perfRange === 'all') {
                const first = (this._perfPayload && this._perfPayload.totals || {}).first_order_at;
                return { from: first ? String(first).slice(0, 10) : ALL_TIME_FROM, to: todayISO() };
            }
            if (this._perfRange === 'custom') return { from: this._perfFrom, to: this._perfTo };
            const days = RANGE_DAYS[this._perfRange] || 365;
            const now = new Date();
            return {
                from: dateISO(new Date(now.getFullYear(), now.getMonth(), now.getDate() - days)),
                to: todayISO()
            };
        },

        seriesQuery() {
            const w = this.perfWindow();
            const p = new URLSearchParams();
            if (w.from) p.append('from', w.from);
            if (w.to) p.append('to', w.to);
            p.append('granularity', this._perfGrain);
            return `?${p.toString()}`;
        },

        togglePerfSeries(key) {
            const i = this._perfHidden.indexOf(key);
            if (i >= 0) this._perfHidden.splice(i, 1);
            else this._perfHidden.push(key);
            this.drawPerf();
        },

        /**
         * Draw from the payload already in hand. Called by loadSeries after a
         * fetch, and directly by the mode toggle, the legend and a resize — none
         * of which change what the server said.
         */
        drawPerf() {
            const d = this._perfPayload;
            if (!d) return;
            const pts = Array.isArray(d.points) ? d.points : [];
            const cov = d.coverage || {};
            const totals = d.totals || {};

            // A brand-new account gets twelve buckets of REAL zeros, not nulls.
            // Plotted, that is a flat line pinned to the axis — a chart that
            // looks like data. `orders_counted === 0` is the backend saying it
            // measured and found nothing, which is the empty state's job. An
            // account that HAS ordered but saved nothing keeps its flat line,
            // because that is a genuine result.
            //
            // `points.length === 0` is checked too: the brief does not say whether
            // `coverage` is scoped to the window or to the account, and if it is
            // lifetime then a window with no orders would never trip the test above.
            const nothingToChart = num(cov.orders_counted) === 0 || pts.length === 0;

            const servedGrain = d.granularity === 'week' ? 'week' : 'month';
            const host = $('perf-chart');
            let seam = { rendered: false };
            if (!nothingToChart && typeof BusinessChart !== 'undefined') {
                seam = BusinessChart.render(host, {
                    blockClass: 'business-chart',
                    points: pts,
                    grain: servedGrain,
                    mode: this._perfMode,
                    hidden: this._perfHidden,
                    onToggle: (key) => this.togglePerfSeries(key)
                });
            } else if (host) {
                host.innerHTML = '';
            }

            show('perf-chart', seam.rendered);
            show('perf-empty', !seam.rendered);

            const emptyMsg = $('perf-empty-msg');
            if (emptyMsg) {
                // "You haven't ordered yet" and "nothing in the window you picked"
                // are different sentences, and a range control makes the second one
                // the common case.
                emptyMsg.textContent = totals.first_order_at
                    ? 'No orders in this date range. Try a wider range.'
                    : "We'll chart your spend and savings here as you order.";
            }

            this.renderServed(d, seam, servedGrain);
            this.renderWindowTotals(seam);
            this.renderCaveat(cov);
            this.setPerfNotes(this.perfNotes(d, seam, cov, totals, servedGrain));
        },

        /** Always the window and grain the SERVER SERVED — never the ones we asked for. */
        renderServed(d, seam, servedGrain) {
            const el = $('perf-served');
            if (!el) return;
            if (!seam.rendered) { el.textContent = ''; return; }
            const words = servedGrain === 'week' ? 'weekly buckets' : 'monthly buckets';
            const mode = this._perfMode === 'cumulative' ? ' · running total' : '';
            el.textContent = `${fmtDate(seam.window.from)} – ${fmtDate(seam.window.to)} · ${words}${mode}`;
        },

        /**
         * The arithmetic the reader is about to attempt. The tiles above are
         * lifetime and the chart is windowed, so stating the window's own totals
         * turns "these don't add up" into "of course, one is a subset".
         */
        renderWindowTotals(seam) {
            const el = $('perf-window-totals');
            if (!el) return;
            if (!seam.rendered) { el.hidden = true; el.textContent = ''; return; }
            const t = seam.totals;
            el.textContent = 'In this range: ' +
                `${money(t.b2b)} saved on bulk orders · ` +
                `${money(t.other)} from coupons and loyalty · ` +
                `${money(t.spend)} spent`;
            el.hidden = false;
        },

        /** A partial chart has to look partial. */
        renderCaveat(cov) {
            const caveat = $('savings-caveat');
            if (!caveat) return;
            const missing = num(cov.orders_missing_discount_breakdown);
            const has = missing !== null && missing > 0;
            caveat.hidden = !has;
            caveat.textContent = has
                ? `${missing} order${missing === 1 ? '' : 's'} couldn't be broken down by discount type, so they're not in this chart.`
                : '';
        },

        setPerfNotes(notes) {
            const el = $('perf-notes');
            if (!el) return;
            el.innerHTML = (notes || []).map((n) =>
                `<p class="business-perf__note${n.alert ? ' business-perf__note--alert' : ''}">${esc(n.text)}</p>`).join('');
        },

        /**
         * Everything the chart cannot say for itself. Fail-soft has to be LOUD:
         * a window that quietly differs from the one requested, a series that
         * cannot be totalled, or two backend figures that disagree.
         */
        perfNotes(d, seam, cov, totals, servedGrain) {
            const notes = [];
            const asked = this.perfWindow();

            // 1. The grain echo. This one is unambiguous — the field is enumerated.
            if (!d.granularity) {
                notes.push({
                    text: `The server didn't say which bucket width it used, so this is labelled with the ${this._perfGrain === 'week' ? 'weekly' : 'monthly'} width we asked for.`,
                    alert: true
                });
            } else if (servedGrain !== this._perfGrain) {
                notes.push({
                    text: `Showing ${servedGrain === 'week' ? 'weekly' : 'monthly'} buckets — the server didn't apply the ${this._perfGrain === 'week' ? 'weekly' : 'monthly'} width we asked for.`,
                    alert: true
                });
            }

            if (seam.rendered) {
                // 2. The window echo. A server may legitimately clamp to the history
                // it has; it may not legitimately start AFTER an order we know about.
                const first = totals.first_order_at ? String(totals.first_order_at).slice(0, 10) : '';
                const start = String(seam.window.from).slice(0, 10);
                if (first && (!asked.from || asked.from <= first) && start > first) {
                    notes.push({
                        text: `Your first order was ${fmtDate(totals.first_order_at)}, but this chart starts at ${fmtDate(seam.window.from)} — the server returned a narrower range than we asked for.`,
                        alert: true
                    });
                }

                // 3. Contiguity. The axis is categorical, so a period the server
                // simply omitted closes up and becomes invisible.
                const want = expectedBuckets(d.from, d.to, servedGrain);
                if (want && seam.buckets < want) {
                    const gap = want - seam.buckets;
                    notes.push({
                        text: `${gap} ${servedGrain === 'week' ? 'week' : 'month'}${gap === 1 ? '' : 's'} in this range came back with no row at all, so the axis skips over them.`,
                        alert: false
                    });
                }

                // 4. Series that cannot be totalled, named rather than left as a bare `—`.
                const unTotalled = [];
                if (seam.totals.b2b === null) unTotalled.push('bulk-order savings');
                if (seam.totals.other === null) unTotalled.push('coupons and loyalty');
                if (seam.totals.spend === null) unTotalled.push('spend');
                if (unTotalled.length) {
                    const worst = Math.max(seam.nulls.b2b, seam.nulls.other, seam.nulls.spend);
                    notes.push({
                        text: `${worst} of ${seam.buckets} periods have no recorded figure, so ${unTotalled.join(', ')} can't be totalled for this range.`,
                        alert: false
                    });
                }

                // 5. A running total cannot cross an unknown — say so, and say what to do.
                if (this._perfMode === 'cumulative') {
                    const broke = ['spend', 'b2b', 'other', 'orders'].some((k) => seam.breakIndex[k] !== null);
                    if (broke) {
                        notes.push({
                            text: "A running total can't carry past a period with no recorded figure, so the affected lines stop there. Switch to Per period to see the periods we do have.",
                            alert: false
                        });
                    }
                }

                const gate = this.checkWindowAgainstLifetime(seam, cov, totals);
                if (gate) notes.push(gate);
            }

            return notes;
        },

        /**
         * The consistency gate (the discipline behind ERR-113).
         *
         * When the range is the whole history and nothing is missing, the buckets
         * must add up to the lifetime totals — and BOTH sides are the backend's
         * own figures, so a disagreement is the backend contradicting itself.
         * Picking one to display would be guessing, so it is reported instead.
         *
         * Suppressed when orders couldn't be broken down: a shortfall is EXPECTED
         * then, already explained by #savings-caveat, and crying wolf here would
         * teach the reader to ignore the alert that matters.
         */
        checkWindowAgainstLifetime(seam, cov, totals) {
            if (this._perfRange !== 'all') return null;
            const missing = num(cov.orders_missing_discount_breakdown);
            const pairs = [
                ['bulk-order savings', seam.totals.b2b, num(totals.lifetime_b2b_savings)],
                ['coupons and loyalty', seam.totals.other, num(totals.lifetime_other_savings)],
                ['spend', seam.totals.spend, num(totals.lifetime_spend_incl_gst)]
            ];
            // Cent-level rounding across N buckets, plus a floor for the single-bucket case.
            const tolerance = Math.max(0.05, (seam.buckets || 1) / 100);

            for (const [label, windowed, lifetime] of pairs) {
                if (windowed === null || lifetime === null) continue;
                const gap = windowed - lifetime;
                if (Math.abs(gap) <= tolerance) continue;
                if (missing !== null && missing > 0 && gap < 0) {
                    return {
                        text: `The periods plotted add up to ${money(windowed)} of ${label}, less than the ${money(lifetime)} all-time figure, because ${missing} order${missing === 1 ? '' : 's'} couldn't be broken down by discount type.`,
                        alert: false
                    };
                }
                return {
                    text: `These two figures disagree: the periods plotted add up to ${money(windowed)} of ${label}, but the all-time total reads ${money(lifetime)} — a gap of ${money(Math.abs(gap))}. Both come from us, so please treat either with caution until we've checked.`,
                    alert: true
                };
            }
            return null;
        },

        /**
         * The reorder tiles.
         *
         * ── WHY THIS MOVED OFF /top-products (Sep 2026) ────────────────────
         *
         * `/api/business/top-products` deliberately carries NO price: a figure
         * from an order placed in March is not what the item costs today, so the
         * field was left off and the price was fetched separately from the live
         * pricing path. That was right, and it is now unnecessary — and, since
         * contract pricing shipped, incomplete.
         *
         * `/api/business/reorder-items` answers the same question and carries
         * `price` = WHAT THIS ACCOUNT PAYS (their contract price when one is
         * set, else list), plus `list_price` for a struck-through "was" and
         * `price_source`. One request instead of two, and the number is the
         * account's own rather than a public ladder rung.
         *
         * ── AND WHAT IS UNPROVEN ABOUT IT ─────────────────────────────────
         *
         * The backend's hand-off documents only the PRICE keys. Neither business
         * account has order history, so this endpoint returns `[]` in production
         * and its `sku` / `name` / `product_url` / `quantity_ordered` /
         * `order_count` / `in_stock` fields could not be observed. They are read
         * defensively below and a row missing its SKU is reported by name rather
         * than rendered as a blank tile — because the failure mode we are
         * guarding against is not an error, it is eight silent empty cards.
         * `npm run probe:contract-pricing` prints the row shape the moment any
         * row exists.
         */
        async loadTopProducts() {
            show('top-products-error', false);
            const res = await this.get('/api/business/reorder-items?limit=8', 'items');
            const list = $('top-products-list');
            if (!list) return;
            if (!res.ok) {
                list.innerHTML = '';
                show('top-products-empty', false);
                show('top-products-error', true);
                return;
            }
            const all = (res.data && res.data.items) || [];
            // A row with no SKU cannot be priced, linked or added to a cart.
            // Dropping it silently would render a tile that does nothing, which
            // is the failure this whole rewrite exists to remove (ERR-218).
            const items = all.filter((it) => it && it.sku);
            if (items.length !== all.length) {
                warn(`[BusinessPage] ${all.length - items.length} reorder row(s) arrived with no sku and were not rendered`);
            }
            show('top-products-empty', items.length === 0);
            list.innerHTML = items.map((it) => {
                const buyable = it.purchasable !== false && it.in_stock !== false;
                const reason = it.in_stock === false ? 'Out of stock' : 'Unavailable';
                // Ordering history is what makes a tile a REORDER tile rather
                // than a recommendation. Absent, we say nothing rather than
                // "ordered undefined across undefined orders".
                const ordered = Number(it.quantity_ordered);
                const orders = Number(it.order_count);
                const historyMeta = Number.isFinite(ordered) && Number.isFinite(orders)
                    ? ` · ordered ${esc(ordered)} across ${esc(orders)} order${orders === 1 ? '' : 's'}`
                    : '';
                return `
                <article class="business-reorder__item">
                    ${it.product_url
                        // NEVER synthesise `/p/<sku>` here. The canonical product
                        // URL is the backend's to give (canonical_url / product_url);
                        // hand-building one makes this the PRIMARY link to a shape
                        // the repo only allows as a documented fallback, and it is
                        // pinned by tests/value-pack-and-product-url-contract.js.
                        // With no URL we render the name as text — a tile that
                        // cannot link is still a tile that can reorder.
                        ? `<a class="business-reorder__name" href="${esc(it.product_url)}">${esc(it.name || it.sku)}</a>`
                        : `<span class="business-reorder__name">${esc(it.name || it.sku)}</span>`}
                    <p class="business-reorder__meta">${esc(it.sku)}${historyMeta}</p>
                    <p class="business-reorder__price" data-price-for="${esc(it.sku)}">${reorderPriceHtml(it)}</p>
                    ${buyable
                        ? `<div class="product-card__buy">${typeof QtyStepper !== 'undefined' ? QtyStepper.markup({ value: 1 }) : ''}<button type="button" class="btn btn--secondary business-reorder__add" data-sku="${esc(it.sku)}" data-product-name="${esc(it.name || it.sku)}">${typeof QtyStepper !== 'undefined' ? QtyStepper.ctaLabel(1) : 'Add to cart'}</button></div>`
                        : `<button type="button" class="btn btn--secondary" disabled>${esc(reason)}</button>`}
                </article>`;
            }).join('');

            if (typeof QtyStepper !== 'undefined') QtyStepper.bind(list);

            list.querySelectorAll('.business-reorder__add').forEach((btn) => {
                btn.addEventListener('click', async () => {
                    // ERR-218 — this called Cart.addItem(sku, 1). addItem takes a
                    // PRODUCT OBJECT and has no second parameter, so it read
                    // .id/.sku/.name off a bare string, got undefined for all of
                    // them and POSTed product_id: undefined. /top-products carried
                    // no product id at all (sku, name, product_url, counts), which
                    // is why the id had to come from somewhere — so resolve the
                    // SKU against the live catalogue first.
                    //
                    // Still true on /reorder-items: whether IT carries a product
                    // id is UNKNOWN, because both accounts have no order history
                    // and the endpoint answers []. So the lookup stays. If the
                    // probe ever sees an id on a real row, this can go.
                    if (typeof Cart === 'undefined' || !Cart.addItem) return;
                    const sku = btn.getAttribute('data-sku');
                    const quantity = (typeof QtyStepper !== 'undefined') ? QtyStepper.read(btn) : 1;
                    const original = btn.textContent;
                    btn.disabled = true;
                    btn.textContent = 'Adding...';
                    try {
                        const res = await API.getProduct(sku);
                        const prod = res && res.ok && res.data;
                        if (!prod || !prod.id) {
                            // Say so. A reorder button that quietly does nothing is
                            // the exact failure this change exists to remove.
                            btn.textContent = 'Unavailable';
                            if (typeof showToast === 'function') {
                                showToast(`We could not look up ${sku} just now.`, 'error');
                            }
                            setTimeout(() => { btn.textContent = original; btn.disabled = false; }, 2000);
                            return;
                        }
                        const result = await Cart.addItem({
                            id: prod.id,
                            sku: prod.sku || sku,
                            name: prod.name || btn.dataset.productName || sku,
                            price: prod.retail_price || 0,
                            image: typeof storageUrl === 'function' ? storageUrl(prod.image_url) : (prod.image_url || ''),
                            brand: (prod.brand && prod.brand.name) || '',
                            color: prod.color || '',
                            quantity,
                            product_source: prod.source || null
                        });
                        // A refusal (ok:false) was rolled back and toasted by addItem; the
                        // button must not then claim "Added!" (ERR-321). The catch resets it.
                        if (result && result.ok === false) throw new Error(result.error || 'Add refused');
                        btn.textContent = 'Added!';
                        setTimeout(() => {
                            btn.disabled = false;
                            if (typeof QtyStepper !== 'undefined') QtyStepper.reset(btn);
                            else btn.textContent = original;
                        }, 1500);
                    } catch (e) {
                        if (typeof DebugLog !== 'undefined') DebugLog.error('[Business] reorder add failed', e);
                        btn.textContent = 'Error';
                        setTimeout(() => { btn.textContent = original; btn.disabled = false; }, 2000);
                    }
                });
            });

        },

        /**
         * Today's price on each reorder tile — the ACCOUNT'S price.
         *
         * `price` is what this account actually pays: their contract price when
         * one is set, else list. `list_price` is what everyone else pays, so it
         * only earns a struck-through "was" when it is genuinely higher.
         *
         * Nothing is computed. A row with no usable price prints "— price
         * unavailable", never a guess and never a stale figure from an old
         * order, which is the rule /top-products was designed around and which
         * survives the move.
         */
        invoiceQuery(extra) {
            const p = new URLSearchParams();
            const status = ($('invoice-filter-status') || {}).value;
            const from = ($('invoice-filter-from') || {}).value;
            const to = ($('invoice-filter-to') || {}).value;
            // Filtering is SERVER-side: the list is paginated, so filtering
            // page 1 in the browser produces a confidently wrong result set.
            if (status) p.append('status', status);
            if (from) p.append('from', from);
            if (to) p.append('to', to);
            Object.entries(extra || {}).forEach(([k, v]) => p.append(k, v));
            const q = p.toString();
            return q ? `?${q}` : '';
        },

        invoiceRow(inv) {
            const status = String(inv.status || '').toLowerCase();
            const overdue = isOverdue(inv);
            const label = overdue ? 'Overdue' : (STATUS_LABEL[status] || 'Unknown');
            const cls = overdue ? 'overdue' : status;
            const due = inv.due_date ? `Due ${esc(fmtDate(inv.due_date))}` : '';
            // Operators type the prefix themselves about half the time ("PO-9921"),
            // so labelling unconditionally gives "PO PO-9921".
            const poRef = String(inv.po_number || '').trim();
            const po = poRef ? ` · ${esc(/^po\b/i.test(poRef) ? poRef : `PO ${poRef}`)}` : '';

            // `paid_at` is always null on these records, so paid-ness is read
            // from status + amount_outstanding. A part-paid invoice whose row
            // shows only the full total misstates what is actually owed.
            const outstanding = num(inv.amount_outstanding);
            const total = num(inv.total_incl_gst);
            const partial = outstanding !== null && total !== null && outstanding > 0 && outstanding !== total
                ? `<span class="business-invoice__outstanding">${esc(money(outstanding))} still owing</span>`
                : '';

            // has_stored_pdf === false means we already know there is no emailed
            // file, so this download will be a stamped reproduction. Say so
            // BEFORE the click. An absent flag changes nothing (strict === false).
            const pdfLabel = inv.has_stored_pdf === false ? 'Download copy' : 'Download PDF';

            return `
            <article class="business-invoice" data-invoice-id="${esc(inv.id)}">
                <div class="business-invoice__main">
                    <p class="business-invoice__number">${esc(inv.invoice_number || 'Invoice')}</p>
                    <p class="business-invoice__meta">${esc(fmtDate(inv.issue_date))}${due ? ' · ' + due : ''}${po}</p>
                </div>
                <p class="business-invoice__total">${esc(money(total))}${partial}</p>
                <p class="business-invoice__status business-invoice__status--${esc(cls)}">${esc(label)}</p>
                <div class="business-invoice__actions">
                    <button type="button" class="btn btn--secondary business-invoice__toggle" data-detail="${esc(inv.id)}" aria-expanded="false">View details</button>
                    <button type="button" class="btn btn--secondary business-invoice__pdf" data-pdf="${esc(inv.id)}" data-number="${esc(inv.invoice_number || '')}">${esc(pdfLabel)}</button>
                </div>
                <p class="business-invoice__note" data-note="${esc(inv.id)}" hidden></p>
                <div class="business-invoice__detail" data-detail-body="${esc(inv.id)}" hidden></div>
            </article>`;
        },

        wirePdf(root) {
            root.querySelectorAll('[data-pdf]').forEach((btn) => {
                if (btn.dataset.wired === '1') return;   // rows are appended, not replaced
                btn.dataset.wired = '1';
                btn.addEventListener('click', async () => {
                    const id = btn.getAttribute('data-pdf');
                    const note = root.querySelector(`[data-note="${id}"]`);
                    const label = btn.textContent;
                    btn.disabled = true;
                    btn.textContent = 'Preparing…';
                    if (note) { note.hidden = true; note.textContent = ''; }
                    const out = await BusinessInvoicePdf.download(id, btn.getAttribute('data-number'));
                    btn.disabled = false;
                    btn.textContent = label;
                    if (!note) return;
                    if (!out.ok) {
                        note.hidden = false;
                        note.textContent = out.message;
                    } else if (out.source === 'generated') {
                        // The substitution has to be visible on the PAGE, not
                        // only stamped inside the file. Handing someone a
                        // re-rendered document while the UI says nothing lets
                        // them believe it is the file we emailed.
                        note.hidden = false;
                        note.textContent = "We didn't have the emailed file for this one, so we've made you a copy — it's stamped as a reproduction.";
                    }
                });
            });
        },

        /**
         * The §4 detail payload — bill_to, lines, terms, notes, emailed_at — was
         * being fetched only by the PDF fallback and shown nowhere. This is the
         * panel that makes an invoice readable without downloading anything.
         */
        wireDetails(root) {
            root.querySelectorAll('[data-detail]').forEach((btn) => {
                if (btn.dataset.wired === '1') return;
                btn.dataset.wired = '1';
                btn.addEventListener('click', () => this.toggleDetail(root, btn));
            });
        },

        async toggleDetail(root, btn) {
            const id = btn.getAttribute('data-detail');
            const body = root.querySelector(`[data-detail-body="${id}"]`);
            if (!body) return;

            if (!body.hidden) {
                body.hidden = true;
                btn.setAttribute('aria-expanded', 'false');
                btn.textContent = 'View details';
                return;
            }

            body.hidden = false;
            btn.setAttribute('aria-expanded', 'true');
            btn.textContent = 'Hide details';

            if (this._detailCache[id]) { body.innerHTML = this._detailCache[id]; return; }

            body.innerHTML = '<p class="business-detail__loading">Loading invoice&hellip;</p>';
            const res = await this.get(`/api/business/invoices/${encodeURIComponent(id)}`, 'lines');
            if (!res.ok) {
                // The code is finally READ here: "that isn't yours" and "we
                // couldn't fetch it" are different sentences, and only one of
                // them is worth offering a Retry for.
                const denied = res.code === 'FORBIDDEN';
                const msg = denied
                    ? "That invoice isn't on your account."
                    : "We couldn't load this invoice's details.";
                body.innerHTML = `<p class="business-detail__error">${esc(msg)}</p>`;
                if (!denied) {
                    const again = document.createElement('button');
                    again.type = 'button';
                    again.className = 'btn btn--secondary';
                    again.textContent = 'Retry';
                    again.addEventListener('click', () => {
                        body.hidden = true;                 // toggleDetail re-opens it
                        btn.setAttribute('aria-expanded', 'false');
                        this.toggleDetail(root, btn);
                    });
                    body.appendChild(again);
                }
                return;
            }
            const html = this.detailMarkup(res.data || {});
            this._detailCache[id] = html;
            body.innerHTML = html;
        },

        detailMarkup(d) {
            const bill = d.bill_to || {};
            const addr = Array.isArray(bill.address_lines) ? bill.address_lines : [];
            const lines = Array.isArray(d.lines) ? d.lines : [];

            const facts = [];
            if (d.po_number) facts.push(`<div><dt>PO number</dt><dd>${esc(d.po_number)}</dd></div>`);
            if (d.payment_terms) facts.push(`<div><dt>Payment terms</dt><dd>${esc(d.payment_terms)}</dd></div>`);
            if (d.due_date) facts.push(`<div><dt>Due</dt><dd>${esc(fmtDate(d.due_date))}</dd></div>`);
            if (d.emailed_at) facts.push(`<div><dt>Emailed to you</dt><dd>${esc(fmtDate(d.emailed_at))}</dd></div>`);

            const billBlock = (bill.company || bill.name || addr.length)
                ? `<div class="business-detail__billto">
                        <p class="business-detail__label">Billed to</p>
                        ${bill.company ? `<p>${esc(bill.company)}</p>` : ''}
                        ${bill.name && bill.name !== bill.company ? `<p>${esc(bill.name)}</p>` : ''}
                        ${addr.map((l) => `<p>${esc(l)}</p>`).join('')}
                        ${bill.email ? `<p>${esc(bill.email)}</p>` : ''}
                   </div>`
                : '';

            // `unit_price_excl_gst` is the SELL price. The internal record calls
            // the same number unit_cost_excl_gst and stores what WE paid one
            // word away from it — the customer contract uses the unambiguous
            // name, and this renderer reads nothing else.
            const rows = lines.map((l) => `
                <tr>
                    <td>${esc(l.code || '')}</td>
                    <td>${esc(l.description || '')}</td>
                    <td class="business-detail__num">${esc(l.qty ?? '')}</td>
                    <td class="business-detail__num">${esc(money(num(l.unit_price_excl_gst)))}</td>
                    <td class="business-detail__num">${esc(money(num(l.line_total_excl_gst)))}</td>
                </tr>`).join('');

            const table = lines.length
                ? `<div class="business-detail__scroll">
                    <table class="business-detail__lines">
                        <thead><tr><th>Code</th><th>Description</th><th class="business-detail__num">Qty</th><th class="business-detail__num">Unit (excl GST)</th><th class="business-detail__num">Total (excl GST)</th></tr></thead>
                        <tbody>${rows}</tbody>
                    </table>
                   </div>`
                : '<p class="business-detail__empty">This invoice has no line items.</p>';

            const freight = (d.freight_excl_gst === null || d.freight_excl_gst === undefined)
                ? ''
                : `<div><dt>Freight (excl GST)</dt><dd>${esc(money(num(d.freight_excl_gst)))}</dd></div>`;

            return `
                ${facts.length ? `<dl class="business-detail__facts">${facts.join('')}</dl>` : ''}
                ${billBlock}
                ${table}
                <dl class="business-detail__totals">
                    <div><dt>Subtotal (excl GST)</dt><dd>${esc(money(num(d.subtotal_excl_gst)))}</dd></div>
                    ${freight}
                    <div><dt>GST</dt><dd>${esc(money(num(d.gst_amount)))}</dd></div>
                    <div class="business-detail__grand"><dt>Total (incl GST)</dt><dd>${esc(money(num(d.total_incl_gst)))}</dd></div>
                </dl>
                ${d.notes ? `<p class="business-detail__notes">${esc(d.notes)}</p>` : ''}`;
        },

        async loadRecentInvoices() {
            show('recent-invoices-error', false);
            const res = await this.get('/api/business/invoices?limit=5', 'invoices');
            const list = $('recent-invoices-list');
            if (!list) return;
            if (!res.ok) {
                list.innerHTML = '';
                show('recent-invoices-empty', false);
                show('recent-invoices-error', true);
                return;
            }
            const items = (res.data && res.data.invoices) || [];
            show('recent-invoices-empty', items.length === 0);
            list.innerHTML = items.map((i) => this.invoiceRow(i)).join('');
            this.wirePdf(list);
            this.wireDetails(list);
        },

        /**
         * @param {boolean} [append]  true = "Load more" (next page); false/absent
         *                            = a fresh query starting at page 1
         */
        async loadInvoices(append) {
            show('invoices-error', false);
            const list = $('invoices-list');
            if (!list) return;

            if (append) {
                this._invoicePage += 1;
            } else {
                this._invoicePage = 1;
                this._invoiceShown = 0;
                list.innerHTML = '';
            }
            show('invoices-more', false);

            const res = await this.get(
                '/api/business/invoices' + this.invoiceQuery({ limit: PAGE_SIZE, page: this._invoicePage }),
                'invoices'
            );
            if (!res.ok) {
                // "We couldn't load them" and "you have none" are different
                // sentences; never show the empty state for a failed fetch.
                if (append) this._invoicePage -= 1;   // that page was never shown
                show('invoices-empty', false);
                show('invoices-error', true);
                show('invoices-more', this._invoiceShown > 0);
                return;
            }

            const items = (res.data && res.data.invoices) || [];
            const total = num(((res.data && res.data.pagination) || {}).total);
            this._invoiceShown += items.length;

            const filtered = !!(($('invoice-filter-status') || {}).value || ($('invoice-filter-from') || {}).value || ($('invoice-filter-to') || {}).value);
            const emptyMsg = $('invoices-empty-msg');
            if (emptyMsg) {
                // "No invoices yet." is a claim, and for a customer who HAS been
                // invoiced but whose invoices aren't linked to their account it
                // is a false one. Give the state a way out.
                emptyMsg.innerHTML = filtered
                    ? 'No invoices match those filters.'
                    : "No invoices yet. If you've been invoiced recently and don't see it here, <a href=\"/contact\">let us know</a> and we'll connect it to your account.";
            }
            show('invoices-empty', this._invoiceShown === 0);

            list.insertAdjacentHTML('beforeend', items.map((i) => this.invoiceRow(i)).join(''));
            this.wirePdf(list);
            this.wireDetails(list);

            // No silent cap. Say how much of the list is on screen, and never let
            // a page limit quietly stand in for "that is all of them".
            const summary = $('invoices-summary');
            if (summary) {
                if (this._invoiceShown === 0) summary.textContent = '';
                else if (total === null) summary.textContent = `Showing ${this._invoiceShown} invoices`;
                else summary.textContent = `Showing ${this._invoiceShown} of ${total} invoice${total === 1 ? '' : 's'}`;
            }
            show('invoices-more', total !== null && this._invoiceShown < total);
        }
    };

    if (typeof window !== 'undefined') window.BusinessPage = BusinessPage;

    if (typeof document !== 'undefined') {
        if (document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', () => BusinessPage.init());
        } else {
            BusinessPage.init();
        }
    }
})();
