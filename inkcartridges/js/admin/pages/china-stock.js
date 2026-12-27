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
 * ponytail: one order at a time, kept in this browser only. Past orders need a
 * backend table; add one when the owner wants a history.
 */
import { AdminAPI, esc } from '../app.js';
import { DataTable } from '../components/table.js';
import { Modal } from '../components/modal.js';
import { Toast } from '../components/toast.js';
import { GST_INCL, GST_EXCL, gstSub } from '../utils/gst-basis.js';

const DRAFT_KEY = 'admin_china_stock_draft';
/** Marks a line whose units are on sale already. It still counts in the total. */
const DONE = '✓';

let _container = null;
let _table = null;
let _lines = [];
let _rows = [];
let _busy = false;

const money = (n) => (n == null || !Number.isFinite(Number(n)) ? '—' : `$${Number(n).toFixed(2)}`);
const $ = (id) => _container && _container.querySelector(`#${id}`);

/**
 * "SKU  quantity  price each", one product per line. Tabs (pasted from a
 * spreadsheet), commas and spaces all separate.
 * @returns {{lines:Array<{sku,qty,unit_cost,done,index}>, errors:string[]}}
 */
export function parseLines(text) {
  const lines = [];
  const errors = [];
  const seen = new Set();
  String(text || '').split('\n').forEach((raw, index) => {
    const done = raw.trim().startsWith(DONE);
    const parts = raw.replace(DONE, '').trim().split(/[\s,;]+/).filter(Boolean);
    if (!parts.length) return;
    const [sku, qtyText, costText] = parts;
    const qty = Number(qtyText);
    const cost = Number(String(costText || '').replace(/^(US)?\$/i, ''));
    if (parts.length !== 3 || !Number.isInteger(qty) || qty < 1 || !(cost > 0)) {
      errors.push(`Line ${index + 1}: write the SKU, the quantity and the price each, for example "ABC123 5 2.50".`);
      return;
    }
    const key = sku.toUpperCase();
    if (seen.has(key)) {
      errors.push(`Line ${index + 1}: ${sku} is there twice. Put it on one line.`);
      return;
    }
    seen.add(key);
    lines.push({ sku, qty, unit_cost: cost, done, index });
  });
  return { lines, errors };
}

/** Goods total in the supplier's currency, and NZ$ paid per unit of it. */
export function costRate(lines, totalPaidNzd) {
  const goods = lines.reduce((sum, l) => sum + l.qty * l.unit_cost, 0);
  return { goods, rate: goods > 0 ? totalPaidNzd / goods : null };
}

function saveDraft() {
  try {
    localStorage.setItem(DRAFT_KEY, JSON.stringify({
      text: $('cs-lines').value, total: $('cs-total').value, target: $('cs-target').value,
    }));
  } catch (_) { /* private mode: the draft lives until the tab closes */ }
}

function loadDraft() {
  try { return JSON.parse(localStorage.getItem(DRAFT_KEY)) || {}; } catch (_) { return {}; }
}

/**
 * Mark these lines as on sale, in the open page or, when the page was left
 * before the answer came, in the saved draft. An unmarked line would be added
 * a second time.
 */
function markDone(skus) {
  const want = new Set(skus.map(s => s.toUpperCase()));
  const box = $('cs-lines');
  const draft = loadDraft();
  const text = String(box ? box.value : draft.text || '').split('\n')
    .map(raw => (want.has(raw.trim().split(/[\s,;]+/)[0].toUpperCase()) ? `${DONE} ${raw.trim()}` : raw))
    .join('\n');
  if (box) { box.value = text; saveDraft(); return; }
  try { localStorage.setItem(DRAFT_KEY, JSON.stringify({ ...draft, text })); } catch (_) { /* no draft was kept either */ }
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
  if (line.done) notes.push('Already put on sale.');
  const usable = !!row.product_id && !line.done;
  const price = held > 0 && row.pool_price != null ? row.pool_price : row.suggested_sale_price;
  return `
    <tr data-row="${i}">
      <td><input type="checkbox" data-pick aria-label="Put ${esc(row.sku)} on sale" ${!usable ? 'disabled' : held > 0 ? '' : 'checked'}></td>
      <td><strong>${esc(row.sku)}</strong><div style="color:var(--text-muted)">${esc(row.name || '')}</div>
        ${notes.map(n => `<div style="color:var(--text-muted)">${esc(n)}</div>`).join('')}</td>
      <td style="text-align:right">${line.qty}</td>
      <td style="text-align:right">${share}</td>
      <td style="text-align:right">${money(row.landed_cost_ex_gst)}</td>
      <td style="text-align:right"><strong>${money(row.break_even)}</strong></td>
      <td style="text-align:right">${money(row.floor_price)}</td>
      <td style="text-align:right">${row.competitor ? money(row.competitor.price) : '—'}</td>
      <td style="text-align:right">${money(row.retail_price)}</td>
      <td><input class="admin-input" type="number" step="0.01" min="0.01" data-price style="width:90px"
        aria-label="Sale price for ${esc(row.sku)}" value="${price != null ? Number(price).toFixed(2) : ''}" ${usable ? '' : 'disabled'}></td>
      <td style="text-align:right" data-room></td>
      <td data-result></td>
    </tr>`;
}

/** Sale price minus break-even, both from the server, GST included. */
function paintRoom(tr) {
  const row = _rows[Number(tr.dataset.row)];
  const price = parseFloat(tr.querySelector('[data-price]').value);
  const cell = tr.querySelector('[data-room]');
  if (!(price > 0) || row.break_even == null) { cell.textContent = '—'; return; }
  const room = Math.round((price - row.break_even) * 100) / 100;
  const problem = room < 0 ? 'Loses money'
    : row.retail_price != null && price >= row.retail_price ? 'Not below the normal price' : '';
  cell.textContent = problem || money(room);
  cell.style.color = problem ? 'var(--danger, #dc2626)' : '';
}

function renderPreview(total) {
  const { goods, rate } = costRate(_lines, total);
  $('cs-result').innerHTML = `
    <p style="margin:var(--spacing-4) 0 8px">Goods total ${goods.toFixed(2)} in the supplier's currency.
      Each 1.00 of goods costs us <strong>NZ$${rate.toFixed(4)}</strong> with shipping and fees.</p>
    <div class="admin-table-wrap"><table class="admin-table" id="cs-table">
      <thead><tr>
        <th></th><th>Product</th><th>Qty</th><th>Share of cost</th><th>Our cost${gstSub(GST_EXCL)}</th>
        <th>Break-even${gstSub(GST_INCL)}</th><th>Price for target${gstSub(GST_INCL)}</th><th>Competitor${gstSub(GST_INCL)}</th>
        <th>Normal price${gstSub(GST_INCL)}</th><th>Sale price${gstSub(GST_INCL)}</th><th>Above break-even, each${gstSub(GST_INCL)}</th><th></th>
      </tr></thead>
      <tbody>${_rows.map(rowHtml).join('')}</tbody>
    </table></div>
    <p style="color:var(--text-muted);font-size:13px">Break-even covers our cost, GST, the card fee, loyalty points and
      the courier when shipping is free. Do not add these units to the normal stock number as well: they are counted on top of it.</p>
    <div style="display:flex;gap:12px;align-items:end;flex-wrap:wrap">
      <div class="admin-form-group"><label for="cs-ends">Sale ends (optional)</label>
        <input class="admin-input" type="date" id="cs-ends"></div>
      <button class="admin-btn admin-btn--primary" id="cs-apply" style="margin-bottom:16px">Put ticked products on sale</button>
    </div>`;
  $('cs-table').querySelectorAll('tbody tr').forEach(paintRoom);
  $('cs-table').addEventListener('input', (e) => {
    const tr = e.target.closest('tr[data-row]');
    if (tr && e.target.matches('[data-price]')) paintRoom(tr);
  });
  $('cs-apply').addEventListener('click', confirmApply);
}

/** What the operator has typed, to see whether it changed during a request. */
const typed = () => ['cs-lines', 'cs-total', 'cs-target'].map(id => $(id).value).join('\u0000');

async function runPreview() {
  if (_busy) { Toast.warning(BUSY_TEXT); return; }
  const sent = typed();
  const { lines, errors } = parseLines($('cs-lines').value);
  const total = Number($('cs-total').value);
  const target = Number($('cs-target').value);
  if (!lines.length && !errors.length) errors.push('Add at least one product.');
  if (!(total > 0)) errors.push('Enter the total paid in NZ$.');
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
    renderPreview(total);
  } catch (e) {
    if (!_container) return;
    _rows = [];
    $('cs-result').innerHTML = '';
    $('cs-errors').textContent = `Could not work out the prices: ${e.message}`;
  } finally {
    _busy = false;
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
  const picked = pickedRows();
  if (!picked.length) { Toast.warning('Tick at least one product.'); return; }
  const twice = picked.find((p, n) => picked.findIndex(q => q.row.product_id === p.row.product_id) !== n);
  if (twice) { Toast.warning(`${twice.sku} is the same product as another ticked line. Untick one, or put them on one line.`); return; }
  const bad = picked.find(p => !(p.price >= p.row.break_even) || !(p.price < p.row.retail_price));
  if (bad) { Toast.warning(`${bad.row.sku}: the sale price must be at least the break-even and below the normal price.`); return; }
  const day = $('cs-ends').value;
  const endsAt = day ? new Date(`${day}T23:59:59`) : null; // the operator's own day
  if (endsAt && !(endsAt > new Date())) { Toast.warning('The end date must be today or later.'); return; }

  const modal = Modal.open({
    title: 'Put these on sale now?',
    body: `<p>Customers see these prices at once. Do this only when the goods are here and checked.</p>
      <ul>${picked.map(p => `<li>${esc(p.row.sku)}: the first ${(p.row.pool_remaining || 0) + p.qty} at ${money(p.price)}, then ${money(p.row.retail_price)}</li>`).join('')}</ul>`,
    footer: `<button class="admin-btn admin-btn--ghost" data-action="cancel">Cancel</button>
      <button class="admin-btn admin-btn--primary" data-action="go">Put on sale</button>`,
  });
  if (!modal) return;
  modal.footer.querySelector('[data-action="cancel"]').addEventListener('click', () => Modal.close());
  modal.footer.querySelector('[data-action="go"]').addEventListener('click', () => { Modal.close(); apply(picked, endsAt); });
}

const REFUSED = {
  BELOW_BREAK_EVEN: 'Refused: this price loses money.',
  NOT_BELOW_NORMAL_PRICE: 'Refused: not below the normal price.',
  POOL_PRICE_CONFLICT: 'Refused: units are on sale at another price. Change that price in the list below first.',
  PRODUCT_NOT_FOUND: 'Refused: product not found.',
};

async function apply(picked, endsAt) {
  if (_busy || !_container) { Toast.warning(BUSY_TEXT); return; }
  _busy = true;
  const page = _container;
  if ($('cs-apply')) $('cs-apply').disabled = true;
  try {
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
    markDone(done.map(p => p.sku)); // first, and also when the page was left
    if (_container && _container !== page) {
      // Left and opened again: its prices were worked out before these units.
      _rows = [];
      $('cs-result').innerHTML = '';
    }
    for (const p of picked) {
      const res = byId.get(p.row.product_id);
      const cell = p.tr.querySelector('[data-result]');
      if (res && res.ok) {
        cell.textContent = 'On sale';
        p.tr.querySelectorAll('input').forEach(el => { el.disabled = true; el.checked = false; });
      } else {
        cell.textContent = (res && (REFUSED[res.error_code] || `Refused: ${res.error_code || 'unknown reason'}`)) || 'No answer. Check the list below.';
      }
    }
    if (ok === picked.length) Toast.success(`${ok} on sale.`);
    else Toast.warning(`${ok} of ${picked.length} on sale. See the reasons in the table.`);
  } catch (e) {
    // A timeout can hide a save that went through; a second try would add the units again.
    if (_container) {
      $('cs-result').innerHTML = '';
      $('cs-errors').textContent = `The answer did not arrive: ${e.message}. Some units may be on sale already. Check the list below before you try again.`;
    } else {
      Toast.error('China stock: the answer did not arrive. Some units may be on sale already. Check the list there before you try again.');
    }
  } finally {
    _busy = false;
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
    _container = container;
    const draft = loadDraft();
    container.innerHTML = `
      <div class="admin-page-content">
        <h1 style="margin:0">China stock</h1>
        <p style="margin:4px 0 var(--spacing-4);color:var(--text-muted);font-size:13px">Work out what our own imports cost, then sell those units first at a lower price. After the last one, the normal price returns by itself.</p>
        <div class="admin-form-group">
          <label for="cs-lines">Products: SKU, quantity, supplier price each. One per line, or paste from a spreadsheet.</label>
          <textarea class="admin-input" id="cs-lines" rows="10" spellcheck="false" style="font-family:monospace;height:auto" placeholder="ABC123 5 2.50"></textarea>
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
    $('cs-lines').value = draft.text || '';
    $('cs-total').value = draft.total || '';
    $('cs-target').value = draft.target || '20';
    ['cs-lines', 'cs-total', 'cs-target'].forEach(id => $(id).addEventListener('input', () => {
      saveDraft();
      // Old prices beside new numbers would be wrong prices.
      _rows = [];
      $('cs-result').innerHTML = '';
    }));
    $('cs-preview').addEventListener('click', runPreview);
    _table = new DataTable($('cs-pools'), {
      columns: COLUMNS, rowKey: 'product_id', onRowClick: changePool,
      emptyMessage: 'Nothing on sale yet.',
    });
    await loadPools();
  },

  destroy() {
    _table?.destroy?.();
    _table = null;
    _container = null;
    _rows = [];
    _lines = [];
    // _busy stays: a save in flight ends it, and a second one must not start.
  },
};
