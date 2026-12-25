/**
 * Holiday Shipping — owner-only (Settings → Holiday Shipping). Was "Holiday
 * Closure" (2026-12-09); since owner 2026-12-25 the shop ALWAYS takes orders
 * and this only tells shoppers when their order ships.
 *
 * One `site_settings` row, key `holiday_closure`:
 *   { notice_from, periods: [{ closes_at, reopens_at }, ...], closes_at,
 *     reopens_at, notice_message, closed_message }
 * (ISO UTC instants; messages null = default wording). `periods` are the
 * breaks: no order ships inside one. The top-level closes_at / reopens_at are
 * the OVERALL span, for a backend that predates `periods`. Written straight to
 * Supabase like site-lock.js. The BACKEND turns it into a phase for shoppers
 * (GET /api/site/lock → `closure`); js/site-guard.js renders it as a line
 * under the header linking to /holiday-hours, and a line on checkout:
 *   notice  — shipping now, a break is coming (notice_message)
 *   closed  — inside a break: orders are taken and ship later (closed_message)
 * The status shown here is this browser's reading of the same rules, for
 * display only.
 */
import { FilterState, esc } from '../app.js';
import { Toast } from '../components/toast.js';

const KEY = 'holiday_closure';
const NZ = 'Pacific/Auckland';
// This year's breaks (owner 2026-12-09, 2026-12-21): notice from 10 Dec; no
// shipping 12:00pm Wed 23 Dec to 12:01am Tue 29 Dec, and 12:00pm Thu
// 31 Dec to 12:01am Tue 5 Jan 2027 (NZDT, UTC+13).
const DEFAULTS = {
  notice_from: '2026-12-09T11:00:00Z',
  periods: [
    { closes_at: '2026-12-22T23:00:00Z', reopens_at: '2026-12-28T11:01:00Z' },
    { closes_at: '2026-12-30T23:00:00Z', reopens_at: '2027-01-04T11:01:00Z' },
  ],
  notice_message: null,
  closed_message: null,
};

let _container = null;
let _saved = null; // the stored row value, or null when nothing is scheduled
let _draft = null; // form values kept across add/remove-period re-renders

function getSb() {
  return (typeof Auth !== 'undefined' && Auth.supabase) ? Auth.supabase : null;
}

// ISO instant ⇄ <input type="datetime-local"> value, in THIS browser's zone.
export function toLocalInput(iso) {
  const d = new Date(iso);
  if (isNaN(d)) return '';
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}
export function fromLocalInput(v) {
  const d = new Date(v);
  return v && !isNaN(d) ? d.toISOString() : null;
}

// A row without `periods` (saved before 2026-12-21) is one period.
export function periodsOf(c) {
  if (!c) return [];
  return Array.isArray(c.periods) && c.periods.length ? c.periods : [{ closes_at: c.closes_at, reopens_at: c.reopens_at }];
}

// Same rules as the backend's closureState: [notice_from, first close) notice,
// inside a period closed, between periods notice (open again), after the last
// period over. A broken or overlapping period means nothing is shown.
export function phaseAt(c, now = Date.now()) {
  if (!c) return 'none';
  const ps = periodsOf(c).map((p) => [Date.parse(p.closes_at), Date.parse(p.reopens_at)]).sort((a, b) => a[0] - b[0]);
  if (!ps.length || ps.some(([cl, r], i) => isNaN(cl) || isNaN(r) || r <= cl || (i > 0 && cl < ps[i - 1][1]))) return 'none';
  const i = ps.findIndex(([, r]) => now < r);
  if (i === -1) return 'ended';
  if (now >= ps[i][0]) return 'closed';
  const n = Date.parse(c.notice_from);
  if (i > 0 || (!isNaN(n) && now >= n)) return 'notice';
  return 'scheduled';
}

export function validate(c) {
  const ps = periodsOf(c);
  if (!ps.length) return 'Add at least one break.';
  for (let i = 0; i < ps.length; i++) {
    const p = ps[i], n = ps.length > 1 ? `Break ${i + 1}: ` : '';
    if (!p.closes_at || !p.reopens_at) return `${n}Set both "Last shipping cutoff" and "Shipping starts again".`;
    if (Date.parse(p.reopens_at) <= Date.parse(p.closes_at)) return `${n}"Shipping starts again" must be after "Last shipping cutoff".`;
    if (i > 0 && Date.parse(p.closes_at) < Date.parse(ps[i - 1].reopens_at)) return `${n}it must start after break ${i} ends (put them in date order).`;
  }
  if (c.notice_from && Date.parse(c.notice_from) > Date.parse(ps[0].closes_at)) return '"Show notice from" must be on or before the first "Last shipping cutoff".';
  return null;
}

function nz(iso) {
  return iso ? new Intl.DateTimeFormat('en-NZ', {
    timeZone: NZ, weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true,
  }).format(new Date(iso)) : '—';
}

const STATUS = {
  none:      ['Not scheduled', '#f1f5f9', '#475569', 'Orders ship as normal. Nothing is shown to shoppers.'],
  scheduled: ['Scheduled', '#eff6ff', '#1d4ed8', 'Orders ship as normal. The notice starts showing at the "Show notice from" time.'],
  notice:    ['Notice showing', '#fffbeb', '#b45309', 'Orders ship as normal. Shoppers see the next cutoff under the header, linking to the /holiday-hours page.'],
  closed:    ['On a break', '#fffbeb', '#b45309', 'Shoppers can still order. The line under the header tells them the day their order ships.'],
  ended:     ['Ended', '#f0fdf4', '#16a34a', 'The holidays are over and orders ship as normal. You can turn it off or schedule the next one.'],
};

async function load() {
  _container.innerHTML = `<div class="admin-loading__spinner" style="margin:40px auto"></div>`;
  const sb = getSb();
  if (!sb) { renderError('Not signed in. Please reload the page.'); return; }
  const { data, error } = await sb.from('site_settings').select('value').eq('key', KEY).maybeSingle();
  if (!_container) return;
  if (error) { renderError(`Could not read the holiday shipping settings: ${error.message || error}`); return; }
  _saved = data?.value && data.value.closes_at ? data.value : null;
  _draft = null;
  render();
}

function renderError(msg) {
  _container.innerHTML = `<div class="admin-card" style="padding:var(--spacing-md)"><p style="color:var(--color-error,#dc2626);margin:0">${esc(msg)}</p></div>`;
}

function render() {
  if (!_container) return;
  const c = _draft || _saved || DEFAULTS;
  const [label, bg, fg, hint] = STATUS[phaseAt(_saved)];
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const tzWarn = tz !== NZ
    ? `<p style="background:#fef2f2;border:1px solid #fca5a5;color:#b91c1c;border-radius:6px;padding:10px 12px;font-size:13px;margin:0 0 14px">
         This computer's time zone is <strong>${esc(tz)}</strong>, not New Zealand. The times below are read in ${esc(tz)} time. Check the NZ times shown under each field before saving.</p>`
    : '';
  const field = (id, lbl, iso) => `
    <label style="display:flex;flex-direction:column;gap:4px;font-size:13px;font-weight:600">${lbl}
      <input type="datetime-local" id="hc-${id}" class="admin-input" value="${esc(toLocalInput(iso))}">
      <span id="hc-${id}-nz" style="font-weight:400;color:var(--text-secondary);font-size:12px">NZ time: ${esc(nz(iso))}</span>
    </label>`;

  _container.innerHTML = `
    <div class="admin-page-header">
      <h1>Holiday Shipping</h1>
      <p class="admin-page-header__sub">Tell shoppers when their order ships over a holiday. The shop always takes orders. A line under the header names the ship day and links to the Holiday Shipping page, which lists every date. It switches on and off by itself at the times below. Changes reach shoppers within about a minute.</p>
    </div>

    <div class="admin-card" style="padding:var(--spacing-md);margin-bottom:var(--spacing-md);background:${bg};border:1.5px solid ${fg}33">
      <span style="display:inline-block;padding:4px 12px;border-radius:999px;font-size:12px;font-weight:700;letter-spacing:0.05em;color:${fg};border:1.5px solid ${fg}">${esc(label.toUpperCase())}</span>
      <p style="margin:10px 0 0;font-size:13px;color:var(--text-secondary)">${esc(hint)}</p>
      ${_saved ? `<p style="margin:6px 0 0;font-size:13px">Saved: notice from <strong>${esc(nz(_saved.notice_from))}</strong>; ${periodsOf(_saved).map((p) => `no shipping <strong>${esc(nz(p.closes_at))}</strong> until <strong>${esc(nz(p.reopens_at))}</strong>`).join('; ')}.</p>`
               : `<p style="margin:6px 0 0;font-size:13px">Nothing saved yet. The form below is filled with this year's dates. Press Save to schedule them.</p>`}
    </div>

    <div class="admin-card" style="padding:var(--spacing-md)">
      ${tzWarn}
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:16px;margin-bottom:16px">
        ${field('notice', 'Show notice from', c.notice_from)}
      </div>
      <p style="font-size:13px;font-weight:600;margin:0 0 6px">Breaks (no shipping)</p>
      <p style="font-size:12px;color:var(--text-secondary);margin:0 0 10px">Orders placed inside a break ship on the day it ends (or the next weekday). Between breaks, orders ship as normal. Set the cutoff to 12pm on your last shipping day, and the restart to 12:01am on the day you ship again.</p>
      ${periodsOf(c).map((p, i, all) => `
      <div class="hc-period" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:16px;align-items:end;margin-bottom:12px;padding:12px;border:1px solid var(--border-color,#e2e8f0);border-radius:8px">
        ${field(`closes-${i}`, `Last shipping cutoff${all.length > 1 ? ` (break ${i + 1})` : ''}`, p.closes_at)}
        ${field(`reopens-${i}`, 'Shipping starts again', p.reopens_at)}
        ${all.length > 1 ? `<div><button type="button" class="admin-btn admin-btn--sm hc-remove" data-i="${i}">Remove break</button></div>` : ''}
      </div>`).join('')}
      <button type="button" id="hc-add" class="admin-btn admin-btn--sm" style="margin-bottom:16px">+ Add break</button>
      <label style="display:block;font-size:13px;font-weight:600;margin-bottom:12px">Line under the header, before a break
        <textarea id="hc-notice-msg" class="admin-input" rows="2" style="width:100%;box-sizing:border-box;margin-top:4px;font-family:inherit;font-weight:400"
          placeholder="Leave blank for: Order before 12pm Thu 31 Dec, or it ships Tue 5 Jan. (Dates update by themselves.)">${esc(c.notice_message || '')}</textarea>
      </label>
      <label style="display:block;font-size:13px;font-weight:600;margin-bottom:16px">Line under the header, during a break
        <textarea id="hc-closed-msg" class="admin-input" rows="2" style="width:100%;box-sizing:border-box;margin-top:4px;font-family:inherit;font-weight:400"
          placeholder="Leave blank for: We are open for orders. Order now and it ships Tue 29 Dec. (The date updates by itself.)">${esc(c.closed_message || '')}</textarea>
      </label>
      <p id="hc-error" role="alert" style="display:none;color:#b91c1c;font-size:13px;margin:0 0 12px"></p>
      <div style="display:flex;flex-wrap:wrap;gap:8px">
        <button id="hc-save" class="admin-btn admin-btn--primary admin-btn--sm">Save</button>
        <button id="hc-off" class="admin-btn admin-btn--sm" ${_saved ? '' : 'disabled'}>Turn off</button>
        <a class="admin-btn admin-btn--sm" href="/?holiday-preview=notice" target="_blank" rel="noopener">Preview before a break</a>
        <a class="admin-btn admin-btn--sm" href="/?holiday-preview=closed" target="_blank" rel="noopener">Preview during a break</a>
        <a class="admin-btn admin-btn--sm" href="/holiday-hours" target="_blank" rel="noopener">Open Holiday Shipping page</a>
      </div>
      <p style="font-size:12px;color:var(--text-secondary);margin:10px 0 0">Previews use the saved settings (up to a minute after Save).</p>
    </div>
  `;

  const ids = ['notice'];
  periodsOf(c).forEach((_, i) => ids.push(`closes-${i}`, `reopens-${i}`));
  for (const id of ids) {
    const input = _container.querySelector(`#hc-${id}`);
    input.addEventListener('input', () => {
      _container.querySelector(`#hc-${id}-nz`).textContent = `NZ time: ${nz(fromLocalInput(input.value))}`;
    });
  }
  _container.querySelector('#hc-add').addEventListener('click', () => {
    _draft = readForm();
    _draft.periods.push({ closes_at: null, reopens_at: null });
    render();
  });
  _container.querySelectorAll('.hc-remove').forEach((b) => b.addEventListener('click', () => {
    _draft = readForm();
    _draft.periods.splice(Number(b.dataset.i), 1);
    render();
  }));
  _container.querySelector('#hc-save').addEventListener('click', save);
  _container.querySelector('#hc-off').addEventListener('click', turnOff);
}

function readForm() {
  const v = (id) => _container.querySelector(id).value;
  const periods = [..._container.querySelectorAll('.hc-period')].map((_, i) => ({
    closes_at: fromLocalInput(v(`#hc-closes-${i}`)),
    reopens_at: fromLocalInput(v(`#hc-reopens-${i}`)),
  }));
  return {
    notice_from: fromLocalInput(v('#hc-notice')),
    periods,
    // Overall span, for a backend without `periods` (see top of file).
    closes_at: periods[0]?.closes_at || null,
    reopens_at: periods[periods.length - 1]?.reopens_at || null,
    notice_message: v('#hc-notice-msg').trim() || null,
    closed_message: v('#hc-closed-msg').trim() || null,
  };
}

async function save() {
  const value = readForm();
  const err = validate(value);
  const errEl = _container.querySelector('#hc-error');
  errEl.textContent = err || '';
  errEl.style.display = err ? 'block' : 'none';
  if (err) return;
  const sb = getSb();
  if (!sb) { Toast.error('Not signed in. Please reload the page.'); return; }
  const btn = _container.querySelector('#hc-save');
  btn.disabled = true; btn.textContent = 'Saving…';
  const { error } = await sb.from('site_settings').upsert({
    key: KEY,
    value,
    updated_at: new Date().toISOString(),
    updated_by: (typeof Auth !== 'undefined' && Auth.user?.id) ? Auth.user.id : null,
  }, { onConflict: 'key' });
  if (!_container) return;
  if (error) {
    btn.disabled = false; btn.textContent = 'Save';
    Toast.error(`Not saved: ${error.message || error}`);
    return;
  }
  _saved = value;
  _draft = null;
  render();
  Toast.success('Holiday shipping saved. Shoppers see it within about a minute.');
}

async function turnOff() {
  if (!confirm('Turn off holiday shipping? The line under the header stops showing within about a minute.')) return;
  const sb = getSb();
  if (!sb) { Toast.error('Not signed in. Please reload the page.'); return; }
  const { error } = await sb.from('site_settings').delete().eq('key', KEY);
  if (!_container) return;
  if (error) { Toast.error(`Not turned off: ${error.message || error}`); return; }
  _saved = null;
  _draft = null;
  render();
  Toast.success('Holiday shipping turned off. Shoppers see it within about a minute.');
}

export default {
  title: 'Holiday Shipping',
  async init(container) {
    FilterState.showBar(false);
    _container = container;
    await load();
  },
  destroy() {
    _container = null;
  },
};
