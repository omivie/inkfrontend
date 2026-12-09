/**
 * Holiday Closure — owner-only (Settings → Holiday Closure), owner 2026-12-09.
 *
 * One `site_settings` row, key `holiday_closure`:
 *   { notice_from, closes_at, reopens_at, notice_message, closed_message }
 * (ISO UTC instants; messages null = default wording). Written straight to
 * Supabase like site-lock.js. The BACKEND turns it into a phase for shoppers
 * (GET /api/site/lock → `closure`), and refuses new orders while closed
 * (POST /api/orders → 409 STORE_CLOSED). js/site-guard.js renders it:
 *   notice  — a line in the value strip under the header
 *   closed  — a full-page "Closed for the holidays" screen (admins get through)
 * The status shown here is this browser's reading of the same rules, for
 * display only.
 */
import { FilterState, esc } from '../app.js';
import { Toast } from '../components/toast.js';

const KEY = 'holiday_closure';
const NZ = 'Pacific/Auckland';
// This year's closure (owner 2026-12-09): notice from 10 Dec, closed 12:00pm
// Wed 23 Dec 2026 to 12:01am Tue 5 Jan 2027 (NZDT, UTC+13).
const DEFAULTS = {
  notice_from: '2026-12-09T11:00:00Z',
  closes_at: '2026-12-22T23:00:00Z',
  reopens_at: '2027-01-04T11:01:00Z',
  notice_message: null,
  closed_message: null,
};

let _container = null;
let _saved = null; // the stored row value, or null when nothing is scheduled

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

// Same rules as the backend's closureState: [notice_from, closes_at) notice,
// [closes_at, reopens_at) closed.
export function phaseAt(c, now = Date.now()) {
  if (!c) return 'none';
  const n = Date.parse(c.notice_from), cl = Date.parse(c.closes_at), r = Date.parse(c.reopens_at);
  if (isNaN(cl) || isNaN(r)) return 'none';
  if (now >= r) return 'ended';
  if (now >= cl) return 'closed';
  if (!isNaN(n) && now >= n) return 'notice';
  return 'scheduled';
}

export function validate(c) {
  if (!c.closes_at || !c.reopens_at) return 'Set both "Close at" and "Reopen at".';
  if (Date.parse(c.reopens_at) <= Date.parse(c.closes_at)) return '"Reopen at" must be after "Close at".';
  if (c.notice_from && Date.parse(c.notice_from) > Date.parse(c.closes_at)) return '"Show notice from" must be on or before "Close at".';
  return null;
}

function nz(iso) {
  return iso ? new Intl.DateTimeFormat('en-NZ', {
    timeZone: NZ, weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true,
  }).format(new Date(iso)) : '—';
}

const STATUS = {
  none:      ['Not scheduled', '#f1f5f9', '#475569', 'The shop is open as normal. Nothing is shown to shoppers.'],
  scheduled: ['Scheduled', '#eff6ff', '#1d4ed8', 'The shop is open. The notice starts showing at the "Show notice from" time.'],
  notice:    ['Notice showing', '#fffbeb', '#b45309', 'The shop is open. Shoppers see the holiday notice under the header.'],
  closed:    ['Shop closed', '#fef2f2', '#dc2626', 'Shoppers see the "Closed for the holidays" page and cannot order. Signed-in admins can still use the site.'],
  ended:     ['Ended', '#f0fdf4', '#16a34a', 'The closure is over and the shop is open. You can turn it off or schedule the next one.'],
};

async function load() {
  _container.innerHTML = `<div class="admin-loading__spinner" style="margin:40px auto"></div>`;
  const sb = getSb();
  if (!sb) { renderError('Not signed in. Please reload the page.'); return; }
  const { data, error } = await sb.from('site_settings').select('value').eq('key', KEY).maybeSingle();
  if (!_container) return;
  if (error) { renderError(`Could not read the holiday closure settings: ${error.message || error}`); return; }
  _saved = data?.value && data.value.closes_at ? data.value : null;
  render();
}

function renderError(msg) {
  _container.innerHTML = `<div class="admin-card" style="padding:var(--spacing-md)"><p style="color:var(--color-error,#dc2626);margin:0">${esc(msg)}</p></div>`;
}

function render() {
  if (!_container) return;
  const c = _saved || DEFAULTS;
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
      <h1>Holiday Closure</h1>
      <p class="admin-page-header__sub">Close the shop over a holiday. Before closing, shoppers see a notice under the header. While closed, every shop page shows a "Closed for the holidays" page and new orders are refused. It switches on and off by itself at the times below. Changes reach shoppers within about a minute.</p>
    </div>

    <div class="admin-card" style="padding:var(--spacing-md);margin-bottom:var(--spacing-md);background:${bg};border:1.5px solid ${fg}33">
      <span style="display:inline-block;padding:4px 12px;border-radius:999px;font-size:12px;font-weight:700;letter-spacing:0.05em;color:${fg};border:1.5px solid ${fg}">${esc(label.toUpperCase())}</span>
      <p style="margin:10px 0 0;font-size:13px;color:var(--text-secondary)">${esc(hint)}</p>
      ${_saved ? `<p style="margin:6px 0 0;font-size:13px">Saved: notice from <strong>${esc(nz(_saved.notice_from))}</strong>, closed <strong>${esc(nz(_saved.closes_at))}</strong> until <strong>${esc(nz(_saved.reopens_at))}</strong>.</p>`
               : `<p style="margin:6px 0 0;font-size:13px">Nothing saved yet. The form below is filled with this year's dates. Press Save to schedule them.</p>`}
    </div>

    <div class="admin-card" style="padding:var(--spacing-md)">
      ${tzWarn}
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:16px;margin-bottom:16px">
        ${field('notice', 'Show notice from', c.notice_from)}
        ${field('closes', 'Close at', c.closes_at)}
        ${field('reopens', 'Reopen at', c.reopens_at)}
      </div>
      <label style="display:block;font-size:13px;font-weight:600;margin-bottom:12px">Notice text (before closing)
        <textarea id="hc-notice-msg" class="admin-input" rows="2" style="width:100%;box-sizing:border-box;margin-top:4px;font-family:inherit;font-weight:400"
          placeholder="Leave blank for: Holiday break: last orders 12pm Wed 23 Dec. We reopen Tue 5 Jan.">${esc(c.notice_message || '')}</textarea>
      </label>
      <label style="display:block;font-size:13px;font-weight:600;margin-bottom:16px">Closed page message
        <textarea id="hc-closed-msg" class="admin-input" rows="3" style="width:100%;box-sizing:border-box;margin-top:4px;font-family:inherit;font-weight:400"
          placeholder="Leave blank for: We're taking a break over Christmas and New Year, so the shop is closed and orders are paused. Thank you for shopping with us this year.">${esc(c.closed_message || '')}</textarea>
      </label>
      <p id="hc-error" role="alert" style="display:none;color:#b91c1c;font-size:13px;margin:0 0 12px"></p>
      <div style="display:flex;flex-wrap:wrap;gap:8px">
        <button id="hc-save" class="admin-btn admin-btn--primary admin-btn--sm">Save</button>
        <button id="hc-off" class="admin-btn admin-btn--sm" ${_saved ? '' : 'disabled'}>Turn off</button>
        <a class="admin-btn admin-btn--sm" href="/?holiday-preview=notice" target="_blank" rel="noopener">Preview notice</a>
        <a class="admin-btn admin-btn--sm" href="/?holiday-preview=closed" target="_blank" rel="noopener">Preview closed page</a>
      </div>
      <p style="font-size:12px;color:var(--text-secondary);margin:10px 0 0">Previews use the saved settings (up to a minute after Save). Remember to pause Google Ads and Microsoft Ads while the shop is closed.</p>
    </div>
  `;

  for (const id of ['notice', 'closes', 'reopens']) {
    const input = _container.querySelector(`#hc-${id}`);
    input.addEventListener('input', () => {
      _container.querySelector(`#hc-${id}-nz`).textContent = `NZ time: ${nz(fromLocalInput(input.value))}`;
    });
  }
  _container.querySelector('#hc-save').addEventListener('click', save);
  _container.querySelector('#hc-off').addEventListener('click', turnOff);
}

function readForm() {
  const v = (id) => _container.querySelector(id).value;
  return {
    notice_from: fromLocalInput(v('#hc-notice')),
    closes_at: fromLocalInput(v('#hc-closes')),
    reopens_at: fromLocalInput(v('#hc-reopens')),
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
  render();
  Toast.success('Holiday closure saved. Shoppers see it within about a minute.');
}

async function turnOff() {
  if (!confirm('Turn off the holiday closure? The notice and the closed page stop showing within about a minute.')) return;
  const sb = getSb();
  if (!sb) { Toast.error('Not signed in. Please reload the page.'); return; }
  const { error } = await sb.from('site_settings').delete().eq('key', KEY);
  if (!_container) return;
  if (error) { Toast.error(`Not turned off: ${error.message || error}`); return; }
  _saved = null;
  render();
  Toast.success('Holiday closure turned off. Shoppers see it within about a minute.');
}

export default {
  title: 'Holiday Closure',
  async init(container) {
    FilterState.showBar(false);
    _container = container;
    await load();
  },
  destroy() {
    _container = null;
  },
};
