/**
 * Customer Segments + Campaign Email Page
 * Backend: /api/admin/segments (GET/POST), /api/admin/segments/:id/users (POST),
 *          /api/admin/email/send-announcement (POST)
 */
import { AdminAPI, icon, esc } from '../app.js';
import { DataTable } from '../components/table.js';
import { Modal } from '../components/modal.js';
import { Toast } from '../components/toast.js';
import { buildAnnouncementPayload, confirmText, queuedText, progressText, POLL_MS, POLL_MAX_MS } from '../utils/announcement-payload.js';
import { slugify, buildSegmentPayload, segmentErrorMessage, DISCOUNT_NOTE } from '../utils/segment-payload.js';

let _container = null;
let _table = null;

const COLUMNS = [
  { key: 'name', label: 'Segment', render: (r) => esc(r.name || '') },
  { key: 'slug', label: 'Slug', render: (r) => esc(r.slug || '') },
  { key: 'description', label: 'Description', render: (r) => esc(r.description || '') },
  { key: 'pricing_rule', label: 'Discount %', align: 'right', render: (r) => r.pricing_rule?.type === 'discount_percent' ? `${esc(String(r.pricing_rule.value))}%` : '—' },
  { key: 'priority', label: 'Priority', align: 'right', render: (r) => r.priority ?? 0 },
  { key: 'member_count', label: 'Members', align: 'right', render: (r) => r.member_count ?? r.user_count ?? '—' },
  { key: 'created_at', label: 'Created', render: (r) => r.created_at ? new Date(r.created_at).toLocaleDateString('en-NZ') : '—' },
];

async function loadData() {
  if (!_table) return;
  _table.setLoading(true);
  try {
    const data = await AdminAPI.getSegments();
    if (!_table) return;                 // page destroyed mid-await → silently bail
    const rows = Array.isArray(data) ? data : (data?.segments || data?.rows || []);
    _table.setData(rows);
  } catch (e) {
    if (!_table) return;                 // stale failure from a page we've left
    Toast.error(`Failed to load segments: ${e.message}`);
    _table.setData([]);
  }
}

function openSegmentForm(segment = null) {
  const isEdit = !!segment;
  const v = (x) => esc(String(x ?? ''));
  const modal = Modal.open({
    title: isEdit ? `Edit ${segment.name}` : 'New Segment',
    body: `
      <div class="admin-form-group">
        <label>Name *</label>
        <input class="admin-input" id="sg-name" maxlength="100" placeholder="VIP customers" value="${v(segment?.name)}">
      </div>
      <div class="admin-form-group">
        <label>Slug *</label>
        <input class="admin-input" id="sg-slug" maxlength="100" placeholder="vip-customers" value="${v(segment?.slug)}" ${isEdit ? 'readonly' : ''}>
        ${isEdit ? '<small style="color:var(--text-muted)">The slug cannot be changed.</small>' : ''}
      </div>
      <div class="admin-form-group">
        <label>Description</label>
        <input class="admin-input" id="sg-description" maxlength="500" placeholder="Top 10% by lifetime spend" value="${v(segment?.description)}">
      </div>
      <div class="admin-form-group">
        <label>Discount % *</label>
        <input class="admin-input" id="sg-discount" type="number" min="0" max="100" step="0.01" placeholder="0" value="${v(segment?.pricing_rule?.value)}">
        <small style="color:var(--text-muted)">${esc(DISCOUNT_NOTE)}</small>
      </div>
      <div class="admin-form-group">
        <label>Priority</label>
        <input class="admin-input" id="sg-priority" type="number" min="0" max="1000" step="1" value="${v(segment?.priority ?? 0)}">
      </div>
    `,
    footer: `
      <button class="admin-btn admin-btn--ghost" data-action="cancel">Cancel</button>
      <button class="admin-btn admin-btn--primary" data-action="save">${isEdit ? 'Save' : 'Create'}</button>
    `,
  });
  if (!modal) return;
  const nameEl = modal.body.querySelector('#sg-name');
  const slugEl = modal.body.querySelector('#sg-slug');
  let slugTouched = false;
  if (!isEdit) {
    slugEl.addEventListener('input', () => { slugTouched = true; });
    nameEl.addEventListener('input', () => { if (!slugTouched) slugEl.value = slugify(nameEl.value); });
  }
  modal.footer.querySelector('[data-action="cancel"]').addEventListener('click', () => Modal.close());
  modal.footer.querySelector('[data-action="save"]').addEventListener('click', async () => {
    const { payload, error } = buildSegmentPayload({
      name: nameEl.value,
      slug: slugEl.value,
      description: modal.body.querySelector('#sg-description').value,
      discount: modal.body.querySelector('#sg-discount').value,
      priority: modal.body.querySelector('#sg-priority').value,
    }, { isEdit });
    if (error) { Toast.warning(error); return; }
    try {
      if (isEdit) await AdminAPI.updateSegment(segment.id, payload);
      else await AdminAPI.createSegment(payload);
      Toast.success(isEdit ? 'Segment updated' : 'Segment created');
      Modal.close();
      await loadData();
    } catch (e) { Toast.error(segmentErrorMessage(e)); }
  });
}

const openCreateSegment = () => openSegmentForm();

function openAssignUsers(segment) {
  const modal = Modal.open({
    title: `Assign users to ${segment.name}`,
    body: `
      <p style="color:var(--text-muted);font-size:13px;margin:0 0 var(--spacing-3) 0">
        Paste user IDs (one per line or comma-separated).
      </p>
      <div class="admin-form-group">
        <textarea class="admin-textarea" id="au-ids" rows="6" placeholder="uuid-1\nuuid-2"></textarea>
      </div>
    `,
    footer: `
      <button class="admin-btn admin-btn--ghost" data-action="edit">Edit segment</button>
      <button class="admin-btn admin-btn--ghost" data-action="cancel">Cancel</button>
      <button class="admin-btn admin-btn--primary" data-action="save">Assign</button>
    `,
  });
  if (!modal) return;
  modal.footer.querySelector('[data-action="edit"]').addEventListener('click', () => { Modal.close(); openSegmentForm(segment); });
  modal.footer.querySelector('[data-action="cancel"]').addEventListener('click', () => Modal.close());
  modal.footer.querySelector('[data-action="save"]').addEventListener('click', async () => {
    const raw = modal.body.querySelector('#au-ids').value;
    const ids = raw.split(/[,\n\s]+/).map(s => s.trim()).filter(Boolean);
    if (ids.length === 0) { Toast.warning('Enter at least one user ID'); return; }
    try {
      await AdminAPI.assignSegmentUsers(segment.id, ids);
      Toast.success(`Assigned ${ids.length} user(s)`);
      Modal.close();
      await loadData();
    } catch (e) { Toast.error(e.message); }
  });
}

function openCampaign() {
  const modal = Modal.open({
    title: 'Send Email Campaign',
    className: 'admin-modal--wide',
    body: `
      <div class="admin-form-group">
        <label>Segment</label>
        <select class="admin-select" id="em-segment">
          <option value="">All subscribers</option>
        </select>
      </div>
      <div class="admin-form-group">
        <label>Subject *</label>
        <input class="admin-input" id="em-subject" placeholder="New arrivals for your printer">
      </div>
      <div class="admin-form-group">
        <label>Preheader</label>
        <input class="admin-input" id="em-preheader" placeholder="Short preview text">
      </div>
      <div class="admin-form-group">
        <label>Body (plain text: a blank line starts a new paragraph, {first_name} is the first name) *</label>
        <textarea class="admin-textarea" id="em-body" rows="10" placeholder="Hi {first_name}, ..."></textarea>
      </div>
      <p style="color:var(--text-muted);font-size:12px;margin:0">
        Unsubscribed users are automatically excluded. Send is rate-limited by the backend.
      </p>
    `,
    footer: `
      <button class="admin-btn admin-btn--ghost" data-action="cancel">Cancel</button>
      <button class="admin-btn admin-btn--primary" data-action="send">Send</button>
    `,
  });
  if (!modal) return;

  // Populate segment dropdown
  (async () => {
    try {
      const data = await AdminAPI.getSegments();
      const rows = Array.isArray(data) ? data : (data?.segments || []);
      const sel = modal.body.querySelector('#em-segment');
      for (const r of rows) {
        const opt = document.createElement('option');
        opt.value = r.id;
        opt.textContent = r.name;
        sel.appendChild(opt);
      }
    } catch { /* non-fatal */ }
  })();

  modal.footer.querySelector('[data-action="cancel"]').addEventListener('click', () => Modal.close());
  modal.footer.querySelector('[data-action="send"]').addEventListener('click', async () => {
    const segment_id = modal.body.querySelector('#em-segment').value || null;
    const subject = modal.body.querySelector('#em-subject').value.trim();
    const preheader = modal.body.querySelector('#em-preheader').value.trim();
    const body = modal.body.querySelector('#em-body').value.trim();
    const { payload, error } = buildAnnouncementPayload({ segment_id, subject, preheader, body });
    if (error) { Toast.error(error); return; }
    try {
      // Dry run first (counts only), confirm, then the real send.
      const dry = await AdminAPI.sendAnnouncement({ ...payload, dry_run: true });
      if (!(Number(dry?.will_send) > 0)) { Toast.info(confirmText(dry)); return; }
      const audience = segment_id ? 'this segment' : 'ALL subscribers';
      if (!confirm(`${confirmText(dry)}\n\nAudience: ${audience}`)) return;
      const result = await AdminAPI.sendAnnouncement({ ...payload, dry_run: false });
      Toast.success(queuedText(result));
      pollAnnouncement(result, modal);
    } catch (e) { Toast.error(`Send failed: ${e.message}`); }
  });
}

// Poll the queue after a real send; stops when done, on error, when the modal
// closes, or after POLL_MAX_MS. Status line lives in the (kept-open) modal.
function pollAnnouncement(result, modal) {
  const footer = modal.footer;
  footer.innerHTML = `<span id="em-progress" style="font-size:13px">${queuedText(result)}</span>
    <button class="admin-btn admin-btn--ghost" data-action="close">Close</button>`;
  footer.querySelector('[data-action="close"]').addEventListener('click', () => Modal.close());
  const line = footer.querySelector('#em-progress');
  const target = result?.progress_url || { email_type: result?.email_type, subject: result?.subject };
  const started = Date.now();
  const tick = async () => {
    if (!line.isConnected) return;                        // modal closed
    try {
      const p = await AdminAPI.getAnnouncementProgress(target);
      if (!line.isConnected) return;
      line.textContent = `${queuedText(result)}. ${progressText(p)}`;
      if (p?.done) return;
    } catch (e) {
      if (line.isConnected) line.textContent = `Progress check failed: ${e.message}`;
      return;
    }
    if (Date.now() - started < POLL_MAX_MS) setTimeout(tick, POLL_MS);
    else line.textContent += ' (stopped checking after 15 min)';
  };
  setTimeout(tick, POLL_MS);
}

export default {
  title: 'Segments',

  async init(container) {
    _container = container;
    container.innerHTML = `
      <div class="admin-page-content">
        <div style="display:flex;flex-wrap:wrap;gap:12px;align-items:center;justify-content:space-between;margin-bottom:var(--spacing-4)">
          <div>
            <h1 style="margin:0">Segments &amp; Campaigns</h1>
            <p style="margin:4px 0 0 0;color:var(--text-muted);font-size:13px">Customer segments for pricing tiers and email campaigns</p>
          </div>
          <div style="display:flex;gap:var(--spacing-2)">
            <button class="admin-btn admin-btn--ghost" id="send-campaign-btn">${icon('mail', 14, 14)} Send Campaign</button>
            <button class="admin-btn admin-btn--primary" id="new-segment-btn">${icon('plus', 14, 14)} New Segment</button>
          </div>
        </div>
        <div id="seg-table"></div>
      </div>
    `;
    _table = new DataTable(container.querySelector('#seg-table'), {
      columns: COLUMNS, rowKey: 'id',
      onRowClick: (row) => openAssignUsers(row),
      emptyMessage: 'No segments defined.',
    });
    container.querySelector('#new-segment-btn').addEventListener('click', openCreateSegment);
    container.querySelector('#send-campaign-btn').addEventListener('click', openCampaign);
    await loadData();
  },

  destroy() {
    Modal.close(); // drops the campaign modal so its progress poll (checks line.isConnected) stops
    if (_table) _table.destroy?.();
    _table = null;
    _container = null;
  },
};
