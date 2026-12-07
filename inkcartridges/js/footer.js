/**
 * FOOTER.JS — site-wide footer mounted into <footer class="site-footer">.
 *
 * Google Ads "Business Transparency" contract (May 2026):
 *   - Copyright line names the legal entity (Office Consumables Ltd),
 *     not the trading name. Backend prerender mirrors this.
 *   - Disambiguation sentence is rendered in <small> beneath the © line
 *     so bots + real browsers see the same NZBN + GST identifiers.
 *   - Organization / LocalBusiness JSON-LD carry legalName + alternateName
 *     + email, matching backend trustSignals.js output. Without this,
 *     Google sees mismatched schema between the bot render and the
 *     hydrated SPA and rejects the appeal as cloaking.
 *
 * All business-fact strings come from LegalConfig (single source of
 * truth, mirrors backend src/utils/trustSignals.js). If LegalConfig
 * hasn't loaded yet we fall back to baked-in constants so the footer
 * is never blank for bots.
 */
(function () {
  // ─── Canonical business facts ────────────────────────────────────────
  // Built lazily, inside initFooter() — NOT at IIFE-evaluation time. footer.js
  // and legal-config.js are both `defer`, which executes in document order, so
  // reading LegalConfig at load time found `undefined` on every page and fell
  // through to the baked-in copies below. The "single source of truth" contract
  // in the header comment was fiction for two months (ERR-070). By the time
  // DOMContentLoaded fires, every deferred script has run and LegalConfig is
  // really there. The fallbacks stay: a bot that fails to fetch legal-config.js
  // must still get a complete, compliant footer.
  function buildTrust() {
    const cfg = (typeof LegalConfig !== 'undefined' && LegalConfig) ? LegalConfig : null;
    return {
      tradingName : cfg ? cfg.tradingName : 'InkCartridges.co.nz',
      legalEntity : cfg ? cfg.legalEntity : 'Office Consumables Ltd',
      nzbn        : cfg ? cfg.nzbn        : '9429033934204',
      gstNumber   : cfg ? cfg.gstNumber   : '94-509-459',
      addressLine : cfg ? cfg.formatAddressOneLine() : '37A Archibald Road, Kelston, Auckland 0602, New Zealand',
      phoneDisp   : cfg ? cfg.phoneDisplay : '027 474 0115',
      phoneE164   : cfg ? cfg.phoneE164    : '+64274740115',
      phoneSchema : '+64-27-474-0115',
      email       : cfg ? cfg.email        : 'support@inkcartridges.co.nz',
      disambig    : cfg ? cfg.disambiguationLine()
                        : 'InkCartridges.co.nz is operated by Office Consumables Ltd (NZBN 9429033934204, GST 94-509-459).',
      copyright   : cfg ? cfg.copyrightLine()
                        : '© ' + new Date().getFullYear() + ' Office Consumables Ltd. All rights reserved.',
    };
  }

  // ─── Newsletter subscribe — shared, idempotent binder ────────────────
  // One implementation, bound at most once per form (dataset guard), reused by
  // the footer (every page) and the homepage landing controller. Turnstile stays
  // optional: it only renders when a [data-newsletter-turnstile] host AND the
  // global are present, so the plain footer form submits { email, source }
  // without a token (the backend made Turnstile optional — Jun 2026 handoff).
  //
  // Feedback is INLINE — a .newsletter-feedback aria-live region right under the
  // form, mirroring the contact / track-order / review / cart-coupon pattern.
  // This replaces the old global corner toast, which was easy to miss, was the
  // only form in the app not using inline feedback, and silently no-opped on the
  // few pages that don't load main.js (forgot/reset/verify). ERR-052.
  // FE audit Jun 2026 — surfaced the dormant POST /api/newsletter/subscribe (ERR-049).

  // Inline status pill: empty msg clears + hides; otherwise shows with --kind.
  function setNewsletterFeedback(el, kind, msg) {
    if (!el) return;
    if (!msg) {
      el.hidden = true;
      el.textContent = '';
      el.className = 'newsletter-feedback';
      return;
    }
    el.className = 'newsletter-feedback newsletter-feedback--' + kind;
    el.textContent = msg;
    el.hidden = false;
  }

  // The footer template ships a .newsletter-feedback sibling; for any form bound
  // dynamically (e.g. a standalone landing form) we self-install one so feedback
  // never depends on page markup being present.
  function ensureFeedbackEl(form) {
    const next = form.nextElementSibling;
    if (next && next.classList && next.classList.contains('newsletter-feedback')) return next;
    const adjacent = form.parentNode ? form.parentNode.querySelector('.newsletter-feedback') : null;
    if (adjacent) return adjacent;
    const el = document.createElement('div');
    el.className = 'newsletter-feedback';
    el.setAttribute('role', 'status');
    el.setAttribute('aria-live', 'polite');
    el.hidden = true;
    form.insertAdjacentElement('afterend', el);
    return el;
  }

  // Map a backend error envelope OR a thrown Error (both carry .code/.status/
  // .request_id/.details after api.js normalisation) to friendly inline copy,
  // aligned to the Jun 2026 contract: 400 VALIDATION_* → invalid-email copy,
  // 429 RATE_LIMITED → the backend's "too many attempts" message, 5xx → hiccup.
  function newsletterErrorMessage(errLike) {
    if (!errLike) return 'Could not subscribe. Please try again.';
    const code = errLike.code || (errLike.error && errLike.error.code) || null;
    const status = typeof errLike.status === 'number' ? errLike.status : null;
    if (Array.isArray(errLike.details) && errLike.details[0] && errLike.details[0].message) {
      return errLike.details[0].message;
    }
    if (code === 'VALIDATION_ERROR' || code === 'VALIDATION_FAILED' || status === 400) {
      return 'Please enter a valid email address.';
    }
    if (code === 'RATE_LIMITED' || status === 429) {
      return (typeof API !== 'undefined' && typeof API.extractErrorMessage === 'function')
        ? API.extractErrorMessage(errLike, 'Too many attempts. Please try again later.')
        : 'Too many attempts. Please try again later.';
    }
    if (code === 'INTERNAL_ERROR' || (status !== null && status >= 500)) {
      const mapped = (typeof API !== 'undefined' && typeof API.mapError === 'function') ? API.mapError(errLike) : null;
      return (mapped && mapped.message) || 'Server hiccup — please try again in a moment.';
    }
    return (typeof API !== 'undefined' && typeof API.extractErrorMessage === 'function')
      ? API.extractErrorMessage(errLike, 'Could not subscribe. Please try again.')
      : (errLike.message || 'Could not subscribe. Please try again.');
  }

  function bindNewsletterForm(form, source) {
    if (!form || form.dataset.nlBound === '1') return;
    form.dataset.nlBound = '1';

    const feedbackEl = ensureFeedbackEl(form);

    let turnstileToken = null;
    const tsHost = form.querySelector('[data-newsletter-turnstile]');
    const siteKey = (typeof Config !== 'undefined' && Config.TURNSTILE_SITE_KEY) || null;
    if (tsHost && siteKey && typeof turnstile !== 'undefined') {
      try {
        turnstile.render(tsHost, {
          sitekey: siteKey,
          callback: (t) => { turnstileToken = t; },
          'expired-callback': () => { turnstileToken = null; },
        });
      } catch (e) { /* non-fatal */ }
    }
    const resetTurnstile = () => {
      turnstileToken = null;
      if (tsHost && siteKey && typeof turnstile !== 'undefined') {
        try { turnstile.reset(tsHost); } catch (e) { /* ignore */ }
      }
    };

    // Dismiss a stale success/error note as soon as the user edits the field.
    const emailAtBind = form.querySelector('input[type="email"]');
    if (emailAtBind) {
      emailAtBind.addEventListener('input', () => setNewsletterFeedback(feedbackEl, null, ''));
    }

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const emailInput = form.querySelector('input[type="email"]');
      const submitBtn = form.querySelector('button[type="submit"]');
      if (!emailInput || !submitBtn) return;
      const email = emailInput.value.trim();
      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        emailInput.focus();
        setNewsletterFeedback(feedbackEl, 'error', 'Please enter a valid email address.');
        return;
      }

      const originalText = submitBtn.textContent;
      submitBtn.textContent = 'Subscribing…';
      submitBtn.disabled = true;
      setNewsletterFeedback(feedbackEl, null, ''); // clear any prior note while in-flight

      try {
        if (typeof API === 'undefined' || !API.subscribe) {
          throw new Error('Subscriptions are temporarily unavailable. Please try again later.');
        }
        const payload = { email: email, source: source || 'footer' };
        if (turnstileToken) payload.turnstile_token = turnstileToken;
        const res = await API.subscribe(payload);
        if (res && res.ok === false) {
          if (res.request_id && typeof DebugLog !== 'undefined') {
            DebugLog.warn('[newsletter] subscribe failed', { code: res.code, request_id: res.request_id });
          }
          setNewsletterFeedback(feedbackEl, 'error', newsletterErrorMessage(res));
          resetTurnstile();
          return;
        }
        // Success is intentionally identical for new vs. already-subscribed
        // (anti-enumeration). Prefer the backend's message; the fallback is
        // byte-identical to the live data.message. No welcome-code promise —
        // we intentionally do not issue a newsletter coupon.
        const successMsg = (res && res.data && res.data.message)
          || 'Thanks for subscribing!';
        setNewsletterFeedback(feedbackEl, 'success', successMsg);
        emailInput.value = '';
        resetTurnstile();
      } catch (err) {
        if (err && err.request_id && typeof DebugLog !== 'undefined') {
          DebugLog.warn('[newsletter] subscribe threw', { code: err.code, status: err.status, request_id: err.request_id });
        }
        setNewsletterFeedback(feedbackEl, 'error', newsletterErrorMessage(err));
        resetTurnstile();
      } finally {
        submitBtn.textContent = originalText;
        submitBtn.disabled = false;
      }
    });
  }

  // Expose so the homepage controller (landing.js) delegates here instead of
  // shipping a second copy. footer.js is `defer`-loaded before landing.js, so
  // this global is defined by the time landing.js runs.
  if (typeof window !== 'undefined') {
    window.NewsletterForm = { bind: bindNewsletterForm };
  }

  /* ── SITE-WIDE JSON-LD: ONE NODE PER SCHEMA, ADDRESSED BY ID (ERR-276) ──────
   *
   * THE DEFECT. These three documents were emitted twice on the homepage.
   * index.html carries them statically in <head> (so they exist with JS off,
   * and for a crawler that does not run scripts), and this file emitted a
   * second literal copy inside `footer.innerHTML`. A <script> inserted via
   * innerHTML does not EXECUTE, but application/ld+json is data, not code — it
   * parses perfectly, so the rendered DOM held Organization x2, WebSite x2 and
   * LocalBusiness x2. Noise in Rich Results, and the payload paid twice.
   *
   * js/schema.js already had the right mechanism — write(id, payload) reuses an
   * existing #id and only creates a node when there is none — but it could not
   * see the static blocks, because those had no `id` at all. Two writers, three
   * ids, and one pair of them invisible to the other.
   *
   * THE FIX IS THE ID, NOT A DELETION. The static blocks stay: they are the
   * fail-open copy, and removing a fallback is a behaviour change dressed as
   * cleanup (ERR-158). They now carry the same ids used here, so this upsert
   * REPLACES them in place instead of adding beside them.
   *
   * WHY A LOCAL UPSERT RATHER THAN DELEGATING TO Schema.write(). Because
   * js/schema.js is not loaded on the one page that matters most: root
   * index.html has no schema.js tag. A delegation that works on /about and not
   * on / is worse than one small implementation that works everywhere. The two
   * must agree on the id vocabulary, and that agreement is pinned by
   * tests/homepage-jsonld-single-owner-sep2026.test.js rather than by comment.
   *
   * WHY OBJECTS RATHER THAN THE OLD INTERPOLATED JSON STRING. The previous form
   * spliced ${TRUST.legalEntity} straight into hand-written JSON. One
   * apostrophe or backslash from LegalConfig would have produced a document
   * that silently fails to parse — and invalid JSON-LD reports as NO structured
   * data, not as an error anyone sees. JSON.stringify cannot be broken that
   * way. `</` is escaped for the same reason schema.js escapes it: a value
   * containing "</script" would otherwise close the tag early. */
  const SITE_JSONLD_IDS = ['site-jsonld-organization', 'site-jsonld-website', 'site-jsonld-localbusiness'];

  function siteSchemaDocs(TRUST) {
    const SITE = 'https://www.inkcartridges.co.nz';
    const postalAddress = {
      '@type': 'PostalAddress',
      streetAddress: '37A Archibald Road',
      addressLocality: 'Kelston, Auckland',
      addressRegion: 'Auckland',
      postalCode: '0602',
      addressCountry: 'NZ',
    };
    const identifier = [
      { '@type': 'PropertyValue', propertyID: 'NZBN', value: TRUST.nzbn },
      { '@type': 'PropertyValue', propertyID: 'GST', value: TRUST.gstNumber },
    ];
    return {
      'site-jsonld-organization': {
        '@context': 'https://schema.org',
        '@type': 'Organization',
        name: TRUST.legalEntity,
        legalName: TRUST.legalEntity,
        alternateName: TRUST.tradingName,
        url: SITE,
        // www/logo.png never existed (404); the backend serves the site logo
        // and its own /api/schema/site emits this exact URL (ERR-300).
        logo: 'https://api.inkcartridges.co.nz/api/images/optimize?url=site/IC_2.png&format=png&w=512',
        email: TRUST.email,
        telephone: TRUST.phoneSchema,
        taxID: TRUST.gstNumber,
        identifier: identifier,
        description: 'New Zealand supplier of genuine and compatible ink cartridges, '
          + 'toner, and printer supplies.',
        address: postalAddress,
        contactPoint: {
          '@type': 'ContactPoint',
          telephone: TRUST.phoneSchema,
          email: TRUST.email,
          contactType: 'customer service',
          areaServed: 'NZ',
          availableLanguage: 'English',
        },
      },
      'site-jsonld-website': {
        '@context': 'https://schema.org',
        '@type': 'WebSite',
        name: TRUST.tradingName,
        url: SITE,
        publisher: { '@type': 'Organization', name: TRUST.legalEntity },
        potentialAction: {
          '@type': 'SearchAction',
          target: {
            '@type': 'EntryPoint',
            urlTemplate: SITE + '/shop?q={search_term_string}',
          },
          'query-input': 'required name=search_term_string',
        },
      },
      'site-jsonld-localbusiness': {
        '@context': 'https://schema.org',
        '@type': 'LocalBusiness',
        name: TRUST.legalEntity,
        legalName: TRUST.legalEntity,
        alternateName: TRUST.tradingName,
        url: SITE,
        telephone: TRUST.phoneSchema,
        email: TRUST.email,
        taxID: TRUST.gstNumber,
        identifier: identifier,
        address: postalAddress,
        geo: { '@type': 'GeoCoordinates', latitude: -36.9005, longitude: 174.6669 },
        priceRange: '$$',
        currenciesAccepted: 'NZD',
        areaServed: { '@type': 'Country', name: 'New Zealand' },
        // No openingHoursSpecification: the backend removed opening hours from
        // its LocalBusiness on 1 Nov 2026 (customers are not met at the
        // address; handoff 2 Nov, ERR-377). Never re-add.
      },
    };
  }

  /** Reuse the node with this id if one exists; create it in <head> if not. */
  function upsertJsonLd(id, payload) {
    let json;
    try {
      json = JSON.stringify(payload).replace(/<\//g, '<\\/');
    } catch (_) {
      return false;                       // never ship a half-serialised document
    }
    let el = document.getElementById(id);
    if (el && el.type !== 'application/ld+json') return false;
    if (!el) {
      el = document.createElement('script');
      el.type = 'application/ld+json';
      el.id = id;
      (document.head || document.documentElement).appendChild(el);
    }
    el.textContent = json;
    return true;
  }

  function writeSiteSchema(TRUST) {
    try {
      const docs = siteSchemaDocs(TRUST);
      SITE_JSONLD_IDS.forEach(function (id) { upsertJsonLd(id, docs[id]); });
    } catch (_) {
      /* Non-fatal, and the reason it is safe to swallow: index.html's static
       * blocks are already in the document. A throw here leaves the page with
       * exactly one copy of each schema — the previous, correct one — rather
       * than none. */
    }
  }

  function initFooter() {
    const footer = document.querySelector('footer.site-footer');
    if (!footer) return;

    const TRUST = buildTrust();

    footer.innerHTML = `
        <div class="footer-stripe" aria-hidden="true"></div>

        <div class="footer-main">
            <div class="container">
                <div class="footer-grid">
                    <div class="footer-brand">
                        <a href="/" class="footer-brand__logo">
                            <img class="logo__icon" src="/apple-touch-icon.png" alt="" aria-hidden="true" width="40" height="40" loading="lazy" decoding="async">
                            <span class="logo__text">Ink<span>Cartridges</span>.co.nz</span>
                        </a>
                        <p class="footer-brand__description">
                            We supply New Zealand homes and businesses with genuine and
                            compatible ink and toner cartridges.
                        </p>
                        <div class="footer-newsletter">
                            <p class="footer-newsletter__text">Get printer tips &amp; deals in your inbox.</p>
                            <form class="newsletter__form footer-newsletter__form" novalidate>
                                <label class="visually-hidden" for="footer-newsletter-email">Email address</label>
                                <input type="email" id="footer-newsletter-email" name="email" class="footer-newsletter__input" placeholder="you@email.com" required autocomplete="email" maxlength="200">
                                <button type="submit" class="footer-newsletter__button">Subscribe</button>
                            </form>
                            <div class="newsletter-feedback" role="status" aria-live="polite" hidden></div>
                        </div>
                    </div>

                    <nav class="footer-column-nav" aria-label="Shop">
                        <details class="footer-column" data-footer-accordion>
                            <summary class="footer-column__heading">Shop</summary>
                            <ul class="footer-links">
                                <li><a href="/ink-cartridges">Ink Cartridges</a></li>
                                <li><a href="/toner-cartridges">Toner Cartridges</a></li>
                                <li><a href="/shop?category=drums">Drum Units</a></li>
                                <li><a href="/ribbons">Printer Ribbons</a></li>
                                <li><a href="/shop?category=receipt">Receipt Rolls</a></li>
                                <li><a href="/shop">Shop All</a></li>
                            </ul>
                        </details>
                    </nav>

                    <nav class="footer-column-nav" aria-label="Help">
                        <details class="footer-column" data-footer-accordion>
                            <summary class="footer-column__heading">Help</summary>
                            <ul class="footer-links">
                                <li><a href="/track-order">Track Order</a></li>
                                <li><a href="/shipping">Shipping &amp; Delivery</a></li>
                                <li><a href="/returns">Refunds &amp; Returns</a></li>
                                <li><a href="/faq">FAQ</a></li>
                                <li><a href="/guides">How-to Guides</a></li>
                                <li><a href="/contact">Contact Us</a></li>
                                <li><a href="/quote">Request a Quote</a></li>
                                <!-- The ONLY site-wide entry point to /business.
                                     Without it the Business Centre is an orphan:
                                     every remaining B2B surface (invoices, Net 30,
                                     the account panel) is gated behind a signed-in
                                     approved account, so a prospective business
                                     customer would have no way to discover it.
                                     Volume pricing is no longer part of that
                                     argument — the ladder is public and visible on
                                     every product page — but the Centre itself
                                     still needs a door.
                                     Labelled "Business & Bulk Pricing", never the
                                     retired "Business Accounts" wording — there is
                                     no account-level rate under a volume model, and
                                     legal-pages §7 still bans the old label. -->
                                <li><a href="/business">Business &amp; Bulk Pricing</a></li>
                            </ul>
                        </details>
                    </nav>

                    <nav class="footer-column-nav" aria-label="Company">
                        <details class="footer-column" data-footer-accordion>
                            <summary class="footer-column__heading">Company</summary>
                            <ul class="footer-links">
                                <li><a href="/about">About Us</a></li>
                                <li><a href="/genuine-vs-compatible">Genuine vs Compatible</a></li>
                                <li><a href="/terms">Terms of Service</a></li>
                                <li><a href="/privacy">Privacy Policy</a></li>
                                <!-- Patch 0030 (owner 29 Nov, ERR-407): reopens the cookie bar
                                     (consent-banner.js listens for data-cookie-settings). Without
                                     the banner script it is a plain link to the policy section. -->
                                <li><a href="/privacy#cookies" data-cookie-settings>Cookie settings</a></li>
                            </ul>
                        </details>
                    </nav>

                    <details class="footer-column" data-footer-accordion open>
                        <summary class="footer-column__heading">Contact</summary>
                        <address class="footer-contact">
                            <dl class="footer-contact__list">
                                <div class="footer-contact__row">
                                    <dt>Office</dt>
                                    <dd data-legal-bind="address-line">${TRUST.addressLine}</dd>
                                </div>
                                <div class="footer-contact__row">
                                    <dt>Phone</dt>
                                    <dd><a class="footer-contact__digits" data-legal-bind="phone-href" href="tel:${TRUST.phoneE164}"><span data-legal-bind="phone-display">${TRUST.phoneDisp}</span></a></dd>
                                </div>
                                <div class="footer-contact__row">
                                    <dt>Email</dt>
                                    <dd><a data-legal-bind="email-href" href="mailto:${TRUST.email}"><span data-legal-bind="email">${TRUST.email}</span></a></dd>
                                </div>
                            </dl>
                        </address>
                    </details>
                </div>
            </div>
        </div>

        <div class="footer-trust">
            <div class="container">
                <ul class="footer-trust__list">
                    <li class="footer-trust__item">
                        <svg class="footer-trust__icon" aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>
                        <span class="footer-trust__copy">
                            <span class="footer-trust__headline">NZ-based support</span>
                            <span class="footer-trust__subline">Talk to a real person</span>
                        </span>
                    </li>
                    <li class="footer-trust__item">
                        <svg class="footer-trust__icon" aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><rect x="1" y="3" width="15" height="13"/><polygon points="16 8 20 8 23 11 23 16 16 16 16 8"/><circle cx="5.5" cy="18.5" r="2.5"/><circle cx="18.5" cy="18.5" r="2.5"/></svg>
                        <span class="footer-trust__copy">
                            <span class="footer-trust__headline">Tracked NZ-wide delivery</span>
                            <span class="footer-trust__subline">Every order, door to door</span>
                        </span>
                    </li>
                    <li class="footer-trust__item">
                        <svg class="footer-trust__icon" aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>
                        <span class="footer-trust__copy">
                            <span class="footer-trust__headline">Secure checkout</span>
                            <span class="footer-trust__subline">Encrypted &amp; card-safe</span>
                        </span>
                    </li>
                    <li class="footer-trust__item">
                        <svg class="footer-trust__icon" aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M4 3h12l4 4v14H4z"/><path d="M8 9h8M8 13h8M8 17h5"/></svg>
                        <span class="footer-trust__copy">
                            <span class="footer-trust__headline">15% GST included</span>
                            <span class="footer-trust__subline">Prices in NZD, no surprises</span>
                        </span>
                    </li>
                </ul>
                <!--
                  Sitewide social proof (traffic-conversion-jul2026 §2), filled
                  asynchronously by renderTrustStats() from /api/site/trust →
                  data.stats. A separate line rather than a 5th <li> because
                  .footer-trust__list is a hard repeat(4, 1fr) grid.

                  Ships hidden and STAYS hidden unless at least one count comes
                  back non-null — which is production's current state, so this
                  is invisible today and lights up on its own once the backend's
                  nightly sweep first runs.
                -->
                <p class="footer-stats" id="footer-trust-stats" data-testid="footer-trust-stats" hidden></p>
                <!--
                  "See our reviews on Google" (ERR-302, ad-clicks-to-orders §6).
                  A plain link, new tab — no stars, no review count (copy rules).
                  The href comes ONLY from /api/site/trust → organization.
                  google_reviews_url via TrustStats.googleReviewsUrl(); until
                  then it ships hidden, and with no valid URL it stays hidden
                  with data-reviews-link="absent" so the gap is measurable.
                -->
                <p class="footer-reviews" id="footer-google-reviews" data-testid="footer-google-reviews" hidden>
                  <a class="footer-reviews__link" target="_blank" rel="noopener noreferrer">See our reviews on Google</a>
                </p>
            </div>
        </div>

        <div id="google-reviews-badge"></div>

        <!-- The three site-wide JSON-LD documents (Organization, WebSite,
             LocalBusiness) used to be emitted here, inside this template, as
             literal <script type="application/ld+json"> tags. They are now
             upserted BY ID by writeSiteSchema() below — see the comment there
             for why (ERR-276). -->

        <div class="footer-bottom">
            <div class="container">
                <!-- No single-line legal nav here. Every policy surface an ads
                     reviewer looks for (/terms, /privacy, /returns, /shipping,
                     /genuine-vs-compatible, /about, /faq, /contact) is already one
                     click away in the Help + Company columns above, so the row was
                     pure duplication. Removed 2026-07-14 on the owner's call — if
                     you ever drop one of those links from a column, it has to
                     reappear somewhere in the footer, not vanish. -->
                <div class="footer-bottom__row">
                <div class="footer-bottom__legal">
                <p class="footer-copyright" data-legal-bind="copyright">
                    ${TRUST.copyright}
                </p>
                <!-- Google Ads "Business Transparency": the trading name appears
                     prominently in this footer, so the legal entity + NZBN + GST must
                     appear with it. legal-config.js disambiguationLine() is the single
                     source of truth and mirrors backend trustSignals.js — a drift here
                     reads as cloaking. This line was silently lost in the IA reorg and
                     was missing from the rendered footer sitewide until 2026-07-14. -->
                <p class="footer-legal-line">
                    <span data-legal-bind="disambiguation">${TRUST.disambig}</span>
                    Prices in NZD, GST inclusive. No card surcharges.
                </p>
                </div>
                <div class="footer-payment">
                    <span class="footer-payment__label">We accept</span>
                    <div class="footer-payment__cards">
                        <svg class="pay-card" viewBox="0 0 48 30" role="img" aria-label="Visa">
                            <rect width="48" height="30" rx="5" fill="#FFFFFF" stroke="#E6E8EB"/>
                            <text x="24" y="20.5" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-size="13" font-weight="700" font-style="italic" letter-spacing="0.6" fill="#1434CB">VISA</text>
                        </svg>
                        <svg class="pay-card" viewBox="0 0 48 30" role="img" aria-label="Mastercard">
                            <rect width="48" height="30" rx="5" fill="#FFFFFF" stroke="#E6E8EB"/>
                            <circle cx="20" cy="15" r="7.5" fill="#EB001B"/>
                            <circle cx="28" cy="15" r="7.5" fill="#F79E1B"/>
                            <path d="M24 9.4a7.49 7.49 0 0 0 0 11.2 7.49 7.49 0 0 0 0-11.2Z" fill="#FF5F00"/>
                        </svg>
                        <svg class="pay-card" viewBox="0 0 48 30" role="img" aria-label="American Express">
                            <rect width="48" height="30" rx="5" fill="#FFFFFF" stroke="#E6E8EB"/>
                            <rect x="7" y="9.5" width="34" height="11" rx="1.5" fill="#2E77BC"/>
                            <text x="24" y="18" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-size="7.5" font-weight="700" letter-spacing="0.3" fill="#FFFFFF">AMEX</text>
                        </svg>
                        <svg class="pay-card" viewBox="0 0 48 30" role="img" aria-label="PayPal">
                            <rect width="48" height="30" rx="5" fill="#FFFFFF" stroke="#E6E8EB"/>
                            <text x="24" y="19.5" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-size="11" font-weight="700" font-style="italic" letter-spacing="-0.2"><tspan fill="#003087">Pay</tspan><tspan fill="#009CDE">Pal</tspan></text>
                        </svg>
                        <svg class="pay-card" viewBox="0 0 48 30" role="img" aria-label="Google Pay">
                            <rect width="48" height="30" rx="5" fill="#FFFFFF" stroke="#E6E8EB"/>
                            <g transform="translate(9 9.4) scale(0.0225)">
                                <path fill="#4285F4" d="M533.5 278.4c0-18.5-1.5-37.1-4.7-55.3H272.1v104.8h147c-6.1 33.8-25.7 63.7-54.4 82.7v68h87.7c51.5-47.4 81.1-117.4 81.1-200.2z"/>
                                <path fill="#34A853" d="M272.1 544.3c73.4 0 135.3-24.1 180.4-65.7l-87.7-68c-24.4 16.6-55.9 26-92.6 26-71 0-131.2-47.9-152.8-112.3H28.9v70.1c46.2 91.9 140.3 149.9 243.2 149.9z"/>
                                <path fill="#FBBC04" d="M119.3 324.3c-11.4-33.8-11.4-70.4 0-104.2V150H28.9c-38.6 76.9-38.6 167.5 0 244.4l90.4-70.1z"/>
                                <path fill="#EA4335" d="M272.1 107.7c38.8-.6 76.3 14 104.4 40.8l77.7-77.7C405 24.6 339.7-.8 272.1 0 169.2 0 75.1 58 28.9 150l90.4 70.1c21.5-64.5 81.8-112.4 152.8-112.4z"/>
                            </g>
                            <text x="23" y="19.5" font-family="Arial, Helvetica, sans-serif" font-size="11" font-weight="500" fill="#5F6368">Pay</text>
                        </svg>
                        <svg class="pay-card" viewBox="0 0 48 30" role="img" aria-label="Apple Pay">
                            <rect width="48" height="30" rx="5" fill="#FFFFFF" stroke="#E6E8EB"/>
                            <path fill="#000000" transform="translate(11 7.6) scale(0.013)" d="M788.1 340.9c-5.8 4.5-108.2 62.2-108.2 190.5 0 148.4 130.3 200.9 134.2 202.2-.6 3.2-20.7 71.9-68.7 141.9-42.8 61.6-87.5 123.1-155.5 123.1s-85.5-39.5-164-39.5c-76.5 0-103.7 40.8-165.9 40.8s-105.6-57-155.5-127C46.7 790.7 0 663 0 541.8c0-194.4 126.4-297.5 250.8-297.5 66.1 0 121.2 43.4 162.7 43.4 39.5 0 101.1-46 176.3-46 28.5 0 130.9 2.6 198.3 99.2zm-234-181.5c31.1-36.9 53.1-88.1 53.1-139.3 0-7.1-.6-14.3-1.9-20.1-50.6 1.9-110.8 33.7-147.1 75.8-28.5 32.4-55.1 83.6-55.1 135.5 0 7.8 1.3 15.6 1.9 18.1 3.2.6 8.4 1.3 13.6 1.3 45.4 0 102.5-30.4 135.5-71.3z"/>
                            <text x="25" y="19.5" font-family="Arial, Helvetica, sans-serif" font-size="11" font-weight="600" fill="#000000">Pay</text>
                        </svg>
                        <svg class="pay-card" viewBox="0 0 48 30" role="img" aria-label="Klarna">
                            <rect width="48" height="30" rx="5" fill="#FFFFFF" stroke="#E6E8EB"/>
                            <rect x="7" y="9.5" width="34" height="11" rx="1.5" fill="#FFB3C7"/>
                            <text x="24" y="18" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-size="7.5" font-weight="700" fill="#0A0B09">Klarna</text>
                        </svg>
                        <svg class="pay-card" viewBox="0 0 48 30" role="img" aria-label="Afterpay">
                            <rect width="48" height="30" rx="5" fill="#FFFFFF" stroke="#E6E8EB"/>
                            <rect x="5" y="9.5" width="38" height="11" rx="5.5" fill="#B2FCE4"/>
                            <text x="24" y="18" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-size="7" font-weight="700" fill="#000000">Afterpay</text>
                        </svg>
                    </div>
                </div>
                </div>
            </div>
        </div>

        <div class="footer-legal">
            <div class="container">
                <p class="footer-disclaimer">
                    All product, brand, and printer names (HP, Canon, Epson, Brother, and others) are trademarks of their respective owners and are used only to indicate compatibility. Compatible cartridges sold on this site are not manufactured, endorsed, or sold by those brand owners; they are supplied by ${TRUST.legalEntity}, trading as ${TRUST.tradingName}. Your statutory rights under the New Zealand Consumer Guarantees Act 1993 are unaffected.
                </p>
            </div>
        </div>`;

    /* Site-wide JSON-LD, upserted by id rather than emitted into the template
       above (ERR-276). Runs here, immediately after the footer paints, for the
       same reason the accordion sync does: the document is now in its final
       shape and nothing below this line is allowed to depend on a network. */
    writeSiteSchema(TRUST);

    // mobile-parity-may2026 S0.5 — collapse the footer link columns into
    // accordions on mobile (the 4-column grid stacked to a 2,081px wall).
    // <details>/<summary> is natively keyboard-operable. On desktop every
    // column stays expanded (CSS also neuters the summary so it reads as a
    // plain heading); on mobile only Contact stays open, the rest collapse.
    syncFooterAccordions();

    // Wire the newsletter form now that it's in the DOM (idempotent).
    bindNewsletterForm(footer.querySelector('.newsletter__form'), 'footer');
    // The Shop column's four category links are STATIC and hand-curated. The
    // thing the owner killed on 2026-07-02 was the *feed-hydrated* Categories
    // column (GET /api/site/nav), which rendered whatever the feed happened to
    // return — that must not come back, and footer.js must never fetch. The
    // static links were re-added 2026-07-14 because the backend's crawler
    // footer lists these same categories to Googlebot, so humans were seeing
    // fewer links than bots — the wrong side of a cloaking review to be on.
    // Drum Units (/shop?category=drums) was the last bot-only category; it was
    // added here 2026-07-15 so the human Shop column lists the same four the bot
    // does (Ink · Toner · Drum Units · Ribbons) — anti-cloaking §2c, closing the
    // divergence in readfirst/footer-redesign-backend-jul2026.md.
    // Receipt Rolls (ERR-368, 2026-10-23) is the one link a human sees that the
    // bot footer does not list yet — the safe direction for a cloaking review —
    // and the backend has been asked to add it there. It stays static: the
    // nav feed's `path` moves to /receipt-rolls later, and /shop?category=receipt
    // keeps answering 200 with a canonical that follows the feed.

    // Sitewide social-proof counts. Deliberately AFTER the synchronous footer
    // paint and deliberately not awaited — the footer must never wait on a
    // network call, and TrustStats fails open to {} so a dead endpoint leaves
    // the line hidden rather than blanking anything.
    renderTrustStats();
    renderGoogleReviewsLink();

    // Google Customer Reviews - badge + opt-in survey loader
    (function () {
      window.___gcfg = { lang: 'en_NZ' };
      var originalOptIn = window.renderOptIn;

      /* ERR-233 — publish the badge's FOOTPRINT so other fixed UI can sit clear
         of it.
         ------------------------------------------------------------------
         Google's platform.js pins this div to the bottom-right corner at
         z-index 2147483647 (the 32-bit maximum — nothing can be layered above
         it), and it covered 70 of the 86px of the consent banner's Accept
         button, which was therefore unclickable on every desktop. The fix is
         for the bar to reserve the badge's width, and the width has to be
         MEASURED: 86px is Google's number to change, not ours.

         This is published from here, next to the render call, because this is
         the code that creates the badge. The consent banner spends
         --google-badge-width in CSS and needs to know nothing about Google.

         TIMING IS THE WHOLE DIFFICULTY. The mount div is in the footer template
         above, so it exists immediately at 0x0, and platform.js is async: Google
         sizes it to 86x64 roughly 1.4s later. A single measurement taken now
         reads 0 and fixes nothing. So we OBSERVE the element rather than
         measuring it once — and we observe the element rather than hooking a
         render callback, because ratingbadge.render is called from two branches
         below and a hook on one of them would drift from the other.

         The 0-width case is not a failure and must not be treated as one:
         Google renders the badge 0x0 on narrow viewports, so the observer firing
         with width 0 is how mobile correctly reserves nothing, with no
         breakpoint anywhere in this file. */
      function publishBadgeFootprint(el) {
        try {
          if (!el) return;
          var r = el.getBoundingClientRect();

          /* GATE ON position:fixed, NOT on the width being non-zero.
             Until platform.js styles it, this mount is an ordinary empty
             block-level div sitting in the footer: HEIGHT 0 but FULL WIDTH.
             `npm run probe:consent-banner` caught this publishing
             --google-badge-width: 1512px for the ~1.4s before Google arrives,
             which put a 1536px padding-right on the consent bar and squeezed its
             contents to nothing. A zero-height element is not a widget, and its
             width is not a measurement of anything.
             Google makes the badge `position: fixed` when it renders it, so that
             is the honest question to ask: is this the floating corner widget
             yet? Before it is, the answer we publish is 0 — which is also the
             right answer on a phone, where Google renders it 0x0 for good. */
          var fixed = window.getComputedStyle(el).position === 'fixed';
          var rendered = fixed && r.height > 0;

          /* AND ONLY RESERVE FOR A CORNER-SIZED BADGE.
             Google's load sequence passes through 450x150 and 614x64 on the way
             to 86x64, and 614 holds still for a full three seconds — long enough
             to sail through the debounce below. Measured on the deployed site,
             publishing it put a 638px padding-right on the consent bar, wrapped
             its text and grew the bar from 61px to 78px tall. A 614px-wide
             element spanning 40% of the viewport is not a corner badge, and
             there is no useful sense in which a bottom bar can "sit clear" of
             one.
             Nothing is lost by declining: the reserve is cosmetic. The badge is
             already lifted off the bar by the rule in components.css, which
             needs no measurement of Google's at all, so during that window the
             buttons are clickable and simply keep their normal position. */
          /* ERR-323 — LIFT OUR CLIP ONCE THE BADGE HAS LANDED, SO A CLICK CAN
             OPEN ITS CARD. components.css clips this mount to --google-badge-max
             (100px) to hide the load hops above. Clicking the badge makes Google
             grow the iframe to its rating card (measured 344x570 on the live
             site), and the clip cut that card down to a blank 100x100 corner:
             the click worked, we hid its result. `.is-settled` removes the clip.
             Judge the IFRAME, not this div: the div is clipped, so it can never
             look bigger than the clip. Only the final in-view corner badge
             (86x64) counts — never the 2x2 parked at top:-10000px, nor the
             450x150 / 614x64 hops. One-way: Google parks nothing after landing. */
          var max = parseFloat(window.getComputedStyle(document.documentElement)
            .getPropertyValue('--google-badge-max')) || 100;
          var frame = el.querySelector('iframe');
          var fr = frame ? frame.getBoundingClientRect() : null;
          var frameIsCorner = !!fr && fr.top >= 0 &&
            fr.width > 10 && fr.width <= max && fr.height > 10 && fr.height <= max;
          if (rendered && frameIsCorner) el.classList.add('is-settled');
          /* The open card is not a footprint: keep the last published reserve
             rather than push 344px of padding onto the consent bar. */
          if (el.classList.contains('is-settled') && !frameIsCorner) return;

          var isCornerSized = r.width <= (window.innerWidth || 0) / 4;
          var w = (rendered && isCornerSized) ? Math.ceil(r.width) : 0;
          var h = (rendered && isCornerSized) ? Math.ceil(r.height) : 0;

          document.documentElement.style.setProperty('--google-badge-width', w + 'px');
          document.documentElement.style.setProperty('--google-badge-height', h + 'px');
        } catch (_) {
          /* Never let a measurement throw into the footer. Leaving the property
             unset is the honest outcome: the CSS falls back to 0px, which is
             correct, because a badge we cannot measure is a badge that is not
             there. */
        }
      }

      /* Google does not size this badge once. Traced against the live site, the
         box goes:

             0.0s   1512x0    position:static   (our empty mount div)
             1.0s   2x2       fixed, iframe parked at top:-10000px
             3.0s   450x150
             3.5s   614x64
             6.5s   86x64     final

         Publishing every one of those would walk the consent bar's padding-right
         from 26px to 474px to 638px and back to 110px over three and a half
         seconds, sliding the buttons across the screen while someone is reaching
         for them. So settle first and publish once: only a size that has held
         still is worth spending.

         Waiting costs nothing, because the padding is not what makes the button
         clickable — the badge-lift rule in components.css does that from the
         moment the bar appears, and it needs no measurement of Google's at all.
         This half is the layout, and layout can afford to wait for a real
         number rather than react to a loading animation. */
      var settleTimer;
      function publishWhenSettled(el) {
        clearTimeout(settleTimer);
        settleTimer = setTimeout(function () { publishBadgeFootprint(el); }, 400);
      }

      function watchBadgeFootprint() {
        var el = document.getElementById('google-reviews-badge');
        if (!el) return;
        publishWhenSettled(el);

        if (typeof ResizeObserver === 'function') {
          /* Fires on every step of the sequence above, and again on the
             86 -> 0 transition when the viewport narrows to a phone. The
             debounce collapses each burst to its resting value. */
          try {
            new ResizeObserver(function () { publishWhenSettled(el); }).observe(el);
            return;
          } catch (_) { /* fall through to the poll */ }
        }

        /* No ResizeObserver: poll for the CONDITION with a deadline, never sleep
           a guessed interval and hope Google has finished by then. */
        var deadline = Date.now() + 15000;
        var last = null;
        var timer = setInterval(function () {
          var r = el.getBoundingClientRect();
          var key = Math.round(r.width) + 'x' + Math.round(r.height);
          /* Same rule as the debounce above: publish a size only once it has
             held still for a tick, so the 450 -> 614 -> 86 walk never reaches
             the bar. Runs to the deadline rather than stopping at the first
             stable value, because 2x2 holds still for two seconds before Google
             expands it. */
          if (key === last) publishBadgeFootprint(el);
          last = key;
          if (Date.now() > deadline) clearInterval(timer);
        }, 400);

        window.addEventListener('resize', function () { publishWhenSettled(el); });
      }

      watchBadgeFootprint();

      /* THE OPT-IN SURVEY IS GATED ON CONSENT. THE BADGE IS NOT.
         --------------------------------------------------------
         legal-config.js:125 publishes "Advertising / reviews — Google Customer
         Reviews opt-in survey — optional: true" to every reader of the privacy
         policy, and until now nothing made it optional: this file had zero
         references to consent of any kind and loaded the survey on every order.
         The line directly above it (:124, GA4) makes the same promise and IS
         kept, by the bar ERR-227 shipped. Two adjacent lines, one promise each,
         one mechanism between them.

         The survey is the half the policy names, and the half that hands a
         customer's email to Google. The rating badge is display-only social
         proof that collects nothing about the visitor, so it keeps loading for
         everyone — narrowing it further is a separate decision with a
         review-volume cost attached, not something to fold in here.

         ASK THE QUESTION EXACTLY AS gtag.js ASKS IT — by calling it.
         gtag.js's consentAccepted() reads the raw key AND the policy version;
         a copy here would be a second interpretation of the same visitor.

         Nothing here touches Consent Mode: gtag.js declares every type and
         consent-banner.js updates them (ERR-407). */
      /* Since patch 0030 (ERR-407) gtag.js owns the ONE reader,
         consentAccepted(), which also checks the policy version — so an
         `accepted` given to the old analytics-only banner no longer counts
         here either. gtag.js is a blocking <head> script; if a blocker removed
         it, Google's survey script is blocked too, so "not accepted" is right. */
      function analyticsAccepted() {
        return typeof consentAccepted === 'function' && consentAccepted() === true;
      }

      var surveyRendered = false;
      function renderSurveyIfConsented() {
        if (surveyRendered) return;
        if (!analyticsAccepted()) return;
        if (!window.gapi || !window._googleReviewsOptInData) return;
        surveyRendered = true;
        window.gapi.load('surveyoptin', function () {
          window.gapi.surveyoptin.render(window._googleReviewsOptInData);
        });
      }

      /* On the order-confirmation page the consent bar and this survey are on
         screen at the same time, so "decided before the page loaded" is not the
         only case. consent-banner.js announces a decision the moment it is
         made; without this listener a shopper who accepts would see no survey
         until they navigated away and came back. */
      document.addEventListener('consent:change', function (e) {
        if (e && e.detail && e.detail.accepted) renderSurveyIfConsented();
      });

      window.renderOptIn = function () {
        // Badge on all pages, for everyone — it collects nothing.
        renderBadgeNow();
        // Opt-in survey on the order-confirmation page, only with consent.
        renderSurveyIfConsented();
      };

      // The order-confirmation page renders the opt-in survey through this
      // one gated renderer, never gapi.surveyoptin directly: calling it there
      // bypassed the consent check above, and data that arrived after
      // platform.js had loaded never rendered at all.
      window.__gcrRenderSurvey = renderSurveyIfConsented;

      function renderBadgeNow() {
        window.gapi.load('ratingbadge', function () {
          window.gapi.ratingbadge.render(
            document.getElementById('google-reviews-badge'),
            { merchant_id: 5748243992, position: 'BOTTOM_RIGHT' }
          );
        });
      }

      function injectPlatform() {
        if (!document.querySelector('script[src*="apis.google.com/js/platform.js"]')) {
          var s = document.createElement('script');
          s.src = 'https://apis.google.com/js/platform.js?onload=renderOptIn';
          s.async = true;
          s.defer = true;
          document.head.appendChild(s);
        } else if (window.gapi) {
          // platform.js already loaded — render badge directly
          renderBadgeNow();
        }
      }

      /* DEFERRED until the page is idle (backend handoff 2026-09-28 §5).
         platform.js + the ratingbadge module are ~450 KB of third-party script
         that ran on the main thread of every page view, competing with the
         shopper's first scroll and tap. The badge is a bottom-right trust mark,
         not content, so it waits for requestIdleCallback (5 s ceiling) or the
         first scroll / pointer / key, whichever comes first, and never before load. The ERR-233
         footprint observer above already copes with a badge that appears late.
         The ORDER-CONFIRMATION page loads it at once: the opt-in survey is the
         point of that page's integration and it is the one page where it runs. */
      var platformQueued = false;
      function loadPlatformOnce() {
        if (platformQueued) return;
        platformQueued = true;
        ['scroll', 'pointerdown', 'keydown'].forEach(function (t) {
          window.removeEventListener(t, loadPlatformOnce, true);
        });
        injectPlatform();
      }
      if (/^\/(?:html\/)?order-confirmation/.test(location.pathname)) {
        loadPlatformOnce();
      } else {
        ['scroll', 'pointerdown', 'keydown'].forEach(function (t) {
          window.addEventListener(t, loadPlatformOnce, { capture: true, passive: true, once: true });
        });
        // Idle AFTER load: the first idle slot after DOMContentLoaded arrives
        // while the hero image and the product request are still in flight
        // (measured locally: 3 ms after DCL), which is the window this exists
        // to keep clear.
        var queueIdle = function () {
          if (typeof window.requestIdleCallback === 'function') {
            window.requestIdleCallback(loadPlatformOnce, { timeout: 5000 });
          } else {
            setTimeout(loadPlatformOnce, 3000);
          }
        };
        if (document.readyState === 'complete') queueIdle();
        else window.addEventListener('load', queueIdle, { once: true });
      }
    })();
  }

  /**
   * Sitewide trust stats in the footer (traffic-conversion-jul2026 §2).
   *
   * Counts are floored to honest bands server-side, so they read with a
   * trailing "+" — "47+ customers served". A null count means NOT COMPUTED,
   * not zero: its slot is dropped entirely rather than painted as "0+".
   * When every count is null (production's state as of 2026-07-28, because the
   * backend's nightly sweep has never run) the whole line stays hidden and the
   * footer is byte-identical to before this feature existed.
   *
   * Fail-open: TrustStats.raw() resolves to {} on any error, so there is no
   * catch-and-log path to get wrong.
   */
  async function renderTrustStats() {
    const el = document.getElementById('footer-trust-stats');
    if (!el || typeof TrustStats === 'undefined') return;
    const lines = TrustStats.lines(await TrustStats.stats());
    if (!lines.length) {
      el.hidden = true;
      el.textContent = '';
      return;
    }
    // textContent, not innerHTML — these are backend-supplied numbers rendered
    // into a sentence, and there is no reason for markup to be possible here.
    el.textContent = lines.map(row => `${row.value} ${row.label}`).join(' · ');
    el.hidden = false;
  }

  /**
   * Fill the footer's "See our reviews on Google" link (ERR-302). Same shared,
   * session-cached /api/site/trust read as the stats line — no new request.
   * Not awaited by the caller; never throws.
   */
  async function renderGoogleReviewsLink() {
    const el = document.getElementById('footer-google-reviews');
    if (!el || typeof TrustStats === 'undefined') return;
    const data = await TrustStats.raw();
    const href = TrustStats.googleReviewsUrl(data && data.organization);
    const a = el.querySelector('a');
    if (!href || !a) {
      el.hidden = true;
      el.dataset.reviewsLink = 'absent';
      return;
    }
    a.href = href;
    el.dataset.reviewsLink = 'present';
    el.hidden = false;
  }

  function syncFooterAccordions() {
    const items = document.querySelectorAll('.site-footer [data-footer-accordion]');
    if (!items.length || !window.matchMedia) return;
    const mq = window.matchMedia('(max-width: 768px)');
    // Which column stays open on mobile? The one the template shipped `open`
    // (Contact — the details a phone user actually wants). Read it once, BEFORE
    // the first apply() mutates .open, because the template no longer lists
    // Contact first: the Jul 2026 redesign order is Shop · Help · Company ·
    // Contact, so the old `i === 0` rule would have opened Shop instead.
    let defaultOpen = 0;
    items.forEach((d, i) => { if (d.open) defaultOpen = i; });
    const apply = () => {
      items.forEach((d, i) => {
        // Desktop: every column expanded. Mobile: only the default-open column,
        // so the footer shrinks well under one viewport.
        d.open = mq.matches ? i === defaultOpen : true;
      });
    };
    apply();
    if (mq.addEventListener) mq.addEventListener('change', apply);
    else if (mq.addListener) mq.addListener(apply); // Safari < 14
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initFooter);
  } else {
    initFooter();
  }
})();
