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

  // ── Holiday shipping (owner 2026-12-25; was a full closure, 2026-12-09) ────
  // The shop ALWAYS takes orders over the holidays. This only tells shoppers
  // when their order ships. The admin Settings → Holiday Shipping tab stores
  // notice_from and the breaks (`periods`: closes_at / reopens_at); GET
  // /api/site/lock returns them as `closure` with the BACKEND's phase
  // ('scheduled' | 'notice' | 'closed'), so a wrong shopper clock never picks
  // the wrong ship day. 'closed' means "not shipping today", nothing more.
  // closes_at / reopens_at on `closure` are the CURRENT (or next) break's.
  // Both phases fill the value strip (height already reserved: no layout
  // shift), which links to /holiday-hours; checkout carries the same line.
  // `?holiday-preview=notice|closed` shows either look on demand (cosmetic,
  // for the owner). With no dates saved in admin, HOLIDAY_DATES below apply.
  const NZ = 'Pacific/Auckland';
  const HOLIDAY_DATES = {
    closes_at: '2026-12-22T23:00:00Z',  // 12:00pm Wed 23 Dec 2026 NZDT
    reopens_at: '2026-12-28T11:01:00Z', // 12:01am Tue 29 Dec 2026 NZDT
    periods: [
      { closes_at: '2026-12-22T23:00:00Z', reopens_at: '2026-12-28T11:01:00Z' },
      { closes_at: '2026-12-30T23:00:00Z', reopens_at: '2027-01-04T11:01:00Z' }, // 12pm Thu 31 Dec → 12:01am Tue 5 Jan
    ],
    notice_message: null,
    closed_message: null,
  };
  // The dates above, when the backend has none saved; null once they are over.
  // ponytail: uses the shopper clock and ignores a cleared admin row; saving
  // dates in Settings, Holiday Shipping takes over. Delete after 5 Jan 2027.
  function builtInHoliday(now) {
    const p = HOLIDAY_DATES.periods.find((x) => now < Date.parse(x.reopens_at));
    if (!p) return null;
    return Object.assign({}, HOLIDAY_DATES, p, { phase: now >= Date.parse(p.closes_at) ? 'closed' : 'notice' });
  }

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

  // Orders placed before this NZ hour on a shipping day go out that day.
  const SHIP_CUTOFF_HOUR = 12;
  // The cutoff instant on an NZ calendar day. Midnight UTC is 12pm or 1pm in
  // NZ, so step back by the difference (right in summer and winter time).
  function shipCutoff(key) {
    const t = Date.parse(`${key}T00:00:00Z`);
    return t - (Number(nzFormat(t, { hour: '2-digit', hourCycle: 'h23' })) - SHIP_CUTOFF_HOUR) * 3600e3;
  }
  // Every shipping day from now to the end of the last break, as cutoff
  // instants (ms). No clock needed: while not shipping, the list starts at
  // reopens_at; otherwise at the last reopening before closes_at, or at the
  // last shipping day before the first break. Weekends never ship.
  function holidayShipDays(c) {
    const DAY = 24 * 3600e3;
    const ps = (c.periods || [c]).map((p) => [Date.parse(p.closes_at), Date.parse(p.reopens_at)])
      .filter(([a, b]) => a < b).sort((x, y) => x[0] - y[0]);
    if (!ps.length) return [];
    const closes = Date.parse(c.closes_at);
    const cutoffIfShips = (t) => {
      const cut = shipCutoff(nzKey(t));
      const weekend = ['Sat', 'Sun'].includes(nzFormat(cut, { weekday: 'short' }));
      return weekend || ps.some(([a, b]) => cut > a && cut < b) ? null : cut;
    };
    let t;
    if (c.phase === 'closed') t = Date.parse(c.reopens_at);
    else {
      const earlier = ps.filter(([, b]) => b < closes).pop();
      t = earlier ? earlier[1] : closes;
      for (let i = 0; !earlier && i < 7 && !cutoffIfShips(t); i++) t -= DAY;
    }
    const last = nzKey(ps[ps.length - 1][1]);
    const days = [];
    for (let i = 0; i < 60; i++, t += DAY) {
      const cut = cutoffIfShips(t);
      if (cut) days.push(cut);
      if (cut && nzKey(t) >= last) break;
    }
    return days;
  }
  // { by, ships }: order before `by` to ship before the break (null while not
  // shipping), else the order ships on `ships`.
  function holidayNext(c) {
    const days = holidayShipDays(c);
    const closes = Date.parse(c.closes_at);
    const by = c.phase === 'closed' ? null : (days.filter((d) => d <= closes).pop() || null);
    return { by, ships: days.find((d) => !by || d > closes) || Date.parse(c.reopens_at) };
  }
  function holidayNoticeText(c) {
    const saved = c.phase === 'closed' ? c.closed_message : c.notice_message;
    const custom = typeof saved === 'string' && saved.trim();
    if (custom) return { long: custom, short: custom };
    const { by, ships } = holidayNext(c);
    if (!by) return { long: `We are open for orders. Order now and it ships ${nzShortDay(ships)}.`, short: `Orders ship ${nzShortDay(ships)}` };
    return {
      long: `Order before ${nzTime(by)} ${nzShortDay(by)}, or it ships ${nzShortDay(ships)}.`,
      short: `Order by ${nzTime(by)} ${nzShortDay(by)}`,
    };
  }

  // "2026-12-23": NZ calendar day, sortable as a string.
  function nzKey(ms) {
    return new Intl.DateTimeFormat('en-CA', { timeZone: NZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));
  }
  // Closed periods → one row per run of days with the same hours, from the
  // first closing day to the last reopening day:
  //   [{ days: 'Thu 24 Dec – Mon 28 Dec', hours: 'No shipping', closed: true }, ...]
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
      if (ps.some(([c, r]) => nzKey(c) < k && nzKey(r) > k)) hours = 'No shipping';
      else if (k === last && !until) hours = from ? `Shipping from ${from}, then as normal` : 'Shipping as normal';
      else if (['Sat', 'Sun'].includes(nzFormat(t, { weekday: 'short' }))) hours = 'No shipping';
      else hours = from && until ? `Shipping ${from} – ${until}` : until ? `Shipping until ${until}` : from ? `Shipping from ${from}` : 'Shipping';
      const prev = rows[rows.length - 1];
      if (prev && prev.hours === hours) prev.to = t;
      else rows.push({ from: t, to: t, hours });
    }
    return rows.map((r) => ({
      days: nzKey(r.from) === nzKey(r.to) ? nzShortDay(r.from) : `${nzShortDay(r.from)} – ${nzShortDay(r.to)}`,
      hours: r.hours,
      closed: r.hours === 'No shipping',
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

  // Shipping days → table rows [when you order, when it ships]. A gap between
  // two shipping days says both ends, so nobody has to work it out.
  function holidayShipRows(c) {
    const at = (d) => `${nzTime(d)} ${nzShortDay(d)}`;
    const days = holidayShipDays(c);
    const rows = days.map((d, i) => {
      const gap = i && d - days[i - 1] > 36 * 3600e3;
      return [gap ? `After ${at(days[i - 1])}, before ${at(d)}` : `Before ${at(d)}`, nzShortDay(d)];
    });
    if (rows.length) rows.push([`After ${at(days[days.length - 1])}`, 'Back to normal']);
    return rows;
  }

  // /holiday-hours: the ship dates and open days, or say plainly why not.
  function showHolidayPage(host, lock, closure) {
    const status = host.querySelector('[data-hh-status]');
    const details = host.querySelector('[data-hh-details]');
    if (!status || !details) return;
    if (closure) {
      host.querySelector('[data-hh-ships]').replaceChildren(...holidayShipRows(closure).map((cells) => {
        const tr = document.createElement('tr');
        tr.append(...cells.map((text) => {
          const td = document.createElement('td');
          td.textContent = text;
          return td;
        }));
        return tr;
      }));
      renderHolidayDays(host.querySelector('[data-hh-list]'), closure);
      details.hidden = false;
      const { by, ships } = holidayNext(closure);
      status.textContent = by
        ? `We are open for orders. Order before ${nzTime(by)} ${nzLongDay(by)} to avoid the holiday shipping delay. After that, orders ship ${nzLongDay(ships)}.`
        : `We are open for orders. Order now and it ships ${nzLongDay(ships)}.`;
    } else {
      status.textContent = lock
        ? 'No holiday shipping delays. Orders ship as normal.'
        : "We could not load our holiday shipping dates just now. Please refresh the page, or contact us.";
    }
  }

  function showHolidayNotice(c) {
    const t = holidayNoticeText(c);
    // Checkout has no strip: it carries this line in the Delivery section.
    const note = document.getElementById('holiday-ship-note');
    if (note) {
      note.textContent = `Holiday shipping: ${t.long}`;
      note.hidden = false;
    }
    const strip = document.getElementById('value-strip');
    const list = document.getElementById('value-strip-list');
    if (!strip || !list) return; // checkout/payment/confirmation carry no strip
    // ValueProps.renderStrip checks this flag and leaves the strip alone.
    strip.dataset.holiday = '1';
    strip.setAttribute('aria-label', 'Holiday shipping');
    const li = document.createElement('li');
    li.className = 'value-strip__item';
    // The whole line is the link to the holiday hours page.
    const a = document.createElement('a');
    a.className = 'sg-hs-link';
    a.href = '/holiday-hours';
    // layout.css shows __long on wide screens and __short on phones.
    const span = (cls, text) => {
      const s = document.createElement('span');
      s.className = cls;
      s.textContent = text;
      return s;
    };
    const cta = span('sg-hs-cta', '');
    cta.append(span('value-strip__long', 'Press here for shipping dates'), span('value-strip__short', 'Press for dates'));
    // Decoration only: white reindeer + bells on a red, lightly snowy strip.
    const deco = (cls, svg) => {
      const s = document.createElement('span');
      s.className = `sg-hs-deco ${cls}`;
      s.setAttribute('aria-hidden', 'true');
      s.innerHTML = svg;
      return s;
    };
    a.append(deco('sg-hs-deer', REINDEER_SVG + REINDEER_SVG), span('value-strip__long', t.long), span('value-strip__short', t.short), cta, deco('sg-hs-bells', BELLS_SVG));
    li.append(a);
    list.replaceChildren(li);
    injectHolidayStripStyles();
    strip.classList.add('sg-holiday-strip');
    // A failed value-props read may have blanked the strip first (visibility).
    strip.classList.remove('value-strip--idle');
    strip.hidden = false;
    // Not dismissible: a holiday notice is short-lived, and the strip's close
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
      @media (min-width: 768px) and (max-width: 1023.98px) { .sg-hs-deer { display: none; } }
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
      ? Object.assign({}, HOLIDAY_DATES, lock && lock.closure, { phase: preview })
      : ((lock && lock.closure) || builtInHoliday(Date.now()));
    if (closure && (closure.phase === 'notice' || closure.phase === 'closed')) showHolidayNotice(closure);
    const hoursPage = document.getElementById('holiday-hours');
    if (hoursPage) showHolidayPage(hoursPage, lock, closure);

    // Holidays never block the shop: only the maintenance lock does.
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
