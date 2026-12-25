/**
 * Orders → Compliance: the audit log (who changed pricing offsets, ran a reconcile,
 * bulk-approved reviews).
 *
 * Admin rebuild 2026-12-21 (ERR-422): the Payment Breakdown chart (same money as the
 * Today tiles, from a third endpoint) and the raw-order-ID Invoice Preview (Invoices
 * has PDF download) were deleted. The audit log moves to Settings in a later phase.
 */
import { AdminAPI, esc } from '../app.js';
import { DataTable } from '../components/table.js';

let _el = null;
let _logTable = null;
let _logPage = 1;
let _logAction = '';

const LOG_COLUMNS = [
  { key: 'created_at', label: 'Time', sortable: true, render: (r) =>
    `<span class="cell-muted" style="font-size:12px">${new Date(r.created_at).toLocaleString('en-NZ', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</span>`
  },
  { key: 'user_id', label: 'User', render: (r) => `<span class="cell-mono" style="font-size:11px">${esc((r.user_id || '').slice(0, 8))}...</span>` },
  { key: 'action', label: 'Action', render: (r) => {
    const labelMap = {
      pricing_offset_changed: 'Pricing Offset',
      reconcile_triggered: 'Reconciliation',
      reviews_bulk_approved: 'Reviews Approved',
    };
    return `<span class="admin-badge admin-badge--processing">${esc(labelMap[r.action] || r.action)}</span>`;
  }},
  { key: 'resource_type', label: 'Resource', render: (r) => esc(r.resource_type || '\u2014') },
  { key: 'ip_address', label: 'IP', render: (r) => `<span class="cell-mono cell-muted" style="font-size:11px">${esc(r.ip_address || '\u2014')}</span>` },
];

async function loadAuditLogs() {
  if (_logTable) _logTable.setLoading(true);
  const resp = await AdminAPI.getAuditLogs({
    action: _logAction,
    page: _logPage,
    limit: 50,
  });
  // Fail-soft must be LOUD: a failed read is not "no entries".
  const note = _el && _el.querySelector('#cc-audit-error');
  if (note) note.hidden = !!resp;
  if (!resp) { if (_logTable) _logTable.setData([], null); return; }
  const rows = resp.data || [];
  const meta = resp.metadata || {};
  if (_logTable) _logTable.setData(rows, { total: meta.total || rows.length, page: meta.page || _logPage, limit: 50 });
}

export default {
  async init(el) {
    _el = el;
    _logPage = 1;
    _logAction = '';

    el.innerHTML = `
      <div class="cc-section">
        <div class="cc-section__title">Audit Log</div>
        <div style="margin-bottom:0.75rem">
          <select class="admin-select" id="cc-log-action" style="width:200px">
            <option value="">All actions</option>
            <option value="pricing_offset_changed">Pricing Offset Changed</option>
            <option value="reconcile_triggered">Reconcile Triggered</option>
            <option value="reviews_bulk_approved">Reviews Bulk Approved</option>
          </select>
        </div>
        <div class="admin-stub__text" id="cc-audit-error" role="alert" hidden>Couldn't load the audit log. The list below is not complete. Reload to try again.</div>
        <div id="cc-audit-table"></div>
      </div>
    `;

    el.querySelector('#cc-log-action').addEventListener('change', (e) => {
      _logAction = e.target.value;
      _logPage = 1;
      loadAuditLogs();
    });

    _logTable = new DataTable(el.querySelector('#cc-audit-table'), {
      columns: LOG_COLUMNS,
      rowKey: 'id',
      emptyMessage: 'No audit log entries',
      onPageChange: (page) => { _logPage = page; loadAuditLogs(); },
    });

    await loadAuditLogs();
  },

  destroy() {
    if (_logTable) { _logTable.destroy(); _logTable = null; }
    _el = null;
  },
};
