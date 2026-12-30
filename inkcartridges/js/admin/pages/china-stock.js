/**
 * China stock (ERR-427): work out the break-even of stock we import ourselves,
 * then sell those units first at a lower price ("the first 3 at $5, then $10").
 *
 * Backend: /api/admin/sale-pools (preview / apply / list / end), super_admin.
 * This page is the ONE home of that limited price. Every price here is worked
 * out by the server; the page subtracts two of them and nothing more.
 *
 * How the shipping is shared: each product carries the part of the total paid
 * that matches its part of the goods price. That is the same as one exchange
 * rate for every line (total paid in NZ$ / goods total), so the page sends that
 * rate and no freight.
 *
 * Prepare now, activate later: the order, the chosen sale prices, the ticks and
 * the end date are saved as they are typed, in the browser and in the admin's
 * own account (admin_ui_prefs, readable by that account only). Nothing reaches
 * the shop before Activate.
 *
 * ponytail: one order at a time. Past orders need a backend table; add one when
 * the owner wants a history.
 */
import { AdminAPI, esc } from '../app.js';
import { DataTable } from '../components/table.js';
import { Modal } from '../components/modal.js';
import { Toast } from '../components/toast.js';
import { GST_INCL, GST_EXCL, gstSub } from '../utils/gst-basis.js';

const DRAFT_KEY = 'admin_china_stock_draft'; // this browser
const PREF_KEY = 'chinaStock.draft';         // the admin's account
/** Marks a line whose units are on sale already. It still counts in the total. */
const DONE = '✓';
/** Sent, but the shop has not confirmed it. Never sent again by itself. */
const SENT = '✓?';

let _container = null;
let _table = null;
let _fit = null;
let _lines = [];
let _rows = [];
let _busy = false;
/**
 * The saved order: { text, total, target, prices, off, ends, at, known }.
 * prices / off: SKU in capitals to a typed price / true when unticked by hand.
 * at: the version stamp. saved: the stamp the account holds for sure. known: the
 * account versions this copy was made from or sent itself; any other version
 * there was saved by another device.
 */
let _draft = {};
let _owner = null;  // the admin account this order belongs to
let _replaced = 0;  // how often another device's version took its place
let _sync = Promise.resolve();
let _syncTimer = null;

const money = (n) => (n == null || !Number.isFinite(Number(n)) ? '—' : `$${Number(n).toFixed(2)}`);
const $ = (id) => _container && _container.querySelector(`#${id}`);

const strip = (raw) => raw.replace(/✓\??/, '').trim();

/** The fields of a line without its mark. A pasted row keeps its empty cells. */
function cells(raw) {
  const bare = strip(raw);
  return bare.includes('\t') ? bare.split('\t').map(c => c.trim()) : bare.split(/[\s,;]+/).filter(Boolean);
}

/**
 * "SKU  quantity  price each", one product per line. Tabs (pasted from a
 * spreadsheet), commas and spaces all separate. A quantity or price that is "?"
 * or not there yet puts the line in `missing`; one that is wrong is an error.
 * @returns {{lines:Array<{sku,qty,unit_cost,done,index}>, missing:Array<{sku,what}>, errors:string[]}}
 */
export function parseLines(text) {
  const lines = [];
  const missing = [];
  const errors = [];
  const seen = new Set();
  String(text || '').split('\n').forEach((raw, index) => {
    const done = raw.trim().startsWith(DONE);
    const unsure = raw.trim().startsWith(SENT);
    const parts = cells(raw);
    if (!parts[0]) return;
    // "ABC123 1,250" is 1250 units without a price, not 1 unit at 250.
    // "ABC123,1,250" can mean both, so it is refused too.
    const unclear = /^[^\s,;]+( +\d+,\d[^\t]*$|[\s,;]+\d{1,3},\d{3}(?!\d))/.test(strip(raw));
    const [sku, qtyText, costText] = parts;
    const qty = Number(qtyText);
    const cost = Number(String(costText || '').replace(/^(US)?\$/i, ''));
    const noQty = !qtyText || qtyText === '?';
    const noCost = !costText || costText === '?';
    if (unclear || parts.length > 3 || (!noQty && !(Number.isInteger(qty) && qty >= 1)) || (!noCost && !(cost > 0))) {
      errors.push(`Line ${index + 1}: write the SKU, the quantity and the price each, for example "ABC123 5 2.50". Write ? for one you do not know yet.`);
      return;
    }
    const key = sku.toUpperCase();
    if (seen.has(key)) {
      errors.push(`Line ${index + 1}: ${sku} is there twice. Put it on one line.`);
      return;
    }
    seen.add(key);
    if (noQty || noCost) {
      missing.push({ sku, what: noQty && noCost ? 'quantity and price' : noQty ? 'quantity' : 'price' });
      return;
    }
    lines.push({ sku, qty, unit_cost: cost, done, unsure, index });
  });
  return { lines, missing, errors };
}

/** Goods total in the supplier's currency, and NZ$ paid per unit of it. */
export function costRate(lines, totalPaidNzd) {
  const goods = lines.reduce((sum, l) => sum + l.qty * l.unit_cost, 0);
  return { goods, rate: goods > 0 ? totalPaidNzd / goods : null };
}

const draftKey = () => `${DRAFT_KEY}:${_owner}`;

/** @returns {boolean} false in private mode or when the browser is full */
function storeDraft() {
  try { localStorage.setItem(draftKey(), JSON.stringify(_draft)); return true; } catch (_) { return false; }
}

function loadDraft() {
  try {
    const saved = JSON.parse(localStorage.getItem(draftKey())) || {};
    return saved.text && !saved.at ? { ...saved, at: Date.now() } : saved;
  } catch (_) { return {}; }
}

function say(text, problem) {
  const el = $('cs-saved');
  if (!el) return;
  el.textContent = text;
  el.style.color = problem ? 'var(--danger, #dc2626)' : 'var(--text-muted)';
}

/** Keep a change: in the browser at once, in the account when typing pauses. */
function saveDraft(change) {
  // Always a new stamp, also for two changes in one millisecond.
  // The random part: two devices never make the same stamp.
  _draft = { ..._draft, ...change, at: Math.max(Date.now(), (_draft.at || 0) + 1) + Math.random() };
  storeDraft();
  say('Saving…');
  clearTimeout(_syncTimer);
  _syncTimer = setTimeout(syncDraft, 800);
}

/**
 * Bring this copy and the account copy together. Resolves to 'saved',
 * 'changed' (another device saved the order; its version is on the page now) or
 * 'offline' (kept in this browser only).
 */
function syncDraft() {
  clearTimeout(_syncTimer);
  _sync = _sync.then(() => syncNow()).catch(() => {
    say(loadDraft().at >= (_draft.at || 0) || storeDraft() ? 'Saved in this browser only: your account did not answer. The next change tries again.'
      : 'Not saved: your account did not answer and this browser keeps nothing. Leave this page open and try again.', true);
    return 'offline';
  });
  return _sync;
}

const NOT_KEPT = 'This order was changed on another device. You see that version now. The last change made here was not kept.';

const inTime = (promise) => Promise.race([promise,
  new Promise((_, reject) => { setTimeout(() => reject(new Error('timeout')), 8000); })]);

async function syncNow(again = true) {
  const owner = _owner;
  const stored = await inTime(AdminAPI.fetchUiPrefs());
  // Another admin can sign in with this page open. Their account never gets this order.
  if (!stored || _owner !== owner || AdminAPI._uiPrefsAccountId() !== owner) throw new Error('not signed in');
  const theirs = stored[PREF_KEY];
  const known = _draft.known || [];
  // Every new version has a higher stamp. A lower one than was saved from here is an
  // old order that an admin tab from before an update put back: ours goes over it.
  const old = theirs && theirs.at < (_draft.saved || 0);
  if (theirs && !old && theirs.at !== _draft.at && !known.includes(theirs.at)) {
    const lost = _draft.at && _draft.saved !== _draft.at;
    _draft = { ...theirs, known: [theirs.at], saved: theirs.at };
    _replaced += 1;
    storeDraft();
    fillForm();
    say(lost ? NOT_KEPT : 'Saved in your account.', lost);
    if (lost) Toast.warning(`China stock: ${NOT_KEPT}`);
    return 'changed';
  }
  const { at } = _draft;
  if (at && theirs?.at !== at) {
    // Known before it is sent: the answer can get lost after the save went through.
    // What the account holds now always stays in the list, however many saves fail.
    _draft.known = [...new Set([...(theirs ? [theirs.at] : []), ...[...known, at].slice(-20)])];
    storeDraft();
    const { known: _, saved: _s, ...copy } = _draft;
    // Only over the version checked above.
    if (!await inTime(AdminAPI.setUiPref(PREF_KEY, copy, (now) => now[PREF_KEY]?.at === theirs?.at))) {
      if (again && _owner === owner) return syncNow(false); // look again: another device may have saved
      throw new Error('not saved');
    }
    if (_owner !== owner) throw new Error('not signed in');
  }
  if (at && _draft.saved !== at) { _draft.known = [at]; _draft.saved = at; storeDraft(); }
  if (_draft.at === at) say(at ? 'Saved in your account. You can finish it later, on any device.' : '');
  return 'saved';
}

/** Another tab of this browser typed: go on from its copy, or the next change here would erase it. */
window.addEventListener('storage', (e) => {
  if (!_owner || e.key !== draftKey() || !e.newValue) return;
  const theirs = JSON.parse(e.newValue);
  if (!(theirs.at > (_draft.at || 0))) return;
  _draft = { ...theirs, known: [...(theirs.known || []), theirs.at] };
  _replaced += 1;
  fillForm();
});

/** Put the saved order in the form. Prices on the page belong to the old numbers. */
function fillForm() {
  if (!_container) return;
  $('cs-lines').value = _draft.text || '';
  $('cs-total').value = _draft.total || '';
  $('cs-target').value = _draft.target || '20';
  clearPrices();
}

/** While Activate runs, the lines on the page must stay the lines that are sent. */
function lockLines() {
  if ($('cs-lines')) $('cs-lines').readOnly = _busy;
}

function clearPrices() {
  _rows = [];
  $('cs-result').innerHTML = '';
}

const without = (map, keys) => Object.fromEntries(Object.entries(map || {}).filter(([k]) => !keys.has(k)));

/**
 * Put this mark on these lines ('' takes it off), in the saved order and in the open
 * page. `sold`: the shop confirmed them, so their prices are not needed any more
 * and the next order does not start from them.
 */
function setDone(skus, mark, sold = false) {
  const want = new Set(skus.map(s => s.toUpperCase()));
  const text = String(_draft.text || '').split('\n').map(raw => {
    if (!want.has((cells(raw)[0] || '').toUpperCase())) return raw;
    return `${mark} ${strip(raw)}`.trim();
  }).join('\n');
  const change = { text };
  if (sold) {
    const { lines, missing } = parseLines(text);
    Object.assign(change, { prices: without(_draft.prices, want), off: without(_draft.off, want) });
    if (!missing.length && lines.every(l => l.done)) change.ends = '';
  }
  saveDraft(change);
  if ($('cs-lines')) $('cs-lines').value = text;
  return syncDraft();
}

const BUSY_TEXT = 'Still working on the last press. Try again in a moment.';

const FLAG_TEXT = {
  not_found: 'Not on the website. Check the SKU.',
  ambiguous_part_number: 'More than one product has this part number. Use our SKU.',
  below_floor: 'The target profit does not fit under the normal price.',
  not_cheaper_than_competitor: 'A competitor sells it for this or less.',
};

function rowHtml(row, i) {
  const line = _lines[i];
  const { goods } = costRate(_lines, 0);
  const share = `${((line.qty * line.unit_cost / goods) * 100).toFixed(1)}%`;
  const notes = (row.flags || []).map(f => FLAG_TEXT[f]).filter(Boolean);
  const held = row.pool_remaining || 0;
  if (held > 0 && !line.done) notes.push(`We hold ${held} already${row.pool_price != null ? ` at ${money(row.pool_price)}` : ''}. Tick only to add ${line.qty} more: ${held + line.qty} in total.`);
  if (line.done) notes.push(line.unsure ? `Sent, but not confirmed. Look for it in the list below. Delete the ${SENT} only when its units are not there.` : 'Already put on sale.');
  const usable = !!row.product_id && !line.done;
  // Held units have one price already. Another one here would be refused.
  const key = line.sku.toUpperCase();
  const price = held > 0 && row.pool_price != null ? row.pool_price : _draft.prices?.[key] || row.suggested_sale_price;
  return `
    <tr data-row="${i}">
      <td><input type="checkbox" data-pick aria-label="Put ${esc(row.sku)} on sale" ${!usable ? 'disabled' : held > 0 || _draft.off?.[key] ? '' : 'checked'}></td>
      <td><strong>${esc(row.sku)}</strong><div style="color:var(--text-muted)">${esc(row.name || '')}</div>
        ${notes.map(n => `<div style="color:var(--text-muted)">${esc(n)}</div>`).join('')}</td>
      <td style="text-align:right">${line.qty}</td>
      <td style="text-align:right">${share}</td>
      <td style="text-align:right">${line.unit_cost.toFixed(2)}</td>
      <td style="text-align:right">${money(row.landed_cost_ex_gst)}</td>
      <td style="text-align:right">${money(row.supplier_price_ex_gst)}</td>
      <td style="text-align:right"><strong>${money(row.break_even)}</strong></td>
      <td style="text-align:right">${money(row.floor_price)}</td>
      <td style="text-align:right">${row.competitor ? money(row.competitor.price) : '—'}</td>
      <td style="text-align:right">${money(row.retail_price)}</td>
      <td style="text-align:right"><input class="admin-input" type="number" step="0.01" min="0.01" data-price style="width:90px;text-align:right"
        aria-label="Sale price for ${esc(row.sku)}" value="${price != null ? Number(price).toFixed(2) : ''}" ${usable ? '' : 'disabled'}><div data-changed style="font-size:11px;font-weight:600;white-space:nowrap"></div></td>
      <td style="text-align:right" data-room></td>
      <td data-result></td>
    </tr>`;
}

/** The note for a price the admin typed, or '' when it is still the price the page filled in. */
function changedNote(row, price) {
  const held = row.pool_remaining > 0 && row.pool_price != null;
  const filled = held ? row.pool_price : row.suggested_sale_price;
  if (!(price > 0) || price === Number(filled)) return '';
  return filled == null ? 'Your price' : `Your price. ${held ? 'On sale at' : 'Suggested'} ${money(filled)}`;
}

/** Sale price minus break-even, both from the server, GST included. */
function paintRoom(tr) {
  const row = _rows[Number(tr.dataset.row)];
  const price = parseFloat(tr.querySelector('[data-price]').value);
  const cell = tr.querySelector('[data-room]');
  const note = changedNote(row, price);
  tr.style.background = note ? 'rgba(244,196,48,0.28)' : '';
  tr.querySelector('[data-price]').style.borderColor = note ? 'var(--yellow)' : '';
  tr.querySelector('[data-changed]').textContent = note;
  if (!(price > 0) || row.break_even == null) { cell.textContent = '—'; return; }
  const room = Math.round((price - row.break_even) * 100) / 100;
  const problem = room < 0 ? 'Loses money'
    : row.retail_price != null && price >= row.retail_price ? 'Not below the normal price' : '';
  cell.textContent = problem || money(room);
  cell.style.color = problem ? 'var(--danger, #dc2626)' : room > 0 ? 'var(--green-text, #15803d)' : '';
}

/** Keep a typed price or a tick. Units we hold are never ticked by an old choice. */
function keepChoice(tr) {
  const i = Number(tr.dataset.row);
  const key = _lines[i].sku.toUpperCase();
  const prices = { ..._draft.prices };
  const off = { ..._draft.off };
  const price = tr.querySelector('[data-price]').value;
  if (price && Number(price) !== Number(_rows[i].suggested_sale_price)) prices[key] = price; else delete prices[key];
  if (!(_rows[i].pool_remaining > 0)) {
    if (tr.querySelector('[data-pick]').checked) delete off[key]; else off[key] = true;
  }
  saveDraft({ prices, off });
}

function renderPreview(total, missing) {
  const { goods, rate } = costRate(_lines, total);
  const done = _lines.filter(l => l.done).length;
  const unsure = _lines.filter(l => l.unsure).length;
  const ready = _rows.filter((r, i) => r.product_id && !_lines[i].done).length;
  const absent = _lines.length - done - ready;
  $('cs-result').innerHTML = `
    <p style="margin:var(--spacing-4) 0 0"><strong>${ready} ready to activate</strong>${done - unsure ? `, ${done - unsure} on sale already` : ''}${unsure ? `, ${unsure} not confirmed` : ''}${absent ? `, ${absent} not on the website` : ''}${missing.length ? `, ${missing.length} not complete` : ''}.</p>
    ${missing.length ? `<p style="color:var(--danger, #dc2626);margin:4px 0 0">Not complete: ${missing.map(m => `${esc(m.sku)} (${m.what})`).join(', ')}.
      These are left out, so the costs below are too high until you fill them in.</p>` : ''}
    <p style="margin:var(--spacing-4) 0 8px">Goods total ${goods.toFixed(2)} in the supplier's currency.
      Each 1.00 of goods costs us <strong>NZ$${rate.toFixed(4)}</strong> with shipping and fees.</p>
    <div class="admin-table-wrap"><table class="admin-table" id="cs-table" style="font-variant-numeric:tabular-nums">
      <thead><tr>
        <th></th><th>Product</th><th class="cell-right">Qty</th><th class="cell-right">Share of cost</th><th class="cell-right">China price<span class="admin-th-sub">their currency</span></th>
        <th class="cell-right">Our cost${gstSub(GST_EXCL)}</th><th class="cell-right">Usual supplier${gstSub(GST_EXCL)}</th>
        <th class="cell-right">Break-even${gstSub(GST_INCL)}</th><th class="cell-right">Price for target${gstSub(GST_INCL)}</th><th class="cell-right">Competitor${gstSub(GST_INCL)}</th>
        <th class="cell-right">Normal price${gstSub(GST_INCL)}</th><th class="cell-right">Sale price${gstSub(GST_INCL)}</th><th class="cell-right">Above break-even, each${gstSub(GST_INCL)}</th><th></th>
      </tr></thead>
      <tbody>${_rows.map(rowHtml).join('')}</tbody>
    </table></div>
    <p style="color:var(--text-muted);font-size:13px">Break-even covers our cost, GST, the card fee, loyalty points and
      the courier when shipping is free. Sale prices are suggestions: they spread the profit by cost, so products that
      cost the same earn the same, unless a competitor or the normal price is too low for that. Rows in yellow have a
      price you typed. Do not add these units to the normal stock number as well: they are counted on top of it.</p>
    <div style="display:flex;gap:12px;align-items:end;flex-wrap:wrap">
      <div class="admin-form-group"><label for="cs-ends">Sale ends (optional)</label>
        <input class="admin-input" type="date" id="cs-ends" value="${esc(_draft.ends || '')}"></div>
      <button class="admin-btn admin-btn--primary" id="cs-apply" style="margin-bottom:16px">Activate the ticked products</button>
    </div>`;
  $('cs-table').querySelectorAll('tbody tr').forEach(paintRoom);
  $('cs-table').addEventListener('input', (e) => {
    const tr = e.target.closest('tr[data-row]');
    if (!tr) return;
    if (e.target.matches('[data-price]')) paintRoom(tr);
    keepChoice(tr);
  });
  $('cs-ends').addEventListener('input', () => saveDraft({ ends: $('cs-ends').value }));
  $('cs-apply').addEventListener('click', confirmApply);
}

/** What the operator has typed, to see whether it changed during a request. */
const typed = () => ['cs-lines', 'cs-total', 'cs-target'].map(id => $(id).value).join('\u0000');

async function runPreview() {
  if (_busy) { Toast.warning(BUSY_TEXT); return; }
  const sent = typed();
  const { lines, missing, errors } = parseLines($('cs-lines').value);
  const total = Number($('cs-total').value);
  const target = parseFloat($('cs-target').value);
  if (!lines.length && !errors.length) errors.push(missing.length ? 'No product has both a quantity and a price yet.' : 'Add at least one product.');
  if (!(total > 0)) errors.push('Enter the total paid in NZ$. A guess is fine while you prepare. Correct it before you activate.');
  if (!(target >= 0 && target <= 50)) errors.push('Target profit must be between 0 and 50.');
  $('cs-errors').textContent = errors.join('\n');
  if (errors.length) return;

  _busy = true;
  $('cs-preview').disabled = true;
  try {
    const data = await AdminAPI.previewSalePools({
      fx_rate: Number(costRate(lines, total).rate.toFixed(6)),
      target_net: target / 100,
      rows: lines.map(({ sku, qty, unit_cost }) => ({ sku, qty, unit_cost })),
    });
    if (!_container) return;
    if (typed() !== sent) {
      $('cs-errors').textContent = 'You changed the numbers while the prices were being worked out. Press the button again.';
      return;
    }
    // Rows are read by position, so a short answer must not be painted.
    if (!Array.isArray(data?.rows) || data.rows.length !== lines.length) throw new Error('The server did not answer for every product.');
    _lines = lines;
    _rows = data.rows;
    renderPreview(total, missing);
  } catch (e) {
    if (!_container) return;
    _rows = [];
    $('cs-result').innerHTML = '';
    $('cs-errors').textContent = `Could not work out the prices: ${e.message}`;
  } finally {
    _busy = false;
    lockLines();
    if (_container) $('cs-preview').disabled = false;
  }
}

function pickedRows() {
  return [...$('cs-table').querySelectorAll('tbody tr')]
    .filter(tr => tr.querySelector('[data-pick]').checked)
    .map(tr => {
      const i = Number(tr.dataset.row);
      return { tr, row: _rows[i], sku: _lines[i].sku, qty: _lines[i].qty, price: parseFloat(tr.querySelector('[data-price]').value) };
    });
}

function confirmApply() {
  if (_busy) { Toast.warning(BUSY_TEXT); return; }
  const { at } = _draft; // the version on the page now
  const picked = pickedRows();
  if (!picked.length) { Toast.warning('Tick at least one product.'); return; }
  const twice = picked.find((p, n) => picked.findIndex(q => q.row.product_id === p.row.product_id) !== n);
  if (twice) { Toast.warning(`${twice.sku} is the same product as another ticked line. Untick one, or put them on one line.`); return; }
  const bad = picked.filter(p => !(p.price >= p.row.break_even) || !(p.price < p.row.retail_price));
  if (bad.length) { Toast.warning(`${bad.map(p => p.sku).join(', ')}: the sale price must be at least the break-even and below the normal price. Change it, or untick the product.`); return; }
  const day = $('cs-ends').value;
  const endsAt = day ? new Date(`${day}T23:59:59`) : null; // the operator's own day
  if (endsAt && !(endsAt > new Date())) { Toast.warning('The end date must be today or later.'); return; }

  const { missing } = parseLines(_draft.text);
  const modal = Modal.open({
    title: 'Activate these sale prices now?',
    body: `<p>Customers see these prices at once. Do this only when the goods are here and checked, and the total paid is final.</p>
      <ul>${picked.map(p => `<li>${esc(p.row.sku)}: the first ${(p.row.pool_remaining || 0) + p.qty} at ${money(p.price)}, then ${money(p.row.retail_price)}</li>`).join('')}</ul>
      <p>${endsAt ? `The sale ends after ${esc(endsAt.toLocaleDateString('en-NZ'))}.` : `No end date: the sale ends when the units are sold.${picked.some(p => p.row.pool_remaining > 0) ? ' If the units we hold have an end date ahead, it ends the sale for the new units too.' : ''}`}</p>
      ${missing.length ? `<p style="color:var(--danger, #dc2626)">Not complete: ${missing.map(m => esc(m.sku)).join(', ')}. Their share of the shipping is now on the other products, so the cost recorded for these is too high. It stays that way.</p>` : ''}`,
    footer: `<button class="admin-btn admin-btn--ghost" data-action="cancel">Cancel</button>
      <button class="admin-btn admin-btn--primary" data-action="go">Activate</button>`,
  });
  if (!modal) return;
  modal.footer.querySelector('[data-action="cancel"]').addEventListener('click', () => Modal.close());
  modal.footer.querySelector('[data-action="go"]').addEventListener('click', () => { Modal.close(); apply(picked, endsAt, at); });
}

const REFUSED = {
  BELOW_BREAK_EVEN: 'Refused: this price loses money.',
  NOT_BELOW_NORMAL_PRICE: 'Refused: not below the normal price.',
  POOL_PRICE_CONFLICT: 'Refused: units are on sale at another price. Change that price in the list below first.',
  PRODUCT_NOT_FOUND: 'Refused: product not found.',
};

async function apply(picked, endsAt, at) {
  if (_busy || !_container) { Toast.warning(BUSY_TEXT); return; }
  _busy = true;
  const page = _container;
  const owner = _owner;
  const mark = (list, sign, sold) => (_owner === owner ? setDone(list, sign, sold) : Promise.resolve('offline'));
  const marks = () => new Set(parseLines(_draft.text).lines.filter(l => l.done).map(l => l.sku.toUpperCase()));
  if ($('cs-apply')) $('cs-apply').disabled = true;
  lockLines();
  const skus = picked.map(p => p.sku);
  // No answer in time counts as no answer: the shop must not change a minute after the press.
  const synced = (sync) => inTime(sync).catch(() => 'offline');
  const CHANGED = 'Nothing was activated. This order was changed on another device. Work out the prices again and check them.';
  const OFFLINE = 'Nothing was activated. Your account did not answer, so this page cannot check your other devices. Try again in a moment.';
  try {
    const first = await synced(syncDraft());
    if (_draft.at !== at) { Toast.warning(CHANGED); return; } // perhaps activated there already
    if (first !== 'saved') { Toast.warning(OFFLINE); return; }
    // A table or box from before the marks must not send a marked line again.
    const again = skus.filter(s => marks().has(s.toUpperCase()));
    if (again.length) {
      Toast.warning(`Nothing was activated. Marked ${DONE} already: ${again.join(', ')}. Work out the prices again.`);
      return;
    }
    // Marked in the account before the units are added: a second device, a reload
    // or a lost answer must not send the same lines again.
    // Two devices in the same second: the account takes one save, the other sees 'changed'.
    // ponytail: an admin tab from before this page existed writes the whole row blindly
    // and can undo the marks. A check inside the backend's apply would close that too.
    const replaced = _replaced;
    const second = await synced(mark(skus, SENT));
    if (_replaced !== replaced || _owner !== owner) { Toast.warning(CHANGED); return; }
    // Typing over the lines in this moment takes the marks off again.
    if (second !== 'saved' || skus.some(s => !marks().has(s.toUpperCase()))) {
      mark(skus, '');
      Toast.warning(second === 'saved' ? CHANGED : OFFLINE);
      return;
    }
    const data = await AdminAPI.applySalePools(picked.map(p => ({
      product_id: p.row.product_id,
      qty: p.qty,
      sale_price: Number(p.price.toFixed(2)),
      landed_cost: p.row.landed_cost_ex_gst,
      ends_at: endsAt ? endsAt.toISOString() : null,
    })));
    const byId = new Map((data?.results || []).map(r => [r.product_id, r]));
    const done = picked.filter(p => byId.get(p.row.product_id)?.ok);
    const ok = done.length;
    // Only a clear refusal takes the mark off. DATABASE_ERROR or no answer can hide a save.
    const refused = picked.filter(p => REFUSED[byId.get(p.row.product_id)?.error_code]);
    const unsure = picked.filter(p => !done.includes(p) && !refused.includes(p));
    if (refused.length) mark(refused.map(p => p.sku), '');
    if (unsure.length) mark(unsure.map(p => p.sku), SENT);
    if (ok) mark(done.map(p => p.sku), DONE, true);
    if (_container && _container !== page) {
      // Left and opened again: its prices were worked out before these units.
      _rows = [];
      $('cs-result').innerHTML = '';
    }
    for (const p of picked) {
      const res = byId.get(p.row.product_id);
      const cell = p.tr.querySelector('[data-result]');
      if (res && res.ok) {
        // The browser itself can send a request a second time when the connection breaks.
        const extra = res.pool_remaining - (p.row.pool_remaining || 0) - p.qty;
        _rows.forEach(r => { if (r.product_id === p.row.product_id) { r.pool_remaining = res.pool_remaining; r.pool_price = p.price; } });
        cell.textContent = extra > 0 ? `On sale, but ${extra} units more than you activated. Click it in the list below and correct "Units left".` : 'On sale';
        if (extra > 0) Toast.warning(`China stock, ${p.sku}: ${cell.textContent}`, 0);
        p.tr.querySelectorAll('input').forEach(el => { el.disabled = true; el.checked = false; });
      } else {
        cell.textContent = REFUSED[res?.error_code] || `Not sure if this is on sale${res?.error_code ? ` (${res.error_code})` : ''}. Its line has a ${SENT} now. Delete the ${SENT} only if the list below does not have these units.`;
      }
    }
    if (ok === picked.length) Toast.success(`${ok} on sale.`);
    else if (_container === page) Toast.warning(`${ok} of ${picked.length} on sale. See the reasons in the table.`);
    else Toast.warning(`China stock: ${ok} of ${picked.length} on sale. ${[[refused, 'Refused'], [unsure, 'Not sure']].filter(([l]) => l.length).map(([l, t]) => `${t}: ${l.map(p => p.sku).join(', ')}`).join('. ')}. Open that page and look at the list.`);
  } catch (e) {
    // A code and no 5xx: the server refused the whole request before any line.
    if (e.code && !(e.status >= 500)) {
      mark(skus, '');
      Toast.error(`China stock: nothing was activated. ${e.message}`);
      return;
    }
    // A timeout can hide a save that went through; a second try would add the units again.
    mark(skus, SENT);
    if (_container) {
      $('cs-result').innerHTML = '';
      $('cs-errors').textContent = `The answer did not arrive: ${e.message}. Some units may be on sale already, so these lines have a ${SENT} now and are not sent again: ${skus.join(', ')}. Wait a minute, open this page again and look at the list below. Delete the ${SENT} only for a product whose units are not there.`;
    } else {
      Toast.error('China stock: the answer did not arrive. Some units may be on sale already. Check the list there before you try again.');
    }
  } finally {
    _busy = false;
    lockLines();
    if ($('cs-apply')) $('cs-apply').disabled = false;
  }
  await loadPools();
}

const COLUMNS = [
  { key: 'name', label: 'Product', render: (r) => `<strong>${esc(r.sku || '')}</strong> ${esc(r.name || '')}` },
  { key: 'sale_price', label: 'Sale price', gst: GST_INCL, align: 'right', render: (r) => money(r.sale_price) },
  { key: 'normal_price', label: 'Normal price', gst: GST_INCL, align: 'right', render: (r) => money(r.normal_price) },
  { key: 'remaining', label: 'Left', align: 'right', render: (r) => esc(String(r.remaining ?? '—')) },
  { key: 'units_sold', label: 'Sold', align: 'right', render: (r) => esc(String(r.units_sold ?? '—')) },
  { key: 'landed_cost_ex_gst', label: 'Our cost', gst: GST_EXCL, align: 'right', render: (r) => money(r.landed_cost_ex_gst) },
  { key: 'supplier_stock', label: 'Supplier stock', align: 'right', render: (r) => esc(String(r.supplier_stock ?? '—')) },
  { key: 'ends_at', label: 'Ends', render: (r) => (r.ends_at ? esc(new Date(r.ends_at).toLocaleDateString('en-NZ')) : 'When sold out') },
  { key: 'active', label: 'Status', render: (r) => (r.active
    ? '<span class="admin-badge admin-badge--delivered">On sale</span>'
    : '<span class="admin-badge admin-badge--processing">Normal price</span>') },
];

async function loadPools() {
  if (!_table) return;
  const table = _table;
  table.setLoading(true);
  try {
    const data = await AdminAPI.getSalePools();
    if (_table !== table) return;
    table.setData(data.pools || []);
    $('cs-pools-note').textContent = data.truncated ? 'This list is cut short. More products are on sale than it shows.'
      : data.units_sold_truncated ? 'The Sold numbers are too low: there were too many orders to count.' : '';
  } catch (e) {
    if (_table === table) table.setError(`Could not load the list: ${e.message}`, loadPools);
  }
}

function changePool(row) {
  const onSale = row.sale_price != null;
  const modal = Modal.open({
    title: `${row.sku}: units we hold`,
    body: `<div class="admin-form-group"><label for="cs-new-price">Sale price (${esc(GST_INCL)}). Empty = the normal price, ${money(row.normal_price)}</label>
        <input class="admin-input" type="number" step="0.01" min="0" id="cs-new-price" value="${onSale ? Number(row.sale_price).toFixed(2) : ''}"></div>
      <div class="admin-form-group"><label for="cs-new-count">Units left</label>
        <input class="admin-input" type="number" step="1" min="0" id="cs-new-count" value="${esc(String(row.remaining ?? 0))}"></div>
      <p>Our units always sell first, also at the normal price. Units in an order that is not sent yet are already taken off, so do not count them.</p>
      ${row.ends_at && new Date(row.ends_at) <= new Date() ? '<p>The end date has passed. A price here does nothing. To sell at a sale price again, use the form above.</p>' : ''}
      <p id="cs-new-error" role="alert" style="color:var(--danger, #dc2626)"></p>`,
    footer: `<button class="admin-btn admin-btn--ghost" data-action="cancel">Cancel</button>
      ${onSale ? '<button class="admin-btn admin-btn--danger" data-action="end">End sale</button>' : ''}
      <button class="admin-btn admin-btn--primary" data-action="save">Save</button>`,
  });
  if (!modal) return;
  const field = (id) => modal.body.querySelector(id);
  const buttons = [...modal.footer.querySelectorAll('button')];
  const send = async (call, done) => {
    buttons.forEach(b => { b.disabled = true; });
    field('#cs-new-error').textContent = '';
    try {
      await call();
      Toast.success(done);
      Modal.close();
    } catch (e) {
      field('#cs-new-error').textContent = `Not saved: ${e.message}`;
      buttons.forEach(b => { b.disabled = false; });
    }
    await loadPools();
  };
  modal.footer.querySelector('[data-action="cancel"]').addEventListener('click', () => Modal.close());
  modal.footer.querySelector('[data-action="end"]')?.addEventListener('click',
    () => send(() => AdminAPI.endSalePool(row.product_id), 'Sale ended'));
  modal.footer.querySelector('[data-action="save"]').addEventListener('click', () => {
    const price = field('#cs-new-price').value.trim();
    const count = field('#cs-new-count').value.trim();
    if ((price && !(Number(price) > 0)) || !/^\d+$/.test(count)) {
      field('#cs-new-error').textContent = 'Type a price above 0 (or nothing) and a whole number of units.';
      return;
    }
    send(() => AdminAPI.correctSalePool(row.product_id, {
      sale_price: price ? Number(price) : null, remaining: Number(count), expected_remaining: row.remaining,
    }), 'Saved');
  });
}

export default {
  title: 'China stock',

  async init(container) {
    const owner = AdminAPI._uiPrefsAccountId();
    if (owner === 'anon') {
      container.innerHTML = '<p>You are signed out. Sign in again to see your saved order.</p>';
      return;
    }
    _container = container;
    if (_owner !== owner) { _owner = owner; _draft = loadDraft(); }
    container.innerHTML = `
      <div class="admin-page-content">
        <h1 style="margin:0">China stock</h1>
        <p style="margin:4px 0 var(--spacing-4);color:var(--text-muted);font-size:13px">Work out what our own imports cost, then sell those units first at a lower price. After the last one, the normal price returns by itself.</p>
        <p style="margin:0 0 var(--spacing-4)">Prepare the order here in advance. It is saved as you type. Customers see nothing until you press Activate.
          <span id="cs-saved" role="status" style="font-size:13px"></span></p>
        <div class="admin-form-group">
          <label for="cs-lines">Products: SKU, quantity, supplier price each. One per line, or paste from a spreadsheet. Write ? for a number you do not know yet.</label>
          <textarea class="admin-input" id="cs-lines" rows="10" spellcheck="false" style="font-family:monospace;height:auto;tab-size:16" placeholder="ABC123 5 2.50"></textarea>
        </div>
        <div style="display:flex;gap:12px;align-items:end;flex-wrap:wrap">
          <div class="admin-form-group"><label for="cs-total">Total paid in NZ$: goods, shipping and fees, without import GST</label>
            <input class="admin-input" type="number" step="0.01" min="0" id="cs-total"></div>
          <div class="admin-form-group"><label for="cs-target">Target profit %</label>
            <input class="admin-input" type="number" step="1" min="0" max="50" id="cs-target" style="width:110px"></div>
          <button class="admin-btn admin-btn--primary" id="cs-preview" style="margin-bottom:16px">Work out prices</button>
        </div>
        <div id="cs-errors" role="alert" style="white-space:pre-line;color:var(--danger, #dc2626)"></div>
        <div id="cs-result"></div>
        <h2 style="margin:var(--spacing-6) 0 8px">On sale now</h2>
        <p id="cs-pools-note" role="status" style="color:var(--danger, #dc2626);margin:0"></p>
        <p style="color:var(--text-muted);font-size:13px;margin:0 0 8px">Click a product to change its price or count, or to end its sale.</p>
        <div id="cs-pools"></div>
      </div>`;
    fillForm();
    lockLines();
    let touched = false;
    ['cs-lines', 'cs-total', 'cs-target'].forEach(id => $(id).addEventListener('input', () => {
      touched = true;
      saveDraft({ text: $('cs-lines').value, total: $('cs-total').value, target: $('cs-target').value });
      clearPrices(); // old prices beside new numbers would be wrong prices
    }));
    $('cs-preview').addEventListener('click', runPreview);
    // The headings stay on screen: against the page when the table fits, inside
    // its own scroll box when it is wider than the screen (admin.css, .cs-table-box).
    _fit = new ResizeObserver(entries => entries.forEach(({ target }) => {
      const table = target.querySelector('table');
      target.classList.toggle('cs-table-box--fits', !!table && table.offsetWidth <= target.clientWidth);
    }));
    ['cs-result', 'cs-pools'].forEach(id => { $(id).classList.add('cs-table-box'); _fit.observe($(id)); });
    _table = new DataTable($('cs-pools'), {
      columns: COLUMNS, rowKey: 'product_id', onRowClick: changePool,
      emptyMessage: 'Nothing on sale yet.',
    });
    // A saved order opens with its prices, ready for the last check.
    syncDraft().then(() => {
      if (_container === container && !touched && !_busy && _draft.text && Number(_draft.total) > 0) runPreview();
    });
    await loadPools();
  },

  destroy() {
    if (_draft.at && _draft.saved !== _draft.at) syncDraft();
    _table?.destroy?.();
    _table = null;
    _fit?.disconnect();
    _fit = null;
    _container = null;
    _rows = [];
    _lines = [];
    // _busy stays: a save in flight ends it, and a second one must not start.
  },
};
