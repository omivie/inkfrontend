/**
 * Promotions Page — Google Merchant Center promotions (the rows behind
 * /feeds/google-promotions.xml) plus the Coupons tab.
 * Backend: /api/admin/promotions (GET/POST/PUT/DELETE, owner only); the field
 * contract lives in ../utils/promotion-payload.js.
 */
import { AdminAPI, icon, esc } from '../app.js';
import { DataTable } from '../components/table.js';
import { Modal } from '../components/modal.js';
import { Toast } from '../components/toast.js';
import { buildPromotionPayload, promotionStatus, describeValue, toLocalInput, OFFER_TYPE_LABEL, VALUE_TYPE_LABEL } from '../utils/promotion-payload.js';

let _container = null;
let _table = null;
let _rows = [];
let _activeTab = 'promotions';
let _couponsModule = null;

const STATUS_BADGE = {
  live: ['admin-badge--delivered', 'Live'],
  scheduled: ['admin-badge--pending', 'Scheduled'],
  expired: ['admin-badge--refunded', 'Ended'],
  inactive: ['admin-badge--cancelled', 'Inactive'],
};
const fmtDate = (iso) => (iso ? new Date(iso).toLocaleString('en-NZ', { dateStyle: 'medium', timeStyle: 'short' }) : '—');
const appliesTo = (r) => (r.product_applicability === 'specific_products'
  ? `${(r.product_skus || []).length} SKU(s)`
  : 'All products');

const COLUMNS = [
  { key: 'promotion_id', label: 'Promotion ID', sortable: true, render: (r) => `<span class="cell-mono">${esc(r.promotion_id || '')}</span>` },
  { key: 'long_title', label: 'Title', render: (r) => esc(r.long_title || '') },
  {
    key: 'offer_type', label: 'Offer',
    render: (r) => (r.offer_type === 'generic_code'
      ? `Code <span class="cell-mono">${esc(r.coupon_code || '')}</span>`
      : esc(OFFER_TYPE_LABEL.no_code))
  },
  { key: 'value', label: 'Value', align: 'right', render: (r) => esc(describeValue(r)) },
  {
    key: 'minimum_purchase_amount', label: 'Min Spend', align: 'right',
    render: (r) => (r.minimum_purchase_amount ? `$${Number(r.minimum_purchase_amount).toFixed(2)}` : '—')
  },
  { key: 'product_applicability', label: 'Applies To', render: (r) => esc(appliesTo(r)) },
  {
    key: 'status', label: 'Status', align: 'center',
    render: (r) => {
      const [cls, label] = STATUS_BADGE[promotionStatus(r)];
      return `<span class="admin-badge ${cls}">${label}</span>`;
    }
  },
  { key: 'promotion_effective_end', label: 'Ends', render: (r) => esc(fmtDate(r.promotion_effective_end)) },
];

async function loadData() {
  if (!_table) return;
  _table.setLoading(true);
  try {
    // GET /api/admin/promotions → { promotions, pagination }; 100 is the API's max page.
    const data = await AdminAPI.getPromotions({ limit: 100 });
    _rows = data?.promotions || [];
    _table.setData(_rows);
  } catch (e) {
    Toast.error(`Failed to load promotions: ${e.message}`);
    _table.setData([]);
  }
}

const opt = (value, label, current) => `<option value="${value}" ${current === value ? 'selected' : ''}>${esc(label)}</option>`;

function promotionForm(existing = {}) {
  const e = existing || {};
  const isEdit = !!e.id;
  const now = new Date();
  return `
    <div class="admin-form-group">
      <label>Promotion ID *</label>
      <input class="admin-input" id="pf-promotion-id" maxlength="50" value="${esc(e.promotion_id || '')}" placeholder="SUMMER10" ${isEdit ? 'readonly' : ''}>
    </div>
    <div class="admin-form-group">
      <label>Title * <span style="color:var(--text-muted);font-weight:400">(shown on Google, max 60)</span></label>
      <input class="admin-input" id="pf-title" maxlength="60" value="${esc(e.long_title || '')}" placeholder="10% off all ink cartridges">
    </div>
    <div class="admin-form-row" style="display:grid;grid-template-columns:1fr 1fr;gap:var(--spacing-3)">
      <div class="admin-form-group">
        <label>Offer *</label>
        <select class="admin-select" id="pf-offer-type">
          ${opt('no_code', OFFER_TYPE_LABEL.no_code, e.offer_type || 'no_code')}
          ${opt('generic_code', OFFER_TYPE_LABEL.generic_code, e.offer_type)}
        </select>
      </div>
      <div class="admin-form-group" id="pf-code-group">
        <label>Coupon Code <span style="color:var(--text-muted);font-weight:400">(a live coupon)</span></label>
        <input class="admin-input" id="pf-code" maxlength="50" value="${esc(e.coupon_code || '')}" placeholder="SUMMER10">
      </div>
    </div>
    <div class="admin-form-row" style="display:grid;grid-template-columns:1fr 1fr;gap:var(--spacing-3)">
      <div class="admin-form-group">
        <label>Value</label>
        <select class="admin-select" id="pf-value-type">
          ${opt('', '—', e.coupon_value_type || '')}
          ${Object.entries(VALUE_TYPE_LABEL).map(([v, l]) => opt(v, l, e.coupon_value_type)).join('')}
        </select>
      </div>
      <div class="admin-form-group" id="pf-percent-group">
        <label>Percent Off (%)</label>
        <input class="admin-input" type="number" step="1" min="0" max="100" id="pf-percent" value="${e.percent_off ?? ''}">
      </div>
      <div class="admin-form-group" id="pf-money-group">
        <label>Amount Off ($)</label>
        <input class="admin-input" type="number" step="0.01" min="0" id="pf-money" value="${e.money_off_amount ?? ''}">
      </div>
    </div>
    <div class="admin-form-row" style="display:grid;grid-template-columns:1fr 1fr;gap:var(--spacing-3)">
      <div class="admin-form-group">
        <label>Minimum Spend ($)</label>
        <input class="admin-input" type="number" step="0.01" min="0" id="pf-min" value="${e.minimum_purchase_amount ?? ''}">
      </div>
      <div class="admin-form-group">
        <label>Applies To *</label>
        <select class="admin-select" id="pf-applicability">
          ${opt('all_products', 'All products', e.product_applicability || 'all_products')}
          ${opt('specific_products', 'Specific SKUs', e.product_applicability)}
        </select>
      </div>
    </div>
    <div class="admin-form-group" id="pf-skus-group">
      <label>SKUs <span style="color:var(--text-muted);font-weight:400">(comma or newline separated)</span></label>
      <textarea class="admin-input" id="pf-skus" rows="3">${esc((e.product_skus || []).join(', '))}</textarea>
    </div>
    <div class="admin-form-row" style="display:grid;grid-template-columns:1fr 1fr;gap:var(--spacing-3)">
      <div class="admin-form-group">
        <label>Starts *</label>
        <input class="admin-input" type="datetime-local" id="pf-start" value="${toLocalInput(e.promotion_effective_start || now.toISOString())}">
      </div>
      <div class="admin-form-group">
        <label>Ends *</label>
        <input class="admin-input" type="datetime-local" id="pf-end" value="${toLocalInput(e.promotion_effective_end)}">
      </div>
    </div>
    ${isEdit ? `
    <div class="admin-form-group">
      <label style="display:flex;align-items:center;gap:8px;cursor:pointer">
        <input type="checkbox" id="pf-active" ${e.is_active !== false ? 'checked' : ''}>
        <span>Active (published to Google while it runs)</span>
      </label>
    </div>` : ''}
  `;
}

// Show only the inputs the chosen offer / value / applicability use.
function wireForm(body) {
  const sync = () => {
    const val = (id) => body.querySelector(id).value;
    body.querySelector('#pf-code-group').style.display = val('#pf-offer-type') === 'generic_code' ? '' : 'none';
    body.querySelector('#pf-percent-group').style.display = val('#pf-value-type') === 'percent_off' ? '' : 'none';
    body.querySelector('#pf-money-group').style.display = val('#pf-value-type') === 'money_off' ? '' : 'none';
    body.querySelector('#pf-skus-group').style.display = val('#pf-applicability') === 'specific_products' ? '' : 'none';
  };
  ['#pf-offer-type', '#pf-value-type', '#pf-applicability'].forEach((id) => body.querySelector(id).addEventListener('change', sync));
  sync();
}

function collectForm(body, isEdit) {
  const val = (id) => body.querySelector(id)?.value ?? '';
  const { payload, error } = buildPromotionPayload({
    promotion_id: val('#pf-promotion-id'),
    long_title: val('#pf-title'),
    offer_type: val('#pf-offer-type'),
    coupon_code: val('#pf-code'),
    coupon_value_type: val('#pf-value-type'),
    percent_off: val('#pf-percent'),
    money_off_amount: val('#pf-money'),
    minimum_purchase_amount: val('#pf-min'),
    product_applicability: val('#pf-applicability'),
    product_skus: val('#pf-skus'),
    promotion_effective_start: val('#pf-start'),
    promotion_effective_end: val('#pf-end'),
    is_active: body.querySelector('#pf-active')?.checked,
  }, { isEdit });
  if (error) { Toast.warning(error); return null; }
  return payload;
}

function openForm(existing = null) {
  const isEdit = !!existing?.id;
  const modal = Modal.open({
    title: isEdit ? `Edit ${existing.promotion_id}` : 'New Google Promotion',
    body: promotionForm(existing),
    footer: `
      <button class="admin-btn admin-btn--ghost" data-action="cancel">Cancel</button>
      <button class="admin-btn admin-btn--primary" data-action="save">${isEdit ? 'Save' : 'Create'}</button>
    `,
  });
  if (!modal) return;
  wireForm(modal.body);

  modal.footer.querySelector('[data-action="cancel"]').addEventListener('click', () => Modal.close());
  modal.footer.querySelector('[data-action="save"]').addEventListener('click', async () => {
    const payload = collectForm(modal.body, isEdit);
    if (!payload) return;
    try {
      if (isEdit) {
        await AdminAPI.updatePromotion(existing.id, payload);
        Toast.success('Promotion updated');
      } else {
        await AdminAPI.createPromotion(payload);
        Toast.success('Promotion created');
      }
      Modal.close();
      await loadData();
    } catch (e) {
      Toast.error(`Save failed: ${e.message}`);
    }
  });
}

function openRow(row) {
  const active = row.is_active !== false;
  const [cls, label] = STATUS_BADGE[promotionStatus(row)];
  const modal = Modal.open({
    title: `${row.promotion_id}`,
    body: `
      <div class="admin-detail-block">
        <div class="admin-detail-row"><span>Promotion ID</span><span class="cell-mono">${esc(row.promotion_id)}</span></div>
        <div class="admin-detail-row"><span>Title</span><span>${esc(row.long_title || '—')}</span></div>
        <div class="admin-detail-row"><span>Offer</span><span>${row.offer_type === 'generic_code' ? `Code <span class="cell-mono">${esc(row.coupon_code || '')}</span>` : esc(OFFER_TYPE_LABEL.no_code)}</span></div>
        <div class="admin-detail-row"><span>Value</span><span>${esc(describeValue(row))}</span></div>
        <div class="admin-detail-row"><span>Minimum Spend</span><span>${row.minimum_purchase_amount ? '$' + Number(row.minimum_purchase_amount).toFixed(2) : '—'}</span></div>
        <div class="admin-detail-row"><span>Applies To</span><span>${esc(row.product_applicability === 'specific_products' ? (row.product_skus || []).join(', ') : 'All products')}</span></div>
        <div class="admin-detail-row"><span>Starts</span><span>${esc(fmtDate(row.promotion_effective_start))}</span></div>
        <div class="admin-detail-row"><span>Ends</span><span>${esc(fmtDate(row.promotion_effective_end))}</span></div>
        <div class="admin-detail-row"><span>Status</span><span class="admin-badge ${cls}">${label}</span></div>
      </div>
    `,
    footer: `
      ${active ? `<button class="admin-btn admin-btn--danger" data-action="deactivate">${icon('trash', 13, 13)} Deactivate</button>` : ''}
      <div style="flex:1"></div>
      <button class="admin-btn admin-btn--ghost" data-action="cancel">Close</button>
      <button class="admin-btn admin-btn--primary" data-action="edit">Edit</button>
    `,
  });
  if (!modal) return;
  modal.footer.querySelector('[data-action="cancel"]').addEventListener('click', () => Modal.close());
  modal.footer.querySelector('[data-action="edit"]').addEventListener('click', () => {
    Modal.close();
    openForm(row);
  });
  // DELETE /api/admin/promotions/:id is a soft delete (is_active = false): the
  // row stays and can be re-activated from Edit.
  modal.footer.querySelector('[data-action="deactivate"]')?.addEventListener('click', async () => {
    if (!confirm(`Deactivate promotion "${row.promotion_id}"? Google stops showing it at the next feed refresh.`)) return;
    try {
      await AdminAPI.deletePromotion(row.id);
      Toast.success('Promotion deactivated');
      Modal.close();
      await loadData();
    } catch (e) {
      Toast.error(`Deactivate failed: ${e.message}`);
    }
  });
}

export default {
  title: 'Promotions',

  async init(container) {
    _container = container;
    _activeTab = 'promotions';
    container.innerHTML = `
      <div class="admin-page-content">
        <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:var(--spacing-4)">
          <div>
            <h1 style="margin:0">Promotions</h1>
            <p style="margin:4px 0 0 0;color:var(--text-muted);font-size:13px">Google Shopping promotions and checkout coupon codes</p>
          </div>
          <button class="admin-btn admin-btn--primary" id="new-promo-btn">${icon('plus', 14, 14)} New Promotion</button>
        </div>

        <div class="admin-tabs" style="display:flex;gap:4px;border-bottom:1px solid var(--border);margin-bottom:var(--spacing-4)">
          <button class="admin-tab is-active" data-promo-tab="promotions" style="padding:10px 16px;background:transparent;border:0;border-bottom:2px solid transparent;color:var(--text);font-weight:500;cursor:pointer">Promotions</button>
          <button class="admin-tab" data-promo-tab="coupons" style="padding:10px 16px;background:transparent;border:0;border-bottom:2px solid transparent;color:var(--text-muted);font-weight:500;cursor:pointer">Coupons</button>
        </div>

        <div id="promo-tab-promotions">
          <div id="promo-table"></div>
        </div>
        <div id="promo-tab-coupons" style="display:none"></div>
      </div>
    `;

    const tableDiv = container.querySelector('#promo-table');
    _table = new DataTable(tableDiv, {
      columns: COLUMNS,
      rowKey: 'id',
      onRowClick: (row) => openRow(row),
      emptyMessage: 'No Google promotions yet.',
    });

    container.querySelector('#new-promo-btn').addEventListener('click', () => {
      if (_activeTab === 'promotions') openForm(null);
      else _container.querySelector('#new-coupon-btn')?.click();
    });

    container.querySelectorAll('[data-promo-tab]').forEach((btn) => {
      btn.addEventListener('click', () => switchPromoTab(btn.dataset.promoTab));
    });

    await loadData();
  },

  onSearch(query) {
    if (_activeTab === 'coupons' && _couponsModule?.onSearch) _couponsModule.onSearch(query);
  },

  destroy() {
    if (_table) _table.destroy?.();
    if (_couponsModule?.destroy) _couponsModule.destroy();
    _table = null;
    _couponsModule = null;
    _container = null;
    _rows = [];
  },
};

async function switchPromoTab(tab) {
  if (tab === _activeTab) return;
  _activeTab = tab;
  _container.querySelectorAll('[data-promo-tab]').forEach((btn) => {
    const on = btn.dataset.promoTab === tab;
    btn.classList.toggle('is-active', on);
    btn.style.color = on ? 'var(--text)' : 'var(--text-muted)';
    btn.style.borderBottomColor = on ? 'var(--cyan)' : 'transparent';
  });
  const promosEl = _container.querySelector('#promo-tab-promotions');
  const couponsEl = _container.querySelector('#promo-tab-coupons');
  promosEl.style.display = tab === 'promotions' ? '' : 'none';
  couponsEl.style.display = tab === 'coupons' ? '' : 'none';

  const btn = _container.querySelector('#new-promo-btn');
  btn.innerHTML = tab === 'promotions'
    ? `${icon('plus', 14, 14)} New Promotion`
    : `${icon('plus', 14, 14)} New Coupon`;

  if (tab === 'coupons' && !_couponsModule) {
    couponsEl.innerHTML = `<div style="display:flex;align-items:center;justify-content:center;min-height:20vh"><div class="admin-loading__spinner"></div></div>`;
    try {
      const mod = await import('./coupons.js');
      _couponsModule = mod.default;
      couponsEl.innerHTML = '';
      await _couponsModule.init(couponsEl);
      const headerRow = couponsEl.querySelector('.admin-page-content > div:first-child');
      if (headerRow) headerRow.style.display = 'none';
    } catch (e) {
      couponsEl.innerHTML = `<div class="admin-empty"><div class="admin-empty__title">Failed to load Coupons</div><div class="admin-empty__text">${esc(e.message)}</div></div>`;
    }
  }
}
