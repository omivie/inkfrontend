/**
 * SITE-GUARD.JS
 * =============
 * Lockdown guard — if an admin enables site-wide lockdown, this script
 * intercepts every public page and shows a login overlay.
 * Self-contained: no dependency on auth.js or config.js.
 */
(function () {
  'use strict';

  const SUPABASE_URL = 'https://lmdlgldjgcanknsjrcxh.supabase.co';
  const SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImxtZGxnbGRqZ2Nhbmtuc2pyY3hoIiwicm9sZSI6ImFub24iLCJpYXQiOjE3Njc1MTg1NjksImV4cCI6MjA4MzA5NDU2OX0.7Wk6k6avT5AUJnTkJ5VKlzJ54Tm6lbdx9WPnJsXb5Mo';
  // Production MUST name the api subdomain (ERR-283). This was '' — a relative
  // `/api/admin/verify` — left over from before the api-subdomain cutover
  // removed the Vercel `/api` rewrite. On www that path 404s (measured
  // 2026-09-25), 404 is a non-answer, the retry 404s too, and the overlay stays
  // up: with the site locked, the owner could not get past their own lock.
  // Every host uses it, matching config.js — the Render origin is refused
  // to direct callers (backend note 29 Nov §5 item 7, ERR-409).
  const BACKEND_URL = 'https://api.inkcartridges.co.nz';

  let _sb = null;

  function initClient() {
    if (_sb) return _sb;
    if (typeof supabase === 'undefined' || !supabase.createClient) return null;
    // Use a separate storageKey so this client's session doesn't conflict
    // with auth.js's Supabase client (different localStorage namespace).
    _sb = supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      // detectSessionInUrl:false (ERR-209) — this client has no OAuth flow of
      // its own (the overlay only calls signInWithPassword), but run() excludes
      // only /admin*, so on the OAuth landing page /account it would otherwise
      // race auth.js for the URL hash and stash a duplicate, always-persistent
      // identity under 'sg-auth' — defeating an unticked "Remember me".
      // persistSession stays true: the overlay's unlock must survive navigation.
      auth: { storageKey: 'sg-auth', persistSession: true, detectSessionInUrl: false }
    });
    return _sb;
  }

  // GET /api/site/lock (backend handoff 2026-09-28 §4, BF-069), not a direct
  // Supabase read of site_settings: that was an uncached trip to the database
  // in Mumbai on every page view. Same row, same shape — `{ enabled, message }`.
  // The endpoint is edge-cached (s-maxage=60), so a lock or unlock takes up to
  // a minute to reach shoppers. credentials:'omit' keeps the request anonymous
  // so every visitor shares one cache entry. Every failure — network, non-2xx,
  // a body without `ok: true` — returns null, and null means OPEN, as before.
  async function getLockStatus() {
    try {
      const res = await fetch(BACKEND_URL + '/api/site/lock', { credentials: 'omit' });
      if (!res.ok) return null;
      const body = await res.json();
      return (body && body.ok === true && body.data) ? body.data : null;
    } catch {
      return null;
    }
  }

  async function isAdminSession(session) {
    if (!session?.access_token) return false;

    async function tryVerify() {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 30000);
      try {
        const res = await fetch(`${BACKEND_URL}/api/admin/verify`, {
          credentials: 'include',
          headers: { 'Authorization': `Bearer ${session.access_token}` },
          signal: ctrl.signal,
        });
        clearTimeout(t);
        // 401/403 are the server ANSWERING no. Everything else that isn't a
        // readable 200 is a NON-ANSWER and must return null so the retry below
        // actually runs. `if (!res.ok) return false` sent a 502 straight to
        // 'not an admin' — skipping the cold-start retry this function exists
        // for — which is how a backend outage locked the owner out of their own
        // site for 22 minutes (ERR-188).
        if (res.status === 401 || res.status === 403) return false;
        if (!res.ok) return null;
        const body = await res.json();
        if (!body || body.ok !== true) return null;
        // Role check, normalised the SAME WAY as AdminAccess.normalizeRole in
        // js/utils.js — lowercase, non-letters stripped, so 'super_admin' and
        // 'superadmin' are one key rather than two hand-kept spellings.
        //
        // The logic is duplicated rather than imported ON PURPOSE: this file is
        // self-contained by design (see the header) so the lockdown guard still
        // works when nothing else on the page has loaded. Importing utils.js
        // would mean a missing script could hand an admin the lockdown overlay.
        // `tests/admin-auth-outage-vs-refusal-aug2026.test.js` pins the two
        // copies to the same answers so they cannot drift — which they had:
        // this list accepted 'super_admin' literally while admin/auth.js only
        // accepted it after stripping the underscore.
        const ROLE_KEYS = ['superadmin', 'owner', 'admin'];
        const raw = body.data && (body.data.role || (Array.isArray(body.data.roles) ? body.data.roles[0] : ''));
        return ROLE_KEYS.includes(String(raw || '').toLowerCase().replace(/[^a-z]/g, ''));
      } catch {
        clearTimeout(t);
        return null; // null = failed (distinct from false = not admin)
      }
    }

    const first = await tryVerify();
    if (first !== null) return first;

    // Backend likely cold-starting — wait 4s then retry once
    await new Promise(r => setTimeout(r, 4000));
    const second = await tryVerify();
    return second === true;
  }

  function injectStyles() {
    if (document.getElementById('sg-styles')) return;
    const style = document.createElement('style');
    style.id = 'sg-styles';
    style.textContent = `
      #sg-overlay {
        position: fixed; inset: 0; z-index: 999999;
        background: rgba(12, 18, 34, 0.97);
        display: flex; align-items: center; justify-content: center;
        font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
      }
      #sg-card {
        background: #fff; border-radius: 16px; padding: 40px 36px;
        width: 100%; max-width: 420px; margin: 16px;
        box-shadow: 0 24px 80px rgba(0, 0, 0, 0.45);
      }
      #sg-logo {
        display: flex; align-items: center; gap: 10px; margin-bottom: 28px;
      }
      #sg-logo svg { color: #267FB5; flex-shrink: 0; }
      #sg-logo-name {
        font-size: 15px; font-weight: 700; color: #111111; letter-spacing: -0.3px;
      }
      #sg-title {
        font-size: 22px; font-weight: 700; color: #111111; margin: 0 0 8px;
      }
      #sg-subtitle {
        font-size: 14px; color: #64748B; margin: 0 0 28px; line-height: 1.55;
      }
      #sg-form { display: flex; flex-direction: column; gap: 14px; }
      .sg-field { display: flex; flex-direction: column; gap: 5px; }
      .sg-label { font-size: 13px; font-weight: 600; color: #334155; }
      .sg-input {
        padding: 11px 14px; border: 1.5px solid #E2E8F0;
        border-radius: 8px; font-size: 14px; color: #111111;
        background: #F8FAFC; outline: none;
        transition: border-color 0.15s, background 0.15s;
        width: 100%; box-sizing: border-box;
      }
      .sg-input:focus { border-color: #267FB5; background: #fff; }
      #sg-error {
        font-size: 13px; color: #dc2626;
        background: #fef2f2; border: 1px solid #fca5a5;
        border-radius: 6px; padding: 9px 12px;
        display: none; margin-top: 2px;
      }
      #sg-btn {
        width: 100%; padding: 12px; margin-top: 4px;
        background: #267FB5; color: #fff;
        border: none; border-radius: 8px;
        font-size: 15px; font-weight: 600; cursor: pointer;
        transition: background 0.15s, opacity 0.15s;
        letter-spacing: -0.2px;
      }
      #sg-btn:hover:not(:disabled) { background: #1A5A82; }
      #sg-btn:disabled { opacity: 0.6; cursor: not-allowed; }
      #sg-footer {
        text-align: center; font-size: 12px; color: #94A3B8;
        margin-top: 24px; line-height: 1.5;
      }
    `;
    document.head.appendChild(style);
  }

  function showOverlay(message) {
    injectStyles();

    const safeMsg = message
      ? message.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      : 'We\'re making some updates and will be back shortly. We appreciate your patience.';

    const overlay = document.createElement('div');
    overlay.id = 'sg-overlay';
    overlay.innerHTML = `
      <div id="sg-card">
        <div id="sg-logo">
          <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M6 9V2h12v7"/>
            <path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/>
            <rect x="6" y="14" width="12" height="8"/>
          </svg>
          <span id="sg-logo-name">InkCartridges.co.nz</span>
        </div>
        <h1 id="sg-title">We'll be back soon</h1>
        <p id="sg-subtitle">${safeMsg}</p>
        <form id="sg-form" novalidate>
          <div class="sg-field">
            <label class="sg-label" for="sg-email">Email address</label>
            <input class="sg-input" id="sg-email" type="email" placeholder="admin@example.com" autocomplete="email" required>
          </div>
          <div class="sg-field">
            <label class="sg-label" for="sg-password">Password</label>
            <input class="sg-input" id="sg-password" type="password" placeholder="&bull;&bull;&bull;&bull;&bull;&bull;&bull;&bull;" autocomplete="current-password" required>
          </div>
          <div id="sg-error" role="alert"></div>
          <button type="submit" id="sg-btn">Sign in</button>
        </form>
        <p id="sg-footer">InkCartridges.co.nz &mdash; Staff sign in</p>
      </div>
    `;
    document.body.appendChild(overlay);

    const form = overlay.querySelector('#sg-form');
    const errorEl = overlay.querySelector('#sg-error');
    const btn = overlay.querySelector('#sg-btn');
    const emailInput = overlay.querySelector('#sg-email');

    emailInput.focus();

    function setError(msg) {
      errorEl.textContent = msg;
      errorEl.style.display = msg ? 'block' : 'none';
    }

    function setLoading(loading) {
      btn.disabled = loading;
      btn.textContent = loading ? 'Signing in…' : 'Sign in';
    }

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const email = emailInput.value.trim();
      const password = overlay.querySelector('#sg-password').value;

      if (!email || !password) {
        setError('Please enter your email and password.');
        return;
      }

      setLoading(true);
      setError('');

      try {
        const sb = initClient();
        if (!sb) {
          setError('Authentication unavailable. Please reload the page.');
          setLoading(false);
          return;
        }

        const { data, error } = await sb.auth.signInWithPassword({ email, password });
        if (error) {
          setError(error.message || 'Sign-in failed. Please check your email and password.');
          setLoading(false);
          return;
        }

        btn.textContent = 'Verifying access…';
        const ok = await isAdminSession(data.session);
        if (!ok) {
          await sb.auth.signOut();
          setError('Access denied — this account does not have admin permissions. If you believe this is an error, try again in a moment.');
          setLoading(false);
          return;
        }

        overlay.remove();
      } catch {
        setError('Something went wrong. Please try again.');
        setLoading(false);
      }
    });
  }

  // ── Holiday closure (owner 2026-12-09) ─────────────────────────────────────
  // The admin Settings → Holiday Closure tab stores notice_from / closes_at /
  // reopens_at and two messages; GET /api/site/lock returns them as `closure`
  // with the BACKEND's phase ('scheduled' | 'notice' | 'closed'), so a wrong
  // shopper clock never opens or closes the shop. 'notice' fills the value
  // strip (height already reserved: no layout shift); 'closed' covers the page.
  // `?holiday-preview=notice|closed` shows either look on demand (cosmetic,
  // for the owner to check before the day) using the saved dates, or this
  // year's dates when none are saved.
  // Several closed periods (owner 2026-12-21: open Tue 29 – 12pm Thu 31 Dec):
  // `closure.periods` lists them all; closes_at / reopens_at are the CURRENT
  // (or next) period's, so the notice and "Back ..." always name the next
  // change. The strip links to /holiday-hours, which lists every day
  // (holidayDays) from the same backend answer; the closed page lists it too.
  const NZ = 'Pacific/Auckland';
  const PREVIEW_DEFAULTS = {
    closes_at: '2026-12-22T23:00:00Z',  // 12:00pm Wed 23 Dec 2026 NZDT
    reopens_at: '2026-12-28T11:01:00Z', // 12:01am Tue 29 Dec 2026 NZDT
    periods: [
      { closes_at: '2026-12-22T23:00:00Z', reopens_at: '2026-12-28T11:01:00Z' },
      { closes_at: '2026-12-30T23:00:00Z', reopens_at: '2027-01-04T11:01:00Z' }, // 12pm Thu 31 Dec → 12:01am Tue 5 Jan
    ],
    notice_message: null,
    closed_message: null,
  };

  function nzFormat(iso, opts) {
    return new Intl.DateTimeFormat('en-NZ', Object.assign({ timeZone: NZ }, opts)).format(new Date(iso));
  }
  // "12pm", "12:01am"
  function nzTime(iso) {
    return nzFormat(iso, { hour: 'numeric', minute: '2-digit', hour12: true })
      .replace(':00', '').replace(/\s/g, '').toLowerCase();
  }
  // "Wed 23 Dec"
  function nzShortDay(iso) {
    return nzFormat(iso, { weekday: 'short', day: 'numeric', month: 'short' }).replace(',', '');
  }
  // "Tuesday 5 January 2027"
  function nzLongDay(iso) {
    return nzFormat(iso, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).replace(',', '');
  }

  function holidayNoticeText(c) {
    const custom = typeof c.notice_message === 'string' && c.notice_message.trim();
    if (custom) return { long: custom, short: custom };
    return {
      long: `Holiday hours: last orders ${nzTime(c.closes_at)} ${nzShortDay(c.closes_at)}, back ${nzShortDay(c.reopens_at)}.`,
      short: `Last orders ${nzTime(c.closes_at)} ${nzShortDay(c.closes_at)}`,
    };
  }

  // "2026-12-23": NZ calendar day, sortable as a string.
  function nzKey(ms) {
    return new Intl.DateTimeFormat('en-CA', { timeZone: NZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));
  }
  // Closed periods → one row per run of days with the same hours, from the
  // first closing day to the last reopening day:
  //   [{ days: 'Thu 24 Dec – Mon 28 Dec', hours: 'Closed', closed: true }, ...]
  // A reopening at 12:01am counts as a full open day.
  function holidayDays(periods) {
    const ps = (periods || []).map((p) => [Date.parse(p.closes_at), Date.parse(p.reopens_at)])
      .filter(([c, r]) => c < r).sort((a, b) => a[0] - b[0]);
    if (!ps.length) return [];
    const last = nzKey(ps[ps.length - 1][1]);
    const days = new Map();
    for (let t = ps[0][0]; nzKey(t) <= last; t += 6 * 3600e3) if (!days.has(nzKey(t))) days.set(nzKey(t), t);
    const rows = [];
    for (const [k, t] of days) {
      const closes = ps.find(([c]) => nzKey(c) === k);
      const reopens = ps.find(([, r]) => nzKey(r) === k);
      const from = reopens && !['12am', '12:01am'].includes(nzTime(reopens[1])) ? nzTime(reopens[1]) : null;
      const until = closes ? nzTime(closes[0]) : null;
      let hours;
      if (ps.some(([c, r]) => nzKey(c) < k && nzKey(r) > k)) hours = 'Closed';
      else if (k === last && !until) hours = from ? `Open from ${from}, normal hours` : 'Open, normal hours';
      else hours = from && until ? `Open ${from} – ${until}` : until ? `Open until ${until}` : from ? `Open from ${from}` : 'Open';
      const prev = rows[rows.length - 1];
      if (prev && prev.hours === hours) prev.to = t;
      else rows.push({ from: t, to: t, hours });
    }
    return rows.map((r) => ({
      days: nzKey(r.from) === nzKey(r.to) ? nzShortDay(r.from) : `${nzShortDay(r.from)} – ${nzShortDay(r.to)}`,
      hours: r.hours,
      closed: r.hours === 'Closed',
    }));
  }
  function renderHolidayDays(ul, closure) {
    ul.replaceChildren(...holidayDays(closure.periods || [closure]).map((r) => {
      const li = document.createElement('li');
      if (r.closed) li.className = 'is-closed';
      const d = document.createElement('span');
      d.className = 'hh-days';
      d.textContent = r.days;
      const h = document.createElement('span');
      h.className = 'hh-hours';
      h.textContent = r.hours;
      li.append(d, h);
      return li;
    }));
  }

  // /holiday-hours: the list, or say plainly why there is none.
  function showHolidayPage(host, lock, closure) {
    const status = host.querySelector('[data-hh-status]');
    const ul = host.querySelector('[data-hh-list]');
    if (!status || !ul) return;
    if (closure) {
      renderHolidayDays(ul, closure);
      status.textContent = closure.phase === 'closed'
        ? `We are closed right now. We are back ${nzLongDay(closure.reopens_at)}.`
        : `Last orders before the next break: ${nzTime(closure.closes_at)} ${nzLongDay(closure.closes_at)}.`;
    } else {
      status.textContent = lock
        ? 'No holiday closures are scheduled. We are open as normal.'
        : "We could not load our holiday hours just now. Please refresh the page, or contact us.";
    }
  }

  function showHolidayNotice(c) {
    const strip = document.getElementById('value-strip');
    const list = document.getElementById('value-strip-list');
    if (!strip || !list) return; // checkout/payment/confirmation carry no strip
    // ValueProps.renderStrip checks this flag and leaves the strip alone.
    strip.dataset.holiday = '1';
    strip.setAttribute('aria-label', 'Holiday hours');
    const t = holidayNoticeText(c);
    const li = document.createElement('li');
    li.className = 'value-strip__item';
    // The whole line is the link to the day-by-day page.
    const a = document.createElement('a');
    a.className = 'sg-hs-link';
    a.href = '/holiday-hours';
    const cta = document.createElement('span');
    cta.className = 'sg-hs-cta';
    cta.textContent = 'See holiday hours';
    const long = document.createElement('span');
    long.className = 'value-strip__long';
    long.textContent = t.long;
    const short = document.createElement('span');
    short.className = 'value-strip__short';
    short.textContent = t.short;
    // Decoration only: white reindeer + bells on a red, lightly snowy strip.
    const deco = (cls, svg) => {
      const s = document.createElement('span');
      s.className = `sg-hs-deco ${cls}`;
      s.setAttribute('aria-hidden', 'true');
      s.innerHTML = svg;
      return s;
    };
    a.append(deco('sg-hs-deer', REINDEER_SVG + REINDEER_SVG), long, short, cta, deco('sg-hs-bells', BELLS_SVG));
    li.append(a);
    list.replaceChildren(li);
    injectHolidayStripStyles();
    strip.classList.add('sg-holiday-strip');
    strip.hidden = false;
    // Not dismissible: a closure notice is short-lived, and the strip's close
    // button would also hide the value strip for good.
    const close = document.getElementById('value-strip-close');
    if (close) close.hidden = true;
  }

  // Leaping reindeer, facing right (drawn in currentColor).
  const REINDEER_SVG = `<svg class="sg-hs-reindeer" viewBox="0 0 40 28" focusable="false"><g fill="currentColor" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round">
    <ellipse cx="18" cy="15" rx="9" ry="4.2" stroke="none"/>
    <path d="M24.5 13.5 L29 7.5" stroke-width="4" fill="none"/>
    <ellipse cx="31" cy="7" rx="3.4" ry="2.4" stroke="none"/>
    <ellipse cx="34.2" cy="8" rx="2" ry="1.4" stroke="none"/>
    <path d="M29.6 5.2 L27.4 3.6" stroke-width="1.6" fill="none"/>
    <path d="M30.6 5 L29.6 0.8 M30 2.8 L27.6 1.6 M31.8 5 L33.4 1 M32.6 3 L35 2.2" stroke-width="1.1" fill="none"/>
    <path d="M24 17.5 L29.5 20.5 M22.5 18.5 L27 24 M12.5 17.5 L6.5 20.5 M14 18.6 L9.5 24.5" stroke-width="2" fill="none"/>
    <path d="M9.6 13 L7 11" stroke-width="2.2" fill="none"/>
  </g></svg>`;

  // Two crossed bells with a bow.
  const BELL = (dx, rot) => `<g transform="translate(${dx} 0) rotate(${rot} 12 4)"><path d="M12 4 C8.6 4 6.6 6.6 6.6 10 V13.4 L4.8 16.4 H19.2 L17.4 13.4 V10 C17.4 6.6 15.4 4 12 4Z" fill="currentColor"/><circle cx="12" cy="18.2" r="1.8" fill="currentColor"/></g>`;
  const BELLS_SVG = `<svg class="sg-hs-bell" viewBox="-8 0 40 24" focusable="false">${BELL(-5, 20)}${BELL(5, -20)}
    <path d="M12 4 C9 1 7 1.4 7.4 3.4 C7.8 5 10.4 4.6 12 4 C13.6 4.6 16.2 5 16.6 3.4 C17 1.4 15 1 12 4Z" fill="#F4C430"/>
    <circle cx="12" cy="4" r="1.3" fill="#F4C430"/></svg>`;

  function injectHolidayStripStyles() {
    if (document.getElementById('sg-holiday-strip-styles')) return;
    const style = document.createElement('style');
    style.id = 'sg-holiday-strip-styles';
    // Same 32px height as the plain strip: the space is reserved before JS
    // runs, so the festive look shifts nothing.
    style.textContent = `
      .value-strip.sg-holiday-strip {
        color: #fff; font-weight: 600;
        background-color: #A3122E;
        background-image:
          radial-gradient(circle at 20% 30%, rgba(255,255,255,.55) 0 1px, transparent 1.6px),
          radial-gradient(circle at 70% 75%, rgba(255,255,255,.4) 0 1px, transparent 1.6px),
          radial-gradient(circle at 45% 55%, rgba(255,255,255,.25) 0 1.4px, transparent 2px),
          linear-gradient(90deg, #8C0F27, #B8173A 50%, #8C0F27);
        background-size: 46px 32px, 31px 32px, 67px 32px, 100% 100%;
        box-shadow: inset 0 2px 0 rgba(255,255,255,.18), inset 0 -2px 0 rgba(0,0,0,.12);
      }
      .sg-holiday-strip .value-strip__item { display: inline-flex; align-items: center; gap: 14px; }
      .sg-holiday-strip .sg-hs-link { display: inline-flex; align-items: center; gap: 14px; color: inherit; text-decoration: none; }
      .sg-holiday-strip .sg-hs-cta {
        border: 1.5px solid currentColor; border-radius: 999px; padding: 1px 10px;
        font-weight: 700; line-height: 1.4; white-space: nowrap;
      }
      .sg-holiday-strip .sg-hs-link:hover .sg-hs-cta, .sg-holiday-strip .sg-hs-link:focus-visible .sg-hs-cta { background: #fff; color: #B91C1C; }
      .sg-hs-deco { display: inline-flex; align-items: center; gap: 2px; color: #fff; flex: 0 0 auto; }
      .sg-hs-reindeer { width: 33px; height: 23px; }
      .sg-hs-reindeer + .sg-hs-reindeer { width: 24px; height: 17px; opacity: .8; margin-top: 4px; }
      .sg-hs-bell { width: 38px; height: 23px; transform-origin: 50% 0; animation: sg-hs-ring 2.4s ease-in-out infinite; }
      @keyframes sg-hs-ring { 0%, 70%, 100% { transform: rotate(0); } 78% { transform: rotate(9deg); } 86% { transform: rotate(-7deg); } 93% { transform: rotate(3deg); } }
      @media (prefers-reduced-motion: reduce) { .sg-hs-bell { animation: none; } }
      @media (max-width: 767.98px) {
        .sg-holiday-strip .value-strip__list { justify-content: center; }
        .sg-holiday-strip .value-strip__item, .sg-holiday-strip .sg-hs-link { gap: 8px; }
        .sg-hs-reindeer + .sg-hs-reindeer { display: none; }
      }
      @media (max-width: 419.98px) { .sg-hs-deer { display: none; } }
      @media (max-width: 359.98px) { .sg-hs-bells { display: none; } .value-strip.sg-holiday-strip { font-size: 0.75rem; } }
    `;
    document.head.appendChild(style);
  }

  // Ink-colour baubles (brand cyan, magenta, yellow, black) — [x, drop, radius, colour]
  const BAUBLES = [[70, 92, 30, '#267FB5'], [190, 138, 38, '#C71F6E'], [310, 72, 28, '#F4C430'], [430, 120, 34, '#2A2A2A'], [530, 84, 24, '#267FB5']];

  function baublesSvg() {
    const parts = BAUBLES.map(([x, y, r, fill], i) => `
      <g class="sg-bauble" style="transform-origin:${x}px 0;animation-delay:-${i * 0.7}s">
        <line x1="${x}" y1="0" x2="${x}" y2="${y - r - 8}" stroke="#94A3B8" stroke-width="1.5"/>
        <rect x="${x - 7}" y="${y - r - 10}" width="14" height="10" rx="2" fill="#CBD5E1"/>
        <circle cx="${x}" cy="${y}" r="${r}" fill="${fill}"/>
        <path d="M${x - r} ${y} Q${x} ${y + r * 0.45} ${x + r} ${y}" stroke="#fff" stroke-opacity="0.35" stroke-width="3" fill="none"/>
        <ellipse cx="${x - r * 0.35}" cy="${y - r * 0.4}" rx="${r * 0.22}" ry="${r * 0.13}" fill="#fff" fill-opacity="0.55" transform="rotate(-30 ${x - r * 0.35} ${y - r * 0.4})"/>
      </g>`).join('');
    return `<svg class="sg-h-baubles" viewBox="0 0 600 180" aria-hidden="true" focusable="false">${parts}</svg>`;
  }

  function injectHolidayStyles() {
    if (document.getElementById('sg-holiday-styles')) return;
    const style = document.createElement('style');
    style.id = 'sg-holiday-styles';
    style.textContent = `
      #sg-holiday {
        position: fixed; inset: 0; z-index: 999998; overflow: auto;
        background: radial-gradient(ellipse at 50% 0%, #EAF3FA 0%, #FBF8F3 55%, #F6EFE6 100%);
        color: #111111; text-align: center;
        display: flex; flex-direction: column; align-items: center; justify-content: safe center;
        padding: 0 20px 40px; box-sizing: border-box;
        font-family: 'Plus Jakarta Sans', 'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
      }
      #sg-holiday .sg-h-baubles { width: min(600px, 100%); height: auto; flex-shrink: 0; }
      #sg-holiday .sg-bauble { animation: sg-sway 3.6s ease-in-out infinite alternate; }
      @keyframes sg-sway { from { transform: rotate(-3deg); } to { transform: rotate(3deg); } }
      #sg-holiday .sg-h-drop {
        position: absolute; top: -12px; width: 7px; height: 10px; border-radius: 50% 50% 50% 50% / 60% 60% 40% 40%;
        opacity: 0.5; animation: sg-fall linear infinite; pointer-events: none;
      }
      @keyframes sg-fall { to { transform: translateY(110vh); } }
      @media (prefers-reduced-motion: reduce) {
        #sg-holiday .sg-bauble, #sg-holiday .sg-h-drop { animation: none; }
        #sg-holiday .sg-h-drop { display: none; }
      }
      #sg-holiday .sg-h-body { position: relative; max-width: 560px; }
      #sg-holiday .sg-h-brand {
        font-size: 14px; font-weight: 700; letter-spacing: 0.02em; color: #1A5A82; margin: 8px 0 14px;
      }
      #sg-holiday h1 {
        font-size: clamp(30px, 6vw, 46px); line-height: 1.1; letter-spacing: -0.02em;
        font-weight: 800; margin: 0 0 14px; outline: none; color: #111111;
      }
      #sg-holiday .sg-h-msg { font-size: 17px; line-height: 1.6; color: #334155; margin: 0 0 24px; }
      #sg-holiday .sg-h-days { list-style: none; margin: 0 auto 24px; padding: 0; max-width: 420px; text-align: left; font-size: 15px; }
      #sg-holiday .sg-h-days li { display: flex; justify-content: space-between; gap: 16px; padding: 6px 0; border-bottom: 1px solid #E2E8F0; }
      #sg-holiday .sg-h-days .hh-days { font-weight: 600; }
      #sg-holiday .sg-h-days li.is-closed .hh-hours { color: #B91C1C; }
      #sg-holiday .sg-h-back {
        display: inline-block; padding: 12px 22px; border-radius: 999px;
        background: #111111; color: #fff; font-size: 16px; font-weight: 700;
      }
      #sg-holiday .sg-h-back span { color: #F4C430; }
      #sg-holiday .sg-h-wish { font-size: 15px; color: #64748B; margin: 22px 0 0; }
      #sg-holiday .sg-h-staff {
        margin-top: 28px; background: none; border: 0; padding: 8px; cursor: pointer;
        font: inherit; font-size: 12px; color: #94A3B8; text-decoration: underline;
      }
    `;
    document.head.appendChild(style);
  }

  function showHolidayClosed(c) {
    injectHolidayStyles();
    const custom = typeof c.closed_message === 'string' && c.closed_message.trim();
    const msg = custom || 'We’re taking a holiday break, so the shop is closed and orders are paused. Here are our holiday hours. Thank you for shopping with us this year.';
    const el = document.createElement('div');
    el.id = 'sg-holiday';
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-modal', 'true');
    el.setAttribute('aria-labelledby', 'sg-h-title');
    // Keep "closed" out of Google's result snippets while the page is covered.
    el.setAttribute('data-nosnippet', '');
    const colours = ['#267FB5', '#C71F6E', '#F4C430', '#94A3B8'];
    let drops = '';
    for (let i = 0; i < 18; i++) {
      drops += `<i class="sg-h-drop" style="left:${(i * 37 + 11) % 100}%;background:${colours[i % 4]};animation-duration:${9 + (i * 7) % 8}s;animation-delay:-${(i * 13) % 11}s"></i>`;
    }
    el.innerHTML = `
      ${drops}
      ${baublesSvg()}
      <div class="sg-h-body">
        <p class="sg-h-brand">InkCartridges.co.nz</p>
        <h1 id="sg-h-title" tabindex="-1">Closed for the holidays</h1>
        <p class="sg-h-msg"></p>
        <ul class="sg-h-days" aria-label="Holiday hours"></ul>
        <p class="sg-h-back">Back <span></span></p>
        <p class="sg-h-wish">Merry Christmas and a happy New Year from all of us.</p>
        <button type="button" class="sg-h-staff">Staff sign in</button>
      </div>
    `;
    el.querySelector('.sg-h-msg').textContent = msg;
    renderHolidayDays(el.querySelector('.sg-h-days'), c);
    el.querySelector('.sg-h-back span').textContent = nzLongDay(c.reopens_at);
    el.querySelector('.sg-h-staff').addEventListener('click', () => {
      el.remove();
      document.documentElement.style.overflow = '';
      showOverlay('Staff only: sign in to use the site while the shop is closed.');
    });
    document.body.appendChild(el);
    document.documentElement.style.overflow = 'hidden';
    el.querySelector('#sg-h-title').focus();
    return el;
  }

  async function run() {
    const path = location.pathname;
    if (path.startsWith('/admin')) return;

    // Lock first: on an unlocked site (every normal page view) supabase-js is
    // never touched here. Without supabase-js the admin check cannot run, and
    // that has always meant open.
    const lock = await getLockStatus();

    const preview = new URLSearchParams(location.search).get('holiday-preview');
    const isPreview = preview === 'notice' || preview === 'closed';
    const closure = isPreview
      ? Object.assign({}, PREVIEW_DEFAULTS, lock && lock.closure, { phase: preview })
      : (lock && lock.closure);
    if (closure && closure.phase === 'notice') showHolidayNotice(closure);
    const hoursPage = document.getElementById('holiday-hours');
    if (hoursPage) showHolidayPage(hoursPage, lock, closure);

    // The site lock (maintenance) wins over the holiday page.
    if (!lock?.enabled && closure && closure.phase === 'closed') {
      // Cover the page first, THEN look for an admin: a shopper never sees
      // the shop flash up while the admin check runs.
      const cover = showHolidayClosed(closure);
      if (isPreview) return;
      if (!window.supabase?.createClient && window.Auth && typeof window.Auth._loadSdk === 'function') {
        try { await window.Auth._loadSdk(); } catch { /* stays covered */ }
      }
      const sb = window.supabase?.createClient ? initClient() : null;
      if (sb) {
        const { data: { session } } = await sb.auth.getSession();
        if (await isAdminSession(session)) {
          cover.remove();
          document.documentElement.style.overflow = '';
        }
      }
      return;
    }
    if (!lock?.enabled) return;

    // Browsing pages no longer ship the SDK tag (mobile-speed fix 4): load it
    // here, only on a LOCKED site, through Auth's one pinned loader. A load
    // failure keeps the old meaning of "no SDK": open.
    if (!window.supabase?.createClient && window.Auth && typeof window.Auth._loadSdk === 'function') {
      try { await window.Auth._loadSdk(); } catch { /* open, as before */ }
    }
    if (!window.supabase?.createClient) return;

    const sb = initClient();
    if (sb) {
      const { data: { session } } = await sb.auth.getSession();
      if (await isAdminSession(session)) return;
    }

    showOverlay(lock.message || '');
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', run);
  } else {
    run();
  }
})();
